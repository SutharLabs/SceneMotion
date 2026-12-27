# Production quality for narrated and 3D videos

Use this reference when a narrated multi-scene film, detailed 3D explanation or realism revision needs more than basic export checks. Scale the work to the risk: a simple title, logo or small reversible edit may need only a direct preview. Read the relevant sections as the task reaches them.

This is production guidance, not a claim that the runtime automatically enforces it. Follow the launcher's and channel's existing approval gates; these checks do not add approval rounds for every proof. Keep rendering/post details in [render-quality.md](render-quality.md), portrait guidance in [shorts-layout.md](shorts-layout.md), and node operations in the remote-render skill.

## Settle consequential ambiguity before dependent work

- Start with the user's request, named channel/style, existing brief and approved contract. Preserve choices already made and decisions explicitly delegated within clear bounds; do not reopen established defaults.
- Ask a focused clarification when an unknown would materially change the result or cause costly rework: media treatment, intended realism, exact reference/template fidelity, audience, format/duration, factual versus fictional treatment, voice/timing locks or a required output.
- Ask before the dependent script, asset acquisition, animation or final render. Continue useful independent work while waiting. Silence, elapsed time and an unanswered proposal are not approval or a creative decision.
- Resolve routine implementation details yourself. If a consequential ambiguity emerges later, identify the specific choice and pause only the work that depends on it; do not restart the whole intake.
- Record the answer and its scope in the owning brief or review. Distinguish a new request from a defect against an existing requirement. For a revision, identify the selected source or export and the intended change. Compare the result with that baseline wherever unrelated approved content could have changed.

## Map the narration to visible events

Before detailed assets or scene polish, map each meaningful spoken beat to a subject, action and visible result. Use measured speech/pauses when available; do not force every paragraph into the same number of shots.

| Beat / measured cue | Narration promises | Subject + action | Visible result | Proof needed |
|---|---|---|---|---|
| Relevant words/time | The actual claim or verb | Who/what acts, where | What changes on screen | Readability, action or contact risk |

- A location, heading or camera push does not perform an action. Check that the named device, operation and place are actually depicted, rather than a nearby generic substitute.
- Choose cuts and shot sizes by meaning. Connect scales through a recurring object or consequence; vary framing when the explanation changes.
- Preserve continuity of people, props, geography and state. Review the assembled sequence with narration for missing verbs, repetition, competing focal actions and pacing.
- Use a silent animatic or simple blocked motion before expensive scene detail when the sequence is complex. Existing script/audio approvals still govern changes to locked words or timing.

## Verify voice timing and caption evidence

When explanation, humour or reading time depends on speech, work from the actual recording and intended mix rather than estimated word counts alone.

- Verify consequential pauses in the delivered audio. Punctuation or a transcription gap alone does not establish the performed break. Preserve approved words, timing and natural speech pace unless a change is authorized, and check any changed gap against the neighbouring action and cut.
- Review the actual displayed caption strings and subtitle files for grouping, line breaks, spelling, punctuation and reading time. Display punctuation can be cleaned independently of the recording while preserving words, meaning, units, qualifications and timestamps. Apply the chosen channel's punctuation rules rather than imposing one channel's preference on every film.
- Use transcription and signal checks for their stated purposes. ASR agreement, waveform correlation and a successful mix do not establish expressive acting or audible comfort. Listen to the relevant performance when available, and state whether an actual listening pass occurred alongside the visual and technical evidence.

## Keep a claim and time ledger

Record consequential claims with their source, units, uncertainty and visual implication. Distinguish measured facts, model-dependent results, fictional assumptions, qualitative examples and illustrative geometry.

- Track the story clock separately from screen duration: immediate events, later consequences and construction/recovery periods must not collapse accidentally into one moment.
- Preserve cause/effect order and cross-shot states. Mark slowed, accelerated, compressed, cutaway or non-scale views when needed to avoid a misleading interpretation.
- Do not give a qualitative graphic the appearance of measured quantities. Add numerical comparisons only with support appropriate to the claim.
- Physically based shading does not validate climate, fluid, structural, thermal or mechanical behaviour. Claim simulation accuracy only to the extent an actual validated method and its assumptions support it.

