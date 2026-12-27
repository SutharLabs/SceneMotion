"""Channel profiles and named workflows: list, show, new, check, and the plan/stamp steps behind scripts\\new-video.ps1.

  python scripts/channels.py channel list|show <id>|new <id> --name N|check [--json]
  python scripts/channels.py workflow list|show <id>|check [--json]
  python scripts/channels.py plan --name N [--channel C] [--workflow W] [--format long|short] [--style S]
  python scripts/channels.py stamp --plan <plan.json>

No third-party dependencies: the schema subset used by channels/ and workflows/ is validated here.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from pathlib import Path

WS = Path(__file__).resolve().parents[1]
CHANNELS = WS / "channels"
WORKFLOWS = WS / "workflows" / "workflows.json"
SKILLS = WS / ".github" / "skills"
ID = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
ASPECT = {"long": "16:9", "short": "9:16"}

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


class Fail(Exception):
    pass


def read_json(p: Path):
    return json.loads(p.read_text(encoding="utf-8-sig"))


def write_json(p: Path, data) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(p)


# ---------- minimal JSON Schema (2020-12 subset) ----------
def validate(schema: dict, value, root: dict | None = None, at: str = "$") -> list[str]:
    root = root or schema
    errs: list[str] = []
    if "$ref" in schema:
        ref = schema["$ref"]
        if not ref.startswith("#/"):
            return [f"{at}: unsupported $ref {ref}"]
        node = root
        for part in ref[2:].split("/"):
            node = node[part]
        return validate(node, value, root, at)
    if "anyOf" in schema:
        if all(validate(s, value, root, at) for s in schema["anyOf"]):
            errs.append(f"{at}: matches none of the allowed forms")
    if "const" in schema and value != schema["const"]:
        errs.append(f"{at}: must be {schema['const']!r}")
    if "enum" in schema and value not in schema["enum"]:
        errs.append(f"{at}: must be one of {schema['enum']}")
    t = schema.get("type")
    kinds = {"object": dict, "array": list, "string": str, "boolean": bool, "null": type(None)}
    if t == "integer":
        if not (isinstance(value, int) and not isinstance(value, bool)):
            return errs + [f"{at}: must be an integer"]
    elif t == "number":
        if not (isinstance(value, (int, float)) and not isinstance(value, bool)):
            return errs + [f"{at}: must be a number"]
    elif t in kinds and not isinstance(value, kinds[t]):
        return errs + [f"{at}: must be {t}"]
    if isinstance(value, str):
        if "minLength" in schema and len(value) < schema["minLength"]:
            errs.append(f"{at}: too short")
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            errs.append(f"{at}: longer than {schema['maxLength']}")
        if "pattern" in schema and not re.search(schema["pattern"], value):
            errs.append(f"{at}: {value!r} does not match {schema['pattern']}")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errs.append(f"{at}: below {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            errs.append(f"{at}: above {schema['maximum']}")
    if isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            errs.append(f"{at}: needs at least {schema['minItems']} items")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            errs.append(f"{at}: at most {schema['maxItems']} items")
        if schema.get("uniqueItems") and len({json.dumps(v, sort_keys=True) for v in value}) != len(value):
            errs.append(f"{at}: items must be unique")
        if "items" in schema:
            for i, v in enumerate(value):
                errs += validate(schema["items"], v, root, f"{at}[{i}]")
    if isinstance(value, dict):
        for k in schema.get("required", []):
            if k not in value:
                errs.append(f"{at}: missing {k}")
        if "minProperties" in schema and len(value) < schema["minProperties"]:
            errs.append(f"{at}: needs at least {schema['minProperties']} keys")
        props = schema.get("properties", {})
        for k, v in value.items():
            if "propertyNames" in schema:
                errs += validate(schema["propertyNames"], k, root, f"{at}.{k} (name)")
            if k in props:
                errs += validate(props[k], v, root, f"{at}.{k}")
            elif schema.get("additionalProperties") is False:
                errs.append(f"{at}: unknown key {k}")
            elif isinstance(schema.get("additionalProperties"), dict):
                errs += validate(schema["additionalProperties"], v, root, f"{at}.{k}")
    return errs


# ---------- catalogue readers ----------
def front_matter(p: Path) -> dict:
    text = p.read_text(encoding="utf-8-sig")
    m = re.match(r"^---\r?\n(.*?)\r?\n---", text, re.S)
    out: dict = {}
    if not m:
        return out
    for line in m.group(1).splitlines():
        km = re.match(r"^([a-z][a-z-]*):\s*(.*)$", line)
        if not km:
            continue
        k, v = km.group(1), km.group(2).strip()
        if v.startswith("[") and v.endswith("]"):
            out[k] = [x.strip() for x in v[1:-1].split(",") if x.strip()]
        else:
            out[k] = v
    return out


_cards: dict | None = None


def style_cards() -> dict:
    global _cards
    if _cards is None:
        _cards = {}
        for p in list((WS / "styles").glob("*.md")) + list(SKILLS.glob("*/style.md")):
            fm = front_matter(p)
            if fm.get("style"):
                fm["_path"] = p.relative_to(WS).as_posix()
                _cards[fm["style"]] = fm
    return _cards


def skill_exists(sid: str) -> bool:
    return (SKILLS / sid / "SKILL.md").is_file()


def load_workflows() -> dict:
    return read_json(WORKFLOWS)


def channel_dirs() -> list[Path]:
    return sorted(d for d in CHANNELS.iterdir() if d.is_dir() and not d.name.startswith(("_", ".")) and (d / "channel.json").is_file())


def load_channel(cid: str) -> dict:
    if not ID.match(cid or ""):
        raise Fail(f"invalid channel id {cid!r}")
    p = CHANNELS / cid / "channel.json"
    if not p.is_file():
        known = ", ".join(d.name for d in channel_dirs()) or "none"
        raise Fail(f"no channel profile channels/{cid}/channel.json (known: {known}); create one with scripts\\channel.ps1 new {cid} -Name \"...\"")
    return read_json(p)


# ---------- checks ----------
def check_channel(cid: str, ch: dict, wf: dict, schema: dict) -> list[str]:
    errs = [f"channels/{cid}: {e}" for e in validate(schema, ch)]
    pre = f"channels/{cid}"
    if ch.get("id") != cid:
        errs.append(f"{pre}: id {ch.get('id')!r} must equal the folder name")
    if ch.get("style") and ch["style"] not in style_cards():
        errs.append(f"{pre}: style {ch['style']!r} has no style card")
    names = wf.get("workflows", {})
    for w in ch.get("workflows", []):
        if w not in names:
            errs.append(f"{pre}: unknown workflow {w!r}")
    dw = ch.get("defaultWorkflow")
    if dw and dw not in names:
        errs.append(f"{pre}: unknown defaultWorkflow {dw!r}")
    if dw and ch.get("workflows") and dw not in ch["workflows"]:
        errs.append(f"{pre}: defaultWorkflow {dw!r} is not in workflows")
    if ch.get("rules") and not skill_exists(ch["rules"]):
        errs.append(f"{pre}: rules skill .github/skills/{ch['rules']}/SKILL.md not found")
    for key in ("scaffold", "voiceSample", "guidance"):
        if ch.get(key) and not (WS / ch[key]).is_file():
            errs.append(f"{pre}: {key} {ch[key]} not found")
    for i, ref in enumerate(ch.get("references") or []):
        if not (WS / ref["path"]).exists():
            errs.append(f"{pre}: references[{i}].path {ref['path']} not found")
        if ref.get("style") and ref["style"] not in style_cards():
            errs.append(f"{pre}: references[{i}].style {ref['style']!r} is not a style card")
    for key in ("logo", "logoMark"):
        v = ch.get("identity", {}).get(key)
        if v and not (WS / v).is_file():
            errs.append(f"{pre}: identity.{key} {v} not found")
    return errs


def check_workflows(wf: dict) -> list[str]:
    errs = [f"workflows.json: {e}" for e in validate(read_json(WORKFLOWS.parent / "workflows.schema.json"), wf)]
    cards = style_cards()
    for wid, w in wf.get("workflows", {}).items():
        for s in dict.fromkeys(([w.get("defaultStyle")] if w.get("defaultStyle") else []) + w.get("styles", [])):
            if s not in cards:
                errs.append(f"workflow {wid}: style {s!r} has no style card")
        if w.get("defaultStyle") and w.get("styles") and w["defaultStyle"] not in w["styles"]:
            errs.append(f"workflow {wid}: defaultStyle must be listed in styles")
        if w.get("preferDefaultStyle") and not w.get("defaultStyle"):
            errs.append(f"workflow {wid}: preferDefaultStyle needs a defaultStyle")
        for s in w.get("skills", []):
            if not skill_exists(s):
                errs.append(f"workflow {wid}: skill {s!r} not found")
        for st in w.get("steps", []):
            if st not in wf.get("steps", {}):
                errs.append(f"workflow {wid}: unknown step {st!r}")
    return errs


# ---------- planning ----------
def resolve_style(explicit: str | None, ch: dict | None, wid: str, w: dict) -> tuple[str | None, str]:
    if explicit:
        return explicit, "requested"
    if w.get("scaffold") == "folder":
        return None, "workflow needs no style"
    if w.get("preferDefaultStyle") and w.get("defaultStyle"):
        return w["defaultStyle"], f"workflow {wid} default"
    if ch and ch.get("style"):
        s = ch["style"]
        if not w.get("styles") or s in w["styles"] or wid in ch.get("workflows", []):
            return s, f"channel {ch['id']}"
    if w.get("defaultStyle"):
        return w["defaultStyle"], f"workflow {wid} default"
    if ch and ch.get("style"):
        return ch["style"], f"channel {ch['id']}"
    raise Fail(f"workflow {wid} has no default style; pass -Style")


def script_params(rel: str) -> set[str]:
    text = (WS / rel.replace("\\", "/")).read_text(encoding="utf-8-sig", errors="replace")
    head = text.split(")\n", 1)[0] if "param(" in text else ""
    return set(re.findall(r"\$([A-Za-z]+)", head))


def card_command(raw: str, name: str, project: str, fmt: str, cid: str | None) -> tuple[list[str] | None, str]:
    """Turn a card's scaffold/setup prose into an argv when it is one of the two known forms; else (None, prose)."""
    if not raw or raw.strip().lower().startswith("none"):
        return None, ""
    s = re.sub(r"\s*\(.*$", "", raw).strip()  # drop trailing parenthetical notes
    if fmt == "short":
        s = s.replace("[-Resolution portrait]", "-Resolution portrait")
    s = re.sub(r"\s*\[[^\]]*\]", "", s).strip()
    toks = s.split()
    if not toks:
        return None, raw
    script = toks[0].replace("/", "\\")
    if script == "scripts\\new-project.ps1" and "<name>" in toks:
        toks = [script] + [name if t == "<name>" else t for t in toks[1:]]
        if fmt == "short" and "-Resolution" not in toks:
            toks += ["-Resolution", "portrait"]
        if cid:
            toks += ["-Channel", cid]
        return (toks, "") if not any("<" in t for t in toks) else (None, raw)
    if re.match(r"^\.github\\skills\\[a-z0-9-]+\\scripts\\setup\.ps1$", script) and toks[1:3] == ["-Project", "<name>"]:
        argv = [script, "-Project", project]
        params = script_params(script)
        if cid and "Channel" in params:
            argv += ["-Channel", cid]
        if "Format" in params:
            argv += ["-Format", fmt]
        return argv, ""
    return None, raw


