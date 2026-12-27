import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { RuntimeOptions } from './runtime';
import { ContentPackStore } from './packs';
import { HUMANIZER_SKILL, PRODUCTION_QUALITY_REVIEW_PATH, SCRIPT_REVIEW_PATH, WORKFLOW_PATHS, scriptWorkflow, endingPolicy, scriptReviewTemplate, productionQualityReviewTemplate, type ScriptWorkflow, type EndingPolicy } from './workflow';
import { ChannelProfileSchema, channelFormatKey, defaultChannelProfile, formatForChannelKey, type ChannelProfile, type ChannelFormatKey } from './channels';
import { WORKFLOWS_PATH, WorkflowsFileSchema, type WorkflowEntry, type WorkflowsFile } from './workflows';

export { ChannelProfileSchema, channelFormatKey, defaultChannelProfile } from './channels';
export type { ChannelProfile, ChannelFormatKey } from './channels';
export { WORKFLOWS_PATH, WorkflowDeliverySchema, WorkflowsFileSchema } from './workflows';
export type { WorkflowDelivery, WorkflowsFile } from './workflows';

export { HUMANIZER_SKILL, PRODUCTION_QUALITY_REVIEW_PATH, SCRIPT_REVIEW_PATH, WORKFLOW_PATHS, scriptWorkflow, endingPolicy, scriptReviewTemplate, productionQualityReviewTemplate } from './workflow';
export type { ScriptWorkflow, WorkflowResource, EndingPolicy } from './workflow';

export { ContentPackStore, buildStarterPack, buildRecipePack, inspectPackArchive } from './packs';
export { RecipeSchema, RecipeBriefSchema, renderRecipePreview, compareRecipes } from './recipes';
export type { Recipe, RecipeBrief, RecipeFormat } from './recipes';

export { ProductionRuntime, executeRuntimeJob } from './runtime';
export type { RuntimeOptions, RuntimeReport, RuntimeJobContext } from './runtime';
export { startJob, getJob, listJobs, cancelJob, runStoredJob, workerEnvironment } from './jobs';
export type { JobRequest, JobStatus, RuntimeStep } from './jobs';
export { isAssemblyPlan } from './assembly';
export { fingerprintReview, getReviewState, recordApproval, revokeApproval, ReviewError } from './reviews';
export type { ReviewGate, ReviewDigest, GateReview } from './reviews';
export { CONNECTION_HOSTS, ConnectionManager, ConnectionError, createConnectionDefinition } from './connections';
export type { ConnectionHost, ConnectionDefinition, ConnectionPlan } from './connections';
export { probeConnection } from './connection-probe';

export const VERSION = '0.1.0';
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const formats = ['16:9', '9:16', '1:1', '4:5'] as const;
const dimensions = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350] } as const;
const heldStyles = new Set(['body-journey-3d', 'body-xray-flat', 'true-crime-3d', 'funny-story-3d', 'stickman-survival', 'paper-history']);
const excludedStyles = new Set(['opuscar-look']);
const candidateStyles = new Set([
  '3d-cartoon-whatif', '3d-toy', 'earth-3d-explainer', 'papercut-explainer', 'studio-3d-explainer', 'tile-explainer', 'toon-dialogue',
  '3d-realistic-explainer', 'beat-synced-reel', 'cinematic-3d', 'cinematic-assembly', 'data-viz-maps', 'hand-painted-cartoon', 'kinetic-typography',
  'math-explainer', 'physics-3d', 'pixel-art-retro', 'product-promo', 'shader-transitions-vfx', 'shadow-puppet',
  'social-captions-shorts', 'stickman-explainer', 'whiteboard-sketch', 'documentary-story'
]);
// Infrastructure skills stay hidden in every mode. Private channel styles are
// derived from the source workspace's channel profiles (privateChannelStyles).
const infrastructureSkills = new Set(['remote-render']);
const maximumRead = 512 * 1024;

