#!/usr/bin/env python3
"""Optional remote render node for the MotionGraphics workspace (see ../SKILL.md).

Windows stays the source of truth. A project is mirrored to <root>/<workspace-relative path> on the
node, rendered there as a detached job (survives VPN drops), and its outputs are pulled back to the
same local paths. When the node is off, unreachable or disabled, `render` runs the project's own
local tools\\make.ps1 render instead, so every workflow works with or without the node.

Stdlib only; drives the Windows OpenSSH client with key auth (no passwords anywhere).
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import shlex
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path, PurePosixPath

from verify_render import is_video, verify_video

SKILL = Path(__file__).resolve().parent.parent
WS = next((p for p in SKILL.parents if (p / "brand" / "default.json").exists()), None)
def _merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for k, v in over.items():
        out[k] = _merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


# remote.json holds shared defaults only. The user's own nodes, login and remote root live in the
# git-ignored remote.local.json (or the file named by MOTION_REMOTE_CONFIG), never in shared files.
LOCAL_CFG = Path(os.environ.get("MOTION_REMOTE_CONFIG") or SKILL / "remote.local.json")
CFG = json.loads((SKILL / "remote.json").read_text(encoding="utf-8-sig"))
if LOCAL_CFG.is_file():
    CFG = _merge(CFG, json.loads(LOCAL_CFG.read_text(encoding="utf-8-sig")))
NODES: list[dict] = CFG.get("nodes") or []
LOCAL_JOB = ".remote-job.json"
RELAY_PORT = int(CFG.get("relayPort", 3128))
RELAY_KEY = "$HOME/.ssh/motion_egress"
NODE: dict = NODES[0] if NODES else {}  # node the current command talks to (set by use_node)
q = shlex.quote

try:
    sys.stdout.reconfigure(errors="replace", line_buffering=True)
except Exception:
    pass

# One manifest walker, executed locally and (as source) on the node, so both sides agree on what counts.
MANIFEST_SRC = r'''
import fnmatch, json, os, sys
def manifest(root, excl):
    out = {}
    if not os.path.isdir(root):
        return out
    def skip(rel, name):
        for pat in excl:
            if "/" in pat:
                if rel == pat or rel.startswith(pat + "/"):
                    return True
            elif fnmatch.fnmatch(name, pat):
                return True
        return False
    for d, dirs, files in os.walk(root):
        base = os.path.relpath(d, root).replace(os.sep, "/")
        base = "" if base == "." else base + "/"
        dirs[:] = [x for x in dirs if not skip(base + x, x)]
        for f in files:
            rel = base + f
            if skip(rel, f):
                continue
            st = os.stat(os.path.join(d, f))
            out[rel] = [st.st_size, int(st.st_mtime)]
    return out
if __name__ == "__main__":
    json.dump(manifest(sys.argv[1], json.loads(sys.argv[2])), sys.stdout)
'''
_ns: dict = {}
exec(MANIFEST_SRC, _ns)
local_manifest = _ns["manifest"]

def find_node(key: str) -> dict:
    if not NODES:
        sys.exit(f"no render nodes configured; add them to {LOCAL_CFG.name} (see remote.local.example.json)")
    for n in NODES:
        if key in (n["name"], n["host"]):
            return n
    sys.exit(f"unknown node '{key}'; known: {', '.join(n['name'] + '=' + n['host'] for n in NODES)}")


def use_node(n: dict) -> dict:
    global NODE
    NODE = n
    return n


def root_for(node: dict | None = None) -> str:
    n = node if node is not None else NODE
    path = PurePosixPath(n.get("root") or CFG.get("root") or "")
    if not path.is_absolute() or len(path.parts) < 2 or ".." in path.parts:
        raise RuntimeError(f"{n.get('name', 'render node')}: invalid remote workspace root {path}")
    if is_bgl(n):
        login = ssh_user(n)
        workspace = f"/nobackup/{login}/MotionGraphics"
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", login) or str(path) != workspace:
            raise RuntimeError(f"Restricted HyperFrames node requires the exact workspace {workspace}/")
    return str(path)


def is_bgl(node: dict) -> bool:
    return any(node.get(key, "").split(".", 1)[0].lower().startswith("bgl-ads-") for key in ("name", "host"))


def jobs_for(node: dict | None = None) -> str:
    return f"{root_for(node)}/.jobs"


def ssh_user(node: dict) -> str:
    return node.get("user") or CFG.get("user", "")


def node_supports(node: dict, engine: str | None, operation: str) -> bool:
    engines = ("hyperframes",) if is_bgl(node) else node.get("engines")
    if engines is None or operation == "status":
        return True
    return operation == "render" and (engine is None or engine in engines)


def preamble(node: dict | None = None) -> str:
    """Environment for every remote script. Egress: direct = the node's own internet (the site proxy in
    /etc/environment is ~30 KB/s); relay:<node> = SSH tunnel to that node's relay_proxy; env = the site proxy."""
    n = node or NODE
    eg = n.get("egress", "env")
    s = (f"set -a; [ -f /etc/environment ] && . /etc/environment; set +a\n"
         f'export PATH="$HOME/.local/bin:/usr/local/bin:$PATH" NODE_USE_ENV_PROXY=1 CI=1\n'
         f"umask 022\nensure_egress() {{ :; }}\n")
    if eg == "direct":
        s += "unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY\n"
    elif eg.startswith("relay:"):
        via = find_node(eg.split(":", 1)[1])
        p = RELAY_PORT
        s += (f"ensure_egress() {{\n"
              f"  probe() {{ curl -s -o /dev/null -x http://127.0.0.1:{p} --max-time 8 -w '%{{http_code}}' https://registry.npmjs.org/ 2>/dev/null | grep -q 200; }}\n"
              f"  probe && {{ _use_relay; return 0; }}\n"
              f"  setsid nohup ssh -i {RELAY_KEY} -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ExitOnForwardFailure=yes "
              f"-o ServerAliveInterval=15 -L 127.0.0.1:{p}:127.0.0.1:{p} {ssh_user(via)}@{via['host']} relay "
              f">{q(jobs_for(n) + '/egress-tunnel.log')} 2>&1 </dev/null 8>&- &\n"
              f"  for i in 1 2 3 4 5 6 7 8 9 10; do sleep 1; probe && {{ _use_relay; echo '[remote] egress: relay via {via['name']}'; return 0; }}; done\n"
              f"  echo '[remote] egress relay via {via['name']} unavailable; using the slow site proxy'\n}}\n"
              f"_use_relay() {{ export http_proxy=http://127.0.0.1:{p} https_proxy=http://127.0.0.1:{p}; "
              f"export HTTP_PROXY=$http_proxy HTTPS_PROXY=$https_proxy; }}\n")
    s += 'export no_proxy="${no_proxy:+$no_proxy,}localhost,127.0.0.1,::1"; export NO_PROXY="$no_proxy"\n'
    if is_bgl(n) or n.get("workspaceEnv"):
        root = root_for(n)
        env = n.get("workspaceEnv")
        if not isinstance(env, str) or not env:
            raise RuntimeError("Restricted HyperFrames node requires a configured workspaceEnv path")
        env_path = f"{root}/{relative_path(env)}"
        s += (f"test \"$(realpath -e -- {q(root)})\" = {q(root)} || exit 72\n"
              f"test \"$(realpath -e -- {q(env_path)})\" = {q(env_path)} || exit 72\n"
              f"source {q(env_path)} || exit $?\nexport PYTHONDONTWRITEBYTECODE=1\numask 077\n")
    return s


def log(msg: str) -> None:
    print(f"[remote-render] {msg}", flush=True)


# ---------------------------------------------------------------- ssh plumbing
def ssh_cmd(*extra: str, node: dict | None = None) -> list[str]:
    n = node or NODE
    host_key = "yes" if is_bgl(n) else "accept-new"
    return ["ssh", "-o", "BatchMode=yes", "-o", f"ConnectTimeout={CFG.get('connectTimeoutSec', 5)}",
            "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4",
            "-o", f"StrictHostKeyChecking={host_key}", "-p", str(n.get("port", CFG.get("port", 22))), *extra,
            f"{ssh_user(n)}@{n['host']}"]


def sh(script: str, *args: str, capture: bool = True, check: bool = True, timeout: float | None = 120,
       node: dict | None = None) -> str:
    """Run a bash script on the node via stdin (avoids Windows argument-quoting traps)."""
    cmd = ssh_cmd(node=node) + ["bash -s -- " + " ".join(q(a) for a in args)]
    body = (preamble(node) + script).replace("\r\n", "\n").encode()
    r = subprocess.run(cmd, input=body, stdout=subprocess.PIPE if capture else None,
                       stderr=subprocess.PIPE if capture else None, timeout=timeout)
    if check and r.returncode != 0:
        err = (r.stderr or b"").decode(errors="replace").strip() if capture else ""
        raise RuntimeError(f"remote command failed ({r.returncode}): {err[-800:]}")
    return (r.stdout or b"").decode(errors="replace") if capture else ""


def reachable(node: dict, timeout: float = 3.0) -> bool:
    try:
        with socket.create_connection((node["host"], int(node.get("port", CFG.get("port", 22)))), timeout=timeout):
            return True
    except OSError:
        return False


