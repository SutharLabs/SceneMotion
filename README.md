# Scene Motion

This checkout contains the Scene Motion v0.1.0 plugin, its authoring source, the VS Code extension and CLI, and a starter content library. Build the packages, verify setup, and try Tile Explainer or connect the full MotionGraphics library for Cinematic Assembly.

## Manage projects in Studio

Run setup with the content library you want to use, build the checkout, and start Studio from the repository root. Open the loopback URL printed in the terminal.

```powershell
npm run studio -- --config ./scene-motion.config.json
```

Studio uses the same catalogue, channel profiles, named workflows, and project format as the CLI, editor, and agent tools. Choose a workflow or channel and leave the style or format on its default when you want the source rules to select them. Studio shows projects from the configured output folder and uses the shared visibility policy for the catalogue. Use the agent or CLI to scaffold and run the selected production workflow, and review approvals in the operator CLI or editor.

The portable package includes the Scene Motion skill, production MCP server, and Claude Code manifest. Use the host-specific setup for Codex, locally running ChatGPT desktop conversations, GitHub Copilot, or Claude Code. For a managed MCP connection, install the skill through the host’s skill setup as well. Studio starts separately from the terminal. [Assistant connection setup](docs/connections.md)

To reproduce the full Studio and MCP handoff, install the MotionGraphics Remotion and HyperFrames tools, build the portable ZIP, then run the synthetic calibration. It creates two isolated projects under `artifacts/`, opens them through the packaged Studio and uses the packaged MCP server to verify a Tile render and a Cinematic Assembly 4K delivery ZIP.

```powershell
npm run verify:studio-mcp -- --workspace ../MotionGraphics
```

## Start from a fresh checkout

Install Node.js 22 or later and open PowerShell in the repository root. Use Windows PowerShell 5.1 or PowerShell 7 on Windows. The underlying npm build and test commands also run independently of the setup helper. Choose the setup path that matches what you want to do.

| Goal | Setup command | What you get |
|---|---|---|
| Compare and draft recipes | `./scripts/setup.ps1 -Mode Recipe` | Three bundled recipes and editable concept drafts |
| Plan a video | `./scripts/setup.ps1 -Mode Plan` | The bundled Tile Explainer style, the `silent-tile` workflow, and review documents |
| Produce a silent Tile Explainer video | `./scripts/setup.ps1 -Mode Render` | The planning and production kit, with a check for installed render tools |

Setup installs the locked npm dependencies, builds the CLI, verifies the selected mode, and creates an ignored `scene-motion.config.json` if needed. It preserves an existing config. Use a separate `-ConfigPath` when switching between the bundled starter and another source library. Node is needed for every mode. Render mode also requires HyperFrames 0.9.39, Chrome Headless Shell, Python, FFmpeg, and FFprobe. See [runtime setup and the reproducible sample](docs/runtime.md).

```powershell
./scripts/setup.ps1 -Mode Plan
./scripts/verify-setup.ps1 -Mode Plan
npm run scene-motion -- new checklist-demo --workflow silent-tile --format 16:9 --topic "Three states of a checklist"
```

Plan verification exercises a style and, when the source supports one, a named workflow without creating a project. A source with no workflow catalogue can still pass style planning. Setup reports an invalid catalogue as an error.

To reproduce the complete build and test suite, run `npm run verify`. It builds the CLI, MCP server and worker, plugin ZIPs, starter recipe archive, and VSIX, and checks the checked-in Cursor and Claude payload against the build. Artifacts appear under `artifacts/`. After a change to the plugin payload, run `npm run sync:plugin` to refresh the checked-in files before verification.

## Use a larger MotionGraphics library

The checkout carries a snapshot of the shared MotionGraphics library in `content/motiongraphics`: its shared skills, style cards, named workflows, the channel template, engines, audio scripts and setup. Personal channels are never included; keep yours in your own channel store or source workspace. Select it with one switch:

```powershell
./scripts/setup.ps1 -Mode Plan -FullLibrary -ConfigPath ./local/scene-motion.config.json
```

With the snapshot, setup also clones the third-party upstream repositories into `content/motiongraphics/vendor` at the commits pinned in `setup/vendor.lock.json` (git-ignored; `-SkipVendor` leaves them out, and the bundled skills work without them). It then runs the library's `scripts/doctor.ps1`, which lists every tool, environment, model and engine the skills need and the command that fixes each gap. Add `-InstallPrerequisites` to have setup install them through the library's own machine setup (winget tools, Python and Node environments, voice and transcription models, warm-ups), and `-WithBlender` to add Blender and its MCP add-on.

```powershell
./scripts/setup.ps1 -Mode Plan -FullLibrary -InstallPrerequisites -ConfigPath ./local/scene-motion.config.json
```

Or point the same setup helper at a live MotionGraphics workspace to plan with its catalogue and channels. Select a distinct configuration and an output folder outside the content workspace.