export class SceneMotionError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'SceneMotionError'; }
}
function fail(code: string, message: string): never { throw new SceneMotionError(code, message); }
export function validateId(value: string, label = 'id'): string {
  if (typeof value !== 'string' || value.length > 64 || !ID.test(value)) fail('INVALID_INPUT', `${label} must be a lowercase kebab-case name of at most 64 characters.`);
  return value;
}
function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function relativePath(value: string): string {
  const normalized = value.replaceAll('\\', '/');
  if (path.isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized) || normalized.split('/').some(p => p === '..' || p === '')) fail('UNSAFE_PATH', `Expected a bounded relative path: ${value}`);
  return normalized;
}
async function existingInside(root: string, relative: string): Promise<string> {
  const target = path.resolve(root, relativePath(relative));
  if (!inside(root, target)) fail('UNSAFE_PATH', 'Path leaves the selected workspace.');
  const canonical = await realpath(target);
  if (!inside(root, canonical)) fail('UNSAFE_PATH', `Symbolic link leaves the selected workspace: ${relative}`);
  return canonical;
}
async function boundedRead(file: string): Promise<string> {
  if ((await stat(file)).size > maximumRead) fail('FILE_TOO_LARGE', `File exceeds the ${maximumRead}-byte read limit: ${file}`);
  return readFile(file, 'utf8');
}
async function readInside(root: string, relative: string): Promise<string> { return boundedRead(await existingInside(root, relative)); }
async function existsInside(root: string, relative: string): Promise<boolean> {
  try { await existingInside(root, relative); return true; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
async function readJson(file: string): Promise<unknown> {
  try { return JSON.parse((await boundedRead(file)).replace(/^\uFEFF/, '')); }
  catch (error) { if (error instanceof SyntaxError) fail('INVALID_JSON', `Invalid JSON in ${file}: ${error.message}`); throw error; }
}
function hash(text: string): string { return createHash('sha256').update(text).digest('hex'); }

// The source contract is deliberately flat, and is not general YAML. Several
// authoritative cards contain unquoted ': ' and prose. Match style.ps1's grammar
// instead of silently interpreting dates, booleans, aliases or nested objects.
export function parseFrontMatter(markdown: string): Record<string, string | string[]> {
  // Some Windows source exports contain more than one carriage return before LF.
  const lines = markdown.replace(/^\uFEFF/, '').split(/\r*\n/);
  if (lines[0]?.trim() !== '---') fail('INVALID_CARD', 'Style card must start with front matter.');
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (end < 0 || end > 100) fail('INVALID_CARD', 'Style card front matter must close within 100 lines.');
  const result: Record<string, string | string[]> = Object.create(null);
  const listKeys = new Set(['skills', 'alt-skills', 'needs', 'formats']);
  for (const line of lines.slice(1, end)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!match) fail('INVALID_CARD', `Unsupported front matter line: ${line}`);
    const key = match[1]!;
    const value = match[2]!.trim();
    if (Object.hasOwn(result, key) || ['__proto__', 'constructor', 'prototype'].includes(key)) fail('INVALID_CARD', `Duplicate or unsafe front matter key: ${key}`);
    if (listKeys.has(key)) {
      if (!value.startsWith('[') || !/\]\s*(?:#.*)?$/.test(value)) fail('INVALID_CARD', `${key} must be a single-line bracket list.`);
      result[key] = value.slice(1, value.lastIndexOf(']')).split(',').map(item => item.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    } else { result[key] = value; }
  }
  return result;
}

export interface Disposition { tier: 'candidate' | 'private' | 'held' | 'excluded'; reason: string }
/** `privateStyles` are the source workspace's channel rules styles (see SceneMotionWorkspace). */
export function disposition(id: string, privateStyles: ReadonlySet<string> = new Set()): Disposition {
  if (privateStyles.has(id)) return { tier: 'private', reason: 'Personal channel identity. Available only in explicitly enabled local private mode.' };
  if (heldStyles.has(id)) return { tier: 'held', reason: 'Underlying faceless-kit redistribution permission is unresolved; withheld from this product.' };
  if (excludedStyles.has(id)) return { tier: 'excluded', reason: 'Reference-library permission does not cover product distribution; excluded.' };
  if (!candidateStyles.has(id)) return { tier: 'held', reason: 'New source style has no product disposition review. Add an explicit policy entry before exposing it.' };
  return { tier: 'candidate', reason: 'Metadata candidate only. Source assets and dependencies still require provenance and licence review before redistribution.' };
}
export interface SkillRef { id: string; path: string; exists: boolean }
export interface NeedRef { path: string; exists: boolean }
export interface Style {
  id: string; title: string; bestFor: string; engine: string; formats: string[]; licence: string;
  sourcePath: string; disposition: Disposition; alternateEngine?: string;
}
interface Card extends Style { ownSkills: string[]; altSkills: string[]; needsRaw: string[]; scaffold: string; setup: string; markdown: string; sha256: string }
export interface StyleDetail extends Style { selectedEngine: string; markdown: string; skills: SkillRef[]; workflow: ScriptWorkflow; needs: NeedRef[]; scaffold: string; setup: string; warnings: string[]; sha256: string }
export interface Engine { id: string; label: string; skills: string[]; templatePath: string; exists: boolean }
export interface WorkflowStep { id: string; instruction: string }
type WorkflowDefaults = Pick<WorkflowEntry, 'preferDefaultStyle' | 'delivery'>;
export interface WorkflowSummary extends WorkflowDefaults { id: string; title: string; summary: string; formats: string[]; defaultStyle: string | null; styles: string[]; skills: string[]; steps: string[]; scaffold: 'style' | 'folder' }
export interface WorkflowDetail extends Omit<WorkflowSummary, 'skills' | 'steps'> { skills: SkillRef[]; steps: WorkflowStep[]; sourcePath: string; warnings: string[] }
export type ChannelSource = 'user' | 'workspace';
export interface ChannelSummary {
  id: string; source: ChannelSource; path: string; valid: boolean; name?: string; style?: string; description?: string;
  defaultWorkflow?: string; defaultFormat?: ChannelFormatKey; formats?: ChannelFormatKey[]; problem?: string; overridesWorkspace?: boolean;
}
export interface ChannelDetail { id: string; source: ChannelSource; path: string; profile: ChannelProfile; rules: SkillRef | null; voiceSample: NeedRef | null; guidance?: NeedRef; warnings: string[] }
export interface ChannelSaveResult { id: string; source: 'user'; path: string; created: boolean; profile: ChannelProfile; warnings: string[] }
export interface ChannelCreateInput { id: string; name: string; style?: string; workflow?: string; defaultFormat?: ChannelFormatKey; description?: string }
export interface DoctorReport {
  version: string; sourceWorkspace: string; projectsRoot: string; channelsRoot: string; node: string; platform: string;
  counts: { total: number; visible: number; candidate: number; private: number; held: number; excluded: number; engines: number; workflows: number; channels: number };
  checks: Array<{ name: string; ok: boolean; detail: string }>; capabilities: string[]; limitations: string[];
}
export interface WorkspaceOptions { workspace?: string; projectsRoot?: string; packsRoot?: string; channelsRoot?: string; configPath?: string; skipCwdConfig?: boolean; isolatedConfig?: boolean; includePrivate?: boolean; runtime?: RuntimeOptions }
const RuntimeSchema = z.object({ hyperframesPackage: z.string().min(1).max(4096).optional(), browser: z.string().min(1).max(4096).optional(), python: z.string().min(1).max(4096).optional(), ffmpeg: z.string().min(1).max(4096).optional(), ffprobe: z.string().min(1).max(4096).optional() }).strict();
const ConfigSchema = z.object({ version: z.literal(1), sourceWorkspace: z.string().min(1).optional(), projectsRoot: z.string().min(1).optional(), packsRoot: z.string().min(1).optional(), channelsRoot: z.string().min(1).optional(), includePrivate: z.boolean().optional(), runtime: RuntimeSchema.optional() }).strict();
const optionalId = z.string().min(1).max(64).regex(ID).optional();
const ProjectSchema = z.object({ name: z.string().min(1).max(64).regex(ID), style: optionalId, format: z.enum(formats).optional(), topic: z.string().trim().min(1).max(2000).refine(value => !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value), 'Topic contains control characters.'), engine: optionalId, channel: optionalId, workflow: optionalId }).strict();
/** Style and format may be omitted when the selected channel or named workflow supplies them. */
export interface ProjectInput { name: string; style?: string; format?: string; topic: string; engine?: string; channel?: string; workflow?: string }
export interface PlanChannel {
  id: string; name: string; source: ChannelSource; profile: string;
  voice?: ChannelProfile['voice']; identity?: { name?: string; logo?: string; logoMark?: string; palette?: Record<string, string>; fonts?: Record<string, string>; ground?: string };
  rules: SkillRef | null;
  guidance?: NeedRef;
}
export interface PlanNamedWorkflow extends WorkflowDefaults { id: string; title: string; summary: string; source: string; skills: SkillRef[]; steps: WorkflowStep[] }
export interface ProductionPlan {
  schemaVersion: 1; productVersion: string; stage: 'planned'; name: string; topic: string;
  style: { id: string; title: string; card: string; sha256: string }; sourceWorkspace: string;
  engine: string; format: string; width: number; height: number; exportWidth: number | null; exportHeight: number | null;
  dimensionsSource: string; fps: number | null; localOnly: true;
  selection?: { style: 'explicit' | 'channel' | 'workflow'; format: 'explicit' | 'channel' | 'workflow' };
  channel?: PlanChannel; namedWorkflow?: PlanNamedWorkflow;
  skills: SkillRef[]; needs: NeedRef[]; licence: string; warnings: string[];
  workflow: ScriptWorkflow; ending: EndingPolicy;
  gates: Array<{ id: string; status: 'pending'; requirement: string }>;
  steps: Array<{ id: string; state: 'available' | 'requires-adapter' | 'requires-review'; instruction: string }>;
  sourceInstructions: { scaffold: string; setup: string; executable: false }; fingerprint: string;
}

export interface WorkflowTaskPlan {
  schemaVersion: 1;
  productVersion: string;
  stage: 'workflow-task';
  name: string;
  topic: string;
  sourceWorkspace: string;
  workflow: WorkflowDetail;
  channel?: Pick<PlanChannel, 'id' | 'name' | 'source' | 'profile' | 'rules' | 'guidance'>;
  format?: string;
  fingerprint: string;
}

export type ProjectPlan = ProductionPlan | WorkflowTaskPlan;

export async function configuration(options: WorkspaceOptions = {}, userHome = homedir(), workingDirectory = process.cwd()) {
  if (options.isolatedConfig) {
    if (options.configPath) fail('INVALID_INPUT', 'Isolated connections use explicit paths, without a configuration file.');
    return { config: undefined, configBase: workingDirectory };
  }
  const configPath = options.configPath ?? (process.env.SCENE_MOTION_CONFIG || undefined);
  const candidates = configPath
    ? [path.resolve(workingDirectory, configPath)]
    : options.skipCwdConfig || options.workspace || process.env.SCENE_MOTION_WORKSPACE
      ? []
      : [path.join(workingDirectory, 'scene-motion.config.json'), path.join(userHome, '.scene-motion', 'scene-motion.config.json')];
  for (const candidate of candidates) {
    try {
      return { config: ConfigSchema.parse(await readJson(candidate)), configBase: path.dirname(candidate) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || configPath) throw error;
    }
  }
  return { config: undefined, configBase: workingDirectory };
}

/** Local recipe packs do not require a connected MotionGraphics workspace. */
export async function openPackStore(options: WorkspaceOptions = {}): Promise<ContentPackStore> {
  const { config, configBase } = await configuration(options);
  const root = path.resolve(options.packsRoot ?? (options.isolatedConfig ? undefined : (process.env.SCENE_MOTION_PACKS || undefined)) ?? (config?.packsRoot ? path.resolve(configBase, config.packsRoot) : path.join(homedir(), '.scene-motion', 'packs')));
  const projectsRoot = path.resolve(options.projectsRoot ?? (options.isolatedConfig ? undefined : (process.env.SCENE_MOTION_PROJECTS || undefined)) ?? (config?.projectsRoot ? path.resolve(configBase, config.projectsRoot) : path.join(homedir(), 'SceneMotionProjects')));
  const source = options.workspace ?? (options.isolatedConfig ? undefined : (process.env.SCENE_MOTION_WORKSPACE || undefined)) ?? (config?.sourceWorkspace ? path.resolve(configBase, config.sourceWorkspace) : undefined);
  let protectedSource = source ? path.resolve(source) : undefined;
  if (protectedSource) try { protectedSource = await realpath(protectedSource); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (protectedSource && [root, projectsRoot].some(output => inside(protectedSource!, output) || inside(output, protectedSource!))) fail('UNSAFE_OUTPUT', 'Pack storage and recipe drafts must be outside and separate from the authoritative source workspace.');
  return new ContentPackStore({ root, projectsRoot });
}

export async function openWorkspace(options: WorkspaceOptions = {}): Promise<SceneMotionWorkspace> {
  const { config, configBase } = await configuration(options);
  const selectedSource = options.workspace ?? (options.isolatedConfig ? undefined : (process.env.SCENE_MOTION_WORKSPACE || undefined)) ?? (config?.sourceWorkspace ? path.resolve(configBase, config.sourceWorkspace) : undefined);
  if (!selectedSource) fail('WORKSPACE_REQUIRED', 'Select the MotionGraphics content workspace using --workspace, SCENE_MOTION_WORKSPACE, or scene-motion.config.json.');
  const source = await realpath(path.resolve(selectedSource));
  if (!(await stat(source)).isDirectory()) fail('INVALID_WORKSPACE', 'Content workspace must be a directory.');
  const projects = path.resolve(options.projectsRoot ?? (options.isolatedConfig ? undefined : (process.env.SCENE_MOTION_PROJECTS || undefined)) ?? (config?.projectsRoot ? path.resolve(configBase, config.projectsRoot) : path.join(homedir(), 'SceneMotionProjects')));
  if (inside(source, projects) || inside(projects, source)) fail('UNSAFE_OUTPUT', 'Choose a projects root outside and separate from the authoritative content workspace.');
  const configuredRuntime = RuntimeSchema.parse(options.runtime ?? config?.runtime ?? {});
  const runtime = Object.fromEntries(Object.entries(configuredRuntime).map(([key, value]) => [key, path.resolve(options.runtime ? process.cwd() : configBase, value)]));
  const channels = path.resolve(options.channelsRoot ?? (options.isolatedConfig ? undefined : (process.env.SCENE_MOTION_CHANNELS || undefined)) ?? (config?.channelsRoot ? path.resolve(configBase, config.channelsRoot) : defaultChannelsRoot()));
  const canonicalChannels = await canonicalTarget(channels);
  if ([channels, canonicalChannels].some(candidate => inside(source, candidate) || inside(candidate, source))) fail('UNSAFE_OUTPUT', 'Choose a channel profile store outside and separate from the authoritative content workspace.');
  return new SceneMotionWorkspace(source, projects, options.includePrivate ?? config?.includePrivate ?? false, runtime, channels);
}

/** The user-owned channel profile store; never inside the source workspace. */
export function defaultChannelsRoot(): string { return path.join(homedir(), '.scene-motion', 'channels'); }
// Resolve the nearest existing ancestor so a junction alias of the source cannot
// hide a not-yet-created store inside it.
async function canonicalTarget(target: string): Promise<string> {
  const remainder: string[] = [];
  let current = path.resolve(target);
  for (;;) {
    try { return path.join(await realpath(current), ...remainder.reverse()); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      remainder.push(path.basename(current));
      current = parent;
    }
  }
}
function unsafeKeys(value: unknown, depth = 0): boolean {
  if (depth > 32) return true;
  if (Array.isArray(value)) return value.some(item => unsafeKeys(item, depth + 1));
  if (value && typeof value === 'object') return Object.keys(value).some(key => ['__proto__', 'constructor', 'prototype'].includes(key) || unsafeKeys((value as Record<string, unknown>)[key], depth + 1));
  return false;
}
function skillRefPath(id: string): string { return `.github/skills/${id}/SKILL.md`; }

export class SceneMotionWorkspace {
  constructor(public readonly sourceWorkspace: string, public readonly projectsRoot: string, public readonly includePrivate = false, public readonly runtimeOptions: Readonly<RuntimeOptions> = {}, public readonly channelsRoot: string = defaultChannelsRoot()) {}
  private privateChannelStylesCache?: Promise<ReadonlyMap<string, string>>;
  /**
   * Maps each private channel style (the `rules` skill named by a source
   * workspace profile whose `private` is not false) to that profile's id.
   * Only the source's channels/ folder counts, never the user store. An
   * unreadable profile fails closed: its folder id is treated as private.
   */
  private privateChannelStyles(): Promise<ReadonlyMap<string, string>> {
    this.privateChannelStylesCache ??= (async () => {
      const styles = new Map<string, string>();
      for (const entry of await this.channelEntries(this.sourceWorkspace, 'workspace')) {
        if (!entry.valid || !entry.profile) { if (!styles.has(entry.id)) styles.set(entry.id, entry.id); continue; }
        const { rules, private: personal } = entry.profile;
        if (rules && personal !== false && !styles.has(rules)) styles.set(rules, entry.id);
      }
      return styles;
    })();
    return this.privateChannelStylesCache;
  }
  private async skillVisibility(): Promise<(id: string) => boolean> {
    const privateStyles = await this.privateChannelStyles();
    return id => privateStyles.has(id) ? this.includePrivate : !infrastructureSkills.has(id);
  }
  private async enginesData(): Promise<Record<string, { label: string; skills: string[] }>> {
    const json = JSON.parse(await readInside(this.sourceWorkspace, '.github/skills/video-launcher/engines.json')) as unknown;
    const entry = z.object({ label: z.string(), skills: z.array(z.string().regex(ID)) }).passthrough();
    return z.object({ engines: z.record(z.string().regex(ID), entry) }).passthrough().parse(json).engines;
  }
  async listEngines(): Promise<Engine[]> {
    return Promise.all(Object.entries(await this.enginesData()).map(async ([id, data]) => ({ id, label: data.label, skills: data.skills, templatePath: `engines/${id}`, exists: await existsInside(this.sourceWorkspace, `engines/${id}`) })));
  }
  private async cards(): Promise<Card[]> {
    const files = (await readdir(await existingInside(this.sourceWorkspace, 'styles'), { withFileTypes: true }))
      .filter(file => file.isFile() && file.name.endsWith('.md') && file.name !== 'README.md').map(file => `styles/${file.name}`);
    const skills = await readdir(await existingInside(this.sourceWorkspace, '.github/skills'), { withFileTypes: true });
    for (const skill of skills) {
      if (!skill.isDirectory() || !ID.test(skill.name)) continue;
      const cardPath = `.github/skills/${skill.name}/style.md`;
      if (await existsInside(this.sourceWorkspace, cardPath)) files.push(cardPath);
    }
    const engines = await this.enginesData();
    const privateStyles = new Set((await this.privateChannelStyles()).keys());
    const seen = new Set<string>();
    const cards: Card[] = [];
    for (const sourcePath of files.sort()) {
      const markdown = await readInside(this.sourceWorkspace, sourcePath);
      const raw = parseFrontMatter(markdown);
      const string = (key: string): string => { const value = raw[key]; if (typeof value !== 'string' || !value) fail('INVALID_CARD', `${sourcePath}: missing string ${key}`); return value; };
      const list = (key: string, optional = false): string[] => { const value = raw[key]; if (optional && value === undefined) return []; if (!Array.isArray(value)) fail('INVALID_CARD', `${sourcePath}: missing list ${key}`); return value; };
      const id = validateId(string('style'), 'style');
      if (seen.has(id)) fail('INVALID_CARD', `Duplicate style id: ${id}`);
      seen.add(id);
      if (sourcePath.startsWith('styles/') && path.posix.basename(sourcePath, '.md') !== id) fail('INVALID_CARD', `${sourcePath}: filename must match ${id}.`);
      const engine = validateId(string('engine'), 'engine');
      if (!Object.hasOwn(engines, engine)) fail('INVALID_CARD', `${id}: unknown engine ${engine}.`);
      const alternateEngine = typeof raw['alt-engine'] === 'string' && raw['alt-engine'] !== 'none' ? validateId(raw['alt-engine'], 'alternate engine') : undefined;
      if (alternateEngine && !Object.hasOwn(engines, alternateEngine)) fail('INVALID_CARD', `${id}: unknown alternate engine.`);
      const ownSkills = list('skills').map(id => validateId(id, 'skill'));
      const altSkills = list('alt-skills', !alternateEngine).map(id => validateId(id, 'skill'));
      const cardFormats = list('formats');
      if (!cardFormats.length || cardFormats.some(value => !formats.includes(value as typeof formats[number]))) fail('INVALID_CARD', `${id}: invalid formats.`);
      string('reference');
      cards.push({ id, title: string('title'), bestFor: string('best-for'), engine, formats: cardFormats, licence: string('licence'), sourcePath, disposition: disposition(id, privateStyles), alternateEngine, ownSkills, altSkills, needsRaw: list('needs').map(relativePath), scaffold: string('scaffold'), setup: string('setup'), markdown, sha256: hash(markdown) });
    }
    return cards.sort((a, b) => a.id.localeCompare(b.id));
  }
  private visible(card: Style): boolean { return card.disposition.tier === 'candidate' || (this.includePrivate && card.disposition.tier === 'private'); }
  private summary(card: Card): Style {
    return { id: card.id, title: card.title, bestFor: card.bestFor, engine: card.engine, formats: card.formats, licence: card.licence, sourcePath: card.sourcePath, disposition: card.disposition, ...(card.alternateEngine ? { alternateEngine: card.alternateEngine } : {}) };
  }
  async listStyles(filters: { engine?: string; format?: string; query?: string } = {}): Promise<Style[]> {
    if (filters.engine) validateId(filters.engine, 'engine');
    if (filters.format && !formats.includes(filters.format as typeof formats[number])) fail('INVALID_INPUT', 'Format must be 16:9, 9:16, 1:1 or 4:5.');
    if (filters.query && filters.query.length > 200) fail('INVALID_INPUT', 'Search query must be at most 200 characters.');
    const query = filters.query?.toLocaleLowerCase();
    return (await this.cards()).filter(card => this.visible(card) && (!filters.engine || card.engine === filters.engine || card.alternateEngine === filters.engine) && (!filters.format || card.formats.includes(filters.format)) && (!query || `${card.id} ${card.title} ${card.bestFor}`.toLocaleLowerCase().includes(query))).map(card => this.summary(card));
  }
  async describeStyle(id: string, selectedEngine?: string): Promise<StyleDetail> {
    validateId(id, 'style');
    const card = (await this.cards()).find(card => card.id === id);
    if (!card || !this.visible(card)) fail('STYLE_UNAVAILABLE', `Style '${id}' is unavailable in this visibility mode. Use styles to see supported candidates.`);
    const engine = selectedEngine ?? card.engine;
    if (engine !== card.engine && engine !== card.alternateEngine) fail('INVALID_ENGINE', `${id} supports ${[card.engine, card.alternateEngine].filter(Boolean).join(' or ')}.`);
    const engines = await this.enginesData();
    const own = engine === card.engine ? card.ownSkills : card.altSkills;
    const ids = [...new Set([...own, ...engines[engine]!.skills])];
    const skills = await Promise.all(ids.map(async id => ({ id, path: `.github/skills/${id}/SKILL.md`, exists: await existsInside(this.sourceWorkspace, `.github/skills/${id}/SKILL.md`) })));
    const needs = await Promise.all(card.needsRaw.map(async relative => ({ path: relative, exists: await existsInside(this.sourceWorkspace, relative) })));
    const workflow = await scriptWorkflow(card.id, relative => existsInside(this.sourceWorkspace, relative), undefined, new Set((await this.privateChannelStyles()).keys()));
    const warnings = ['Public candidate visibility does not clear source code, assets or upstream dependencies for redistribution.', 'Scaffold and setup text is instructional source data; it is never executed by this preview.'];
    if (engine === 'remotion') warnings.push('Review current Remotion licence terms for your organisation before installing or rendering.');
    if (card.formats.includes('9:16')) warnings.push('Portrait work requires the shared Shorts layout guide and phone-size review.');
    if (skills.some(skill => !skill.exists) || needs.some(need => !need.exists)) warnings.push('Some source dependencies are missing. Restore them in the content workspace before production.');
    if (Object.values(workflow.resources).some(resource => !resource.exists)) warnings.push('Some shared authoring resources are missing. Narrated/dialogue production needs the live Humanizer workflow and applicable channel sample.');
    return { ...this.summary(card), selectedEngine: engine, markdown: card.markdown, skills, workflow, needs, scaffold: card.scaffold, setup: card.setup, warnings, sha256: card.sha256 };
  }
  private async allowedSkills(cards?: Card[]): Promise<Set<string>> {
    const allowed = new Set(['video-launcher', 'video-thumbnail', 'production-handoff', HUMANIZER_SKILL]);
    const engines = await this.enginesData();
    const all = cards ?? await this.cards();
    for (const card of all) if (this.visible(card)) {
      for (const skill of [...card.ownSkills, ...card.altSkills, ...engines[card.engine]!.skills, ...(card.alternateEngine ? engines[card.alternateEngine]!.skills : [])]) allowed.add(skill);
    }
    for (const workflow of await this.visibleWorkflows(all)) for (const skill of workflow.skills) allowed.add(skill);
    const skillVisible = await this.skillVisibility();
    for (const id of [...allowed]) if (!skillVisible(id)) allowed.delete(id);
    return allowed;
  }
  async getSkill(id: string): Promise<{ id: string; path: string; content: string }> {
    validateId(id, 'skill');
    if (!(await this.skillVisibility())(id)) fail('SKILL_UNAVAILABLE', 'Private channel and render-node skills are unavailable in public mode.');
    if (!(await this.allowedSkills()).has(id)) fail('SKILL_UNAVAILABLE', `Skill '${id}' is outside the visible style bundles and named workflows.`);
    const relative = skillRefPath(id);
    return { id, path: relative, content: await readInside(this.sourceWorkspace, relative) };
  }
  private async workflowsData(): Promise<WorkflowsFile | undefined> {
    let file: string;
    try { file = await existingInside(this.sourceWorkspace, WORKFLOWS_PATH); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
    const parsed = WorkflowsFileSchema.safeParse(await readJson(file));
    if (!parsed.success) fail('INVALID_WORKFLOWS', `${WORKFLOWS_PATH}: ${parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`);
    return parsed.data;
  }
  // A workflow is visible when it lists no styles (tool workflows) or at least
  // one visible style. Hidden styles and blocked skills are never named.
  private async visibleWorkflows(cards?: Card[]): Promise<WorkflowSummary[]> {
    const file = await this.workflowsData();
    if (!file) return [];
    const visibleStyles = new Set((cards ?? await this.cards()).filter(card => this.visible(card)).map(card => card.id));
    const skillVisible = await this.skillVisibility();
    const result: WorkflowSummary[] = [];
    for (const [id, entry] of Object.entries(file.workflows).sort(([a], [b]) => a.localeCompare(b))) {
      const styles = entry.styles.filter(style => visibleStyles.has(style));
      if (entry.styles.length && !styles.length) continue;
      const defaultStyle = entry.defaultStyle === null || visibleStyles.has(entry.defaultStyle) ? entry.defaultStyle : styles[0] ?? null;
      result.push({ id, ...entry, defaultStyle, styles, skills: entry.skills.filter(skill => skillVisible(skill)), scaffold: entry.scaffold ?? 'style' });
    }
    return result;
  }
  async listWorkflows(filters: { format?: string; style?: string } = {}): Promise<WorkflowSummary[]> {
    if (filters.format && !formats.includes(filters.format as typeof formats[number])) fail('INVALID_INPUT', 'Format must be 16:9, 9:16, 1:1 or 4:5.');
    if (filters.style) validateId(filters.style, 'style');
    return (await this.visibleWorkflows()).filter(workflow => (!filters.format || workflow.formats.includes(filters.format)) && (!filters.style || !workflow.styles.length || workflow.styles.includes(filters.style)));
  }
  async describeWorkflow(id: string): Promise<WorkflowDetail> {
    validateId(id, 'workflow');
    const file = await this.workflowsData();
    const workflow = (await this.visibleWorkflows()).find(item => item.id === id);
    if (!file || !workflow) fail('WORKFLOW_UNAVAILABLE', `Workflow '${id}' is unavailable in this visibility mode. Use workflows to see the named workflows.`);
    const { skills: skillIds, steps: stepIds, ...summary } = workflow;
    const skills = await Promise.all(skillIds.map(async skill => ({ id: skill, path: skillRefPath(skill), exists: await existsInside(this.sourceWorkspace, skillRefPath(skill)) })));
    const steps = stepIds.map(step => ({ id: step, instruction: file.steps[step]! }));
    const warnings = ['Workflow steps are instructions for the assistant and user; Scene Motion never executes them. Review gates still apply.'];
    if (skills.some(skill => !skill.exists)) warnings.push('Some workflow skills are missing. Restore them in the content workspace before production.');
    if (workflow.scaffold === 'folder') warnings.push('This workflow can start as a task folder. Its skills and steps guide the work; the task has no renderer.');
    else if (!workflow.styles.length) warnings.push('This workflow lists no styles. Choose any visible style when planning a production from it.');
    return { ...summary, skills, steps, sourcePath: WORKFLOWS_PATH, warnings };
  }
  private async channelEntries(root: string, source: ChannelSource): Promise<Array<ChannelSummary & { profile?: ChannelProfile }>> {
    let canonicalRoot: string;
    let folder: string;
    try {
      canonicalRoot = source === 'user' ? await realpath(root) : this.sourceWorkspace;
      folder = source === 'user' ? canonicalRoot : await existingInside(this.sourceWorkspace, 'channels');
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    const intendedFolder = source === 'user' ? path.resolve(root) : path.join(canonicalRoot, 'channels');
    if (path.relative(intendedFolder, folder) !== '' || (source === 'user' && (inside(this.sourceWorkspace, folder) || inside(folder, this.sourceWorkspace)))) {
      fail('UNSAFE_PATH', 'The channel store must be a real directory in its intended location.');
    }
    const entries: Array<ChannelSummary & { profile?: ChannelProfile }> = [];
    for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      // Folders starting with '_' (templates) and links are never channels.
      if (!entry.isDirectory() || !ID.test(entry.name) || entry.name.length > 64) continue;
      const relative = source === 'user' ? `${entry.name}/channel.json` : `channels/${entry.name}/channel.json`;
      const target = path.join(canonicalRoot, relative);
      const shownPath = source === 'user' ? target : relative;
      const invalid = (problem: string) => entries.push({ id: entry.name, source, path: shownPath, valid: false, problem });
      try {
        const meta = await lstat(target);
        const file = await existingInside(canonicalRoot, relative);
        if (!meta.isFile() || meta.nlink !== 1 || path.relative(target, file) !== '') {
          invalid('A channel profile must be a regular, unlinked channel.json in its own folder.');
          continue;
        }
        const value = await readJson(file);
        if (unsafeKeys(value)) { invalid('Channel profiles contain unsafe keys or exceed the nesting limit.'); continue; }
        const parsed = ChannelProfileSchema.safeParse(value);
        if (!parsed.success) {
          invalid(parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join('.')}: ${issue.message}`).join(', ').slice(0, 480));
          continue;
        }
        if (parsed.data.id !== entry.name) { invalid(`Profile id '${parsed.data.id}' must match its folder name.`); continue; }
        const profile = parsed.data;
        entries.push({ id: profile.id, source, path: shownPath, valid: true, name: profile.name, style: profile.style, ...(profile.description ? { description: profile.description } : {}), ...(profile.defaultWorkflow ? { defaultWorkflow: profile.defaultWorkflow } : {}), ...(profile.defaultFormat ? { defaultFormat: profile.defaultFormat } : {}), formats: (['long', 'short'] as const).filter(key => profile.formats[key]), profile });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        if (error instanceof SceneMotionError) {
          const problem = error.code === 'INVALID_JSON' ? 'Channel profile is not valid JSON.' : error.code === 'UNSAFE_PATH' ? 'Channel profile points outside its store.' : error.message.slice(0, 480);
          invalid(problem);
          continue;
        }
        throw error;
      }
    }
    return entries;
  }
  // The user's own store always wins; source-workspace channels are personal
  // and are read only in explicitly enabled private mode.
  private async channelIndex(): Promise<Array<ChannelSummary & { profile?: ChannelProfile }>> {
    const user = await this.channelEntries(this.channelsRoot, 'user');
    const workspace = this.includePrivate ? await this.channelEntries(this.sourceWorkspace, 'workspace') : [];
    const userIds = new Set(user.map(channel => channel.id));
    return [...user.map(channel => this.includePrivate && workspace.some(item => item.id === channel.id) ? { ...channel, overridesWorkspace: true } : channel), ...workspace.filter(channel => !userIds.has(channel.id))].sort((a, b) => a.id.localeCompare(b.id));
  }
  async listChannels(): Promise<ChannelSummary[]> { return (await this.channelIndex()).map(({ profile: _profile, ...summary }) => summary); }
  private async channelResource(relative: string): Promise<NeedRef> {
    const target = path.resolve(this.sourceWorkspace, relative);
    try {
      const meta = await lstat(target);
      const canonical = await existingInside(this.sourceWorkspace, relative);
      return { path: relative, exists: meta.isFile() && meta.nlink === 1 && meta.size <= maximumRead && path.relative(target, canonical) === '' };
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') || (error instanceof SceneMotionError && error.code === 'UNSAFE_PATH')) return { path: relative, exists: false };
      throw error;
    }
  }
  private async channelVoiceSample(profile: ChannelProfile, warnings: string[]): Promise<NeedRef | null> {
    if (!profile.voiceSample) return null;
    if (!this.includePrivate) { warnings.push('The channel voice sample is personal source content and requires private mode.'); return null; }
    const relative = profile.voiceSample.replaceAll('\\', '/');
    // Accept only Markdown inside this channel's current or legacy sample home.
    // In particular, a user profile cannot point a planning agent at a project,
    // another channel, or a different path through an alias or junction.
    const allowedRoot = [`channels/${profile.id}/`, `.github/skills/${profile.id}/assets/`].find(root => relative.startsWith(root));
    const segments = allowedRoot ? relative.slice(allowedRoot.length).split('/') : [];
    const file = segments.at(-1);
    if (!file?.endsWith('.md') || segments.some(segment => !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(segment) || segment.endsWith('.'))) {
      warnings.push('The channel voice sample must be Markdown inside its own source profile folder or legacy skill assets.');
      return null;
    }
    const sample = await this.channelResource(relative);
    if (!sample.exists) { warnings.push('The channel voice sample is missing or is not a bounded, unlinked source file.'); return null; }
    return sample;
  }
  private async channelWarnings(profile: ChannelProfile): Promise<string[]> {
    const warnings: string[] = [];
    const cards = await this.cards();
    const style = cards.find(card => card.id === profile.style);
    if (!style || !this.visible(style)) warnings.push(`Default style '${profile.style}' is unavailable in this visibility mode; choose a style when planning.`);
    const workflows = new Set((await this.visibleWorkflows(cards)).map(workflow => workflow.id));
    const unknown = [...(profile.workflows ?? []), ...(profile.defaultWorkflow ? [profile.defaultWorkflow] : [])].filter(id => !workflows.has(id));
    if (unknown.length) warnings.push(`Workflows unavailable in this visibility mode: ${[...new Set(unknown)].join(', ')}.`);
    if (profile.defaultWorkflow && profile.workflows?.length && !profile.workflows.includes(profile.defaultWorkflow)) warnings.push('The default workflow is not in the channel workflow list.');
    if (profile.scaffold) warnings.push('The scaffold entry is reference text for the source workspace; Scene Motion never executes it.');
    return warnings;
  }
  async describeChannel(id: string): Promise<ChannelDetail> {
    validateId(id, 'channel');
    const entry = (await this.channelIndex()).find(channel => channel.id === id);
    if (!entry) fail('CHANNEL_UNAVAILABLE', `Channel '${id}' was not found in the channel store${this.includePrivate ? ' or the source workspace' : ''}. Use channels to list profiles.`);
    if (!entry.valid || !entry.profile) fail('INVALID_CHANNEL', `Channel '${id}' is invalid: ${entry.problem ?? 'unknown problem'}`);
    const profile = entry.profile;
    const warnings = await this.channelWarnings(profile);
    let rules: SkillRef | null = null;
    if (profile.rules) {
      const ownPrivateRules = entry.source === 'workspace' && profile.rules === entry.id && (await this.skillVisibility())(profile.rules);
      if (ownPrivateRules || (await this.allowedSkills()).has(profile.rules)) rules = { id: profile.rules, ...(await this.channelResource(skillRefPath(profile.rules))) };
      else warnings.push(`Rules skill '${profile.rules}' is unavailable in this visibility mode.`);
    }
    const voiceSample = await this.channelVoiceSample(profile, warnings);
    const guidance = entry.source === 'workspace' && profile.guidance ? await this.channelResource(profile.guidance.replaceAll('\\', '/')) : undefined;
    if (guidance && !guidance.exists) warnings.push(`Channel guidance '${guidance.path}' is missing or is not a bounded, unlinked source file.`);
    if (profile.identity?.logo) warnings.push('Logo paths are recorded only; Scene Motion does not copy channel images.');
    return { id, source: entry.source, path: entry.path, profile, rules, voiceSample, ...(guidance ? { guidance } : {}), warnings };
  }
  /** Validates and atomically writes a profile into the user store only. */
  async saveChannel(profile: unknown, options: { create?: boolean } = {}): Promise<ChannelSaveResult> {
    if (unsafeKeys(profile)) fail('INVALID_CHANNEL', 'Channel profiles cannot contain __proto__, constructor or prototype keys, or nest deeper than 32 levels.');
    const parsed = ChannelProfileSchema.safeParse(profile);
    if (!parsed.success) fail('INVALID_CHANNEL', parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join('.')}: ${issue.message}`).join(', ').slice(0, 480));
    const data = parsed.data;
    validateId(data.id, 'channel');
    const body = JSON.stringify(data, null, 2) + '\n';
    if (Buffer.byteLength(body) > maximumRead) fail('FILE_TOO_LARGE', `Channel profiles are limited to ${maximumRead} bytes.`);
    const warnings = await this.channelWarnings(data);
    await ensureOutputRoot(this.channelsRoot, this.sourceWorkspace);
    const folder = path.join(this.channelsRoot, data.id);
    try { await mkdir(folder); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    await assertOutputDirectory(folder, this.sourceWorkspace);
    const target = path.join(folder, 'channel.json');
    let existed = false;
    try {
      if (!(await lstat(target)).isFile()) fail('UNSAFE_OUTPUT', 'The channel profile path is not a regular file.');
      existed = true;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (existed && options.create) fail('CHANNEL_EXISTS', `Channel '${data.id}' already exists in the channel store. Use channel save to update it.`);
    if (options.create) await writeFile(target, body, { flag: 'wx', encoding: 'utf8' });
    else {
      const temporary = path.join(folder, `.channel.${randomUUID()}.tmp`);
      await writeFile(temporary, body, { flag: 'wx', encoding: 'utf8' });
      try { await rename(temporary, target); } catch (error) { await unlink(temporary).catch(() => undefined); throw error; }
    }
    return { id: data.id, source: 'user', path: target, created: !existed, profile: data, warnings };
  }
  /** Creates a neutral profile from brand defaults and an optional workflow. */
  async createChannel(input: ChannelCreateInput): Promise<ChannelSaveResult> {
    const validated = z.object({ id: z.string().max(64).regex(ID), name: z.string().trim().min(1).max(80), style: optionalId, workflow: optionalId, defaultFormat: z.enum(['long', 'short']).optional(), description: z.string().max(400).optional() }).strict().safeParse(input);
    if (!validated.success) fail('INVALID_INPUT', validated.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '));
    const data = validated.data;
    const workflow = data.workflow ? await this.describeWorkflow(data.workflow) : undefined;
    const style = data.style ?? workflow?.defaultStyle ?? undefined;
    if (!style) fail('INVALID_INPUT', 'Choose a style, or a workflow with a default style, for the new channel.');
    await this.describeStyle(style);
    const brand = await this.brandDefaults();
    const defaultFormat = data.defaultFormat ?? (workflow ? workflow.formats.map(channelFormatKey).find(key => key !== undefined) : undefined);
    return this.saveChannel(defaultChannelProfile({ id: data.id, name: data.name.trim(), style, workflow: data.workflow, defaultFormat, description: data.description, fps: brand.fps ?? undefined, long: brand.formats?.landscape, short: brand.formats?.vertical }), { create: true });
  }
  private async brandDefaults(): Promise<{ fps: number | null; formats?: Record<string, [number, number]> }> {
    const size = z.tuple([z.number().int().min(64).max(16384), z.number().int().min(64).max(16384)]);
    try {
      const brand = z.object({ fps: z.number().int().min(1).max(240).optional(), formats: z.record(z.string(), size).optional() }).passthrough().parse(JSON.parse(await readInside(this.sourceWorkspace, 'brand/default.json')));
      return { fps: brand.fps ?? null, formats: brand.formats };
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { fps: null }; throw error; }
  }
  async doctor(): Promise<DoctorReport> {
    const cards = await this.cards();
    const engines = await this.listEngines();
    const checks: DoctorReport['checks'] = [];
    for (const relative of ['.github/copilot-instructions.md', ...Object.values(WORKFLOW_PATHS), '.github/skills/video-launcher/templates/brief.md', '.github/skills/video-launcher/templates/shotlist.md', 'brand/default.json']) {
      checks.push({ name: relative, ok: await existsInside(this.sourceWorkspace, relative), detail: 'Authoritative source, read only.' });
    }
    checks.push({ name: 'engine templates', ok: engines.every(engine => engine.exists), detail: `${engines.filter(engine => engine.exists).length}/${engines.length} present; runtime dependencies are not probed.` });
    let workflows = 0;
    try {
      const present = await existsInside(this.sourceWorkspace, WORKFLOWS_PATH);
      workflows = (await this.visibleWorkflows(cards)).length;
      checks.push({ name: WORKFLOWS_PATH, ok: present, detail: present ? `${workflows} named workflows visible in this mode.` : 'Named workflow catalogue is missing; styles remain available.' });
    } catch (error) { checks.push({ name: WORKFLOWS_PATH, ok: false, detail: error instanceof Error ? error.message : String(error) }); }
    let channels = 0;
    try {
      const index = await this.channelIndex();
      channels = index.filter(channel => channel.valid).length;
      const invalid = index.length - channels;
      checks.push({ name: 'channel profiles', ok: invalid === 0, detail: `${channels} valid profile(s) in the user store${this.includePrivate ? ' and private source workspace' : ''}${invalid ? `; ${invalid} invalid` : ''}.` });
    } catch (error) { checks.push({ name: 'channel profiles', ok: false, detail: error instanceof Error ? error.message : String(error) }); }
    return { version: VERSION, sourceWorkspace: this.sourceWorkspace, projectsRoot: this.projectsRoot, channelsRoot: this.channelsRoot, node: process.version, platform: process.platform,
      counts: { total: cards.length, visible: cards.filter(card => this.visible(card)).length, candidate: cards.filter(card => card.disposition.tier === 'candidate').length, private: cards.filter(card => card.disposition.tier === 'private').length, held: cards.filter(card => card.disposition.tier === 'held').length, excluded: cards.filter(card => card.disposition.tier === 'excluded').length, engines: engines.length, workflows, channels }, checks,
      capabilities: ['source-backed catalogue', 'dependency resolution', 'named workflow catalogue', 'user channel profile store', 'production recipe planning', 'isolated review document creation', 'tile-explainer runtime adapter (use runtime probe)', 'cinematic assembly handoff', 'file-sensitive review gates', 'durable cancellable local jobs'],
      limitations: ['Scene Motion renders through the Tile Explainer HyperFrames adapter. Cinematic Assembly uses the approved MotionGraphics renderer and the Scene Motion delivery handoff.', 'Runtime installation and assistant configuration changes are separate operations.', 'Linux runtime parity and other engines require separate integration evidence.'] };
  }
  async planProject(input: ProjectInput): Promise<ProductionPlan> {
    const validated = ProjectSchema.safeParse(input);
    if (!validated.success) fail('INVALID_INPUT', validated.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '));
    const data = validated.data;
    const selectionWarnings: string[] = [];
    const channel = data.channel ? await this.describeChannel(data.channel) : undefined;
    let workflowId = data.workflow;
    if (!workflowId && channel) {
      const workflows = await this.visibleWorkflows();
      const preferred = channel.profile.defaultWorkflow;
      if (preferred) {
        if (workflows.some(workflow => workflow.id === preferred)) workflowId = preferred;
        else selectionWarnings.push(`The channel default workflow '${preferred}' is unavailable in this visibility mode and was not applied.`);
      } else {
        // Match the source's implicit Explainer Short route only for a channel
        // that supports it and whose requested/profile framing is compatible.
        const aspect = data.format ?? (channel.profile.defaultFormat && formatForChannelKey(channel.profile.defaultFormat));
        const sourceDefault = workflows.find(item => item.id === 'explainer-short' && item.scaffold === 'style' && item.formats.includes('9:16'));
        const listed = channel.profile.workflows;
        if (sourceDefault && channel.profile.formats.short && (!aspect || aspect === '9:16') && (!listed?.length || listed.includes(sourceDefault.id))) workflowId = sourceDefault.id;
      }
    }
    const workflow = workflowId ? await this.describeWorkflow(workflowId) : undefined;
    // Match MotionGraphics: explicit style, preferred workflow default, compatible
    // channel style, then the ordinary workflow default and channel fallback.
    let styleId = data.style;
    let styleOrigin: 'explicit' | 'channel' | 'workflow' = 'explicit';
    if (!styleId && workflow?.preferDefaultStyle && workflow.defaultStyle) { styleId = workflow.defaultStyle; styleOrigin = 'workflow'; }
    if (!styleId && channel) {
      const channelStyle = channel.profile.style;
      if (!workflow || !workflow.styles.length || workflow.styles.includes(channelStyle) || channel.profile.workflows?.includes(workflow.id)) { styleId = channelStyle; styleOrigin = 'channel'; }
    }
    if (!styleId && workflow?.defaultStyle) { styleId = workflow.defaultStyle; styleOrigin = 'workflow'; }
    if (!styleId && channel && workflow) {
      styleId = channel.profile.style;
      styleOrigin = 'channel';
      selectionWarnings.push(`The '${workflow.id}' workflow has no default style, so the channel style '${styleId}' is used.`);
    }
    if (!styleId) fail('INVALID_INPUT', workflow ? `Workflow '${workflow.id}' has no default style. Choose a style with --style.` : 'Choose a style, or a channel or named workflow that supplies one.');
    if (data.style && workflow?.styles.length && !workflow.styles.includes(data.style)) selectionWarnings.push(`Style '${data.style}' is outside the '${workflow.id}' workflow styles; the explicit choice is kept.`);
    if (channel && workflow && channel.profile.workflows?.length && !channel.profile.workflows.includes(workflow.id)) selectionWarnings.push(`Channel '${channel.id}' does not list the '${workflow.id}' workflow.`);
    const detail = await this.describeStyle(styleId, data.engine);
    let format = data.format as string | undefined;
    let formatOrigin: 'explicit' | 'channel' | 'workflow' = 'explicit';
    if (!format && channel?.profile.defaultFormat) {
      const channelFormat = formatForChannelKey(channel.profile.defaultFormat);
      if (!workflow || workflow.formats.includes(channelFormat)) { format = channelFormat; formatOrigin = 'channel'; }
    }
    if (!format && workflow) {
      format = workflow.formats.find(candidate => {
        const key = channelFormatKey(candidate);
        return detail.formats.includes(candidate) && (!channel || !key || Boolean(channel.profile.formats[key]));
      });
      if (format) formatOrigin = 'workflow';
    }
    if (!format) fail('INVALID_INPUT', 'Choose a format: 16:9, 9:16, 1:1 or 4:5.');
    if (!detail.formats.includes(format)) fail('INVALID_FORMAT', `${detail.id} supports ${detail.formats.join(', ')}, not ${format}.`);
    if (workflow && !workflow.formats.includes(format)) fail('INVALID_FORMAT', `The '${workflow.id}' workflow supports ${workflow.formats.join(', ')}, not ${format}.`);
    let [width, height]: [number, number] = [...dimensions[format as keyof typeof dimensions]];
    let exportWidth: number | null = null;
    let exportHeight: number | null = null;
    let dimensionsSource = 'built-in design fallback; export contract pending';
    const brand = await this.brandDefaults();
    let fps: number | null = brand.fps;
    const brandKey = { '16:9': 'landscape', '9:16': 'vertical', '1:1': 'square', '4:5': 'portrait45' }[format]!;
    const brandSize = brand.formats?.[brandKey];
    if (brandSize) { [width, height] = brandSize; dimensionsSource = 'brand/default.json#formats'; }
    const privateStyles = await this.privateChannelStyles();
    const privateChannel = privateStyles.get(detail.id);
    const profileFormats = channel
      ? { formats: channel.profile.formats, source: channel.source === 'user' ? `channel:${channel.id}` : channel.path }
      : privateChannel ? await this.privateStyleFormats(detail.id, privateChannel) : undefined;
    if (profileFormats) {
      const key = channelFormatKey(format);
      const selectedProfile = key ? profileFormats.formats[key] : undefined;
      if (key && !selectedProfile) fail('INVALID_PROFILE', `Channel profile has no defaults for ${format}.`);
      if (selectedProfile) {
        [width, height] = selectedProfile.design;
        [exportWidth, exportHeight] = selectedProfile.export;
        fps = selectedProfile.fps;
        dimensionsSource = `${profileFormats.source}#formats.${key}`;
      } else selectionWarnings.push('Channel profiles define long (16:9) and short (9:16) formats only; this format uses shared defaults.');
    }
    if (workflow?.delivery?.export) {
      [exportWidth, exportHeight] = workflow.delivery.export;
      const designSource = dimensionsSource.replace('; export contract pending', '');
      dimensionsSource = `${designSource} + ${workflow.sourcePath}#workflows.${workflow.id}.delivery.export`;
    }
    const noDefaultNarration = workflow?.delivery?.voiceover === 'none';
    const tileRuntime = detail.id === 'tile-explainer' && detail.selectedEngine === 'hyperframes';
    const assemblyHandoff = detail.id === 'cinematic-assembly' && detail.selectedEngine === 'remotion'
      && workflow?.id === 'cinematic-assembly-short' && format === '9:16';
    const channelWarnings: string[] = [];
    const workflowResources = channel?.voiceSample ? await scriptWorkflow(detail.id, relative => existsInside(this.sourceWorkspace, relative), channel.voiceSample.path, new Set(privateStyles.keys())) : detail.workflow;
    if (channel) channelWarnings.push(...channel.warnings.filter(warning => !warning.startsWith('Default style')));
    const warnings = [...detail.warnings, ...selectionWarnings, ...channelWarnings];
    if (!fps) warnings.push('Confirm fps from the selected channel or project contract; no recognised shared fps token was found.');
    if (!exportWidth) warnings.push('Design dimensions are inherited defaults. Confirm native export dimensions in the project contract.');
    if (detail.selectedEngine !== detail.engine) warnings.push('Alternate engine selected; source scaffold text describes the primary engine and requires a reviewed adapter.');
    const identity = channel?.profile.identity;
    const planChannel: PlanChannel | undefined = channel ? {
      id: channel.id, name: channel.profile.name, source: channel.source, profile: channel.source === 'user' ? `channel:${channel.id}` : channel.path,
      ...(channel.profile.voice ? { voice: channel.profile.voice } : {}),
      ...(identity ? { identity: { ...(identity.name ? { name: identity.name } : {}), ...(identity.logo ? { logo: identity.logo } : {}), ...(identity.logoMark ? { logoMark: identity.logoMark } : {}), ...(identity.palette ? { palette: identity.palette } : {}), ...(identity.fonts ? { fonts: identity.fonts } : {}), ...(identity.ground ? { ground: identity.ground } : {}) } } : {}),
      rules: channel.rules,
      ...(channel.guidance ? { guidance: channel.guidance } : {})
    } : undefined;
    const plan = { schemaVersion: 1 as const, productVersion: VERSION, stage: 'planned' as const, name: data.name, topic: data.topic,
      style: { id: detail.id, title: detail.title, card: detail.sourcePath, sha256: detail.sha256 }, sourceWorkspace: this.sourceWorkspace,
      engine: detail.selectedEngine, format, width, height, exportWidth, exportHeight, dimensionsSource, fps, localOnly: true as const,
      ...(channel || workflow ? { selection: { style: styleOrigin, format: formatOrigin } } : {}),
      ...(planChannel ? { channel: planChannel } : {}),
      ...(workflow ? { namedWorkflow: { id: workflow.id, title: workflow.title, summary: workflow.summary, source: workflow.sourcePath, skills: workflow.skills, steps: workflow.steps,
        ...(workflow.preferDefaultStyle !== undefined ? { preferDefaultStyle: workflow.preferDefaultStyle } : {}), ...(workflow.delivery ? { delivery: workflow.delivery } : {}) } } : {}),
      skills: detail.skills, workflow: workflowResources, ending: endingPolicy(format), needs: detail.needs, licence: detail.licence, warnings,
      gates: [
        { id: 'script-shotlist', status: 'pending' as const, requirement: noDefaultNarration
          ? 'Obtain user review of the visual shotlist, displayed copy and timed Foley plan before scene production. If narration is selected, complete Humanizer and final-wording fact checks before review.'
          : 'For narration/dialogue, complete Humanizer and final-wording fact checks in docs/script-review.md, then obtain user review of the script and visual shotlist before scene production.' },
        { id: 'audio', status: 'pending' as const, requirement: noDefaultNarration
          ? 'User reviews the actual local mix, Foley onset timing and picture/audio alignment.'
          : 'User reviews actual locally generated audio and its timing before animation.' },
        { id: 'visual-delivery', status: 'pending' as const, requirement: 'Review stills, moving bounds, phone proofs for portrait, and exported output before delivery.' }
      ],
      steps: [
        { id: 'brief', state: 'available' as const, instruction: 'Complete docs/brief.md; read the source rules and resolved style bundle.' },
        { id: 'research-script', state: 'available' as const, instruction: noDefaultNarration ? 'Research the topic and plan the visual beats, displayed copy and timed Foley in docs/shotlist.md with source links.' : 'Research the topic and write the script and docs/shotlist.md with source links.' },
        { id: 'humanize-script', state: 'available' as const, instruction: 'For narration/dialogue, load the live humanizer skill in file mode and the channel voice sample when present. Follow the house script-humanize guide; preserve tags, claims, anchors and character voice. Record tells, changed IDs and sections reviewed in docs/script-review.md.' },
        { id: 'fact-check-final-wording', state: 'available' as const, instruction: 'Fact-check the final humanized wording and calculations, recording sources and unresolved claims in docs/script-review.md before approval or voice. Repeat affected checks and re-voice after wording changes.' },
        { id: 'script-review', state: 'requires-review' as const, instruction: noDefaultNarration
          ? 'Obtain approval of the visual shotlist, displayed copy and Foley plan, plus the script if narration is selected. This plan records no approval.'
          : 'Obtain script and shotlist approval through the conversation; this plan records no approval.' },
        { id: 'runtime-scaffold', state: tileRuntime || assemblyHandoff ? 'available' as const : 'requires-adapter' as const, instruction: tileRuntime
          ? 'Probe installed prerequisites, then scaffold this plan through the tile-explainer adapter.'
          : assemblyHandoff
            ? 'Scaffold the managed assembly handoff. Author and render the assembly through the approved MotionGraphics workflow, then use Scene Motion to verify and package its reviewed outputs.'
            : 'This style needs a reviewed execution adapter.' },
        { id: 'audio-build-render', state: 'requires-review' as const, instruction: assemblyHandoff
          ? 'Review the complete preview with timed Foley. Use the approved MotionGraphics export and release record for verification and packaging.'
          : 'For the tile adapter, review script/shotlist, generate and review local audio (or explicitly choose silent timing), then build/check/snapshot/render through tracked jobs. Other styles require an adapter.' }
      ], sourceInstructions: { scaffold: detail.scaffold, setup: detail.setup, executable: false as const } };
    return { ...plan, fingerprint: hash(JSON.stringify(plan)) };
  }
  // Private channel styles read the source profile that names them; the legacy
  // skill-asset location remains for source workspaces that predate channels/<id>/.
  private async privateStyleFormats(id: string, channelId: string): Promise<{ formats: ChannelProfile['formats']; source: string }> {
    const size = z.tuple([z.number().int().min(64).max(16384), z.number().int().min(64).max(16384)]);
    const format = z.object({ design: size, export: size, fps: z.number().int().min(1).max(240) }).passthrough();
    for (const profilePath of [`channels/${channelId}/channel.json`, `.github/skills/${id}/assets/channel.json`]) {
      if (!(await existsInside(this.sourceWorkspace, profilePath))) continue;
      const profile = z.object({ formats: z.object({ long: format.optional(), short: format.optional() }).passthrough() }).passthrough().parse(await readJson(await existingInside(this.sourceWorkspace, profilePath)));
      return { formats: profile.formats, source: profilePath };
    }
    fail('INVALID_PROFILE', `Private channel style '${id}' has no channel profile in the source workspace.`);
  }
  async createProject(input: ProjectInput): Promise<{ projectPath: string; plan: ProductionPlan; files: string[] }> {
    const plan = await this.planProject(input);
    const result = await this.writeProject(plan.name, await this.documents(plan));
    return { ...result, plan };
  }

  /** Route named tool workflows before the style-dependent production planner. */
  async planRequest(input: ProjectInput): Promise<ProjectPlan> {
    const data = ProjectSchema.safeParse(input);
    if (!data.success) fail('INVALID_INPUT', data.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '));
    const request = data.data;
    if (!request.style && (request.workflow || request.channel)) {
      const channel = request.channel ? await this.describeChannel(request.channel) : undefined;
      const id = request.workflow ?? channel?.profile.defaultWorkflow;
      const selected = id ? (await this.visibleWorkflows()).find(item => item.id === id) : undefined;
      if (selected?.scaffold === 'folder') {
        if (request.engine) fail('INVALID_INPUT', 'Choose an explicit style to select a render engine.');
        const workflow = await this.describeWorkflow(selected.id);
        const preferred = channel?.profile.defaultFormat ? formatForChannelKey(channel.profile.defaultFormat) : undefined;
        const format = request.format ?? (preferred && workflow.formats.includes(preferred) ? preferred : workflow.formats[0]);
        if (format && !workflow.formats.includes(format)) fail('INVALID_FORMAT', `The '${workflow.id}' workflow supports ${workflow.formats.join(', ')}, not ${format}.`);
        const plan: Omit<WorkflowTaskPlan, 'fingerprint'> = {
          schemaVersion: 1, productVersion: VERSION, stage: 'workflow-task', name: request.name, topic: request.topic,
          sourceWorkspace: this.sourceWorkspace, workflow, format,
          ...(channel ? { channel: {
            id: channel.id, name: channel.profile.name, source: channel.source,
            profile: channel.source === 'user' ? `channel:${channel.id}` : channel.path, rules: channel.rules,
            ...(channel.guidance ? { guidance: channel.guidance } : {})
          } } : {})
        };
        return { ...plan, fingerprint: hash(JSON.stringify(plan)) };
      }
    }
    return this.planProject(request);
  }

  async createRequest(input: ProjectInput): Promise<{ projectPath: string; plan: ProjectPlan; files: string[] }> {
    const plan = await this.planRequest(input);
    const documents = plan.stage === 'workflow-task' ? this.workflowTaskDocuments(plan) : await this.documents(plan);
    return { ...await this.writeProject(plan.name, documents), plan };
  }

  private workflowTaskDocuments(plan: WorkflowTaskPlan): Record<string, string> {
    const line = (value: string) => value.replace(/\r?\n|\r/g, ' ');
    const skills = [...new Map([plan.channel?.rules, ...plan.workflow.skills].filter(skill => skill !== null && skill !== undefined).map(skill => [skill.id, skill])).values()];
    const checklist = plan.workflow.steps.map(step => `- [ ] **${step.id}** ${line(step.instruction)}`).join('\n');
    const files = skills.map(skill => `- \`${skill.path}\` (${skill.exists ? 'present' : 'missing'})`).join('\n');
    const channel = plan.channel ? `Channel: ${line(plan.channel.name)} (\`${plan.channel.id}\`).\n\n` : '';
    const guidance = plan.channel?.guidance?.exists ? `Read the channel instructions at \`${plan.channel.guidance.path}\` in the source workspace.\n\n` : '';
    return {
      'scene-motion.workflow.json': JSON.stringify(plan, null, 2) + '\n',
      'docs/workflow.md': `# ${line(plan.workflow.title)}\n\n${line(plan.topic)}\n\n${channel}${guidance}Format: ${plan.format ?? 'choose when needed'}.\n\n${line(plan.workflow.summary)}\n\nSource workspace: ${line(this.sourceWorkspace)}\n\nWorkflow source: \`${plan.workflow.sourcePath}\`\n\n## Skills to read\n\n${files || 'See the source workflow.'}\n\n## Checklist\n\n${checklist}\n\nThis folder starts with a pending checklist. Use the source skills and any required user decisions before taking action on footage or external material.\n`,
      'CREDITS.md': '# Credits and provenance\n\nRecord each source, licence, attribution and modification used for this task.\n',
      'AGENTS.md': '# Workflow task\n\nRead `docs/workflow.md` and its listed source skills. Use the checklist to record progress, and keep source credits and review evidence in this folder.\n'
    };
  }

  private async writeProject(name: string, documents: Record<string, string>): Promise<{ projectPath: string; files: string[] }> {
    await ensureOutputRoot(this.projectsRoot, this.sourceWorkspace);
    const destination = path.join(this.projectsRoot, name);
    // Exclusive mkdir provides a no-overwrite claim, including concurrent calls.
    // Recheck each parent before writing: no user-controlled scene code runs here.
    try { await mkdir(destination); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('PROJECT_EXISTS', `Project '${name}' already exists. Choose a new name; existing work is never overwritten.`);
      throw error;
    }
    await assertOutputDirectory(destination, this.sourceWorkspace);
    await mkdir(path.join(destination, 'docs'));
    for (const [relative, content] of Object.entries(documents)) {
      const target = path.join(destination, relative);
      await assertOutputDirectory(path.dirname(target), this.sourceWorkspace);
      await writeFile(target, content, { flag: 'wx', encoding: 'utf8' });
    }
    // Partial projects remain inspectable after an I/O error. Never recursively
    // delete a user output path to attempt an automatic rollback.
    return { projectPath: destination, files: Object.keys(documents) };
  }
  private async documents(plan: ProductionPlan): Promise<Record<string, string>> {
    const topic = plan.topic.replaceAll('\r', '').replaceAll('\n', ' ');
    const field = (value: string) => value.replaceAll('|', '\\|').replaceAll('\n', ' ');
    const briefTemplate = await readInside(this.sourceWorkspace, '.github/skills/video-launcher/templates/brief.md');
    const shotlist = await readInside(this.sourceWorkspace, '.github/skills/video-launcher/templates/shotlist.md');
    const delivery = plan.namedWorkflow?.delivery;
    const voiceover = delivery?.voiceover === 'none' ? 'None by default. Use timed Foley. Add narration only when selected in the approved brief.' : '';
    const runtimeScaffold = plan.steps.find(step => step.id === 'runtime-scaffold')?.instruction ?? '';
    const { productionQuality, renderQuality, ...scriptResources } = plan.workflow.resources;
    const qualitySection = productionQuality?.exists ? `## Production quality\n\nFor narrated multiscene work, detailed 3D explanations and quality rebuilds, read \`${productionQuality.path}\` at intake. Settle consequential choices before dependent work and record them in the brief. Map spoken beats to visible actions in the shotlist, then inspect representative native motion and encoded type before delivery. Record applicable evidence in \`${PRODUCTION_QUALITY_REVIEW_PATH}\` for the existing visual review. ${renderQuality?.exists ? `Use \`${renderQuality.path}\` for engine finishing. ` : ''}Keep technical verification distinct from visual acceptance.\n\n` : '';
    const workflow = `## Shared script preparation\n\nFor narrated/dialogue work: research/draft → Humanizer file-mode pass → fact-check final wording → user script/shotlist review → voice.\n\n${Object.entries(scriptResources).map(([name, resource]) => `- ${name}: \`${resource.path}\` (${resource.exists ? 'present' : 'missing'})`).join('\n')}\n\nRecord the sections reviewed, tells and changed line IDs, then final-wording claim evidence in \`${SCRIPT_REVIEW_PATH}\`. The source house guide wins over the synced skill. Preserve tags/order, anchors, claims/caveats, beginner definitions and character voice. Later wording changes repeat the affected passes and require re-voicing recorded lines. Silent projects do not need narration preparation.\n\n## Ending\n\n${plan.ending.instruction}\n\n`;
    const context = `# Production context\n\n| Field | Planned value |\n|---|---|\n| Topic | ${field(topic)} |\n| Project | ${plan.name} |\n| Style | ${plan.style.id} |\n${plan.channel ? `| Channel | ${field(plan.channel.name)} (${plan.channel.id}) |\n` : ''}${plan.namedWorkflow ? `| Named workflow | ${field(plan.namedWorkflow.title)} (${plan.namedWorkflow.id}) |\n` : ''}| Engine | ${plan.engine} |\n| Design dimensions | ${plan.width} × ${plan.height} (${plan.format}) |\n| Export dimensions | ${plan.exportWidth ? `${plan.exportWidth} × ${plan.exportHeight}` : 'Confirm in project contract'} |\n| Dimension defaults | ${field(plan.dimensionsSource)} |\n| FPS | ${plan.fps ?? 'Confirm in project contract'} |\n${voiceover ? `| Voiceover | ${voiceover} |\n` : ''}| Source workspace | ${field(this.sourceWorkspace)} |\n| Stage | Planning, shotlist and audio review pending |\n\nThe authoritative blank brief follows. Complete it using the context above and document approved changes to the project contract.\n\n`;
    const line = (value: string) => value.replaceAll('\r', '').replaceAll('\n', ' ');
    const channel = plan.channel;
    let channelSection = '';
    if (channel) {
      const identity = channel.identity;
      const voice = channel.voice;
      const notes: string[] = [];
      if (voice) {
        const details = [voice.name, voice.lang && `lang ${voice.lang}`,
          voice.speed !== undefined && `speed ${voice.speed}`, voice.pause !== undefined && `pause ${voice.pause}s`];
        notes.push(`- ${voiceover ? 'Voice option when narration is selected' : 'Voice'}: ${line(details.filter(Boolean).join(', '))}`);
      }
      if (identity?.name) notes.push(`- Identity: ${line(identity.name)}`);
      if (identity?.logo) notes.push(`- Logo path: ${line(identity.logo)}`);
      if (identity?.palette) notes.push(`- Palette: ${Object.entries(identity.palette).map(([key, value]) => `${line(key)} ${value}`).join(', ')}`);
      if (identity?.fonts) notes.push(`- Fonts: ${Object.entries(identity.fonts).map(([key, value]) => `${line(key)} ${line(value)}`).join(', ')}`);
      if (identity?.ground) notes.push(`- Profile ground: ${identity.ground} (for styles using the source grounds skill)`);
      if (channel.rules) notes.push(`- Channel rules: ${channel.rules.path} (${channel.rules.exists ? 'present' : 'missing'})`);
      if (channel.guidance?.exists) notes.push(`- Channel instructions: ${channel.guidance.path} (read in the source workspace before dependent work)`);
      const origin = channel.source === 'user' ? 'user channel store' : 'source workspace';
      channelSection = `## Channel profile\n\n${line(channel.name)} (${channel.id}, ${origin}): ${channel.profile}.\n\n${notes.join('\n')}\n\nKeep channel identity in this profile.\n\n`;
    }
    const namedSection = plan.namedWorkflow ? `## Named workflow: ${line(plan.namedWorkflow.title)}\n\n${line(plan.namedWorkflow.summary)} Source: \`${plan.namedWorkflow.source}\`.\n\n${delivery?.export ? `Workflow export: ${delivery.export[0]} × ${delivery.export[1]}.\n\n` : ''}${voiceover ? `Voiceover: ${voiceover}\n\n` : ''}Review gates apply to all of the workflow steps. Treat steps as instructions for the production team.\n\n${plan.namedWorkflow.steps.map((step, index) => `${index + 1}. ${step.id}: ${line(step.instruction)}`).join('\n')}\n\n${plan.namedWorkflow.skills.length ? `Workflow skills:\n\n${plan.namedWorkflow.skills.map(skill => `- ${skill.id}: \`${skill.path}\` (${skill.exists ? 'present' : 'missing'})`).join('\n')}\n\n` : ''}` : '';
    return {
      'scene-motion.plan.json': JSON.stringify(plan, null, 2) + '\n',
      'docs/brief.md': context + briefTemplate,
      'docs/shotlist.md': shotlist,
      [SCRIPT_REVIEW_PATH]: scriptReviewTemplate(),
      ...(productionQuality?.exists ? { [PRODUCTION_QUALITY_REVIEW_PATH]: productionQualityReviewTemplate() } : {}),
      'docs/production-recipe.md': `# ${plan.style.title}: production recipe\n\n${topic}\n\nThis project contains review documents. Engine scenes, audio and dependencies have not been created.\n\n## Source bundle\n\nRead the always-on rules at \`${this.sourceWorkspace}/.github/copilot-instructions.md\`, then \`${plan.style.card}\` relative to that source workspace.\n\n${plan.skills.map(skill => `- ${skill.id}: \`${skill.path}\` (${skill.exists ? 'present' : 'missing'})`).join('\n')}\n\n${channelSection}${namedSection}${qualitySection}${workflow}${plan.format === '9:16' ? 'Read `.github/skills/video-launcher/references/shorts-layout.md` in the source workspace before staging. Check full motion bounds and phone-size readability.\n\n' : ''}## Review gates\n\n${plan.gates.map(gate => `- ${gate.id}: pending. ${gate.requirement}`).join('\n')}\n\n## Source instructions (reference only)\n\nThese are reference text and are never evaluated as shell commands.\n\nScaffold: ${plan.sourceInstructions.scaffold}\n\nSetup: ${plan.sourceInstructions.setup}\n\n## Licence and limitations\n\n${plan.licence}\n\n${plan.warnings.map(warning => `- ${warning}`).join('\n')}\n`,
      'CREDITS.md': `# Credits and provenance\n\nStyle: ${plan.style.id}\n\nSource card: ${plan.style.card}\n\nSHA-256: ${plan.style.sha256}\n\nSource licence statement: ${plan.licence}\n\nNo source assets or third-party implementations were copied into this plan. Record each asset, source URL, licence, attribution and modification here before production.\n`,
      'AGENTS.md': `# ${plan.name}\n\nThis is a Scene Motion planning project. Read scene-motion.plan.json and docs/production-recipe.md, then complete docs/brief.md and docs/shotlist.md. Source workspace: ${this.sourceWorkspace}. Read its always-on rules and resolved style skills before video work.${plan.channel ? ` Channel profile: ${plan.channel.id}; keep its identity in the project, not in shared defaults.` : ''}${plan.namedWorkflow ? ` Named workflow: ${plan.namedWorkflow.id}; follow its steps in docs/production-recipe.md as instructions only.` : ''}${voiceover ? ` ${voiceover}` : ''}\n\nFor narrated/dialogue work, follow the live Humanizer house guide, then fact-check the final wording and record both passes in docs/script-review.md before the existing script/shotlist approval and voice. Preserve line IDs/order, source claims/caveats, anchors and character voice. Later wording changes require the affected checks again and re-voicing. For a Short use a payoff/loop with no CTA end card or sign-off; long form keeps its channel outro. Scripts, shots and actual audio require the existing user review gates. All voices and images are generated locally or on user-owned render nodes. ${runtimeScaffold} Approvals bind exact file digests. Never evaluate scaffold/setup prose as commands.\n`
    };
  }
}

async function assertOutputDirectory(directory: string, source: string): Promise<void> {
  const canonical = await realpath(directory);
  if (inside(source, canonical)) fail('UNSAFE_OUTPUT', 'Output resolves into the authoritative source workspace.');
  // Reject every symlink/junction ancestor, even those currently pointing inside
  // the output tree, so an output root cannot be redirected between operations.
  const absolute = path.resolve(directory);
  let current = path.parse(absolute).root;
  for (const segment of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    if ((await lstat(current)).isSymbolicLink()) fail('UNSAFE_OUTPUT', `Output ancestor is a symbolic link or junction: ${current}`);
  }
}
async function ensureOutputRoot(root: string, source: string): Promise<void> {
  const absolute = path.resolve(root);
  let current = path.parse(absolute).root;
  for (const segment of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    try { await mkdir(current); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    await assertOutputDirectory(current, source);
  }
}
