"""Extract a reference video into a study folder: metadata, captions, word/sentence timings,
optional Whisper transcript (and diff against captions), cut detection, loudness,
per-interval frames, timestamped contact sheets and per-sentence keyframes.

Run from the workspace root inside the audio env (faster-whisper lives there):
    uv run --project audio python .github/skills/video-reference/scripts/extract_reference.py <url-or-file> [options]
"""
from __future__ import annotations

import argparse
import difflib
import json
import math
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
DEFAULT_PARENT = ROOT / "docs" / "references"
FONT_CANDIDATES = [
    "C:/Windows/Fonts/arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/Library/Fonts/Arial Bold.ttf",
]
NON_SPEECH = re.compile(r"^\[[^\]]*\]$")  # [music], [applause]


def run(cmd, cwd=None, check=True):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and r.returncode != 0:
        raise RuntimeError(f"{cmd[0]} failed ({r.returncode}):\n{(r.stderr or '')[-2000:]}")
    return r


def slugify(text: str) -> str:
    s = re.sub(r"#\w+", "", text).lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s[:60].strip("-") or "reference"


def ytdlp_cmds():
    if shutil.which("yt-dlp"):
        yield ["yt-dlp"]
    if shutil.which("uvx"):
        yield ["uvx", "yt-dlp"]
        yield ["uvx", "yt-dlp@latest"]  # YouTube changes often; the newest release usually fixes extraction errors


def ytdlp(args, cwd):
    last = None
    for base in ytdlp_cmds():
        r = run(base + args, cwd=cwd, check=False)
        if r.returncode == 0:
            return r
        last = r
    if last is None:
        sys.exit("yt-dlp not found: install uv (winget install astral-sh.uv) or yt-dlp.")
    raise RuntimeError(f"yt-dlp failed:\n{(last.stderr or '')[-2000:]}")


# ---------- captions ----------

def ts(s: str) -> float:
    parts = s.split(":")
    sec = float(parts[-1])
    mins = int(parts[-2]) if len(parts) > 1 else 0
    hrs = int(parts[-3]) if len(parts) > 2 else 0
    return hrs * 3600 + mins * 60 + sec


def parse_vtt(path: Path):
    """Return (words, timing). 'word-timed' for YouTube rolling auto-captions, else 'cue-interpolated'."""
    txt = path.read_text(encoding="utf-8")
    words = []
    if "<c>" in txt:
        # Rolling captions: each new cue's timed line carries the new words; plain repeat lines are skipped.
        start = None
        for line in txt.splitlines():
            if "-->" in line:
                start = ts(line.split("-->")[0].strip())
                continue
            if start is None or not re.search(r"<\d[\d:.]+>|<c>", line):
                continue
            parts = re.split(r"<(\d[\d:.]+)>", line)
            toks = [(start, parts[0])] + [(ts(parts[i]), parts[i + 1]) for i in range(1, len(parts), 2)]
            for t, w in toks:
                for sub in re.sub(r"</?c[^>]*>", "", w).split():
                    words.append({"t": round(t, 2), "w": sub})
        return words, "word-timed"
    blocks = re.split(r"\n[ \t]*\n", txt)
    last_text = None
    for block in blocks:
        lines = block.strip().splitlines()
        idx = next((i for i, l in enumerate(lines) if "-->" in l), None)
        if idx is None:
            continue
        a, b = lines[idx].split("-->")
        start, end = ts(a.strip()), ts(b.strip().split()[0])
        text = " ".join(re.sub(r"<[^>]+>", "", l).strip() for l in lines[idx + 1:]).strip()
        if not text or text == last_text:
            continue
        last_text = text
        toks = text.split()
        step = (end - start) / max(len(toks), 1)
        for i, w in enumerate(toks):
            words.append({"t": round(start + i * step, 2), "w": w})
    return words, "cue-interpolated"


def pick_caption(out: Path, info: dict, lang: str):
    vtts = {p.name[len("video."):-len(".vtt")]: p for p in out.glob("video.*.vtt")}
    manual = [k for k in (info.get("subtitles") or {}) if k == lang or k.startswith(lang + "-")]
    for k in manual:
        if k in vtts:
            return vtts[k], "manual"
    for k in (f"{lang}-orig", lang):
        if k in vtts:
            return vtts[k], "auto"
    if vtts:
        k = sorted(vtts)[0]
        return vtts[k], "auto"
    return None, None


# ---------- whisper ----------

