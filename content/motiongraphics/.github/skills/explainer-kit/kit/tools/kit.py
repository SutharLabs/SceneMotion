"""Explainer kit tool. Run from the project folder (make.ps1 calls it for you).

    python tools/kit.py timeline            voiceover clock -> assets/timeline.js, vo/vo_timed.json, cues.json, index.html
    python tools/kit.py scenes [--force ID]  write compositions/<id>.html stubs (chapter, glyphs, scorecard, per-line comments)
    python tools/kit.py anchors             every S.word / S.at / data-anchors / cue must resolve against the voiceover
    python tools/kit.py words [PREFIX] [-t]  the words Whisper heard (what anchors match), or shot times with -t
    python tools/kit.py times SCENE          snapshot times covering every line of a scene (film seconds)
    python tools/kit.py verify VIDEO         render frames next to snapshots + font-embed check (needs Pillow, ffmpeg)

Everything is configured in explainer.json; nothing here is project-specific.
"""

import json
import math
import os
import re
import subprocess
import sys
from pathlib import Path

# Scene Motion executes this authoritative helper against isolated projects;
# ordinary copied-kit projects keep resolving beside their own tools folder.
ROOT = Path(os.environ.get("SCENE_MOTION_PROJECT_ROOT") or Path(__file__).resolve().parents[1]).expanduser().resolve()
CFG = json.loads((ROOT / "explainer.json").read_text(encoding="utf-8-sig"))
FMT = {"width": 1920, "height": 1080, "fps": 30, **CFG.get("format", {})}
PACE = {"leadIn": 0.8, "lineGap": 0.45, "chapterGap": 1.3, "tail": 3.0, **CFG.get("pacing", {})}
FPS = FMT["fps"]
HF = ["npx.cmd" if sys.platform == "win32" else "npx", "--yes", "hyperframes@0.9.39"]

NUM = {"zero": "0", "one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9", "ten": "10", "eleven": "11", "twelve": "12", "twenty": "20", "fifty": "50", "hundred": "100", "thousand": "1000", "million": "1000000"}


def norm(s: str) -> str:
    # Same rules as K.norm in assets/lib.js: Whisper writes "1", "20", "100,000"; scripts say "one", "twenty".
    c = re.sub(r"[^a-z0-9']", "", re.sub(r"(\d),(\d)", r"\1\2", s.lower()))
    return NUM.get(c, c)


def find_word(shot: dict, prefix: str, nth: int = 0):
    exact = prefix.endswith("$") or norm(prefix.rstrip("$")).isdigit()
    p = norm(prefix.rstrip("$"))
    hit = 0
    for w in shot["words"]:
        c = norm(w["w"])
        if exact and c == p or not exact and c.startswith(p):
            if hit == nth:
                return w["t"]
            hit += 1
    return None


def snap(t: float) -> float:
    return round(round(t * FPS) / FPS, 4)


def scenes_cfg() -> list[dict]:
    out = []
    for i, s in enumerate(CFG["scenes"]):
        out.append({"prefix": f"s{i + 1}", "tint": "#eef1f5", **s})
    return out


def load_tl() -> dict:
    f = ROOT / "assets/timeline.js"
    if not f.exists():
        sys.exit("no assets/timeline.js: run make.ps1 vo (or kit.py timeline after the voiceover)")
    return json.loads(f.read_text(encoding="utf-8")[len("window.TL=") : -2])


def parse_anchor(a: str):
    # "s2d:read#1" -> ("s2d", "read", 1); "s2d" -> ("s2d", None, 0)
    sid, _, w = a.partition(":")
    word, _, nth = w.partition("#")
    return sid, word or None, int(nth or 0)


