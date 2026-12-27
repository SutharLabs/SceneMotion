---
name: video-launcher
description: Start-to-finish launcher for making any video in this workspace. Turns a request into a project, picks the style card and engine (Remotion, HyperFrames, p5.brush, Manim, Blender), runs brief → shotlist → audio → build → verify → render → mix, and reports exactly where the exported files are. Use whenever someone asks to make, start, create or launch a video, reel, short, explainer, promo, intro or animation, asks "where is my video / render / export", asks which styles are available or wants to choose a style, or wants to add a new engine or style to the workspace.
---

# Video launcher

The entry point for every video in this workspace. It **orchestrates**; the craft lives in the style cards (`styles/*.md`) and the engine skills. Keep this file short: details go in `references/`, engine facts go in `engines.json`.

Workspace root = three folders up from this file. Every path below is relative to it. For narrated multi-scene films, 3D explanations or a quality rebuild, read [references/production-quality.md](references/production-quality.md) at intake and apply its relevant checks through delivery. Keep simple work proportional.

## 0. Route the request

**Any channel, any workflow.** Channels are user profiles in `channels/<id>/channel.json` (`scripts\channel.ps1` lists them; `scripts\channel.ps1 new <id> -Name "..."` adds one), and workflows are named recipes in `workflows/workflows.json` (`scripts\workflow.ps1`). “Make a <channel name> <workflow or format> about X” resolves the channel by id or `name`, the workflow by id or `name` (else the channel's `defaultWorkflow`), and the style using the [workflow style resolution rules](../../../workflows/README.md). Start it with `scripts\new-video.ps1 -Channel <id> -Name <name> [-Workflow <id>] [-Format long|short] [-Style <id>]` (`-DryRun` first shows the plan). It runs the channel's own scaffold when the style is the channel's, otherwise the style card's scaffold and setup, and writes `docs/workflow.md` (the steps) and `docs/production.json`. Follow `docs/workflow.md`; the steps below are the detail behind each one. A channel with `rules` also loads that rules skill.

Resolve a named channel before generic genre matching. A named channel is a profile in `channels/<id>/channel.json` (`scripts\channel.ps1 list`; match the request against the profile `name` or id). Naming it selects the channel identity and defaults. Resolve the selected workflow’s format and style with its full dependency bundle, load its `rules` skill (`.github/skills/<rules>/SKILL.md`) and its `guidance` file when set, and create projects through `scripts\new-video.ps1 -Channel <id>` so the planner selects the scaffold (projects land in `projects\<id>\<name>`). Continue an existing episode from its brief. Ask only for a missing topic; do not ask the user to choose between the channel layer and its base kit. Explicit user choices (format, engine, an alternative route the channel's rules skill offers) override the profile.

| Request | Go to |
|---|---|
| "Make / start a video about X" | Step 1 |
| A channel from `channels/` (any user channel) and/or a workflow name: `explainer-short`, `story-documentary`, `mechanism-3d`, `data-documentary`, `talking-comedy`, `reference-remake`, `edit-my-footage`, `source-assets` | `scripts\new-video.ps1 -Channel <id> -Name <name> -Workflow <id>`, then the project's `docs/workflow.md`. A new channel: `scripts\channel.ps1 new <id> -Name "..." -Style <style> -Workflow <workflow> [-Logo <png>] [-Voice <kokoro>]` |
| Documentary storytelling look: big condensed uppercase words, yellow highlights on a realistic paper ground (or aged parchment, kraft, dark, blueprint grid, cork case board), evidence photos with date tags, whip / slide-over / zoom / chapter-wipe transitions, "the true story of…", "the science of…" (16:9 or 9:16) | Step 1, then the `documentary-story` skill (style `documentary-story`, HyperFrames default, Remotion kit available; grounds from the `grounds` skill) |
| Just a realistic paper, aged parchment, kraft, blueprint or case-board background (or ink-and-wash strokes) for another style or project | The `grounds` skill (`.github\skills\grounds\scripts\setup.ps1 -Project <name> -Ground <id>`) |
| A named channel “Create a <channel name> video / Short [about X]”, a new part of one of its series, or continuation of one of its episodes | Step 1, then the channel profile as above: its style bundle (`scripts\style.ps1 <style>`), `rules` skill, `guidance` and `scaffold` |
| Narrated explainer / tutorial / "explain X simply" (from a topic, script or transcript) | Step 1, then the `explainer-kit` skill: style `tile-explainer`, scaffold with `-Kit explainer` |
| Talking organs / food / objects comedy, "what happens to your body when…" | Step 1, then the `toon-dialogue` skill: style `toon-dialogue`, scaffold `-Engine remotion -Blank`, then its `setup` |
| 3D procedure / anatomy explainer: "how does <treatment / surgery / machine> work", a cutaway of one object step by step | Step 1, then the `studio-3d-explainer` skill: style `studio-3d-explainer`, scaffold `-Kit explainer`, then its `setup` (`-Model molar` for dental topics, `-Model motor` for "inside a machine": explode, x-ray, section cut) |
| A portrait studio assembly driven by part contacts, timed Foley and a visible payoff | Select the `cinematic-assembly-short` workflow and read the [assembly skill](../cinematic-assembly-short/SKILL.md). |
| Cartoon 3D "what if / could X stop Y" Short with 3D people and props, slow-motion impact, 1-3 word captions (Zack D. Films format) | Step 1, then the `3d-cartoon-whatif` skill: scaffold `-Engine hyperframes -Resolution portrait`, then its `setup` |
| Cute 3D toy / vinyl mascot acting out one idea, mascot reaction or product moment (8-30 s) | Step 1, then the `3d-toy` skill: scaffold `-Engine hyperframes`, then its `setup` |
| Paper-cut / cut-paper diorama explainer reel | Step 1, then the `papercut-explainer` skill: scaffold `-Engine remotion -Blank -Resolution portrait -SkipInstall`, then its `setup` |
| A narrated story Short in a canvas-story look: body "what happens if…" in 3D (`body-journey-3d`) or flat 2D x-ray (`body-xray-flat`), unsolved mystery / true crime (`true-crime-3d`), funny true story (`funny-story-3d`), "what would you do if…" survival steps (`stickman-survival`), history on cut-paper maps (`paper-history`), shadow-puppet / shadow-play reel, Hindi or English (`shadow-puppet`) | Step 1, then the `canvas-story-kit` skill: scaffold `-Engine hyperframes -Resolution portrait`, then `setup.ps1 -Project <name> -Style <style>` |
| A named Lemo-Opuscar look ("in the blueprint / ukiyo-e / risograph style"), or a look no card covers (art movement, print technique, period animation) | Step 1, then style `opuscar-look` (HyperFrames): read the look in `vendor/lemo-opuscar/styles/<slug>/`, describe it in our own words, credit row from `docs/COMMERCIAL-USE.md` |
| Realistic Earth / climate "what if" documentary: sea level, ice, cities underwater, a new world map | Step 1, then the `earth-3d-explainer` skill: style `earth-3d-explainer`, scaffold `-Engine remotion -Blank` (add `-Channel <id>` for a channel), then its `setup` |
| Continue an existing project | Find it under `projects/<channel>/` (or `projects/` for no channel), read its `docs/brief.md` + `shotlist.md`, and resume at the first unfinished step. For a cross-chat or cross-owner continuation, use [production-handoff](../production-handoff/SKILL.md). |
| Build or refine a 3D asset from stills, character sheets, reference video or an existing mesh | Use [3d-asset-production](../3d-asset-production/SKILL.md) for the asset. For a film, resolve its style and engine as usual. |
| Study a video link or file: "extract / break down its script, narration, frames or pacing" | The `video-reference` skill extracts and documents the study under `docs/references/<slug>/` |
| Create original work based on an outside video: "use this as a template", "recreate this Short" or "make our version" | Select the `reference-remake` workflow. Read [references/reference-remake.md](references/reference-remake.md) before choosing the style or scaffolding. Reuse a completed reference study when available and apply the named channel's rules. |
| Real photos, NASA/archive footage, proof inserts or B-roll for a project: "find a public-domain photo of X", "source footage of Y", "credit these images" | The `asset-sourcing` skill (Commons/NASA/Internet Archive, PD/CC0/CC BY only, manifest + CREDITS.md block), after the episode's media contract allows sourced media |
| The user's own recordings to tighten: "cut my pauses / ums / retakes", "speed up the idle parts of my screen recording", "vertical cut of my talking head", own voice takes | The `footage-editor` skill (`footage\` → scan → tighten → idle → render → `cut.mp4`/`cut.wav` + `cut.words.json`), then the project's engine places the cut |
| "Where is my video / export?" | Step 8 only (read-only) |
| "Add a new engine / style / skill" | `references/extending.md` |
| "Make it look more realistic / cinematic / less generic", a render that looks flat or cheap, launch-film polish | `references/render-quality.md` (post finish per engine, craft skills, house overrides), applied inside the project's own style |
| "Which styles are there?" / "Let me choose the style" | Step 2, **Let the user choose**: show the menu, change nothing |

## 1. Brief and clarification

Read the request, channel instructions, reference project and existing brief before asking. Reuse settled choices and decisions explicitly delegated within clear bounds. If a consequential choice remains unclear, ask concise relevant questions **before dependent script writing, asset sourcing, voice generation or rendering**. Examples: scientific cause/timescale, audience/runtime, visual reference, realistic versus stylised treatment, footage versus rendered imagery, or geographic source. Explain the choice, offer a recommendation when useful, and bundle related questions through the available question tool or ordinary chat. Wait for required answers; continue independent research/preparation only. Silence and elapsed time are not approval. There is no one-round limit when a new material ambiguity appears. Routine implementation decisions that follow the approved direction do not require questions.

Record topic/goal, format (16:9 · 9:16 · 1:1), length, voiceover (none · a house voice from `brand/default.json` `voice`, chosen with `references/voices.md` · own cloned voice later), music (synth · own track), commercial use (assume yes), decisions and unresolved questions in `docs/brief.md`. Resolve consequential open questions before the script/shotlist approval pack. Confirm a material runtime expansion in that pack before generating the full voice track.

Record a named channel/profile separately from shared defaults, plus native export sizes, target duration including CTA, safe-framing guide and final output names. User/project/channel choices take precedence over the generic brand. Keep reusable production learning in the base skill and channel identity in its own layer; do not alter `brand/default.json` for one channel. See `toon-dialogue/references/production-contract.md` for talking-object films.

For **all 9:16 videos, every channel and engine**, read [references/shorts-layout.md](references/shorts-layout.md) before composition. Record a researched platform envelope, then fit scene slots, large key action and phone-readable type inside it. The reusable generator is `python .github/skills/video-launcher/scripts/shorts_layout.py --project <name>` (other engines pass design dimensions). Existing project contracts take precedence after review; generation refuses to overwrite them.

## 2. Pick the style, and resolve all its dependencies

The style cards are the single source of truth (contract in `styles/README.md`). Never piece the dependencies together by hand; resolve them:

1. **Shortlist:** run `scripts\style.ps1` to list every style with its engine, formats and best-for line.
2. **Choose** with these rules, in order:
   - **Explicit wins:** a style the user names or a project they continue (read its `docs/brief.md`).
   - **Workflow style:** when the selected workflow sets `preferDefaultStyle`, resolve that style with the channel’s editorial and identity rules.
   - **Named channel:** a channel profile counts as the explicit choice of its `style`, with its full base-kit dependency bundle and channel defaults. Apply user overrides without another style-selection round. When its rules skill offers an alternative engine route, pick it only on the user's request or the rules skill's criteria; for a reference recreation, apply the [look proof](references/reference-remake.md#prove-the-look-and-choose-the-engine) when choosing a renderer within the request.
   - **House style first:** if a ★ house style fits (`tile-explainer` for narrated explainers and Shorts, `toon-dialogue` for talking-object comedies, `studio-3d-explainer` for 3D procedure explainers built around one cut-open model, `earth-3d-explainer` for realistic globe/sea-level/climate "what if" documentaries, `3d-cartoon-whatif` for cartoon 3D "what if" Shorts, `3d-toy` for toy-mascot clips, `papercut-explainer` for paper-diorama reels, `documentary-story` for story-told documentaries and explainer Shorts on any channel; the `canvas-story-kit` styles `body-journey-3d`, `body-xray-flat`, `true-crime-3d`, `funny-story-3d`, `stickman-survival`, `paper-history` and `shadow-puppet` for narrated story Shorts with a starting film), use it. Its kit saves the most work.
   - **Format must be supported:** the brief's aspect ratio must be in the card's `formats`. If it isn't, pick another style or tell the user.
   - **Engine tie-break:** when a card offers `engine` and `alt-engine`, use the primary engine unless the project needs the alternative's feature (React/R3F, maps, an existing Remotion build).
   - **Decide or ask:** pick on your own only when exactly one style clearly fits. Otherwise **let the user choose** (below).

   **Let the user choose.** Do this when the user asks to choose or asks which styles exist, when the request is vague ("make a cool video about X"), or when two or more styles fit:
   - Bundle the style question with other unresolved brief questions as a single-select field when supported; ask a focused follow-up if a material ambiguity appears later.
   - Offer the **top 3** candidates for this request, recommended first and set as the default. Each label reads `<title>: <best-for> (<engine>, <formats>)`, and the field description says which one you recommend and why, in one sentence.
   - Add a last option, **"Show all styles"**. If it is picked, list the full `scripts\style.ps1` output (★ = house style with a ready kit) and ask once more.
   - Use only the cards' `title`, `best-for`, `engine`, `formats` and `reference`; never invent descriptions. If a style has a `reference` project, say "see projects/<name>" so the user can watch a finished example.
   - In no-questions or autopilot mode, use established channel/project defaults and disclose routine assumptions. An unresolved consequential choice or missing required approval still needs the user's answer before dependent work.
3. **Resolve the bundle:** run `scripts\style.ps1 <style>`. It prints, with `[ok]` or `[MISSING]` checks:
   - the card and, for house styles, the `SKILL.md` that owns the workflow;
   - the **skills to load, in order** (the card's skills, then the engine's skills from `engines.json`);
   - the exact `scaffold` command, the one-time `setup`, the workspace files it `needs`, and the `reference` project;
   - the licence line.

   Any `[MISSING]` item blocks the start. Fix it (or run `scripts\style.ps1 -Check`) before scaffolding.
4. **Load everything:** read the card fully. Load every listed skill in the printed order. For a house style, follow its `SKILL.md` from here, since it refines the steps below. Skim the `reference` project for a worked example.

Always in play, whatever the style: `brand/default.json` (tokens, house voices), the shared `audio/` tools, this skill's gates, and `video-thumbnail` for published videos.

## 3. Scaffold

`scripts\new-video.ps1` does this whole step from the channel profile and workflow. By hand: run the card's `scaffold` command exactly as printed (it carries the right `-Engine`, `-Kit`, `-Blank` and `-Resolution`), then its `setup` step. If the video belongs to a channel, add `-Channel <channel-id>` so it lands in `projects/<channel-id>/<name>/`, and pass `-Project <channel-id>\<name>` to `setup` (channel layouts: `projects/README.md`; the channel scaffolds `scripts\new-<channel>.ps1` do this for you):

```powershell
scripts\new-project.ps1 -Name <kebab-name> -Engine <engine> [-Channel <channel-id>] [-Resolution portrait|square] [-Blank] [-Kit <kit>]
```

Fill `projects/<channel>/<name>/docs/brief.md`: the style id, engine, format, audio plan, sources and licence notes. The scaffold copies `brief.md` and `shotlist.md` from this skill's `templates/`. Below, `projects/<name>` means the project's folder at whichever depth it sits.

## 4. Script pass, shotlist → approval gate

**Narrated or dialogue videos:** write the script, then run the **script pass** in [references/script-humanize.md](references/script-humanize.md): the `humanizer` skill on the draft (with the channel's voice sample), then the fact check on the final wording. Record both in the script review. The approval pack shows the script after this pass.

Fill `docs/shotlist.md` (one row per shot: time, visual, text, VO line, SFX/beat, style rule). **Stop and get the user's OK** before writing scene code or recording a voice.

For multi-scene explainers, each row identifies the narration clause, subject, action and visible result; do not force a fixed number of beats per chapter. Include expected runtime, the claims/story-clock boundaries and high-risk visual proofs in the approval pack. Preserve existing approvals and ask only about a materially changed direction.

## 5. Audio first when timing depends on it

From the workspace root (`<pub>` = `public` for Remotion, `assets` for HyperFrames, project root otherwise):

- VO (Kokoro, the default): `uv run --project audio python audio/tts.py <script.txt> --voice <voice> --lang <a|b|h> --speed 1.1 --out projects/<name>/<pub>/vo --words`. Pick the voice with `references/voices.md` (house voices are in `brand/default.json`). Cloning the person's own voice is opt-in and deferred: only when asked, and after the Kokoro version is approved.
- Beat grid: `uv run --project audio python audio/beats.py <track> --fps 30 --out projects/<name>/<pub>/beats`
- SFX/music: `uv run --project audio python audio/sfx.py --out projects/<name>/<pub>/sfx [--bpm 120 --bars 16]`
- Timed foley + synthesized music bed + voice in one -14 LUFS soundtrack (any engine, from a `cues.json` of `{t, type}` cues): `uv run --project audio python audio/foley.py --cues <cues.json> --voice <voice.wav> --music bed|bounce|tension|none --out projects/<name>/<pub>/audio/mix.wav` (`--list` shows the cue types)

Time scenes to the real durations in `vo.json` / `beats.json`.

## 6. Build and verify (loop)

Use the engine's `preview` and `verify` commands from `engines.json`. Build scene by scene; after each scene, render stills/contact sheets, **view the images**, fix, repeat. Log each pass in the shotlist's review log. Apply the workspace rules in `.github/copilot-instructions.md` (deterministic, brand tokens, motion craft, frame-0 reads, no emoji, commercial-safe). For 3D scenes, finish with the engine's post chain, and use the craft skills for review; both are listed in `references/render-quality.md`.

Apply the relevant [production-quality checks](references/production-quality.md): prove the riskiest representative passages in actual motion with narration at the intended viewing size, then inspect every authored shot at beginning/action/end and review high-risk contacts throughout motion. Verify the actual selected reference's tokens/font roles in encoded output. Record evidence paths, source revision, review scope and unresolved defects. Fix routine defects within the approved direction internally; do not ask the user to approve broken motion or a known narration mismatch.

## 7. Render (and mix)

Before the expensive full render, record the relevant proof/check results from step 6 and resolve known blocking defects; use an isolated diagnostic render where evidence is still needed. Freeze the approved source/assets and measured audio clock. A checklist is an instruction gate; do not claim that an engine enforces it unless its runner actually checks it.

Run the engine's `render` command from `engines.json` inside `projects/<name>/`. Follow the `remote-render` skill for node routing, detached agent jobs and collection. If the engine's `nativeAudio` is `false`, run the `finalMix.command` so the delivered file is `<render>_final.mp4` next to the render. Confirm with `ffprobe` (duration, size, audio stream) and view the full-resolution encoded result next to matching proofs: the typeface and look must match (HyperFrames renders a `<link>`ed stylesheet's fonts in fallback Arial; inline font CSS in `index.html`).

Complete the shared technical and visual acceptance checks separately: review the assembled film with narration for actions, continuity, pacing and repetition, alongside full-frame decode/integrity checks. Report candidate/reviewed/accepted states truthfully; a finished encode or `_final` filename is not visual acceptance.

## 7b. Thumbnail (for anything published)

Load the `video-thumbnail` skill: 2-3 concept variants as a 1280x720 still composition built from the film's own glyphs and brand, exported as JPG < 2 MB and checked at 320/246/168 px on light and dark feeds. Outputs land in `projects/<name>/thumbnail/out/thumb-*.jpg`.

## 8. Report where the output is (read-only)

```powershell
.github\skills\video-launcher\scripts\outputs.ps1 [-Project <name>] [-Kind video] [-IncludeEngines]
```

It reads the output globs in `engines.json` and lists files only, never modifying anything. Tell the user the deliverable's full path, then stills/snapshots for review. The full map is in `references/outputs.md`.

## Done means

- [ ] Style resolved with `scripts\style.ps1 <style>` (no `[MISSING]`); its skills loaded; scaffold and setup run
- [ ] Brief + approved shotlist in `docs/`
- [ ] Consequential ambiguities resolved and decisions/runtime recorded before dependent work; existing approvals preserved
- [ ] Narrated: script humanized (`references/script-humanize.md`) and fact-checked on its final wording before the voice was recorded
- [ ] Verified stills viewed; review log filled
- [ ] Applicable representative motion, narration/action, template fidelity and contact/mechanism checks recorded; known blocking defects resolved
- [ ] 9:16: platform envelope, occupied visual/text spacing, full motion bounds and phone-size proof checked by `references/shorts-layout.md`
- [ ] Final MP4 rendered (and mixed if no native audio), probed, frame-checked
- [ ] Assembled film reviewed with narration; technical verification and actual visual-acceptance state reported separately
- [ ] Thumbnail variants exported and checked on the preview sheet (if the video is published)
- [ ] External assets logged in `CREDITS.md`
- [ ] Output path reported to the user