## Prove the risky scenes before scaling production

Choose a small representative set that exercises the project's hardest risks: performance/contact, moving equipment, a technical assembly, difficult materials/volumes, or template typography as applicable. Avoid proving only the easiest scene or a settled endpoint.

- Review **actual motion** through entry, interaction, intermediate states and exit. Use the intended playback speed and mix when sound, cuts or on-screen reading time matter. Begin/action/end stills help triage; they cannot establish continuous contact or timing.
- Use fast diagnostics to find gross composition problems, then inspect representative native-resolution frames and a short native-resolution, native-rate motion sample with the intended image pipeline. Label draft resolution, samples, frame skipping, interpolation and upscaling honestly.
- Inspect at delivery size and normal viewing size. Use the shared portrait guidance for 9:16; check encoded text/font selection as well as source snapshots.
- Compare the same frames while changing one image subsystem at a time: framing, light/exposure, albedo, geometry, then effect density/detail. Keep accepted variables stable so the next proof answers a clear question.
- Test critical APIs and fonts in the installed runtime before relying on them. A silent fallback may omit the very effect or typeface under review.
- Record what was viewed, at what settings, what failed, what changed and what remains untested. A source edit or a queued proof is not a verified fix.

## Measure assets, contact and assemblies

For hero assets, record intended units/dimensions, orientation, pivot, source complexity, required animation clips and material roles. Inspect imported assets together at scene scale; normalization by the largest dimension is not a physical scale system.

- Inspect actual albedo/normal/roughness inputs and their colour spaces. A descriptive filename, default material or loaded texture does not prove suitability.
- Check the imported hierarchy and exact clip names. Helpers, merged wheels, missing pivots and baked pose offsets can survive a successful import while breaking the shot.
- Evaluate posed feet, seated bodies, hands/props and clothing at the relevant motion phases. Placing a root or anchoring a pelvis once does not enforce contact throughout a clip.
- Relate wheel rotation to travel and radius; inspect axle orientation, platform/door clearances and carried/connected parts through motion.
- Derive assembly endpoints from actual thicknesses and intended gaps, not fixed centre spacing. Check interval arithmetic, keyframe ranges and intermediate paths before expensive proofs.
- Exempt designed joints, overlapping supports, intentional intersections, cutaways and exploded views from blanket overlap rejection. State the intended connection and test the relevant clearance; do not demand zero intersection between every mesh pair.
- Use bounding/interval checks for simple geometry and evaluated-mesh or targeted visual checks where deformation matters. Distinguish a nominal-placement check from an actual posed-contact measurement.

## Match the selected reference precisely

When a project or template is selected, inspect its owning theme, components and representative encoded frame. Preserve the required token values, font files/weights, type roles, spacing, colour conversion and motion treatment. A similar font family or approximate palette is not exact fidelity.

- Record which source owns each decision; reuse or read it rather than creating a second competing token system. Compare source, proof and encoded output for substitutions or drift.
- For inspiration references, record the inspected passage, applicable principle and limits. Views, likes, stars, ratings or popularity do not establish retention, causal effectiveness, technical quality or suitability for this project.
- Treat a skill/style pack as guidance to evaluate, not a quality certificate. Resolve the style bundle and obey house/channel overrides; do not copy an unrelated reference's engine, brand or production method by default.
- Verify item-level licence, commercial conditions and credit requirements before production use. Public access, downloadable files, an upstream rating or a research screenshot does not confer reuse rights. Keep research-only material out of production outputs.

## Estimate render cost from representative work

Benchmark the intended engine/node and target image settings before committing a long render. Include the costly late state: developed volumes, dense geometry, transmission, motion blur, effects and compositing may cost much more than the opening frame.

