# MotionGraphics: multi-engine, multi-style video workspace

One workspace for motion graphics in many styles. Every engine renders deterministically from time, reads the shared brand, and shares one audio pipeline.

**Start every video with the `video-launcher` skill.** It owns the workflow (brief → style → engine → shotlist approval → audio → build → verify → render → thumbnail → report). This file holds only what always applies.

**Any channel, any workflow.** Channels are user-stored profiles in `channels/<id>/channel.json` (identity, voice, formats, default style and workflow; contract in `channels/README.md`). Named workflows (`explainer-short`, `story-documentary`, `mechanism-3d`, `data-documentary`, `talking-comedy`, `reference-remake`, `edit-my-footage`, `source-assets`) live in `workflows/workflows.json`. “Create a <channel> video about <topic>” works for every profile: read its profile, use the requested workflow or its `defaultWorkflow`, scaffold with `scripts\new-video.ps1 -Channel <id> -Name <name> [-Workflow <w>] [-Format long|short]`, then follow the workflow's steps and the channel's `rules` skill if it has one. New channel: `scripts\channel.ps1 new <id> -Name "<name>"`.

**Named channels.** A named channel is a profile in `channels/<id>/channel.json` (`scripts\channel.ps1 list`; match the request against the profile `name` or id). Naming it is an explicit style choice: use its `style`, `defaultWorkflow` and `defaultFormat`, load its `rules` skill (`.github/skills/<rules>/SKILL.md`) and its `guidance` file when set, and create projects with its `scaffold` when set, else `scripts\new-video.ps1 -Channel <id>` (projects land in `projects\<id>\<name>`). Continue an existing episode from its brief. Ask only for a missing topic; explicit user choices override the profile.

## One home per thing

