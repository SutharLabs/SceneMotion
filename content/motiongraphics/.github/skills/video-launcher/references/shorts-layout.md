# Shorts: use the visible area well

Shared layout knowledge for every channel and engine. Read before staging a 9:16 film. Channel identity and episode story stay in their own homes. This guide owns platform reserves, playback-size reasoning and layout verification; house styles own their visual grammar.

## Establish the envelope before placing content

Record platform/player state, design size, export size, sources and review date in the brief. Use current first-party guidance for the actual destination. App controls vary by device, language and player state. An opened comments/description sheet can obscure most of a video; fixed margins cannot accommodate every interaction.

The starting `youtube-shorts` profile in [../assets/shorts-layouts.json](../assets/shorts-layouts.json) was checked on 18 November 2026. Google's [Shorts ad guidance](https://business.google.com/us/ad-solutions/youtube-ads/shorts-ads/) reserves top 10%, bottom 25%, right 10% for critical content. It is a useful feed design reference, not a guaranteed organic-player UI mask. [YouTube's editor guides](https://support.google.com/youtube/answer/16215842?hl=en) identify possible button/description overlap and warn of edge hiding on some devices. Do not silently reuse this profile for another platform or substitute the more restrictive universal all-inventory ad template.

For a fresh project:

```powershell
python .github/skills/video-launcher/scripts/shorts_layout.py --project my-short
# Remotion/other engines pass the authored design size:
python .github/skills/video-launcher/scripts/shorts_layout.py --project my-short --width 1080 --height 1920
```

This writes `assets/layout-safe-area.json`, matching CSS variables, optional inline-data JS and a diagnostic SVG. It refuses existing files: inspect and reuse an existing project/channel contract, resolving differences from evidence. Nothing automatically alters scenes or export resolution. Never put the diagnostic guide in the final film.

At 1080×1920, this profile reserves 192px top, 480px bottom and 108px right. Their union leaves **972×1248, 58.5% of the frame** before buffers; percentages overlap at corners and cannot be added. The example buffers produce **x64–940, y216–1416: 876×1200, 50.69%**. JSON is the numeric source; all coordinates scale with design size, including a native 4K design. Backgrounds may bleed; graphics-led films keep those reserved regions visually quiet/blank. Essential faces, tools, diagrams, logos and text stay inside the chosen buffered content area.

## Spend the clear area on the explanation

1. Draw the available content rectangle first. Choose a layout for the current beat: one large hero, stacked comparison, close-up plus inset, or a short sequence. A Short is separately staged, not a cropped landscape composition.
2. Assign space for title, optional phase, main action and captions. Remove duplicate step counters and redundant copy. Allow the hero to occupy most of the remaining picture region; reserved platform margins are not an excuse for unused space inside it.
3. Fit the camera to the important action and object bounds. Include roots, handles, entry/withdrawal, exploded positions and shadows when they explain the action. Pull back for an approaching tool, then move closer for contact. Preserve relative dimensions and uniform scale.
4. Group comparison copy beside its own model, with shared left edges, intentional line breaks and aligned group centres. Use larger gaps between groups than within a group. Use a consistent spacing unit; 16/24/32px at 1080-wide design are useful candidates, not global requirements.
5. Separate reading zones from occupied geometry. In a panel layout, disjoint picture/text viewports make this reliable. In a full-canvas cartoon or a registered callout, test actual projected actors/parts and text, not the entire canvas rectangle. Purposeful leaders/bubbles are allowed; unexplained text/geometry collisions are not.
6. Give 3D cameras the actual viewport aspect. Avoid independently cropping a full-frame renderer behind labels. Initialize a shared renderer at the chosen viewport size and scale all display canvases uniformly; check more than the crown or central object alone.

When reposing a character for the cover, use its reviewed drawing/rig and derive visible palms, feet and held-prop grips from the same joints and parent transform. Review the actual pose and contact transitions. A purposeful close-up or clothing occlusion is valid when the action and connections remain clear; do not require zero overlap or make a hidden palm look like a detached one.

## Design type at playback size

`effective type = authored font size × displayed video width / design width`.

At 360px playback width, 28px on a 1080px design is 9.3px; 48px is 16px. [USWDS typography](https://designsystem.digital.gov/components/typography/) uses an effective 16px reference for most body copy and stable flush-left alignment. Applying that web guidance to video is a design judgment, not a universal video minimum. Give primary copy, titles, captions and companion metadata explicit roles. Short companion labels may be smaller if readable in the phone proof.

Design and export dimensions differ when the renderer supersamples: 48px type on a 1080px design rendered at 2160px becomes 96 raster pixels, still equivalent to 16px at 360px playback. Do not double the authored font size a second time.

Use the space for strong names and concise supporting lines. Reflow or shorten copy before shrinking it. Provide room for real font ascenders/descenders, line height, padding and entrance motion. Check every progress-counter value and preserve acronyms such as CAD when changing case. Reference example, not a required style: the dental Short uses 80px comparison names, 48px support and 60px captions on its 1080px design.

## Prove the opening before the full render

Design frame 0, the spoken hook and the first action together. The cover must belong to the Short's story rather than becoming an unrelated poster or a single flash frame. Let the opening read, then remove or transform its extra cover lettering when the next line/action needs the space; derive that handoff from the real timing rather than a fixed frame count.

Before committing to the full final render, actually view local native and phone proofs of frame 0, the first spoken caption, the cover's last pose, its exit/next-shot boundary and the final-to-first cut. Check whether the image communicates the intended subject and reaction as well as whether it fits. Follow the channel's creative-selection rules and existing approval; these proofs do not add a new user approval round for routine implementation.

## Endings: no end card in a Short

Every channel and kit follows this. Long form keeps its channel outro; a Short never gets one. Research and sources: `docs/RESEARCH-shorts-endings.md`.

- **No like / subscribe / comment / follow card, sign-off line, logo sting or "thanks for watching" in a Short.** The subscribe button and comments are already in the Shorts player, and an ask at the end signals "it's over", so viewers swipe instead of watching to the end and replaying.
- **End on the payoff.** The last line lands the takeaway or the joke; cut within about a second of it (for example a profile `pacing.tail` of 0.8 s).
- **Loop to frame 0.** The final words or action lead back into the hook: echo the hook's words, or end mid-motion on the picture the cover starts from. Keep motion through the last frame: no freeze, black or fade-out. Check the cut from the last frame to frame 0 on the contact sheet.
- **The ask moves off-screen:** the question goes in the pinned comment, and the long video or the next part goes in the Short's **Related Video** link (`docs/upload.md`). A series chip such as "Part 3 of 5" on the cover is fine.
- **Long form:** a short branded outro (one sentence plus a hold, about 10–16 s), then a YouTube end screen (5–20 s) pointing to one specific next video.

## Verify the actual film

- Inspect frame zero, one representative frame per beat, entrances, exits, pose extremes and all cuts at native size and 360/390px playback widths.
- With the real fonts loaded, check painted glyph ink, outlines, transforms, shadows, tab/balloon edges, text/text spacing, occupied actor bounds and reserved-area intrusion. A font-em rectangle fitting its box does not prove that a tab clears a letter or that a shadow clears the first caption. Animate within the available slack; inspect the whole movement rather than its final position.
- For deterministic Shorts, measure every authored frame where tooling permits; document any coverage limits. Geometry checks and DOM checks answer different questions. Neither substitutes for subject accuracy or visual judgment.
- Decode the fully collected MP4, inspect contact sheets/native close-ups and compare matching snapshot/export frames. Verify the promoted file's identity before reporting it. Check embedded fonts and reserved-region pixels throughout. Contrast and audible comfort need their own review.
- Record sources, contract, findings, fixes and the exported file hash in project review docs. Preserve the prior delivery. A successful render or crown-only visibility audit does not establish layout quality.

Worked evidence: a channel profile's `references` may list a Short whose `docs/layout-safe-area-review.md`, `typography-review.md` and DOM/geometry audit tools apply this method. Reuse the method without making one topic's scene layout a rule for all topics.

## Verify a cover revision

The decoded opening is the default frame-based cover and remains part of the loop proof. If the platform offers a separate portrait thumbnail and the brief calls for one, establish its subject, source frame or artwork and mobile fallback timestamp for the exact release cut. Review it at phone and feed sizes. Treat changes to the encoded opening as a picture revision. YouTube documents both [Studio custom upload](https://support.google.com/youtube/answer/72431?hl=en) and [app frame selection](https://support.google.com/youtube/answer/10343433?hl=en).

For an opening-picture correction, prove its boundary:

- Record the changed frame span and preserve the prior master/source identity. Show which scene, rig, timing, caption, font and audio inputs are unchanged; do not assume the rest is unchanged because only the cover was intended to change.
- Inspect every changed opening frame and its cut boundaries in the new encode, using sequential phone views plus native detail where needed. Compare the retained encoded span against the prior master with frame alignment and suitable image checks, allowing bounded compression differences. Review meaningful flags before carrying forward the earlier interaction/story checks.
- If unchanged audio is claimed, verify its retained data or decoded-signal identity; review newly changed performances separately. Distinguish actual new frame/listening coverage, source equivalence and inherited prior checks. Do not claim a new complete perceptual review or listening pass from hashes, metrics or a successful encode.

Image export names, selected aliases and post-promotion archive/copy reconciliation belong to [video-thumbnail](../../video-thumbnail/SKILL.md#6-revision-and-delivery).
