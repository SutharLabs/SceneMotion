import { spawn } from 'node:child_process';
import { access, lstat, mkdtemp, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { openWorkspace, validateId, type SceneMotionWorkspace, type ProductionPlan } from './index';
import { cancelJob, getJob, listJobs, startJob, workerEnvironment, type JobRequest, type RuntimeStep } from './jobs';
import { fingerprintReview, getReviewState, recordApproval, revokeApproval, type ReviewGate } from './reviews';
import { confined, isWithin, jsonFile, mkdirSafe, noLinks, readBounded, relativeFile, sha256, writeJson, writeSafe } from './runtime-fs';
import { fontNotices } from './font-notices';
import { buildAudioMix } from './audio-mix';
import { PRODUCTION_QUALITY_REVIEW_PATH, SCRIPT_REVIEW_PATH, WORKFLOW_PATHS, productionQualityReviewTemplate, scriptReviewTemplate } from './workflow';
import { WORKFLOWS_PATH } from './workflows';
import { ASSEMBLY_ADAPTER, assemblyManifestSchema, assemblyReview, assemblySteps, executeAssemblyStep, isAssemblyPlan, scaffoldAssembly, validateAssemblyStep } from './assembly';

const ADAPTER = 'tile-explainer-hyperframes';
const HF_VERSION = '0.9.39';
const KIT = '.github/skills/explainer-kit/kit';
const steps: RuntimeStep[] = ['voiceover', 'build', 'check', 'snapshot', 'render', 'verify'];
const Gate = z.enum(['script-shotlist', 'audio', 'visual-delivery']);
const Manifest = z.object({ schemaVersion: z.literal(1), adapter: z.literal(ADAPTER), adapterVersion: z.literal(1), project: z.string(), sourceWorkspace: z.string(), planFingerprint: z.string(), audioMode: z.enum(['silent', 'voiceover']), materialized: z.array(z.object({ path: z.string(), sha256: z.string(), source: z.string() })), sourcePins: z.array(z.object({ path: z.string(), sha256: z.string() })), createdAt: z.string() }).strict();
const ProductionManifest = z.discriminatedUnion('adapter', [Manifest, assemblyManifestSchema]);
const Scene = z.object({ id: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/), tint: z.string().regex(/^#[0-9a-f]{6}$/i), glyphs: z.array(z.enum(['chart', 'clock', 'bulb', 'check', 'cross', 'gear', 'stack', 'arrow'])).max(3).optional(), title: z.string().max(200).optional(), num: z.string().max(4).optional(), exit: z.boolean().optional() }).strict();
const Voice = z.object({ name: z.string().max(64).regex(/^[a-z]{2}_[a-z0-9_]+$/), lang: z.enum(['a', 'b', 'h']), speed: z.number().min(0.5).max(1.5), pause: z.number().min(0).max(5).optional() }).strict();
const ClipId = z.string().max(64).regex(/^s[1-9][0-9]?[a-z0-9-]*$/);
const maxExplicitCues = 32;
const Cue = z.object({
  shot: ClipId,
  word: z.string().min(1).max(80).refine(word => !/[\x00-\x20<>\u2028\u2029]/.test(word)).nullable().optional(),
  nth: z.number().int().min(0).max(100).optional(),
  sound: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
  delay: z.number().min(-5).max(5).optional(),
  gain: z.number().min(0).max(1).optional()
}).strict().refine(cue => cue.nth === undefined || cue.nth === 0 || !!cue.word, 'An occurrence number requires a cue word.');
const ResolvedCues = z.array(z.object({
  file: z.string().regex(/^sfx\/[a-z][a-z0-9_-]{0,39}\.wav$/),
  time: z.number().min(0),
  gain: z.number().min(0).max(1)
}).strict()).max(maxExplicitCues + 11);
const ownedSounds = new Set(['whoosh', 'riser', 'impact', 'pop', 'tick', 'click', 'shimmer', 'sub_drop']);
const sfxTool = 'audio/sfx.py';
const Config = z.object({
  title: z.string().min(1).max(300), subtitle: z.string().max(300), outro: z.string().max(300),
  voice: Voice,
  format: z.object({ width: z.number().int().min(320).max(3840), height: z.number().int().min(180).max(3840), fps: z.number().int().min(1).max(60) }).strict(),
  pacing: z.object({
    leadIn: z.number().min(0).max(5), lineGap: z.number().min(0).max(5), chapterGap: z.number().min(0).max(5), tail: z.number().min(0).max(5),
    gapAfter: z.record(ClipId, z.number().min(0).max(60)).refine(gaps => Object.keys(gaps).length <= 99).optional()
  }).strict(),
  music: z.object({ bpm: z.number(), key: z.string(), gain: z.literal(0) }).strict(),
  scenes: z.array(Scene).min(1).max(12), automaticSfx: z.boolean().optional(), cues: z.array(Cue).max(maxExplicitCues),
  gsap: z.literal('assets/vendor/gsap.min.js'), styles: z.tuple([z.literal('assets/fonts.css')])
}).strict();
const Timings = z.object({ schemaVersion: z.literal(1), clips: z.array(z.object({ id: z.string().regex(/^s[1-9][0-9]?[a-z0-9-]*$/), duration: z.number().min(0.2).max(60) }).strict()).min(1).max(100) }).strict();
export interface RuntimeOptions { hyperframesPackage?: string; browser?: string; python?: string; ffmpeg?: string; ffprobe?: string }
interface ResolvedRuntime { hyperframesPackage: string; hyperframesEntry: string; fontModule: string; gsap: string; browser: string; python: string; ffmpeg: string; ffprobe: string }
export interface RuntimeReport { schemaVersion: 1; adapter: string; style: string; engine: string; ready: boolean; version: string; tools: Record<string, { available: boolean; path?: string; detail?: string }>; missing: string[]; steps: string[]; limitations: string[] }

async function regular(file: string): Promise<boolean> { try { return (await stat(file)).isFile(); } catch { return false; } }
async function executable(name: string, preferred?: string): Promise<string> {
  if (preferred) { const resolved = await realpath(preferred); if (!(await stat(resolved)).isFile()) throw new Error(`Not a file: ${preferred}`); return resolved; }
  const suffixes = process.platform === 'win32' ? ['.exe', ''] : [''];
  for (const directory of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) for (const suffix of suffixes) {
    const candidate = path.join(directory, name + suffix);
    if (await regular(candidate)) return realpath(candidate);
  }
  throw new Error(`${name} is unavailable. Install it or configure runtime.${name}.`);
}
async function findPackage(configured?: string): Promise<string> {
  const candidates: string[] = [];
  if (configured) candidates.push(configured);
  else {
    const cache = path.join(process.env.LOCALAPPDATA ?? path.join(homedir(), '.cache'), process.platform === 'win32' ? 'npm-cache' : 'npm', '_npx');
    const caches = [cache, path.join(homedir(), '.npm', '_npx')];
    for (const location of caches) try { for (const item of (await readdir(location)).sort()) candidates.push(path.join(location, item, 'node_modules', 'hyperframes')); } catch { /* A missing optional cache is ordinary. */ }
  }
  for (const candidate of candidates) try {
    const root = await realpath(candidate);
    const pkg = await jsonFile<{ name: string; version: string }>(path.join(root, 'package.json'));
    if (pkg.name === 'hyperframes' && pkg.version === HF_VERSION) return root;
  } catch { /* Try the next installed package. */ }
  throw new Error(`Install HyperFrames ${HF_VERSION} explicitly, then set runtime.hyperframesPackage to its package directory. No automatic download is performed.`);
}
async function findBrowser(configured?: string): Promise<string> {
  if (configured) { const candidate = await realpath(configured); if (await regular(candidate)) return candidate; throw new Error('Configured browser does not exist.'); }
  const base = path.join(homedir(), '.cache', 'hyperframes', 'chrome', 'chrome-headless-shell');
  try { for (const build of (await readdir(base)).sort().reverse()) {
    const directory = path.join(base, build);
    for (const arch of await readdir(directory)) {
      const candidate = path.join(directory, arch, process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell');
      if (await regular(candidate)) return realpath(candidate);
    }
  } } catch { /* Explain the missing prerequisite below. */ }
  throw new Error('A local Chrome headless shell is required. Set runtime.browser to an installed executable.');
}
async function resolve(workspace: SceneMotionWorkspace): Promise<ResolvedRuntime> {
  const options = workspace.runtimeOptions;
  const hyperframesPackage = await findPackage(options.hyperframesPackage ?? process.env.SCENE_MOTION_HYPERFRAMES);
  const hyperframesEntry = await confined(hyperframesPackage, 'bin/hyperframes.mjs');
  const fontName = (await readdir(path.join(hyperframesPackage, 'dist'))).find(name => /^fontData\.generated-.*\.js$/.test(name));
  if (!fontName) throw new Error('Installed HyperFrames lacks its embedded font data.');
  const fontModule = await confined(hyperframesPackage, `dist/${fontName}`);
  const gsap = await confined(hyperframesPackage, 'dist/vendor/npm/gsap@3.15.0/dist/gsap.min.js');
  const pythonDefault = path.join(workspace.sourceWorkspace, 'audio', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  return { hyperframesPackage, hyperframesEntry, fontModule, gsap,
    browser: await findBrowser(options.browser), python: await executable('python', options.python ?? (await regular(pythonDefault) ? pythonDefault : undefined)),
    ffmpeg: await executable('ffmpeg', options.ffmpeg), ffprobe: await executable('ffprobe', options.ffprobe) };
}
function escape(value: string): string { return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;'); }
function sourceFiles(plan: ProductionPlan): string[] {
  const files = [`${KIT}/assets/lib.js`, `${KIT}/assets/shared.css`, `${KIT}/tools/kit.py`, 'brand/default.json',
    '.github/copilot-instructions.md', WORKFLOW_PATHS.launcher, WORKFLOW_PATHS.shortsLayout, plan.style.card,
    ...plan.skills.filter(skill => skill.exists).map(skill => skill.path)];
  if (plan.namedWorkflow) {
    files.push(WORKFLOWS_PATH);
    for (const skill of plan.namedWorkflow.skills) {
      if (skill.exists) files.push(`.github/skills/${validateId(skill.id, 'workflow skill')}/SKILL.md`);
    }
  }
  if (plan.channel?.source === 'workspace') {
    files.push(`channels/${validateId(plan.channel.id, 'channel')}/channel.json`);
  }
  if (plan.channel?.rules?.exists) {
    files.push(`.github/skills/${validateId(plan.channel.rules.id, 'channel rules')}/SKILL.md`);
  }
  return [...new Set(files)].sort();
}
async function optionalFile(root: string, relative: string): Promise<string | undefined> {
  try { return await confined(root, relative); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
async function writeReviewTemplate(root: string, relative: string, content: string) {
  try { await writeSafe(root, relative, content, true); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
}
async function projectRoot(workspace: SceneMotionWorkspace, project: string): Promise<string> {
  validateId(project, 'project');
  const root = await realpath(workspace.projectsRoot);
  await noLinks(root);
  const target = await confined(root, project);
  if (isWithin(workspace.sourceWorkspace, target)) throw new Error('Runtime projects must be outside MotionGraphics.');
  return target;
}
const ProjectSummary = z.object({
  schemaVersion: z.literal(1), name: z.string(), topic: z.string().optional(),
  stage: z.enum(['planned', 'workflow-task']).optional(),
  style: z.object({ id: z.string() }).optional(), engine: z.string().optional(),
  format: z.union([z.string(), z.object({ aspect: z.string() })]).optional(),
  namedWorkflow: z.object({ id: z.string() }).optional(),
  workflow: z.object({ id: z.string().optional() }).optional()
});
async function describeProject(root: string, name: string) {
  const file = await optionalFile(root, 'scene-motion.plan.json') ?? await confined(root, 'scene-motion.workflow.json');
  const plan = ProjectSummary.parse(await jsonFile<unknown>(file));
  const task = plan.stage === 'workflow-task';
  const legacy = plan.stage === undefined && typeof plan.format === 'object';
  if (plan.name !== name || (task ? !plan.workflow?.id : (!plan.style || !plan.engine || !plan.format))) {
    throw new Error('The project folder does not contain a matching Scene Motion plan.');
  }
  return {
    name, topic: plan.topic ?? name, projectPath: root,
    kind: task ? 'workflow-task' as const : legacy ? 'legacy-studio' as const : 'production' as const,
    workflow: (task ? plan.workflow?.id : plan.namedWorkflow?.id) ?? null,
    style: task ? null : plan.style?.id ?? null, engine: task ? null : plan.engine ?? null,
    format: typeof plan.format === 'string' ? plan.format : plan.format?.aspect ?? null,
    scaffolded: !task && !legacy && await regular(path.join(root, '.scene-motion/project.json'))
  };
}
async function planAt(root: string): Promise<ProductionPlan> {
  const plan = await jsonFile<ProductionPlan>(await confined(root, 'scene-motion.plan.json'));
  if (plan?.schemaVersion !== 1 || plan.style?.id !== 'tile-explainer' || plan.engine !== 'hyperframes') throw new Error('This adapter supports tile-explainer on HyperFrames only.');
  if (typeof plan.format !== 'string' || typeof plan.style.card !== 'string' || typeof plan.style.sha256 !== 'string' || !Array.isArray(plan.skills)) {
    throw new Error('This project has incomplete planning metadata. Create a project with the current Studio or Scene Motion planner and carry over its authoring documents.');
  }
  return plan;
}
function requireKokoroChannel(plan: ProductionPlan) {
  const voice = plan.channel?.voice;
  for (const provider of [voice?.source, voice?.engine]) {
    if (provider != null && (typeof provider !== 'string' || provider.toLowerCase() !== 'kokoro')) {
      throw new Error('Managed voiceover supports local Kokoro. Follow the selected channel’s narration workflow for its configured provider, or scaffold in silent mode.');
    }
  }
}
async function manifestAt(root: string) { return Manifest.parse(await jsonFile(await confined(root, '.scene-motion/project.json'))); }
async function productionManifestAt(root: string) { return ProductionManifest.parse(await jsonFile(await confined(root, '.scene-motion/project.json'))); }
async function assemblyPython(workspace: SceneMotionWorkspace) {
  const installedPython = path.join(workspace.sourceWorkspace, 'audio/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  return executable('python', workspace.runtimeOptions.python ?? (await regular(installedPython) ? installedPython : undefined));
}
async function assemblyTools(workspace: SceneMotionWorkspace) {
  const options = workspace.runtimeOptions;
  const [ffmpeg, ffprobe, python] = await Promise.all([
    executable('ffmpeg', options.ffmpeg), executable('ffprobe', options.ffprobe),
    assemblyPython(workspace)
  ]);
  return { ffmpeg, ffprobe, python };
}
async function configAt(root: string) {
  const config = Config.parse(await jsonFile(await confined(root, 'explainer.json')));
  if (new Set(config.scenes.map(scene => scene.id)).size !== config.scenes.length) throw new Error('Scene identifiers must be unique.');
  // The source generator creates markup from these fields. Keep free text as
  // text, not executable HTML; actual scene code is separately fingerprinted.
  for (const text of [config.title, config.subtitle, config.outro, ...config.scenes.flatMap(scene => [scene.title ?? '', scene.num ?? ''])]) if (/[<>\u2028\u2029]/.test(text)) throw new Error('Production config text must not contain HTML markup or script line separators.');
  return config;
}
function scriptLines(script: string): Array<{ id: string; text: string }> {
  const lines: Array<{ id: string; text: string }> = [];
  for (const line of script.split(/\r?\n/).filter(line => line.trim() && !line.trimStart().startsWith('#'))) {
    const match = /^\[(s[1-9][0-9]?[a-z0-9-]*)\]\s+(.+)$/.exec(line.trim());
    if (!match) throw new Error('Each narration line must be [s1a] Text, with its scene prefix.');
    if (/[<>\u2028\u2029]/.test(match[2]!)) throw new Error('Narration must be plain text without script line separators.');
    lines.push({ id: match[1]!, text: match[2]! });
  }
  if (!lines.length || lines.length > 100 || new Set(lines.map(line => line.id)).size !== lines.length) throw new Error('Provide 1–100 uniquely identified script lines.');
  return lines;
}

async function resolvedEffects(root: string, config: z.infer<typeof Config>) {
  // Before managed SFX, the kit emitted cue metadata but the published mix
  // contained only narration. Keep that mix for projects without the controls.
  if (config.automaticSfx !== true && !config.cues.length) return [];
  const cues = ResolvedCues.parse(await jsonFile(await confined(root, 'assets/cues.json')));
  const automatic = config.automaticSfx === false ? 0 : config.scenes.length - 1;
  if (cues.length !== config.cues.length + automatic) throw new Error('The kit did not resolve every requested sound cue. Check shot IDs and word anchors in explainer.json.');
  return cues;
}
async function filesUnder(root: string, relative: string): Promise<string[]> {
  const output: string[] = [];
  try { await noLinks(path.join(root, relativeFile(relative))); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  async function walk(directory: string) {
    let entries; try { entries = await readdir(path.join(root, directory), { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    for (const item of entries) {
      const name = `${directory}/${item.name}`;
      if (item.isSymbolicLink()) throw new Error('Links are not supported in runtime assets.');
      const details = await lstat(path.join(root, name));
      if (details.isFile() && details.nlink > 1) throw new Error('Hard links are not supported in runtime assets.');
      if (item.isDirectory()) await walk(name); else if (item.isFile()) output.push(name);
      if (output.length > 256) throw new Error('Too many runtime inputs; limit this adapter to 256 files.');
    }
  }
  await walk(relative);
  return output.sort();
}
async function reviewAt(root: string, gate: ReviewGate) {
  const manifest = await productionManifestAt(root);
  if (manifest.adapter === ASSEMBLY_ADAPTER) return assemblyReview(root, manifest, gate);
  const config = await configAt(root);
  const files = ['docs/brief.md', 'docs/script.txt', 'docs/shotlist.md', 'explainer.json', 'scene-motion.plan.json'];
  if (manifest.audioMode === 'silent') files.push('scene-motion.timeline.json');
  else {
    if (!(await regular(path.join(root, SCRIPT_REVIEW_PATH)))) throw new Error(`SCRIPT_REVIEW_REQUIRED: Complete ${SCRIPT_REVIEW_PATH} with the Humanizer pass and fact-check of the final wording before script approval and voiceover.`);
    files.push(SCRIPT_REVIEW_PATH);
  }
  const scriptReview = await fingerprintReview(root, 'script-shotlist', files, { adapter: ADAPTER, version: 1, audioMode: manifest.audioMode, sourcePins: manifest.sourcePins });
  if (gate === 'script-shotlist') return getReviewState(root, scriptReview);
  if (manifest.audioMode === 'voiceover') {
    files.push(...await filesUnder(root, 'assets/vo'), 'assets/soundtrack.wav');
    if (config.automaticSfx === true || config.cues.length) {
      files.push('assets/cues.json', ...new Set((await resolvedEffects(root, config)).map(effect => `assets/${effect.file}`)));
    }
  }
  const audioReview = await fingerprintReview(root, 'audio', files, { previous: scriptReview.digest, audioMode: manifest.audioMode, voice: config.voice });
  if (gate === 'audio') return { ...await getReviewState(root, audioReview), required: manifest.audioMode === 'voiceover' };
  const proofs = [...await filesUnder(root, 'renders'), ...await filesUnder(root, 'snapshots')];
  if (!proofs.some(file => /\.(?:mp4|png|jpe?g)$/i.test(file))) throw new Error('Create snapshots or a draft render before the visual-delivery review.');
  files.push('index.html', ...await filesUnder(root, 'compositions'), ...await filesUnder(root, 'assets'), ...proofs);
  const qualityRecord = await optionalFile(root, PRODUCTION_QUALITY_REVIEW_PATH);
  if (!qualityRecord && manifest.sourcePins.some(pin => pin.path === WORKFLOW_PATHS.productionQuality)) {
    throw new Error(`PRODUCTION_QUALITY_REVIEW_REQUIRED: Restore ${PRODUCTION_QUALITY_REVIEW_PATH} before visual review.`);
  }
  if (qualityRecord) files.push(PRODUCTION_QUALITY_REVIEW_PATH);
  return getReviewState(root, await fingerprintReview(root, 'visual-delivery', [...new Set(files)], { previous: audioReview.digest, format: config.format }));
}
async function requireGate(root: string, gate: ReviewGate) {
  const state = await reviewAt(root, gate);
  if (state.status !== 'approved') throw new Error(`AWAITING_REVIEW: ${gate} is ${state.status}. Review the current inputs and approve their displayed digest through the local operator CLI or editor.`);
}

export class ProductionRuntime {
  constructor(public readonly workspace: SceneMotionWorkspace, private readonly workerPath?: string) {}
  async probe(style: 'tile-explainer' | 'cinematic-assembly' = 'tile-explainer'): Promise<RuntimeReport> {
    const tools: RuntimeReport['tools'] = { node: { available: true, path: process.execPath, detail: process.version } };
    const missing: string[] = [];
    const options = this.workspace.runtimeOptions;
    if (style === 'cinematic-assembly') {
      for (const name of ['ffmpeg', 'ffprobe', 'python'] as const) {
        try { tools[name] = { available: true, path: await (name === 'python' ? assemblyPython(this.workspace) : executable(name, options[name])) }; }
        catch (error) { tools[name] = { available: false, detail: (error as Error).message }; missing.push(name); }
      }
      const packager = '.github/skills/cinematic-assembly-short/scripts/package_upload.py';
      try { tools.packager = { available: true, path: await confined(this.workspace.sourceWorkspace, packager) }; }
      catch { tools.packager = { available: false, detail: 'Select the current full MotionGraphics library.' }; missing.push('packager'); }
      return { schemaVersion: 1, adapter: ASSEMBLY_ADAPTER, style, engine: 'remotion', ready: missing.length === 0, version: '1', tools, missing,
        steps: assemblySteps.map(item => item.id), limitations: ['This adapter checks, verifies and packages outputs from the approved local MotionGraphics renderer. Install and run the renderer through the authoring workflow.'] };
    }
    const checks: Array<[string, () => Promise<string>]> = [
      ['hyperframes', () => findPackage(options.hyperframesPackage ?? process.env.SCENE_MOTION_HYPERFRAMES)], ['browser', () => findBrowser(options.browser)],
      ['python', async () => { const candidate = path.join(this.workspace.sourceWorkspace, 'audio/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'); return executable('python', options.python ?? (await regular(candidate) ? candidate : undefined)); }],
      ['ffmpeg', () => executable('ffmpeg', options.ffmpeg)], ['ffprobe', () => executable('ffprobe', options.ffprobe)]
    ];
    for (const [name, check] of checks) try { tools[name] = { available: true, path: await check() }; } catch (error) { tools[name] = { available: false, detail: String((error as Error).message) }; missing.push(name); }
    return { schemaVersion: 1, adapter: ADAPTER, style: 'tile-explainer', engine: 'hyperframes', ready: missing.length === 0, version: HF_VERSION, tools, missing, steps, limitations: ['This probe is for Tile Explainer.', 'Voice synthesis uses existing local Kokoro resources; missing models fail offline.', 'Runtime installation and remote render-node setup are separate operations.'] };
  }
  async scaffold(project: string, options: { audioMode?: 'silent' | 'voiceover' | 'foley' } = {}) {
    const root = await projectRoot(this.workspace, project);
    if (await regular(path.join(root, '.scene-motion/project.json'))) throw new Error('Project already has a runtime manifest.');
    const summary = await describeProject(root, project);
    if (summary.kind === 'production' && isAssemblyPlan(summary.style, summary.engine, summary.workflow)) {
      if (options.audioMode && options.audioMode !== 'foley') throw new Error('Cinematic Assembly Short uses the approved preview Foley mix. Use Foley mode.');
      const assemblyPlan = await jsonFile<ProductionPlan>(await confined(root, 'scene-motion.plan.json'));
      return scaffoldAssembly(this.workspace, root, project, assemblyPlan);
    }
    const plan = await planAt(root);
    const audioMode = z.enum(['silent', 'voiceover']).parse(options.audioMode ?? 'voiceover');
    if (audioMode === 'voiceover') requireKokoroChannel(plan);
    const runtime = await resolve(this.workspace);
    const mappings = [[`${KIT}/assets/lib.js`, 'assets/lib.js'], [`${KIT}/assets/shared.css`, 'assets/shared.css']] as const;
    const materialized: z.infer<typeof Manifest>['materialized'] = [];
    const pins = [];
    const sources = [...new Set([...sourceFiles(plan), ...(audioMode === 'voiceover' ? ['audio/tts.py', 'audio/pyproject.toml', 'audio/uv.lock', WORKFLOW_PATHS.humanizer, WORKFLOW_PATHS.guidance] : [])])];
    if (audioMode === 'voiceover' && await optionalFile(this.workspace.sourceWorkspace, sfxTool)) sources.push(sfxTool);
    for (const source of sources) pins.push({ path: source, sha256: sha256(await readBounded(await confined(this.workspace.sourceWorkspace, source))) });
    for (const guide of [WORKFLOW_PATHS.productionQuality, WORKFLOW_PATHS.renderQuality]) {
      const file = await optionalFile(this.workspace.sourceWorkspace, guide);
      if (file) pins.push({ path: guide, sha256: sha256(await readBounded(file)) });
    }
    if (pins.find(pin => pin.path === plan.style.card)?.sha256 !== plan.style.sha256) throw new Error('Style card changed after planning. Create a fresh plan before scaffolding.');
    const brand = await jsonFile<{ voice?: { default?: string } }>(await confined(this.workspace.sourceWorkspace, 'brand/default.json'));
    const channelVoice = audioMode === 'voiceover' ? plan.channel?.voice : undefined;
    const voice = Voice.safeParse({
      name: channelVoice?.name ?? brand.voice?.default ?? 'af_heart',
      lang: channelVoice?.lang ?? 'a',
      speed: channelVoice?.speed ?? 1,
      ...(channelVoice?.pause !== undefined ? { pause: channelVoice.pause } : {})
    });
    if (!voice.success) throw new Error('The selected voice settings are outside this tile adapter’s local Kokoro contract: use a Kokoro voice ID, language a/b/h, speed 0.5–1.5 and sentence pause 0–5 seconds.');
    for (const [source, destination] of mappings) {
      const bytes = await readBounded(await confined(this.workspace.sourceWorkspace, source));
      await writeSafe(root, destination, bytes, true);
      materialized.push({ path: destination, source, sha256: sha256(bytes) });
    }
    const gsap = await readBounded(runtime.gsap);
    await writeSafe(root, 'assets/vendor/gsap.min.js', gsap, true);
    materialized.push({ path: 'assets/vendor/gsap.min.js', source: `hyperframes@${HF_VERSION}/vendor/gsap@3.15.0`, sha256: sha256(gsap) });
    const module = await import(pathToFileURL(runtime.fontModule).href) as { EMBEDDED_FONT_DATA: Map<string, string> };
    if (!(module.EMBEDDED_FONT_DATA instanceof Map)) throw new Error('Installed font data has an unsupported format.');
    let fontCss = '';
    for (const family of ['nunito', 'inter', 'jetbrains-mono']) for (const weight of family === 'jetbrains-mono' ? [400, 700] : [400, 700, 900]) {
      const value = module.EMBEDDED_FONT_DATA.get(`@fontsource/${family}:${weight}:normal`);
      if (!value || !value.startsWith('data:font/woff2;base64,')) throw new Error(`Local font data missing: ${family} ${weight}`);
      const bytes = Buffer.from(value.split(',')[1]!, 'base64');
      const destination = `assets/fonts/${family}-${weight}.woff2`;
      await writeSafe(root, destination, bytes, true);
      materialized.push({ path: destination, source: `hyperframes@${HF_VERSION}/@fontsource/${family}`, sha256: sha256(bytes) });
      const fontFamily = { nunito: 'Nunito', inter: 'Inter', 'jetbrains-mono': 'JetBrains Mono' }[family];
      fontCss += `@font-face{font-family:"${fontFamily}";font-style:normal;font-weight:${weight};font-display:block;src:url("assets/fonts/${family}-${weight}.woff2") format("woff2");}\n`;
    }
    await writeSafe(root, 'assets/fonts.css', fontCss, true);
    for (const [family, notice] of Object.entries(fontNotices)) await writeSafe(root, `assets/fonts/OFL-${family}.txt`, notice.text, true);
    await writeSafe(root, 'assets/fonts/NOTICE.txt', 'Nunito, Inter and JetBrains Mono: local HyperFrames embedded @fontsource data. Upstream notices are included beside the unmodified WOFF2 files.\n' + Object.values(fontNotices).map(notice => notice.source).join('\n') + '\n', true);
    for (const file of await filesUnder(root, 'assets')) if (!materialized.some(item => item.path === file)) {
      const family = /OFL-(.+)\.txt$/.exec(file)?.[1] as keyof typeof fontNotices | undefined;
      materialized.push({ path: file, source: family && fontNotices[family] ? fontNotices[family].source : 'Scene Motion adapter v1: generated font declarations/notices', sha256: sha256(await readBounded(await confined(root, file))) });
    }
    const ground = /--ground:\s*(#[0-9a-f]{6})/i.exec((await readBounded(path.join(root, 'assets/shared.css'))).toString('utf8'))?.[1];
    if (!ground) throw new Error('House stylesheet does not declare its ground token.');
    const config = { title: escape(plan.topic).slice(0, 250), subtitle: '', outro: '', voice: voice.data, format: { width: plan.width, height: plan.height, fps: plan.fps ?? 30 }, pacing: { leadIn: 0.2, lineGap: 0.2, chapterGap: 0.3, tail: 0.4 }, music: { bpm: 96, key: 'A', gain: 0 as const }, scenes: [{ id: 'intro', tint: ground, glyphs: ['chart', 'clock', 'bulb'] }], automaticSfx: audioMode === 'voiceover' && sources.includes(sfxTool), cues: [], gsap: 'assets/vendor/gsap.min.js', styles: ['assets/fonts.css'] };
    Config.parse(config);
    await writeJson(root, 'explainer.json', config, true);
    await writeJson(root, 'scene-motion.timeline.json', { schemaVersion: 1, clips: [{ id: 's1a', duration: 3 }] }, true);
    await writeSafe(root, 'docs/script.txt', '[s1a] Replace this line with your reviewed narration.\n', true);
    // New plans contain the review document. Older, unscaffolded plans receive
    // a pending template without replacing an existing author review.
    if (audioMode === 'voiceover') await writeReviewTemplate(root, SCRIPT_REVIEW_PATH, scriptReviewTemplate());
    if (pins.some(pin => pin.path === WORKFLOW_PATHS.productionQuality)) {
      await writeReviewTemplate(root, PRODUCTION_QUALITY_REVIEW_PATH, productionQualityReviewTemplate());
    }
    await writeJson(root, 'hyperframes.json', { paths: { blocks: 'compositions', components: 'compositions/components', assets: 'assets' }, media: { autoProxy: false } }, true);
    await mkdirSafe(path.join(root, 'compositions'));
    const credits = (await readBounded(await confined(root, 'CREDITS.md'))).toString('utf8');
    await writeSafe(root, 'CREDITS.md', credits + '\n## Local runtime materialization\n\nThe adapter has now materialized the files below. This is a local source-dependent project, not a cleared public content pack. GSAP is unmodified from the installed HyperFrames vendor bundle; preserve its header and review https://gsap.com/standard-license/ before redistribution. Full font notices are in assets/fonts/.\n\n| File | Source | SHA-256 |\n|---|---|---|\n' + materialized.map(item => `| ${item.path} | ${item.source} | ${item.sha256} |`).join('\n') + '\n');
    const manifest = Manifest.parse({ schemaVersion: 1, adapter: ADAPTER, adapterVersion: 1, project, sourceWorkspace: this.workspace.sourceWorkspace, planFingerprint: plan.fingerprint, audioMode, materialized, sourcePins: pins, createdAt: new Date().toISOString() });
    await writeJson(root, '.scene-motion/project.json', manifest, true);
    return { projectPath: root, manifest, next: 'Complete script, shotlist and explainer.json, then review the script-shotlist digest. Silent projects use scene-motion.timeline.json; narrated projects generate local voice first.' };
  }
  async projects() {
    let entries; try { entries = await readdir(this.workspace.projectsRoot, { withFileTypes: true }); } catch { return []; }
    const result = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name)) continue;
      try {
        const root = await projectRoot(this.workspace, entry.name);
        result.push(await describeProject(root, entry.name));
      } catch { /* Ignore other directories and invalid plan files in the output root. */ }
    }
    return result;
  }
  async review(project: string, gate: ReviewGate) { return reviewAt(await projectRoot(this.workspace, project), Gate.parse(gate)); }
  async approve(project: string, gate: ReviewGate, expectedDigest: string) {
    const root = await projectRoot(this.workspace, project);
    const review = await reviewAt(root, Gate.parse(gate));
    return recordApproval(root, review, expectedDigest);
  }
  async revoke(project: string, gate: ReviewGate) { await revokeApproval(await projectRoot(this.workspace, project), Gate.parse(gate)); }
  async status(project: string) {
    const root = await projectRoot(this.workspace, project);
    if (!await optionalFile(root, '.scene-motion/project.json')) {
      const plan = await describeProject(root, project);
      const managed = plan.kind === 'production' && ((plan.style === 'tile-explainer' && plan.engine === 'hyperframes') || isAssemblyPlan(plan.style, plan.engine, plan.workflow));
      const next = managed ? 'Use scaffold_project to materialize the runtime after selecting the audio mode.' :
        plan.kind === 'legacy-studio' ? 'Create a current Scene Motion plan and carry over the project authoring files.' :
          'Continue using the saved MotionGraphics workflow or production recipe.';
      return { project, projectPath: root, scaffolded: false, plan, manifest: null, next,
        gates: managed ? [{ gate: 'script-shotlist', status: 'pending', detail: 'Scaffold the project before computing a review digest.' }] : [],
        steps: [], outputs: await this.outputs(project) };
    }
    const manifest = await productionManifestAt(root);
    const gates = [];
    for (const gate of Gate.options) try { gates.push(await reviewAt(root, gate)); } catch (error) { gates.push({ gate, status: 'pending', detail: (error as Error).message }); }
    if (manifest.adapter === ASSEMBLY_ADAPTER) return { project, projectPath: root, scaffolded: true, manifest, gates, steps: assemblySteps, outputs: await this.outputs(project) };
    return { project, projectPath: root, scaffolded: true, manifest, gates, steps: steps.map(id => ({ id, requiredGates: id === 'voiceover' ? ['script-shotlist'] : id === 'verify' ? [] : ['script-shotlist', ...(manifest.audioMode === 'voiceover' ? ['audio'] : [])] })), outputs: await this.outputs(project) };
  }
  async outputs(project: string) {
    const root = await projectRoot(this.workspace, project);
    const files = [...await filesUnder(root, 'renders'), ...await filesUnder(root, 'snapshots')];
    const manifest = await optionalFile(root, '.scene-motion/project.json');
    if (manifest && (await productionManifestAt(root)).adapter === ASSEMBLY_ADAPTER) files.push(...await filesUnder(root, 'out'));
    return Promise.all(files.filter(file => /\.(?:mp4|png|jpe?g|json|zip)$/i.test(file)).map(async file => ({ path: path.join(root, file), relativePath: file, bytes: (await stat(await confined(root, file))).size })));
  }
  async start(project: string, step: RuntimeStep, options: { times?: number[]; quality?: 'draft' | 'delivery' } = {}) {
    if (!this.workerPath) throw new Error('The bundled worker path is missing. Rebuild or reinstall Scene Motion.');
    const root = await projectRoot(this.workspace, project);
    const manifest = await productionManifestAt(root);
    if (manifest.adapter === ASSEMBLY_ADAPTER) {
      await validateAssemblyStep(this.workspace, root, manifest, project, step, options);
      return startJob({ schemaVersion: 1, sourceWorkspace: this.workspace.sourceWorkspace, projectsRoot: this.workspace.projectsRoot, runtime: await assemblyTools(this.workspace), project, step }, this.workerPath);
    }
    await validateExecution(this.workspace, project, step, options.quality);
    const resolved = await resolve(this.workspace);
    const runtime = { hyperframesPackage: resolved.hyperframesPackage, browser: resolved.browser, python: resolved.python, ffmpeg: resolved.ffmpeg, ffprobe: resolved.ffprobe };
    return startJob({ schemaVersion: 1, sourceWorkspace: this.workspace.sourceWorkspace, projectsRoot: this.workspace.projectsRoot, runtime, project, step, ...options }, this.workerPath);
  }
  async jobs() { return listJobs(this.workspace.projectsRoot); }
  async job(id: string) { return getJob(this.workspace.projectsRoot, id); }
  async cancel(id: string) { return cancelJob(this.workspace.projectsRoot, id); }
}

async function validateExecution(workspace: SceneMotionWorkspace, project: string, step: RuntimeStep, quality?: string) {
  if (!steps.includes(step)) throw new Error('Unsupported runtime step.');
  const root = await projectRoot(workspace, project);
  const manifest = await manifestAt(root);
  const plan = await planAt(root);
  if (manifest.project !== project || manifest.sourceWorkspace !== workspace.sourceWorkspace || manifest.planFingerprint !== plan.fingerprint) throw new Error('Project runtime identity does not match its source plan.');
  for (const pin of manifest.sourcePins) if (sha256(await readBounded(await confined(workspace.sourceWorkspace, pin.path))) !== pin.sha256) throw new Error(`Source changed since scaffolding: ${pin.path}. Review and re-materialize before execution.`);
  const config = await configAt(root);
  for (const directory of ['assets', 'compositions', 'docs', '.hyperframes', 'renders', 'snapshots']) await filesUnder(root, directory);
  for (const relative of ['index.html', 'hyperframes.json']) {
    const file = path.join(root, relative);
    try { await noLinks(file); if ((await lstat(file)).nlink > 1) throw new Error(`Hard links are unsupported: ${relative}`); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  z.object({ paths: z.object({ blocks: z.literal('compositions'), components: z.literal('compositions/components'), assets: z.literal('assets') }).strict(), media: z.object({ autoProxy: z.literal(false) }).strict() }).strict().parse(await jsonFile(path.join(root, 'hyperframes.json')));
  const script = (await readBounded(await confined(root, 'docs/script.txt'), 256 * 1024)).toString('utf8');
  const lines = scriptLines(script);
  if (script.includes('Replace this line')) throw new Error('Write the actual script before running production steps.');
  if (lines.some(line => Number(/^s(\d+)/.exec(line.id)![1]) > config.scenes.length)) throw new Error('A narration prefix has no configured scene.');
  const clipIds = new Set(lines.map(line => line.id));
  for (const id of Object.keys(config.pacing.gapAfter ?? {})) {
    if (!clipIds.has(id) || id === lines.at(-1)!.id) throw new Error(`pacing.gapAfter must name a clip that has a following clip: ${id}.`);
  }
  if (manifest.audioMode === 'silent' && (config.cues.length || config.automaticSfx === true)) throw new Error('Explicit silent mode does not include sound effects.');
  for (const cue of config.cues) if (!clipIds.has(cue.shot)) throw new Error(`Sound cue names an unknown narration clip: ${cue.shot}.`);
  if (step !== 'verify') {
    await requireGate(root, 'script-shotlist');
    if (manifest.audioMode === 'voiceover' && step !== 'voiceover') await requireGate(root, 'audio');
    if (step === 'render' && quality === 'delivery') await requireGate(root, 'visual-delivery');
  }
  return { root, manifest, plan, config, lines };
}

export interface RuntimeJobContext { jobId: string; signal: AbortSignal; log: (line: string) => void; progress: (value: number) => void }
function processEnvironment(runtime: ResolvedRuntime, workspace: SceneMotionWorkspace, root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'LANG']) if (process.env[key]) env[key] = process.env[key];
  return { ...env, CI: '1', DO_NOT_TRACK: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1', HYPERFRAMES_NO_AUTO_INSTALL: '1', HYPERFRAMES_NO_TELEMETRY: '1', HYPERFRAMES_BROWSER_PATH: runtime.browser, HYPERFRAMES_FFMPEG_PATH: runtime.ffmpeg, HYPERFRAMES_FFPROBE_PATH: runtime.ffprobe, PRODUCER_PLAYER_READY_TIMEOUT_MS: '170000', SCENE_MOTION_PROJECT_ROOT: root, SCENE_MOTION_WORKSPACE: workspace.sourceWorkspace, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', PYTHONDONTWRITEBYTECODE: '1' };
}
async function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, context: RuntimeJobContext, timeout = 15 * 60_000, captureFrames = false): Promise<string> {
  if (context.signal.aborted) throw new Error('Job cancelled.');
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let text = ''; let cancelled = false; let timedOut = false; let escalation: ReturnType<typeof setTimeout> | undefined;
    const capture = (bytes: Buffer) => { const chunk = bytes.toString('utf8'); text = (text + chunk).slice(-128 * 1024); for (const line of chunk.split(/\r?\n/).filter(Boolean)) {
      context.log(line.slice(0, 2000));
      if (line.startsWith('@hf-progress ')) try { const value = JSON.parse(line.slice(13)) as { pct?: number }; if (typeof value.pct === 'number' && value.pct >= 0 && value.pct <= 100) context.progress(0.05 + value.pct * 0.009); } catch { /* A partial line is still captured in the bounded log. */ }
    } };
    let frames = '';
    let frameBytes = 0;
    child.stdout.on('data', (bytes: Buffer) => {
      if (!captureFrames) return capture(bytes);
      frameBytes += bytes.length;
      if (frameBytes <= 2 * 1024 * 1024) frames += bytes.toString('utf8');
    });
    child.stderr.on('data', capture);
    const terminate = () => {
      cancelled = true;
      if (!child.pid) return;
      if (process.platform === 'win32') {
        const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
        const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore' });
        killer.on('error', () => child.kill());
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); }
        if (!escalation) escalation = setTimeout(() => { if (child.exitCode === null && child.signalCode === null && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } } }, 5000);
      }
    };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, timeout);
    context.signal.addEventListener('abort', terminate, { once: true });
    child.once('error', error => { clearTimeout(timer); clearTimeout(escalation); context.signal.removeEventListener('abort', terminate); reject(error); });
    child.once('close', code => {
      clearTimeout(timer); clearTimeout(escalation); context.signal.removeEventListener('abort', terminate);
      if (timedOut) reject(new Error('Runtime step exceeded its time limit.'));
      else if (cancelled) reject(new Error('Job cancelled.'));
      else if (code !== 0) reject(new Error(`Runtime command failed (${code}). ${text.slice(-3000)}`));
      else if (frameBytes > 2 * 1024 * 1024) reject(new Error('Frame or packet metadata exceeds the assembly verification limit.'));
      else if (captureFrames && text.trim()) reject(new Error(`Could not read complete frame or packet metadata. ${text.slice(-1000)}`));
      else resolve(captureFrames ? frames : text);
    });
  });
}

async function effectInputs(
  workspace: SceneMotionWorkspace, root: string, manifest: z.infer<typeof Manifest>, cues: z.infer<typeof ResolvedCues>,
  python: string, env: NodeJS.ProcessEnv, context: RuntimeJobContext
) {
  const missing: string[] = [];
  for (const file of new Set(cues.map(cue => cue.file))) {
    if (await optionalFile(root, `assets/${file}`)) continue;
    if (!ownedSounds.has(path.posix.basename(file, '.wav'))) throw new Error(`Supply the local WAV for this cue: assets/${file}.`);
    missing.push(file);
  }
  if (missing.length) {
    const pin = manifest.sourcePins.find(source => source.path === sfxTool);
    if (!pin) throw new Error(`The first-party SFX helper is not pinned. Supply the local WAV for assets/${missing[0]} or start a new project with the full source library.`);
    const helper = await confined(workspace.sourceWorkspace, sfxTool);
    if (sha256(await readBounded(helper)) !== pin.sha256) throw new Error('The local SFX helper changed after scaffolding.');
    const workDirectory = path.join(root, '.scene-motion');
    await noLinks(workDirectory);
    const scratch = await mkdtemp(path.join(workDirectory, 'sfx-'));
    try {
      // Generate only sound effects. The source helper creates a music bed only if a tempo is supplied.
      await run(python, [helper, '--out', scratch], root, env, context, 60_000);
      for (const file of missing) {
        await writeSafe(root, `assets/${file}`, await readBounded(await confined(scratch, path.posix.basename(file))), true);
      }
    } finally {
      await noLinks(scratch);
      const canonical = await realpath(scratch);
      if (canonical === scratch && path.dirname(canonical) === workDirectory) await rm(canonical, { recursive: true, force: true });
    }
  }
  return Promise.all(cues.map(cue => confined(root, `assets/${cue.file}`)));
}

async function preventNetworkInputs(root: string) {
  for (const file of ['index.html', ...await filesUnder(root, 'compositions'), ...(await filesUnder(root, 'assets')).filter(file => /\.(?:js|mjs|css|html)$/i.test(file))]) {
    const text = (await readBounded(await confined(root, file))).toString('utf8');
    if (/(?:src|href)\s*=\s*["'](?:https?:|\/\/|file:)|@import\b|url\(\s*["']?https?:|\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/i.test(text)) throw new Error(`External or live resource reference is unsupported in ${file}. Materialize local resources before rendering.`);
  }
}
async function probeVideo(file: string, root: string, config: z.infer<typeof Config>, audioMode: 'silent' | 'voiceover', runtime: ResolvedRuntime, env: NodeJS.ProcessEnv, context: RuntimeJobContext) {
  const report = JSON.parse(await run(runtime.ffprobe, ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_frames,sample_rate,channels:format=duration,size', '-of', 'json', file], root, env, context, 60_000)) as { streams: Array<{ codec_type: string; width?: number; height?: number; r_frame_rate?: string; nb_read_frames?: string }>; format: { duration: string; size: string } };
  const timeline = JSON.parse((await readBounded(await confined(root, 'assets/timeline.js'))).toString('utf8').slice('window.TL='.length).replace(/;\s*$/, '')) as { total: number };
  const video = report.streams.find(stream => stream.codec_type === 'video');
  const audio = report.streams.some(stream => stream.codec_type === 'audio');
  const [numerator, denominator] = (video?.r_frame_rate ?? '').split('/').map(Number);
  const rate = numerator! / denominator!;
  if (!video || video.width !== config.format.width || video.height !== config.format.height || !Number.isFinite(rate) || Math.abs(rate - config.format.fps) > 0.001) throw new Error('Rendered video dimensions or frame rate do not match the project contract.');
  if (!Number.isFinite(timeline.total) || !Number.isFinite(Number(report.format.duration)) || Math.abs(Number(report.format.duration) - timeline.total) > Math.max(2 / config.format.fps, 0.15)) throw new Error('Rendered video duration does not match the actual project timeline.');
  if (!Number.isFinite(Number(video.nb_read_frames)) || Math.abs(Number(video.nb_read_frames) - Math.round(timeline.total * config.format.fps)) > 2) throw new Error('Rendered frame count does not match the project timeline.');
  if (audio !== (audioMode === 'voiceover')) throw new Error('Rendered audio presence does not match the explicit audio mode.');
  const decodeErrors = await run(runtime.ffmpeg, ['-v', 'error', '-i', file, '-map', '0:v:0', '-f', 'null', '-'], root, env, context, 120_000);
  if (decodeErrors.trim()) throw new Error(`Exported video failed full-frame decoding: ${decodeErrors.slice(-1000)}`);
  return { ...report, validation: { dimensions: true, fps: true, duration: true, frameCount: true, audioMode: true, decodedAllVideoFrames: true } };
}
export async function executeRuntimeJob(request: JobRequest, context: RuntimeJobContext): Promise<unknown> {
  const workspace = await openWorkspace({ workspace: request.sourceWorkspace, projectsRoot: request.projectsRoot, runtime: request.runtime });
  const project = await projectRoot(workspace, request.project);
  const production = await productionManifestAt(project);
  if (production.adapter === ASSEMBLY_ADAPTER) {
    const approved = await validateAssemblyStep(workspace, project, production, request.project, request.step, request);
    const tools = await assemblyTools(workspace);
    const env = { ...workerEnvironment(), PYTHONDONTWRITEBYTECODE: '1' };
    return executeAssemblyStep(project, workspace, request.project, production, approved, tools, (command, args, timeout, captureFrames) => run(command, args, project, env, context, timeout, captureFrames), context);
  }
  const { root, manifest, config, lines } = await validateExecution(workspace, request.project, request.step, request.quality);
  const runtime = await resolve(workspace);
  const env = processEnvironment(runtime, workspace, root);
  const helper = await confined(workspace.sourceWorkspace, `${KIT}/tools/kit.py`);
  const invoke = (args: string[], timeout?: number) => run(process.execPath, [runtime.hyperframesEntry, ...args], root, env, context, timeout);
  const kit = (args: string[]) => run(runtime.python, [helper, ...args], root, env, context, 60_000);
  context.progress(0.05);
  if (request.step === 'voiceover') {
    if (manifest.audioMode !== 'voiceover') throw new Error('This project explicitly uses silent/manual timing.');
    requireKokoroChannel(await planAt(root));
    // tts.py separates clips with blank lines; authoring accepts one tagged line
    // per row. Normalize only that delimiter so the two parsers agree on IDs.
    await writeSafe(root, '.scene-motion/narration-input.txt', lines.map(line => `[${line.id}] ${line.text}`).join('\n\n') + '\n');
    const pause = config.voice.pause === undefined ? [] : ['--pause', String(config.voice.pause)];
    await run(runtime.python, [await confined(workspace.sourceWorkspace, 'audio/tts.py'), path.join(root, '.scene-motion/narration-input.txt'), '--out', path.join(root, 'assets/vo'), '--voice', config.voice.name, '--lang', config.voice.lang, '--speed', String(config.voice.speed), ...pause, '--engine', 'kokoro', '--remote', 'off', '--words'], root, env, context);
    await kit(['timeline']);
    const vo = z.object({ clips: z.array(z.object({ id: z.string(), file: z.string(), start: z.number().min(0), duration: z.number().positive() })).min(1).max(100) })
      .parse(await jsonFile(await confined(root, 'assets/vo/vo_timed.json')));
    const timeline = JSON.parse((await readBounded(await confined(root, 'assets/timeline.js'))).toString('utf8').slice('window.TL='.length).replace(/;\s*$/, '')) as { total: number };
    const effects = await resolvedEffects(root, config);
    const mix = buildAudioMix(vo.clips, timeline.total, effects.map(effect => ({ start: effect.time, gain: effect.gain })));
    const args = ['-hide_banner', '-loglevel', 'warning', '-y'];
    const voiceFiles = await Promise.all(vo.clips.map(clip => confined(root, `assets/vo/${relativeFile(clip.file)}`)));
    const sfxFiles = await effectInputs(workspace, root, manifest, effects, runtime.python, env, context);
    for (const file of [...voiceFiles, ...sfxFiles]) args.push('-protocol_whitelist', 'file', '-f', 'wav', '-i', relativeFile(path.relative(root, file)));
    args.push('-filter_complex', mix.filterGraph, '-map', '[mix]', '-ar', String(mix.sampleRate), '-c:a', 'pcm_s16le', path.join(root, 'assets/soundtrack.wav'));
    await run(runtime.ffmpeg, args, root, env, context);
    const audioProbe = JSON.parse(await run(runtime.ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate,duration_ts,time_base', '-of', 'json', path.join(root, 'assets/soundtrack.wav')], root, env, context, 20_000)) as { streams: Array<{ sample_rate: string; duration_ts: number; time_base: string }> };
    const audio = audioProbe.streams[0];
    if (!audio || Number(audio.sample_rate) !== mix.sampleRate || audio.time_base !== `1/${mix.sampleRate}` || Number(audio.duration_ts) !== mix.expectedSamples) throw new Error('Mixed soundtrack sample count does not match the project timeline.');
    return { voiceover: path.join(root, 'assets/vo/vo.json'), soundtrack: path.join(root, 'assets/soundtrack.wav'), next: 'Review the actual audio and approve the current audio digest before building scenes.' };
  }
  if (request.step === 'build') {
    if (manifest.audioMode === 'silent') {
      const timings = Timings.parse(await jsonFile(await confined(root, 'scene-motion.timeline.json')));
      if (timings.clips.length !== lines.length) throw new Error('Manual timings must cover every script line exactly.');
      const clips = lines.map(line => { const timing = timings.clips.find(item => item.id === line.id); if (!timing) throw new Error(`Missing manual duration for ${line.id}.`); return { id: line.id, text: line.text, file: '', duration: timing.duration, words: [] }; });
      await writeJson(root, 'assets/vo/vo.json', { engine: 'none', timingSource: 'manual', clips, total: clips.reduce((total, clip) => total + clip.duration, 0) });
    }
    await kit(['timeline']);
    await kit(['scenes']);
    await kit(['timeline']);
    await preventNetworkInputs(root);
    return { index: path.join(root, 'index.html'), scenes: await filesUnder(root, 'compositions') };
  }
  await preventNetworkInputs(root);
  if (request.step === 'check') { await kit(['anchors']); return { log: (await invoke(['check', root, '--json', '--timeout', '170000', '--no-browser-gpu'])).slice(-12000) }; }
  if (request.step === 'snapshot') {
    const times = z.array(z.number().min(0).max(600)).min(1).max(12).parse(request.times ?? [0, 1, 2]);
    const output = path.join(root, 'snapshots', context.jobId);
    await mkdirSafe(path.dirname(output));
    await invoke(['snapshot', root, '--at', times.join(','), '--no-end', '--json', '--output', output, '--timeout', '170000', '--no-browser-gpu']);
    return { directory: output, files: await filesUnder(root, `snapshots/${context.jobId}`) };
  }
  if (request.step === 'render') {
    const output = path.join(root, 'renders', `${context.jobId}.mp4`);
    await mkdirSafe(path.dirname(output));
    await invoke(['render', root, '--output', output, '--quality', request.quality ?? 'draft', '--workers', '1', '--fps', String(config.format.fps), '--no-browser-gpu', '--player-ready-timeout', '170000']);
    const report = await probeVideo(output, root, config, manifest.audioMode, runtime, env, context);
    await writeJson(root, `renders/${context.jobId}.json`, report);
    return { output, probe: report };
  }
  const videos = (await filesUnder(root, 'renders')).filter(file => file.endsWith('.mp4'));
  if (!videos.length) throw new Error('There is no rendered MP4 to verify.');
  const reports = [];
  for (const file of videos.slice(-10)) reports.push({ file, probe: await probeVideo(await confined(root, file), root, config, manifest.audioMode, runtime, env, context) });
  return { reports };
}