def plan(name: str, cid: str | None, wid: str | None, fmt: str | None, style: str | None) -> dict:
    if not ID.match(name):
        raise Fail("name must be kebab-case")
    wf = load_workflows()
    ch = load_channel(cid) if cid else None
    wid = wid or (ch or {}).get("defaultWorkflow") or "explainer-short"
    if wid not in wf["workflows"]:
        raise Fail(f"unknown workflow {wid!r}; see scripts\\workflow.ps1")
    w = wf["workflows"][wid]
    if ch and ch.get("workflows") and wid not in ch["workflows"]:
        notes = [f"workflow {wid} is not in {cid}'s workflows list; using it because it was requested"]
    else:
        notes = []
    if not fmt:
        if w["formats"] == ["9:16"]:
            fmt = "short"
        else:
            fmt = (ch or {}).get("defaultFormat") or ("short" if w["formats"][0] == "9:16" else "long")
    if ch and fmt not in ch.get("formats", {}):
        raise Fail(f"channel {cid} has no {fmt} format")
    if ASPECT[fmt] not in w["formats"]:
        notes.append(f"workflow {wid} lists {w['formats']}, not {ASPECT[fmt]}")
    sid, why = resolve_style(style, ch, wid, w)
    card = style_cards().get(sid) if sid else None
    if sid and not card:
        raise Fail(f"style {sid!r} has no style card (scripts\\style.ps1)")
    if card and ASPECT[fmt] not in card.get("formats", []):
        notes.append(f"style {sid} lists {card.get('formats')}, not {ASPECT[fmt]}")
    project = f"{cid}\\{name}" if cid else name
    if (WS / "projects" / project).exists():
        raise Fail(f"projects\\{project} already exists")
    steps: list[dict] = []
    manual: list[str] = []
    use_channel_scaffold = bool(ch and ch.get("scaffold") and (sid == ch.get("style")))
    if use_channel_scaffold:
        params = script_params(ch["scaffold"])
        argv = [ch["scaffold"].replace("/", "\\"), "-Name", name]
        argv += ["-Formats", fmt] if "Formats" in params else (["-Format", fmt] if "Format" in params else [])
        steps.append({"kind": "scaffold", "argv": argv})
    elif card:
        argv, prose = card_command(card.get("scaffold", ""), name, project, fmt, cid)
        if argv:
            steps.append({"kind": "scaffold", "argv": argv})
        else:
            raise Fail(f"style {sid} scaffold is not automatable: {prose or 'none'}; scaffold by hand")
        argv, prose = card_command(card.get("setup", ""), name, project, fmt, cid)
        if argv:
            steps.append({"kind": "setup", "argv": argv})
        elif prose:
            manual.append(f"setup ({sid}): {prose}")
    else:
        steps.append({"kind": "folder"})
    skills = []
    for s in ([ch["rules"]] if ch and ch.get("rules") else []) + (card.get("skills", []) if card else []) + w.get("skills", []):
        if s not in skills:
            skills.append(s)
    result = {
        "name": name, "project": project, "channel": cid, "workflow": wid, "format": fmt, "aspect": ASPECT[fmt],
        "style": sid, "styleCard": card["_path"] if card else None, "styleReason": why, "engine": card.get("engine") if card else None,
        "channelScaffold": use_channel_scaffold, "commands": steps, "manual": manual, "skills": skills,
        "steps": [{"id": s, "do": wf["steps"][s]} for s in w["steps"]], "notes": notes,
    }
    if w.get("delivery"):
        result["delivery"] = w["delivery"]
    return result