| Thing | Single home |
|---|---|
| Workflow, brief/shotlist templates, voice guide, output map | `.github/skills/video-launcher/` |
| House styles (look card + code + workflow) | `.github/skills/<skill>/` (`explainer-kit`, `toon-dialogue`, `studio-3d-explainer`, `earth-3d-explainer`, `3d-cartoon-whatif`, `3d-toy`, `papercut-explainer`, `documentary-story`), each with `style.md` |
| Thumbnails | `.github/skills/video-thumbnail/` |
| Style cards: the single source for each style's engine, skills, scaffold, setup, files and formats (contract in `styles/README.md`) | `styles/<id>.md`, and `style.md` in house skills. `scripts\style.ps1 <id>` resolves a style's full dependency bundle; `-Check` validates every card |
| Third-party skills | `.github/skills/<name>`, synced from `vendor/` by `scripts/update-vendor.ps1`. Never edit them; customise in a house skill or a style card |
| Tokens: colours, fonts, fps, formats, house voices | `brand/default.json` |
| Channel profiles: identity (name, logo, colours, fonts), voice, formats, default style and workflow, own `guidance` and reference films | `channels/<id>/` (`channel.json` + `brand/` + `voice-sample.md`; contract `channels/channel.schema.json`, guide `channels/README.md`; `scripts\channel.ps1` list/show/new/check). Channel rules skills (a profile's `rules`) only add editorial rules and read the profile; installed copies land in projects (`src/channel/`, `assets/channel/`, `assets/brand/` via `cta.identity`). `brand/default.json` holds no channel. Never rebrand global defaults for one channel |
| Named workflows (steps, gates, styles and skills per kind of video) | `workflows/workflows.json` (contract `workflows/workflows.schema.json`, guide `workflows/README.md`; `scripts\workflow.ps1`), scaffolded for any channel by `scripts\new-video.ps1` |
| Engine starter projects | `engines/<engine>` (don't build videos here) |
| Shared audio pipeline | `audio/` |
| Scaffold and maintenance commands | `scripts/` (`new-video.ps1` (any channel + workflow), `channel.ps1`, `workflow.ps1`, `new-project.ps1` (`-Channel <id>` for a channel folder), `new-<channel>.ps1`, `move-projects.py`, `style.ps1`, `skills.ps1` (read-only skill index), `update-vendor.ps1` (latest upstream), `restore-vendor.ps1` (pinned upstream), `doctor.ps1` (prerequisite check with fixes)) |
| Moving the workspace to another machine (bundle zip, restore script, pinned vendor commits, restore manifest) | `setup/` (`README.md`, `make-bundle.py`, `setup.ps1`) |
| Optional Linux render nodes on the VPN (final renders offloaded, automatic local fallback; nodes, egress, benchmarks) | `.github/skills/remote-render/` (`SKILL.md`, `remote.json`), run via `scripts\remote.ps1` |
| Research and the prompt index | `docs/` |
| Reference-video extraction (yt-dlp + ffmpeg + Whisper: script, narration, frames, cuts, loudness) and the breakdowns it produces | `.github/skills/video-reference/` → `docs/references/<slug>/` (third-party, study only) |
| Sourcing licensed real-world stills and footage (Commons, NASA, Internet Archive; PD/CC0/CC BY only) with manifest and credits | `.github/skills/asset-sourcing/` → `<project>/sourcing/` + `<project>/CREDITS.md` block |
| Editing the user's own recordings (pauses, fillers, retakes, idle screen time, reframing, loudness) | `.github/skills/footage-editor/` → `<project>/footage/edit/` |
| Plan for packaging the workspace as a public VS Code extension + agent plugin (research, architecture, phases) | `plugin/` (start at `plugin/README.md`) |
| Conditional licences, credit lines, what to do before commercial use | `docs/COMMERCIAL-USE.md` |
| Real work | `projects/<channel>/<name>/`, one folder per channel id (the channel's `scaffold`, or `scripts\new-video.ps1 -Channel <id>`, creates projects there). Work for no channel may sit at `projects/<name>/`. In commands, `<name>`/`-Project` is the path under `projects/` (e.g. `my-channel\my-short`). Move a project into a channel with `python scripts\move-projects.py <name>=<channel>` (it repairs links); details in `projects/README.md` |

When something changes, edit its home and link to it; never copy rules, commands or voice lists into a second file.

## Choosing the engine
| Need | Engine | Folder |
|---|---|---|
| React components, R3F 3D, data-driven templates, captions, maps, stickman, talking-organ cartoons, product promos | Remotion | `engines/remotion` |
| HTML/CSS/GSAP motion, kinetic type, shorts, shader transitions, charts, pixel overlays, whiteboard, narrated explainers | HyperFrames | `engines/hyperframes` |
| Hand-painted watercolour cartoon | p5.brush | `engines/p5-brush` |
| Maths / algorithm explainers | Manim | `engines/manim` |
| Photoreal / cinematic 3D | Blender (+ MCP) | `engines/blender` |

Default when the style allows both: **HyperFrames** (Apache-2.0, no company-licence threshold). Prefer Remotion when the project needs React/R3F or an existing Remotion build.

## Non-negotiable rules (all engines)
1. **Deterministic:** every visible value is a function of the frame/time. No `Date.now()`, unseeded `Math.random()`, timers, CSS transitions/animations in render paths, live physics, or network fetches during render. Seed everything.
2. **Brand from tokens:** colours/fonts/fps/sizes come from `brand/*.json` or the house style's CSS/theme (Remotion mirrors it in `src/theme.ts`). No inline hex in scene code.
3. **Motion craft:** eased or spring motion only (never linear except tracers); entrances animate 2–3 properties, stagger 3–6 frames; exits faster than entrances; holds breathe subtly; one hero-coloured element per frame.
4. **Frame 0 reads:** compose the opening deliberately; for Shorts it also serves as the cover and the loop's landing point. **Shorts never end on a like/subscribe/comment card or sign-off; long form keeps its channel outro** (shorts-layout.md "Endings"). Landscape thumbnails are dedicated still compositions. For all 9:16 work read `.github/skills/video-launcher/references/shorts-layout.md`: research the platform envelope, spend its clear area on the action, size type at playback width, and check full motion/text bounds plus native/phone/export proofs. A fixed portrait pixel band is not universal; wrap text and recompose before shrinking actors. Channel identity stays in the channel profile (`channels/<id>/channel.json`) and its supplied logo.
5. **No emoji as graphics:** draw icons in SVG/CSS/geometry.
6. **Commercial-safe only:** use sources whose licence allows commercial use (every style card has a licence line). Conditional sources (Lemo-Opuscar v2 as a reference library for our own films, Remotion's company threshold, papercut AI backdrops) and their credit lines and commercial triggers live in `docs/COMMERCIAL-USE.md`: never paste Lemo-Opuscar `STYLE.md` text into the workspace or ship `vendor/`. Excluded: `joeseesun/opus-video-prompts` (no licence), AGPL tools, MusicGen/XTTS weights, HyperFrames Pro-only skills, `vendor/_archive/motion-reel-kit.zip` (no licence). Log every external asset in the project's `CREDITS.md`.
7. **Local only:** voices and images are generated on this machine (Kokoro by default; own-voice cloning only on request). Never cloud TTS or cloud image generation.
8. **Windows:** keep the authoritative project, editable assets, and finished exports in `the MotionGraphics workspace`. Author and review there with PowerShell and local previews. Use remote nodes for final rendering and its staging (`scripts\remote.ps1 render <project>`). Collect and verify the video on Windows before the runner removes the remote job's project files. On `<restricted-node>`, keep all MotionGraphics job files, caches, and tools strictly under `/nobackup/<ssh-user>/MotionGraphics/`. This node serves HyperFrames 0.9.39 final renders only. Blender and Unreal Engine projects are prohibited there. Use the [shared priority queue](skills/remote-render/SKILL.md#shorts-priority) for all remote renders. A queued Short takes priority over a long render on the same node. The local fallback renders one heavy job at a time.

## Engine facts
**Remotion** (`projects/<channel>/<name>`; full rules travel in its `.github/copilot-instructions.md`)
- `npm run dev` → Studio · `npx remotion still src/index.ts <Id> out/check_<f>.png --frame=<f> --overwrite` · `npx remotion render src/index.ts <Id> out/<Id>.mp4 --codec=h264 --crf=17` · `npm run lint`

**HyperFrames** (skill `/hyperframes` first; contract in `.github/skills/hyperframes/SKILL.md`)
- `npm run dev` → preview/editor · `npx hyperframes check` (must pass) · `npx hyperframes snapshot` for review · `render --quality delivery` final
- Blocks before hand-building: `npx hyperframes add <block>` (`/hyperframes-registry`)
- Inline data only: `<script src="assets/beats.js">` (from `audio/beats.py`), `assets/vo/vo.js` (from `audio/tts.py`)
- Space Grotesk is not bundled: use bundled Inter/Nunito/JetBrains Mono, or add `@font-face` files in `assets/fonts/`.
- Fonts must be visible to the render compiler: it embeds only families it finds in `<style>` tags and inline styles of the HTML, not in a `<link>`ed stylesheet. Inline shared CSS into `index.html`, or the MP4 renders in fallback Arial while snapshots still look right.

**p5-brush:** `node render.mjs --sheet=0,1,2,3 --out=out/sheet.jpg` (check) · `node render.mjs --clip --out=out/video.mp4`. Rules: `ANIMATION_GUIDE.md`. Replace the "Clawd" character for commercial work.

**Manim:** `uv run manim -ql scenes/<file>.py <Scene>` (preview) · `-qh` (final) · `-s` (last-frame PNG). `MathTex` needs MiKTeX.

**Blender:** author via the `blender` MCP server (`.vscode/mcp.json`; open Blender → N panel → MCP tab → Start MCP Server). Final renders always headless: `engines/blender/render.ps1 -Scene scenes/<s>.py -Out out/<n>.mp4 [-Percent 50] [-Engine CYCLES]`, or on a VPN render node with `scripts\remote.ps1 render <project>` (Cycles ~10 s per 1080p frame there vs ~170 s here; local fallback). Locally ~5 s/frame EEVEE at 540p: keep shots short, draft at 50%.

## Shared audio (`audio/`, Python 3.12 via uv)
Run from the workspace root (`uv run --project audio python audio/<script>.py …`):
- `tts.py <script.txt> --out <project>/<assets|public>/vo --voice <voice> [--lang a|b|h] [--speed 1.1] [--words]` → Kokoro WAVs + `vo.json`/`vo.js`; with `--words`, word timings aligned onto the script's own words. Generate voiceover on Windows using the default `--remote off`. [Voice selection](skills/video-launcher/references/voices.md).
- `beats.py <track> --fps 30 --out <project>/<assets|public>/beats` → `beats.json` + `beats.js`
- `sfx.py --out <dir> [--bpm 120 --bars 16 --key A]` → owned SFX kit + optional music bed
- `foley.py --cues cues.json [--voice voice.wav] --music bed|bounce|tension|none --out mix.wav` → timed procedural foley + synth bed + voice, ducked, −14 LUFS (canvas-story-kit's `make.ps1 sound`)
- `mix.py --video in.mp4 --music bed.wav --vo vo/vo.json --cues cues.json --out final.mp4` → ducked mix at −14 LUFS
