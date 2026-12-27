# MotionGraphics workspace

For video creation, load `.github/skills/video-launcher/SKILL.md` and resolve the requested style with `scripts\style.ps1`.

For a source-based 3D prop, mechanism or character, load [3d-asset-production](.github/skills/3d-asset-production/SKILL.md). For a handoff or a cross-chat continuation, load [production-handoff](.github/skills/production-handoff/SKILL.md). The [Mr. Mak skill review](docs/MR-MAK-SKILLS-REVIEW.md) records where the reusable practices come from.

**Always-on rules** live in `.github/copilot-instructions.md` (one home per thing, engine choice, determinism, brand tokens, motion craft, commercial-safe sources, local-only voices and images, Windows). Codex does not load that file on its own: read it before any video work. Its rules override Codex built-ins, so never use the `imagegen` or `speech` skills for our films (cloud images and voices break the local-only rule).

Open Codex at this folder (the workspace root). It is not a git repository, so Codex only reads this file and the paths below from here.

## Skills: where they are, how they are built, what they are for

The canonical workspace skills live in `.github/skills/<name>/` (the Copilot location). Codex discovers selected entry points in `.agents/skills`. Those entries point to the canonical files. For other matching skills, open their `SKILL.md` by path and follow the relevant references. When asked what skills exist, how they are structured or what they are for, run the index instead of guessing or listing folders by hand:

| Command (read-only) | Shows |
|---|---|
| `scripts\skills.ps1` | Every skill by group: what it is for (its description), origin and licence, whether it has a style card, and which style cards and engines load it |
| `scripts\skills.ps1 -Group <group>` | One group: `workflow`, `house-style`, `channel`, `engine-hyperframes`, `engine-remotion`, `threejs`, `style-pack`, `craft` |
| `scripts\skills.ps1 -Name <skill>` | One skill in full: description, entry file, style card, who loads it, folder structure with file counts |
| `scripts\skills.ps1 -Json` | The same data as JSON, for analysis (overlaps, unused skills, long descriptions) |
| `scripts\style.ps1` · `scripts\style.ps1 <style-id>` · `-Check` | The style catalogue, one style's full dependency bundle (engine, skills in load order, scaffold, setup, needed files, licence), contract check |

**Anatomy of a skill folder:**
- `SKILL.md`: front matter `name` + `description`, where the description says *when* to use the skill; the body is the workflow.
- `references/`: detail loaded only when the workflow points to it.
- `scripts/`: setup and helper commands, e.g. `setup.ps1 -Project <channel>\<name>` installs a kit into a project. Projects live in `projects/<channel>/<name>/` (see `projects/README.md`).
- `assets/`: kits, templates, models and brand files copied into projects.
- `style.md`: house styles and channels only. This is the **style card**, whose front matter (engine, skills, scaffold, setup, needs, formats, reference, licence) is the single source for that style; the contract is in `styles/README.md`.

**How the layers connect:**
1. `video-launcher` routes a request to a style card (`styles/<id>.md`, or `style.md` in a house skill).
2. The card's `skills:` plus the engine's skills in `.github/skills/video-launcher/engines.json` form the bundle (`scripts\style.ps1 <id>` resolves it).
3. House styles (own kits) sit on an engine. Channel layers (the `rules` skill named in a channel profile) sit on a house style and add only identity, series and channel rules.
4. Third-party style packs add looks; craft skills add motion, composition and colour judgment, and `humanizer` removes AI phrasing from every narrated script before it is fact-checked and voiced (`.github/skills/video-launcher/references/script-humanize.md`).
5. Finishing tools per engine are in `.github/skills/video-launcher/references/render-quality.md`.

**Editing:**
- Skills with origin `house` are ours: edit them in place.
- Synced third-party skills (any other origin) are overwritten by `scripts\update-vendor.ps1`. Never edit them; customise in a style card or a house skill.
- Adding or changing a skill, style or engine: `.github/skills/video-launcher/references/extending.md`.
- Licence conditions and credit lines: `docs/COMMERCIAL-USE.md`.
- Codex-specific research (plugins, MCP, limits): `docs/RESEARCH-codex.md`.

## Channels and named workflows

Channels are user profiles, not hard-coded: `channels/<id>/channel.json` (identity, voice, formats, default style and workflows, optional rules skill, scaffold) against `channels/channel.schema.json`. Workflows are named recipes in `workflows/workflows.json` (formats, default style, skills, steps). Commands: `scripts\channel.ps1 [list|show|new|check]`, `scripts\workflow.ps1 [<id>] [-Check]`, and `scripts\new-video.ps1 -Channel <id> -Name <name> [-Workflow <id>] [-Format long|short] [-Style <id>] [-DryRun]`, which resolves the style using the workflow catalogue’s style precedence, scaffolds and writes `docs/workflow.md`. Follow that file's steps. Details: `channels/README.md`, `workflows/README.md`.

## Rendering on the remote nodes

Keep the authoritative projects, editable assets, and final videos in `the MotionGraphics workspace`. Read `.github/skills/remote-render/SKILL.md` before using, attaching to, or setting up a node. Start final renders with `scripts\remote.ps1 render <project> -Detach -NoFallback` and collect with `scripts\remote.ps1 poll <project>`. The runner verifies the copied video on Windows before removing the remote job's project files. If collection, verification, or cleanup fails, use `poll` to retry.

On `<restricted-node>`, all MotionGraphics job files, caches, and tools must stay within **`/nobackup/<ssh-user>/MotionGraphics/`**. Use this node only for the built-in HyperFrames 0.9.39 final render workflow. Blender and Unreal Engine projects are prohibited on this node. Leave the reusable render setup in place. See the [BGL render node instructions](.github/skills/remote-render/SKILL.md#bgl-render-node).

Shorts take priority in the [shared remote render queue](.github/skills/remote-render/SKILL.md#shorts-priority). On compatible nodes, submit custom final video renders through that queue with `run -Final`, `-Pull` for the video, and the matching `-Priority short` or `-Priority long`.

## Named channel requests

A named channel is a profile in `channels/<id>/channel.json` (`scripts\channel.ps1 list`; match the request against the profile `name` or id). Naming it selects its identity and defaults. Resolve any explicitly selected workflow’s format and style first, using channel defaults where applicable, without another style selection round, resolve the bundle with `scripts\style.ps1 <style>`, and load its `rules` skill (`.github/skills/<rules>/SKILL.md`) and its `guidance` file when set. Create projects through `scripts\new-video.ps1 -Channel <id>` with the selected workflow so it can resolve the appropriate scaffold; projects land in `projects\<id>\<name>`. Continue an existing episode from its brief and contract rather than scaffolding over it. Ask only for a missing topic; explicit user choices override the profile. Script/audio approval gates still apply.

For every channel's 9:16 work, load `.github/skills/video-launcher/references/shorts-layout.md` before staging. It is the shared home for usable-area, phone typography and verification guidance; do not treat legacy template coordinates as a universal platform mask.
