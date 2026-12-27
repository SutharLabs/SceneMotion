# Channel profiles

Every channel, yours or a new one, is one folder here. Nothing about a channel is hard-coded in a skill; workflows, styles and scaffolds read the profile.

```
channels/
  channel.schema.json        the contract (JSON Schema 2020-12)
  _template/channel.json     starting point for a new channel (folders starting with _ are not channels)
  <id>/
    channel.json             identity, voice, formats and defaults
    brand/                   logo.png, optional logo-alpha.png mark, provenance notes
    voice-sample.md          writing sample for the Humanizer pass
```

## Commands

```powershell
scripts\channel.ps1                         # list channels
scripts\channel.ps1 show <id>               # one profile, resolved (style, workflows, rules skill, guidance, references)
scripts\channel.ps1 new <id> -Name "My Channel" [-Style documentary-story] [-Logo path\to\logo.png]
scripts\channel.ps1 check                   # validate every profile against channel.schema.json
scripts\new-video.ps1 -Channel <id> -Name <project> [-Workflow <workflow>] [-Format long|short]
scripts\workflow.ps1 [<workflow>]           # named workflows (workflows/workflows.json)
```

"Create a `<channel>` video about X" works for any profile here: the agent reads `channels/<id>/channel.json`, picks its `defaultWorkflow` (or the workflow named in the request), runs `scripts\new-video.ps1`, then follows the workflow's steps.

## The common header

Every workflow reads only these keys; see `channel.schema.json` for types.

| Key | Meaning |
|---|---|
| `schemaVersion`, `id`, `name` | Contract version, folder id (also the `projects/<id>/` folder), display name |
| `style` | Default style card (`scripts\style.ps1 <style>`) |
| `workflows`, `defaultWorkflow` | Named workflows this channel uses (empty list = all) and the default |
| `defaultFormat`, `formats.long/short` | `design` size, `export` size and `fps` per format |
| `identity` | `name`, `logo`, `logoMark`, `palette` (hex), `fonts` (role → family), `ground` (`paper`/`dark`/`blueprint`/`caseboard`, the default background for styles built on the `grounds` skill) |
| `voice` | Local Kokoro voice (`name`, `lang`, `speed`, `pause`) |
| `voiceSample`, `audience`, `promise`, `description`, `upload` | Writing and publishing defaults |
| `rules` | Optional channel rules skill (`.github/skills/<rules>/SKILL.md`): extra editorial rules on top of the style. `null` for a profile-only channel |
| `scaffold` | Optional channel scaffold script; otherwise `scripts\new-video.ps1` scaffolds from the style |
| `guidance` | Optional workspace-relative file with the channel's own production instructions; read it before work for the channel |
| `references` | Optional reference films (`path`, `style`, `note`): the channel's own projects that show a style or a solved problem |
| `notes` | Free-text notes for the agent (clarification rules, approvals to preserve) |
| `private` | `true` keeps the channel out of shared bundles and plugin artifacts |

A channel's rules skill may keep its own extra keys in the same file (for example `series`, `cta`, `tints`, `cast`, `timing`, `modelLibrary`, `ending`). Keep channel-specific knowledge (film names, project paths, custom docs) in the profile, its `guidance` file or its rules skill, never in shared skills or docs. Apply the explicit request first, then channel and workflow defaults according to the [workflow resolution rules](../workflows/README.md).

## Privacy

Profiles and logos are personal. They are not part of style cards, vendor syncs or SceneMotion artifacts; SceneMotion keeps user-created channels in its own store (`~/.scene-motion/channels/`) and reads this folder only in private mode.