def globally_off() -> str | None:
    if os.environ.get("MOTION_REMOTE", "").lower() in ("off", "0", "false", "local"):
        return "MOTION_REMOTE=off"
    if not CFG.get("enabled", True):
        return "disabled in remote.json"
    if not NODES:
        return f"no render nodes configured ({LOCAL_CFG.name} missing or without nodes)"
    for node in NODES:
        if not ssh_user(node) or not (node.get("root") or CFG.get("root")):
            return f"{LOCAL_CFG.name} lacks a user or root for {node['name']}"
    return None


def probe(node: dict) -> dict:
    """Reachability, login and current load of one node: {'ok', 'why', 'busy'}."""
    if not reachable(node):
        return {"ok": False, "why": f"{node['name']} ({node['host']}) unreachable (VPN down, or a sandbox without network access)",
                "busy": 0}
    try:
        busy = sh(f'n=0; for p in {q(jobs_for(node))}/*.pid; do [ -e "$p" ] || continue; [ -f "${{p%.pid}}.exit" ] && continue; '
                  'kill -0 "$(cat "$p")" 2>/dev/null && n=$((n+1)); done; echo $n', timeout=20, node=node)
        return {"ok": True, "why": f"{node['name']} ({node['host']}) reachable", "busy": int(busy.strip() or 0)}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "why": f"{node['name']}: ssh login failed: {e}", "busy": 0}


def pick_node(pref: str | None = None, *, engine: str | None = None, operation: str = "render",
              version: str | None = None) -> tuple[dict | None, str]:
    """First reachable idle node in remote.local.json order (else the least busy); None -> render locally."""
    off = globally_off()
    if off:
        return None, off
    pref = pref or os.environ.get("MOTION_REMOTE_NODE") or os.environ.get("MOTION_REMOTE_HOST")
    try:
        cands = [find_node(pref)] if pref else NODES
    except SystemExit as e:
        return None, str(e)
    cands = [n for n in cands if node_supports(n, engine, operation)]
    if not cands:
        requirement = engine if engine and operation == "render" else operation
        return None, f"{pref or 'configured render nodes'} does not support {requirement}; BGL is HyperFrames render only"
    if engine == "hyperframes" and version:
        cands = [n for n in cands if not is_bgl(n) or version == n.get("hyperframesVersion", "0.9.39")]
        if not cands:
            return None, f"{pref or 'configured render nodes'} cannot run HyperFrames {version}"
    with ThreadPoolExecutor(len(cands)) as ex:
        res = list(ex.map(probe, cands))
    up = [(n, r) for n, r in zip(cands, res) if r["ok"]]
    if not up:
        return None, "; ".join(r["why"] for r in res)
    n, r = next(((n, r) for n, r in up if r["busy"] == 0), min(up, key=lambda x: x[1]["busy"]))
    use_node(n)
    return n, r["why"] + (f", {r['busy']} job(s) ahead" if r["busy"] else ", idle")


def need_node(meta: dict | None = None) -> None:
    """Select the node of an existing job (meta) or the preferred available node; exit 2 when none."""
    if meta and meta.get("node"):
        n = use_node(find_node(meta["node"]))
        r = probe(n)
        if not r["ok"]:
            log(r["why"])
            sys.exit(2)
        return
    n, why = pick_node(operation="status")
    if not n:
        log(why)
        sys.exit(2)


# ---------------------------------------------------------------- projects
def resolve_project(arg: str) -> Path:
    if WS is None:
        sys.exit("workspace root (brand/default.json) not found")
    p = Path(arg)
    for c in ([p] if p.is_absolute() else [Path.cwd() / p, WS / p, WS / "projects" / p]):
        if c.is_dir():
            c = c.resolve()
            try:
                c.relative_to(WS.resolve())
            except ValueError:
                sys.exit(f"{c} is outside the workspace {WS}")
            return c
    hits = [d for d in list((WS / "projects").glob(arg)) + list((WS / "projects").glob(f"*/{arg}")) if d.is_dir()]
    if len(hits) == 1:
        return hits[0].resolve()
    sys.exit(f"project '{arg}' not found" if not hits else f"'{arg}' is ambiguous: {[str(h) for h in hits]}")


def rel_of(proj: Path) -> str:
    return proj.relative_to(WS.resolve()).as_posix()


def remote_dir(proj: Path) -> str:
    return f"{root_for()}/{rel_of(proj)}"


def project_lock(proj: Path) -> str:
    key = hashlib.sha256(rel_of(proj).encode()).hexdigest()
    return f"{jobs_for()}/project-locks/{key}.lock"


def relative_path(path: str) -> str:
    rel = PurePosixPath(path)
    if not rel.parts or rel.is_absolute() or ".." in rel.parts or "\\" in path or ":" in path:
        raise RuntimeError(f"expected a project-relative path: {path!r}")
    return rel.as_posix()


def checked_job_id(jid: str) -> str:
    if not re.fullmatch(r"[\w.-]+", jid) or jid in (".", ".."):
        raise RuntimeError(f"invalid render id: {jid!r}")
    return jid


def staged_render_dir(proj: Path, jid: str) -> str:
    return f"{root_for()}/work/render-jobs/{checked_job_id(jid)}/{relative_path(rel_of(proj))}"


def path_guard(path: str) -> str:
    """Check the canonical Linux path, including when the final component is yet to be created."""
    return f"test \"$(realpath -m -- {q(path)})\" = {q(path)} || exit 72\n"


# ---------------------------------------------------------------- sync
SYNC_SRC = r'''
import json, os, sys, tarfile
from pathlib import Path
root, jobs = map(Path, sys.argv[1:])
# Jobs launched before the queue update did not acquire a mirror lock.
for path in jobs.glob("*.json"):
    if path.with_suffix(".exit").exists():
        continue
    try:
        receipt = json.loads(path.read_text())
        if receipt.get("rdir") != str(root):
            continue
        pid = int(path.with_suffix(".pid").read_text())
        if pid > 1:
            os.kill(pid, 0)
            sys.exit("project mirror is in use by a remote job")
    except (FileNotFoundError, ProcessLookupError, ValueError):
        continue
gone = json.loads(sys.stdin.buffer.readline())
root.mkdir(parents=True, exist_ok=True)
for name in gone:
    path = Path(name)
    if path.is_absolute() or ".." in path.parts:
        raise ValueError("non-relative mirror path")
    target = root / path
    if not target.parent.resolve().is_relative_to(root.resolve()):
        raise ValueError("mirror path escapes project")
    target.unlink(missing_ok=True)
with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as archive:
    archive.extractall(root, filter="data")
'''


def push(proj: Path, skip: tuple[str, ...] = (), *, rdir: str | None = None) -> None:
    rdir = rdir or remote_dir(proj)
    jobs = jobs_for()
    excl = CFG["exclude"] + list(skip)
    t0 = time.time()
    loc = local_manifest(str(proj), excl)
    rem = json.loads(sh(path_guard(rdir) + f'python3 -c {q(MANIFEST_SRC)} "$@"',
                        rdir, json.dumps(excl), timeout=300) or "{}")
    send = [r for r, v in loc.items() if rem.get(r) != v]
    gone = [r for r in rem if r not in loc]
    size = sum(loc[r][0] for r in send)
    if send or gone:
        lock = project_lock(proj)
        locks = f"{jobs}/project-locks"
        command = (preamble() + path_guard(rdir) + path_guard(locks) + path_guard(lock)
                   + f"mkdir -p {q(locks)} || exit $?\nexec 8>>{q(lock)}\n"
                   f"flock -n 8 || exit 73\nexec python3 -c {q(SYNC_SRC)} {q(rdir)} {q(jobs)}")
        proc = subprocess.Popen(ssh_cmd("-o", "Compression=yes") + [command], stdin=subprocess.PIPE,
                                stderr=subprocess.PIPE)
        broken = False
        try:
            proc.stdin.write(json.dumps(gone).encode() + b"\n")
            with tarfile.open(fileobj=proc.stdin, mode="w|", format=tarfile.GNU_FORMAT) as tf:
                for r in send:
                    ti = tf.gettarinfo(str(proj / r), arcname=r)
                    ti.uid = ti.gid = 0
                    ti.uname = ti.gname = "root"
                    ti.mode = 0o755 if r.endswith((".sh", ".py")) else 0o644
                    ti.mtime = loc[r][1]
                    with open(proj / r, "rb") as fh:
                        tf.addfile(ti, fh)
        except BrokenPipeError:
            broken = True
        finally:
            try:
                proc.stdin.close()
            except BrokenPipeError:
                broken = True
            error = proc.stderr.read().decode(errors="replace").strip()
            code = proc.wait()
        if code == 73:
            raise RuntimeError("project mirror has a queued, running, or paused job on this node; use another project or node")
        if code != 0 or broken:
            raise RuntimeError(f"project sync failed: {error[-800:]}")
    dt = max(time.time() - t0, 0.01)
    log(f"push {rel_of(proj)}: {len(loc)} files, sent {len(send)} ({size / 1e6:.1f} MB), deleted {len(gone)}, "
        f"{dt:.1f}s ({size / 1e6 / dt:.1f} MB/s)")


