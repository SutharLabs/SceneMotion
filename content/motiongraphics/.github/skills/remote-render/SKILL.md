---
name: remote-render
description: Offload HyperFrames, Remotion, and Blender renders from the Windows workspace to optional Linux render nodes reached over SSH. Keep the authoritative project on Windows and collect the finished output into its original project path. Use for render staging, detached rendering, collection, and render-node setup or status checks.
---

# Remote render

`the MotionGraphics workspace` holds the authoritative projects, editable assets, and finished exports. The nodes stage working copies for detached renders. The runner collects each final video into the Windows project's normal output path, verifies the copy on Windows, and then removes that render's staging files. If no compatible node is usable, the same command can render locally.

Workspace root = three folders up from this file. Config: `remote.json` (shared defaults: versions, timeouts, sync excludes) merged with your private `remote.local.json` (nodes, SSH user, remote root; git-ignored, never synced or shared; template `remote.local.example.json`, or point `MOTION_REMOTE_CONFIG` at another file). No local file means every render and voice runs locally. Runner: `scripts/motion_remote.py` (stdlib Python), called through `scripts\remote.ps1`. Measurements and routing evidence: `references/benchmarks.md`.

## What runs where

| Step | Where | Why |
|---|---|---|
| Agent, brief, script, scene code, `check`, snapshots, previews, Studio | laptop | interactive, needs the editor and your eyes; seconds per run |
| **Voice** (`audio/tts.py`: Kokoro EN/HI, VoxCPM2 cloning, `--words`) | Windows | keeps narration and its timing in the project |
| Beats, SFX, mix, `verify`, thumbnails | laptop | small, fast, already tuned locally; outputs feed the render |
| **Final render** (HyperFrames `render`, Remotion `render`, Blender scene scripts) | **compatible node** (`scripts\remote.ps1 render`) | 2-30x faster, laptop stays free |
| **3D modeling from code** (bpy scripts: meshes, modifiers, Geometry Nodes, GLB/FBX/OBJ/STL export) | Windows | keeps the editable model and generated assets with the project |
| Interactive Blender authoring (Blender MCP, viewport) | laptop | needs the Blender UI; the nodes are headless |
| Render-related jobs (batch stills, `hyperframes benchmark`, long Manim renders) | compatible node via `run` | keeps Windows available for authoring |

After a remote render, continue with the project's normal local editorial and publishing checks (`tools\make.ps1 verify`, mix, thumbnail). Run those checks against the collected video in its Windows project.

## BGL render node

`<restricted-node>` uses **`/nobackup/<ssh-user>/MotionGraphics/`** as its sole MotionGraphics workspace. All staging, job state, render files, tools, caches, and temporary files must stay within that exact directory. Each final render stages its own project copy under `work/render-jobs/<job-id>/` inside that workspace.

Use this node for the built-in HyperFrames 0.9.39 `render` workflow. Blender and Unreal Engine projects are prohibited on `<restricted-node>`. The runner also refuses Remotion, arbitrary `run` commands, and standalone `push` on BGL. `setup` validates the existing portable installation in place.

Run from `the MotionGraphics workspace`:

```powershell
scripts\remote.ps1 status -Node <restricted-node>
scripts\remote.ps1 setup -Node <restricted-node>
scripts\remote.ps1 render <project> -Node <restricted-node> -Detach -NoFallback
scripts\remote.ps1 poll <project>
```

Once the detached submission returns a job ID, rendering continues while Windows is logged off. Run `poll` from Windows to collect and verify the video when you reconnect. Cleanup removes the job's staging copy. Keep the reusable `.tools`, `.cache`, `.jobs` scheduler, and `work/tmp` in place for subsequent jobs.

## Voice (audio/tts.py)

Run `audio/tts.py` on Windows using the default `--remote off`:

```powershell
uv run --project audio python audio/tts.py <script.txt> --engine voxcpm --lang h --ref audio/my-voice/<name>.wav --ref-text "<transcript>" --out <project>/<assets|public>/vo --words
```

For a separate request that explicitly specifies remote synthesis, `--remote auto` selects a node and `--remote <node>` pins one. The tool stages the script and any explicit reference clip, collects the WAVs and timing manifests into `<out>` on Windows, and removes the remote voice job folder. If the nodes are unavailable, synthesis falls back to Windows.

