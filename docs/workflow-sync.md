# MotionGraphics workflow sync

## 27 December 2026

The full library snapshot now covers the 11 validated named workflows. The refresh excludes `work/` and `docs/maintenance/` before mirroring and screens the projected copy for local machine, profile and project references. The portable plugin and starter library retain package version `0.1.0`.

The workflow planner applies Cinematic Assembly's preferred style, portrait 4K export and Foley defaults. Studio and MCP share the saved plan and review gates. The MotionGraphics renderer supplies the preview and native master, and Scene Motion checks the preview, verifies the master and packages the approved deliverables. Tile Explainer now follows the kit's per-clip gap overrides and local sound-effects controls. [Runtime guide](runtime.md)

## 0.4.1 on 20 November 2026

The current source validates 33 style cards, eight named workflows, and four channel profiles. The existing plugin code already read channel and workflow registries. The sync closes the remaining gaps in how those entries start work and how production guidance reaches plans and review.

| Source change | Plugin gap closed |
|---|---|
| `workflows/workflows.json` defines `scaffold: folder` for `edit-my-footage` and `source-assets`. `scripts/new-video.ps1` writes a workflow checklist. | CLI, editor and MCP can now start those tasks without a style or renderer. The task records the ordered steps and live skills in `docs/workflow.md`, with credits and a separate task manifest. The normal production recipe remains the step checklist for video plans. |
| `channels/channel.schema.json` defines six grounds, and the channel/workflow resolver supplies defaults. | Channel validation and planning follow the shared format and style choices. Ground selections appear in the recipe. Opted-in channel plans link the channel's `guidance` file. Voice sample references stay within the selected channel's source homes. |
| The launcher links `production-quality.md` and `render-quality.md`, and the source brief and shotlist put actionable evidence up front. | Plans expose the live guides and create a proportional evidence record. The existing visual review includes it when present, alongside exact output proofs. The guidance covers consequential intake choices, spoken beat to visible action, representative native motion, reference fidelity, and separate technical verification and visual acceptance. |
| Documentary Story uses the shared `grounds` skill and source-installed HyperFrames or Remotion kit. A channel can name an explicit Blender/Cycles alternative. | The planner exposes the live Documentary Story bundles, including Grounds on both engines, reads setup requirements, and records the selected background. The source can describe the Blender alternative. Scene Motion executes only its typed tile-explainer adapter. |
| Channel profiles own local voice, language, speed, and pause defaults. | The tile runtime carries those selected settings into its editable configuration before review and passes the pause setting to the installed local TTS pipeline. |
| The MotionGraphics workspace bundle carries its own channel and workflow tree. | Scene Motion reads the separately restored source workspace in place. The plugin archives carry product code and setup guidance, with project creation confined to the configured output root. |

Existing project plans and recorded approvals keep their original inputs. The source and plugin handles are unchanged. See [verification.md](verification.md) for the current package checks.

## 0.3.1 on 19 November 2026

Checked against the authoritative MotionGraphics workflow on **19 November 2026**. This patch mirrors the recent narrated-script and Shorts-ending changes without editing source/vendor files or existing projects.

## Recent changes found

| Source update | Owning source | Plugin mirror |
|---|---|---|
| Humanizer before final fact-check and approval | `.github/skills/video-launcher/references/script-humanize.md`, launcher step 4 | Shared workflow metadata and production steps now order research → Humanizer → final-wording fact check → existing script/shotlist approval → voice |
| Review evidence | Same script-pass reference | New production projects contain `docs/script-review.md` with pending Humanizer and final-wording claim-check sections |
| Protected structure and channel voice | Same reference and channel-owned `assets/voice-sample.md` files | Generated instructions preserve IDs/order, caption/timing fields, anchors, claims/numbers/units/caveats, beginner definitions, character voice and approved ending lines; selected private channel samples are live references, not bundled assets |
| Later edits and publishing text | Script-pass reference | Changed wording repeats the affected editorial/claim checks and requires re-voicing when recorded; upload titles/descriptions/pinned comments use embedded mode |
| Shorts payoff/loop endings | `.github/copilot-instructions.md`, Shorts layout guide Endings | Plans distinguish a Short's payoff/loop from long-form channel outros; no CTA/sign-off/logo/blank/frozen ending guidance for Shorts |
| Conditional kit endings | `.github/skills/explainer-kit/kit/tools/kit.py` | Existing external-project adapter reads the updated authoritative helper; regression tests confirm missing/empty portrait endings create no end node/tween and ordinary topic words are not banned |

The current source index reports **65 skills** (14 house, 51 external; craft now 6), **32 style cards** and five engine families. Humanizer is referenced by 18 source cards; tile-explainer now resolves seven entry skills. The existing dynamic card resolver already reflects those card changes. The plugin adds a separate shared-workflow descriptor and global live `get_skill('humanizer')` support without changing the card/engine bundle order.

## Review and runtime behavior

For narrated projects, the script/shotlist digest now includes `docs/script-review.md`. Editing its editorial or fact-check evidence invalidates the approval, and a missing review document prevents approval/voiceover. The editor opens that evidence before asking for the existing exact-digest approval. The runtime pins the live Humanizer skill, house script-pass guide and launcher/Shorts workflow sources.

