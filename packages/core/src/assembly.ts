import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, lstat, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { ProductionPlan, SceneMotionWorkspace } from './index';
import type { RuntimeJobContext, RuntimeStep } from './jobs';
import { fingerprintReview, getReviewState, type ReviewGate } from './reviews';
import { confined, jsonFile, mkdirSafe, readBounded, relativeFile, sha256, writeJson, writeSafe } from './runtime-fs';

export const ASSEMBLY_ADAPTER = 'cinematic-assembly-remotion';
const WORKFLOW = 'cinematic-assembly-short';
const SKILL = `.github/skills/${WORKFLOW}`;
const RELEASE = 'assembly.release.json';
const CUES = 'assembly.cues.json';
const PLAN = 'scene-motion.plan.json';
const VERIFY = 'out/verification.json';
const PACKAGER = `${SKILL}/scripts/package_upload.py`;
const sourceFiles = ['workflows/workflows.json', 'styles/cinematic-assembly.md', `${SKILL}/SKILL.md`, `${SKILL}/references/release-record.md`, PACKAGER];
const HEX = /^[a-f0-9]{64}$/;
const revision = z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const mediaRef = z.object({ path: z.string().max(240), sha256: z.string().regex(HEX) }).strict();
const releaseSchema = z.object({
  schemaVersion: z.literal(1), revision, approvedPreview: mediaRef, timing: mediaRef,
  native: z.object({ width: z.literal(2160), height: z.literal(3840), video: z.string().max(240), verification: z.string().max(240), verificationSha256: z.string().regex(HEX).optional() }).strict(),
  upload: z.object({ thumbnail: mediaRef.extend({ frame: z.number().int().nonnegative() }), guide: mediaRef, extras: z.array(mediaRef).max(16).optional() }).strict().optional()
}).strict();
const clockSchema = z.object({ frames: z.number().int().min(1).max(10800), frameRate: z.union([z.literal(30), z.literal(60)]), sampleRate: z.literal(48000) }).passthrough();
const cuesSchema = clockSchema.extend({
  schemaVersion: z.literal(1),
  events: z.array(z.object({ id: revision, frame: z.number().int().nonnegative(), sample: z.number().int().nonnegative().optional() }).passthrough()).min(1).max(2000)
}).superRefine((cues, context) => {
  const samplesPerFrame = cues.sampleRate / cues.frameRate;
  const ids = new Set<string>();
  for (const [index, event] of cues.events.entries()) {
    const start = event.frame * samplesPerFrame;
    if (ids.has(event.id) || event.frame >= cues.frames || (event.sample !== undefined && (event.sample < start || event.sample >= start + samplesPerFrame))) {
      context.addIssue({ code: 'custom', path: ['events', index], message: 'Use a unique cue ID and an in-cut frame with its matching sample position.' });
    }
    ids.add(event.id);
  }
});
const pinSchema = z.object({ path: z.string(), sha256: z.string().regex(HEX), source: z.string().optional() });
export const assemblyManifestSchema = z.object({
  schemaVersion: z.literal(1), adapter: z.literal(ASSEMBLY_ADAPTER), adapterVersion: z.literal(1), project: revision,
  sourceWorkspace: z.string(), planFingerprint: z.string(), planSha256: z.string().regex(HEX), audioMode: z.literal('foley'),
  materialized: z.array(pinSchema), sourcePins: z.array(pinSchema), createdAt: z.iso.datetime()
}).strict();
type AssemblyManifest = z.infer<typeof assemblyManifestSchema>;
type AssemblyStep = 'check' | 'verify' | 'package';
type AssemblyTools = { ffprobe: string; ffmpeg: string; python: string };
type Invoke = (command: string, args: string[], timeout?: number, captureFrames?: boolean) => Promise<string>;
type ReviewDigests = Array<{ gate: ReviewGate; digest: string }>;

