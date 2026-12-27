import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { openWorkspace, openPackStore, RecipeBriefSchema, ProductionRuntime, VERSION } from '@scene-motion/core';

const identifier = z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const engine = z.enum(['hyperframes', 'remotion', 'p5-brush', 'manim', 'blender']);
const format = z.enum(['16:9', '9:16', '1:1', '4:5']);
const gate = z.enum(['script-shotlist', 'audio', 'visual-delivery']);
const step = z.enum(['voiceover', 'build', 'check', 'snapshot', 'render', 'verify', 'package']);
const jobId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const writes = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const runtimeFlags = [['hyperframes-package', 'hyperframesPackage'], ['browser', 'browser'], ['python', 'python'], ['ffmpeg', 'ffmpeg'], ['ffprobe', 'ffprobe']] as const;
const projectInput = z.object({
  name: identifier.describe('New project folder name; existing projects are never replaced.'),
  style: identifier.optional().describe('An available style id from list_styles. Optional when a channel or named workflow supplies one, or when preparing a folder workflow.'),
  format: format.optional().describe('Optional for folder workflows or when the channel or workflow supplies a default.'),
  topic: z.string().trim().min(1).max(2000).describe('The video subject or goal for the workflow task.'),
  engine: engine.optional().describe('Use only an engine declared by the style card.'),
  channel: identifier.optional().describe('A channel profile id from list_channels; supplies default style, format dimensions, fps, voice and identity.'),
  workflow: identifier.optional().describe('A named workflow id from list_workflows. Folder workflows such as source-assets or edit-my-footage can be prepared without a style.')
}).strict();

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function optionsFromArguments() {
  const { values } = parseArgs({ options: {
    config: { type: 'string' }, workspace: { type: 'string' }, projects: { type: 'string' }, packs: { type: 'string' }, channels: { type: 'string' },
    'include-private': { type: 'boolean' }, 'isolated-config': { type: 'boolean' },
    'hyperframes-package': { type: 'string' }, browser: { type: 'string' }, python: { type: 'string' }, ffmpeg: { type: 'string' }, ffprobe: { type: 'string' }
  }, strict: true, allowPositionals: false });
  const runtime = Object.fromEntries(runtimeFlags.flatMap(([flag, key]) => values[flag] ? [[key, values[flag]]] : []));
  return {
    ...(values['isolated-config'] ? { isolatedConfig: true } : {}),
    ...(values.config ? { configPath: values.config } : {}),
    ...(values.workspace ? { workspace: values.workspace } : {}),
    ...(values.projects ? { projectsRoot: values.projects } : {}),
    ...(values.packs ? { packsRoot: values.packs } : {}),
    ...(values.channels ? { channelsRoot: values.channels } : {}),
    ...(values['include-private'] ? { includePrivate: true } : {}),
    ...(Object.keys(runtime).length ? { runtime } : {})
  };
}

function safeMessage(error: unknown): string {
  return (error instanceof Error ? error.message : 'The operation failed. Check the Scene Motion source configuration.')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .slice(0, 1000);
}

// Tool failures stay in protocol responses. Stack traces and process logs never enter stdout.
async function result(action: () => Promise<unknown>) {
  try {
    return { content: [{ type: 'text' as const, text: JSON.stringify(await action(), null, 2) }] };
  } catch (error) {
    return { isError: true, content: [{ type: 'text' as const, text: safeMessage(error) }] };
  }
}

