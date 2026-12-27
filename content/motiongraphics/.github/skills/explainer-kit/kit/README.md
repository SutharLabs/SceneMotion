# Explainer kit (HyperFrames)

A narrated explainer in the tile-explainer style: toy tiles on a light table, a scorecard per chapter, code chips, word-locked motion, ducked music and SFX, and a thumbnail. Everything is local and commercial-safe.

**This README is the single reference for using the kit** (commands, files, helpers, rules). It is copied into every project. The source lives in `.github/skills/explainer-kit/kit/`: the agent workflow is in that skill's `SKILL.md`, and the look rules are in its `style.md`.

## The short path

```powershell
scripts\new-project.ps1 -Name my-topic -Engine hyperframes -Kit explainer
cd projects\my-topic
# 1. write docs\script.txt   ([s1a] ... one line per shot; a blank line between lines; s1* = scene 1, s2* = scene 2, ...)
# 2. edit explainer.json      (title, voice, one entry per scene: id, title, tint, glyphs, scorecard rows + anchor words, thumbnail text)
tools\make.ps1 vo             # Kokoro voice + word timings + timeline (about 1 min per minute of script)
tools\make.ps1 scenes         # working stubs: chapter header, glyphs, scorecard stamping on its words, per-line comments
npm run dev                   # preview: this is already a watchable rough cut
#    build each scene's visuals in compositions\<id>.html, then for each scene:
tools\make.ps1 snap -Scene <id>   # view snapshots\<id>\contact-sheet*.jpg, fix, repeat
tools\make.ps1 audio          # SFX kit + music bed sized to the film + ducked mix
tools\make.ps1 check          # anchors + hyperframes check (0 errors)
tools\make.ps1 render         # renders\<project>.mp4
tools\make.ps1 verify         # probe, loudness, fonts embedded, render-vs-snapshot sheet (view it)
tools\make.ps1 thumb          # thumbnail variants A/B/C -> renders\thumbnail.jpg (variant from "pick")
```

`tools\make.ps1 all` runs everything after the script and config exist. `tools\make.ps1 status` shows what is done. `tools\make.ps1 sync-kit` pulls the latest kit helpers and tools into this project (your scenes, `shared.css` and config are not touched).

## YouTube Shorts / vertical (9:16)

```powershell
scripts\new-project.ps1 -Name my-short -Engine hyperframes -Resolution portrait -Kit explainer
```

- `explainer.json`: `format` 1080×1920; tighter `pacing` (e.g. `leadIn 0.3, lineGap 0.25, chapterGap 0.45, tail 2`); `voice.speed` about 1.15. A "100 seconds" title must really be at most 100 s: `make.ps1 vo` prints the total.
- `"rail": {"steps": ["s2a", "s3a", ...], "hideAt": "s8a"}` generates `compositions/rail.html`, a film-long "n/N" progress rail that fills on each step's line (the kit hosts it over the scenes).
- Portrait stubs use legacy example coordinates, not a guaranteed platform-safe band. Before staging, read `.github/skills/video-launcher/references/shorts-layout.md` from the workspace root and generate/reuse the project envelope with its shared helper. Recompose the header, rail, visual, card/captions and outro inside the actual clear area; test phone-size text and all movement. Do not certify a film just because it uses the old 1330px bottom boundary.
- Frame 0 is the cover (Shorts use a frame, not a 1280×720 thumbnail). Open on the dark ground and end on it too, so the loop back to frame 0 reads.
- `"captions": {"words": 3, "top": 1222, "size": 58}` generates `compositions/captions.html`: burned-in captions for muted autoplay (about 85 % of feed plays), built at load from the voice timeline. Chunks are 2–3 words and end at punctuation; the spoken word highlights in `--cap-hi`, and the script's own spelling is shown. Use `"skip": ["s1a"]` to leave lines out, and the CSS variables `--cap-bg` / `--cap-ink` / `--cap-hi` for colour. Long-form films normally go without (narration plus identical text hurts learning).
- Reference builds: portrait films listed in channel profiles' `references` (`scripts\channel.ps1 show <id>`), including Shorts with captions and a 3D hero (`studio-3d-explainer`).

