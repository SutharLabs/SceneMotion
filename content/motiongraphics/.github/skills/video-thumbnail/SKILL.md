---
name: video-thumbnail
description: Design, refine, render and check YouTube/social thumbnails from a video project in this workspace. Refines a selected frame or builds a dedicated still locally from the film's own artwork. Exports upload-ready portrait or landscape images and checks legibility at real feed sizes on light and dark feeds. Use for thumbnails, covers, poster frames, preview images and A/B variants.
---

# Video thumbnail

For a new design, compose for feed-size viewing and reuse the film's brand, glyphs and story. Landscape thumbnails are dedicated stills. A Short’s opening frame is its default frame-based cover, with a separate portrait upload image where the platform and project support it. A selected source frame or approved thumbnail sets the starting composition for a targeted edit. Channel-specific visual choices belong in the channel's rules, rather than a universal cover template.

Workspace root = three folders up from this file. Rules and sources: `references/design-rules.md`.

## Selected frame or thumbnail revision

Record the source file, cut or playback speed, and exact timestamp when the user names a frame. Keep the reference and record the requested edits in `docs/thumbnail.md`. Apply those edits to the chosen composition. Treat a request to optimize an otherwise locked frame as a finishing pass. Compare the edited and previous JPGs to confirm that localized work stays within the requested area. Use the export and feed-size checks below, with the upload runtime for the badge mock. Generate additional concepts only when they are in scope. Existing approval carries through routine finishing; ask again only for a material change outside the authorized direction. For a Short, follow [cover-revision verification](../video-launcher/references/shorts-layout.md#verify-a-cover-revision) as well as the image checks.

## 1. Concepts (before any pixels)

Read `projects/<name>/docs/brief.md` and the final title. Write **2-3 concepts that differ in idea** (not crop) into `projects/<name>/docs/thumbnail.md`, each with:

- **Hero**: one focal visual from the film (a chart, a structure, a character). One idea per thumbnail.
- **Words**: choose the project's headline mode. The generic complementary mode usually uses 0–4 words that add information to the title. A topic-led channel mode may explicitly state the subject and use a longer headline if the feed preview remains readable. Follow explicit user/channel direction; five words and avoiding title repetition are not universal constraints. Honest: the promise must be in the video.
- **Why it works for the target viewer** (what they search for, what makes them stop).

For a new design, use the actual preview sheet to choose the lead concept against the brief and channel rules. A geometry pass cannot choose the more effective visual idea. Mark rejected or superseded concepts in the review record so they cannot be mistaken for the selected delivery.

## 2. Build the still composition

For **landscape**, use a dedicated composition. The following HyperFrames helper works for any project, whatever engine the film used:

```powershell
.github\skills\video-thumbnail\scripts\new-thumbnail.ps1 -Project <name>
```

It creates `projects/<name>/thumbnail/` (a 1280x720 HyperFrames project) with `index.html` holding three variant slots: variant A shows at 0-1 s, B at 1-2 s, C at 2-3 s, so one snapshot renders all three. It copies the film's `assets/lib.js` and `assets/shared.css` when present, so glyphs and tokens match the film. Build each slot inside `#var-a`, `#var-b`, `#var-c`; keep everything static.

Remotion projects can instead add `<Still id="Thumb-A" width={1280} height={720} component={Thumb} defaultProps={...} />` and render with `npx remotion still src/index.ts Thumb-A thumbnail/out/raw/thumb-a.png` (props via `--props=file.json` on Windows).

For **9:16**, design the opening in the native composition with the title, hook and first action in mind. Prove the handoff to the next shot at phone size. For a separate custom upload, build a native portrait image from episode artwork and record its release-specific in-video frame fallback. Follow the project’s file-format contract and the [Shorts opening proof](../video-launcher/references/shorts-layout.md#prove-the-opening-before-the-full-render).

## 3. Render

```powershell
cd projects\<name>\thumbnail
npx --yes hyperframes@0.9.39 snapshot --at 0.5,1.5,2.5 --no-end -o out/raw
```

## 4. Export and check legibility

```powershell
uv run --with pillow python .github/skills/video-thumbnail/scripts/thumb_check.py projects/<name>/thumbnail/out/raw --out projects/<name>/thumbnail/out --title "<video title>" --duration 7:06
```

This landscape helper writes `thumb-A.jpg`, `thumb-B.jpg`, … (1280x720, < 2 MB) and `preview.png`: each variant at 320/246/168 px plus mock home-feed cards on light and dark backgrounds with the duration badge. **View `preview.png`** and apply the applicable checklist; fix and re-render until it passes. For portrait, retain 9:16 in the export and size proofs, including the project's actual phone playback width. Do not run a landscape resize over a Short cover.

## 5. Checklist

Apply the format-specific row and all common checks:

| Format | Required proof |
|---|---|
| Landscape | 16:9 JPG under 2 MB at 1280 × 720 or the selected export resolution. Inspect 320/246/168 px proofs and light/dark feed mocks. Keep the duration-badge corner and outer 5% clear of key detail. |
| Short | Native 9:16 JPG or PNG at the agreed size and destination limit. Inspect frame 0 at native and actual phone width, with a portrait tile-size proof. Verify critical text/action against the project's platform envelope, then inspect the first caption, cover exit, next shot and final-to-first cut in the film. |

- [ ] One clear focal story; the subject and intended reaction survive the small proof
- [ ] The chosen complementary/topic-led headline remains readable in the applicable phone/feed proofs
- [ ] Contrast ≥ 4.5:1 for text; one accent colour
- [ ] Brand fonts/colours; no third-party logos, faces or images without a licence
- [ ] The visual promise and any claim are earned by the video; an illustrative metaphor reads as such
- [ ] Actual lettering, outlines, tabs, shadows, feet and important hand/prop connections are clear; intentional overlap or cropping remains legible
- [ ] When concepts are in scope, the alternatives differ in idea and have been judged from rendered proofs
- [ ] Still-image generation/export follows the workspace's local-only rules; any external asset is logged in the project's `CREDITS.md`

## 6. Revision and delivery

- Preserve the prior delivered master and enough source/review identity to compare the revision. Use versioned review/export filenames for a new design; this reduces stale-preview risk without assuming caching caused a creative rejection. Refresh a stable selected alias only after the new asset passes review.
- For a frame-based Short cover, match the selected image to the decoded frame at the recorded release timestamp. For a custom portrait upload, verify the actual image and its fallback independently. Review the fully collected video and verify its fingerprint again after promotion; a candidate path, an old file at the release path or a download message alone is not completion.
- Build or refresh owned delivery archives **after** promotion. Verify each packaged video/cover by content identity against the release, not filename or modification time. Update known owned copies within the user's authorization. Preserve unexpected user-created files and, when needed, provide a clearly versioned current bundle instead of overwriting them.
- Record the selected concept, final image/video paths, dimensions, hashes and actual proof scope. Keep rejected previews outside the delivery list and identify which prior checks carry forward. Do not relabel an earlier master's visual or audio review as a new full-film inspection.

## 7. Report

Give the user the current image path and the applicable feed or phone proof. For a Short, also link the verified MP4 and identify the cover source or fallback. When alternatives are in scope, explain the choice and supply the variants; describe platform testing only where it is available for the requested format. `video-launcher` lists outputs with `outputs.ps1 -Project <name>`.
