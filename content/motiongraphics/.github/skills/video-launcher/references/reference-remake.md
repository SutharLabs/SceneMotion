# Recreate a video from a reference

Use the named `reference-remake` workflow when the request is to produce an original adaptation. Use [video-reference](../../video-reference/SKILL.md) for extraction and private study. Keep the user's supplied script and settled creative choices as the starting point. Apply the channel's editorial rules and [production-quality checks](production-quality.md) throughout.

## Map the reference to the new film

Reuse an existing study when it covers the requested traits. Otherwise extract metadata, timed speech, keyframes and contact sheets, then check critical terms against the source audio and labels. Study the opening, important visual changes and ending in motion. Measure native framing and subject size, caption and callout roles, font weight, outline and placement. Record how the camera, lighting and materials keep the action legible.

Put the intended match and deliberate differences in the brief. Pair the source timestamp and frame with the equivalent action, narration cue and intended result in the shotlist. This lets a shot move to the correct place in the adapted causal sequence while retaining useful reference traits. Resolve consequential ambiguity with the existing intake and approval process. Use independently sourced facts, original staging and rights-cleared production assets.

For a Foley-led reference, record the first physical contact, first readable visual change, completed result and return as separate beats. Distinguish what the reference shows from choices made in the adapted cut. When comparing revisions, identify the exact reviewed or delivered master before using any timing or proof.

Where the channel requires independent motion review, fill the [shotlist's motion proof table](../templates/shotlist.md#motion-proof) for each mechanical beat. Record the expected action, proof frame range and pass criteria before production. Use planned ranges until the joined narration sets the timeline, then record the actual ranges with their frame rate and numbering. Make the criterion observable. For a powered fan, the blade positions change in consecutive frames while the hub stays in place.

## Prove the look and choose the engine

Use the opening, the hardest shot and the ending as a compact set of side-by-side proofs. Assess the hardest look or motion in the supported styles before scaffolding when the engine choice is uncertain. Compare representative material response, fill, framing, legibility and render cost. Resolve the selected style through `scripts\style.ps1` and use its channel or style scaffold. A close mechanical cutaway with outdoor reflections may merit Blender/Cycles. A procedural demonstration may be faster to produce in Studio 3D. A channel's rules skill documents any alternate engine scaffold it offers.

Pass `-Workflow reference-remake` to `scripts\new-video.ps1` so the project receives the checklist. For a dedicated alternate scaffold, read the same sequence with `scripts\workflow.ps1 reference-remake`.

Check the channel and workspace libraries before building assets. Test the hero and its surrounding assembly together at scene scale. For mechanical shots, confirm units, orientation, pivot, mount, mating surfaces, clearances and available open and closed forms. Check that the cut shows the required internals and that seated pieces stay registered. Test any reused environment as part of the scene by checking light direction, fill, reflections, horizon and contact shadows. Use the [asset and assembly checks](production-quality.md#measure-assets-contact-and-assemblies) and retain source records.

Use existing assets or isolated look studies before the script gate. Put the representative proofs, known differences and intended fixes in the existing script and shotlist review pack. Episode scene work and voicing follow the existing approvals.

## Time the visuals to the joined narration

If the film is narrated, generate the local narration with word timings. Listen to the assembled voiceover before the existing audio review and use that track for the review. Check sentence stops, clip joins, emphasis and measured pauses in context. Mark the words where parts act or change, and let the reviewed voice manifest time the camera, reveals, labels and captions. Update those cues together when speech edits shift the timeline.

For a mechanical assembly, connect the reason for each change to the visible part or shape. Plan the approach, fit, support transfer and completed state as separate observable moments wherever they explain the result. Give those moments screen time on the corresponding spoken cues. Keep a recognizable part or landmark in view across the handoff.

Where spoken-word captions fit the agreed treatment, reuse the [Explainer Kit pattern](../../explainer-kit/kit/README.md) or its native equivalent. Keep a short phrase steady and highlight the word in sync with the voice. Give callouts a separate job, such as locating a part. Check that a callout and caption do not repeat the same content at the same time. For 9:16, test native type and the encoded motion at phone size using the [Shorts layout guidance](shorts-layout.md) and the target player controls or a verified overlay.

## Review motion before the native render

Watch the continuous draft with its intended audio at preview settings. Compare the representative moments with the reference and replay risky transitions at useful detail. Check contact through motion, camera occlusion, the state of each assembly and when each explanatory graphic appears. For mechanisms, give the viewer a shot that reveals the source and destination of the action. Where both fluid flow and mechanical drive matter, distinguish their cues. Label qualitative flow appropriately and preserve the physical paths through the scene.

Run applicable checks across the authored timeline for clearances, part state, clipping, text bounds and caption/callout collisions. Record the proof files, defects resolved and review scope in the existing shotlist or review log. Treat state checks, sampled rendered frames and watched motion as distinct evidence.

### Independent review for channel workflows

Assign a separate review agent before the native render. Give the agent the shotlist, exact encoded preview with the intended audio, source revision and clearance evidence. Keep the reviewer separate from scene implementation. Ask them to check the proof ranges and report observed results, blocking defects and any gaps in the evidence in the existing review log.

- **Motion.** Watch the moving part in a consecutive, native-rate sample through its important phases. For a critical imported mechanism, also verify that the evaluated part moves on the intended axis relative to its fixed mount.
- **Clearance.** Review the full affected path and support transfers using evaluated clearance evidence and the actual motion. Repeat the affected clearance and contact checks when a fix changes the path, motion timing or handoff. Record the scope covered by each check.
- **Render joins.** In the assembled preview when it contains splices, and again in the final encode, inspect consecutive frames on both sides of every render join, including joins between retained and replaced ranges. Check camera and part registration, motion phase, caption entry and exit, and narration continuity against the shotlist.

Have the creator correct blocking defects and the review agent recheck the affected ranges and adjacent joins. Record the reviewed revision and evidence alongside the existing checks. If agent delegation is unavailable, have a separate reviewer perform the same checks and record who reviewed the evidence.

## Finish and verify the export

Render the reviewed scene and voice snapshot through the existing render workflow. Collect the matching output, package the intended narration and verify frame count, resolution, rate, duration, audio and full decode. Watch the assembled encode for timing, legibility and continuity. Report the actual export path and its review status using [production-quality guidance](production-quality.md#separate-technical-completion-from-visual-acceptance).

For an edit that reuses approved picture, use the [editorial revision procedure](production-quality.md#reuse-verified-picture-for-an-editorial-revision). For a Short, verify the decoded opening and selected cover against the [portrait layout guidance](shorts-layout.md#verify-a-cover-revision).