## Breathing room (`voice.pause`)

Add `"pause": 0.6` to `explainer.json` `voice`. `audio/tts.py --pause` then voices each sentence separately, trims the engine's own edge silence at the joins, and puts exactly that many seconds of silence between sentences. Lines are separated by `pacing.lineGap` on top of that. Use 0.5–0.7 for beginner content, which otherwise feels rushed, and keep `speed` around 1.05. The word timings come from the finished clip, so anchors still line up.

Use `pacing.gapAfter` for a specific reading or practice pause. Its keys are narration clip IDs and its values replace the usual time between that clip and the next. Set `automaticSfx` to `false` to leave timing cues to the explicit `cues` list.

## Branded call to action (`cta`)

The last scene can be the channel's outro, generated rather than hand-built. **Long form only:** a Short has no `cta` block and no sign-off line; it ends on the payoff and loops (`.github/skills/video-launcher/references/shorts-layout.md`, "Endings"), and portrait stubs leave out the "Thanks for watching!" placeholder unless `outro` is set.

```json
"cta": { "scene": "outro", "shot": "s8a", "identity": "channels/my-channel/channel.json#identity",
         "tagline": "Data structures, explained simply",
         "ask": "Which one should I cover next?", "chips": ["Stacks?", "Sorting?", "You pick"],
         "words": { "like": "like", "subscribe": "subscribe", "comment": "comment" } }
```

- `kit.py scenes` (or `--force outro`) writes `compositions/outro.html` with:
  - the channel's transparent logo mark floating on its own ground colour and a soft glow;
  - the channel name in the logo's two colours;
  - Like, Subscribe and Comment pressed by a cursor on their spoken words;
  - a comment card asking what to cover next.
- The channel name, logo files and colours come from the channel identity that `identity` points to (`"<json file>#<key>"`, relative to the workspace): a channel layer keeps it in its own profile, so it has one home. A channel layer's setup fills `identity` in. The identity holds `name`, `logo`, an optional transparent `logoMark`, `logoBg`, `orange` and `coral`. Without `identity`, a `channel` block in `brand/default.json` is used if present. The logo is copied into `assets/brand/`.
- Use a scene tint equal to the channel's `logoBg`, and write the CTA line with the words "like", "subscribe" and "comment" (or map them in `words`).
- It handles portrait and landscape. In portrait, the logo shows at about 360 px, so the ~680 px mark renders at its native size in 4K.

## Generating scenes from code (`tools/scenegen.py`)

When a film repeats a pattern (one chapter per operation, the same chart in every scene), write `tools/gen_scenes.py` and let `scenegen.Gen` wrap each scene in the house skeleton. It adds:
- the chapter header and an optional counter (portrait: under the header on the right);
- the scorecard from `explainer.json` (a card can override its spot with `"at": [left, top, width]`);
- the colour flood, `K.chapter`, and a timeline resync.

`G.cover(...)` builds the dark frame-0 cover (series chip, title, subtitle, hero). Edit the generator, never the generated HTML. Reference: `projects/ds-*-short` (five Shorts sharing `assets/ds.css` and `assets/ds.js`: plain graph and tree edges via `D.line` / `D.draw`).

Traps found while building them:
- `K.focus` tweens `y`, so never focus an element whose position you also animate with `y`; tween its colour instead.
- Put an SVG edge layer *before* the nodes in the markup, or the lines draw over them.
- `S.word("s3a", "bucket")` also matches "buckets" (it is a prefix match), so use `"bucket$"`.
- Number words are exact: `"twenty"` never matches "twenty-five", so anchor on a nearby word.

## 4K delivery

Design at 1920×1080 (or 1080×1920) as usual, and add `"render": {"resolution": "landscape-4k"}` (or `portrait-4k`, `landscape-1440p`) to `explainer.json`. `make.ps1 render` passes it to `hyperframes render --resolution`. Chrome then renders the same composition at device-pixel-ratio 2, so text, SVG and charts are sharp at 3840×2160 rather than upscaled. Snapshots, `check` and `verify` stay at design size. Expect roughly 3–4× the 1080p render time, and check one full-size frame after rendering.

## Files