```powershell
./scripts/setup.ps1 -Mode Plan -SourceWorkspace ../MotionGraphics -ConfigPath ./local/scene-motion.config.json
npm run scene-motion -- doctor --config ./local/scene-motion.config.json
npm run scene-motion -- workflows --config ./local/scene-motion.config.json
```

Refresh the snapshot after MotionGraphics changes with `./scripts/sync-motiongraphics.ps1`. It is source content, never packaged into plugin archives; [content/NOTICE.md](content/NOTICE.md) lists what it leaves out, the privacy gate it runs and the licence review required before publishing.

The current full library exposes 24 styles and 11 named workflows by default. Use `-IncludePrivate` on a new local configuration to opt into personal channel styles. Scene Motion renders Tile Explainer on HyperFrames, using the full source’s local speech pipeline and cached models for narration. The bundled starter covers silent Tile Explainer production. For Cinematic Assembly, use the managed Foley handoff with the approved MotionGraphics renderer. The other eligible styles produce plans for their corresponding source scaffolds and renderers.

Settings and output folders are local to your checkout. Relative values within a config file resolve from that file, and `scripts/setup.ps1` writes them relative to it. For host configuration, use `SCENE_MOTION_CONFIG` with the absolute path to the selected config. See the [connection guide](docs/connections.md) for managed assistant connections.

`new` creates a plan, brief, shotlist and review documents in a new project folder. Probe the selected adapter, then invoke `scaffold` to materialize the Tile project or prepare the Assembly handoff. The operator records review approvals through the local CLI or editor. See the [runtime guide](docs/runtime.md) for each workflow's steps.

