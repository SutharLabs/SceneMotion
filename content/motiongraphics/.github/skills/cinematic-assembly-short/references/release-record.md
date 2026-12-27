# Approved release record

Use a project-relative release JSON for a revised Short when render and delivery need to select the same cut. Freeze it at low-resolution approval, before native scene rendering. Add the fingerprinted upload assets when they are ready.

| Field | Contents |
| --- | --- |
| `schemaVersion` and `revision` | Version `1` and a short lowercase ID such as `compact` |
| `approvedPreview` | Project-relative `path` and SHA-256 of the approved MP4. Its audio is the assembly source. |
| `timing` | Project-relative `path` and SHA-256 of the approved clock JSON. The clock supplies integer `frames`, `frameRate`, and `sampleRate`. |
| `native` | Native `width`, `height`, the verified `video` destination in `out/`, and the `verification` receipt path. |
| `upload` | `thumbnail` and `guide` each have a project-relative `path` and SHA-256. For `thumbnail.frame`, record the selected frame or the frame-picker fallback for a custom image. Add `extras` only when needed. Each extra has a `path` and SHA-256. |

Review any timed extras against this exact cut before fingerprinting. Check their cue times, scope and end against the approved frame clock. Keep the frame or artwork proof in the shotlist. The delivery hashes select the verified files, while the creative review establishes whether their contents match the cut.

For a remote stage that supports this record, copy it byte-for-byte into a synced directory such as `assets/release.json`. Copy the checked timing to its recorded project-relative path and stage the scene, fonts and renderer inputs. Keep the render input fingerprint checks and non-overlapping frame ranges from the remote workflow. Use the record as the timing and canvas source. Render picture-only work files to a separate path. For example, from an assembly project render stage with the usual browser and Three.js/Playwright options configured:

```powershell
node scenes/render.mjs --release assets/release.json --first-frame 0 --stop-frame 337 --out out/picture.mp4
```

Collect and verify the native ranges before assembly. In the approved assembly project, combine the collected range manifest with the approved release record:

```powershell
python -B tools/assemble_native.py review/native-compact-4k/ranges.json --release review/native-compact-4k/release.json
```

Assembly checks the approved preview hash, copies its audio, and records the revision and timing hash in the native verification receipt. Keep the existing range and input proofs for picture provenance. For a previously verified master adopted into this workflow, set `native.verificationSha256` to the historical receipt's SHA-256 after reviewing its completed proofs. A newly assembled release includes its timing identity in the receipt.

For a loose upload package, use the selected channel packager in the live MotionGraphics workspace with the approved release record.

The packager checks the verified master and approved audio identity, checks the selected cover and guide hashes, and uses just the listed extras. The existing explicit input commands still work for older projects and other workflows.