def whisper_words(video: Path, model_name: str, lang: str):
    """Return (words, model_used) or (None, None). Never fatal: captions-only output is still useful."""
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")  # the xet CDN path returned 403s here; plain HTTP works
    try:
        import numpy as np
        from faster_whisper import WhisperModel
    except ImportError:
        print("  ! faster-whisper not importable: run inside the audio env (uv run --project audio python ...)")
        return None, None
    # Decode with ffmpeg ourselves: faster-whisper's PyAV decoder breaks across av releases (see audio/tts.py).
    raw = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(video), "-vn", "-ac", "1", "-ar", "16000",
                          "-f", "f32le", "-"], capture_output=True, check=True).stdout
    audio = np.frombuffer(raw, dtype=np.float32)
    for name in dict.fromkeys([model_name, "base"]):  # base is the model audio/tts.py already caches
        try:
            model = WhisperModel(name, device="cpu", compute_type="int8")
        except Exception as e:  # network/cache failures
            print(f"  ! whisper model '{name}' unavailable: {str(e).splitlines()[0][:160]}")
            continue
        segments, _ = model.transcribe(audio, language=lang, word_timestamps=True, vad_filter=True)
        words = [{"t": round(w.start, 2), "w": w.word.strip()} for seg in segments for w in (seg.words or []) if w.word.strip()]
        return words, name
    print("  ! no whisper model could be loaded; continuing with captions only")
    return None, None


def norm(w: str) -> str:
    return re.sub(r"[^a-z0-9']", "", w.lower())


def diff_transcripts(a: list, b: list) -> list:
    """Word-level differences between caption words (a) and Whisper words (b)."""
    wa = [x for x in a if not NON_SPEECH.match(x["w"])]
    na, nb = [norm(x["w"]) for x in wa], [norm(x["w"]) for x in b]
    rows = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(a=na, b=nb, autojunk=False).get_opcodes():
        if op == "equal" or "".join(na[i1:i2]) == "".join(nb[j1:j2]):  # skip spacing-only splits ("turbo fan")
            continue
        # An insertion after the last caption has i1 == len(wa). Use the
        # inserted ASR word's time rather than indexing beyond the captions.
        t = wa[i1]["t"] if i1 < len(wa) else b[j1]["t"] if j1 < len(b) else wa[-1]["t"] if wa else 0.0
        rows.append({"t": t, "captions": " ".join(x["w"] for x in wa[i1:i2]), "whisper": " ".join(x["w"] for x in b[j1:j2])})
    return rows


# ---------- sentences ----------

def sentences_from(words: list, duration: float):
    """Split on end punctuation; fall back to pauses and a length cap for unpunctuated captions."""
    spoken = [w for w in words if not NON_SPEECH.match(w["w"])]
    groups, cur = [], []
    for i, w in enumerate(spoken):
        cur.append(w)
        gap = spoken[i + 1]["t"] - w["t"] if i + 1 < len(spoken) else 0
        if re.search(r"[.!?]['\"]?$", w["w"]) or gap >= 0.9 or len(cur) >= 22:
            groups.append(cur)
            cur = []
    if cur:
        groups.append(cur)
    rows = []
    for i, s in enumerate(groups):
        end = groups[i + 1][0]["t"] if i + 1 < len(groups) else duration
        rows.append({"start": s[0]["t"], "end": round(end, 2), "words": len(s), "text": " ".join(x["w"] for x in s)})
    return rows


# ---------- media analysis ----------

def probe(video: Path):
    r = run(["ffprobe", "-v", "error", "-show_entries",
             "format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate", "-of", "json", str(video)])
    j = json.loads(r.stdout)
    v = next((s for s in j["streams"] if s["codec_type"] == "video"), {})
    a = next((s for s in j["streams"] if s["codec_type"] == "audio"), None)
    num, den = (v.get("r_frame_rate", "0/1").split("/") + ["1"])[:2]
    return {
        "duration": round(float(j["format"]["duration"]), 3),
        "width": v.get("width"), "height": v.get("height"),
        "fps": round(int(num) / max(int(den), 1), 3), "vcodec": v.get("codec_name"),
        "acodec": a and a.get("codec_name"), "sample_rate": a and a.get("sample_rate"),
    }


def loudness(video: Path):
    r = run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(video), "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], check=False)
    summary = r.stderr.rsplit("Summary:", 1)[-1]

    def grab(label):
        m = re.search(label + r":\s+(-?[\d.]+|-inf)", summary)
        return float(m.group(1)) if m and m.group(1) != "-inf" else None
    return {"integrated_lufs": grab("I"), "lra_lu": grab("LRA"), "true_peak_dbfs": grab("Peak")}