def file_sha256(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def pull(proj: Path, paths: list[str], *, rdir: str | None = None, destination: Path | None = None,
         verify_files: bool = False) -> dict[str, str]:
    """Large files come down as parallel byte ranges (VPN streams vary 1.5-10 MB/s; 4 in parallel are steadier),
    verified by sha256; small files and directories as one tar stream."""
    rdir = rdir or remote_dir(proj)
    destination = destination or proj
    paths = [relative_path(p) for p in paths]
    t0 = time.time()
    guard = path_guard(rdir) + "".join(path_guard(f"{rdir}/{p}") for p in paths)
    info = sh(guard + 'cd "$1" && for p in "${@:2}"; do if [ -f "$p" ]; then echo "F $(stat -c %s "$p") $(sha256sum "$p" | cut -c1-64) $p"; '
              'elif [ -e "$p" ]; then echo "D 0 - $p"; else echo "M 0 - $p"; fi; done', rdir, *paths, timeout=600)
    digests = {}
    small, n = [], 0
    for line in info.splitlines():
        kind, size, digest, p = line.split(" ", 3)
        if kind == "M":
            raise RuntimeError(f"{p} not found on the node")
        if kind == "F":
            digests[p] = digest
        elif verify_files:
            raise RuntimeError(f"final render output must be a file: {p}")
        if kind == "F" and int(size) > 16_000_000:
            _pull_ranges(rdir, p, int(size), digest, destination / p)
            n += int(size)
        else:
            small.append(p)
    if small:
        proc = subprocess.Popen(ssh_cmd() + [guard + f"cd {q(rdir)} && tar -cf - -- " + " ".join(q(p) for p in small)],
                                stdout=subprocess.PIPE)
        with tarfile.open(fileobj=proc.stdout, mode="r|") as tf:
            for m in tf:
                if m.isfile():
                    n += m.size
                    tf.extract(m, destination, filter="data")
        if proc.wait() != 0:
            raise RuntimeError(f"pull failed for {small}")
    if verify_files:
        for p in paths:
            if p not in digests or not (destination / p).is_file() or file_sha256(destination / p) != digests[p]:
                raise RuntimeError(f"checksum mismatch pulling {p}")
    dt = max(time.time() - t0, 0.01)
    log(f"pulled {', '.join(paths)} ({n / 1e6:.1f} MB, {dt:.1f}s, {n / 1e6 / dt:.1f} MB/s)")
    return digests


def _pull_ranges(rdir: str, rel: str, size: int, digest: str, dest: Path, streams: int = 4) -> None:
    import hashlib
    src = f"{rdir}/{rel}"
    step = -(-size // streams)

    def get(k: int) -> bytes:
        off, ln = k * step, min(step, size - k * step)
        for attempt in range(3):
            r = subprocess.run(ssh_cmd() + [path_guard(src) + f"tail -c +{off + 1} {q(src)} | head -c {ln}"], capture_output=True)
            if r.returncode == 0 and len(r.stdout) == ln:
                return r.stdout
            time.sleep(3 * (attempt + 1))
        raise RuntimeError(f"range {k} of {rel} failed")

    with ThreadPoolExecutor(streams) as ex:
        parts = list(ex.map(get, range(streams)))
    h = hashlib.sha256()
    for p in parts:
        h.update(p)
    if h.hexdigest() != digest:
        raise RuntimeError(f"checksum mismatch pulling {rel}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    with open(tmp, "wb") as fh:
        for p in parts:
            fh.write(p)
    os.replace(tmp, dest)


# ---------------------------------------------------------------- voice (audio/tts.py --remote)
HF_HUB = "~/.cache/huggingface/hub"
VOICE_MODELS = ("openbmb/VoxCPM2", "hexgrad/Kokoro-82M", "Systran/faster-whisper-base")
# Code only: recordings (voice-samples, my-voice) stay on the laptop; a run uploads just its --ref clip, then deletes it.
AUDIO_SKIP = ("*.wav", "*.mp3", "*.m4a", "*.flac", "voice-samples", "my-voice")


def _send_files(dest: str, files: dict[str, Path | bytes]) -> None:
    proc = subprocess.Popen(ssh_cmd("-o", "Compression=yes") + [f"mkdir -p {q(dest)} && tar -xmf - -C {q(dest)}"],
                            stdin=subprocess.PIPE)
    try:
        with tarfile.open(fileobj=proc.stdin, mode="w|", format=tarfile.GNU_FORMAT) as tf:
            for name, src in files.items():
                data = src if isinstance(src, bytes) else Path(src).read_bytes()
                ti = tarfile.TarInfo(name)
                ti.size, ti.mode, ti.mtime = len(data), 0o644, int(time.time())
                tf.addfile(ti, io.BytesIO(data))
    finally:
        proc.stdin.close()
    if proc.wait() != 0:
        raise RuntimeError(f"upload to {dest} failed")


def tts_remote(argv: list[str], files: dict[str, Path], out: Path, pref: str | None, voxcpm: bool) -> bool:
    """Run audio/tts.py <argv> on a node ('@JOB@' = the remote job dir holding `files`) and pull its out dir into
    `out`. Tries the best node, then the others; False means 'run locally' (no node, not set up, or failed)."""
    first, why = pick_node(pref, operation="tts")
    if not first:
        log(f"voice runs locally: {why}")
        return False
    order = [first] + ([] if pref else [n for n in NODES if n is not first and node_supports(n, None, "tts")])
    for i, n in enumerate(order):
        use_node(n)
        if i and not probe(n)["ok"]:
            continue
        t0 = time.time()
        jid = f"tts-{time.strftime('%Y%m%d-%H%M%S')}"
        job = f"{jobs_for()}/{jid}"
        tts = n.get("tts", {})
        model = "models--openbmb--VoxCPM2" if voxcpm else "models--hexgrad--Kokoro-82M"
        try:
            push(WS / "audio", AUDIO_SKIP)
            _send_files(job, {**files, "argv.json": json.dumps(argv, ensure_ascii=False).encode()})
            log(f"voice on {n['name']} ({'VoxCPM2 ' + tts.get('voxcpmDtype', 'float32') if voxcpm else 'Kokoro'})")
            # Offline on purpose: setup caches the envs and models, so a run needs no internet (and fails fast if not set up).
            script = (f"cd {q(root_for() + '/audio')} || exit 42\n"
                      f"[ -x .venv/bin/python ] && {{ [ {int(voxcpm)} = 0 ] || [ -x voxcpm/.venv/bin/python ]; }} && [ -d {HF_HUB}/{model} ] "
                      f"|| {{ echo '[remote] voice tools are not installed on this node'; exit 42; }}\n"
                      f"export HF_HUB_OFFLINE=1 HF_HUB_DISABLE_XET=1 UV_OFFLINE=1 UV_FROZEN=1 PYTHONIOENCODING=utf-8 TQDM_DISABLE=1 "
                      f"VOXCPM_DTYPE={q(tts.get('voxcpmDtype', 'float32'))} VOXCPM_THREADS={int(tts.get('voxcpmThreads', 0))}\n"
                      f"nice -n {int(CFG.get('nice', 10))} uv run python -c \"import json, runpy, sys; "
                      f"sys.argv = ['tts.py'] + [a.replace('@JOB@', sys.argv[1]) for a in json.load(open(sys.argv[1] + '/argv.json', encoding='utf-8'))]; "
                      f"runpy.run_path('tts.py', run_name='__main__')\" {q(job)}\n")
            r = subprocess.run(ssh_cmd() + ["bash -s"], input=(preamble() + script).encode())
            if r.returncode == 42:
                log(f"{n['name']}: voice tools missing; run scripts\\remote.ps1 setup -Node {n['name']}")
                continue
            if r.returncode != 0:
                raise RuntimeError(f"tts.py exited {r.returncode}")
            proc = subprocess.Popen(ssh_cmd() + [f"cd {q(job + '/out')} && tar -cf - ."], stdout=subprocess.PIPE)
            out.mkdir(parents=True, exist_ok=True)
            nbytes = 0
            with tarfile.open(fileobj=proc.stdout, mode="r|") as tf:
                for mem in tf:
                    if mem.isfile():
                        nbytes += mem.size
                        tf.extract(mem, out, filter="data")
            if proc.wait() != 0:
                raise RuntimeError("pulling the voice files failed")
            sh(f"rm -rf {q(job)}", timeout=60, check=False)
            log(f"voice done on {n['name']} in {time.time() - t0:.0f}s; pulled {nbytes / 1e6:.1f} MB -> {out / 'vo.json'}")
            return True
        except (RuntimeError, OSError, subprocess.SubprocessError, tarfile.TarError) as e:
            log(f"{n['name']}: voice failed ({e})")
    log("voice runs locally (no node finished it)")
    return False


def _setup_audio(n: dict) -> None:
    """Mirror audio/, build its two uv envs, cache the voice models, and warm Kokoro (its English G2P installs a
    spaCy model at first use, which an offline run could not)."""
    push(WS / "audio", AUDIO_SKIP)
    models = ", ".join(repr(x) for x in VOICE_MODELS)
    sh(f"ensure_egress\ncd {q(root_for(n) + '/audio')} && export HF_HUB_DISABLE_XET=1 UV_HTTP_TIMEOUT=300\n"
       "uv sync --frozen -q && uv sync --project voxcpm --frozen -q || exit 1\n"
       f"uv run --frozen python -c \"from huggingface_hub import snapshot_download as d; [d(x) for x in ({models})]\" >/dev/null 2>&1 || exit 1\n"
       "uv run --frozen python -c \"from kokoro import KPipeline; "
       "[[a for _, _, a in KPipeline(lang_code=l, repo_id='hexgrad/Kokoro-82M')('ok', voice=v)] for l, v in (('a', 'af_heart'), ('b', 'bf_emma'), ('h', 'hf_alpha'))]\" "
       ">/dev/null 2>&1 || exit 1\n", capture=False, timeout=3600)
    log(f"{n['name']}: voice tools ready (Kokoro EN/HI, VoxCPM2, Whisper)")


# ---------------------------------------------------------------- render profiles
def _make_text(proj: Path) -> str:
    f = proj / "tools" / "make.ps1"
    return f.read_text(encoding="utf-8", errors="replace") if f.exists() else ""


def _ps_list(make: str, head: str) -> list[str] | None:
    """Literal arguments of a PowerShell `@('<head>', ...)` array in tools/make.ps1; $VARS resolved from `$X = '...'`.
    Prefers the call inside `function Step-Render`, else the first one that is not a partial (--frames) test."""
    calls = [m for m in re.finditer(r"@\(\s*" + head + r"\s*,(.*?)\)", make, re.S)]
    if not calls:
        return None
    sr = make.find("function Step-Render")
    m = next((c for c in calls if sr >= 0 and sr < c.start() < sr + 600), None) \
        or next((c for c in calls if "--frames" not in c.group(1)), calls[0])
    vars_ = dict(re.findall(r"^\s*\$(\w+)\s*=\s*'([^']*)'", make, re.M))
    out = []
    for tok in [t.strip() for t in m.group(1).split(",") if t.strip()]:
        if tok[0] in "'\"":
            v = tok[1:-1]
            if "$" in v:
                continue  # interpolated (e.g. --concurrency=$Concurrency): set by the node profile instead
            out.append(v)
        elif tok.startswith("$") and tok[1:] in vars_:
            out.append(vars_[tok[1:]])
    return out


def project_engine(proj: Path) -> str:
    for _, dirs, files in os.walk(proj):
        dirs[:] = [name for name in dirs if name not in {
            ".git", "node_modules", ".venv", "DerivedDataCache", "Intermediate", "Saved",
            "renders", "out", "work", "review", "archive", "snapshots",
        }]
        if any(Path(name).suffix.lower() in (".uproject", ".uprojectdirs") for name in files):
            return "unreal"
    if is_blender(proj) or any(path.suffix.lower() == ".blend" for path in proj.iterdir()):
        return "blender"
    pkg = proj / "package.json"
    if pkg.is_file():
        j = json.loads(pkg.read_text(encoding="utf-8-sig"))
        deps = {**j.get("dependencies", {}), **j.get("devDependencies", {})}
        if "remotion" in deps or "@remotion/cli" in deps:
            return "remotion"
    if (proj / "explainer.json").exists() or ((proj / "index.html").exists() and (
        (proj / "hyperframes.json").exists() or "hyperframes@" in _make_text(proj)
        or (pkg.is_file() and "hyperframes@" in pkg.read_text(encoding="utf-8-sig"))
    )):
        return "hyperframes"
    return "custom"


def hyperframes_pin(proj: Path, make: str) -> str:
    pkg = proj / "package.json"
    pkg_text = pkg.read_text(encoding="utf-8-sig") if pkg.exists() else ""
    hf = re.search(r"hyperframes@([\d.]+)", make) or re.search(r"hyperframes@([\d.]+)", pkg_text)
    return hf.group(1) if hf else CFG["hyperframes"]["version"]


def profile(proj: Path, workers: int | None, comp: str | None, extra: list[str], *, engine: str | None = None) -> dict:
    engine = engine or project_engine(proj)
    name, make = proj.name, _make_text(proj)
    nice = f"nice -n {int(CFG.get('nice', 10))}"

    if engine == "hyperframes":
        hf_ver = hyperframes_pin(proj, make)
        cfg = json.loads((proj / "explainer.json").read_text(encoding="utf-8-sig")) if (proj / "explainer.json").exists() else {}
        rt = re.search(r"--player-ready-timeout=(\d+)", make)
        ready = int(cfg.get("readyTimeout") or (rt.group(1) if rt else 170000))
        res = (cfg.get("render") or {}).get("resolution")
        if not res and (proj / "canvas-story.json").exists():
            cs = json.loads((proj / "canvas-story.json").read_text(encoding="utf-8-sig"))
            res = cs.get("resolution") or ("landscape-4k" if cs.get("landscape") else "portrait-4k")
        if not res:
            m = re.search(r"\[string\]\$Resolution\s*=\s*'([^']+)'", make)
            res = m.group(1) if m else None
        w = workers or NODE.get("hyperframesWorkers", 8)
        cli = f"npx --yes hyperframes@{hf_ver}"
        if is_bgl(NODE):
            if hf_ver != NODE.get("hyperframesVersion", "0.9.39"):
                raise RuntimeError(f"BGL has packaged HyperFrames {NODE.get('hyperframesVersion', '0.9.39')}; project requires {hf_ver}")
            if any(not re.fullmatch(r"--(?:sdr|hdr)|--(?:start|end|fps|quality|resolution)=[\w./-]+", flag) for flag in extra):
                raise RuntimeError("BGL supports built-in HyperFrames rendering and scoped start, end, fps, quality, resolution and SDR/HDR options")
            cli = "hyperframes"
        args = ["render", "-o", f"renders/{name}.mp4", "--quality", "delivery", *(["--resolution", res] if res else []),
                f"--player-ready-timeout={ready}", "--workers", str(w), *extra]
        cmd = (f"export PRODUCER_PLAYER_READY_TIMEOUT_MS={ready}\nmkdir -p renders\n"
               f"{nice} {cli} " + " ".join(q(a) for a in args))
        return {"kind": f"hyperframes@{hf_ver}", "cmd": cmd, "outputs": [f"renders/{name}.mp4"],
                "log": "renders/render.log", "detail": f"workers={w} resolution={res or 'composition'}"}

    if engine == "remotion":
        args = _ps_list(make, r"'remotion'\s*,\s*'render'") or ["src/index.ts", "Main", "out/Main.mp4", "--codec=h264", "--crf=17"]
        pos = [a for a in args if not a.startswith("-")]
        flags = [a for a in args if a.startswith("-") and not a.startswith("--concurrency")]
        entry, cid, out = (pos + ["src/index.ts", "Main", "out/Main.mp4"][len(pos):])[:3]
        if comp and comp != cid:
            out, cid = f"{Path(out).parent.as_posix()}/{comp}.mp4", comp
        c = workers or NODE.get("remotionConcurrency", 8)
        rargs = ["render", entry, cid, out, *flags, f"--concurrency={c}", *extra]
        cmd = ("h=$(sha256sum package-lock.json 2>/dev/null | cut -c1-64)\n"
               "if [ ! -d node_modules ] || [ \"$(cat node_modules/.lockhash 2>/dev/null)\" != \"$h\" ]; then\n"
               "  echo '[remote] installing node_modules'\n"
               "  if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi\n"
               "  echo \"$h\" > node_modules/.lockhash\nfi\n"
               f"mkdir -p {q(Path(out).parent.as_posix())}\n"
               "npx remotion browser ensure >/dev/null\n"
               f"{nice} npx remotion " + " ".join(q(a) for a in rargs))
        return {"kind": "remotion", "cmd": cmd, "outputs": [out], "log": f"{Path(out).parent.as_posix()}/render.log",
                "detail": f"composition={cid} concurrency={c}"}

    if engine == "blender":
        return _blender_profile(proj, extra)

    raise SystemExit(f"no remote render profile for {proj} (not a HyperFrames, Remotion or Blender project); "
                     "use `remote.ps1 run <project> -- <command>` or render locally")


# Blender projects (copied from engines/blender) render with render.ps1; the node runs the same steps in bash.
BLENDER_OPTS = ("scene", "out", "percent", "engine", "seconds")


def is_blender(proj: Path) -> bool:
    f = proj / "render.ps1"
    return f.exists() and "blender" in f.read_text(encoding="utf-8", errors="replace").lower() and (proj / "scenes").is_dir()


def _blender_opts(proj: Path, extra: list[str]) -> tuple[dict, dict]:
    """(render.ps1 defaults, explicit --scene=/--out=/--percent=/--engine=/--seconds= overrides from the extras)."""
    txt = (proj / "render.ps1").read_text(encoding="utf-8", errors="replace")
    defaults = {k.lower(): v for k, v in re.findall(r"\]\s*\$(\w+)\s*=\s*\"?([^\"\s,)$][^\"\s,)]*)", txt)}
    given = {}
    for e in extra:
        k, sep, v = e.lstrip("-").partition("=")
        if not sep or k.lower() not in BLENDER_OPTS:
            raise SystemExit(f"Blender render option {e!r} not understood; use --{'=, --'.join(BLENDER_OPTS)}=")
        given[k.lower()] = v
    return defaults, given


def blender_exe(node: dict | None = None) -> str:
    return f"{root_for(node)}/.tools/blender-{CFG['blender']['version']}/blender"


def _blender_profile(proj: Path, extra: list[str]) -> dict:
    defaults, given = _blender_opts(proj, extra)
    o = {"scene": "scenes/demo.py", "out": "out/demo.mp4", "percent": "100", "seconds": "4",
         **{k: v for k, v in defaults.items() if k in BLENDER_OPTS}, **given}
    o["engine"] = given.get("engine") or CFG["blender"].get("engine", "CYCLES")
    out = o["out"].replace("\\", "/")
    frames = f"{Path(out).parent.as_posix()}/frames_{Path(out).stem}"
    nice = f"nice -n {int(CFG.get('nice', 10))}"
    cmd = (f"B={q(blender_exe())}\nframes={q(frames)}\nrm -rf \"$frames\" && mkdir -p \"$frames\"\n"
           f"{nice} \"$B\" -b --python {q(o['scene'])} -- --frames=\"$PWD/$frames\" --percent={q(o['percent'])} "
           f"--engine={q(o['engine'].upper())} --seconds={q(o['seconds'])}\n"
           "ls \"$frames\"/*.png >/dev/null 2>&1 || { echo 'Blender produced no frames'; exit 1; }\n"
           f"fps=$(python3 -c \"import json, sys;print(json.load(open(sys.argv[1]))['fps'])\" {q(root_for() + '/brand/default.json')})\n"
           f"ffmpeg -v error -y -framerate \"$fps\" -i \"$frames/f_%04d.png\" -c:v libx264 -crf 17 -pix_fmt yuv420p "
           f"-movflags +faststart {q(out)} || exit 1\n"
           f"echo \"rendered -> {out} ($(ls \"$frames\" | wc -l) frames at $fps fps)\"\nrm -rf \"$frames\"")
    brand = WS / "brand"
    return {"kind": f"blender@{CFG['blender']['version']}", "cmd": cmd, "outputs": [out],
            "log": f"{Path(out).parent.as_posix()}/render.log", "needs": blender_exe(),
            "send": {f"brand/{f.name}": f for f in brand.glob("*.json")},
            "detail": f"scene={o['scene']} engine={o['engine'].upper()} percent={o['percent']} seconds={o['seconds']}"
                      + ("" if "engine" in given else " (node default engine; pass --engine=EEVEE to match a local EEVEE render)")}


# ---------------------------------------------------------------- jobs
def render_priority(proj: Path, requested: str = "auto") -> str:
    if requested in ("short", "long"):
        return requested
    if requested != "auto":
        raise ValueError(f"invalid render priority: {requested}")
    production = proj / "docs" / "production.json"
    if production.is_file():
        fmt = json.loads(production.read_text(encoding="utf-8-sig")).get("format")
        if fmt in ("short", "long"):
            return fmt
    return "short" if proj.name.lower().endswith(("-short", "-shorts")) else "long"


def new_job_id(proj: Path) -> str:
    name = re.sub(r"[^\w.-]+", "-", proj.name).strip(".-") or "render"
    return f"{name}-{time.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:10]}"


def write_job_meta(proj: Path, meta: dict) -> None:
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=proj,
                                     prefix=".remote-job-", suffix=".tmp", delete=False) as handle:
        json.dump(meta, handle, indent=2)
    temp = Path(handle.name)
    try:
        os.replace(temp, proj / LOCAL_JOB)
    finally:
        temp.unlink(missing_ok=True)


def start_job(proj: Path, cmd: str, meta: dict, *, priority: str = "auto", jid: str | None = None) -> str:
    priority = render_priority(proj, priority)
    jid = checked_job_id(jid or new_job_id(proj))
    nonce = uuid.uuid4().hex[:10]
    rdir = staged_render_dir(proj, jid) if meta.get("final_render") else remote_dir(proj)
    jobs = jobs_for()
    job = (f"#!/bin/bash\ncd {q(rdir)} || exit 1\n"
           f"echo \"[remote] start $(date -Is) node={NODE['name']} cpus=$(nproc) load=$(cut -d' ' -f1 /proc/loadavg)\"\n"
           f"(\n{cmd}\n)\n")
    helper = (SKILL / "scripts" / "render_queue.py").read_text(encoding="utf-8")
    scheduler = f"{jobs}/scheduler-{hashlib.sha256(helper.encode()).hexdigest()[:16]}.py"
    meta = {**meta, "id": jid, "node": NODE["name"], "project": rel_of(proj), "rdir": rdir,
            "started": time.strftime("%Y-%m-%d %H:%M:%S"), "priority": priority, "scheduler": scheduler}
    base = f"{jobs}/{jid}"
    cancel_before_queue = f"echo 143 > {q(base + '.exit')}; exit 143"
    launch = (f"#!/bin/bash\n{preamble()}trap {q(cancel_before_queue)} TERM INT\nensure_egress\n"
              f"exec python3 {q(scheduler)} run {q(base)} {priority} {q(base + '.sh')}\n")
    lock = project_lock(proj)
    marker = f"MOTION_JOB_{nonce}"
    sh("set -e\n" + path_guard(rdir) + path_guard(jobs) + path_guard(lock) + path_guard(scheduler)
       + f"mkdir -p {q(jobs + '/project-locks')}\n"
       f"exec 8>>{q(lock)}\nflock -s 8\n"
       f"if [ ! -f {q(scheduler)} ]; then\n"
       f"cat > {q(base + '.scheduler.tmp')} <<'{marker}'\n{helper}{marker}\n"
       f"mv -f -- {q(base + '.scheduler.tmp')} {q(scheduler)}\nfi\n"
       f"cat > {q(base + '.sh')} <<'{marker}'\n{job}{marker}\n"
       f"cat > {q(base + '.launch.sh')} <<'{marker}'\n{launch}{marker}\n"
       f"cat > {q(base + '.json')} <<'{marker}'\n{json.dumps(meta)}\n{marker}\n"
       f"echo PREPARING > {q(base + '.state')}\n"
       f"setsid nohup bash {q(base + '.launch.sh')} > {q(base + '.log')} 2>&1 < /dev/null &\n"
       f"echo $! > {q(base + '.pid')}\n")
    write_job_meta(proj, meta)
    log(f"job {jid} queued on {NODE['name']} ({priority}; {meta.get('kind', 'run')} {meta.get('detail', '')})".rstrip())
    return jid


SHOW = re.compile(r"error|fail|warn|complete|compil|MB ·|\[remote\]|stitch|mux|bundl|download|install|timeout|written|saved",
                  re.I)
QUIET = re.compile(r"^@hf-progress|\[Render:trace\]")
PROGRESS = re.compile(r"\d+%|frame \d+/\d+|Rendered \d+|\d+/\d+ frames|render +\| Saved:", re.I)
BAR_GLYPHS = re.compile("[\u2500-\u259f\u25cf\u25cb\u2502\u2514\u250c]+")


def follow(jid: str, verbose: bool = False) -> int:
    """Stream the job log (resuming after drops). Returns the job exit code, or 3 if the node stayed unreachable."""
    base, offset, last_shown, pending = f"{jobs_for()}/{jid}", 0, 0.0, ""
    deadline = None
    while True:
        cmd = f"tail -c +{offset + 1} --pid=$(cat {q(base + '.pid')} 2>/dev/null || echo 1) -f {q(base + '.log')}"
        proc = subprocess.Popen(ssh_cmd() + [cmd], stdout=subprocess.PIPE, stdin=subprocess.DEVNULL)
        buf = b""
        for chunk in iter(lambda: proc.stdout.read1(65536), b""):
            offset += len(chunk)
            buf += chunk
            *lines, buf = re.split(rb"[\r\n]", buf)
            for raw in lines:
                line = raw.decode(errors="replace").strip()
                if not line:
                    continue
                now = time.time()
                if verbose:
                    print(line, flush=True)
                    continue
                if QUIET.search(line):
                    continue
                line = BAR_GLYPHS.sub("", line).strip()
                if SHOW.search(line) and not PROGRESS.search(line) or "Render complete" in line:
                    print(line, flush=True)
                    pending = ""
                elif now - last_shown > 30:
                    print(line, flush=True)
                    last_shown, pending = now, ""
                else:
                    pending = line
            deadline = None
        rc = proc.wait()
        if rc == 0:
            if pending:
                print(pending)
            try:
                code = sh(f"cat {q(base + '.exit')} 2>/dev/null || echo lost", timeout=30).strip()
            except Exception:  # noqa: BLE001
                code = "lost"
            if code.isdigit():
                return int(code)
            log(f"job {jid} ended without an exit status (killed or node rebooted)")
            return 1
        deadline = deadline or time.time() + 60 * float(CFG.get("reconnectMinutes", 10))
        if time.time() > deadline:
            log(f"node unreachable for {CFG.get('reconnectMinutes', 10)} min; job {jid} keeps running there. "
                f"When the VPN is back: scripts\\remote.ps1 attach <project>   (or render locally with -Local)")
            return 3
        log("connection lost; retrying in 15 s (the job keeps running on the node)")
        time.sleep(15)


def receipt_dir(proj: Path, meta: dict) -> str:
    expected = staged_render_dir(proj, meta["id"]) if meta.get("final_render") else remote_dir(proj)
    if meta.get("rdir", expected) != expected:
        raise RuntimeError(f"render receipt workspace does not match {expected}")
    return expected


CLEANUP_SRC = r'''
import json, shutil, sys
from pathlib import Path
workspace, stage, jobs = map(Path, sys.argv[1:4])
jid, project = sys.argv[4:]
job_dir = workspace / "work/render-jobs" / jid
base = jobs / jid
record = Path(str(base) + ".json")
exit_file = Path(str(base) + ".exit")
state_file = Path(str(base) + ".state")
if any(path.resolve() != path for path in (workspace, stage, jobs, job_dir)):
    sys.exit("render staging path is not canonical")
if stage != job_dir / project or jobs != workspace / ".jobs":
    sys.exit("render staging path does not belong to this job")
if Path(str(base) + ".queue").exists():
    sys.exit("render is still queued or running")
if record.exists():
    data = json.loads(record.read_text())
    if data.get("id") != jid or data.get("project") != project or data.get("rdir") != str(stage) or not data.get("final_render"):
        sys.exit("render staging receipt does not match this job")
if job_dir.exists():
    if not (record.is_file() and exit_file.is_file() and state_file.is_file()
            and exit_file.read_text().strip() == "0" and state_file.read_text().strip() == "FINISHED"):
        sys.exit("render staging has no successful job receipt")
    shutil.rmtree(job_dir)
for suffix in (".state", ".pid", ".log", ".sh", ".launch.sh", ".json", ".exit"):
    Path(str(base) + suffix).unlink(missing_ok=True)
'''


def clean_verified_render(proj: Path, meta: dict) -> None:
    rdir = receipt_dir(proj, meta)
    outputs = [relative_path(path) for path in meta["outputs"]]
    digests = meta.get("verified_videos", {})
    if not outputs or set(outputs) != set(digests):
        raise RuntimeError("remote cleanup requires a verified Windows copy of every video")
    for path in outputs:
        video = proj / path
        if not video.resolve().is_relative_to(proj) or not video.is_file() or file_sha256(video) != digests[path]:
            raise RuntimeError(f"Windows copy changed or is missing: {video}")
    lock = project_lock(proj)
    cmd = (path_guard(lock) + f"exec 8>>{q(lock)}\n"
           "flock -n 8 || { echo 'project lock is busy' >&2; exit 73; }\n"
           f"python3 -c {q(CLEANUP_SRC)} \"$@\"")
    sh(cmd, root_for(), rdir, jobs_for(), checked_job_id(meta["id"]), rel_of(proj), timeout=180)
    write_job_meta(proj, {**meta, "cleanup_pending": False})
    log(f"cleaned verified render staging: {rdir}")


@contextmanager
def windows_render_lock(proj: Path):
    """Serialize submission and collection for the project's single Windows receipt."""
    with (proj / ".remote-render.lock").open("a+b", buffering=0) as lock:
        if lock.tell() == 0:
            lock.write(b"0")
        lock.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError(f"another Windows render operation is active for {proj.name}") from error
        yield


def finish(proj: Path, meta: dict, rc: int) -> int:
    with windows_render_lock(proj):
        if (proj / LOCAL_JOB).is_file():
            current = job_meta(proj)
            if current.get("id") != meta.get("id"):
                raise RuntimeError("the Windows render receipt belongs to a different job")
            meta = current
        return collect_render(proj, meta, rc)


def collect_render(proj: Path, meta: dict, rc: int) -> int:
    if rc != 0:
        log(f"job {meta['id']} failed (rc={rc}); full log: scripts\\remote.ps1 log {rel_of(proj)}")
        _save_log(proj, meta)
        if meta.get("final_render"):
            write_job_meta(proj, {**meta, "render_exit": rc})
        return rc
    if not meta.get("collected"):
        rdir = receipt_dir(proj, meta)
        if meta.get("final_render"):
            outputs = [relative_path(path) for path in meta["outputs"]]
            if not outputs or not all(is_video(path) for path in outputs):
                raise RuntimeError("final render receipts must name their video files")
            with tempfile.TemporaryDirectory(dir=proj, prefix=".render-collection-") as temp:
                stage = Path(temp)
                digests = pull(proj, outputs, rdir=rdir, destination=stage, verify_files=True)
                for path in outputs:
                    if not (proj / path).resolve().is_relative_to(proj):
                        raise RuntimeError(f"Windows render output escapes the project: {path}")
                    verify_video(stage / path)
                _save_log(proj, meta, required=True)
                for path in outputs:
                    local = proj / path
                    local.parent.mkdir(parents=True, exist_ok=True)
                    os.replace(stage / path, local)
            meta = {**meta, "verified_videos": digests, "cleanup_pending": True, "collected": True}
            write_job_meta(proj, meta)
            log("Windows videos verified by SHA-256 and complete FFmpeg decode")
        else:
            if meta["outputs"]:
                pull(proj, meta["outputs"], rdir=rdir)
            _save_log(proj, meta)
            meta = {**meta, "collected": True}
            write_job_meta(proj, meta)
    for o in meta["outputs"]:
        log(f"output: {proj / o}")
    if meta.get("cleanup_pending"):
        try:
            clean_verified_render(proj, meta)
        except (RuntimeError, OSError, subprocess.SubprocessError) as error:
            log(f"Windows videos verified; remote cleanup is pending ({error}). Retry with scripts\\remote.ps1 poll {rel_of(proj)}")
            return 1
    return 0


def _save_log(proj: Path, meta: dict, *, required: bool = False) -> None:
    try:
        text = sh(f"cat {q(jobs_for() + '/' + meta['id'] + '.log')}", timeout=120)
    except Exception:  # noqa: BLE001
        if required:
            raise
        return
    dest = proj / relative_path(meta.get("log", "renders/render.log"))
    if not dest.resolve().is_relative_to(proj):
        raise RuntimeError(f"Windows render log escapes the project: {dest}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(text, encoding="utf-8")
    m = re.findall(r"\[remote\] end rc=\d+ elapsed=(\d+)s", text)
    log(f"log: {dest}" + (f"  (remote wall time {int(m[-1]) // 60}m{int(m[-1]) % 60:02d}s)" if m else ""))


def job_meta(proj: Path) -> dict:
    f = proj / LOCAL_JOB
    if not f.exists():
        sys.exit(f"no remote job recorded for {proj}")
    return json.loads(f.read_text(encoding="utf-8"))


def guard_new_final_render(proj: Path) -> None:
    if not (proj / LOCAL_JOB).is_file():
        return
    prior = job_meta(proj)
    if prior.get("final_render") and not prior.get("render_exit") and (
        not prior.get("collected") or prior.get("cleanup_pending")
    ):
        raise RuntimeError(f"finish collecting {prior['id']} first with scripts\\remote.ps1 poll {rel_of(proj)}")


# ---------------------------------------------------------------- commands
def local_render(proj: Path, extra: list[str] | tuple = ()) -> int:
    if is_blender(proj):
        _, given = _blender_opts(proj, list(extra))
        args = [a for k, v in given.items() for a in (f"-{k.capitalize()}", v)]
        log(f"rendering locally: render.ps1 {' '.join(args)} ({proj})")
        return subprocess.call(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(proj / "render.ps1"),
                                *args], cwd=proj)
    make = proj / "tools" / "make.ps1"
    if not make.exists():
        log(f"no tools\\make.ps1 in {proj}; render locally with the engine command from the style card")
        return 2
    log(f"rendering locally: tools\\make.ps1 render ({proj})")
    return subprocess.call(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(make), "render"], cwd=proj)


STATUS_SH = r"""
echo "  cpu:   $(nproc) vCPU $(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | sed 's/^ *//')  load $(cut -d' ' -f1-3 /proc/loadavg)"
echo "  mem:   $(free -g | awk '/Mem:/{print $7}')/$(free -g | awk '/Mem:/{print $2}') GB free   workspace disk: $(df -h "${1%/.jobs}" | awk 'NR==2{print $4}') free"
echo "  tools: node $(node -v 2>/dev/null || echo MISSING)  ffmpeg $(ffmpeg -version 2>/dev/null | head -1 | cut -d' ' -f3)  uv $(uv --version 2>/dev/null | cut -d' ' -f2)"
command -v node >/dev/null || echo "  -> run: scripts\remote.ps1 setup"
if [ "$3" = "hyperframes" ]; then
  echo "  supported: packaged HyperFrames $(hyperframes --version) only · root ${1%/.jobs}"
else
v=MISSING; r="${1%/.jobs}"; [ -x "$r/audio/.venv/bin/python" ] && [ -x "$r/audio/voxcpm/.venv/bin/python" ] && [ -d ~/.cache/huggingface/hub/models--openbmb--VoxCPM2 ] && v="ready (Kokoro EN/HI, VoxCPM2 clone)"
echo "  voice: $v"
b=MISSING; [ -x "$2" ] && b="blender $("$2" --version 2>/dev/null | head -1 | cut -d' ' -f2) (headless: Cycles CPU, bpy modeling, GLB/FBX/OBJ/STL)"
echo "  3d:    $b"
fi
n=0; for p in "$1"/*.pid; do [ -e "$p" ] || continue; id=$(basename "$p" .pid); [ -f "$1/$id.exit" ] && continue
  if kill -0 "$(cat "$p")" 2>/dev/null; then
    state=$(cat "${p%.pid}.state" 2>/dev/null || echo RUNNING)
    echo "  ${state,,}: $id"; n=$((n+1))
  fi; done
[ $n -eq 0 ] && echo "  jobs:  idle"; true
"""


def cmd_status(a) -> int:
    off = globally_off()
    if off:
        log(f"UNAVAILABLE: {off}; renders run locally (tools\\make.ps1 render)")
        return 2
    nodes = [find_node(a.node)] if a.node else NODES
    with ThreadPoolExecutor(len(nodes)) as ex:
        res = list(ex.map(probe, nodes))
    for n, r in zip(nodes, res):
        print(f"{n['name']:8} {n['host']:15} {'UP  ' if r['ok'] else 'DOWN'} egress={n.get('egress', 'env')}"
              + ("" if r["ok"] else f"  ({r['why']})"))
        if r["ok"]:
            print(sh(STATUS_SH, jobs_for(n), blender_exe(n), "hyperframes" if is_bgl(n) else "all",
                     timeout=60, node=n).rstrip())
    n, why = pick_node(a.node, operation="status")
    log(f"next render goes to: {n['name'] if n else 'LOCAL'} ({why})")
    return 0 if n else 2


def _setup_relay(n: dict) -> None:
    """Give a relay node a restricted key on its egress node: it may only open the relay_proxy tunnel."""
    via = find_node(n["egress"].split(":", 1)[1])
    pub = sh(f"[ -f {RELAY_KEY} ] || ssh-keygen -q -t ed25519 -N '' -C motion-egress-{n['name']} -f {RELAY_KEY}; "
             f"cat {RELAY_KEY}.pub", node=n).strip()
    body = pub.split()[1]
    line = (f'restrict,port-forwarding,permitopen="127.0.0.1:{RELAY_PORT}",'
            f'command="python3 {root_for(via)}/bin/relay_proxy.py {RELAY_PORT}" {pub}')
    sh(f"mkdir -p ~/.ssh {q(root_for(via) + '/bin')} && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys\n"
       f"grep -qF {q(body)} ~/.ssh/authorized_keys || echo {q(line)} >> ~/.ssh/authorized_keys", node=via)
    log(f"{n['name']}: egress relay key installed on {via['name']} (tunnel-only, forced relay_proxy)")


def cmd_setup(a) -> int:
    off = globally_off()
    if off:
        log(off)
        return 2
    nodes = [find_node(a.node)] if a.node else sorted(NODES, key=lambda n: n.get("egress", "env").startswith("relay:"))
    script = (SKILL / "scripts" / "bootstrap-remote.sh").read_text(encoding="utf-8")
    relay = (SKILL / "scripts" / "relay_proxy.py").read_bytes()
    rc = 0
    for n in nodes:
        use_node(n)
        r = probe(n)
        if not r["ok"]:
            log(f"skip: {r['why']}")
            rc = 2
            continue
        if is_bgl(n):
            tools = sh(r'''set -eu
test "$(hyperframes --version)" = "$1"
test -x "$HYPERFRAMES_BROWSER_PATH"
test -x "$HYPERFRAMES_FFMPEG_PATH"
test -x "$HYPERFRAMES_FFPROBE_PATH"
python3 -c 'import inspect, tarfile; assert "filter" in inspect.signature(tarfile.TarFile.extractall).parameters'
node --version
"$HYPERFRAMES_BROWSER_PATH" --version
"$HYPERFRAMES_FFMPEG_PATH" -version | head -n 1''', n.get("hyperframesVersion", "0.9.39"), timeout=60, node=n)
            log(f"{n['name']}: verified packaged HyperFrames in {root_for(n)}/")
            print(tools.strip())
            continue
        log(f"== {n['name']} ({n['host']}): installing/validating the toolchain (idempotent)")
        root = root_for(n)
        p = subprocess.run(ssh_cmd() + [f"mkdir -p {q(root + '/bin')} && cat > {q(root + '/bin/relay_proxy.py')}"], input=relay, capture_output=True)
        if p.returncode != 0:
            raise RuntimeError("could not install relay_proxy.py")
        if n.get("egress", "").startswith("relay:"):
            _setup_relay(n)
        sh("ensure_egress\n" + script, root, str(CFG.get("nodeVersion", "24")), CFG["ffmpegUrl"],
           CFG["hyperframes"]["version"], CFG.get("blender", {}).get("version", ""), capture=False, timeout=3600)
        cache = Path.home() / ".cache" / "hyperframes" / "fonts"
        if cache.is_dir():
            # Seed HyperFrames' font cache (fonts/ only) so renders never depend on font downloads.
            proc = subprocess.Popen(ssh_cmd("-o", "Compression=yes") + ["mkdir -p ~/.cache/hyperframes/fonts && tar -xf - -C ~/.cache/hyperframes/fonts"],
                                    stdin=subprocess.PIPE)
            with tarfile.open(fileobj=proc.stdin, mode="w|", format=tarfile.GNU_FORMAT) as tf:
                for f in cache.rglob("*"):
                    if f.is_file():
                        tf.add(str(f), arcname=f.relative_to(cache).as_posix(), recursive=False)
            proc.stdin.close()
            proc.wait()
            log(f"{n['name']}: seeded ~/.cache/hyperframes/fonts")
        _setup_audio(n)
    return rc


def cmd_push(a) -> int:
    n, why = pick_node(a.node, operation="push")
    if not n:
        log(why)
        return 2
    push(resolve_project(a.project))
    return 0


def cmd_render(a) -> int:
    proj = resolve_project(a.project)
    a.extra = list(a.extra) + list(a.extra_args)
    engine = project_engine(proj)
    version = hyperframes_pin(proj, _make_text(proj)) if engine == "hyperframes" else None
    pref = a.node or os.environ.get("MOTION_REMOTE_NODE") or os.environ.get("MOTION_REMOTE_HOST")
    if pref and not a.local:
        node = find_node(pref)
        if not node_supports(node, engine, "render"):
            log(f"{pref} cannot render this {engine} project; BGL supports packaged HyperFrames only")
            return 2
        if is_bgl(node) and version != node.get("hyperframesVersion", "0.9.39"):
            log(f"{pref} cannot render HyperFrames {version}; use a node with that version")
            return 2
    n, why = (None, "-Local requested") if a.local else pick_node(pref, engine=engine, version=version)
    if not n:
        if a.no_fallback:
            log(f"{why}; not falling back (--no-fallback)")
            return 2
        log(f"{why}; falling back to a local render")
        if a.extra and not is_blender(proj):
            log(f"note: extra render args {a.extra} apply to remote renders only")
        return local_render(proj, a.extra)
    prof = profile(proj, a.workers, a.comp, a.extra, engine=engine)
    log(f"{why}; {rel_of(proj)} -> {prof['kind']} ({prof['detail']})")
    if prof.get("needs") and sh(f"[ -x {q(prof['needs'])} ] && echo ok || echo missing", timeout=30).strip() != "ok":
        log(f"{prof['needs']} is not installed on {n['name']}: run scripts\\remote.ps1 setup -Node {n['name']}")
        if a.no_fallback:
            return 2
        log("falling back to a local render")
        return local_render(proj, a.extra)
    with windows_render_lock(proj):
        guard_new_final_render(proj)
        jid = new_job_id(proj)
        push(proj, rdir=staged_render_dir(proj, jid))
        if prof.get("send"):
            _send_files(root_for(), prof["send"])
        meta = {k: prof[k] for k in ("kind", "outputs", "log", "detail")}
        jid = start_job(proj, prof["cmd"], {**meta, "final_render": True}, priority=a.priority, jid=jid)
    if a.detach:
        log(f"detached; collect with: scripts\\remote.ps1 poll {rel_of(proj)}   (or attach to follow it)")
        return 0
    return _follow_and_finish(proj, jid, a.verbose)


def _follow_and_finish(proj: Path, jid: str, verbose: bool) -> int:
    try:
        rc = follow(jid, verbose)
    except KeyboardInterrupt:
        log(f"stopped following; job {jid} keeps running. Resume: scripts\\remote.ps1 attach {rel_of(proj)}")
        return 130
    if rc == 3:
        return 3
    return finish(proj, job_meta(proj), rc)


def cmd_attach(a) -> int:
    proj = resolve_project(a.project)
    meta = job_meta(proj)
    if meta.get("collected"):
        return cmd_poll(a)
    need_node(meta)
    log(f"attaching to {meta['id']} on {meta['node']}")
    return _follow_and_finish(proj, meta["id"], a.verbose)


def cmd_poll(a) -> int:
    """One non-blocking look at the project's job, for callers with a command timeout (agents):
    finished -> pull outputs and return its exit code; running -> print progress, exit 4; node unreachable -> exit 3."""
    proj = resolve_project(a.project)
    meta = job_meta(proj)
    if meta.get("collected") and not meta.get("cleanup_pending"):
        log(f"job {meta['id']} already collected: " + ", ".join(str(proj / o) for o in meta.get("outputs", [])))
        return 0
    n = use_node(find_node(meta["node"]))
    r = probe(n)
    if not r["ok"]:
        log(f"{r['why']}; job {meta['id']} keeps running there. Poll again later.")
        return 3
    if meta.get("collected"):
        return finish(proj, meta, 0)
    base = f"{jobs_for()}/{meta['id']}"
    out = sh(f"if [ -f {q(base + '.exit')} ]; then cat {q(base + '.exit')}; "
             f"elif kill -0 \"$(cat {q(base + '.pid')} 2>/dev/null)\" 2>/dev/null; then "
             f"cat {q(base + '.state')} 2>/dev/null || echo RUNNING; else echo lost; fi\n"
             f"tail -c 4000 {q(base + '.log')} 2>/dev/null | tr '\\r' '\\n' | grep -v '^[[:space:]]*$' | tail -n 1", timeout=60)
    state, _, last = out.strip().partition("\n")
    if state in ("PREPARING", "QUEUED", "RUNNING", "PAUSED", "FINISHED"):
        print(f"{state} {meta['id']} on {meta['node']} (queued {meta.get('started', '?')}): "
              f"{BAR_GLYPHS.sub('', last).strip()[:160]}")
        return 4
    if not state.isdigit():
        log(f"job {meta['id']} ended without an exit status (killed or node rebooted); see scripts\\remote.ps1 log {rel_of(proj)}")
        return 1
    return finish(proj, meta, int(state))


def cmd_run(a) -> int:
    n, why = pick_node(a.node, operation="run")
    if not n:
        log(why)
        return 2
    proj = resolve_project(a.project)
    cmd = list(a.command)
    if not cmd:
        sys.exit("usage: remote.ps1 run <project> [--pull path ...] -- <shell command>")
    outputs = [relative_path(path) for path in (a.pull or [])]
    final = getattr(a, "final", False)
    if final and (not outputs or not all(is_video(path) for path in outputs)):
        raise RuntimeError("run -Final requires a project-relative -Pull path for each final video")
    with windows_render_lock(proj):
        guard_new_final_render(proj)
        jid = new_job_id(proj)
        push(proj, rdir=staged_render_dir(proj, jid) if final else None)
        jid = start_job(proj, " ".join(cmd), {"kind": "run", "detail": " ".join(cmd)[:80], "outputs": outputs,
                                              "log": "renders/remote-run.log", "final_render": final}, priority=a.priority, jid=jid)
    if a.detach:
        log(f"detached; collect with: scripts\\remote.ps1 poll {rel_of(proj)}")
        return 0
    return _follow_and_finish(proj, jid, a.verbose)


def cmd_pull(a) -> int:
    proj = resolve_project(a.project)
    meta = job_meta(proj) if (proj / LOCAL_JOB).exists() else {}
    if meta.get("final_render"):
        if a.paths and set(a.paths) != set(meta["outputs"]):
            raise RuntimeError("a final render is collected and verified as one deliverable; use poll")
        return cmd_poll(a)
    need_node(meta)
    pull(proj, a.paths or meta.get("outputs") or sys.exit("nothing to pull: give paths"),
         rdir=receipt_dir(proj, meta) if meta else None)
    return 0


def cmd_log(a) -> int:
    proj = resolve_project(a.project)
    meta = job_meta(proj)
    stored = proj / relative_path(meta.get("log", "renders/render.log"))
    if meta.get("collected") and stored.is_file():
        print("\n".join(stored.read_text(encoding="utf-8").splitlines()[-a.lines:]))
        return 0
    need_node(meta)
    print(sh(f"tail -n {a.lines} {q(jobs_for() + '/' + meta['id'] + '.log')}", timeout=60))
    return 0


def cmd_jobs(a) -> int:
    off = globally_off()
    if off:
        log(off)
        return 2
    for n in NODES:
        r = probe(n)
        print(f"== {n['name']} ({n['host']})" + ("" if r["ok"] else f": {r['why']}"))
        if r["ok"]:
            print(sh(r"""cd "$1" 2>/dev/null || exit 0
for m in *.json; do [ -e "$m" ] || continue; id=${m%.json}
  if [ -f "$id.exit" ]; then st="exit=$(cat "$id.exit")"
  elif kill -0 "$(cat "$id.pid" 2>/dev/null)" 2>/dev/null; then st=$(cat "$id.state" 2>/dev/null || echo RUNNING)
  else st=lost; fi
  printf '  %-46s %-9s %s\n' "$id" "$st" "$(tail -n 1 "$id.log" 2>/dev/null | tr '\r' '\n' | tail -n 1 | cut -c1-70)"
done""", jobs_for(n), timeout=60, node=n).rstrip() or "  no jobs")
    return 0


def cmd_cancel(a) -> int:
    proj = resolve_project(a.project)
    meta = job_meta(proj)
    if meta.get("collected"):
        log(f"job {meta['id']} has already finished and been collected")
        return 0
    need_node(meta)
    base = jobs_for() + "/" + meta["id"]
    if scheduler := meta.get("scheduler"):
        sh('python3 "$1" cancel "$2"', scheduler, base, timeout=30)
        log(f"cancellation requested for {meta['id']} on {meta['node']}")
        return 0
    sh(f"p=$(cat {q(base + '.pid')}); kill -TERM -- -$p 2>/dev/null || kill -TERM $p; "
       f"echo 143 > {q(base + '.exit')}", timeout=30, check=False)
    log(f"cancelled {meta['id']} on {meta['node']}")
    return 0


def main() -> int:
    for s in (sys.stdout, sys.stderr):
        s.reconfigure(errors="replace")
    ap = argparse.ArgumentParser(prog="remote.ps1", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    node_help = "node name or host from remote.local.json (default: first reachable idle node)"
    priority_help = "auto uses the production format, short can preempt a long render on the node"
    p = sub.add_parser("status", help="which nodes are usable now; tools, load, running jobs")
    p.add_argument("--node", help=node_help); p.set_defaults(fn=cmd_status)
    p = sub.add_parser("setup", help="install/validate the toolchain on every node (idempotent)")
    p.add_argument("--node", help="only this node"); p.set_defaults(fn=cmd_setup)
    p = sub.add_parser("push", help="incremental sync of a project to a node")
    p.add_argument("project"); p.add_argument("--node", help=node_help); p.set_defaults(fn=cmd_push)
    p = sub.add_parser("render", help="render on a node (falls back to local tools\\make.ps1 render)")
    p.add_argument("project")
    p.add_argument("--node", help=node_help)
    p.add_argument("--priority", choices=("auto", "short", "long"), default="auto", help=priority_help)
    p.add_argument("--workers", type=int, help="HyperFrames workers / Remotion concurrency (default: the node's in remote.local.json)")
    p.add_argument("--comp", help="Remotion composition id (default: the one in tools\\make.ps1)")
    p.add_argument("--local", action="store_true", help="skip the node and render locally")
    p.add_argument("--no-fallback", action="store_true", help="fail (exit 2) instead of rendering locally")
    p.add_argument("--detach", action="store_true", help="start the job and return; collect with poll (or attach)")
    p.add_argument("--verbose", action="store_true", help="stream every log line")
    p.add_argument("extra", nargs="*", help="extra render flags after --, e.g. -- --frames=0-299")
    p.add_argument("--extra-arg", action="append", default=[], dest="extra_args",
                   help="one extra render flag (repeatable; remote.ps1 -Extra maps here)")
    p.set_defaults(fn=cmd_render)
    for name, fn, hlp in (("attach", cmd_attach, "follow a running/finished job and pull its outputs"),
                          ("log", cmd_log, "tail the job log"), ("cancel", cmd_cancel, "stop the project's job")):
        p = sub.add_parser(name, help=hlp)
        p.add_argument("project")
        p.add_argument("--verbose", action="store_true")
        p.add_argument("--lines", type=int, default=60)
        p.set_defaults(fn=fn)
    p = sub.add_parser("poll", help="non-blocking: pull outputs if the job finished (exit = its code), "
                                    "else exit 4 running / 3 node unreachable")
    p.add_argument("project")
    p.set_defaults(fn=cmd_poll)
    p = sub.add_parser("run", help="push, then run any shell command in the project on a node")
    p.add_argument("project")
    p.add_argument("--node", help=node_help)
    p.add_argument("--priority", choices=("auto", "short", "long"), default="auto", help=priority_help)
    p.add_argument("--pull", action="append", default=[], help="project-relative path to pull back on success (repeatable)")
    p.add_argument("--final", action="store_true", help="verify the declared video outputs on Windows, then clean this render's staging")
    p.add_argument("--detach", action="store_true")
    p.add_argument("--verbose", action="store_true")
    p.add_argument("command", nargs="*", help=argparse.SUPPRESS)
    p.set_defaults(fn=cmd_run)
    p = sub.add_parser("pull", help="pull outputs (default: the last job's outputs)")
    p.add_argument("project")
    p.add_argument("paths", nargs="*")
    p.set_defaults(fn=cmd_pull)
    sub.add_parser("jobs", help="list jobs on every node").set_defaults(fn=cmd_jobs)
    argv = sys.argv[1:]
    tail: list[str] = []
    if argv[:1] == ["run"] and "--" in argv:
        # Everything after `--` is the shell command, verbatim; options before it stay options.
        i = argv.index("--")
        argv, tail = argv[:i], argv[i + 1:]
    a = ap.parse_args(argv)
    if a.cmd == "run":
        a.command = list(a.command) + tail
    try:
        return a.fn(a)
    except (RuntimeError, OSError, subprocess.SubprocessError, tarfile.TarError) as e:
        log(f"error: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
