"""Voiceover from a script: one WAV per paragraph plus a timing manifest.

Script format: plain text, paragraphs separated by a blank line. An optional
"[id]" on the first line of a paragraph names the clip (default: vo01, vo02...).
A "(style)" right after the id, e.g. "[s1a] (excited, faster) Text...", is sent as a style
instruction to engines that support it (VoxCPM2, VoiceStudio); Kokoro ignores it.

Engines:
    kokoro (default)  local, fast, 54 preset voices, no cloning
        uv run tts.py script.txt --voice am_michael --speed 1.05 --words
        uv run tts.py script.txt --voice am_fenrir --speed 1.05 --pause 0.45 --words   (a breath between sentences)
    voxcpm            local VoxCPM2 (Apache-2.0): clone YOUR voice from a recording, or design a voice from text
        uv run tts.py script.txt --engine voxcpm --ref me.wav --ref-text "exact words I said" --words
        uv run tts.py script.txt --engine voxcpm --describe "warm, clear male narrator, calm" --words
    endpoint          any OpenAI-compatible server, e.g. the VoiceStudio desktop app (http://localhost:3900/v1)
        uv run tts.py script.txt --endpoint http://localhost:3900/v1 --model voxcpm2 --voice "My Voice" --words

Writes <out>/<id>.wav, <out>/vo.json (and vo.js for HyperFrames/p5):
  {"sampleRate", "gap", "total", "clips":[{"id","text","file","start","duration","words":[{"word","start","end"}]}]}
"start" is the clip's offset if clips are laid end to end with --gap seconds between them.

Voiceover runs on this machine by default (--remote off). An explicit --remote auto or --remote <node> can send
the run to a VPN node and collect <out> here. If the node is unavailable, synthesis falls back to this machine.
"""

import argparse
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
import urllib.request
from pathlib import Path

import numpy as np
import soundfile as sf

KOKORO_SR = 24000
# Corporate proxies often block Hugging Face's Xet CDN (HTTP 403); plain HTTPS model downloads work.
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
# Kokoro's one-letter lang codes -> Whisper language codes.
WHISPER_LANG = {"a": "en", "b": "en", "e": "es", "f": "fr", "h": "hi", "i": "it", "j": "ja", "p": "pt", "z": "zh"}


def parse_script(text: str) -> list[tuple[str, str, str]]:
    """-> [(id, spoken text, style or "")]"""
    clips = []
    for i, block in enumerate(re.split(r"\n\s*\n", text.strip()), start=1):
        block = block.strip()
        m = re.match(r"^\[([\w-]+)\]\s*", block)
        cid = m.group(1) if m else f"vo{i:02d}"
        body = " ".join(block[m.end() if m else 0 :].split())
        style = ""
        sm = re.match(r"^\(([^)]{1,200})\)\s*", body)
        if sm:
            style, body = sm.group(1).strip(), body[sm.end() :]
        if body:
            clips.append((cid, body, style))
    return clips


def kokoro_synth(lang: str):
    from kokoro import KPipeline

    pipe = KPipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M")

    def synth(text: str, voice: str, speed: float, style: str = "") -> tuple[np.ndarray, int]:
        parts = [np.asarray(audio) for _, _, audio in pipe(text, voice=voice, speed=speed)]
        return np.concatenate(parts).astype(np.float32), KOKORO_SR

    return synth


def endpoint_synth(base: str, model: str, extra: dict):
    def synth(text: str, voice: str, speed: float, style: str = "") -> tuple[np.ndarray, int]:
        payload = {"model": model, "input": text, "voice": voice, "speed": speed, "response_format": "wav", **extra}
        if style:
            # OpenAI's field; VoiceStudio forwards it as the engine's style instruction.
            payload["instructions"] = style
        req = urllib.request.Request(base.rstrip("/") + "/audio/speech", data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=1800) as resp:
            audio, sr = sf.read(io.BytesIO(resp.read()), dtype="float32")
        return (audio.mean(axis=1) if audio.ndim > 1 else audio), sr

    return synth


