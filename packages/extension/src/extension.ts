import * as vscode from 'vscode';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { openWorkspace, openPackStore, validateId, isAssemblyPlan, ProductionRuntime, PRODUCTION_QUALITY_REVIEW_PATH, CONNECTION_HOSTS, ConnectionManager, createConnectionDefinition, probeConnection, type ConnectionHost, type Style, type ReviewGate, type RuntimeStep, type JobStatus } from '@scene-motion/core';
import { openRecipeGallery } from './gallery';

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Filters = { engine?: string; format?: string };
type StyleRow = { kind: 'style'; style: Style };
type EngineRow = { kind: 'engine'; engine: string; styles: Style[] };
type NoticeRow = { kind: 'notice'; message: string };
type GalleryRow = EngineRow | StyleRow | NoticeRow;
type StyleChoice = vscode.QuickPickItem & { style?: Style; filter?: 'engine' | 'format' };
type ProjectSummary = Awaited<ReturnType<ProductionRuntime['projects']>>[number];
type ProjectRow = { kind: 'project'; project: ProjectSummary };
type JobRow = { kind: 'job'; job: JobStatus };
type ProductionRow = ProjectRow | JobRow | NoticeRow;
type RuntimeFactory = (prompt: boolean) => Promise<ProductionRuntime>;
const reviewGates: ReviewGate[] = ['script-shotlist', 'audio', 'visual-delivery'];

class Cancelled extends Error {}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultProjectsRoot(): string {
  return join(homedir(), 'SceneMotionProjects');
}

function requireTrustedWorkspace(): void {
  if (!vscode.workspace.isTrusted) throw new Error('Trust this VS Code workspace before using Scene Motion.');
}

async function contentWorkspace(promptForSource: boolean): Promise<Workspace> {
  // Check before reading settings or opening any source/configuration files.
  requireTrustedWorkspace();
  const configuration = vscode.workspace.getConfiguration('sceneMotion');
  let source = configuration.get<string>('workspace', '').trim();
  if (!source && promptForSource) {
    const selected = await vscode.window.showOpenDialog({
      title: 'Choose your MotionGraphics content workspace',
      openLabel: 'Use Content Workspace',
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
    });
    if (!selected?.[0]) throw new Cancelled();
    if (selected[0].scheme !== 'file') throw new Error('Choose a local filesystem folder.');
    source = selected[0].fsPath;
    // Machine-scoped configuration keeps source paths out of shared project settings.
    requireTrustedWorkspace();
    await configuration.update('workspace', source, vscode.ConfigurationTarget.Global);
  }
  if (!source) throw new Error('Choose a content workspace with Scene Motion: Browse Styles.');
  const projectsRoot = configuration.get<string>('projectsRoot', '').trim() || defaultProjectsRoot();
  if (!isAbsolute(source) || !isAbsolute(projectsRoot)) {
    throw new Error('Scene Motion workspace and projects root settings must be absolute filesystem paths.');
  }
  // Pass explicit locations: the extension host working directory is not a content root.
  requireTrustedWorkspace();
  const runtime = configuration.get<Record<string, string>>('runtime', {});
  for (const value of Object.values(runtime)) if (typeof value !== 'string' || !isAbsolute(value)) throw new Error('Runtime settings must contain absolute executable/package paths.');
  const channelsRoot = configuration.get<string>('channelsRoot', '').trim();
  if (channelsRoot && !isAbsolute(channelsRoot)) throw new Error('The Scene Motion channel store setting must be an absolute filesystem path.');
  return openWorkspace({ workspace: source, projectsRoot, includePrivate: configuration.get<boolean>('includePrivate', false), runtime, ...(channelsRoot ? { channelsRoot } : {}) });
}

async function contentPacks() {
  requireTrustedWorkspace();
  const configuration = vscode.workspace.getConfiguration('sceneMotion');
  const source = configuration.get<string>('workspace', '').trim();
  const projectsRoot = configuration.get<string>('projectsRoot', '').trim() || defaultProjectsRoot();
  const packsRoot = configuration.get<string>('packsRoot', '').trim() || join(homedir(), '.scene-motion', 'packs');
  if (!isAbsolute(projectsRoot) || !isAbsolute(packsRoot) || (source && !isAbsolute(source))) throw new Error('Scene Motion source, projects and packs settings must be absolute filesystem paths.');
  // A source connection is optional for recipes; protect it when configured.
  return openPackStore({ workspace: source || undefined, projectsRoot, packsRoot, skipCwdConfig: true });
}

