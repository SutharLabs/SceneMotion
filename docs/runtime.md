# Tile Explainer and Cinematic Assembly runtimes

Scene Motion materializes and runs `tile-explainer` projects with HyperFrames **0.9.39**. Use the bundled starter for silent Tile production. The full MotionGraphics library adds Tile narration, the full planning catalogue and the Cinematic Assembly handoff for an approved Remotion or project renderer. Projects and generated media live in a separate output root.

## Prerequisites and configuration

Run the checks from the repository root. Install Node 22+, Python, and FFmpeg with FFprobe. Put them on `PATH` or pass their installed paths to setup. For Tile Explainer, use `-InstallHyperFrames` to install the exact HyperFrames package in the local npm cache and fetch Chrome Headless Shell through the HyperFrames CLI. Rerun without that flag when the tools are already installed.

```powershell
./scripts/setup.ps1 -Mode Render -InstallHyperFrames
./scripts/verify-setup.ps1 -Mode Render
```

Use `-ConfigPath` to select an existing config. With a new config, use `-HyperFramesPackage`, `-Browser`, `-Python`, `-FFmpeg`, and `-FFprobe` to pin paths. The runtime probe checks installed tools. Narration additionally requires the source audio environment and locally cached Kokoro and Whisper resources.

The adapter discovers existing HyperFrames npm-cache installs and its existing browser cache. It does not invoke `npx`, download a browser, install a model, or install engine packages. To pin another installed location, add `runtime` to the local config:

```json
{
  "version": 1,
  "sourceWorkspace": "./standalone-content",
  "projectsRoot": "./projects",
  "includePrivate": false,
  "runtime": {
    "hyperframesPackage": "C:/path/to/node_modules/hyperframes",
    "browser": "C:/path/to/chrome-headless-shell.exe",
    "python": "C:/path/to/audio/.venv/Scripts/python.exe",
    "ffmpeg": "C:/path/to/ffmpeg.exe",
    "ffprobe": "C:/path/to/ffprobe.exe"
  }
}
```

Only specify overrides you need. Config-relative paths resolve against the config file. Explicit CLI runtime paths resolve against the invoking directory and are pinned into the job request. The editor exposes the same overrides in `sceneMotion.runtime`.

## Reproduce the bundled silent example

For a complete Tile Explainer Studio handoff check, run `npm run verify:studio-render` from a built checkout. It creates a new calibration project through Studio, runs the operator review and production steps for the fixed test fixture, and leaves the video, stills and verification receipt under `artifacts/`. To exercise the live library, add `-- --workspace ../MotionGraphics --workflow explainer-short`.

Use a config that points at `standalone-content` and a new project name. The commands below assume the default setup output folder `projects/`. With a custom configuration, pass `--config <file>` to each Scene Motion command and adjust the sample destination.

```powershell
$cli = './packages/cli/dist/main.js'
$sample = './standalone-content/examples/silent-tile'
$project = './projects/checklist-demo'

node $cli new checklist-demo --workflow silent-tile --format 16:9 --topic 'Three states of a checklist'
node $cli scaffold checklist-demo --audio-mode silent
Copy-Item -LiteralPath "$sample/brief.md","$sample/shotlist.md","$sample/script.txt" -Destination "$project/docs"
Copy-Item -LiteralPath "$sample/scene-motion.timeline.json" -Destination $project
node $cli review checklist-demo --gate script-shotlist
```

Read the brief, shotlist, script, and timing. Record the displayed review digest after you have reviewed those files, then start `build`. Each `run` returns a job ID. Poll with `node $cli job <job-id>` until it succeeds before starting the next step.

```powershell
node $cli approve checklist-demo --gate script-shotlist --digest '<reviewed-sha256>'
node $cli run checklist-demo build
node $cli run checklist-demo check
node $cli run checklist-demo snapshot --times 0,1,2
node $cli run checklist-demo render --quality draft
node $cli run checklist-demo verify
node $cli outputs checklist-demo
```

The example is a four-second silent calibration video. Inspect the stills and video before using the delivery approval path for real work.

## Narrated production with MotionGraphics

Create a separate setup configuration using `-SourceWorkspace` with the MotionGraphics folder and pass `--config` to select it. Use the local narration environment and models for that workspace.

The examples use `node packages/cli/dist/main.js`; `npm run scene-motion --` is equivalent in the source checkout. MCP and the editor expose the same production operations, with operator review controls in the CLI/editor.