- Record resolution, samples, denoising/adaptive thresholds, volume integration settings, CPU/GPU/thread use, memory and measured seconds/frame where relevant. Use ranges; extrapolate with explicit uncertainty and transfer/assembly overhead.
- Check native detail before increasing samples everywhere. Coarse volume steps, weak density contrast, wrong albedo or a missing effect cannot be repaired by a larger sample count alone.
- Keep a running job's input snapshot stable. Stage authorized revisions separately and bind replacements to their own source/asset signature; do not mix stale caches or preview frames with native delivery.
- Follow the remote-render skill for detached jobs, nonblocking polling and recovery. A transport/monitor interruption does not itself mean the renderer stopped; distinguish connection failure from an actual job exit before retrying.

## Separate technical completion from visual acceptance

Maintain distinct evidence for these questions:

| State | Evidence |
|---|---|
| Implemented | Owning source/assets changed and scope recorded |
| Rendered | Matching job/output, settings, frame count and source provenance |
| Technically verified | Decode, dimensions/rate, duration, audio integrity, fonts and required delivery checks |
| Visually reviewed | Exact frames/clips viewed; action, composition, contact, continuity and encoded readability assessed |
| Accepted / pending | Existing approval outcome, remaining defects and review limits stated explicitly |

- Passing syntax, file existence, decode or sampled brightness does not establish narrative coverage, realism, collision-free motion or complete-film quality. Do not convert a partial review into an all-frames claim.
- Before delivery, review the assembled native motion with narration and verify that revisions did not break neighbouring cuts or cross-shot state. Preserve approved audio/timing unless a change is authorized.
- After a trim, retime or alternate cut, recheck the affected joins, cues, holds and time-based deliverables against the exact release file. Label timestamps with their source cut or release cut when both are used, including selected artwork frames and chapter markers.
- Report live status from current job records, matching output tags, logs and process/exit state. Identify node, job, source, timestamp and clock basis; separate completed clips from partial frames, queued revisions and assembled candidates.
- State what a progress percentage counts. Do not count stale signatures, proofs or interpolated previews as completed native production.
- Keep the current status/provenance record authoritative and update prose summaries from it. A completed render may still be an unaccepted candidate with open defects; list those defects and the next concrete check.

## Reuse verified picture for an editorial revision

When the request changes timing or removes material from an approved cut, check the existing master before scheduling new 3D work. If its retained pixels already tell the revised story, record the source fingerprint and a map of half-open source and output frame ranges. Take out complete phrases, dependent callouts and optional branches together. If the captions are baked into the picture, place the trims at clear caption and speech boundaries, or use a clean picture source when the captions need to change.

Use compatible keyframe-aligned groups for direct video copy where practical. Encode the existing boundary footage when exact cuts need it. Keep the selected cadence and trim sound on the sample clock with short fades where needed. Verify continuous presentation timestamps, a full video and audio decode, both sides of new joins, the final-to-first cut where relevant and revised cover or caption timing. Record how much picture was copied or re-encoded. Follow the existing review gate for that channel and promote a separately named revision when the original is a retained deliverable.

## Deliver and clean up without losing editability

Use the project's contract for final filenames, formats and counts. Preserve the previous final while its replacement is being built and verified. For remote output, follow the [collection-readiness procedure](../../remote-render/SKILL.md#collecting-and-retrying-a-final-render) before inspecting or announcing the promoted file.

After verified delivery, follow the user's cleanup scope. Remove temporary frame sequences, transport archives, comparison renders and superseded backups when no longer needed for the current revision. Keep the final exports and chosen thumbnail, authoritative editable source and required voice/timing/assets, research, credits and compact verification receipts. Retain older finals longer when requested or still needed for a pending revision.

Before recursive cleanup, verify resolved targets stay inside the intended project and account for the files to retain. Check the retained finals' fingerprints afterward. Record pruned proof assets so reports do not imply those files still exist, repair references to removed temporary paths, and leave current status/verification commands independent of deleted patch candidates. Reinstallable build dependencies may be cleared within the authorized scope, with restoration instructions retained alongside the source.

For Windows Recycle Bin cleanup, distinguish material moved out of the workspace from storage actually reclaimed. Record the exact original paths, batch time and amount when a later permanent cleanup may be requested. A targeted permanent action requires explicit scope and authorized execution. Match metadata and payloads to that batch, verify retained deliverables before and after, and report any blocked or remaining entries from a read-only check.