- Runs are offline on the node (`HF_HUB_OFFLINE`, `UV_OFFLINE`): `setup` installs both uv envs, caches VoxCPM2, Kokoro and Whisper, and warms Kokoro EN/HI (its English G2P installs a spaCy model at first use). A node without them is skipped with "run setup"; after changing `audio/` dependencies run `scripts\remote.ps1 setup` again.
- Per-node settings: each node's `tts` in `remote.local.json` (`voxcpmDtype`: `checkpoint` = bf16, for CPUs with `avx512_bf16`; `float32` otherwise; `voxcpmThreads`).
- Recordings in `audio/voice-samples` and `audio/my-voice` never sync; only the clip given to `--ref` travels, and it is deleted after the run. Clone only your own voice or one you have permission to use.
- Output is not bit-identical to a laptop run (different precision and CPU), so re-time scenes from the new `vo.json` as usual.

## Blender (3D)

Blender-capable nodes get Blender (version pinned in `remote.json` `blender.version`, equal to the laptop's) at `<root>/.tools/blender-<version>/blender`, installed and checksum-verified by `setup`. Use those nodes or Windows for Blender. Cycles renders on the CPU on these nodes (a 24-core node ~10 s per 1080p frame vs ~170 s on the laptop). EEVEE works through software GL but is slower than Cycles there.

- **Render a Blender project** (scaffolded with `-Engine blender`): `scripts\remote.ps1 render <project> -Extra '--scene=scenes/<s>.py' -Extra '--seconds=6' -Extra '--out=out/<name>.mp4'`. Options are `render.ps1`'s (`--scene= --out= --percent= --engine= --seconds=`), with its defaults. The node renders the PNG frames, encodes with the brand fps (CRF 17, like `render.ps1`) and pulls only the MP4. Without `--engine=` the node uses `remote.json` `blender.engine` (CYCLES); the local fallback runs `render.ps1` with the given options, whose default is EEVEE, so pass `--engine=` when the two must match.
- **Model or export from code:** run the Blender authoring script on Windows and keep the resulting asset in its project. Stage that asset with the scene for remote rendering.
- **Interactive authoring** with the Blender MCP stays on the laptop (it drives the open Blender UI). Save the scene as a script or `.blend` in the project, then render it on a node.
- Scenes read `brand/*.json`; the runner sends them with each render. Textures, HDRIs and `.blend` files must sit inside the project to travel.

## Routing (from measurements, `references/benchmarks.md`)

| Project | Local | Node (end to end, incl. transfer) | Use |
|---|---|---|---|
| Remotion toon (talking-character cartoon) | ~22 min / 2-min short | ~1.5 min | node |
| HyperFrames 2D 4K (tile explainers and Shorts) | 22-56 min | 3-8 min (first push of a long film adds ~2 min) | node |
| HyperFrames 3D (three.js, 1080p) | ~3 min | ~3 min (render 2x faster; upload eats the gain) | either; node keeps the laptop free |
| Blender Cycles 1080p (Cinematic 3D) | ~170 s/frame (EEVEE 17 s) | ~10 s/frame (24-core node) | node |
| Iterating: snapshots, `check`, single stills | seconds | slower (sync) | laptop |

Node order follows `nodes` in `remote.local.json`. Put the fastest node with direct internet first. The runner prefers an idle reachable node with a compatible engine when the preferred node is busy. Each node renders one active heavy job at a time.

## Shorts priority

- Submit every remote video render through this runner. By default, priority comes from `docs/production.json` or the project's `-short` or `-shorts` suffix. Supply `-Priority short` or `-Priority long` when the format needs an override or for a custom final video render submitted with `run -Final` on a compatible node.
- A Short queued on a node with an active long render suspends that render on the node. The paused process and its output stay in place. The node resumes the long render automatically after the queued Shorts have finished. Long renders wait behind Shorts on the same node.
- Use `status` or `poll` to check a queued or paused job and retain its receipt. Each managed final render has its own staged copy. Where older workflows still use a shared project mirror, the runner protects its inputs against changes during an active job. A VPN interruption leaves the queue and its jobs on the node.

## Commands

```powershell
scripts\remote.ps1 status                         # which nodes are up, tools, load, running jobs; exit 0 = a node is usable
scripts\remote.ps1 render <project>               # stage, render, collect, verify on Windows, clean up
scripts\remote.ps1 render <project> -Node <name>   # pin a node (name or host)
scripts\remote.ps1 render <project> -Detach       # start and return; collect later with poll (or attach)
scripts\remote.ps1 render <short> -Priority short -Detach -NoFallback
scripts\remote.ps1 render <project> -Local        # force the local tools\make.ps1 render
scripts\remote.ps1 render <project> -NoFallback   # exit 2 instead of rendering locally
scripts\remote.ps1 render <project> -Workers 16 -Extra '--frames=0-299'
scripts\remote.ps1 poll <project>                 # check the job, or collect and verify a finished render
scripts\remote.ps1 attach <project>               # follow the job to completion and collect it after a disconnect
scripts\remote.ps1 log <project>                  # tail the job log;  jobs = every job on every node;  cancel <project>
scripts\remote.ps1 run <project> -Pull out/x.png -- '<shell command>'   # non-final jobs on a compatible node
scripts\remote.ps1 run <project> -Final -Priority long -Detach -Pull out/video.mp4 -- '<custom render command>'
scripts\remote.ps1 setup [-Node <name>]           # install/validate the node toolchain (idempotent)
```

PowerShell drops the `--` before the script sees it, so quote the shell command as one string and give each pulled path its own `-Pull`.

`<project>` is a folder name under `projects/` (any channel) or a path. Profiles are detected from the project itself and follow its `tools\make.ps1 render` settings (HyperFrames version, quality, resolution, ready timeout, or Remotion arguments). Blender projects follow `render.ps1` (see "Blender"). Projects with no render profile (Papercut, Manim, p5.brush) use `run -Final` on a compatible node or render locally.

Environment switches: `MOTION_REMOTE=off` disables nodes for the session (everything renders locally); `MOTION_REMOTE_NODE=<name>` pins a node. `remote.json` `"enabled": false` disables them permanently.

## Collecting and retrying a final render

- Windows collects the finished file, checks its SHA-256 against the remote copy, and decodes the full first video stream and every audio stream with FFmpeg before placing the verified file in the Windows project. Keep `ffmpeg` available on the Windows `PATH`. This workflow applies to built-in `render` and, on compatible nodes, custom `run -Final`.
- Await the collection call's completed result before inspecting or announcing the stable output. A download or “pulled” message can precede verification and promotion; until promotion, an existing output path may still contain the previous video. Check the current job's receipt and the promoted file's dimensions, frame count and fingerprint rather than treating path existence as readiness.
- After verification succeeds, the runner removes the job's own staging files. The node's reusable toolchain, caches, and scheduler stay available for future jobs.
- If downloading or verification fails, keep the `.remote-job.json` receipt and use `scripts\remote.ps1 poll <project>` to retry. The remote staging files are kept for recovery. If cleanup is pending after successful verification, the Windows video remains available and `poll` retries cleanup.
- For multi-node work, report native rendering, local transfer, clip verification and final assembly as separate stages. A completed remote range with a stalled transfer is a collection problem. Check job receipts and actual byte progress, retain partial data, and retry collection of only the missing ranges. Where the authorized transfer method supports resume, reuse the existing bytes and require the original remote SHA-256 and local full decode before promotion. Preserve the completed job output until that verification passes.
- Older job receipts and non-final `run` jobs use their original collection workflow. Use `run -Final` for custom deliverable videos so they receive final verification and cleanup.

## With and without the VPN

- **VPN down / nodes off:** `render` notices in about 3 s and runs the local render. Nothing to remember.
- **VPN drops mid-render:** the job keeps running on the node (detached `setsid nohup`). The runner retries every 15 s for `reconnectMinutes` (10), then exits **3** and prints the attach command. Run `scripts\remote.ps1 attach <project>` or `scripts\remote.ps1 poll <project>` when connected again to resume collection.
- **Ctrl+C:** only stops following (exit 130); the job continues. `attach` or `cancel` it.
- Exit codes: 0 success, 1 render, command, or collection error, 2 no compatible node usable (and no fallback), 3 disconnected while the job continues, 4 queued, running, or paused (`poll` only), 130 detached by Ctrl+C. Read the output for verification or cleanup errors before submitting a new render.

The local job record is `projects/<...>/<project>/.remote-job.json`; the full remote log is saved next to the output (`renders/render.log`, Remotion `out/render.log`).

## Agents (Copilot, Codex)

Any agent that can run PowerShell uses the same commands; nothing is agent-specific. Codex reaches this file through `AGENTS.md` (it does not scan `.github/skills`), so open Codex at the workspace root.

- **Sandbox:** checked with Codex 26.1111 in its default `workspace-write` sandbox: `ssh` reaches the nodes, the key in `~\.ssh` is read, and `status`, `run`, `render -Detach` and `poll` work unchanged. Everything written stays inside the workspace. If `status` reports `unreachable (VPN down, or a sandbox without network access)` while the VPN is up, the sandbox is blocking the network: approve running the command outside the sandbox, or set `[sandbox_workspace_write]` `network_access = true` in `~/.codex/config.toml`. Otherwise every command silently takes the local path.
- **Command timeouts:** agent shell calls are time-limited, and a full render or voice clone takes minutes. Never wait on `render` (without `-Detach`) or `attach` in one call. If a following command is killed, only the following stops and the job runs on, so you can still `poll` it. If a local fallback render or a `tts.py` run is killed, its work is lost. The pattern:
  1. `scripts\remote.ps1 status`: exit 0 means a node is usable.
  2. `scripts\remote.ps1 render <project> -Detach -NoFallback` returns in seconds (a `run ... -Detach -Pull <path> -- '<cmd>'` works the same way). Exit 2 means no node: run the local render (`tools\make.ps1 render`) as a long-running or background command, or tell the user.
  3. `scripts\remote.ps1 poll <project>` every 1-2 minutes. Exit 4 means queued, running, or paused. Exit 0 reports the collected paths. Exit 3 means the node is unreachable, so poll again when connected. For other errors, check the reported failure and use `scripts\remote.ps1 log <project>` to inspect a failed render.
- **Voice:** `audio/tts.py` has no detach. Give it a timeout of at least 3x the narration length plus 2 minutes (VoxCPM2 cloning ~2x real time on a bf16 node; Kokoro takes seconds), or run it as a background command and wait for it to finish. If it is killed, run it again.
- **Quoting:** put the shell command for `run` in single quotes after `--`, and give each pulled path its own `-Pull`.
- **Limits:** authentication is by SSH key only (`BatchMode`); the node password is never needed or stored. Run `setup` and `cancel` only when the user asks, because they change shared machines or stop work.

## How it works (for maintenance)

- **Sync:** project files are uploaded as a tar stream over SSH. A managed final render stages them under `<root>/work/render-jobs/<job-id>/`. Other jobs can retain the existing `<root>/projects/<channel>/<name>` mirror, refreshed using a size and mtime manifest. `remote.json` `exclude` keeps `node_modules`, renders, caches, and review folders local.
- **Pull:** files over 16 MB can use four parallel byte ranges (VPN download varies 1.5-10 MB/s per stream). The final render workflow checks the SHA-256 for every declared output and decodes the video on Windows before replacing the destination and cleaning up staging.
- **Jobs:** The detached queue runs on each node and retains the job receipt, PID, log, state and exit status under `<root>/.jobs/`. It keeps one active heavy job per node and resumes a suspended long render when the Short queue drains.
- **Remotion:** `npm ci` on the node when `package-lock.json` changes, then `remotion browser ensure`, then the project's render with `--concurrency`.
- **Egress:** a node with `egress: direct` goes straight out and ignores a slow site proxy in `/etc/environment`. A node without direct internet (`egress: relay:<node>`) opens, before each job, an SSH tunnel with a tunnel-only key to `relay_proxy.py` on that node. If the relay is down it falls back to the site proxy (slow but working). `egress: env` uses the node's own proxy settings.
- **Toolchain:** `setup` validates the portable BGL runtime in place. On nodes that use `scripts/bootstrap-remote.sh`, it installs fonts, Chrome and Blender runtime libraries, Node, static FFmpeg, uv, the HyperFrames pin and Chrome, and the checked Blender pin. It seeds cached fonts from Windows and prepares the voice environments and models (`audio/`, `audio/voxcpm`).

## Adding a node or reinstalling the key

1. Install the laptop key once (the password is typed, never stored):
   `ssh-copy-id <user>@<host>` from a shell that has it, or append `~\.ssh\id_rsa.pub` to `~/.ssh/authorized_keys` on the node (accept the host key first with a plain `ssh <user>@<host>`). Never put a password in any file.
2. Add `{ "name", "host", "cpus", "egress": "direct" | "relay:<node>" | "env", "hyperframesWorkers", "remotionConcurrency" }` to `nodes` in your `remote.local.json` in priority order. Set `user` and `root` at the top level or override them for an individual node. Set the BGL node's `root` to `/nobackup/<ssh-user>/MotionGraphics/`. Test direct egress on nodes configured for it with `env -u http_proxy -u https_proxy curl -sI https://registry.npmjs.org/`.
3. `scripts\remote.ps1 setup -Node <name>`, then `status`. Benchmark one known project and add the row to `references/benchmarks.md`.

## Shared-machine etiquette

Treat the nodes as shared machines. Keep MotionGraphics jobs inside their configured workspaces and leave system services and unrelated packages alone. On `<restricted-node>`, the strict workspace includes all render caches and temporary files. Jobs run niced, one active heavy job per node. Use `status` to check available disk space and `poll` to finish a job's verified collection before its staging is removed.