class ProductionTree implements vscode.TreeDataProvider<ProductionRow>, vscode.Disposable {
  private readonly changes = new vscode.EventEmitter<ProductionRow | undefined>();
  readonly onDidChangeTreeData = this.changes.event;
  constructor(private readonly runtime: RuntimeFactory, private readonly view: 'projects' | 'jobs') {}
  refresh(): void { this.changes.fire(undefined); }
  dispose(): void { this.changes.dispose(); }
  async getChildren(element?: ProductionRow): Promise<ProductionRow[]> {
    if (element) return [];
    try {
      const runtime = await this.runtime(false);
      if (this.view === 'projects') return (await runtime.projects()).map(project => ({ kind: 'project', project }));
      return (await runtime.jobs()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(job => ({ kind: 'job', job }));
    } catch (error) { return [{ kind: 'notice', message: message(error) }]; }
  }
  getTreeItem(row: ProductionRow): vscode.TreeItem {
    if (row.kind === 'notice') return new vscode.TreeItem(row.message);
    if (row.kind === 'project') {
      const item = new vscode.TreeItem(row.project.name);
      item.id = `project:${row.project.name}`;
      item.description = `${row.project.style ?? row.project.workflow ?? 'Workflow task'} · ${row.project.scaffolded ? 'runtime ready' : 'plan'}`;
      item.tooltip = row.project.projectPath;
      item.contextValue = 'sceneMotion.project';
      item.iconPath = new vscode.ThemeIcon(row.project.scaffolded ? 'project' : 'notebook');
      item.command = { command: 'sceneMotion.projectStatus', title: 'Inspect Project', arguments: [row] };
      return item;
    }
    const item = new vscode.TreeItem(`${row.job.project} · ${row.job.step}`);
    item.id = `job:${row.job.id}`;
    item.description = `${row.job.state}${row.job.progress === undefined ? '' : ` · ${Math.round(row.job.progress * 100)}%`}`;
    item.tooltip = `${row.job.id}\n${row.job.error ?? row.job.state}`;
    item.contextValue = ['queued', 'running'].includes(row.job.state) ? 'sceneMotion.jobActive' : 'sceneMotion.job';
    item.iconPath = new vscode.ThemeIcon(row.job.state === 'succeeded' ? 'pass' : row.job.state === 'failed' ? 'error' : 'history');
    item.command = { command: 'sceneMotion.jobStatus', title: 'Inspect Job', arguments: [row] };
    return item;
  }
}

async function chooseProject(runtime: ProductionRuntime, argument?: unknown, predicate: (project: ProjectSummary) => boolean = () => true): Promise<ProjectSummary | undefined> {
  const projects = (await runtime.projects()).filter(predicate);
  const name = typeof argument === 'string' ? argument : argument && typeof argument === 'object' && 'kind' in argument && argument.kind === 'project' && 'project' in argument ? (argument as ProjectRow).project?.name : undefined;
  if (name !== undefined) {
    validateId(name, 'project');
    const selected = projects.find(project => project.name === name);
    if (!selected) throw new Error('Choose a supported project from the configured projects folder.');
    return selected;
  }
  if (!projects.length) { await vscode.window.showInformationMessage('No matching projects. Create or scaffold a supported Scene Motion plan first.'); return undefined; }
  const choice = await vscode.window.showQuickPick(projects.map(project => ({ label: project.name, description: [project.style ?? project.workflow ?? 'Workflow task', project.format].filter(Boolean).join(' · '), project })), { title: 'Scene Motion — Choose Project' });
  return choice?.project;
}

async function chooseJob(runtime: ProductionRuntime, argument?: unknown, activeOnly = false): Promise<JobStatus | undefined> {
  const id = typeof argument === 'string' ? argument : argument && typeof argument === 'object' && 'kind' in argument && argument.kind === 'job' && 'job' in argument ? (argument as JobRow).job?.id : undefined;
  if (id !== undefined) {
    const job = await runtime.job(id);
    if (activeOnly && !['queued', 'running'].includes(job.state)) throw new Error('This job has already finished.');
    return job;
  }
  const jobs = (await runtime.jobs()).filter(job => !activeOnly || ['queued', 'running'].includes(job.state));
  if (!jobs.length) { await vscode.window.showInformationMessage(activeOnly ? 'There are no active jobs to cancel.' : 'There are no production jobs yet.'); return undefined; }
  const choice = await vscode.window.showQuickPick(jobs.map(job => ({ label: `${job.project} · ${job.step}`, description: job.state, detail: job.id, job })), { title: activeOnly ? 'Scene Motion — Cancel Job' : 'Scene Motion — Inspect Job' });
  return choice?.job;
}

async function chooseReviewGate(): Promise<ReviewGate | undefined> {
  const choice = await vscode.window.showQuickPick(reviewGates.map(gate => ({ label: gate, gate })), { title: 'Scene Motion — Review Gate', placeHolder: 'Open the exact inputs before deciding whether to approve' });
  return choice?.gate;
}

class StyleTree implements vscode.TreeDataProvider<GalleryRow>, vscode.Disposable {
  private readonly changes = new vscode.EventEmitter<GalleryRow | undefined>();
  readonly onDidChangeTreeData = this.changes.event;

  refresh(): void { this.changes.fire(undefined); }
  dispose(): void { this.changes.dispose(); }