```powershell
# Create review documents, then separately materialize the tile runtime.
node packages/cli/dist/main.js new gears-demo --style tile-explainer --format 16:9 --topic "How gears trade speed for torque"
node packages/cli/dist/main.js scaffold gears-demo --audio-mode voiceover

# Complete docs/brief.md, docs/script.txt, docs/shotlist.md and explainer.json.
# Narration lines use [s1a] Text, [s1b] Text, [s2a] Text, etc.
# Run the source Humanizer file-mode pass, then fact-check the final wording.
# Record both in docs/script-review.md before presenting the script for approval.
node packages/cli/dist/main.js review gears-demo --gate script-shotlist

# An operator inspects those files and records the exact displayed digest:
node packages/cli/dist/main.js approve gears-demo --gate script-shotlist --digest <reviewed-sha256>
node packages/cli/dist/main.js run gears-demo voiceover
node packages/cli/dist/main.js job <returned-job-id>

# Listen to assets/soundtrack.wav and review the actual timed narration.
node packages/cli/dist/main.js review gears-demo --gate audio
node packages/cli/dist/main.js approve gears-demo --gate audio --digest <reviewed-sha256>

node packages/cli/dist/main.js run gears-demo build
# Poll each job to completion before starting the next step.
node packages/cli/dist/main.js run gears-demo check
node packages/cli/dist/main.js run gears-demo snapshot --times 0,1,2
node packages/cli/dist/main.js run gears-demo render --quality draft
node packages/cli/dist/main.js run gears-demo verify
node packages/cli/dist/main.js outputs gears-demo
```

Scene generation creates editable starting compositions. It does not turn arbitrary narration into a finished visual explanation. Author scene-specific visual beats, inspect moving bounds and read the source craft guidance. For portrait work, read the shared Shorts guide before staging and inspect phone-size proofs.

New tile scaffolds carry the selected channel's supported Kokoro voice, language, speed, and pause into `explainer.json`. Review those settings with the script and listen to the actual audio at the audio gate. When available, consult the source production-quality and render-quality guides. Record representative motion and technical versus visual results in `docs/production-quality.md`, which is included in the visual delivery digest alongside the output proofs.

For a reading or practice pause, set `pacing.gapAfter` in `explainer.json`, such as `{"s1a": 1.5}`. It replaces the normal gap before the next clip, including any chapter gap. Use a script ID with a following clip and a value from 0 to 60 seconds. It also applies to manual silent timing.

Narrated Tile projects can mix local sound effects into `assets/soundtrack.wav`. A new narrated scaffold enables `automaticSfx` when the local source has the first-party SFX kit. Set it to `false` to keep only manual `cues`, such as `{"shot":"s2a","sound":"click","gain":0.35}`. Optional `word` and `nth` select a spoken anchor, and `delay` shifts the cue in seconds. The adapter reads `assets/sfx/<sound>.wav`, preserving any supplied file. It can create a missing built-in effect through the pinned local SFX helper. Review the resulting mix, cue times and SFX files at the audio gate. Earlier projects without sound settings keep their narration-only mix.

## Script pass and endings

Every narrated or dialogue production follows research → draft → Humanizer → final-wording fact check → existing user script/shotlist approval → voice. Load the current `humanizer` source skill in file mode and the authoritative `.github/skills/video-launcher/references/script-humanize.md`. The source skill is synced from MIT-licensed `blader/humanizer`; the plugin reads it in place and does not bundle a vendor copy. Use an opted-in channel's `assets/voice-sample.md` when its source profile supplies one. Personal samples stay in their channel's source home and are never copied into the bundled snapshot.

Complete `docs/script-review.md` with the sections reviewed, tells found by line id, changed line ids and claim/source checks against the final wording. This document is part of the narrated script-gate fingerprint. It remains evidence for the operator to assess: file presence and hashes do not prove a pass was performed or that claims are correct. The same user script/shotlist gate remains in place; there is no separate automatic approval or new gate.

Keep line tags and their order, `script.json` keys, `caps`/`gap` values, words already used by scene/caption/SFX anchors, every claim/number/unit/caveat, beginner definitions, deliberate structure and dialogue voice. Approved ending-plan lines remain protected. Long-form outro CTA words such as like/subscribe/comment stay intact because buttons and clicks may be keyed to them. The source guide owns the full exceptions. Later wording changes repeat the pass on affected lines and re-check those claims; if audio exists, re-voice it and renew its downstream review. Do not run a prose rewrite after voicing and continue with the old soundtrack.

For Shorts, follow the source Shorts layout guide's Endings section: land the takeaway or joke, cut promptly and keep the final action leading into frame zero. No like/subscribe/comment/follow card, sign-off, logo sting, blank ending placeholder, freeze, black or fade-out belongs at the end. Inspect the last-frame-to-first-frame cut. Put the question in a pinned comment and the next-video pointer in Related Video. Long form retains its channel outro. Upload titles, descriptions and pinned comments receive the Humanizer pass in embedded mode.

Silent projects still require their existing script/shotlist review but have no narrated Humanizer prerequisite merely to use manual timing. Source-independent recipe drafts remain planning data. Existing project scripts, evidence and approvals are not rewritten automatically by this sync; a changed source pin may require a fresh reviewed materialization, and changed inputs need a fresh operator decision.

After inspecting stills and the draft MP4, review `visual-delivery`. Its digest covers the actual snapshots/renders as well as scene code, assets and the prior reviews. Delivery-quality renders require this approval. A new export changes the proof set and makes that review stale; review the resulting final media again before delivery. The adapter records file approval by a local operator and does not authenticate a person's identity.

Use `--audio-mode silent` only for intentionally silent work. Set each script line's duration in `scene-motion.timeline.json`. Silent projects explicitly skip the audio approval requirement; they still require script/shotlist approval. There is no generated voice or soundtrack in this mode.