export function isAssemblyPlan(style: string | null | undefined, engine: string | null | undefined, workflow: string | null | undefined) {
  return style === 'cinematic-assembly' && engine === 'remotion' && workflow === WORKFLOW;
}

export const assemblySteps: Array<{ id: AssemblyStep; requiredGates: ReviewGate[] }> = [
  { id: 'check', requiredGates: ['script-shotlist'] },
  { id: 'verify', requiredGates: ['script-shotlist', 'audio'] },
  { id: 'package', requiredGates: ['script-shotlist', 'audio', 'visual-delivery'] }
];

async function initialFile(root: string, relative: string, bytes: string) {
  try { await writeSafe(root, relative, bytes, true); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  return { path: relative, sha256: sha256(await readBounded(await confined(root, relative))), source: 'Scene Motion assembly handoff' };
}

export async function scaffoldAssembly(workspace: SceneMotionWorkspace, root: string, project: string, plan: ProductionPlan) {
  if (plan.name !== project || plan.sourceWorkspace !== workspace.sourceWorkspace || plan.format !== '9:16' || plan.exportWidth !== 2160 || plan.exportHeight !== 3840 || plan.namedWorkflow?.delivery?.voiceover !== 'none') {
    throw new Error('Create or refresh the Cinematic Assembly Short plan in Studio with its portrait 4K and Foley delivery defaults.');
  }
  if (plan.fps !== null && plan.fps !== 30 && plan.fps !== 60) throw new Error('Cinematic Assembly requires a 30 or 60 fps plan. Update the selected channel cadence and replan.');
  const sourcePins = await Promise.all(sourceFiles.map(async relative => ({ path: relative, sha256: sha256(await readBounded(await confined(workspace.sourceWorkspace, relative))) })));
  if (sourcePins[1]?.sha256 !== plan.style.sha256) throw new Error('The assembly style card changed since planning.');
  const planSha256 = sha256(await readBounded(await confined(root, PLAN)));
  const clock = { schemaVersion: 1, frames: 0, frameRate: plan.fps === 60 ? 60 : 30, sampleRate: 48000, events: [] };
  const release = {
    schemaVersion: 1, revision: 'assembly', approvedPreview: { path: 'review/approved-preview.mp4', sha256: '' }, timing: { path: CUES, sha256: '' },
    native: { width: 2160, height: 3840, video: 'out/assembly.mp4', verification: VERIFY }
  };
  const guide = `# Cinematic Assembly handoff\n\nRead the source Cinematic Assembly Short skill and finish the brief, shotlist and frame-indexed ${CUES}. Use the chosen 30 or 60 fps cadence and 48 kHz timing. Include the contact, progress, payoff and loop events and the audio sample positions. Review the visual shotlist before authoring dependent motion.\n\nUse the approved MotionGraphics Remotion or project renderer to produce the complete portrait preview with timed Foley. Save the preview, exact clock and their SHA-256 values in ${RELEASE}. Use the Scene Motion check step, then inspect and approve the actual preview and mix in the audio gate.\n\nRender the reviewed scene at native 2160 × 3840 in the authoring workflow. Preserve the approved preview audio payload and timing in the master. Set the native path and cover/guide fingerprints in ${RELEASE}. Run verify, review the 4K encode, cover and upload copy, then approve the visual-delivery digest and run package. Scene Motion writes the technical verification and ZIP locally.\n`;
  const materialized = await Promise.all([
    initialFile(root, CUES, JSON.stringify(clock, null, 2) + '\n'),
    initialFile(root, RELEASE, JSON.stringify(release, null, 2) + '\n'),
    initialFile(root, 'docs/assembly-handoff.md', guide)
  ]);
  const manifest = assemblyManifestSchema.parse({ schemaVersion: 1, adapter: ASSEMBLY_ADAPTER, adapterVersion: 1, project, sourceWorkspace: workspace.sourceWorkspace,
    planFingerprint: plan.fingerprint, planSha256, audioMode: 'foley', materialized, sourcePins, createdAt: new Date().toISOString() });
  await writeJson(root, '.scene-motion/project.json', manifest, true);
  return { projectPath: root, manifest, next: 'Open docs/assembly-handoff.md, set the assembly cues and review the visual shotlist.' };
}

// Video files can exceed the text review limit. Bind their streaming hashes into
// the gates while keeping the small, readable project files in the review list.
async function media(root: string, relative: string) {
  const file = await confined(root, relative);
  const before = await lstat(file);
  const limit = 2 * 1024 ** 3;
  if (!before.isFile() || before.nlink !== 1 || !before.size || before.size > limit) throw new Error(`Expected a single regular media file up to 2 GiB: ${relative}`);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const digest = createHash('sha256');
    let length = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      length += chunk.length;
      if (length > limit) throw new Error('Media grew beyond the assembly file limit.');
      digest.update(chunk);
    }
    const after = await handle.stat();
    const named = await lstat(await confined(root, relative));
    if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || after.nlink !== 1 || named.ino !== after.ino || named.dev !== after.dev || before.ino !== after.ino || before.dev !== after.dev) throw new Error(`Media changed during verification: ${relative}`);
    return { file, sha256: digest.digest('hex') };
  } finally { await handle.close(); }
}