  async getChildren(element?: GalleryRow): Promise<GalleryRow[]> {
    if (element?.kind === 'engine') return element.styles.map((style) => ({ kind: 'style', style }));
    if (element) return [];
    try {
      const styles = await (await contentWorkspace(false)).listStyles();
      const groups = new Map<string, Style[]>();
      for (const style of styles) {
        const group = groups.get(style.engine) ?? [];
        group.push(style);
        groups.set(style.engine, group);
      }
      return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([engine, members]) => ({ kind: 'engine', engine, styles: members }));
    } catch (error) {
      return [{ kind: 'notice', message: message(error) }];
    }
  }

  getTreeItem(element: GalleryRow): vscode.TreeItem {
    if (element.kind === 'notice') {
      const item = new vscode.TreeItem(element.message);
      item.iconPath = new vscode.ThemeIcon('info');
      item.command = { command: 'sceneMotion.styles', title: 'Choose Content Workspace' };
      return item;
    }
    if (element.kind === 'engine') {
      const item = new vscode.TreeItem(element.engine, vscode.TreeItemCollapsibleState.Collapsed);
      item.description = `${element.styles.length} styles`;
      item.iconPath = new vscode.ThemeIcon('layers');
      item.id = `engine:${element.engine}`;
      return item;
    }
    const { style } = element;
    const item = new vscode.TreeItem(style.title);
    item.id = `style:${style.id}`;
    item.description = style.formats.join(' · ');
    item.tooltip = `${style.bestFor}\n\n${style.licence}\n\n${style.disposition.tier}: ${style.disposition.reason}`;
    item.contextValue = 'sceneMotion.style';
    item.iconPath = new vscode.ThemeIcon(style.disposition.tier === 'private' ? 'lock' : 'symbol-color');
    item.command = { command: 'sceneMotion.describeStyle', title: 'Open Style Card', arguments: [element] };
    return item;
  }
}

function styleId(argument: unknown): string | undefined {
  if (typeof argument === 'string') return argument;
  if (argument && typeof argument === 'object' && 'kind' in argument && argument.kind === 'style' && 'style' in argument) {
    const candidate = argument as StyleRow;
    return typeof candidate.style?.id === 'string' ? candidate.style.id : undefined;
  }
  return undefined;
}

async function chooseFilter(title: string, values: string[], current?: string): Promise<string | undefined | null> {
  const selected = await vscode.window.showQuickPick([
    { label: 'All', description: current ? undefined : 'Current filter', value: undefined },
    ...values.map((value) => ({ label: value, description: current === value ? 'Current filter' : undefined, value })),
  ], { title, placeHolder: 'Choose a filter' });
  return selected ? selected.value : null;
}