No new approval gate was added. A file hash does not prove that prose is good, the Humanizer was faithfully applied or a claim is true; the operator still reviews the actual evidence. Explicit silent projects do not require a narration pass. Source-independent recipe packs, comparisons and drafts remain usable without MotionGraphics; draft guidance applies conditionally when progressing to narrated production.

Existing scripts, approvals and pinned project manifests retain their original bytes. Saved calibration pins show actual drift in the shared rules, explainer skill, tile style card and kit helper. Existing runtime projects should surface those changes for review rather than silently receive refreshed hashes.

## Channel profiles and named workflows — 19 November 2026

The source workspace added three contracts. Scene Motion reads each one live; nothing is copied into product artifacts.

| Source update | Owning source | Plugin mirror |
|---|---|---|
| Generic channel profiles | `channels/<id>/channel.json`, contract `channels/channel.schema.json`, template `channels/_template/` | Zod mirror in `packages/core/src/channels.ts`. Source profiles are private-mode only; users keep their own profiles in the channel store. Private channel styles now read their formats and voice sample from `channels/<id>/`, falling back to the legacy `.github/skills/<id>/assets/` files |
| Named workflows | `workflows/workflows.json`, contract `workflows/workflows.schema.json` | `list_workflows`, `describe_workflow`, CLI `workflows`/`workflow`, planning `workflow` input and recipe steps |
| New workflow skills | `.github/skills/video-reference`, `asset-sourcing`, `footage-editor` (house, no style cards) | Readable through `get_skill` when a visible workflow lists them |
| New house style | `.github/skills/documentary-story/style.md` | Public `candidate` in the disposition policy; listed in the catalogue (card validates) |

How later source changes sync:

- **Workflow edits** (new workflow, changed steps, styles or skills) take effect on the next call. An invalid catalogue fails with `INVALID_WORKFLOWS` and the source location; fix it in MotionGraphics and run its `scripts\workflow.ps1 -Check`.
- **New styles** referenced by workflows stay hidden until a disposition policy entry is reviewed (new ids default to held).
- **Channel profile edits** in the source affect private-mode plans only. User-store profiles are independent copies the user owns; Scene Motion never merges source changes into them.
- **New skills** need no product change unless a style card or workflow references them; `get_skill` follows those references.
- Existing plans keep their recorded `channel`, `namedWorkflow` and fingerprint; re-plan to pick up changes.

The current source index reports **70 skills** (19 house, 51 external; workflow group now 6, craft now 7 with the house `grounds` skill) and **33 style cards**, including the `documentary-story` house style (HyperFrames, Remotion alternate). `documentary-story` now loads `grounds` (paper by default; dark, blueprint, caseboard per film or scene); channel profiles may set an optional `identity.ground`, which the plugin passes through unchanged.

## Full library snapshot and unified branch — 24 November 2026

| Source update | Owning source | Plugin mirror |
|---|---|---|
| Realistic paper grounds | `.github/skills/grounds` (`paper`, `aged`, `kraft` baked from CC0 ambientCG scans, plus `dark`, `blueprint`, `caseboard`) | `identity.ground` enum in `packages/core/src/channels.ts` already lists all six |
| New house skill `3d-asset-production` | `.github/skills/3d-asset-production`, now listed in the `mechanism-3d` workflow | Readable through `get_skill` via that workflow |
| New house skill `production-handoff` | `.github/skills/production-handoff` (any film, shot, render or asset handoff) | Added to the shared skills in `allowedSkills()` with the launcher, thumbnail and Humanizer |
| Whole library | All of the above, frozen in `content/motiongraphics` by `scripts/sync-motiongraphics.ps1` | `setup.ps1 -FullLibrary`; manifest `content/motiongraphics.snapshot.json`; review notes `content/NOTICE.md` |

The source index now reports **72 skills** (21 house, 51 external; 13 `remotion-dev/skills` entries state no licence) and **33 style cards**, 8 named workflows and 4 channel profiles. The snapshot excludes projects, vendor mirrors, `docs/references`, personal voice recordings, held kit archives, scratch folders and caches.

## Provenance and validation

Humanizer remains a synced **blader/humanizer** source skill, MIT, observed version 4.0.0. The plugin reads it from its single source home; its pattern text and channel writing samples are not copied into plugin/content archives. The source vendor checkout was observed at commit `3a06208d7f8e57f2f4378e79c233cd52ecba5c0e`, now pinned with the other 21 upstreams in `setup/vendor.lock.json`; `scripts/update-vendor.ps1` re-pins the lock after every vendor sync.

`setup.ps1 -FullLibrary` clones those pinned upstreams into the snapshot's git-ignored `vendor/` through the library's `scripts/restore-vendor.ps1`, then runs `scripts/doctor.ps1`. `-InstallPrerequisites` runs the library's machine setup (`setup/setup.ps1 -SkipProjects`) instead, which installs tools, environments and models and ends with the same doctor.

`artifacts/workflow-sync-report.json` records current source hashes, the old-pin comparison and resolved workflow. `workflow-source-skills.json` is the read-only source index snapshot. Full automated/package/editor results are in [verification.md](verification.md).