## Cinematic Assembly handoff

With the current full MotionGraphics library selected, create a `cinematic-assembly-short` project in Studio or through `create_project`. The named workflow selects the portrait Remotion assembly style and defaults to a 2160 × 3840 export with timed Foley. Probe Python, FFmpeg, FFprobe and the source packager with `probe_runtime({style: 'cinematic-assembly'})` or the CLI equivalent below.

```powershell
node packages/cli/dist/main.js runtime --style cinematic-assembly
node packages/cli/dist/main.js scaffold assembly-demo --audio-mode foley
```

Substitute your planned project name for `assembly-demo`. Follow `docs/assembly-handoff.md` inside the scaffold. Complete `assembly.cues.json`, including the total frames, the chosen 30 or 60 fps cadence and the 48 kHz cue timing. Review the visual shotlist, displayed copy and cues. Record approval of the displayed `script-shotlist` digest through the local operator CLI or editor.

Use the approved local MotionGraphics Remotion or project renderer to produce the complete portrait H.264 preview with its 48 kHz AAC mix. Record the project-relative preview and timing paths and their SHA-256 hashes in `assembly.release.json`. Keep the approved encoded audio payload and timing when assembling the native 2160 × 3840 master. Use the source workflow’s release record to associate the preview, master, selected portrait JPEG cover and `YOUTUBE-UPLOAD.md` with the same revision.

Add `upload.thumbnail` with the JPEG's project-relative `path`, `sha256` and zero-based `frame`. Add `upload.guide` with the guide's project-relative `path` and `sha256`. Keep the named receipt when the source renderer already wrote one. A historical receipt without a release identifier also needs its SHA-256 in `native.verificationSha256`.

| Scene Motion job | Required approvals | Result |
|---|---|---|
| `check` | `script-shotlist` | Checks the preview hash, portrait framing, cadence, exact frame count, timing and full audiovisual decode. Review the actual preview and mix before approving `audio`. |
| `verify` | `script-shotlist`, `audio` | Checks the native 4K master, exact decoded frame grid, full decode and preservation of the encoded Foley payload and packet timing. Writes `out/verification.json` by default, or uses the release record's receipt path. Review the master, cover and upload copy before approving `visual-delivery`. |
| `package` | `script-shotlist`, `audio`, `visual-delivery` | Revalidates the master and reviewed fingerprints, then writes `out/<revision>-upload.zip` containing the verified master, reviewed JPEG and upload guide. |

Use `run <project> <step>` or MCP `run_step` without Tile rendering options. Poll the returned job ID and inspect the actual results. The handoff writes its receipt and package locally. Operator approval binds exact input digests and stays with the CLI or editor review controls.

## Jobs, cancellation and recovery

`run` returns promptly with a UUID. The worker continues after that CLI command exits or the editor action ends. Requests, atomic status, cancellation markers and bounded logs are kept under `<projectsRoot>/.scene-motion/jobs/<uuid>/`. Use `jobs`, `job <uuid>` and `cancel <uuid>`. Cancellation is acknowledged after the owned subprocess stops; a request is not an immediate completion claim.

Every step takes an ownership-checked per-project lock. Voiceover, check, snapshot, render, verify and package also share one heavy-resource lock. A conflicting job fails promptly. Tile snapshots use a new job directory and Tile renders use a new UUID filename. Assembly packages use the release revision in their filename. Use a new revision for a new package.

A stale heartbeat is reported as `interrupted`. Scene Motion does not kill a persisted PID or steal its locks. Inspect the saved request, log, outputs and owned processes before manually recovering a stale lock. Lock locations are `<projectsRoot>/.scene-motion/render.lock` and `project-locks/<project>.lock`. Do not delete a lock while its worker or descendants may still run.

## Provenance and execution boundary

The project runtime manifest records source hashes and hashes of materialized house code, local GSAP and local fonts. The helper, selected style/skills, brand and applicable speech sources are pinned. A changed source pin stops execution and requires a fresh reviewed materialization. `CREDITS.md` records the local resource table; complete font notices accompany the local font files. This is the beginning of content provenance, not public redistribution clearance.

The adapter launches fixed executables with argument arrays and an environment allowlist. It rejects project escapes, linked write paths, changed reviews, redirected HyperFrames paths and common external references in HTML/JS/CSS. The existing local speech command runs with `--remote off` and offline model settings. The normal generated tile project uses local GSAP and fonts. These measures do not constitute an operating-system network sandbox: editable scene code and explicitly configured installed tools must be trusted.

The review file list accepts at most 256 files, 50 MiB per file and 256 MiB total. Assembly streams fingerprints for larger media and binds those hashes into its approvals. Tile snapshot calls accept 1–12 times between 0 and 600 seconds. Tile render verification checks dimensions, frame rate, timeline duration, decoded frame count, explicit audio mode and full video decoding. The operator separately assesses narrative quality and audiovisual results.

See the [host matrix](host-matrix.md) for runtime and assistant verification. The runtime commands write project artifacts locally. Publishing and remote execution use separate workflows.