async function chooseStyle(workspace: Workspace): Promise<Style | undefined> {
  const all = await workspace.listStyles();
  const filters: Filters = {};
  while (true) {
    const styles = await workspace.listStyles(filters);
    const choices: StyleChoice[] = [
      { label: '$(filter) Engine', description: filters.engine ?? 'All engines', filter: 'engine' },
      { label: '$(filter) Format', description: filters.format ?? 'All formats', filter: 'format' },
      { label: `${styles.length} styles`, kind: vscode.QuickPickItemKind.Separator },
      ...styles.map((style) => ({
        label: style.title,
        description: `${style.engine} · ${style.formats.join(', ')}${style.disposition.tier === 'private' ? ' · private' : ''}`,
        detail: style.bestFor,
        style,
      })),
    ];
    const selected = await vscode.window.showQuickPick(choices, {
      title: 'Scene Motion — Style Gallery',
      placeHolder: 'Search styles, change engine or format, then choose a style',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!selected) return undefined;
    if (selected.style) return selected.style;
    if (selected.filter) {
      const values = selected.filter === 'engine' ? all.map((style) => style.engine) : all.flatMap((style) => style.formats);
      const value = await chooseFilter(`Filter by ${selected.filter}`, [...new Set(values)].sort(), filters[selected.filter]);
      if (value !== null) {
        if (value === undefined) delete filters[selected.filter];
        else filters[selected.filter] = value;
      }
    }
  }
}

async function showJson(value: unknown): Promise<void> {
  const document = await vscode.workspace.openTextDocument({ content: `${JSON.stringify(value, null, 2)}\n`, language: 'json' });
  await vscode.window.showTextDocument(document, { preview: true });
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Scene Motion');
  const tree = new StyleTree();
  const runtimeFor: RuntimeFactory = async prompt => new ProductionRuntime(await contentWorkspace(prompt), join(context.extensionPath, 'dist', 'worker.cjs'));
  const projectsTree = new ProductionTree(runtimeFor, 'projects');
  const jobsTree = new ProductionTree(runtimeFor, 'jobs');
  const refresh = () => { tree.refresh(); projectsTree.refresh(); jobsTree.refresh(); };
  context.subscriptions.push(output, tree, projectsTree, jobsTree,
    vscode.window.registerTreeDataProvider('sceneMotion.styles', tree),
    vscode.window.registerTreeDataProvider('sceneMotion.projects', projectsTree),
    vscode.window.registerTreeDataProvider('sceneMotion.jobs', jobsTree));
  const refreshTimer = setInterval(() => jobsTree.refresh(), 5000);
  refreshTimer.unref();
  context.subscriptions.push({ dispose: () => clearInterval(refreshTimer) });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('sceneMotion')) refresh();
  }));

  const register = (command: string, callback: (argument?: unknown) => Promise<void>) => {
    context.subscriptions.push(vscode.commands.registerCommand(command, async (argument?: unknown) => {
      try { requireTrustedWorkspace(); await callback(argument); }
      catch (error) {
        if (error instanceof Cancelled) return;
        const detail = message(error);
        output.appendLine(`${command}: ${detail}`);
        await vscode.window.showErrorMessage(`Scene Motion: ${detail}`);
      }
    }));
  };

  const openCard = async (workspace: Workspace, id: string) => {
    requireTrustedWorkspace();
    const detail = await workspace.describeStyle(id);
    output.appendLine(JSON.stringify(detail, null, 2));
    // The core validates this source-relative card path and its canonical boundary.
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(join(workspace.sourceWorkspace, detail.sourcePath)));
    await vscode.window.showTextDocument(document, { preview: true });
  };

  const askNameAndTopic = async (title: string, task = false): Promise<{ name: string; topic: string } | undefined> => {
    const name = await vscode.window.showInputBox({
      title: `${title} — Folder name`,
      prompt: 'Use a short lowercase name for the new project folder',
      placeHolder: 'how-gears-work',
      validateInput: (value) => {
        try { validateId(value, 'Project name'); return undefined; }
        catch (error) { return message(error); }
      },
    });
    if (name === undefined) return undefined;
    const topic = await vscode.window.showInputBox({
      title: `${title} — Topic`,
      prompt: task ? 'Describe what you want this workflow to accomplish' : 'Describe what the video should explain or show',
      placeHolder: task ? undefined : 'How two gears change speed and torque',
      validateInput: (value) => value.trim().length >= 1 && value.length <= 2000 && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value) ? undefined : 'Enter a topic of 1–2000 characters without control characters.',
    });
    if (topic === undefined) return undefined;
    return { name, topic: topic.trim() };
  };

  const createFrom = async (workspace: Workspace, input: Parameters<Workspace['createRequest']>[0]) => {
    requireTrustedWorkspace();
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Preparing Scene Motion project' }, () => workspace.createRequest(input));
    const task = result.plan.stage === 'workflow-task';
    output.appendLine(`Created ${result.projectPath}\n${JSON.stringify(result.plan, null, 2)}`);
    refresh();
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(join(result.projectPath, 'docs', task ? 'workflow.md' : 'brief.md')));
    await vscode.window.showTextDocument(document, { preview: false });
    await vscode.window.showInformationMessage(`${task ? 'Workflow task' : 'Production plan'} created in ${result.projectPath}`);
  };

  const createPlan = async (workspace: Workspace, style: Style) => {
    const format = style.formats.length === 1 ? style.formats[0] : await vscode.window.showQuickPick(style.formats, {
      title: `New production plan — ${style.title}`,
      placeHolder: 'Choose the video format',
    });
    if (!format) return;
    const answers = await askNameAndTopic('New production plan');
    if (!answers) return;
    await createFrom(workspace, { ...answers, style: style.id, format });
  };

  const channelFile = (workspace: Workspace, channel: { source: string; path: string }) => channel.source === 'user' ? channel.path : join(workspace.sourceWorkspace, channel.path);

  const createWorkflowPlan = async (workspace: Workspace) => {
    const workflows = await workspace.listWorkflows();
    if (!workflows.length) { await vscode.window.showInformationMessage('No named workflows are available from the content workspace. Use New Production Plan to choose a style.'); return; }
    const workflow = await vscode.window.showQuickPick(workflows.map(item => ({
      label: item.title,
      description: `${item.id} · ${item.scaffold === 'folder' ? 'Workflow task' : item.formats.join(', ')}`,
      detail: item.summary,
      workflow: item,
    })), { title: 'New Project from Workflow — Workflow', placeHolder: 'Choose a named workflow' });
    if (!workflow) return;
    const task = workflow.workflow.scaffold === 'folder';
    const channels = (await workspace.listChannels()).filter(channel => channel.valid);
    const channel = await vscode.window.showQuickPick([
      { label: 'No channel profile', description: 'Use workflow and shared defaults', channel: undefined },
      ...channels.map(item => ({ label: item.name ?? item.id, description: `${item.id} · ${item.source}`, detail: item.description, channel: item })),
    ], { title: 'New Project from Workflow — Channel', placeHolder: task ? 'Choose an optional channel for this workflow' : 'Choose a channel profile for style, format and identity defaults' });
    if (!channel) return;
    const request = { workflow: workflow.workflow.id, ...(channel.channel ? { channel: channel.channel.id } : {}) };
    if (task) {
      const answers = await askNameAndTopic(workflow.workflow.title, true);
      if (answers) await createFrom(workspace, { ...answers, ...request });
      return;
    }
    const defaultFormat = channel.channel?.defaultFormat === 'short' ? '9:16' : channel.channel?.defaultFormat === 'long' ? '16:9' : undefined;
    let format: string | undefined;
    if (!(defaultFormat && workflow.workflow.formats.includes(defaultFormat)) && workflow.workflow.formats.length > 1) {
      format = await vscode.window.showQuickPick(workflow.workflow.formats, { title: `New Project from Workflow — ${workflow.workflow.title}`, placeHolder: 'Choose the video format' });
      if (!format) return;
    }
    let style: string | undefined;
    if (!workflow.workflow.defaultStyle && !channel.channel) {
      style = (await chooseStyle(workspace))?.id;
      if (!style) return;
    }
    const answers = await askNameAndTopic('New Project from Workflow');
    if (!answers) return;
    await createFrom(workspace, { ...answers, ...request, ...(format ? { format } : {}), ...(style ? { style } : {}) });
  };

  register('sceneMotion.refresh', async () => { refresh(); });
  register('sceneMotion.connections', async () => {
    const host = await vscode.window.showQuickPick(Object.entries(CONNECTION_HOSTS).map(([id, descriptor]) => ({
      label: `${descriptor.label}${id === 'vscode' ? ' MCP' : ''}`,
      host: id as ConnectionHost,
      description: descriptor.rootHint,
      detail: `Configuration: ${descriptor.relativePath}`,
    })), { title: 'Scene Motion — Assistant Connections', placeHolder: 'Choose the assistant whose configuration you want to inspect' });
    if (!host) return;
    const folders = await vscode.window.showOpenDialog({ title: `${host.label} — Choose configuration or project folder`, openLabel: 'Use This Folder', canSelectFiles: false, canSelectFolders: true, canSelectMany: false });
    if (!folders?.[0]) return;
    if (folders[0].scheme !== 'file' || !isAbsolute(folders[0].fsPath)) throw new Error('Choose an absolute local filesystem folder.');
    const action = await vscode.window.showQuickPick([
      { label: 'Detect connection', action: 'detect' },
      { label: 'Preview installation', action: 'preview-install' },
      { label: 'Install connection', action: 'install' },
      { label: 'Verify connection', action: 'verify' },
      { label: 'Preview removal', action: 'preview-remove' },
      { label: 'Remove connection', action: 'remove' },
    ], { title: `${host.label} — Connection Action`, placeHolder: 'Installation and removal show an entry preview before confirmation' });
    if (!action) return;
    requireTrustedWorkspace();
    const configuration = vscode.workspace.getConfiguration('sceneMotion');
    let nodePath = configuration.get<string>('nodePath', '').trim();
    if (!nodePath) {
      const files = await vscode.window.showOpenDialog({ title: 'Choose an installed Node.js executable (22 or later)', openLabel: 'Use Node.js', canSelectFiles: true, canSelectFolders: false, canSelectMany: false });
      if (!files?.[0]) return;
      if (files[0].scheme !== 'file') throw new Error('Choose a local Node.js executable.');
      nodePath = files[0].fsPath;
    }
    if (!isAbsolute(nodePath)) throw new Error('Scene Motion Node.js path must be an absolute executable path.');
    const source = configuration.get<string>('workspace', '').trim();
    const store = await contentPacks();
    const channelsRoot = configuration.get<string>('channelsRoot', '').trim();
    if (channelsRoot && !isAbsolute(channelsRoot)) throw new Error('The Scene Motion channel store setting must be an absolute filesystem path.');
    const definition = createConnectionDefinition({ nodePath, serverPath: join(context.extensionPath, 'dist', 'server.cjs'), workspace: source || undefined, projectsRoot: store.projectsRoot, packsRoot: store.root, includePrivate: configuration.get<boolean>('includePrivate', false), runtime: configuration.get<Record<string, string>>('runtime', {}), ...(channelsRoot ? { channelsRoot } : {}) });
    const manager = new ConnectionManager({ host: host.host, profileRoot: folders[0].fsPath, definition });
    requireTrustedWorkspace();
    if (action.action === 'detect') { await showJson(await manager.detect()); return; }
    if (action.action === 'verify') {
      const configured = await manager.verifyConfiguration();
      const protocol = configured.configured && configured.owned && configured.matchesDefinition
        ? await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Verifying Scene Motion MCP connection' }, () => probeConnection(definition))
        : undefined;
      await showJson({ configuration: configured, protocol });
      return;
    }
    const operation = action.action.endsWith('remove') ? 'remove' : 'install';
    const plan = await manager.plan(operation);
    await showJson(plan);
    if (action.action.startsWith('preview-') || !plan.canApply || plan.noChange) return;
    const button = operation === 'install' ? 'Install Reviewed Connection' : 'Remove Reviewed Connection';
    const accepted = await vscode.window.showWarningMessage(
      `${operation === 'install' ? 'Install' : 'Remove'} the reviewed Scene Motion entry in ${plan.target}?`,
      { modal: true, detail: `Review the open connection preview first. Only the Scene Motion entry is changed.\n\nReview digest: ${plan.digest}\n\n${operation === 'install' ? 'Restart or reload the assistant afterward and complete any trust prompts in that host.' : 'Removal requires the installed Scene Motion entry to remain unchanged.'}` },
      button,
    );
    if (accepted !== button) return;
    requireTrustedWorkspace();
    await showJson(await manager.apply(operation, plan.digest));
  });
  register('sceneMotion.gallery', async () => {
    await openRecipeGallery(context, { store: contentPacks, requireTrusted: requireTrustedWorkspace, onDraftCreated: refresh, onError: async error => {
      output.appendLine(`sceneMotion.gallery: ${message(error)}`);
      await vscode.window.showErrorMessage(`Scene Motion: ${message(error)}`);
    } });
  });
  register('sceneMotion.importContentPack', async () => {
    const files = await vscode.window.showOpenDialog({ title: 'Import a Scene Motion recipe pack', openLabel: 'Import Recipe Pack', canSelectFiles: true, canSelectFolders: false, canSelectMany: false, filters: { 'Scene Motion recipe packs': ['zip'] } });
    if (!files?.[0]) return;
    if (files[0].scheme !== 'file') throw new Error('Choose a local recipe pack archive.');
    requireTrustedWorkspace();
    const result = await (await contentPacks()).install(files[0].fsPath);
    await vscode.window.showInformationMessage(`${result.manifest.title} ${result.installed ? 'added' : 'is already available'}. Open Compare Recipe Directions to explore it.`);
  });
  register('sceneMotion.exportContentPack', async () => {
    const store = await contentPacks();
    const packs = await store.list();
    if (!packs.length) { await vscode.window.showInformationMessage('Add a recipe pack in Compare Recipe Directions first.'); return; }
    const choice = await vscode.window.showQuickPick(packs.map(pack => ({ label: pack.title, description: `${pack.id} · ${pack.version}`, pack })), { title: 'Export a Local Recipe Pack', placeHolder: 'Choose a private development pack to export' });
    if (!choice) return;
    requireTrustedWorkspace();
    const result = await store.exportPack(choice.pack.id, choice.pack.version);
    output.appendLine(JSON.stringify(result, null, 2));
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(result.archivePath));
    await vscode.window.showInformationMessage(`Local recipe pack exported: ${result.archivePath}`);
  });
  register('sceneMotion.describeStyle', async (argument) => {
    const workspace = await contentWorkspace(true);
    const id = styleId(argument) ?? (await chooseStyle(workspace))?.id;
    if (id) await openCard(workspace, id);
    tree.refresh();
  });
  register('sceneMotion.newProject', async (argument) => {
    const workspace = await contentWorkspace(true);
    const id = styleId(argument);
    const style = id ? await workspace.describeStyle(id) : await chooseStyle(workspace);
    if (style) await createPlan(workspace, style);
    tree.refresh();
  });
  register('sceneMotion.newWorkflowProject', async () => {
    await createWorkflowPlan(await contentWorkspace(true));
  });
  register('sceneMotion.channels', async () => {
    const workspace = await contentWorkspace(true);
    const channels = await workspace.listChannels();
    const choice = await vscode.window.showQuickPick([
      { label: 'Create a channel profile…', description: workspace.channelsRoot, action: 'create' as const, channel: undefined },
      ...channels.map(item => ({ label: item.name ?? item.id, description: `${item.id} · ${item.source}${item.valid ? '' : ' · invalid'}`, detail: item.valid ? item.description : item.problem, action: 'open' as const, channel: item })),
    ], { title: 'Scene Motion — Channel Profiles', placeHolder: 'Open a channel profile or create one in your channel store' });
    if (!choice) return;
    if (choice.action === 'open' && choice.channel) {
      requireTrustedWorkspace();
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(channelFile(workspace, choice.channel))), { preview: true });
      return;
    }
    const id = await vscode.window.showInputBox({
      title: 'New channel profile — Id',
      prompt: 'A short lowercase id for the channel folder',
      placeHolder: 'my-channel',
      validateInput: (value) => {
        try { validateId(value, 'Channel id'); return undefined; }
        catch (error) { return message(error); }
      },
    });
    if (id === undefined) return;
    const name = await vscode.window.showInputBox({ title: 'New channel profile — Name', prompt: 'The channel display name', validateInput: value => value.trim().length >= 1 && value.length <= 120 ? undefined : 'Enter a name of 1–120 characters.' });
    if (name === undefined) return;
    const style = await chooseStyle(workspace);
    if (!style) return;
    requireTrustedWorkspace();
    const saved = await workspace.createChannel({ id, name: name.trim(), style: style.id });
    output.appendLine(JSON.stringify(saved, null, 2));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(saved.path)), { preview: false });
    await vscode.window.showInformationMessage(`Channel profile saved in ${saved.path}. Edit identity, voice and formats there.`);
  });
  register('sceneMotion.styles', async () => {
    const workspace = await contentWorkspace(true);
    tree.refresh();
    const style = await chooseStyle(workspace);
    if (!style) return;
    const action = await vscode.window.showQuickPick([
      { label: 'Open style card', description: 'Read the source look and composition rules', action: 'card' },
      { label: 'Inspect style dependencies', description: 'See resolved skills, required files and warnings', action: 'inspect' },
      { label: 'New production plan', description: 'Start a brief and shotlist for this style', action: 'new' },
    ], { title: style.title, placeHolder: style.bestFor });
    if (action?.action === 'card') await openCard(workspace, style.id);
    if (action?.action === 'inspect') await showJson(await workspace.describeStyle(style.id));
    if (action?.action === 'new') await createPlan(workspace, style);
  });
  register('sceneMotion.doctor', async () => {
    const report = await (await contentWorkspace(true)).doctor();
    output.appendLine(JSON.stringify(report, null, 2));
    await showJson(report);
    tree.refresh();
  });
  register('sceneMotion.runtimeProbe', async () => {
    const report = await (await runtimeFor(true)).probe();
    output.appendLine(JSON.stringify(report, null, 2));
    await showJson(report);
  });
  register('sceneMotion.projects', async () => {
    const runtime = await runtimeFor(true);
    const project = await chooseProject(runtime);
    if (project) {
      if (project.scaffolded) await showJson(await runtime.status(project.name));
      else await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(join(project.projectPath, 'docs', 'brief.md'))), { preview: false });
    }
    refresh();
  });
  register('sceneMotion.projectStatus', async argument => {
    const runtime = await runtimeFor(true);
    const project = await chooseProject(runtime, argument);
    if (!project) return;
    if (project.scaffolded) await showJson(await runtime.status(project.name));
    else await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(join(project.projectPath, 'docs', 'brief.md'))), { preview: false });
  });
  register('sceneMotion.scaffoldProject', async argument => {
    const runtime = await runtimeFor(true);
    const project = await chooseProject(runtime, argument, project => !project.scaffolded && ((project.style === 'tile-explainer' && project.engine === 'hyperframes') || isAssemblyPlan(project.style, project.engine, project.workflow)));
    if (!project) return;
    const assembly = isAssemblyPlan(project.style, project.engine, project.workflow);
    const audio = assembly ? { mode: 'foley' as const } : await vscode.window.showQuickPick([
      { label: 'Local voiceover', description: 'Generate actual local audio after script review', mode: 'voiceover' as const },
      { label: 'Silent with manual timing', description: 'No voice synthesis; set scene-motion.timeline.json', mode: 'silent' as const },
    ], { title: `Scaffold ${project.name}`, placeHolder: 'Choose the production audio mode' });
    if (!audio) return;
    requireTrustedWorkspace();
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Scaffolding ${project.name}` }, () => runtime.scaffold(project.name, { audioMode: audio.mode }));
    output.appendLine(JSON.stringify(result, null, 2));
    refresh();
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(join(project.projectPath, 'docs', assembly ? 'assembly-handoff.md' : 'script.txt'))), { preview: false });
    await vscode.window.showInformationMessage('Runtime files created. Complete the script and shotlist, then open Review Production Inputs.');
  });
  register('sceneMotion.runStep', async argument => {
    const runtime = await runtimeFor(true);
    const project = await chooseProject(runtime, argument, project => project.scaffolded && (project.style === 'tile-explainer' || isAssemblyPlan(project.style, project.engine, project.workflow)));
    if (!project) return;
    const definitions: Array<{ label: string; description: string; step: RuntimeStep }> = isAssemblyPlan(project.style, project.engine, project.workflow) ? [
      { label: 'check', description: 'Check the full portrait preview and Foley clock', step: 'check' },
      { label: 'verify', description: 'Decode and verify the 4K master and retained audio', step: 'verify' },
      { label: 'package', description: 'Package the reviewed MP4, cover and upload copy', step: 'package' },
    ] : [
      { label: 'voiceover', description: 'Generate local audio after script review', step: 'voiceover' },
      { label: 'build', description: 'Generate scenes after the required reviews', step: 'build' },
      { label: 'check', description: 'Run anchors and HyperFrames checks', step: 'check' },
      { label: 'snapshot', description: 'Capture frames for visual review', step: 'snapshot' },
      { label: 'render', description: 'Render a local MP4', step: 'render' },
      { label: 'verify', description: 'Inspect the exported output', step: 'verify' },
    ];
    const selected = await vscode.window.showQuickPick(definitions, { title: `Run a step — ${project.name}` });
    if (!selected) return;
    const options: { times?: number[]; quality?: 'draft' | 'delivery' } = {};
    if (selected.step === 'snapshot') {
      const text = await vscode.window.showInputBox({ title: 'Snapshot Times', value: '0,1,2', prompt: 'Up to 12 comma-separated timestamps in seconds', validateInput: value => {
        const values = value.split(',').map(value => value.trim());
        return values.length <= 12 && values.every(value => value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 600) ? undefined : 'Enter up to 12 timestamps from 0 to 600 seconds.';
      } });
      if (text === undefined) return;
      options.times = text.split(',').map(Number);
    }
    if (selected.step === 'render') {
      const quality = await vscode.window.showQuickPick([
        { label: 'Draft', quality: 'draft' as const }, { label: 'Delivery', quality: 'delivery' as const },
      ], { title: 'Render Quality' });
      if (!quality) return;
      options.quality = quality.quality;
    }
    requireTrustedWorkspace();
    const job = await runtime.start(project.name, selected.step, options);
    output.appendLine(JSON.stringify(job, null, 2));
    refresh();
    await showJson(job);
    await vscode.window.showInformationMessage(`Job queued: ${project.name} / ${selected.step}. Follow it in Scene Motion Jobs; it continues independently of this command.`);
  });
  register('sceneMotion.jobs', async () => {
    const runtime = await runtimeFor(true);
    const job = await chooseJob(runtime);
    if (job) await showJson(await runtime.job(job.id));
    refresh();
  });
  register('sceneMotion.jobStatus', async argument => {
    const runtime = await runtimeFor(true);
    const job = await chooseJob(runtime, argument);
    if (job) { const status = await runtime.job(job.id); output.appendLine(JSON.stringify(status, null, 2)); await showJson(status); }
    jobsTree.refresh();
  });
  register('sceneMotion.cancelJob', async argument => {
    const runtime = await runtimeFor(true);
    const job = await chooseJob(runtime, argument, true);
    if (!job) return;
    requireTrustedWorkspace();
    const result = await runtime.cancel(job.id);
    output.appendLine(JSON.stringify(result, null, 2));
    await showJson(result);
    jobsTree.refresh();
    await vscode.window.showInformationMessage('Cancellation requested. The job status confirms when the worker has stopped.');
  });
  register('sceneMotion.outputs', async argument => {
    const runtime = await runtimeFor(true);
    const project = await chooseProject(runtime, argument);
    if (!project) return;
    const outputs = await runtime.outputs(project.name);
    await showJson({ project: project.name, projectPath: project.projectPath, outputs });
    requireTrustedWorkspace();
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(outputs[0]?.path ?? project.projectPath));
  });
  register('sceneMotion.reviewProject', async argument => {
    const runtime = await runtimeFor(true);
    const project = await chooseProject(runtime, argument, project => project.scaffolded);
    if (!project) return;
    const gate = await chooseReviewGate();
    if (!gate) return;
    const review = await runtime.review(project.name, gate);
    const names = new Set(review.files.map(file => file.path));
    const reviewDocuments = ['docs/brief.md', 'docs/script.txt', 'docs/script-review.md', 'docs/shotlist.md', 'explainer.json', 'scene-motion.timeline.json', 'assets/vo/vo.json'];
    if (gate === 'visual-delivery') reviewDocuments.push(PRODUCTION_QUALITY_REVIEW_PATH);
    for (const file of reviewDocuments) if (names.has(file)) {
      requireTrustedWorkspace();
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(join(project.projectPath, file))), { preview: false });
    }
    if (gate !== 'script-shotlist' && names.has('assets/soundtrack.wav')) {
      requireTrustedWorkspace();
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(join(project.projectPath, 'assets', 'soundtrack.wav')));
    }
    if (gate === 'visual-delivery') {
      const outputs = await runtime.outputs(project.name);
      const video = outputs.find(file => file.relativePath.endsWith('.mp4'));
      if (video) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(video.path));
    }
    await showJson(review);
    // Non-modal: the operator can inspect open documents and listen to audio
    // before choosing the separate approval action. The captured digest remains
    // fixed; the core rejects approval if any reviewed input changed meanwhile.
    const action = await vscode.window.showInformationMessage(`Review inputs opened for ${project.name} / ${gate}. Current state: ${review.status}.`, 'Approve reviewed digest');
    if (action !== 'Approve reviewed digest') return;
    requireTrustedWorkspace();
    const approved = await vscode.window.showWarningMessage(`Approve ${gate} for ${project.name}?`, {
      modal: true,
      detail: `Digest: ${review.digest}\n${review.files.length} files. This records a local operator decision for these exact input hashes. Changed inputs invalidate it. It does not authenticate human identity.`,
    }, 'Approve exact inputs');
    if (approved !== 'Approve exact inputs') return;
    requireTrustedWorkspace();
    const result = await runtime.approve(project.name, gate, review.digest);
    output.appendLine(JSON.stringify(result, null, 2));
    await showJson(result);
    refresh();
  });
}

export function deactivate(): void {}