def set_row(text: str, field: str, value: str) -> str:
    pat = re.compile(r"(?m)^\| " + re.escape(field) + r"[^|]*\|.*$")
    return pat.sub(lambda m: m.group(0).split("|")[0] + "| " + m.group(0).split("|")[1].strip() + " | " + value + " |", text, count=1)


def stamp(pl: dict) -> list[str]:
    root = WS / "projects" / pl["project"]
    if not root.is_dir():
        raise Fail(f"projects\\{pl['project']} was not created")
    done = []
    ch = load_channel(pl["channel"]) if pl.get("channel") else None
    if ch and not pl.get("channelScaffold"):
        if (root / "remotion.config.ts").exists():
            dest = root / "public" / "channel"
        elif (root / "index.html").exists() or (root / "hyperframes.json").exists() or (root / "assets").is_dir():
            dest = root / "assets" / "channel"
        else:
            dest = root / "channel"
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(CHANNELS / ch["id"] / "channel.json", dest / "channel.json")
        brand = CHANNELS / ch["id"] / "brand"
        if brand.is_dir():
            for f in brand.iterdir():
                if f.is_file():
                    shutil.copyfile(f, dest / f.name)
        pl["installedProfile"] = dest.relative_to(root).as_posix()
        done.append(f"channel profile snapshot -> {pl['installedProfile']}/")
    docs = root / "docs"
    docs.mkdir(exist_ok=True)
    write_json(docs / "production.json", {k: v for k, v in pl.items() if k not in ("commands",)})
    lines = [f"# Workflow: {pl['workflow']}", "", f"Channel `{pl['channel'] or 'none'}` · style `{pl['style'] or 'none'}` · {pl['format']} ({pl['aspect']})", "",
             "Skills to load, in order: " + ", ".join(f"`{s}`" for s in pl["skills"]), ""]
    lines += [f"- [ ] **{s['id']}**: {s['do']}" for s in pl["steps"]]
    if pl["manual"]:
        lines += ["", "Manual setup still to do:"] + [f"- {m}" for m in pl["manual"]]
    (docs / "workflow.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    done.append("docs/workflow.md + docs/production.json")
    brief = docs / "brief.md"
    if ch and brief.is_file() and not pl.get("channelScaffold"):
        t = brief.read_text(encoding="utf-8")
        fmtd = ch["formats"][pl["format"]]
        delivery = pl.get("delivery", {})
        export = delivery.get("export", fmtd["export"])
        v = ch.get("voice", {})
        voice = f"Kokoro `{v.get('name', '')}` lang {v.get('lang', 'a')} speed {v.get('speed', 1)}" if v else ""
        if delivery.get("voiceover") == "none":
            voice = "None by default. Use timed Foley. Add narration when selected in the approved brief."
        rows = {
            "Audience": ch.get("audience", ""),
            "Style card": f"`{pl['styleCard']}`",
            "Engine": pl["engine"] or "",
            "Format(s)": f"{pl['aspect']} {fmtd['design'][0]}×{fmtd['design'][1]} design → {export[0]}×{export[1]} export, {fmtd['fps']} fps",
            "Brand preset": f"`channels/{ch['id']}/channel.json` identity (installed in `{pl.get('installedProfile', '')}/`)",
            "Channel / profile": f"{ch['name']} (`channels/{ch['id']}/channel.json`); workflow `{pl['workflow']}`" + (f"; rules skill `{ch['rules']}`" if ch.get("rules") else ""),
            "Voiceover": voice,
        }
        for k, val in rows.items():
            if val:
                t = set_row(t, k, val)
        brief.write_text(t, encoding="utf-8")
        done.append("docs/brief.md filled from the profile")
    return done


# ---------- commands ----------
def cmd_channel(a) -> int:
    wf = load_workflows()
    if a.action == "list":
        rows = []
        for d in channel_dirs():
            ch = read_json(d / "channel.json")
            rows.append({"id": d.name, "name": ch.get("name"), "style": ch.get("style"), "defaultWorkflow": ch.get("defaultWorkflow"),
                         "rules": ch.get("rules"), "private": ch.get("private", True)})
        if a.json:
            print(json.dumps(rows, indent=2, ensure_ascii=False))
        else:
            for r in rows:
                print(f"{r['id']:<24} {r['name']:<26} style {r['style']:<24} workflow {r['defaultWorkflow'] or '-':<18} rules {r['rules'] or '-'}")
            print(f"({len(rows)} channels)   details: scripts\\channel.ps1 show <id>   new: scripts\\channel.ps1 new <id> -Name \"...\"")
        return 0
    if a.action == "show":
        ch = load_channel(a.id)
        names = ch.get("workflows") or list(wf["workflows"])
        out = {"profile": f"channels/{a.id}/channel.json", "name": ch["name"], "style": ch["style"],
               "styleCard": style_cards().get(ch["style"], {}).get("_path"), "rules": ch.get("rules"),
               "guidance": ch.get("guidance"), "notes": ch.get("notes"), "references": ch.get("references") or [],
               "scaffold": ch.get("scaffold") or "scripts/new-video.ps1", "defaultWorkflow": ch.get("defaultWorkflow"),
               "workflows": {w: wf["workflows"][w]["title"] for w in names if w in wf["workflows"]},
               "formats": ch["formats"], "voice": ch.get("voice"), "identity": ch.get("identity"),
               "problems": check_channel(a.id, ch, wf, read_json(CHANNELS / "channel.schema.json"))}
        print(json.dumps(out, indent=2, ensure_ascii=False))
        return 0
    if a.action == "new":
        if not ID.match(a.id or ""):
            raise Fail("channel id must be kebab-case")
        dest = CHANNELS / a.id
        if dest.exists():
            raise Fail(f"channels/{a.id} already exists")
        ch = read_json(CHANNELS / "_template" / "channel.json")
        ch["id"], ch["name"] = a.id, a.name
        ch["identity"]["name"] = a.name
        ch["voiceSample"] = f"channels/{a.id}/voice-sample.md"
        if a.style:
            if a.style not in style_cards():
                raise Fail(f"unknown style {a.style}")
            ch["style"] = a.style
        if a.workflow:
            if a.workflow not in wf["workflows"]:
                raise Fail(f"unknown workflow {a.workflow}")
            ch["defaultWorkflow"] = a.workflow
            if ch.get("workflows") and a.workflow not in ch["workflows"]:
                ch["workflows"].append(a.workflow)
        if a.voice:
            ch["voice"]["name"] = a.voice
        if a.format:
            ch["defaultFormat"] = a.format
        for key in ("audience", "promise", "description"):
            if getattr(a, key):
                ch[key] = getattr(a, key)
        (dest / "brand").mkdir(parents=True)
        if a.logo:
            src = Path(a.logo)
            if not src.is_file():
                shutil.rmtree(dest)
                raise Fail(f"logo {a.logo} not found")
            shutil.copyfile(src, dest / "brand" / ("logo" + src.suffix.lower()))
            ch["identity"]["logo"] = f"channels/{a.id}/brand/logo{src.suffix.lower()}"
        else:
            ch["identity"].pop("logo", None)
        (dest / "voice-sample.md").write_text(
            f"# {a.name} voice sample\n\nPaste 150-300 words of narration you like (your own writing). The Humanizer pass matches its rhythm and word choice.\n",
            encoding="utf-8")
        write_json(dest / "channel.json", ch)
        print(f"created channels/{a.id}/ (channel.json, brand/, voice-sample.md). Edit identity colours, fonts and voice, then: scripts\\channel.ps1 check")
        return 0
    if a.action == "check":
        schema = read_json(CHANNELS / "channel.schema.json")
        errs = check_workflows(wf)
        ids = [d.name for d in channel_dirs()]
        for cid in ids:
            errs += check_channel(cid, read_json(CHANNELS / cid / "channel.json"), wf, schema)
        tmpl = read_json(CHANNELS / "_template" / "channel.json")
        errs += [f"channels/_template: {e}" for e in validate(schema, tmpl)]
        if a.json:
            print(json.dumps({"channels": ids, "workflows": list(wf["workflows"]), "errors": errs}, indent=2))
        else:
            for e in errs:
                print("ERROR", e)
            print(f"{len(ids)} channels, {len(wf['workflows'])} workflows, {len(errs)} problems")
        return 1 if errs else 0
    raise Fail(a.action)


def cmd_workflow(a) -> int:
    wf = load_workflows()
    if a.action == "list" or not a.id and a.action != "check":
        if a.json:
            print(json.dumps({k: {"title": v["title"], "summary": v["summary"], "formats": v["formats"], "defaultStyle": v["defaultStyle"]}
                              for k, v in wf["workflows"].items()}, indent=2, ensure_ascii=False))
        else:
            for k, v in wf["workflows"].items():
                print(f"{k:<20} {'/'.join(v['formats']):<16} {v['defaultStyle'] or '-':<22} {v['summary']}")
            print("details: scripts\\workflow.ps1 <workflow>   start: scripts\\new-video.ps1 -Channel <id> -Name <name> -Workflow <workflow>")
        return 0
    if a.action == "check":
        errs = check_workflows(wf)
        for e in errs:
            print("ERROR", e)
        print(f"{len(wf['workflows'])} workflows, {len(errs)} problems")
        return 1 if errs else 0
    if a.id not in wf["workflows"]:
        raise Fail(f"unknown workflow {a.id!r}")
    w = dict(wf["workflows"][a.id])
    w["steps"] = [{"id": s, "do": wf["steps"].get(s, "?")} for s in w["steps"]]
    if a.json:
        print(json.dumps({a.id: w}, indent=2, ensure_ascii=False))
    else:
        print(f"{a.id}: {w['title']}\n  {w['summary']}\n  formats {', '.join(w['formats'])}; default style {w['defaultStyle'] or '-'}"
              f"; styles {', '.join(w['styles']) or '(any / chosen per project)'}\n  skills {', '.join(w['skills'])}\n  steps:")
        for i, s in enumerate(w["steps"], 1):
            print(f"   {i:>2}. {s['id']}: {s['do']}")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("channel")
    c.add_argument("action", choices=["list", "show", "new", "check"], nargs="?", default="list")
    c.add_argument("id", nargs="?")
    for k in ("name", "style", "workflow", "logo", "voice", "audience", "promise", "description"):
        c.add_argument(f"--{k}")
    c.add_argument("--format", choices=["long", "short"])
    c.add_argument("--json", action="store_true")
    w = sub.add_parser("workflow")
    w.add_argument("action", nargs="?", default="list")
    w.add_argument("id", nargs="?")
    w.add_argument("--json", action="store_true")
    p = sub.add_parser("plan")
    p.add_argument("--name", required=True)
    p.add_argument("--channel")
    p.add_argument("--workflow")
    p.add_argument("--format", choices=["long", "short"])
    p.add_argument("--style")
    s = sub.add_parser("stamp")
    s.add_argument("--plan", required=True)
    a = ap.parse_args(argv)
    try:
        if a.cmd == "channel":
            if a.action in ("show", "new") and not a.id:
                raise Fail(f"channel {a.action} needs an id")
            if a.action == "new" and not a.name:
                raise Fail("channel new needs --name")
            return cmd_channel(a)
        if a.cmd == "workflow":
            if a.action not in ("list", "check", "show"):
                a.id, a.action = a.action, "show"
            return cmd_workflow(a)
        if a.cmd == "plan":
            print(json.dumps(plan(a.name, a.channel, a.workflow, a.format, a.style), indent=2, ensure_ascii=False))
            return 0
        if a.cmd == "stamp":
            for line in stamp(read_json(Path(a.plan))):
                print("  " + line)
            return 0
    except Fail as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 1


if __name__ == "__main__":
    sys.exit(main())