async function checkedMedia(root: string, entry: z.infer<typeof mediaRef>) {
  const value = await media(root, entry.path);
  if (value.sha256 !== entry.sha256) throw new Error(`Release fingerprint mismatch: ${entry.path}`);
  return value;
}

async function readRelease(root: string) {
  const bytes = await readBounded(await confined(root, RELEASE));
  const release = releaseSchema.parse(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')));
  const verification = relativeFile(release.native.verification);
  if (!/^out\/[^/]+\.mp4$/i.test(relativeFile(release.native.video)) || !/\.mp4$/i.test(relativeFile(release.approvedPreview.path)) || !/\.json$/i.test(relativeFile(release.timing.path)) || !/\.json$/i.test(verification) || verification.toLowerCase().startsWith('.scene-motion/')) throw new Error('Use a project-relative preview MP4, clock and verification JSON, and direct native MP4 in out/.');
  if (release.native.verificationSha256 === undefined && [PLAN, RELEASE, CUES, relativeFile(release.timing.path)].some(file => samePath(file, verification))) throw new Error('Select a dedicated native verification receipt path.');
  const clockPath = await confined(root, release.timing.path);
  const clockBytes = await readBounded(clockPath);
  if (sha256(clockBytes) !== release.timing.sha256) throw new Error('The assembly clock changed. Update the release fingerprint and review the cut again.');
  const clock = clockSchema.parse(JSON.parse(clockBytes.toString('utf8').replace(/^\uFEFF/, '')));
  if (clock.frames > clock.frameRate * 180) throw new Error('The assembly clock exceeds three minutes.');
  const preview = await checkedMedia(root, release.approvedPreview);
  if (samePath(path.join(root, release.native.video), preview.file)) throw new Error('Preview and native master must be separate files.');
  return { release, clock, preview: preview.file, digest: sha256(bytes) };
}

function samePath(a: string, b: string) { return path.relative(path.resolve(a), path.resolve(b)) === ''; }

async function validatedUpload(root: string, release: z.infer<typeof releaseSchema>, frames: number) {
  const upload = release.upload;
  if (!upload || !/\.jpe?g$/i.test(relativeFile(upload.thumbnail.path)) || path.posix.basename(relativeFile(upload.guide.path)) !== 'YOUTUBE-UPLOAD.md' || upload.thumbnail.frame >= frames) throw new Error('Set the checked JPEG, cover frame and YOUTUBE-UPLOAD.md fingerprints in the release record.');
  if (upload.extras?.length) throw new Error('This three-file assembly ZIP accepts the master, cover and upload copy. Use the channel release packager for fingerprinted extras.');
  const cover = await checkedMedia(root, upload.thumbnail);
  const guide = await checkedMedia(root, upload.guide);
  const copy = (await readBounded(guide.file, 512 * 1024)).toString('utf8');
  if (!copy.trim()) throw new Error('Add copy-ready publishing text to YOUTUBE-UPLOAD.md.');
  return { cover, guide, upload };
}

export async function assemblyReview(root: string, manifest: AssemblyManifest, gate: ReviewGate) {
  const files = [PLAN, 'docs/brief.md', 'docs/shotlist.md', CUES];
  const cues = cuesSchema.parse(await jsonFile(await confined(root, CUES)));
  if (cues.frames > cues.frameRate * 180) throw new Error('Set the complete assembly shotlist and clock before approval.');
  const script = await fingerprintReview(root, 'script-shotlist', files, { adapter: ASSEMBLY_ADAPTER, pins: manifest.sourcePins });
  if (gate === 'script-shotlist') return getReviewState(root, script);
  const { release, clock } = await readRelease(root);
  if (clock.frames !== cues.frames || clock.frameRate !== cues.frameRate || clock.sampleRate !== cues.sampleRate) throw new Error('The release clock does not match the approved assembly cue sheet.');
  const audio = await fingerprintReview(root, 'audio', [...new Set([...files, release.timing.path])], { previous: script.digest, preview: release.approvedPreview, timing: release.timing, revision: release.revision });
  if (gate === 'audio') return { ...await getReviewState(root, audio), required: true };
  const proof = await verifiedMaster(root, release, clock);
  const { upload } = await validatedUpload(root, release, clock.frames);
  return getReviewState(root, await fingerprintReview(root, 'visual-delivery', [RELEASE, release.native.verification, upload.guide.path], { previous: audio.digest, master: proof.sha256, cover: upload.thumbnail }));
}

const proofSchema = z.object({
  output: z.string(), sha256: z.string().regex(HEX), fullDecode: z.literal(true), width: z.literal(2160), height: z.literal(3840),
  frames: z.number().int().positive(), frameRate: z.union([z.literal(30), z.literal(60)]),
  durationSeconds: z.union([z.number(), z.string().max(40).regex(/^\d+(?:\.\d+)?$/)]).transform(Number),
  audio: z.object({ matchesSource: z.literal(true), sourceSha256: z.string().regex(HEX), sampleRate: z.literal(48000) }).passthrough(),
  release: z.object({ revision, timingSha256: z.string().regex(HEX) }).strict().optional()
}).passthrough();
async function verifiedMaster(root: string, release: z.infer<typeof releaseSchema>, clock: z.infer<typeof clockSchema>) {
  const bytes = await readBounded(await confined(root, release.native.verification));
  const proof = proofSchema.parse(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')));
  const qualified = proof.release ? proof.release.revision === release.revision && proof.release.timingSha256 === release.timing.sha256 : release.native.verificationSha256 === sha256(bytes);
  if (!qualified || path.posix.basename(proof.output.replaceAll('\\', '/')) !== path.posix.basename(relativeFile(release.native.video)) || proof.frames !== clock.frames || proof.frameRate !== clock.frameRate || Math.abs(proof.durationSeconds - clock.frames / clock.frameRate) > 0.000001 || proof.audio.sourceSha256 !== release.approvedPreview.sha256 || proof.audio.sampleRate !== clock.sampleRate) throw new Error('The verification receipt does not match the approved assembly release.');
  const master = await media(root, release.native.video);
  if (master.sha256 !== proof.sha256) throw new Error('The verified native master changed. Verify the current release again.');
  return master;
}

async function approvedDigests(root: string, manifest: AssemblyManifest, gates: ReviewGate[]): Promise<ReviewDigests> {
  const digests: ReviewDigests = [];
  for (const gate of gates) {
    const review = await assemblyReview(root, manifest, gate);
    if (review.status !== 'approved') throw new Error(`AWAITING_REVIEW: ${gate} is ${review.status}. Read the current review and approve its digest through the operator CLI or editor.`);
    digests.push({ gate, digest: review.digest });
  }
  return digests;
}

export async function validateAssemblyStep(workspace: SceneMotionWorkspace, root: string, manifest: AssemblyManifest, project: string, step: RuntimeStep, options: { times?: number[]; quality?: string }) {
  const entry = assemblySteps.find(item => item.id === step);
  if (!entry || options.times || options.quality) throw new Error('Cinematic Assembly accepts check, verify and package without rendering options. Author and render the approved scene with the MotionGraphics renderer.');
  if (manifest.project !== project || manifest.sourceWorkspace !== workspace.sourceWorkspace || sha256(await readBounded(await confined(root, PLAN))) !== manifest.planSha256) throw new Error('The assembly runtime no longer matches its saved plan or source.');
  const expected = new Set(sourceFiles);
  if (manifest.sourcePins.length !== expected.size) throw new Error('Assembly source pins are incomplete.');
  for (const pin of manifest.sourcePins) {
    if (!expected.delete(pin.path) || sha256(await readBounded(await confined(workspace.sourceWorkspace, pin.path))) !== pin.sha256) throw new Error(`Assembly source changed since scaffolding: ${pin.path}`);
  }
  return { step: entry.id, approvals: await approvedDigests(root, manifest, entry.requiredGates) };
}

const probeSchema = z.object({ streams: z.array(z.object({ codec_type: z.string(), codec_name: z.string(), width: z.number().optional(), height: z.number().optional(), avg_frame_rate: z.string().optional(), r_frame_rate: z.string().optional(), nb_read_frames: z.string().optional(), sample_rate: z.string().optional(), channels: z.number().optional(), time_base: z.string().optional(), start_pts: z.number().optional(), duration_ts: z.number().optional() })) });
const inputArgs = ['-protocol_whitelist', 'file,pipe', '-enable_drefs', '0', '-f', 'mov', '-i'];
async function inspectVideo(file: string, clock: z.infer<typeof clockSchema>, tools: AssemblyTools, invoke: Invoke, native?: { width: number; height: number }) {
  const { streams } = probeSchema.parse(JSON.parse(await invoke(tools.ffprobe, ['-v', 'error', ...inputArgs, file, '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,sample_rate,channels,time_base,start_pts,duration_ts', '-of', 'json'], 30_000)));
  const videos = streams.filter(stream => stream.codec_type === 'video');
  const audios = streams.filter(stream => stream.codec_type === 'audio');
  const video = videos[0];
  const audio = audios[0];
  const timing = (stream: typeof audio) => {
    const parts = stream?.time_base?.match(/^(\d+)\/(\d+)$/);
    if (!parts || stream?.duration_ts === undefined || stream.start_pts === undefined) throw new Error('Video or audio timing metadata is missing.');
    const tick = Number(parts[1]) / Number(parts[2]);
    if (!Number.isFinite(tick) || tick <= 0) throw new Error('Malformed stream time base.');
    return { start: stream.start_pts * tick, duration: stream.duration_ts * tick, timeBase: parts };
  };
  const expectedDuration = clock.frames / clock.frameRate;
  if (videos.length !== 1 || audios.length !== 1 || !video?.width || !video.height || video.width * 16 !== video.height * 9 || video.codec_name !== 'h264' || video.avg_frame_rate !== `${clock.frameRate}/1` || video.r_frame_rate !== `${clock.frameRate}/1` || timing(video).start !== 0 || Math.abs(timing(video).duration - expectedDuration) > 0.000001) throw new Error('Expected a zero-origin CFR portrait H.264 preview or master matching the release clock.');
  if (native && (video.width !== native.width || video.height !== native.height)) throw new Error('The assembly master must be native 2160 × 3840.');
  if (!audio || audio.codec_name !== 'aac' || Number(audio.sample_rate) !== clock.sampleRate || Math.abs(timing(audio).duration - expectedDuration) > 0.000001 || timing(audio).start !== 0) throw new Error('Expected an aligned 48 kHz AAC Foley mix matching the approved clock.');
  const videoTimes = (await invoke(tools.ffprobe, ['-v', 'error', ...inputArgs, file, '-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp', '-of', 'csv=p=0'], 180_000, true)).trim().split(/\r?\n/).filter(Boolean);
  const { timeBase } = timing(video);
  const [tick, seconds] = [BigInt(timeBase[1]!), BigInt(timeBase[2]!)];
  if (videoTimes.length !== clock.frames || videoTimes.some((row, index) => {
    const timestamp = /^(-?\d+),?$/.exec(row)?.[1];
    return timestamp === undefined || BigInt(timestamp) * tick * BigInt(clock.frameRate) !== BigInt(index) * seconds;
  })) throw new Error('Decoded video timestamps do not match the exact frame grid.');
  await invoke(tools.ffmpeg, ['-nostdin', '-v', 'error', '-xerror', ...inputArgs, file, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-'], 180_000);
  const audioHash = (await invoke(tools.ffmpeg, ['-nostdin', '-v', 'error', ...inputArgs, file, '-map', '0:a:0', '-c', 'copy', '-f', 'hash', '-hash', 'sha256', '-'], 60_000)).trim().match(/^SHA256=([a-f0-9]{64})$/)?.[1];
  if (!audioHash) throw new Error('Could not hash the encoded Foley stream.');
  const packetTimes = (await invoke(tools.ffprobe, ['-v', 'error', ...inputArgs, file, '-select_streams', 'a:0', '-show_entries', 'packet=pts,dts,duration:packet_side_data=side_data_type,skip_samples,discard_padding,skip_reason,discard_reason', '-of', 'csv=p=0'], 60_000, true)).trim();
  if (!/^-?\d+,/.test(packetTimes)) throw new Error('Could not read the encoded Foley packet timing.');
  return { width: video.width, height: video.height, audioHash, audioTiming: sha256(timing(audio).timeBase[0] + '\n' + packetTimes.replaceAll('\r\n', '\n')), channels: audio.channels };
}

export async function executeAssemblyStep(root: string, workspace: SceneMotionWorkspace, project: string, manifest: AssemblyManifest, { step, approvals }: { step: AssemblyStep; approvals: ReviewDigests }, tools: AssemblyTools, invoke: Invoke, context: RuntimeJobContext) {
  const { release, clock, preview, digest } = await readRelease(root);
  const insistOnApprovedInputs = async () => {
    const current = await approvedDigests(root, manifest, approvals.map(approval => approval.gate));
    if (current.some((approval, index) => approval.digest !== approvals[index]?.digest) || (await readRelease(root)).digest !== digest) throw new Error('Release or approved inputs changed during the assembly job.');
    context.signal.throwIfAborted();
  };
  await insistOnApprovedInputs();
  const approved = await inspectVideo(preview, clock, tools, invoke);
  if (step === 'check') {
    await insistOnApprovedInputs();
    return { preview, frames: clock.frames, frameRate: clock.frameRate, audioSha256: approved.audioHash, fullDecode: true };
  }
  context.progress(0.45);
  const native = await media(root, release.native.video);
  const decoded = await inspectVideo(native.file, clock, tools, invoke, release.native);
  if (approved.audioHash !== decoded.audioHash || approved.channels !== decoded.channels || approved.audioTiming !== decoded.audioTiming) throw new Error('The native master must preserve the approved preview’s encoded Foley payload and packet timing.');
  if (step === 'package') {
    if ((await verifiedMaster(root, release, clock)).sha256 !== native.sha256) throw new Error('The master changed after the package job verified the media.');
    const { cover, guide, upload } = await validatedUpload(root, release, clock.frames);
    const stage = `.scene-motion/assembly-jobs/${context.jobId}`;
    await mkdirSafe(path.join(root, stage));
    const candidate = path.join(root, stage, 'upload.zip');
    const output = path.join(root, 'out', `${release.revision}-upload.zip`);
    const imageProbe = probeSchema.parse(JSON.parse(await invoke(tools.ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', 'mjpeg', '-i', cover.file, '-show_entries', 'stream=codec_type,codec_name,width,height', '-of', 'json'], 20000)));
    const image = imageProbe.streams[0];
    if (imageProbe.streams.length !== 1 || image?.codec_name !== 'mjpeg' || !image.width || !image.height || image.width * 16 !== image.height * 9) throw new Error('The reviewed cover must be a portrait 9:16 JPEG.');
    const helper = await readBounded(await confined(workspace.sourceWorkspace, PACKAGER), 16 * 1024);
    if (sha256(helper) !== manifest.sourcePins.find(pin => pin.path === PACKAGER)?.sha256) throw new Error('The assembly packager has changed since scaffolding.');
    const staged: string[] = [];
    try {
      const snapshot = async (file: string, hash: string) => {
        const to = `${stage}/${path.basename(file)}`;
        await copyFile(file, path.join(root, to), constants.COPYFILE_EXCL);
        staged.push(to);
        return (await checkedMedia(root, { path: to, sha256: hash })).file;
      };
      const stagedMaster = await snapshot(native.file, native.sha256);
      const stagedCover = await snapshot(cover.file, upload.thumbnail.sha256);
      const stagedGuide = await snapshot(guide.file, upload.guide.sha256);
      await invoke(tools.python, ['-I', '-B', '-c', helper.toString('utf8').replace(/^\uFEFF/, ''), '--video', stagedMaster, '--cover', stagedCover, '--upload', stagedGuide, '--output', candidate], 180_000);
      staged.push(`${stage}/upload.zip`);
      const zip = await media(root, `${stage}/upload.zip`);
      await mkdirSafe(path.dirname(output));
      await insistOnApprovedInputs();
      await link(zip.file, output);
      return { output, sha256: zip.sha256, verifiedMaster: native.sha256 };
    } finally {
      for (const file of staged) await unlink(await confined(root, file));
    }
  }
  const receipt = {
    schemaVersion: 1, project, revision: release.revision, relativeOutput: release.native.video, output: path.basename(native.file), sha256: native.sha256,
    timingSha256: release.timing.sha256, previewSha256: release.approvedPreview.sha256, fullDecode: true,
    width: decoded.width, height: decoded.height, frames: clock.frames, frameRate: clock.frameRate, durationSeconds: clock.frames / clock.frameRate,
    audio: { matchesSource: true, sourceSha256: release.approvedPreview.sha256, sampleRate: clock.sampleRate, sha256: decoded.audioHash, packetTimingSha256: decoded.audioTiming },
    release: { revision: release.revision, timingSha256: release.timing.sha256 }
  };
  await insistOnApprovedInputs();
  if ((await media(root, release.native.video)).sha256 !== native.sha256) throw new Error('The native master changed while verifying.');
  const receiptPath = release.native.verification;
  const existing = await confined(root, receiptPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (existing && (await jsonFile<Record<string, unknown>>(existing)).project !== project) {
    if ((await verifiedMaster(root, release, clock)).sha256 !== native.sha256) throw new Error('The source receipt does not match the master.');
  } else if (release.native.verificationSha256) {
    if (!existing || (await verifiedMaster(root, release, clock)).sha256 !== native.sha256) throw new Error('The historical receipt does not match the master.');
  } else {
    await writeJson(root, receiptPath, receipt, !existing);
  }
  return { ...receipt, output: native.file, receipt: path.join(root, receiptPath) };
}