def voxcpm_batch(clips, out: Path, args) -> dict[str, tuple[np.ndarray, int]]:
    # VoxCPM2 lives in its own environment (audio/voxcpm); one process loads the model once for all lines.
    lead = f"({args.describe})" if args.describe else ""
    with tempfile.TemporaryDirectory() as tmp:
        jobs = []
        for cid, text, style in clips:
            tag = lead or (f"({style})" if style else "")
            jobs.append({"text": tag + text, "out": str(Path(tmp) / f"{cid}.wav")})
        jf = Path(tmp) / "jobs.json"
        jf.write_text(json.dumps(jobs, ensure_ascii=False), encoding="utf-8")
        cmd = ["uv", "run", "--project", str(Path(__file__).parent / "voxcpm"), "python", str(Path(__file__).parent / "voxcpm" / "synth.py"), str(jf), "--steps", str(args.steps), "--seed", str(args.seed or 42)]
        if args.ref:
            cmd += ["--ref", str(args.ref.resolve())]
            if args.ref_text:
                cmd += ["--ref-text", args.ref_text]
        subprocess.run(cmd, check=True)
        res = {}
        for cid, _, _ in clips:
            audio, sr = sf.read(Path(tmp) / f"{cid}.wav", dtype="float32")
            if args.speed != 1.0:
                # VoxCPM has no speed control: time-stretch (pitch kept) to match --speed.
                import librosa

                audio = librosa.effects.time_stretch(audio, rate=args.speed)
            res[cid] = (audio, sr)
        return res


_NUM = {"zero": "0", "one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9", "ten": "10", "twenty": "20", "fifty": "50", "hundred": "100", "thousand": "1000", "million": "1000000"}


def _wordch(ch: str) -> bool:
    # Letters, digits and combining marks (Devanagari vowel signs are marks, not \w).
    return ch.isalnum() or ch == "'" or unicodedata.category(ch)[0] == "M"


def _trim(w: str) -> str:
    w = unicodedata.normalize("NFC", w)
    i, j = 0, len(w)
    while i < j and not _wordch(w[i]):
        i += 1
    while j > i and not _wordch(w[j - 1]):
        j -= 1
    return w[i:j]


def _norm(w: str) -> str:
    w = unicodedata.normalize("NFC", re.sub(r"(\d),(\d)", r"\1\2", w.lower()))
    c = "".join(ch for ch in w if _wordch(ch) and ch != "\u093c")  # nukta varies between script and Whisper
    return _NUM.get(c, c)


def align_words(text: str, heard: list[dict], duration: float) -> list[dict]:
    """Script words with timings: matched words take Whisper's times; unmatched runs are spread
    (by length) across the gap between their matched neighbours."""
    import difflib

    script = [w for w in text.split() if _trim(w)]
    a = [_norm(w) for w in script]
    b = [_norm(w["word"]) for w in heard]
    times: list[tuple[float, float] | None] = [None] * len(script)
    for blk in difflib.SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks():
        for k in range(blk.size):
            h = heard[blk.b + k]
            times[blk.a + k] = (h["start"], h["end"])
    i = 0
    while i < len(script):
        if times[i] is not None:
            i += 1
            continue
        j = i
        while j < len(script) and times[j] is None:
            j += 1
        t0 = times[i - 1][1] if i > 0 else (heard[0]["start"] if heard else 0.0)
        t1 = times[j][0] if j < len(script) else (heard[-1]["end"] if heard else duration)
        t1 = max(t1, t0 + 0.08 * (j - i))
        weights = [max(1, len(a[k])) for k in range(i, j)]
        acc, total = t0, sum(weights)
        for k, wgt in zip(range(i, j), weights):
            d = (t1 - t0) * wgt / total
            times[k] = (round(acc, 3), round(acc + d, 3))
            acc += d
        i = j
    return [{"word": _trim(w), "start": s, "end": e} for w, (s, e) in zip(script, times)]


