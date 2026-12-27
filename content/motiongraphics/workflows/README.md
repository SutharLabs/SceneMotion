# Named workflows

A workflow is a reusable recipe that works with any channel: which styles fit, which skills load, and the steps in order. Its contract is [workflows.schema.json](workflows.schema.json), and the catalogue is [workflows.json](workflows.json).

| Workflow | What it makes | Default style |
|---|---|---|
| `explainer-short` | 40-60 s narrated vertical explainer that ends on a payoff loop | `documentary-story` |
| `story-documentary` | 8-11 min story-told documentary: a cold-open rule, a planted mystery, question-led chapters, evidence and a callback ending | `documentary-story` |
| `mechanism-3d` | How an everyday thing works, shown with one researched 3D model cut open | `studio-3d-explainer` |
| [`cinematic-assembly-short`](../.github/skills/cinematic-assembly-short/SKILL.md) | Portrait studio assembly with staged contacts, synchronized Foley, a visual payoff and a verified 4K ZIP | `cinematic-assembly` |
| `data-documentary` | A what-if or trend documentary carried by a globe, maps and charts | `earth-3d-explainer` |
| `talking-comedy` | Organs, foods or objects talk: a fact, its caveats and a joke | `toon-dialogue` |
| [`reference-remake`](../.github/skills/video-launcher/references/reference-remake.md) | Create an original adaptation and prove the look, narration and motion before the full render | selected for the adaptation and channel |
| `game-introduction-trailer` | Widescreen development trailer with original game material, concise titles, and timed ambience and effects | `beat-synced-reel` |
| `game-introduction-short` | Vertical development preview recut for a phone, focused on one location or feature | `beat-synced-reel` |
| `edit-my-footage` | Tighten your own recordings: pauses, fillers and retakes out, reframe, -14 LUFS | none (`footage-editor`) |
| `source-assets` | Find, download and credit freely licensed photos and footage | none (`asset-sourcing`) |

```powershell
scripts\workflow.ps1                    # list
scripts\workflow.ps1 story-documentary  # steps, skills, styles
scripts\new-video.ps1 -Channel <id> -Name <project> -Workflow story-documentary -Format long
scripts\new-video.ps1 -Channel <channel-id> -Name <project-id> -Workflow cinematic-assembly-short
scripts\new-video.ps1 -Channel <channel-id> -Name <project-id> -Workflow cinematic-assembly-short
```

An explicit `-Style` takes precedence. A workflow with `preferDefaultStyle` selects its own style next. For other workflows, the channel's style is used when the workflow lists it, when the workflow lists no styles, or when the channel lists the workflow in its own `workflows`. The workflow's `defaultStyle` covers the remaining cases. Optional `delivery` settings specialize the export size and voiceover defaults in the generated brief for that workflow.

Steps name entries in the top-level `steps` map, so a step's instruction has one home. `approve-script` is a gate: no voicing or scene code until the user approves.

Adding a workflow: add the entry to `workflows.json`, use only existing step ids (or add a step), and run `scripts\workflow.ps1 -Check`.
