---
name: cinematic-assembly-short
description: Plan and create portrait Three.js assembly Shorts with a visible first transformation, timed mechanical Foley, distinct progress states, a clear payoff and a verified 4K delivery.
---

# Cinematic assembly Short

Use the named `cinematic-assembly-short` workflow and its `cinematic-assembly` style for new work. Continue an existing approved renderer when it already fits the brief. Apply the selected channel’s identity and review gates. For outside references, use [video-reference](../video-reference/SKILL.md) to study framing, action and timing. Use original staging and production assets with cleared rights. Record which behaviors are illustrative and source any real-world mechanisms or numerical claims.

## Plan the action and its sound

Identify what produces each audible effect in the brief before choosing sources or composing. A pitch formed by repeated contacts follows the actual strike cadence and the decay of each impact. Designed effects can reinforce a visible action. Use a separate score when it is part of the intended treatment. For a reference with overlapping layers, name the effect the new cut should reproduce and the sound source that will carry it.

1. Open on a recognizable object and a clear question or change. For a rule-driven build, keep the rule short enough to grasp while the first contact plays. Plan the **first contact** and the **first readable change of shape, state or function** as separate cues. Prove both at phone size in the opening review. Time the setup against comprehension and motion in a short preview.
2. Keep a visible landmark through the changes, such as the hub, mount or work surface. Choose a few progress states viewers can distinguish by shape or action. When repeated additions start to look alike, plan the next meaningful action, such as a housing seating or the finished mechanism starting to work. Show the result and give it enough time to read before the return to the opening. Use the launcher approval gate for the visual shotlist and displayed copy, with the channel’s script and voice workflow when narration is requested.
3. Use one frame-indexed cue sheet for arrivals, actual contact, particles, counter, settled holds, payoff and recovery. Record the matching audio sample and intended onset. At 48 kHz the frame start is `frame × 1600` at 30 fps and `frame × 800` at 60 fps. Use exact sample times for subframe events. Drive the sound, counter, spark and any pulse trace from these events. When contacts exceed the frame rate, retain the modeled event rate on the audio clock and group events into readable display columns or show a stable rim state. Name the measured quantity precisely, including when it changes between stages.
4. Give the first contact a readable attack. Shape the rise from discrete hits to a sustained sound where the mechanism supports it. Match material, onset, dynamics and stereo position to the picture. Give the payoff its own visual or audible change. Keep a lossless owned or generated mix for editing and review.

## Check cadence and payoff early

- For a contact-led Short, review a short low-resolution sample of the opening and the change into the sustained payoff before completing the build. Record the intended length of the whole cut, the first contact and the rate milestones from the actual gaps between strikes. In a revision, identify cues to keep or shift together, such as the guard reveal, steady operating rate and rewind. Check that the intervals shorten through any intended acceleration. Check the encoded counter and pulse trace separately against the same audible strikes. Readability of the numbers and correctness of the strike rate are separate checks.
- Compare the opening, dense run and rewind at a fixed playback volume. Listen for a clear onset, a comfortable sustained sound and a clean reset. Use timing, levels and spectral checks to confirm the stated mechanism and diagnose problems. Record when an actual listening check is unavailable. Carry the findings into the existing complete review MP4 gate.

## Build and prove the sequence

- Use [3D asset production](../3d-asset-production/SKILL.md) when building a model from source views. Prove fit and clearance through approach, contact, rest and transition. If a guard or casing seats during the payoff, check that it clears the moving parts and leaves the working interface that explains the sound visible. Follow the same path on withdrawal before the loop. At phone size, compare the opening, distinct progress states, largest assembly, payoff and loop angle. Try those progress frames with labels hidden when a counter carries much of the explanation. Watch the opening and payoff muted to check that the action alone reads.
- Separate the hero, contact point and background with key, fill, rim light and controlled reflections. Keep parts readable through flashes, blur, particles and cutaways. Check the actual render path for rotor strobing, unstable thin geometry, specular clipping and transparent parts whose depth order changes as they move.
- Follow the [Shorts layout guide](../video-launcher/references/shorts-layout.md) and [production-quality checks](../video-launcher/references/production-quality.md). Set the intended delivery cadence before the full review. 30 fps is the new-project default. Compare a short 30/60 fps sample when quick contacts, rapid rotation or a motion effect could benefit. Review the complete low-resolution encode with the intended mix at the chosen cadence. Inspect the first contact, first readable change, payoff onset, sustained result, exit and loop join. Check encoded cue onsets, label units and the picture/audio reset. Preserve channel approval gates, including any required independent motion review.

## Finish and package

Freeze the approved scene, cadence, cue sheet and mix. Where the renderer and packager support a [release record](references/release-record.md), use the same record for native assembly and upload packaging. For the 1080 × 1920 Remotion composition, render at native **2160 × 3840** with `-Extra '--scale=2'` and pass the actual composition ID with `-Comp`. Match the Three.js drawing buffer to delivery dimensions. Use the [managed remote queue](../remote-render/SKILL.md) for compatible nodes, and verify the assembled MP4 on Windows. Verify exact frames and full A/V decode. Where the approved audio is copied unchanged, check its payload and timing in the delivery encode.

Use the [thumbnail skill](../video-thumbnail/SKILL.md) to verify the opening and selected cover at phone size. Include copy-ready title, description, tags, required credits and the release-specific frame timestamp or custom cover instructions. For the named workflow’s ZIP delivery, package the MP4, reviewed 9:16 JPEG and `YOUTUBE-UPLOAD.md` with relative media links:

```powershell
python .github/skills/cinematic-assembly-short/scripts/package_upload.py --video <final.mp4> --cover <cover.jpg> --upload <YOUTUBE-UPLOAD.md> --output <final.zip>
```

When the project calls for separate upload files, use its channel packager and approved JPG or PNG. Verify the package against the exact picture revision before cleaning intermediates. Keep the editable source, authentic audio assets, cue sheet and compact verification receipt.