def scene_scores(video: Path, out: Path):
    tmp = "_scores.txt"  # relative: Windows drive colons break filter arguments
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(video), "-an", "-vf",
         f"scale=320:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file={tmp}", "-f", "null", "-"], cwd=out)
    lines = (out / tmp).read_text().splitlines()
    (out / tmp).unlink(missing_ok=True)
    scores, t = [], None
    for line in lines:
        m = re.search(r"pts_time:([\d.]+)", line)
        if m:
            t = float(m.group(1))
        m = re.search(r"scene_score=([\d.]+)", line)
        if m and t is not None:
            scores.append((round(t, 3), float(m.group(1))))
    return scores


def cuts_from(scores, threshold: float, min_gap: float = 0.25):
    cuts = []
    for t, s in scores:
        if t < 0.1 or s < threshold:
            continue
        if cuts and t - cuts[-1]["t"] < min_gap:
            if s > cuts[-1]["score"]:
                cuts[-1] = {"t": t, "score": round(s, 3)}
            continue
        cuts.append({"t": t, "score": round(s, 3)})
    return cuts


def font_arg():
    for f in FONT_CANDIDATES:
        if Path(f).exists():
            return "fontfile='" + f.replace(":", r"\:") + "':"
    return ""


def frames_and_sheets(video: Path, out: Path, meta: dict, every: float):
    portrait = (meta["height"] or 0) > (meta["width"] or 1)
    tw, cols, rows = (270, 7, 4) if portrait else (384, 5, 6)
    d = out / "frames" / "every"
    d.mkdir(parents=True, exist_ok=True)
    for old in d.glob("*.jpg"):
        old.unlink()
    rate = "1" if every == 1 else f"1/{every}"
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(video), "-vf", f"fps={rate},scale=540:-2",
         "-q:v", "3", str(d / "f_%04d.jpg")])
    n = len(list(d.glob("*.jpg")))
    per = cols * rows
    sheets = math.ceil(n / per)
    for old in out.glob("contact_*.jpg"):
        old.unlink()
    size = 22 if portrait else 20
    label = f"drawtext={font_arg()}text='%{{pts\\:hms}}':x=8:y=8:fontsize={size}:fontcolor=yellow:box=1:boxcolor=black@0.6,"
    base = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(video), "-frames:v", str(sheets), "-q:v", "3"]
    r = run(base + ["-vf", f"fps={rate},scale={tw}:-2,{label}tile={cols}x{rows}", "contact_%d.jpg"], cwd=out, check=False)
    if r.returncode != 0:  # drawtext unavailable in this ffmpeg build: plain sheets
        run(base + ["-vf", f"fps={rate},scale={tw}:-2,tile={cols}x{rows}", "contact_%d.jpg"], cwd=out)
    return {"frames": n, "every_s": every, "sheets": sheets, "per_sheet": per, "grid": f"{cols}x{rows}"}


def grab(video: Path, t: float, dest: Path):
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", f"{max(t, 0):.3f}", "-i", str(video),
         "-frames:v", "1", "-q:v", "2", str(dest)])


def keyframes(video: Path, out: Path, sentences, cuts, duration):
    kd, cd = out / "frames" / "key", out / "frames" / "cuts"
    for d in (kd, cd):
        d.mkdir(parents=True, exist_ok=True)
        for old in d.glob("*.jpg"):
            old.unlink()
    grab(video, 0, kd / "00_frame0.jpg")
    for i, s in enumerate(sentences, 1):
        t = s["start"] + 0.6 * (s["end"] - s["start"])  # labels and payoffs tend to land late in the line
        grab(video, t, kd / f"{i:02d}_{t:06.2f}s.jpg")
    grab(video, max(duration - 0.1, 0), kd / f"{len(sentences) + 1:02d}_last.jpg")
    for c in cuts[:80]:
        grab(video, c["t"] + 0.1, cd / f"cut_{c['t']:07.2f}s.jpg")


# ---------- reports ----------

def fmt_t(t: float) -> str:
    return f"{int(t // 60)}:{t % 60:04.1f}"