# ---------------------------------------------------------------- timeline
def cmd_timeline() -> None:
    vo = json.loads((ROOT / "assets/vo/vo.json").read_text(encoding="utf-8"))
    clips = vo["clips"]
    sc = scenes_cfg()
    by_prefix = {s["prefix"]: s["id"] for s in sc}
    order = [s["id"] for s in sc]
    gap_after = PACE.get("gapAfter", {})
    if set(gap_after) - {clip["id"] for clip in clips[:-1]}:
        sys.exit("pacing.gapAfter must name a clip that has a following clip")

    t = PACE["leadIn"]
    shots, prev, first = {}, None, {}
    for c in clips:
        m = re.match(r"^(s\d+)", c["id"])
        scene = by_prefix.get(m.group(1) if m else "")
        if not scene:
            sys.exit(f"line [{c['id']}] has no scene: give it an id like s2a whose prefix is in explainer.json scenes")
        if prev is not None:
            crosses_chapter = scene != shots[prev]["scene"]
            default_gap = PACE["lineGap"] + (PACE["chapterGap"] if crosses_chapter else 0)
            t += gap_after.get(prev, default_gap)
        start = snap(t)
        shots[c["id"]] = {"scene": scene, "start": start, "dur": c["duration"], "end": snap(start + c["duration"]), "words": c.get("words", []), "text": c["text"]}
        first.setdefault(scene, start)
        t, prev = start + c["duration"], c["id"]
    total = snap(t + PACE["tail"])
    missing = [s for s in order if s not in first]
    if missing:
        sys.exit(f"scenes without any line in the script: {missing}")

    scenes = {s: {"start": 0.0 if i == 0 else snap(first[s] - PACE["chapterGap"] * 0.6)} for i, s in enumerate(order)}
    for i, s in enumerate(order):
        scenes[s]["dur"] = snap((total if i == len(order) - 1 else scenes[order[i + 1]]["start"]) - scenes[s]["start"])
    for sh in shots.values():
        sh["local"] = snap(sh["start"] - scenes[sh["scene"]]["start"])
        sh["words"] = [{"w": w["word"], "t": snap(sh["local"] + w["start"])} for w in sh["words"]]

    # width/height: runtime layers (the 3D renderer, overlays) size themselves from the composition, portrait or landscape.
    tl = {"fps": FPS, "width": FMT["width"], "height": FMT["height"], "total": total, "scenes": scenes, "shots": shots}
    (ROOT / "assets/timeline.js").write_text("window.TL=" + json.dumps(tl, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
    timed = {**vo, "clips": [{**c, "start": shots[c["id"]]["start"]} for c in clips]}
    (ROOT / "assets/vo/vo_timed.json").write_text(json.dumps(timed, ensure_ascii=False, indent=1), encoding="utf-8")

    # SFX: a whoosh per chapter change, a click per scorecard stamp, plus explainer.json "cues". One visible cause each.
    cues, misses = [], []
    wanted = list(CFG.get("cues", []))
    if CFG.get("automaticSfx", True):
        for scene in order[1:]:
            cues.append({"file": "sfx/whoosh.wav", "time": round(scenes[scene]["start"] + 0.1, 3), "gain": 0.3})
        for scene in sc:
            for row in scene.get("card", {}).get("rows", []):
                if len(row) > 3 and row[3]:
                    shot, word, nth = parse_anchor(row[3])
                    wanted.append({"shot": shot, "word": word, "nth": nth, "sound": "click", "gain": 0.5})
    for q in wanted:
        sh = shots.get(q["shot"])
        tt = None if not sh else (find_word(sh, q["word"], q.get("nth", 0)) if q.get("word") else sh["local"])
        if tt is None:
            misses.append(f"{q['shot']}:{q.get('word')}#{q.get('nth', 0)}")
            continue
        cues.append({"file": f"sfx/{q['sound']}.wav", "time": round(tt - sh["local"] + sh["start"] + q.get("delay", 0) + 1 / FPS, 3), "gain": q.get("gain", 0.5)})
    (ROOT / "assets/cues.json").write_text(json.dumps(sorted(cues, key=lambda c: c["time"]), indent=1), encoding="utf-8")

    print(f"total {total:.2f}s ({total / 60:.2f} min), {len(shots)} lines, {len(cues)} cues")
    for s in order:
        print(f"  {s:<14} start={scenes[s]['start']:>8.2f}  dur={scenes[s]['dur']:>7.2f}")
    for m in misses:
        print(f"  ! cue anchor not found: {m} (see: kit.py words {m.split(':')[0]})")
    write_index(order, scenes, total, sc[0]["tint"])
    sync_durations(scenes)


def write_index(order, scenes, total, ground) -> None:
    W, H = FMT["width"], FMT["height"]
    # shared.css is INLINED: the render compiler only embeds fonts it finds in <style>; a <link> renders fallback Arial.
    css = (ROOT / "assets/shared.css").read_text(encoding="utf-8-sig")
    # Optional theme layers (explainer.json "styles", e.g. ["assets/studio.css"]), inlined after shared.css for the same reason.
    css += "".join("\n" + (ROOT / s).read_text(encoding="utf-8-sig") for s in CFG.get("styles", []))
    hosts = "\n".join(
        f'      <div id="{s}" data-composition-id="{s}" data-composition-src="compositions/{s}.html" data-start="{scenes[s]["start"]}" '
        f'data-duration="{scenes[s]["dur"]}" data-track-index="1" data-track-kind="graphics" data-width="{W}" data-height="{H}"></div>'
        for s in order
        if (ROOT / f"compositions/{s}.html").exists()
    )
    # Overlays (e.g. the progress rail) span the whole film above the scenes.
    for o in overlay_ids():
        if (ROOT / f"compositions/{o}.html").exists():
            hosts += (f'\n      <div id="{o}" data-composition-id="{o}" data-composition-src="compositions/{o}.html" data-start="0" '
                      f'data-duration="{total}" data-track-index="3" data-track-kind="graphics" data-width="{W}" data-height="{H}"></div>')
    audio = '      <audio id="soundtrack" class="clip" src="assets/soundtrack.wav" data-start="0" data-track-index="2" data-volume="1"></audio>' if (ROOT / "assets/soundtrack.wav").exists() else ""
    # Optional local libraries (explainer.json "scripts"), e.g. the 3D layer: ["assets/vendor/three.min.js", "assets/lib3d.js"].
    extra = "".join(f'\n    <script src="{s}"></script>' for s in CFG.get("scripts", []))
    html = f"""<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width={W}, height={H}" />
    <!-- Generated by tools/kit.py timeline: edit scenes in compositions/, timing in docs/script.txt, setup in explainer.json. -->
    <script src="{CFG.get('gsap', 'https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js')}"></script>
    <script src="assets/timeline.js"></script>
    <script src="assets/lib.js"></script>{extra}
    <style>
{css}
    </style>
    <style>
      * {{ margin: 0; padding: 0; box-sizing: border-box; }}
      html, body {{ width: {W}px; height: {H}px; overflow: hidden; background: {ground}; }}
      #root {{ position: relative; width: 100%; height: 100%; }}
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="{total}" data-width="{W}" data-height="{H}">
{hosts}
{audio}
    </div>
    <script>
      window.__timelines["main"] = gsap.timeline({{ paused: true }});
    </script>
  </body>
</html>
"""
    (ROOT / "index.html").write_text(html, encoding="utf-8")


def overlay_ids() -> list[str]:
    return [o for o in ("rail", "captions") if CFG.get(o)]


def sync_durations(scenes) -> None:
    total = sum(v["dur"] for v in scenes.values())
    for o in overlay_ids():
        f = ROOT / f"compositions/{o}.html"
        if f.exists():
            text = f.read_text(encoding="utf-8")
            new = re.sub(r'(data-span="film"[^>]*?data-duration=")[\d.]+(")', rf"\g<1>{round(total, 4)}\g<2>", text)
            if new != text:
                f.write_text(new, encoding="utf-8")
    for s, v in scenes.items():
        f = ROOT / f"compositions/{s}.html"
        if f.exists():
            text = f.read_text(encoding="utf-8")
            new = re.sub(r'(data-span="scene"[^>]*?data-duration=")[\d.]+(")', rf"\g<1>{v['dur']}\g<2>", text)
            if new != text:
                f.write_text(new, encoding="utf-8")


# ---------------------------------------------------------------- scene stubs
def cmd_scenes(force: str | None) -> None:
    tl = load_tl()
    sc = scenes_cfg()
    W, H = FMT["width"], FMT["height"]
    for i, s in enumerate(sc):
        sid = s["id"]
        f = ROOT / f"compositions/{sid}.html"
        if f.exists() and force not in (sid, "all"):
            continue
        prev_tint = sc[i - 1]["tint"] if i else s["tint"]
        shots = [k for k, v in tl["shots"].items() if v["scene"] == sid]
        if CFG.get("cta") and CFG["cta"].get("scene") == sid:
            write_cta(tl, CFG["cta"], sid, prev_tint)
            continue
        markup, init = [], []
        portrait = H > W
        # Portrait keeps every word inside the Shorts/Reels safe band (168-1330 px) and off the right action rail.
        L = {"title_top": 260 if portrait else 220, "glyph_y": (1000 if portrait else 620), "glyph_y_plain": (560 if portrait else 300),
             "card_left": (W - 520) // 2 if portrait else W - 590, "card_top": 990 if portrait else 280, "end_top": 1150 if portrait else 760,
             "chapter": ' style="left: 70px; top: 280px"' if portrait else ""}
        if i == 0 and CFG.get("title"):
            markup.append(f'        <div class="x-title x-out" id="{sid}-title"><div class="t1">{CFG["title"]}</div><div class="t2">{CFG.get("subtitle", "")}</div></div>')
        if s.get("title"):
            markup.append(f'        <div class="chapter" id="{sid}-ch"{L["chapter"]}><div class="tile num">{s.get("num", i)}</div><div class="name">{s["title"]}</div></div>')
        gy = L["glyph_y"] if i == 0 and CFG.get("title") else L["glyph_y_plain"]
        gx = 70 if portrait else 192
        for j, g in enumerate(s.get("glyphs", [])):
            markup.append(f'        <div class="tile x-glyph x-out" style="left: {gx + j * 200}px; top: {gy}px; width: 170px; height: 170px; padding: 22px" data-glyph="{g}"></div>')
        last = i == len(sc) - 1
        # Shorts end on the payoff and loop (video-launcher shorts-layout.md "Endings"): no sign-off line unless set.
        end_line = CFG.get("outro", None if portrait else "Thanks for watching!")
        if last and end_line:
            markup.append(f'        <div class="x-end" id="{sid}-end">{end_line}</div>')
        card = s.get("card")
        if card:
            rows = [[r[0], r[1], r[2]] for r in card["rows"]]
            anchors = [r[3] if len(r) > 3 else "" for r in card["rows"]]
            attrs = f"data-title=\"{card.get('title', s.get('title', ''))}\" data-tag=\"{card.get('tag', 'Big O')}\""
            if card.get("foot"):
                attrs += f" data-foot=\"{card['foot']}\""
            markup.append(f"        <div class=\"card\" id=\"{sid}-card\" style=\"left: {L['card_left']}px; top: {L['card_top']}px\" {attrs} data-rows='{json.dumps(rows)}' data-anchors='{json.dumps(anchors)}'></div>")
        if s.get("glyphs"):
            init.append('      gsap.set(root.querySelectorAll(".x-glyph"), { opacity: 0 });')
            init.append(f'      K.drop(tl, root.querySelectorAll(".x-glyph"), S.at("{shots[0]}") + 0.3, {{ stagger: 0.1 }});')
            # a beat on every new line keeps the rough cut alive until the real visuals exist
            for k in shots[1:]:
                init.append(f'      K.nudge(tl, root.querySelectorAll(".x-glyph"), S.at("{k}"));  // placeholder beat')
        if last and end_line:
            init.append(f'      gsap.set("#{sid}-end", {{ opacity: 0 }});')
            init.append(f'      K.reveal(tl, "#{sid}-end", S.at("{shots[-1]}") + 0.3);')
        if i == 0 and CFG.get("title") and len(shots) > 1:
            init.append(f'      K.out(tl, "#{sid}-title", S.at("{shots[1]}") - 0.3);  // frame 0 shows the title (thumbnail rule)')
        per_shot = []
        for k in shots:
            v = tl["shots"][k]
            words = " ".join(f"{re.sub(r'[^A-Za-z0-9]', '', w['w'])}@{w['t']:.1f}" for w in v["words"])
            per_shot.append(f'      // {k}  {v["local"]:.1f}-{v["local"] + v["dur"]:.1f}s  "{v["text"]}"\n      //   words: {words}\n      // const {k} = S.at("{k}");\n')
        html = f"""<template>
  <style>
    #root {{ position: absolute; inset: 0; }}
    .x-title {{ position: absolute; left: {70 if portrait else 192}px; top: {L['title_top']}px; }}
    .x-title .t1 {{ font-family: var(--font-display); font-weight: 800; font-size: 132px; letter-spacing: -0.03em; line-height: 1; }}
    .x-title .t2 {{ margin-top: 24px; font-size: 44px; color: var(--ink-dim); }}
    .x-end {{ position: absolute; left: {70 if portrait else 192}px; top: {L['end_top']}px; font-family: var(--font-display); font-weight: 800; font-size: 96px; letter-spacing: -0.02em; }}
    /* scene styles: prefix ids with {sid}- */
  </style>
  <div id="root" data-composition-id="{sid}" data-width="{W}" data-height="{H}">
    <div id="{sid}-stage" class="clip stage" data-span="scene" data-start="0" data-duration="{tl['scenes'][sid]['dur']}" data-track-index="0">
      <div class="ground" id="{sid}-ground"></div>
      <div class="cam" id="{sid}-cam">
{chr(10).join(markup)}
        <!-- your scene elements here: tiles (.tile), labels (.label), code chips (.code), tags (.tag), counters (.counter) -->
      </div>
    </div>
  </div>
  <script>
    (function () {{
      const S = K.scene("{sid}");
      const tl = gsap.timeline({{ paused: true }});
      const $ = (s) => document.querySelector(s);
      const root = document.querySelector("#{sid}-stage");
      K.glyphs(root);
      // initial states go through gsap.set OUTSIDE the timeline (never tl.set(..., 0))
      K.flood(tl, "#{sid}-ground", "{prev_tint}", "{s['tint']}");
      K.chapter(tl, S, root, {{ id: "{sid}", exit: {str(s.get('exit', True)).lower()} }});
{chr(10).join(init)}

{chr(10).join(per_shot)}
      window.__timelines["{sid}"] = tl;
    }})();
  </script>
</template>
"""
        f.write_text(html, encoding="utf-8")
        print(f"  wrote compositions/{sid}.html ({len(shots)} lines)")
    rail = CFG.get("rail")
    if rail and (not (ROOT / "compositions/rail.html").exists() or force in ("rail", "all")):
        write_rail(tl, rail)
    caps = CFG.get("captions")
    if caps and (not (ROOT / "compositions/captions.html").exists() or force in ("captions", "all")):
        write_captions(tl, caps)


# ---------------------------------------------------------------- branded call to action (channel logo, like / subscribe / comment)
def workspace_root() -> Path:
    # An isolated Scene Motion project need not sit below the content workspace.
    explicit = os.environ.get("SCENE_MOTION_WORKSPACE")
    if explicit:
        workspace = Path(explicit).expanduser().resolve()
        if not (workspace / "brand/default.json").is_file():
            sys.exit("SCENE_MOTION_WORKSPACE must point to a workspace containing brand/default.json")
        return workspace
    return next(p for p in ROOT.parents if (p / "brand/default.json").is_file())


def channel_identity(ws: Path, cta: dict) -> dict:
    """The channel's name, logo and colours. explainer.json cta.identity points to them as "<json file>#<key>" relative to
    the workspace (a channel layer's profile, e.g. channels/<id>/channel.json#identity); without it the
    generic brand/default.json "channel" block is used."""
    ref = cta.get("identity", "brand/default.json#channel")
    path, _, key = ref.partition("#")
    f = ws / path
    if not f.exists():
        sys.exit(f"cta.identity file not found: {path}")
    ch = json.loads(f.read_text(encoding="utf-8-sig")).get(key or "identity")
    if not isinstance(ch, dict) or not ch.get("logo"):
        sys.exit(f'explainer.json has "cta" but {ref} has no channel identity (name, logo, logoBg, orange, coral): set cta.identity')
    return ch


def write_cta(tl: dict, cta: dict, sid: str, prev_tint: str) -> None:
    """The last scene: the channel logo on its own ground colour, the channel name, then Like, Subscribe and Comment
    pressed on their spoken words, and a comment card asking what to cover next. Channel facts (name, logo, colours) come
    from the identity that cta.identity points to (channel_identity); words and copy from explainer.json "cta"."""
    import shutil

    ws = workspace_root()
    ch = channel_identity(ws, cta)
    (ROOT / "assets/brand").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ws / ch["logo"], ROOT / "assets/brand/logo.png")  # square original: the comment-card avatar
    # the big logo is the transparent mark (logoMark) so it floats on the glow; falls back to the square original
    shutil.copyfile(ws / ch.get("logoMark", ch["logo"]), ROOT / "assets/brand/mark.png")
    from PIL import Image  # logo aspect for exact layout

    lw, lh = Image.open(ROOT / "assets/brand/mark.png").size
    shots = [k for k, v in tl["shots"].items() if v["scene"] == sid]
    shot = cta.get("shot", shots[-1])
    words = {"like": "like", "subscribe": "subscribe", "comment": "comment", **cta.get("words", {})}
    W, H = FMT["width"], FMT["height"]
    portrait = H > W
    name = ch["name"].split(" ", 1)
    name_html = f'<span style="color: {ch["orange"]}">{name[0]}</span>' + (f' <span style="color: {ch["coral"]}">{name[1]}</span>' if len(name) > 1 else "")
    chips = "".join(f'<div class="cta-chip" id="{sid}-chip{i}">{c}</div>' for i, c in enumerate(cta.get("chips", [])))
    if portrait:  # centred stack inside the Shorts safe band (168-1330), clear of the right action rail
        logo_w = 360  # the mark is ~680 px wide: at 4K (x2) it renders at its native size
        L = dict(logo_l=(W - logo_w) // 2, logo_t=270, name_t=600, tag_t=715, btn_t=820, card_l=110, card_t=990, card_w=860, name_l=0, name_w=W, align="center")
        btn_l = (W - 880) // 2
    else:  # logo + name on the left, actions on the right, all inside the 80% title-safe box
        logo_w = 440
        L = dict(logo_l=192, logo_t=200, name_t=600, tag_t=720, btn_t=250, card_l=860, card_t=440, card_w=860, name_l=192, name_w=640, align="left")
        btn_l = 860
    logo_h = round(logo_w * lh / lw)
    bw = (220, 320, 300)
    bx = [btn_l, btn_l + bw[0] + 20, btn_l + bw[0] + bw[1] + 40]
    thumb = '<svg viewBox="0 0 64 64" width="52" height="52"><path class="cta-ic" d="M8 28h12v28H8zM20 30l12-22c6 0 8 4 7 9l-2 9h15c4 0 7 4 6 8l-4 18c-1 3-3 5-6 5H20" fill="none" stroke="#120a3b" stroke-width="6" stroke-linejoin="round" stroke-linecap="round" /></svg>'
    bubble = '<svg viewBox="0 0 64 64" width="52" height="52"><path class="cta-ic" d="M8 12h48v32H28L14 56V44H8z" fill="none" stroke="#120a3b" stroke-width="6" stroke-linejoin="round" /></svg>'
    cursor = f'<svg id="{sid}-cur" style="position: absolute; left: 0; top: 0; width: 64px; height: 64px" viewBox="0 0 52 52"><path d="M8 4l34 22-15 3 9 17-7 4-9-17-12 9z" fill="#ffffff" stroke="#120a3b" stroke-width="3" stroke-linejoin="round" /></svg>'
    by = L["btn_t"] + 55
    html = f"""<template>
  <style>
    #root {{ position: absolute; inset: 0; }}
    #{sid}-glow {{ position: absolute; left: {L['logo_l'] - 160}px; top: {L['logo_t'] - 160}px; width: {logo_w + 320}px; height: {logo_h + 320}px; border-radius: 50%;
      background: radial-gradient(closest-side, rgba(245, 144, 47, 0.28), rgba(239, 95, 90, 0.10) 60%, rgba(18, 10, 59, 0)); }}
    #{sid}-logo {{ position: absolute; left: {L['logo_l']}px; top: {L['logo_t']}px; width: {logo_w}px; height: {logo_h}px; }}
    #{sid}-name {{ position: absolute; left: {L['name_l']}px; top: {L['name_t']}px; width: {L['name_w']}px; text-align: {L['align']}; font-family: var(--font-display); font-weight: 800; font-size: 96px; letter-spacing: -0.02em; white-space: nowrap; }}
    #{sid}-tag {{ position: absolute; left: {L['name_l']}px; top: {L['tag_t']}px; width: {L['name_w']}px; text-align: {L['align']}; font-family: var(--font-body); font-weight: 700; font-size: 36px; color: #d9d4f2; white-space: nowrap; }}
    .cta-btn {{ position: absolute; top: {L['btn_t']}px; height: 110px; border-radius: 55px; display: flex; align-items: center; justify-content: center; gap: 16px;
      font-family: var(--font-display); font-weight: 800; font-size: 44px; color: #120a3b; background: #ffffff; box-shadow: 0 8px 0 #8f88b8; white-space: nowrap; }}
    #{sid}-sub {{ background: {ch['coral']}; box-shadow: 0 8px 0 #a83a36; }}
    #{sid}-sub .s2 {{ position: absolute; color: #ffffff; }}
    #{sid}-card {{ position: absolute; left: {L['card_l']}px; top: {L['card_t']}px; width: {L['card_w']}px; height: 260px; border-radius: 28px; background: #ffffff; box-shadow: 0 8px 0 #8f88b8; }}
    #{sid}-av {{ position: absolute; left: 32px; top: 30px; width: 76px; height: 76px; border-radius: 20px; background: url("assets/brand/logo.png") center / cover; }}
    #{sid}-who {{ position: absolute; left: 128px; top: 30px; font-family: var(--font-body); font-weight: 700; font-size: 30px; color: #5b6578; white-space: nowrap; }}
    #{sid}-ask {{ position: absolute; left: 128px; top: 70px; font-family: var(--font-display); font-weight: 800; font-size: 44px; color: #120a3b; white-space: nowrap; }}
    #{sid}-chips {{ position: absolute; left: 128px; top: 160px; display: flex; gap: 16px; }}
    .cta-chip {{ height: 66px; padding: 0 26px; border-radius: 33px; display: flex; align-items: center; font-family: var(--font-body); font-weight: 700; font-size: 32px; color: #120a3b; background: #f3eefe; border: 3px solid #d6cdf5; }}
  </style>
  <div id="root" data-composition-id="{sid}" data-width="{W}" data-height="{H}">
    <div id="{sid}-stage" class="clip stage" data-span="scene" data-start="0" data-duration="{tl['scenes'][sid]['dur']}" data-track-index="0">
      <div class="ground" id="{sid}-ground"></div>
      <div class="cam" id="{sid}-cam">
        <div id="{sid}-glow"></div>
        <img id="{sid}-logo" src="assets/brand/mark.png" alt="{ch['name']} logo" />
        <div id="{sid}-name">{name_html}</div>
        <div id="{sid}-tag">{cta.get('tagline', '')}</div>
        <div class="cta-btn" id="{sid}-like" style="left: {bx[0]}px; width: {bw[0]}px">{thumb}Like</div>
        <div class="cta-btn" id="{sid}-sub" style="left: {bx[1]}px; width: {bw[1]}px"><span class="s1" id="{sid}-s1">Subscribe</span><span class="s2" id="{sid}-s2">Subscribed</span></div>
        <div class="cta-btn" id="{sid}-com" style="left: {bx[2]}px; width: {bw[2]}px">{bubble}Comment</div>
        <div id="{sid}-card"><div id="{sid}-av"></div><div id="{sid}-who">{ch['name']} &#183; now</div><div id="{sid}-ask">{cta.get('ask', 'What should I cover next?')}</div><div id="{sid}-chips">{chips}</div></div>
        {cursor}
      </div>
    </div>
  </div>
  <script>
    (function () {{
      // Generated by tools/kit.py scenes from explainer.json "cta" + the channel identity in cta.identity (python tools/kit.py scenes --force {sid}).
      const S = K.scene("{sid}");
      const tl = gsap.timeline({{ paused: true }});
      const $ = (s) => document.querySelector(s);
      const t0 = S.at("{shots[0]}");
      gsap.set(["#{sid}-glow", "#{sid}-logo", "#{sid}-name", "#{sid}-tag", ".cta-btn", "#{sid}-s2", "#{sid}-card", ".cta-chip", "#{sid}-cur"], {{ opacity: 0 }});
      K.flood(tl, "#{sid}-ground", "{prev_tint}", "{ch['logoBg']}");
      // the logo arrives first, on its own ground colour, then the channel name
      tl.fromTo("#{sid}-glow", {{ opacity: 0, scale: 0.6 }}, {{ opacity: 1, scale: 1, duration: 0.8, ease: "power2.out" }}, Math.max(0.1, t0 - 0.4));
      tl.fromTo("#{sid}-logo", {{ opacity: 0, scale: 0.82, y: 30 }}, {{ opacity: 1, scale: 1, y: 0, duration: 0.7, ease: "back.out(1.6)" }}, Math.max(0.15, t0 - 0.3));
      K.reveal(tl, "#{sid}-name", t0 + 0.3);
      K.reveal(tl, "#{sid}-tag", t0 + 0.6);
      tl.fromTo("#{sid}-glow", {{ scale: 1 }}, {{ scale: 1.08, duration: 1.6, yoyo: true, repeat: Math.max(1, Math.floor((S.dur - t0) / 1.6) - 1), ease: "sine.inOut", immediateRender: false }}, t0 + 0.8);
      // like, subscribe, comment: each pressed on its word
      const tL = S.word("{shot}", "{words['like']}"), tS = S.word("{shot}", "{words['subscribe']}"), tC = S.word("{shot}", "{words['comment']}");
      K.drop(tl, ".cta-btn", Math.min(tL - 0.9, t0 + 0.9), {{ y: -40, stagger: 0.1 }});
      tl.set("#{sid}-cur", {{ opacity: 1, x: {bx[0] + bw[0] // 2}, y: {by + 260} }}, tL - 0.6);
      function press(sel, t, x) {{
        tl.to("#{sid}-cur", {{ x: x, y: {by}, duration: 0.35, ease: "power3.inOut" }}, t - 0.45);
        tl.to(sel, {{ y: 6, duration: 0.08, ease: "power2.in" }}, t - 0.08);
        tl.to(sel, {{ y: 0, duration: 0.3, ease: "back.out(2)" }}, t + 0.02);
      }}
      press("#{sid}-like", tL, {bx[0] + bw[0] // 2});
      tl.to("#{sid}-like", {{ backgroundColor: "{ch['orange']}", boxShadow: "0 8px 0 #b8611a", duration: 0.2 }}, tL + 0.02);
      press("#{sid}-sub", tS, {bx[1] + bw[1] // 2});
      tl.to("#{sid}-sub", {{ backgroundColor: "#2c2560", boxShadow: "0 8px 0 #0b0626", duration: 0.2 }}, tS + 0.02);
      tl.to("#{sid}-s1", {{ opacity: 0, duration: 0.15 }}, tS + 0.02);
      tl.to("#{sid}-s2", {{ opacity: 1, duration: 0.2 }}, tS + 0.1);
      press("#{sid}-com", tC, {bx[2] + bw[2] // 2});
      tl.to("#{sid}-com", {{ backgroundColor: "{ch['orange']}", boxShadow: "0 8px 0 #b8611a", duration: 0.2 }}, tC + 0.02);
      tl.to("#{sid}-cur", {{ opacity: 0, duration: 0.2 }}, tC + 0.5);
      // the question, and a few answers to pick from
      K.drop(tl, "#{sid}-card", tC + 0.25, {{ y: -30 }});
      K.pop(tl, ".cta-chip", tC + 0.6, {{ y: 16, stagger: 0.15 }});
      [0, 1, 2, 3].forEach(function (i) {{ if ($("#{sid}-chip" + i)) K.nudge(tl, "#{sid}-chip" + i, Math.max(tC + 1.4, S.dur - 2.6) + i * 0.4, {{ y: -8 }}); }});
      window.__timelines["{sid}"] = tl;
    }})();
  </script>
</template>
"""
    (ROOT / f"compositions/{sid}.html").write_text(html, encoding="utf-8")
    print(f"  wrote compositions/{sid}.html (branded call to action, {ch['name']})")


def write_captions(tl: dict, caps: dict) -> None:
    # A film-long overlay: burned-in captions for muted autoplay (Shorts/Reels). The HTML is static: chunks are built at
    # load time from TL (the voice timeline), so a new voiceover never needs this file regenerated.
    W, H = FMT["width"], FMT["height"]
    portrait = H > W
    top = caps.get("top", 1160 if portrait else H - 190)
    size = caps.get("size", 60 if portrait else 52)
    cx = caps.get("center", W // 2 - (40 if portrait else 0))
    opts = {"words": caps.get("words", 3), "skip": caps.get("skip", [])}
    html = f"""<template>
  <style>
    #root {{ position: absolute; inset: 0; }}
    #cap-wrap {{ position: absolute; inset: 0; }}
    .cap {{ position: absolute; left: {cx}px; top: {top}px; transform: translateX(-50%); white-space: nowrap; padding: 10px 24px 14px;
      border-radius: 18px; background: var(--cap-bg, rgba(5, 7, 11, 0.74)); color: var(--cap-ink, #ffffff);
      font-family: var(--font-body); font-weight: 800; font-size: {size}px; letter-spacing: -0.01em; line-height: 1.1; }}
    .cap .cw {{ display: inline-block; }}
  </style>
  <div id="root" data-composition-id="captions" data-width="{W}" data-height="{H}">
    <div id="cap-wrap" class="clip" data-span="film" data-start="0" data-duration="{tl['total']}" data-track-index="0" data-layout-allow-overflow></div>
  </div>
  <script>
    (function () {{
      // Generated by tools/kit.py scenes from explainer.json "captions" ({{"words": 3, "top": px, "size": px, "skip": [shot ids]}}).
      const O = {json.dumps(opts)};
      const tl = gsap.timeline({{ paused: true }});
      const wrap = document.querySelector("#cap-wrap");
      const hi = getComputedStyle(document.documentElement).getPropertyValue("--cap-hi").trim() || "#38bdf8";
      const base = getComputedStyle(document.documentElement).getPropertyValue("--cap-ink").trim() || "#ffffff";
      let n = 0;
      Object.keys(TL.shots).forEach((sid) => {{
        if (O.skip.indexOf(sid) >= 0) return;
        const sh = TL.shots[sid];
        const words = sh.words;
        if (!words.length) return;
        // Display text keeps the script's spelling (hyphens, "?", "!"): its tokens line up 1:1 with the aligned words.
        const tok = sh.text.split(/\\s+/).filter(Boolean);
        const disp = tok.length === words.length ? tok : words.map((w) => w.w);
        const at = (i) => sh.start + (words[i].t - sh.local);
        const groups = [];
        let cur = [];
        disp.forEach((d, i) => {{
          cur.push(i);
          if (cur.length >= O.words || /[.,;:?!]$/.test(d) || i === disp.length - 1) {{ groups.push(cur); cur = []; }}
        }});
        groups.forEach((g, gi) => {{
          const t0 = at(g[0]) - 0.04;
          const t1 = gi < groups.length - 1 ? at(groups[gi + 1][0]) - 0.04 : sh.start + sh.dur + 0.25;
          const el = document.createElement("div");
          el.className = "cap";
          el.id = "cap-" + n++;
          el.innerHTML = g.map((i) => '<span class="cw">' + disp[i].replace(/[.,;:]+$/, "") + "</span>").join(" ");
          wrap.appendChild(el);
          gsap.set(el, {{ opacity: 0 }});
          tl.fromTo(el, {{ opacity: 0, y: 12, scale: 0.94 }}, {{ opacity: 1, y: 0, scale: 1, duration: 0.12, ease: "power2.out" }}, t0);
          tl.to(el, {{ opacity: 0, duration: 0.06 }}, Math.max(t0 + 0.14, t1 - 0.06));
          const spans = el.querySelectorAll(".cw");
          g.forEach((i, k) => {{
            const ws = at(i), we = k < g.length - 1 ? at(g[k + 1]) : t1;
            tl.fromTo(spans[k], {{ color: base }}, {{ color: hi, duration: 0.04, immediateRender: false }}, ws);
            tl.fromTo(spans[k], {{ color: hi }}, {{ color: base, duration: 0.04, immediateRender: false }}, Math.max(ws + 0.05, we - 0.02));
          }});
        }});
      }});
      window.__timelines["captions"] = tl;
    }})();
  </script>
</template>
"""
    (ROOT / "compositions/captions.html").write_text(html, encoding="utf-8")
    print("  wrote compositions/captions.html (built from the voice timeline at load)")


def write_rail(tl: dict, rail: dict) -> None:
    # A film-long overlay: N segments that fill as each item starts, plus an "n/N" chip. Shorts/list videos.
    W, H = FMT["width"], FMT["height"]
    steps = rail["steps"]
    for st in steps:
        if st not in tl["shots"]:
            sys.exit(f"rail step {st} is not a line in the script")
    top = rail.get("top", 186 if H > W else 36)
    left, chip = 70, 120
    seg_w = (W - 2 * left - chip - 20 - 10 * (len(steps) - 1)) / len(steps)
    segs = "\n".join(f'        <div class="rl-seg" id="rail-s{i}" style="left: {left + chip + 20 + i * (seg_w + 10):.0f}px; width: {seg_w:.0f}px"><i></i></div>' for i in range(len(steps)))
    html = f"""<template>
  <style>
    #root {{ position: absolute; inset: 0; }}
    #rail-wrap {{ position: absolute; inset: 0; }}
    .rl-seg {{ position: absolute; top: {top + 22}px; height: 14px; border-radius: 7px; background: rgba(29, 36, 51, 0.14); overflow: hidden; }}
    .rl-seg i {{ display: block; width: 100%; height: 100%; border-radius: 7px; background: var(--accent); transform: scaleX(0); transform-origin: left center; }}
    #rail-chip {{ position: absolute; left: {left}px; top: {top}px; width: {chip}px; height: 58px; border-radius: 16px; background: var(--ink); color: #fff;
      display: flex; align-items: center; justify-content: center; font-family: var(--font-display); font-weight: 800; font-size: 34px; }}
  </style>
  <div id="root" data-composition-id="rail" data-width="{W}" data-height="{H}">
    <div id="rail-wrap" class="clip" data-span="film" data-start="0" data-duration="{tl['total']}" data-track-index="0">
      <div id="rail-chip"><span id="rail-n">1</span>/{len(steps)}</div>
{segs}
    </div>
  </div>
  <script>
    (function () {{
      // Generated by tools/kit.py scenes from explainer.json "rail". Film time = TL.shots[id].start.
      const tl = gsap.timeline({{ paused: true }});
      const steps = {json.dumps(steps)};
      const n = document.querySelector("#rail-n");
      const t0 = TL.shots[steps[0]].start - 0.3;
      gsap.set(["#rail-chip", ".rl-seg"], {{ opacity: 0 }});
      tl.fromTo(["#rail-chip", ".rl-seg"], {{ opacity: 0, y: -10 }}, {{ opacity: 1, y: 0, duration: 0.35, ease: "expo.out", stagger: 0.02 }}, t0);
      const p = {{ v: 1 }};
      steps.forEach((sid, i) => {{
        const t = TL.shots[sid].start - 0.1;
        tl.to("#rail-s" + i + " i", {{ scaleX: 1, duration: 0.45, ease: "power3.out" }}, t);
        if (i) tl.to(p, {{ v: i + 1, duration: 0.01, onUpdate: () => (n.textContent = Math.round(p.v)) }}, t);
        tl.fromTo("#rail-chip", {{ scale: 1 }}, {{ scale: 1.12, duration: 0.15, yoyo: true, repeat: 1, ease: "power2.out", immediateRender: false }}, t);
      }});
      {"tl.to(['#rail-chip', '.rl-seg'], { opacity: 0, duration: 0.3 }, TL.shots['" + rail['hideAt'] + "'].start - 0.2);" if rail.get('hideAt') else ""}
      window.__timelines["rail"] = tl;
    }})();
  </script>
</template>
"""
    (ROOT / "compositions/rail.html").write_text(html, encoding="utf-8")
    print(f"  wrote compositions/rail.html ({len(steps)} steps)")


# ---------------------------------------------------------------- anchors
RE_WORD = re.compile(r'S\.word\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*(?:,\s*(\d+))?\s*\)')
RE_AT = re.compile(r'S\.(?:at|end)\(\s*"([^"]+)"')
RE_DATA = re.compile(r"data-anchors='([^']*)'")


def cmd_anchors() -> int:
    tl = load_tl()
    shots = tl["shots"]
    bad, n = [], 0
    for f in sorted((ROOT / "compositions").glob("*.html")):
        text = f.read_text(encoding="utf-8")
        for m in RE_WORD.finditer(text):
            n += 1
            sid, w, nth = m.group(1), m.group(2), int(m.group(3) or 0)
            if sid not in shots:
                bad.append(f"{f.name}: unknown shot {sid}")
            elif find_word(shots[sid], w, nth) is None:
                bad.append(f'{f.name}: S.word("{sid}", "{w}", {nth}) not found; heard: {" ".join(norm(x["w"]) for x in shots[sid]["words"])}')
        for m in RE_AT.finditer(text):
            n += 1
            if m.group(1) not in shots:
                bad.append(f"{f.name}: unknown shot {m.group(1)}")
        for m in RE_DATA.finditer(text):
            for a in json.loads(m.group(1)):
                if not a:
                    continue
                n += 1
                sid, w, nth = parse_anchor(a)
                if sid not in shots or (w and find_word(shots[sid], w, nth) is None):
                    bad.append(f"{f.name}: card anchor {a} not found")
    print(f"anchors: {n} checked, {len(bad)} missing")
    for b in bad:
        print("  ! " + b)
    return 1 if bad else 0


# ---------------------------------------------------------------- words / times
def cmd_words(prefix: str, times: bool) -> None:
    tl = load_tl()
    for k, v in tl["shots"].items():
        if k.startswith(prefix):
            print(f"{k} {v['start']:.1f}-{v['end']:.1f} (scene {v['scene']}, local {v['local']:.1f})" if times else f"{k} " + " ".join(norm(w["w"]) for w in v["words"]))


def cmd_times(scene: str) -> None:
    tl = load_tl()
    pts = []
    for v in tl["shots"].values():
        if v["scene"] == scene:
            pts += [v["start"] + v["dur"] * 0.5, v["end"] - 0.2]
    if not pts:
        sys.exit(f"no lines in scene {scene}")
    print(",".join(f"{p:.1f}" for p in pts))


# ---------------------------------------------------------------- verify
def cmd_verify(video: str) -> int:
    from PIL import Image, ImageChops, ImageStat

    tl = load_tl()
    total = tl["total"]
    times = [round(total * f, 1) for f in (0.0, 0.2, 0.4, 0.6, 0.8, 0.97)]
    times[0] = 1.0
    out = ROOT / "snapshots/verify"
    out.mkdir(parents=True, exist_ok=True)
    subprocess.run(HF + ["snapshot", "--at", ",".join(map(str, times)), "--no-end", "-o", "snapshots/verify/ref"], cwd=ROOT, check=True, capture_output=True)
    refs = sorted((out / "ref").glob("frame-*.png"))
    W, H = FMT["width"], FMT["height"]
    tw = 640 if W >= H else 300  # keep the film's aspect (portrait Shorts too)
    th = round(tw * H / W)
    cols = 1 if W >= H else 3
    rows = math.ceil(len(times) / cols)
    sheet = Image.new("RGB", (cols * (2 * tw + 30) + 10, rows * (th + 20) + 20), (40, 40, 40))
    worst = 0.0
    for i, (t, r) in enumerate(zip(times, refs)):
        v = out / f"render-{i}.png"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(t), "-i", str(ROOT / video), "-frames:v", "1", str(v)], check=True)
        a = Image.open(r).convert("RGB").resize((tw, th))
        b = Image.open(v).convert("RGB").resize((tw, th))
        d = ImageStat.Stat(ImageChops.difference(a.convert("L"), b.convert("L"))).mean[0]
        worst = max(worst, d)
        cx, cy = (i % cols) * (2 * tw + 30) + 10, 20 + (i // cols) * (th + 20)
        sheet.paste(a, (cx, cy))
        sheet.paste(b, (cx + tw + 10, cy))
        print(f"  {t:6.1f}s  snapshot vs render diff {d:5.2f}")
    sheet.save(out / "sheet.png")
    log = ROOT / "renders/render.log"
    raw = log.read_bytes() if log.exists() else b""
    # PowerShell 5's Tee-Object writes UTF-16 LE with a BOM
    text = raw.decode("utf-16", errors="ignore") if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else raw.decode("utf-8", errors="ignore")
    fonts_ok = "Injected deterministic @font-face" in text
    print(f"sheet -> snapshots/verify/sheet.png (left snapshot, right render): VIEW IT and compare the typefaces")
    print(f"fonts embedded in render: {'yes' if fonts_ok else 'NO - check renders/render.log; inline font CSS in index.html'}")
    return 0 if fonts_ok else 1


def main() -> None:
    a = sys.argv[1:]
    if not a:
        sys.exit(__doc__)
    cmd = a[0]
    if cmd == "timeline":
        cmd_timeline()
    elif cmd == "scenes":
        cmd_scenes(a[a.index("--force") + 1] if "--force" in a else None)
    elif cmd == "anchors":
        sys.exit(cmd_anchors())
    elif cmd == "words":
        cmd_words(next((x for x in a[1:] if not x.startswith("-")), ""), "-t" in a)
    elif cmd == "times":
        cmd_times(a[1])
    elif cmd == "verify":
        sys.exit(cmd_verify(a[1]))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