In Studio, select `cinematic-assembly-short` from the full library. Probe with `runtime --style cinematic-assembly` or the equivalent `probe_runtime` MCP call, then scaffold in `foley` mode. Use MotionGraphics to render the reviewed preview and native 2160 × 3840 master with the approved audio. Scene Motion checks the preview, verifies the master and packages the approved MP4, cover JPEG and upload guide. [Cinematic Assembly handoff](docs/runtime.md#cinematic-assembly-handoff)

## Reusable recipe packs

These commands work without a MotionGraphics connection:

```powershell
node packages/cli/dist/main.js pack-starter
node packages/cli/dist/main.js packs
node packages/cli/dist/main.js compare --pack scene-motion-starter --topic "Make the next step clear" --format 9:16
node packages/cli/dist/main.js draft my-concept --pack scene-motion-starter --recipe signal-flow --topic "Make the next step clear" --format 9:16
node packages/cli/dist/main.js pack-export scene-motion-starter
```

The [starter pack](artifacts/scene-motion-starter-0.3.0.smpack.zip) contains original JSON recipe data and a notice. A file-level manifest records SHA-256, size, provenance and licence status; installed receipts detect changes. Clear Grid, Signal Flow and Type Pulse support 16:9, 9:16, 1:1 and 4:5 previews. The gallery renders data with product-owned code. Packs cannot supply executable scripts, SVG/HTML, install hooks or renderer dependencies.

Packs retain `UNLICENSED` / `private-development` status. Hash verification establishes integrity; public rights require a separate owning review. The default pack store is `~/.scene-motion/packs`; `--packs`, `SCENE_MOTION_PACKS` or config `packsRoot` can select another non-overlapping folder. Pack-only config can omit `sourceWorkspace`.

## Agent plugin and MCP

Twenty-eight tools share the same core. The original catalogue/planning tools are joined by `probe_runtime`, `scaffold_project`, `list_projects`, `project_status`, `review_project`, `run_step`, `list_jobs`, `job_status`, `cancel_job` and `project_outputs`. `list_workflows`, `describe_workflow`, `list_channels`, `describe_channel` and `save_channel` (user store only) add named workflows and channel profiles. The six pack tools add listing, inspection, starter installation, comparison, drafting and private export without requiring MotionGraphics. MCP has no approval or revocation tool. The server uses the current `@modelcontextprotocol/server` SDK with stdio, supports both protocol eras tested by the integration suite, and keeps stdout reserved for protocol messages.

```powershell
# Review a host-specific snippet. This command does not edit assistant files.
npm run scene-motion -- connect codex
npm run scene-motion -- connect claude
npm run scene-motion -- connect cursor

# Preview an installation in an explicitly selected existing profile:
npm run scene-motion -- connect codex plan --profile C:\SceneMotionConnectionTest\codex

# Rebuild local plugin archives:
npm run package:plugin
```

[scene-motion-0.1.0-portable.zip](artifacts/scene-motion-0.1.0-portable.zip) has the portable root manifest, one workflow skill, bundled server and worker, dependency notices and Claude compatibility files. [scene-motion-0.1.0-cursor.zip](artifacts/scene-motion-0.1.0-cursor.zip) changes the root-path variable for Cursor. The Git checkout comes with the Cursor root manifest and the Claude manifest. The ZIPs contain the host payload. For planning or production, point the host at the repository setup config. Portable plugin setup can use `SCENE_MOTION_WORKSPACE` and `SCENE_MOTION_PROJECTS`, or `SCENE_MOTION_CONFIG`. Native connections generated by the connection manager instead pin explicit paths and isolate ambient configuration. The builder validates cached official JSON Schemas, parses skill metadata, inspects the exact archive inventory, includes bundled dependency notices, and writes hashes in `artifacts/plugin-package-report.json`.

Snippet and plan commands are read-only. Native configuration installation or removal requires the separate `connect <host> apply` command with the exact reviewed plan digest, or the editor's reviewed confirmation. No account plugin is uploaded by these commands. The [connection guide](docs/connections.md), [host matrix](docs/host-matrix.md) and [native-contract research](docs/research/2026-11-19-connections.md) distinguish isolated configuration tests, direct server verification and actual host installation and tool calls.

## VS Code preview

Open this folder in VS Code and use the **Run Scene Motion Extension** debug configuration, or install the local development VSIX through VS Code's **Extensions: Install from VSIX** command:

[Installable development package: scene-motion-0.1.0.vsix](artifacts/scene-motion-0.1.0.vsix)

Set `sceneMotion.workspace` to the `standalone-content` folder in this checkout or your MotionGraphics library. Set `sceneMotion.projectsRoot` to your output directory. The first command can pick the source folder. The **Scene Motion** Explorer tree groups styles by engine; **Scene Motion: Browse Styles** adds search and engine/format filtering. Use **Scene Motion: Compare Recipe Directions** for the visual gallery, then add the local starter pack and create an editable draft. This works without selecting a source workspace. **Import Recipe Pack** and **Export Recipe Pack** manage private declarative packs. **Manage Assistant Connections** adds detection, previews, reviewed installation/removal and direct verification; set `sceneMotion.nodePath` to an installed Node.js 22 or later executable. The VSIX includes its own MCP server and worker for those connections. The Projects and Jobs views add runtime scaffolding, step execution, saved job status, cancellation, outputs and explicit review controls. You can also open original cards, inspect dependencies, create plans and run diagnostics. **New Project from Workflow** plans from a named workflow and optional channel profile; **Channel Profiles** opens or creates profiles in your channel store (`sceneMotion.channelsRoot`). Untrusted and virtual workspaces are unsupported. It uses standard editor APIs, without proprietary chat integration.

The extension has functional API tests for trust isolation, plans, project/job controls and explicit review approval. Its VSIX is built from an inspected allowlist. Real editor smoke-test evidence and its scope are recorded in [verification](docs/verification.md); compatibility with editor forks is unclaimed.

## Develop and verify

```powershell
npm run verify
npm run scene-motion -- --help
npm audit --omit=dev
```

The tests cover the source-card grammar, dependency order/alternate engines, visibility, source provenance, reproducible planning, config precedence, channel dimensions, path traversal, junction escapes, output confinement, duplicates, MCP protocol transport, connection ownership/stale plans/removal and extension behavior. Packaging uses explicit file lists; no source creative content, vendor mirrors, private assets, render-node configuration, credentials or model weights enter these artifacts. The preview does not execute scaffold/setup prose or expose a shell tool.

Windows checks run locally. The CI definition targets Windows and Ubuntu with Node 22 and 24. The [host matrix](docs/host-matrix.md) records the actual runtime and assistant results. Runtime dependency auditing and packaging-tool auditing are recorded separately in the [verification report](docs/verification.md).

## Source map and next development

| Product area | Home |
|---|---|
| Catalogue, policy, dependency resolver, recipe compiler, safe planning writes | `packages/core/src/index.ts` |
| Shared native connection ownership, plans and verification | `packages/core/src/connections.ts`, `packages/core/src/connection-probe.ts` |
| Command-line interface and connection lifecycle commands | `packages/cli/src/main.ts` |
| Local stdio tools | `packages/mcp/src/server.ts` |
| Editor tree, QuickPick gallery and planning actions | `packages/extension/src/extension.ts` |
| Neutral plugin workflow | `agent-plugin/skills/scene-motion/` |
| Explicit package assembly and notices | `scripts/` |
| Verified formats | `schemas/` |
| Architecture, updated research and phased development | `docs/` |

Read the [architecture](docs/architecture.md), [roadmap](docs/roadmap.md), and [decision record](docs/decisions.md). The Tile adapter and Assembly handoff use pinned installed tools and write to the project output root outside MotionGraphics. See the [content-pack guide](docs/content-packs.md) for local packs and the comparison gallery and the [connection guide](docs/connections.md) for MCP setup. Public redistribution clearance, Linux creative runtime parity and additional rendering adapters remain open.

See the [Git synchronization workflow](docs/git-sync.md) for review, replication, and publishing. The product name is Scene Motion. A public licence, publisher identity, asset provenance and compatibility evidence remain release decisions.