| File | What it is |
|---|---|
| `docs/script.txt` | Narration. `[s2a]` id per line; an optional `(style)` right after the id |
| `explainer.json` | All setup: voice (`am_fenrir` male / `af_heart` female / `af_nicole` whisper), format, pacing gaps, music, scenes, extra SFX cues, thumbnail text; optional `"scripts"` (extra JS after `lib.js`) and `"styles"` (extra CSS inlined after `shared.css`) for layers such as a house style |
| `compositions/<scene>.html` | One scene each. Generated once by `make.ps1 scenes`, then yours (`-Force <id>` regenerates one) |
| `assets/lib.js` | Helpers `K.*` (below). Add glyphs with `K.GLYPH.name = '<svg body>'` |
| `assets/shared.css` | The look: colours, type, tiles, cards, chips. Inlined into `index.html` at build |
| `assets/lib3d.js` + `assets/vendor/three.min.js` | Optional 3D layer (`K3.*`, Three.js r158, MIT). Enable with `"scripts": ["assets/vendor/three.min.js", "assets/lib3d.js"]` in `explainer.json`; the contract is in the header of `lib3d.js` |
| `assets/vendor/postfx.min.js` | Optional 3D post-processing (`window.PP`: postprocessing 6.35.6 Zlib + N8AO 1.10.3 CC0, notices in `POSTFX-LICENSE.txt`). List it right after `three.min.js` to use `post:`; rebuilt from `../tools/postfx` (`build.ps1`) |
| `tools/kit.py` | timeline / scenes / anchors / words / times / verify |
| `index.html`, `assets/timeline.js`, `assets/cues.json` | Generated: never edit |

## Scene recipe

```js
const S = K.scene("arrays");                 // timing from the voice
S.at("s2d")  S.end("s2d")  S.word("s2d", "jump")  S.word("s2d", "o$", 1)   // line start/end, a word, the 2nd exact "o"
K.drop(tl, "#tile", t)        // tile lands (spring)        K.out(tl, sel, t)       // fast exit
K.pop(tl, "#label", t)        // label/chip slides in       K.reveal(tl, sel, t)    // text blur-in
K.nudge(tl, sel, t)           // beat on a word (safe to repeat)   K.focus(tl, "#tile", t[, false])   // the one accent tile
K.count(tl, el, 0, 1000, t, 1.2)               // counter
K.split(chip); K.type(tl, chip, t)             // code chip types out (keeps coloured spans)
K.arrow(svg, "a1", "M0,0 C...", color); K.draw(tl, "a1", t); K.erase(tl, "a1", t)
K.cardStamp / K.cardPulse / K.cardFoot          // scorecard (the stub wires the stamps from explainer.json)
```

## 3D layer recipe (optional, `lib3d.js`)

One shared WebGL renderer draws every scene; each scene owns a `<canvas class="gl">` and its 3D state is a pure function of scene time (keyframe tracks, never GSAP tweens on 3D objects, never `requestAnimationFrame`). Labels are HTML `.pin` elements that follow 3D points.

```js
const track = K3.tracks({ rotY: [[0, -30], [S.word("s2a", "layers"), -18]], open: [[t0, 0], [t1, 1, "back"]] });  // [time, value, ease]
const v = K3.view(canvas, { scene, frame: (t) => { const p = track(t); /* move meshes from p */ }, after: (t, v) => K3.pin(el, v.camera, point, v.W, v.H) });
K3.drive(tl, S.dur, v.draw);              // one clock tween: every seek redraws the exact frame
K3.studio(scene)                          // warm key, cool rim, PMREM strip environment (no HDRI files)
K3.stage(canvas, { model: "molar", track, pins })   // hero stage: a registered model (K3.MODELS) + studio light + a camera that never rests + pins
K3.tube(c, hw, hd) / K3.shape(pts) / K3.cutter() / K3.canvasTex(w, h, paint, seed) / K3.rng(seed)
K3.rig(scene, "dark-studio" | "product" | "day" | "golden" | "night")   // named light rigs with their own exposure (3dviz-pro-max values)
K3.stage(canvas, { model, track, rig, shadow: true })                     // + contact shadow (K3.ground / K3.castShadows)
K3.explode(root).set(k) / K3.xray(root).set(k) / K3.slice(root, n).set(offset)   // seekable exploded views (open-3d-skills)
K3.labels(container, { cols }) -> add(el, () => worldPoint), update(camera), show(tl, el, t), hide(tl, el, t)   // column labels with leaders
```