def word_times(paths: list[Path], lang: str) -> list[list[dict]]:
    import librosa
    from faster_whisper import WhisperModel

    model = WhisperModel("base", device="cpu", compute_type="int8")
    out = []
    for p in paths:
        # Pass decoded 16 kHz audio: avoids faster-whisper's PyAV decoder, whose API breaks across av releases.
        audio, _ = librosa.load(str(p), sr=16000, mono=True)
        segments, _ = model.transcribe(audio, language=WHISPER_LANG.get(lang, lang), word_timestamps=True)
        out.append([{"word": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)} for s in segments for w in s.words])
    return out


def run_remote(args) -> bool:
    """Run this same command on a remote-render node; True when <out> was produced there and pulled back."""
    scripts = Path(__file__).resolve().parent.parent / ".github" / "skills" / "remote-render" / "scripts"
    if not (scripts / "motion_remote.py").exists():
        return False
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(scripts))
    import motion_remote

    files = {"script.txt": args.script}
    argv = ["@JOB@/script.txt", "--out", "@JOB@/out", "--voice", args.voice, "--lang", args.lang, "--speed", str(args.speed),
            "--gap", str(args.gap), "--pause", str(args.pause), "--engine", args.engine, "--steps", str(args.steps), "--remote", "off"]
    if args.ref:
        files["ref" + args.ref.suffix] = args.ref
        argv += ["--ref", "@JOB@/ref" + args.ref.suffix]
    for flag, val in (("--ref-text", args.ref_text), ("--describe", args.describe), ("--seed", args.seed)):
        if val is not None:
            argv += [flag, str(val)]
    argv += ["--words"] * args.words + ["--raw-words"] * args.raw_words
    node = None if args.remote == "auto" else args.remote
    return motion_remote.tts_remote(argv, files, args.out, node, voxcpm=args.engine == "voxcpm")


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("script", type=Path)
    ap.add_argument("--out", type=Path, default=Path("vo"))
    ap.add_argument("--voice", default="af_heart", help="Kokoro voice (af_heart, af_bella, am_michael, bf_emma...) or, with --endpoint, a voice/profile name")
    ap.add_argument("--lang", default="a", help="language: Kokoro code a=US English, b=UK, h=Hindi, e, f, i, j, p, z (also picks the Whisper language)")
    ap.add_argument("--speed", type=float, default=1.0)
    ap.add_argument("--gap", type=float, default=0.35, help="seconds between clips when laid end to end")
    ap.add_argument("--pause", type=float, default=0.0, help="seconds of silence between sentences inside a line (0 = the engine's own phrasing); e.g. 0.45 so explainers do not feel rushed")
    ap.add_argument("--engine", choices=["kokoro", "voxcpm"], default="kokoro")
    ap.add_argument("--endpoint", help="OpenAI-compatible TTS base URL (e.g. VoiceStudio: http://localhost:3900/v1); overrides --engine")
    ap.add_argument("--model", default="tts-1", help="model sent to --endpoint (VoiceStudio engines: voxcpm2, omnivoice, cosyvoice...)")
    ap.add_argument("--ref", type=Path, help="voxcpm: recording of the voice to clone (10-30 s, clean, one speaker)")
    ap.add_argument("--ref-text", help="voxcpm: exact transcript of --ref (best similarity)")
    ap.add_argument("--describe", help="voxcpm/endpoint: design a voice from words, e.g. 'warm, clear female narrator'")
    ap.add_argument("--instruct", help="endpoint: style instruction for every line (per-line '(style)' wins)")
    ap.add_argument("--steps", type=int, default=10, help="voxcpm diffusion steps (6 draft, 10 quality)")
    ap.add_argument("--seed", type=int, help="reproducible output (voxcpm, VoiceStudio)")
    ap.add_argument("--words", action="store_true", help="add word timings with faster-whisper (for captions)")
    ap.add_argument("--raw-words", action="store_true", help="with --words: keep Whisper's spelling instead of aligning timings onto the script's words")
    ap.add_argument("--remote", default="off", help="off = this machine (default), auto = use an available VPN node, "
                                                    "or a node name from remote-render/remote.local.json")
    args = ap.parse_args()

    clips = parse_script(args.script.read_text(encoding="utf-8-sig"))
    if not clips:
        raise SystemExit("script has no paragraphs")
    if not args.endpoint and args.remote != "off" and run_remote(args):
        return
    args.out.mkdir(parents=True, exist_ok=True)

    pre: dict[str, tuple[np.ndarray, int]] = {}
    synth = None
    if args.endpoint:
        extra = {k: v for k, v in {"description": args.describe, "instruct": args.instruct, "seed": args.seed, "language": WHISPER_LANG.get(args.lang)}.items() if v is not None}
        synth = endpoint_synth(args.endpoint, args.model, extra)
    elif args.engine == "voxcpm":
        pre = voxcpm_batch(clips, args.out, args)
    else:
        synth = kokoro_synth(args.lang)

    def trim(a: np.ndarray, sr: int, head: bool, tail: bool) -> np.ndarray:
        # drop the engine's own silence at a sentence join (keep 40 ms), so --pause is the real gap
        loud = np.flatnonzero(np.abs(a) > 0.02 * (np.abs(a).max() or 1))
        if not len(loud):
            return a
        pad = int(0.04 * sr)
        s = max(0, loud[0] - pad) if head else 0
        e = min(len(a), loud[-1] + pad) if tail else len(a)
        return a[s:e]

    def speak(text: str, style: str) -> tuple[np.ndarray, int]:
        # --pause: voice each sentence on its own and join them with real silence, so the narration breathes
        parts = [p for p in re.split(r"(?<=[.!?])\s+", text) if p.strip()] if args.pause > 0 else [text]
        out, sr = [], KOKORO_SR
        for k, p in enumerate(parts):
            a, sr = synth(p, args.voice, args.speed, style)
            if len(parts) > 1:
                a = trim(a, sr, head=k > 0, tail=k < len(parts) - 1)
            if k:
                out.append(np.zeros(int(args.pause * sr), dtype=np.float32))
            out.append(a)
        return np.concatenate(out), sr

    manifest, t, sr_out = [], 0.0, None
    for cid, text, style in clips:
        audio, sr = pre[cid] if pre else speak(text, style)
        sr_out = sr_out or sr
        f = args.out / f"{cid}.wav"
        sf.write(f, audio, sr, subtype="PCM_16")
        dur = round(len(audio) / sr, 3)
        manifest.append({"id": cid, "text": text, "file": f.name, "start": round(t, 3), "duration": dur})
        print(f"{cid}: {dur:6.2f}s  {text[:60]}")
        t += dur + args.gap

    if args.words:
        for clip, words in zip(manifest, word_times([args.out / c["file"] for c in manifest], args.lang)):
            # Default: the script's own words carry Whisper's timings, so anchors match what the author wrote
            # (Whisper alone writes "bego" for "Big O", "1" for "one", "DQ" for "dequeue").
            clip["words"] = words if args.raw_words else align_words(clip["text"], words, clip["duration"])

    data = {"sampleRate": sr_out, "gap": args.gap, "total": round(t - args.gap, 3), "clips": manifest}
    payload = json.dumps(data, ensure_ascii=False, indent=1)
    (args.out / "vo.json").write_text(payload, encoding="utf-8")
    (args.out / "vo.js").write_text(f"window.VO={payload};\n", encoding="utf-8")
    print(f"{len(manifest)} clips, {data['total']} s -> {args.out / 'vo.json'}")


if __name__ == "__main__":
    main()