def write_summary(out: Path, facts: dict, sentences: list, diffs):
    m, md, ld, tr, cu, fr = (facts[k] for k in ("metadata", "media", "loudness", "transcript", "cuts", "frames"))
    lines = [
        f"# Auto summary: {m.get('title') or out.name}",
        "",
        "Generated by `extract_reference.py`; rerun to refresh. Write the analysis in `README.md`, not here.",
        "",
        "| Fact | Value |", "|---|---|",
        f"| Source | {m.get('url') or m.get('source')} |",
        f"| Channel | {m.get('channel')} ({m.get('uploader_id')}) |",
        f"| Uploaded | {m.get('upload_date')} |",
        f"| Views / likes | {m.get('view_count')} / {m.get('like_count')} |",
        f"| Media | {md['width']}x{md['height']}, {md['fps']} fps, {md['duration']} s, {md['vcodec']} + {md['acodec']} |",
        f"| Loudness | {ld.get('integrated_lufs')} LUFS integrated, LRA {ld.get('lra_lu')} LU, true peak {ld.get('true_peak_dbfs')} dBFS |",
        f"| Transcript | {tr['source']} ({tr['timing']}), {tr['words']} words, {tr['wpm']} wpm |",
        f"| Sentences | {len(sentences)}, mean {tr['mean_sentence_words']} words, max {tr['max_sentence_words']} |",
        f"| Cuts (scene score >= {cu['threshold']}) | {len(cu['list'])}; max score {cu['max_score']}; mean shot {cu['mean_shot_s']} s |",
        f"| Frames | {fr['frames']} every {fr['every_s']} s, {fr['sheets']} contact sheets ({fr['grid']}) |",
        "",
        "## Sentence-timed transcript", "", "| Time | Words | Line |", "|---|---|---|",
    ]
    lines += [f"| {fmt_t(s['start'])} | {s['words']} | {s['text']} |" for s in sentences]
    if cu["list"]:
        lines += ["", "## Cuts", "", ", ".join(fmt_t(c["t"]) for c in cu["list"])]
    if diffs is not None:
        lines += ["", "## Captions vs Whisper (confirm each against on-screen text and audio)", ""]
        lines += [f"- {fmt_t(d['t'])}: captions \"{d['captions']}\" / whisper \"{d['whisper']}\"" for d in diffs] or ["- No differences."]
    if m.get("chapters"):
        lines += ["", "## Chapters", ""] + [f"- {fmt_t(c['start_time'])} {c['title']}" for c in m["chapters"]]
    if m.get("description"):
        lines += ["", "## Description", "", "```text", m["description"].strip(), "```"]
    (out / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


README_SKELETON = """# Reference: {title}

- URL: {url}
- Facts, transcript, cuts and description: [summary.md](summary.md) (auto-generated)

> **Reference only.** The video, frames and transcript are third-party material kept for study. Do not ship, re-edit, trace or quote them in our films.

## Script (corrected)

<!-- Start from summary.md's table. Fix caption errors confirmed by on-screen text, audio or Whisper. -->

## Narration style

## Beat sheet / frames

| Time | Beat | Visual (key frame) | Camera / cut |
|---|---|---|---|

## On-screen text system

## Visual style

## Audio

## Takeaways for our channels
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("source", help="YouTube (or any yt-dlp supported) URL, or a local video file")
    ap.add_argument("--out", help="output folder (default docs/references/<slug>)")
    ap.add_argument("--slug", help="folder name under docs/references (default: from the title)")
    ap.add_argument("--lang", default="en", help="caption language (default en)")
    ap.add_argument("--whisper", action="store_true", help="also transcribe locally and diff against the captions")
    ap.add_argument("--whisper-model", default="small", help="faster-whisper model: tiny, base, small, medium, large-v3")
    ap.add_argument("--every", type=float, default=1.0, help="seconds between sampled frames (default 1)")
    ap.add_argument("--cut-threshold", type=float, default=0.3, help="scene score treated as a cut (default 0.3)")
    ap.add_argument("--max-height", type=int, default=1920, help="download cap on either side in px (default 1920)")
    ap.add_argument("--cookies-from-browser", help="passed to yt-dlp for gated videos, e.g. edge or chrome")
    ap.add_argument("--force", action="store_true", help="re-download even if video.mp4 exists")
    a = ap.parse_args()

    local = Path(a.source)
    is_file = local.is_file()
    if a.out:
        out = Path(a.out)
    else:
        name = a.slug
        if not name and is_file:
            name = slugify(local.stem)
        elif not name:
            r = ytdlp(["--no-playlist", "--skip-download", "--print", "%(title)s", a.source], cwd=ROOT)
            name = slugify(r.stdout.strip().splitlines()[-1])
        out = DEFAULT_PARENT / name
    out = out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    print(f"-> {out}")

    info = {}
    if is_file:
        video = local.resolve()
        meta = {"title": local.stem, "source": str(video)}
    else:
        video = out / "video.mp4"
        if a.force or not video.exists():
            print("1/7 download (yt-dlp): video, metadata, captions")
            cap = a.max_height
            cookies = ["--cookies-from-browser", a.cookies_from_browser] if a.cookies_from_browser else []
            ytdlp(["--no-playlist", "--write-info-json", "--write-subs", "--write-auto-subs",
                   "--sub-langs", f"{a.lang}.*,{a.lang}", "--sub-format", "vtt/best", "--convert-subs", "vtt",
                   "-f", f"bv*[height<=?{cap}][width<=?{cap}]+ba/b", "--merge-output-format", "mp4",
                   "-o", "video.%(ext)s"] + cookies + [a.source], cwd=out)
        else:
            print("1/7 download: video.mp4 exists, reusing it (--force to refetch)")
        info_file = out / "video.info.json"
        info = json.loads(info_file.read_text(encoding="utf-8")) if info_file.exists() else {}
        keep = ["title", "channel", "uploader_id", "upload_date", "duration", "view_count", "like_count", "comment_count",
                "description", "tags", "categories", "chapters", "webpage_url"]
        meta = {k: info.get(k) for k in keep}
        meta["url"] = info.get("webpage_url") or a.source

    print("2/7 probe + loudness")
    media = probe(video)
    loud = loudness(video) if media["acodec"] else {}

    print("3/7 transcript")
    words, source, timing = [], "none", "none"
    cap_file, cap_kind = pick_caption(out, info, a.lang) if not is_file else (None, None)
    if cap_file:
        words, timing = parse_vtt(cap_file)
        source = f"{cap_kind} captions ({cap_file.name})"
    diffs = None
    if a.whisper or not words:
        print(f"   whisper ({a.whisper_model}) ...")
        wwords, used = whisper_words(video, a.whisper_model, a.lang)
        if wwords is not None:
            (out / "whisper.words.json").write_text(json.dumps(wwords, indent=0), encoding="utf-8")
            if words:
                diffs = diff_transcripts(words, wwords)
            else:
                words, source, timing = wwords, f"whisper {used}", "word-timed"
    (out / "words.json").write_text(json.dumps(words, indent=0), encoding="utf-8")
    sentences = sentences_from(words, media["duration"])
    (out / "sentences.json").write_text(json.dumps(sentences, indent=1), encoding="utf-8")
    (out / "transcript.txt").write_text("\n".join(s["text"] for s in sentences) + "\n", encoding="utf-8")
    spoken = sum(s["words"] for s in sentences)

    print("4/7 scene scores + cuts")
    scores = scene_scores(video, out)
    cuts = cuts_from(scores, a.cut_threshold)
    bounds = [0.0] + [c["t"] for c in cuts] + [media["duration"]]
    shots = [b - s for s, b in zip(bounds, bounds[1:])]

    print("5/7 frames + contact sheets")
    frames = frames_and_sheets(video, out, media, a.every)

    print("6/7 keyframes (frame 0, one per sentence, last frame, each cut)")
    keyframes(video, out, sentences, cuts, media["duration"])

    print("7/7 reports")
    facts = {
        "metadata": meta, "media": media, "loudness": loud,
        "transcript": {
            "source": source, "timing": timing, "words": spoken, "whisper_diffs": len(diffs) if diffs is not None else None,
            "wpm": round(spoken / (media["duration"] / 60)) if media["duration"] else None,
            "mean_sentence_words": round(spoken / len(sentences), 1) if sentences else 0,
            "max_sentence_words": max((s["words"] for s in sentences), default=0),
        },
        "cuts": {"threshold": a.cut_threshold, "list": cuts, "max_score": round(max((s for _, s in scores), default=0), 3),
                 "mean_shot_s": round(sum(shots) / len(shots), 2) if shots else None},
        "frames": frames,
    }
    (out / "facts.json").write_text(json.dumps(facts, indent=1), encoding="utf-8")
    write_summary(out, facts, sentences, diffs)
    if diffs is not None:
        (out / "transcript-diff.json").write_text(json.dumps(diffs, indent=1), encoding="utf-8")
    readme = out / "README.md"
    if not readme.exists():
        readme.write_text(README_SKELETON.format(title=meta.get("title"), url=meta.get("url") or meta.get("source")), encoding="utf-8")

    print(f"\nDone: {out}")
    print(f"  {media['width']}x{media['height']} {media['fps']} fps {media['duration']} s | {loud.get('integrated_lufs')} LUFS")
    print(f"  transcript: {source}, {spoken} words, {facts['transcript']['wpm']} wpm, {len(sentences)} sentences")
    print(f"  cuts: {len(cuts)} (max score {facts['cuts']['max_score']}) | sheets: {frames['sheets']}"
          f" | caption/whisper diffs: {len(diffs) if diffs is not None else 'n/a'}")


if __name__ == "__main__":
    main()
