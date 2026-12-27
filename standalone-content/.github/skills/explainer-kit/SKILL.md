---
name: explainer-kit
description: Plan and build a silent tile explainer with Scene Motion using visual beats and an explicit local timer.
---

# Build a tile explainer

1. Complete the brief and shotlist from the [launcher guide](../video-launcher/SKILL.md).
2. Materialize the plan with `scaffold <project> --audio-mode silent`. Set an explicit clip duration in `scene-motion.timeline.json` for each line ID in `docs/script.txt`. Match the scene placement and palette to `explainer.json`.
3. Review the exact brief, script, shotlist and timing before authoring scene code. Keep the tags stable when changing the wording.
4. Run `build` to generate the timeline and scene stubs. Add authored animation and use `check`, `snapshot` and a draft `render` to inspect the result. Choose representative frames that show the action beginning, changing and resolving.
5. Run `verify` and inspect the MP4 at playback size. Review the current `visual-delivery` digest for delivery quality.

The first-party files in `kit/` are materialized or invoked by the adapter. Use the Scene Motion CLI or editor to control the runtime.

For a deliberate pause, set `pacing.gapAfter` in `explainer.json`, using the ID of the clip before the pause as the key and a duration in seconds as the value. Use a clip with a following clip. The override replaces the normal gap for that transition. Silent scaffolds keep `automaticSfx` off and export without audio.
