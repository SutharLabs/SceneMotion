# Reusable talking-object production contract

Use this for any channel. Load a named channel's own skill for its identity, cast, look and recurring ending. A completed project's preferences are evidence for that channel, not global defaults.

## Decide before recording

Record in `docs/brief.md`: channel/profile (or none), audience, premise, evidence scope, target duration including ending, aspect ratios, design and export dimensions, fps, voice cast, text strategy, thumbnail promise and final output names. Resolve explicit project/user choices before inherited defaults. Never change `brand/default.json` to brand one channel.

The early review pack combines script, causal shotlist, cast recognition/pose board, one representative frame per format, and the thumbnail direction. Obtain the script/shotlist approval once; later implementation choices within that approval do not require repeated approvals. A short voiced animatic of the hook and one mechanism beat can reveal timing/staging problems before full production.

## Write action, not alternating speeches

Each scene records: viewer question; character goal; starting state; visible action/evidence; resulting change; comic turn; handoff to the next scene. Mark the entrance, useful beat and exit of each prop. A prop persists only while it helps the current beat.

Choose a causal story suited to the topic: excess, shortage, interruption, repair, misunderstanding or conflicting goals. A villain, party or crash is one option. Narration earns its place only when action/dialogue cannot convey a needed transition. Put research provenance in source notes; speak the finding with its relevant qualification rather than reading a study abstract.

Use varied staging for different jobs: solo discovery, delivery/handoff, visual mechanism, interruption, reaction and ensemble payoff. Each scene must change a visible state. A fixed two-shot with new dialogue is not progression. Verify that planned actions actually exist in the built shot: record setup, contact/action, consequence/reaction and punch-line frames. Idle breathing, a changed title or a new speaker does not establish the state change. Humour should come from goals, timing, props and callbacks, without changing the scientific claim.

## Cast and framing

Check unfamiliar characters as small silhouettes, neutral poses and their defining action. An anatomical character needs a recognisable form or a brief visual introduction. Avoid solving all recognition problems by adding labels. Review the body, limbs, feet, props and shadows against the actual background, including overlap at pose extremes.

Check visible hand ownership as well as connected limbs. Each wrist has one visible hand; a foreground glove must cover the same underlying hand rather than create a second one. Derive held-prop grips and foreground hands from the same joint and full actor transform. Review ownership and occlusion through carrying, transfer, release and withdrawal in the actual shot. When a cut hides an actor, hide that actor's owned props and foreground hands too. An isolated connectivity pass cannot prove these relationships.

Portrait is a new composition. Define a project-specific safe rectangle for platform UI, then fit important faces, actions and text inside it. Let backgrounds bleed. Prefer large solo/reaction shots to shrinking a landscape ensemble. Wrap or rephrase text before reducing its size; inspect a phone-size preview. UI positions vary, so store the chosen guide in the project rather than treating a pixel boundary as a platform guarantee.

Use the shared `.github/skills/video-launcher/references/shorts-layout.md` from the workspace root for the researched envelope, coordinate generator, playback-size type and verification method. Existing character layout slots are composition defaults, not a UI mask. Check actual character/prop silhouettes and bubble/text boxes through pose extremes; a full-screen canvas rectangle is not the occupied actor bounds. Spend the remaining clear space on readable acting rather than preserving empty legacy slots.

## Timing and quality evidence

Record pauses separately: breath/transition, mechanism reveal and joke reaction. Time scenes from real WAV lengths plus those holds. Preserve natural speech speed. Reuse a take only when both text and role match, with its original provenance. A missing word anchor is an error, never a cue silently moved to the line start.

For a consequential pause, synthesize separate phrases and insert a measured silence, or verify an existing audible gap. Punctuation alone and an ASR gap threshold can miss a requested break. Record the source samples and check that the final mix preserves it.

Read transcription output for every fresh take; then audition dialogue/acting separately. ASR agreement and signal correlation do not prove natural performance. Review scene starts, word-triggered actions, prop entrances/exits, pose extremes, handoffs and frame zero. Log comprehension, contrast and legibility findings, not just whether a render completed.

Lock native export dimensions before rendering. Probe decoded output, compare a native frame with the approved composition, verify audio loudness and source-clip placement. Keep source, raw renders and review images outside the final delivery directory. Final output names and counts come from the project contract; publish only after checks pass.

Follow the shared [delivery and cleanup lifecycle](../../video-launcher/references/production-quality.md#deliver-and-clean-up-without-losing-editability). For talking-object films, required editable inputs include the local takes, mouth envelopes and measured pause/word-clock manifests used by the current edit.

## Boundaries

Channel name, catchphrases, exact palette, cast voices, organ-name policy, thumbnail headline treatment, CTA and delivery profiles belong to the channel skill. Generic tooling owns timeline, lip-sync, rendering and validation. Do not copy an episode's fasting/calendar/buffet story into a reusable template.
