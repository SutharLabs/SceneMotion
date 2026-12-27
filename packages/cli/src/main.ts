import { readFile, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { SceneMotionError, ConnectionError, ConnectionManager, createConnectionDefinition, probeConnection, CONNECTION_HOSTS, openWorkspace, openPackStore, defaultChannelsRoot, RecipeBriefSchema, ProductionRuntime, VERSION, type WorkspaceOptions, type ConnectionHost } from '@scene-motion/core';

const help = `Scene Motion ${VERSION} — local video production with source-backed styles

Usage: scene-motion <command> [arguments] [options]
Local source: node packages/cli/dist/main.js <command> [arguments] [options]

  styles                         List candidate styles
  style <id>                     Explain a style and its resolved dependencies
  engines                        List the source engine registry
  skill <id>                     Read an entry skill in a visible style bundle
  doctor                         Check source structure and preview capabilities
  workflows                      List named workflows (filter with --format/--style)
  workflow <id>                  Explain a named workflow: styles, skills and steps
  channels                       List channel profiles from your channel store
  channel <id>                   Show one channel profile and its resolved rules
  channel new <id> --name <text> [--style <id>] [--workflow <id>]
                                 Create a profile in your channel store
  channel save --file <path>     Validate and save a profile JSON to your store
  plan <name> --topic <text> [--style <id>] [--format <ratio>]
       [--channel <id>] [--workflow <id>]
                                 Plan a production or workflow task without writing
  new <name> --topic <text> [--style <id>] [--format <ratio>]
       [--channel <id>] [--workflow <id>]
                                 Create production or workflow task documents
  connect <codex|claude|cursor|copilot|vscode>
                                 Print a native MCP configuration snippet
  connect <host> detect|plan|apply|verify --profile <absolute-folder>
                                 Manage only an explicitly selected host profile
  --operation install|remove    Connection plan/apply action (default install)
  --digest <sha256>             Apply the exact reviewed connection plan
  --source-free                 Pin recipe-only connections without source config
  --node <absolute-path>        Explicit Node >=22 for the assistant connection
  runtime                        Probe installed tools for the tile-explainer adapter
  scaffold <project> [--audio-mode silent|voiceover|foley]
                                 Materialize the adapter into an existing tile plan
  projects                       List local planning and scaffolded projects
  status <project>               Show runtime steps, review gates and outputs
  review <project> --gate <gate>  Inspect current files and the gate digest
  approve <project> --gate <gate> --digest <sha256>
                                 Local operator approval of the reviewed exact digest
  revoke <project> --gate <gate>  Local operator revocation of one review approval
  run <project> <step>           Start a detached job; poll with job <id>
  jobs | job <id> | cancel <id>   List, inspect or request cancellation of owned jobs
  outputs <project>              List rendered files and snapshots
  packs                          List installed local recipe packs (no source required)
  pack <id>                      Inspect a pack's files, hashes and private-use policy
  pack-starter                   Install the original Scene Motion starter recipes
  pack-install <archive>         Validate and import a local data-only pack
  pack-export <id>               Export a verified pack to the store's exports folder
  compare --pack <id> --topic <text> --format <ratio>
                                 Compare up to three recipes with the same brief
  draft <name> --pack <id> --recipe <id> --topic <text> --format <ratio>
                                 Create an editable recipe draft without MotionGraphics

  --workspace <path>             Authoritative MotionGraphics content directory
  --projects <path>              Output root outside the source workspace
  --packs <path>                 Local pack store (default ~/.scene-motion/packs)
  --channels <path>              Channel profile store (default ~/.scene-motion/channels)
  --description <text> --default-format long|short
                                 Optional fields for channel new
  --config <path>                Config JSON (otherwise SCENE_MOTION_CONFIG or cwd config)
  --include-private              Enable personal channel metadata locally
  --engine <id> --format <ratio> Filter styles or select a recipe engine/format
  --query <text> --json          Search catalogue; machine-readable output
  --times <seconds,...>          Snapshot times, 0..600 seconds (maximum 12)
  --quality draft|delivery      Render quality
  --gate script-shotlist|audio|visual-delivery
  --hyperframes-package <path> --browser <path> --python <path>
  --ffmpeg <path> --ffprobe <path>  Override explicitly installed local runtime paths
  --pack <id> --pack-version <version> --recipe <id> --recipes <id,id,id>
  --message <text> --label <text>   Shared recipe brief; repeat --label up to three times

Tile Explainer steps: voiceover, build, check, snapshot, render, verify.
Cinematic Assembly steps: check, verify, package. Use the approved MotionGraphics
renderer to produce its preview and master. Probe with runtime --style cinematic-assembly.
Runtime installation is separate.
Folder workflows such as source-assets and edit-my-footage can be prepared
without a style. Read docs/workflow.md in the new folder to continue.
An operator must inspect the current review inputs before approving their digest.
Approval is never automatic, and MCP provides review state without approval tools.
`;

const stepSchema = z.enum(['voiceover', 'build', 'check', 'snapshot', 'render', 'verify', 'package']);
const gateSchema = z.enum(['script-shotlist', 'audio', 'visual-delivery']);
const runtimeFlags = [['hyperframes-package', 'hyperframesPackage'], ['browser', 'browser'], ['python', 'python'], ['ffmpeg', 'ffmpeg'], ['ffprobe', 'ffprobe']] as const;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, strict: true, options: {
    workspace: { type: 'string' }, projects: { type: 'string' }, packs: { type: 'string' }, config: { type: 'string' },
    'include-private': { type: 'boolean' }, engine: { type: 'string' }, format: { type: 'string' },
    query: { type: 'string' }, topic: { type: 'string' }, style: { type: 'string' },
    json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' },
    'audio-mode': { type: 'string' }, gate: { type: 'string' }, digest: { type: 'string' },
    times: { type: 'string' }, quality: { type: 'string' },
    'hyperframes-package': { type: 'string' }, browser: { type: 'string' }, python: { type: 'string' }, ffmpeg: { type: 'string' }, ffprobe: { type: 'string' },
    pack: { type: 'string' }, 'pack-version': { type: 'string' }, recipe: { type: 'string' }, recipes: { type: 'string' }, message: { type: 'string' }, label: { type: 'string', multiple: true },
    profile: { type: 'string' }, operation: { type: 'string' }, 'source-free': { type: 'boolean' }, node: { type: 'string' },
    channels: { type: 'string' }, channel: { type: 'string' }, workflow: { type: 'string' }, name: { type: 'string' }, file: { type: 'string' }, description: { type: 'string' }, 'default-format': { type: 'string' }
  } });
  if (values.version) { process.stdout.write(VERSION + '\n'); return; }
  if (values.help || !positionals.length) { process.stdout.write(help); return; }
  const [command, argument, step, ...extra] = positionals;
  const packCommands = new Set(['packs', 'pack', 'pack-starter', 'pack-install', 'pack-export', 'compare', 'draft']);
  const commands = new Set(['styles', 'style', 'engines', 'skill', 'doctor', 'workflows', 'workflow', 'channels', 'channel', 'plan', 'new', 'connect', 'runtime', 'scaffold', 'projects', 'status', 'review', 'approve', 'revoke', 'run', 'jobs', 'job', 'cancel', 'outputs', ...packCommands]);
  if (!commands.has(command!)) throw new SceneMotionError('UNKNOWN_COMMAND', `Unknown command '${command}'. Run with --help.`);
  if (extra.length || (!['run', 'connect'].includes(command!) && !(command === 'channel' && argument === 'new') && step)) throw new SceneMotionError('INVALID_INPUT', 'Too many positional arguments. Quote multi-word topics with --topic.');
  if (['styles', 'engines', 'doctor', 'workflows', 'channels', 'runtime', 'projects', 'jobs', 'packs', 'pack-starter', 'compare'].includes(command!) && argument) throw new SceneMotionError('INVALID_INPUT', `${command} does not accept a positional argument.`);
  const requireArgument = (): string => { if (!argument) throw new SceneMotionError('INVALID_INPUT', `${command} requires an argument. Run with --help.`); return argument; };
  const runtimeOverrides = Object.fromEntries(runtimeFlags.flatMap(([flag, key]) => values[flag] ? [[key, values[flag]]] : []));
  const options: WorkspaceOptions = { workspace: values.workspace, projectsRoot: values.projects, packsRoot: values.packs, channelsRoot: values.channels, configPath: values.config, includePrivate: values['include-private'] || undefined,
    ...(Object.keys(runtimeOverrides).length ? { runtime: runtimeOverrides } : {}) };
  if (command === 'connect') {
    const host = z.enum(['codex', 'claude', 'cursor', 'copilot', 'vscode']).parse(requireArgument()) as ConnectionHost;
    const action = step ? z.enum(['detect', 'plan', 'apply', 'verify']).parse(step) : undefined;
    if (action && !values.profile) throw new SceneMotionError('INVALID_INPUT', 'Connection management requires --profile with an explicit absolute host profile or project folder.');
    if (values['source-free'] && (values.workspace || values.config || values['include-private'])) throw new SceneMotionError('INVALID_INPUT', '--source-free uses explicit recipe paths without source/config/private settings.');
    const connectionOptions = values['source-free'] ? { ...options, isolatedConfig: true } : options;
    const store = await openPackStore(connectionOptions);
    const source = values['source-free'] ? undefined : await openWorkspace(options);
    const definition = createConnectionDefinition({ nodePath: values.node ?? process.execPath, serverPath: fileURLToPath(new URL('../../mcp/dist/server.js', import.meta.url)), workspace: source?.sourceWorkspace, projectsRoot: store.projectsRoot, packsRoot: store.root, includePrivate: source?.includePrivate, runtime: source?.runtimeOptions, ...(source && source.channelsRoot !== defaultChannelsRoot() ? { channelsRoot: source.channelsRoot } : {}) });
    let connected: unknown;
    if (!action) {
      if (values.profile || values.operation || values.digest) throw new SceneMotionError('INVALID_INPUT', 'Use connect <host> plan or apply with profile/operation/digest options.');
      const entry = { type: 'stdio', ...definition, ...(host === 'copilot' ? { tools: ['*'] } : {}) };
      const snippet = `[mcp_servers.scene-motion]\ncommand = ${JSON.stringify(definition.command)}\nargs = ${JSON.stringify(definition.args)}\n\n[mcp_servers.scene-motion.env]\n${Object.entries(definition.env).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join('\n')}\n`;
      connected = { assistant: host, destination: CONNECTION_HOSTS[host].relativePath, rootHint: CONNECTION_HOSTS[host].rootHint, ...(host === 'codex' ? { snippet } : { config: host === 'vscode' ? { servers: { 'scene-motion': entry } } : { mcpServers: { 'scene-motion': entry } } }), applied: false };
    } else {
      const manager = new ConnectionManager({ host, profileRoot: values.profile!, definition });
      const operation = z.enum(['install', 'remove']).parse(values.operation ?? 'install');
      if (action === 'detect') connected = await manager.detect();
      if (action === 'plan') connected = await manager.plan(operation);
      if (action === 'apply') {
        if (!values.digest || !/^[a-f0-9]{64}$/.test(values.digest)) throw new SceneMotionError('INVALID_INPUT', 'Connection apply requires --digest from the exact reviewed plan.');
        connected = await manager.apply(operation, values.digest);
      }
      if (action === 'verify') {
        const configuration = await manager.verifyConfiguration();
        connected = { configuration, ...(configuration.configured && configuration.owned && configuration.matchesDefinition ? { protocol: await probeConnection(definition) } : { protocol: { skipped: true, reason: 'The managed configuration must match the generated descriptor before probing.' } }) };
      }
    }
    process.stdout.write(JSON.stringify(connected, null, 2) + '\n');
    return;
  }
  if (packCommands.has(command!)) {
    const store = await openPackStore(options);
    let packed: unknown;
    if (command === 'packs') packed = await store.list();
    if (command === 'pack') packed = await store.inspect(requireArgument(), values['pack-version']);
    if (command === 'pack-starter') packed = await store.installStarter();
    if (command === 'pack-install') packed = await store.install(requireArgument());
    if (command === 'pack-export') packed = await store.exportPack(requireArgument(), values['pack-version']);
    if (command === 'compare' || command === 'draft') {
      if (!values.pack || !values.topic || !values.format) throw new SceneMotionError('INVALID_INPUT', `${command} requires --pack, --topic and --format.`);
      const brief = RecipeBriefSchema.parse({ topic: values.topic, message: values.message ?? '', labels: values.label ?? [] });
      const format = z.enum(['16:9', '9:16', '1:1', '4:5']).parse(values.format);
      if (command === 'compare') packed = await store.compare({ packId: values.pack, version: values['pack-version'], recipeIds: values.recipes ? z.array(z.string().min(1).max(64)).min(1).max(3).parse(values.recipes.split(',')) : undefined, brief, format });
      else {
        if (!values.recipe) throw new SceneMotionError('INVALID_INPUT', 'draft requires --recipe with an id from pack inspection.');
        packed = await store.createDraft({ packId: values.pack, version: values['pack-version'], recipeId: values.recipe, name: requireArgument(), brief, format });
      }
    }
    process.stdout.write(JSON.stringify(packed, null, 2) + '\n');
    return;
  }
  const workspace = await openWorkspace(options);
  const runtime = new ProductionRuntime(workspace, fileURLToPath(new URL('./worker.cjs', import.meta.url)));
  let result: unknown;
  switch (command) {
    case 'styles': result = await workspace.listStyles({ engine: values.engine, format: values.format, query: values.query }); break;
    case 'style': result = await workspace.describeStyle(requireArgument(), values.engine); break;
    case 'engines': result = await workspace.listEngines(); break;
    case 'skill': result = await workspace.getSkill(requireArgument()); break;
    case 'doctor': result = await workspace.doctor(); break;
    case 'workflows': result = await workspace.listWorkflows({ format: values.format, style: values.style }); break;
    case 'workflow': result = await workspace.describeWorkflow(requireArgument()); break;
    case 'channels': result = await workspace.listChannels(); break;
    case 'channel': {
      const target = requireArgument();
      if (target === 'new') {
        if (!step || !values.name) throw new SceneMotionError('INVALID_INPUT', 'channel new requires an id and --name.');
        const defaultFormat = values['default-format'] ? z.enum(['long', 'short']).parse(values['default-format']) : undefined;
        result = await workspace.createChannel({ id: step, name: values.name, style: values.style, workflow: values.workflow, defaultFormat, description: values.description });
      } else if (target === 'save') {
        if (!values.file) throw new SceneMotionError('INVALID_INPUT', 'channel save requires --file with a channel profile JSON file.');
        if ((await stat(values.file)).size > 256 * 1024) throw new SceneMotionError('INVALID_CHANNEL', 'Channel profile files are limited to 256 KiB.');
        let profile: unknown;
        try { profile = JSON.parse(await readFile(values.file, 'utf8')); } catch { throw new SceneMotionError('INVALID_CHANNEL', 'The channel profile file is not valid JSON.'); }
        result = await workspace.saveChannel(profile);
      } else result = await workspace.describeChannel(target);
      break;
    }
    case 'runtime': result = await runtime.probe(z.enum(['tile-explainer', 'cinematic-assembly']).optional().parse(values.style)); break;
    case 'scaffold': result = await runtime.scaffold(requireArgument(), { audioMode: values['audio-mode'] ? z.enum(['silent', 'voiceover', 'foley']).parse(values['audio-mode']) : undefined }); break;
    case 'projects': result = await runtime.projects(); break;
    case 'status': result = await runtime.status(requireArgument()); break;
    case 'review': result = await runtime.review(requireArgument(), gateSchema.parse(values.gate)); break;
    case 'approve': {
      if (!values.digest || !/^[a-f0-9]{64}$/.test(values.digest)) throw new SceneMotionError('INVALID_INPUT', 'Local approval requires --digest with the exact SHA-256 shown by review. Inspect the current files before approving.');
      result = await runtime.approve(requireArgument(), gateSchema.parse(values.gate), values.digest);
      break;
    }
    case 'revoke': {
      const project = requireArgument();
      const gate = gateSchema.parse(values.gate);
      await runtime.revoke(project, gate);
      result = { project, gate, revoked: true };
      break;
    }
    case 'run': {
      if (!step) throw new SceneMotionError('INVALID_INPUT', 'run requires a project and an allowed step. See --help.');
      const times = values.times === undefined ? undefined : z.array(z.number().finite().min(0).max(600)).min(1).max(12).parse(values.times.split(',').map(value => value.trim() ? Number(value) : NaN));
      result = await runtime.start(requireArgument(), stepSchema.parse(step), { times, quality: values.quality ? z.enum(['draft', 'delivery']).parse(values.quality) : undefined });
      break;
    }
    case 'jobs': result = await runtime.jobs(); break;
    case 'job': result = await runtime.job(requireArgument()); break;
    case 'cancel': result = await runtime.cancel(requireArgument()); break;
    case 'outputs': result = await runtime.outputs(requireArgument()); break;
    case 'plan':
    case 'new': {
      if (!values.topic || (!values.channel && !values.workflow && (!values.style || !values.format))) throw new SceneMotionError('INVALID_INPUT', `${command} requires --topic plus --style and --format, or a --channel/--workflow that supplies them. Use style <id> to inspect compatible formats.`);
      const input = { name: requireArgument(), style: values.style, topic: values.topic, format: values.format, engine: values.engine, channel: values.channel, workflow: values.workflow };
      result = command === 'new' ? await workspace.createRequest(input) : await workspace.planRequest(input);
      break;
    }

  }
  if (values.json) { process.stdout.write(JSON.stringify(result, null, 2) + '\n'); return; }
  if (command === 'styles') {
    const styles = result as Awaited<ReturnType<typeof workspace.listStyles>>;
    process.stdout.write(styles.map(style => `${style.id.padEnd(26)} ${style.engine.padEnd(12)} ${style.formats.join(', ').padEnd(20)} ${style.bestFor}`).join('\n') + `\n${styles.length} style candidates. Use style <id> for dependencies and licence obligations.\n`);
  } else if (command === 'workflows') {
    const workflows = result as Awaited<ReturnType<typeof workspace.listWorkflows>>;
    process.stdout.write(workflows.map(workflow => {
      const style = workflow.scaffold === 'folder' ? '(no style required)' : workflow.defaultStyle ?? '(choose a style)';
      return `${workflow.id.padEnd(20)} ${workflow.formats.join(', ').padEnd(12)} ${style.padEnd(22)} ${workflow.title}`;
    }).join('\n') + `\n${workflows.length} named workflows. Use workflow <id> for steps and skills.\n`);
  } else if (command === 'channels') {
    const channels = result as Awaited<ReturnType<typeof workspace.listChannels>>;
    const rows = channels.map(channel => `${channel.id.padEnd(26)} ${channel.source.padEnd(10)} ${channel.valid ? `${(channel.style ?? '').padEnd(22)} ${channel.name ?? ''}` : `invalid: ${channel.problem ?? ''}`}`);
    process.stdout.write(rows.map(row => row + '\n').join('') + `${channels.length} channel profiles. Your store: ${workspace.channelsRoot}\n`);
  } else if (command === 'skill') process.stdout.write((result as { content: string }).content + '\n');
  else if (command === 'new') {
    const created = result as Awaited<ReturnType<typeof workspace.createRequest>>;
    if (created.plan.stage === 'workflow-task') {
      process.stdout.write(`Created workflow task: ${created.projectPath}\n${created.files.length} documents. Open docs/workflow.md to continue.\n`);
    } else {
      process.stdout.write(`Created planning project: ${created.projectPath}\n${created.files.length} documents; script/shotlist and audio review are pending.\nOpen docs/brief.md to continue.\n`);
    }
  } else process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

main().catch(error => {
  const code = error instanceof SceneMotionError || error instanceof ConnectionError ? error.code : 'SCENE_MOTION_ERROR';
  process.stderr.write(`${code}: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