Pins: `<div class="pin l" style="--len: 150px"><i class="ln"></i><i class="dot"></i><div class="tag">Enamel</div></div>` (`.l` puts the tag on the left, `.is-accent` makes it the one accent element). Insets: `.inset` (white panel) and `.inset.film` (dark X-ray film).

**Post-processing (realistic finish, opt in per view).** Add `"assets/vendor/postfx.min.js"` to `explainer.json` `"scripts"` right after `three.min.js`, then pass `post` to `K3.view` or `K3.stage`:

```js
K3.stage(canvas, { model: "motor", track, rig: "product", post: "product" })      // "cinematic" | "documentary" | "product" | "clean"
K3.view(canvas, { scene, frame, post: { preset: "cinematic", grain: 0, dof: { distance: (t) => t < 4 ? 5 : 3, range: 1.5 } } })
```

Chain: N8AO contact shadows → firefly clamp → depth of field (only with `dof`) → bloom → ACES tone mapping (keeps the rig's exposure) → vignette → lens fringing → SMAA + seeded grain. Objects merge into the preset and `false` switches one effect off (`ao: false`, `bloom: false`). A `dof.distance` function gives a rack focus. The canvas stays transparent over the HTML background. Without `post` (or without the script) the 3D layer renders exactly as before. Check a scene with `npx hyperframes snapshot` (add `--zoom` to inspect edges); if a bright face blooms, lower the rig's light, not the threshold. Same preset names as the Remotion `<PostFX>`; the bloom thresholds are higher because the kit rigs are brighter.

**3D procedure films** (a hero model cut open on a dark studio stage) are their own house style, `studio-3d-explainer` (`.github/skills/studio-3d-explainer/`). Its `setup.ps1` adds the studio look, hero models, a 3D stub generator and a studio thumbnail on top of this kit.

Words: run `python tools/kit.py words s2` to list each line's words with timings. They are the script's own words (`audio/tts.py` aligns Whisper's timings onto the script), so anchor to what you wrote. Numbers match as digits or words (`"seven"` = `"7"`) and always exactly (`"7"` never matches `"75"`). A missing anchor fails `make.ps1 check`. `check` takes a few minutes even for a short film: run it once per pass, and use `snap` while building.

## Rules that bite (learned on the reference films)

The kit already handles items marked **(kit)**. Don't undo them.

1. Initial states: `gsap.set(...)` outside the timeline, never `tl.set(..., 0)`.
2. No template literals in scene scripts; build selectors with `+`.
3. Re-emphasis with `K.nudge`/`K.cardPulse`, never a second opacity tween on the same element.
4. Hide SVG strokes until drawn (`K.arrow` does), or round caps leave dots.
5. Reading text ≥ 28 px is a legacy design-size floor, not a phone legibility test. For 9:16 derive role sizes from playback width and inspect the phone proof; 28px at 1080-wide design becomes 9.3px at 360px playback. Holds must remain informative; review occupied visual/text overlap and overflow beyond framework checks (shared Shorts guide).
6. Unique ids across a scene (an SVG path and a chip cannot both be `#route`).
7. Fonts: `index.html` inlines `shared.css` so the MP4 gets Nunito/Inter/JetBrains Mono; `verify` fails if the render log shows no font embedding.
8. Edit multi-line code with an editor, not PowerShell `.Replace` (CRLF files silently miss).
9. **(kit)** Whisper spells words its own way ("bego", "DQ", "1"): `audio/tts.py` aligns its timings onto the script's words, `K.norm` treats number words and digits as equal, and `kit.py anchors` fails on any miss.
10. **(kit)** The music bed must outlast the film: `make.ps1 audio` regenerates it with enough bars.
11. **(kit)** Stubs breathe (a slow camera drift) and beat each line; the last scene holds an outro line in landscape (portrait Shorts end on the payoff, with no line); card footnotes appear with the first stamp, so they stay readable.
