# Bundled MotionGraphics library

`motiongraphics/` is a snapshot of the shared MotionGraphics library: every shared skill (house and third-party), style card, named workflow, the channel template and schema, brand tokens, engine starters, audio scripts, setup files and research notes. Personal channels are left out (see below). `motiongraphics.snapshot.json` records the relative source, sync time, file count, exclusions and each skill's origin and licence.

It is **source content**, not part of the plugin release: `npm run package:*` builds the plugin from `packages/`, `agent-plugin/` and `standalone-content/` only.

## Use it

```powershell
scripts\setup.ps1 -FullLibrary          # new config: sourceWorkspace = content\motiongraphics, your own channel store still applies
scripts\setup.ps1 -FullLibrary -InstallPrerequisites [-WithBlender]   # also install every skill prerequisite
```

Setup clones the upstream repositories into `motiongraphics/vendor/` at the commits in `setup/vendor.lock.json` (`-SkipVendor` to skip) and ends with `motiongraphics/scripts/doctor.ps1`, a read-only report of what each skill still needs. Re-run the doctor any time; `-Deep` also hashes restored files and checks the HyperFrames browser.

or point an existing `scene-motion.config.json` at it: `"sourceWorkspace": "./content/motiongraphics", "includePrivate": true`.

## Refresh it

```powershell
scripts\sync-motiongraphics.ps1 [-Source ..\MotionGraphics]
```

The script mirrors MotionGraphics (deletions included), rewrites the manifest and stages the result with `git add -f` because skills ship their own `.gitignore` files. Folders that setup creates inside the snapshot (`vendor/`, `.venv/`, `node_modules/`) are kept, never scanned, counted or staged. `.gitattributes` turns off line-ending conversion so file hashes match `setup/restore-manifest.json`.

The snapshot includes the shared workflow recipes, including game trailers and Cinematic Assembly Shorts. It preserves the current motion proof, independent review, render-join, delivery, and cover checks. For a channel's exact approval and publishing rules, or for a configured remote render queue, connect its live MotionGraphics workspace. Shared guidance uses workspace-relative paths and generic channel examples.

## Not included

| Left out | Why |
|---|---|
| `projects/` | Films in progress (several GB); back them up separately |
| `vendor/` | Upstream mirrors: never committed or shipped; `scripts\setup.ps1` clones them from their own repositories at the pins in `setup/vendor.lock.json` (git-ignored) |
| `docs/references/` | Third-party YouTube extractions for study only; not redistributable |
| `work/`, `docs/maintenance/` | Local skill checks, generated evidence, node recovery reports and maintenance logs |
| `audio/my-voice/`, `audio/voice-samples/` | Personal voice recordings (biometric data) and generated samples |
| `faceless-shorts-skill.zip`, `shadow-puppet-kit.zip` | Held kits with unresolved licences |
| `temp/`, `.scratch/`, `node_modules/`, `.venv/`, render outputs, caches | Throwaway or reinstallable |

## Privacy

Each user keeps their own channels. The sync keeps personal data out of the snapshot.

- **Channels.** Every channel listed in `channels/<id>/channel.json` is excluded with everything it owns: its profile folder (name, logo, voice sample, custom docs), its rules skill (`.github/skills/<rules>`, `.agents/skills/<rules>`), any path naming the channel, `assets/channel/`, `plugin/` and the project entries in `setup/restore-manifest.json`. Only `channels/_template`, the schema and the guide ship. Users create their channels in their own channel store (`channelsRoot`) or source workspace.
- **Infrastructure.** `remote-render/remote.json` holds shared defaults only. Render nodes, SSH user and remote folder live in a git-ignored `remote.local.json` (`*.local.json` is never copied). For restricted HyperFrames nodes, the snapshot checks the workspace root against the configured SSH user and reads the workspace environment script from `workspaceEnv`. It keeps each node's actual identity and paths in local configuration.
- **Privacy gate.** Before staging, the sync scans every copied path and text file for channel ids, names, handles and URLs, project folder names, node names and hosts from `*.local.json`, the current user and machine names, private IPv4 ranges, MAC addresses and absolute user-profile paths. Any hit stops the sync. Diagnostics report the path and line with private values redacted. Generic upstream matches are allowlisted with a reason in `scripts/privacy-allow.json`.
- **Paths.** The manifest records the source relative to the repository, and `scripts/setup.ps1` writes config paths relative to the config file.

## Before pushing

1. **Licences.** Most skills are third-party. MIT/Apache-2.0 skills need their licence and notice files kept (they are) and attribution in `THIRD_PARTY_NOTICES.txt`. The `remotion-dev/skills` entries state no licence in their repository; the repository owner keeps them under their own Remotion licence (recorded in `scripts/licence-overrides.json`). That covers the owner, not you: each user needs a Remotion licence for their own use, and Remotion requires a company licence above its threshold (`motiongraphics/docs/COMMERCIAL-USE.md`).
2. **Upstream telemetry.** `media-use/scripts/lib/telemetry.mjs` (HeyGen, Apache-2.0) contains HeyGen's public client-side PostHog key. It is upstream code; leave it unchanged or disable telemetry as upstream documents.