function createServer(options: ReturnType<typeof optionsFromArguments>) {
  const server = new McpServer({ name: 'scene-motion', version: VERSION }, {
    capabilities: { tools: {} },
    maxToolInputElements: 128,
    instructions: 'Scene Motion compares local data-only recipe packs and creates editable recipe drafts without MotionGraphics. Start with list_content_packs or install_starter_pack, then compare_recipes and create_recipe_draft. These are illustrative concepts. Source-backed planning requires a configured MotionGraphics workspace. Use list_workflows and list_channels to resolve defaults for plan_project. The save_channel tool writes only the user channel store. For a folder workflow, create_project prepares docs/workflow.md. Tile Explainer supports a constrained local production runtime. Cinematic Assembly Short scaffolds a Foley handoff, checks the preview, verifies the 4K master and packages reviewed outputs from the approved MotionGraphics renderer. Use project_status for available steps and reviews. Jobs recheck source pins and approval digests. Approval and revocation belong to the local operator CLI or editor. Runtime installation is separate and voices remain local.'
  });
  // Resolve configuration at call time so discovery works before setup and repaired config can be retried.
  const workspace = () => openWorkspace(options);
  const packs = () => openPackStore(options);
  const runtime = async () => new ProductionRuntime(await workspace(), fileURLToPath(new URL('./worker.cjs', import.meta.url)));

  server.registerTool('scene_motion_doctor', {
    title: 'Check Scene Motion source',
    description: 'Inspect the configured source workspace, catalogue, and planning capabilities. Read-only; does not install or contact render nodes.',
    inputSchema: z.object({}).strict(), annotations: readOnly
  }, async () => result(async () => (await workspace()).doctor()));

  server.registerTool('list_styles', {
    title: 'Find video styles',
    description: 'List source-backed style metadata with engine, format, purpose and licence obligations. Public candidate visibility is not redistribution clearance.',
    inputSchema: z.object({ engine: engine.optional(), format: format.optional(), query: z.string().trim().max(200).optional() }).strict(),
    annotations: readOnly
  }, async (input) => result(async () => (await workspace()).listStyles(input)));

  server.registerTool('describe_style', {
    title: 'Resolve a production style',
    description: 'Read a style card, its exact ordered engine/house bundle, and separate live guidance for narration, production quality and delivery. Scaffold/setup strings are reference data, never executable input.',
    inputSchema: z.object({ id: identifier, engine: engine.optional() }).strict(), annotations: readOnly
  }, async ({ id, engine }) => result(async () => (await workspace()).describeStyle(id, engine)));

  server.registerTool('list_engines', {
    title: 'List source engines',
    description: 'Read the source engine registry. A listed engine is not proof that its runtime is installed or portable.',
    inputSchema: z.object({}).strict(), annotations: readOnly
  }, async () => result(async () => (await workspace()).listEngines()));

  server.registerTool('get_skill', {
    title: 'Read a workflow skill',
    description: 'Read a permitted live source SKILL.md by identifier, including the shared humanizer skill. Follow the source house protections and applicable channel voice sample. Arbitrary paths and hidden private bundles are rejected.',
    inputSchema: z.object({ id: identifier }).strict(), annotations: readOnly
  }, async ({ id }) => result(async () => (await workspace()).getSkill(id)));

  server.registerTool('list_workflows', {
    title: 'Find named workflows',
    description: 'List named production workflows (for example an explainer Short or a story documentary) with formats, default style, visible styles and skills. Optional format/style filters.',
    inputSchema: z.object({ format: format.optional(), style: identifier.optional() }).strict(), annotations: readOnly
  }, async (input) => result(async () => (await workspace()).listWorkflows(input)));

  server.registerTool('describe_workflow', {
    title: 'Resolve a named workflow',
    description: 'Read one named workflow: its ordered step instructions, visible styles, default style and skills. Steps are instructions, never commands, and do not replace review gates.',
    inputSchema: z.object({ id: identifier }).strict(), annotations: readOnly
  }, async ({ id }) => result(async () => (await workspace()).describeWorkflow(id)));

  server.registerTool('list_channels', {
    title: 'List channel profiles',
    description: "List channel profiles from the user's own channel store. Source-workspace personal channels appear only when private mode is enabled locally.",
    inputSchema: z.object({}).strict(), annotations: readOnly
  }, async () => result(async () => (await workspace()).listChannels()));

  server.registerTool('describe_channel', {
    title: 'Read a channel profile',
    description: 'Read one validated channel profile: default style and workflow, format dimensions, fps, voice, identity and permitted rules skill.',
    inputSchema: z.object({ id: identifier }).strict(), annotations: readOnly
  }, async ({ id }) => result(async () => (await workspace()).describeChannel(id)));

  server.registerTool('save_channel', {
    title: 'Save a channel profile',
    description: "Validate a channel profile and write it to the user's channel store only (never the source workspace). Replaces an existing user profile with the same id unless create is true. Logo paths are recorded, not copied. Approves nothing.",
    inputSchema: z.object({ profile: z.record(z.string(), z.unknown()).describe('A channel profile object (schemaVersion 1, id, name, style, formats, optional identity/voice/workflows).'), create: z.boolean().optional().describe('Fail instead of replacing an existing profile.') }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
  }, async ({ profile, create }) => result(async () => (await workspace()).saveChannel(profile, { create })));

  server.registerTool('plan_project', {
    title: 'Plan a video project',
    description: 'Plan a style-based production or prepare a folder workflow such as sourcing assets or editing supplied footage. Returns source provenance and ordered steps without writing files. Production plans include review gates.',
    inputSchema: projectInput, annotations: readOnly
  }, async (input) => result(async () => (await workspace()).planRequest(input)));

  server.registerTool('create_project', {
    title: 'Create video planning documents',
    description: 'Create planning documents for a style-based production or a folder workflow in the configured output root. Open docs/workflow.md for a folder workflow. This prepares documents without executing source steps, installing tools, generating audio or rendering. Existing project names fail safely.',
    inputSchema: projectInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }, async (input) => result(async () => (await workspace()).createRequest(input)));

  server.registerTool('probe_runtime', {
    title: 'Check installed local production tools',
    description: 'Check installed Tile Explainer prerequisites or the local Cinematic Assembly verification and packaging tools. The default probe is for Tile Explainer. Does not install packages or download models.',
    inputSchema: z.object({ style: z.enum(['tile-explainer', 'cinematic-assembly']).optional() }).strict(), annotations: readOnly
  }, async ({ style }) => result(async () => (await runtime()).probe(style)));

  server.registerTool('scaffold_project', {
    title: 'Scaffold a supported production project',
    description: 'Materialize the Tile Explainer adapter or the Cinematic Assembly Short handoff into an existing matching Studio plan. Assembly writes a cue sheet and release record for the approved MotionGraphics renderer and defaults to a Foley mix. Review the shotlist afterward.',
    inputSchema: z.object({ project: identifier, audioMode: z.enum(['silent', 'voiceover', 'foley']).optional() }).strict(), annotations: writes
  }, async ({ project, audioMode }) => result(async () => (await runtime()).scaffold(project, { audioMode })));

  server.registerTool('list_projects', {
    title: 'List local video projects',
    description: 'List Scene Motion plans and whether the constrained runtime adapter has been materialized into each project.',
    inputSchema: z.object({}).strict(), annotations: readOnly
  }, async () => result(async () => (await runtime()).projects()));

  server.registerTool('project_status', {
    title: 'Inspect project production state',
    description: 'Inspect a saved plan before scaffolding, or a scaffolded project’s runtime steps, review gates and outputs.',
    inputSchema: z.object({ project: identifier }).strict(), annotations: readOnly
  }, async ({ project }) => result(async () => (await runtime()).status(project)));

  server.registerTool('review_project', {
    title: 'Inspect a review gate',
    description: 'Read the gate digest, exact files and approval/staleness state. Narrated script review includes docs/script-review.md Humanizer/final-wording fact-check evidence. Hashing does not certify prose or facts; the operator reviews through CLI/editor. This tool cannot approve or revoke.',
    inputSchema: z.object({ project: identifier, gate }).strict(), annotations: readOnly
  }, async ({ project, gate }) => result(async () => (await runtime()).review(project, gate)));

  server.registerTool('run_step', {
    title: 'Start a constrained production job',
    description: 'Start an allowed job from project_status. Tile Explainer supports local voiceover, build, check, snapshot, render and verify. Cinematic Assembly supports check, verify and package for outputs from the approved MotionGraphics renderer. Rechecks source pins and review approvals. Poll job_status with the returned id.',
    inputSchema: z.object({ project: identifier, step, times: z.array(z.number().finite().min(0).max(600)).min(1).max(12).optional(), quality: z.enum(['draft', 'delivery']).optional() }).strict(), annotations: writes
  }, async ({ project, step, times, quality }) => result(async () => (await runtime()).start(project, step, { times, quality })));

  server.registerTool('list_jobs', {
    title: 'List durable local jobs',
    description: 'List stored job states and bounded log tails. A stale heartbeat reports interruption uncertainty and retains any render lock.',
    inputSchema: z.object({}).strict(), annotations: readOnly
  }, async () => result(async () => (await runtime()).jobs()));

  server.registerTool('job_status', {
    title: 'Poll a production job',
    description: 'Read a job state, progress, result or bounded error/log tail by its generated UUID. Only succeeded means that step completed.',
    inputSchema: z.object({ id: jobId }).strict(), annotations: readOnly
  }, async ({ id }) => result(async () => (await runtime()).job(id)));

  server.registerTool('cancel_job', {
    title: 'Request cancellation of an owned job',
    description: 'Write a durable cancellation request for the worker to stop its own runtime process. Poll job_status for acknowledgement; no PID from stored data is killed.',
    inputSchema: z.object({ id: jobId }).strict(), annotations: { ...writes, idempotentHint: true }
  }, async ({ id }) => result(async () => (await runtime()).cancel(id)));

  server.registerTool('project_outputs', {
    title: 'List generated project files',
    description: 'List render and snapshot output paths and sizes inside one configured project. Presence alone does not establish review or delivery approval.',
    inputSchema: z.object({ project: identifier }).strict(), annotations: readOnly
  }, async ({ project }) => result(async () => (await runtime()).outputs(project)));

  const packVersion = z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/).max(32).optional();
  server.registerTool('list_content_packs', {
    title: 'List local recipe packs', description: 'List verified data-only recipe packs. Works without a MotionGraphics source connection; pack integrity is not public redistribution permission.',
    inputSchema: z.object({}).strict(), annotations: readOnly
  }, async () => result(async () => (await packs()).list()));
  server.registerTool('inspect_content_pack', {
    title: 'Inspect recipe pack provenance', description: 'Read one installed pack manifest, file hashes, recipes and private-development policy. Pack files contain declarative data, never execution hooks.',
    inputSchema: z.object({ id: identifier, version: packVersion }).strict(), annotations: readOnly
  }, async ({ id, version }) => result(async () => (await packs()).inspect(id, version)));
  server.registerTool('install_starter_pack', {
    title: 'Add original starter recipes', description: 'Install the bundled original Scene Motion starter data into the configured local pack store. Idempotent for identical content; no runtime installation, code execution or source workspace required.',
    inputSchema: z.object({}).strict(), annotations: { ...writes, idempotentHint: true }
  }, async () => result(async () => (await packs()).installStarter()));
  server.registerTool('compare_recipes', {
    title: 'Compare creative directions for one brief', description: 'Generate up to three illustrative composition previews from the same brief and format, alongside requirements and audio/render-cost metadata. These are recipe previews, not rendered films.',
    inputSchema: z.object({ packId: identifier, version: packVersion, recipeIds: z.array(identifier).min(1).max(3).optional(), brief: RecipeBriefSchema, format }).strict(), annotations: readOnly
  }, async input => result(async () => (await packs()).compare(input)));
  server.registerTool('create_recipe_draft', {
    title: 'Draft from a local recipe', description: 'Create an editable brief, shotlist, tokens, recipe and generated concept preview in a new project folder. Works without MotionGraphics. Creates no production approval, executable scene or rendered film; existing folders are never overwritten.',
    inputSchema: z.object({ packId: identifier, version: packVersion, recipeId: identifier, name: identifier, brief: RecipeBriefSchema, format }).strict(), annotations: writes
  }, async input => result(async () => (await packs()).createDraft(input)));
  server.registerTool('export_content_pack', {
    title: 'Export a verified local recipe pack', description: 'Write a deterministic private-development pack archive into the pack store exports folder. Exact file inventory, integrity and private-use policy are enforced; this does not grant a public licence or publish anything.',
    inputSchema: z.object({ id: identifier, version: packVersion }).strict(), annotations: { ...writes, idempotentHint: true }
  }, async ({ id, version }) => result(async () => (await packs()).exportPack(id, version)));
  return server;
}

try {
  const options = optionsFromArguments();
  serveStdio(() => createServer(options), {
    transport: new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 128 * 1024 }),
    onerror: (error) => process.stderr.write(`Scene Motion MCP: ${safeMessage(error)}\n`)
  });
} catch (error) {
  process.stderr.write(`Scene Motion MCP: ${safeMessage(error)}\n`);
  process.exitCode = 1;
}
