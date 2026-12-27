import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, access, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { configuration, openWorkspace, openPackStore, parseFrontMatter } from '../packages/core/dist/index.js';

test('ordinary hosts share the user config while pinned connections keep their explicit roots', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'scene-motion-config-search-'));
  const home = path.join(root, 'profile');
  const workingDirectory = path.join(root, 'work');
  await mkdir(path.join(home, '.scene-motion'), { recursive: true });
  await mkdir(workingDirectory);
  const configName = 'scene-motion.config.json';
  const shared = path.join(home, '.scene-motion', configName);
  const local = path.join(workingDirectory, configName);
  const explicit = path.join(root, 'explicit.json');
  await writeFile(shared, JSON.stringify({ version: 1, projectsRoot: './shared-projects' }));
  await writeFile(explicit, JSON.stringify({ version: 1, projectsRoot: './explicit-projects' }));
  const environmentKeys = ['SCENE_MOTION_CONFIG', 'SCENE_MOTION_WORKSPACE'];
  const original = environmentKeys.map(key => process.env[key]);
  try {
    for (const key of environmentKeys) delete process.env[key];
    const found = await configuration({}, home, workingDirectory);
    assert.equal(found.config?.projectsRoot, './shared-projects');
    assert.equal(found.configBase, path.dirname(shared));
    assert.equal((await configuration({ isolatedConfig: true }, home, workingDirectory)).config, undefined);
    assert.equal((await configuration({ workspace: './pinned' }, home, workingDirectory)).config, undefined);
    assert.equal((await configuration({ skipCwdConfig: true }, home, workingDirectory)).config, undefined);
    process.env.SCENE_MOTION_WORKSPACE = './pinned-from-environment';
    assert.equal((await configuration({}, home, workingDirectory)).config, undefined);
    delete process.env.SCENE_MOTION_WORKSPACE;
    await writeFile(local, JSON.stringify({ version: 1, projectsRoot: './local-projects' }));
    assert.equal((await configuration({}, home, workingDirectory)).config?.projectsRoot, './local-projects');
    process.env.SCENE_MOTION_CONFIG = shared;
    assert.equal((await configuration({}, home, workingDirectory)).config?.projectsRoot, './shared-projects');
    assert.equal((await configuration({ configPath: '../explicit.json' }, home, workingDirectory)).config?.projectsRoot, './explicit-projects');
    delete process.env.SCENE_MOTION_CONFIG;
    await writeFile(local, '{ invalid');
    await assert.rejects(configuration({}, home, workingDirectory), /Invalid JSON/);
  } finally {
    for (const [index, key] of environmentKeys.entries()) {
      if (original[index] === undefined) delete process.env[key];
      else process.env[key] = original[index];
    }
  }
});

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'scene-motion-core-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'plans');
  const put = async (relative, text) => { const target = path.join(source, relative); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, text); };
  await put('.github/skills/video-launcher/engines.json', JSON.stringify({ engines: { hyperframes: { label: 'HTML', skills: ['common', 'style-skill'] }, remotion: { label: 'React', skills: ['react-skill'] } } }));
  for (const id of ['common', 'style-skill', 'react-skill', 'alt-skill', 'video-launcher', 'video-thumbnail', 'my-channel']) await put(`.github/skills/${id}/SKILL.md`, `---\nname: ${id}\ndescription: Fixture skill\n---\nContent\n`);
  await put('.github/copilot-instructions.md', 'Fixture source rules');
  await put('.github/skills/video-launcher/templates/brief.md', '# Source brief\n');
  await put('.github/skills/video-launcher/templates/shotlist.md', '# Source shotlist\n');
  await put('.github/skills/video-launcher/references/shorts-layout.md', 'Source portrait guidance');
  await put('brand/default.json', JSON.stringify({ fps: 30 }));
  await mkdir(path.join(source, 'engines/hyperframes'), { recursive: true });
  await mkdir(path.join(source, 'engines/remotion'), { recursive: true });
  const card = (id, extra = '') => `---\nstyle: ${id}\ntitle: ${id}\nbest-for: A colon: preserved as prose\nengine: hyperframes\nskills: [style-skill, common]\nalt-engine: remotion\nalt-skills: [alt-skill]\nscaffold: malicious shell text is inert; $(never-run)\nsetup: none\nneeds: []\nformats: [16:9, 9:16]\nreference: none\nlicence: Fixture only\n${extra}---\n# ${id}\n`;
  for (const id of ['kinetic-typography', 'my-channel', 'body-journey-3d', 'opuscar-look']) await put(`styles/${id}.md`, id === 'my-channel' ? card(id).replace('style-skill, common', 'my-channel, common') : card(id));
  // The source channel profile naming 'my-channel' as its rules skill is what makes that style private.
  await put('channels/my-channel/channel.json', JSON.stringify(profile('my-channel', { style: 'my-channel', rules: 'my-channel' })));
  return { root, source, output, put, card, channels: path.join(root, 'channel-store'), workspace: await openWorkspace({ workspace: source, projectsRoot: output, channelsRoot: path.join(root, 'channel-store') }) };
}

test('source contract preserves prose, rejects duplicate keys and resolves alternate bundles separately', async () => {
  const f = await fixture();
  const styles = await f.workspace.listStyles();
  assert.equal(styles.length, 1);
  assert.equal(styles[0].bestFor, 'A colon: preserved as prose');
  assert.deepEqual((await f.workspace.describeStyle('kinetic-typography')).skills.map(x => x.id), ['style-skill', 'common']);
  assert.deepEqual((await f.workspace.describeStyle('kinetic-typography', 'remotion')).skills.map(x => x.id), ['alt-skill', 'react-skill']);
  assert.equal(parseFrontMatter('\uFEFF---\r\r\nstyle: kinetic-typography\r\r\n---\r\n').style, 'kinetic-typography');
  assert.throws(() => parseFrontMatter('---\nstyle: one\nstyle: two\n---'), /Duplicate/);
  assert.throws(() => parseFrontMatter('---\n__proto__: unsafe\n---'), /unsafe/);
  await assert.rejects(f.workspace.describeStyle('kinetic-typography', 'blender'), /supports/);
});

test('visibility policy keeps held/excluded inaccessible even when local private mode is enabled', async () => {
  const f = await fixture();
  await f.put('styles/unreviewed-style.md', f.card('unreviewed-style'));
  await assert.rejects(f.workspace.describeStyle('unreviewed-style'), /unavailable/);
  await assert.rejects(f.workspace.describeStyle('my-channel'), /unavailable/);
  await assert.rejects(f.workspace.getSkill('my-channel'), /unavailable/);
  const local = await openWorkspace({ workspace: f.source, projectsRoot: f.output, includePrivate: true });
  assert.equal((await local.listStyles()).length, 2);
  await assert.rejects(local.describeStyle('body-journey-3d'), /unavailable/);
  await assert.rejects(local.describeStyle('opuscar-look'), /unavailable/);
  assert.equal((await local.getSkill('my-channel')).id, 'my-channel');
});

test('recipe planning is repeatable, records real source changes and writes only planning documents', async () => {
  const f = await fixture();
  const input = { name: 'test-video', style: 'kinetic-typography', format: '9:16', topic: 'Explain a tiny mechanical idea' };
  const first = await f.workspace.planProject(input);
  const second = await f.workspace.planProject(input);
  assert.equal(first.fingerprint, second.fingerprint);
  assert.equal(first.sourceInstructions.executable, false);
  assert.equal(first.width, 1080);
  assert.equal(first.height, 1920);
  assert.equal(first.fps, 30);
  assert(first.gates.every(gate => gate.status === 'pending'));
  await assert.rejects(access(f.output));
  await f.put('styles/kinetic-typography.md', f.card('kinetic-typography').replace('Fixture only', 'Licence changed'));
  assert.notEqual((await f.workspace.planProject(input)).fingerprint, first.fingerprint);
  const result = await f.workspace.createProject(input);
  assert.equal(result.files.length, 7);
  const saved = JSON.parse(await readFile(path.join(result.projectPath, 'scene-motion.plan.json'), 'utf8'));
  assert.equal(saved.stage, 'planned');
  assert.equal(saved.localOnly, true);
  assert.deepEqual(saved.workflow.steps, ['research-script', 'humanize-script', 'fact-check-final-wording', 'script-review', 'voiceover']);
  assert.equal(saved.ending.mode, 'payoff-loop');
  assert.match(saved.ending.instruction, /No like\/subscribe\/comment\/follow end card/);
  const review = await readFile(path.join(result.projectPath, 'docs/script-review.md'), 'utf8');
  assert.match(review, /Status: pending/);
  assert.match(review, /## Humanizer pass/);
  assert.match(review, /## Final-wording fact check/);
  assert.match(review, /Changed line IDs: pending/);
  assert.equal((await readFile(path.join(result.projectPath, 'docs/shotlist.md'), 'utf8')), '# Source shotlist\n');
  assert((await readFile(path.join(result.projectPath, 'docs/brief.md'), 'utf8')).includes(input.topic));
  await assert.rejects(f.workspace.createProject(input), /already exists/);
  assert.equal((await readFile(path.join(result.projectPath, 'scene-motion.plan.json'), 'utf8')), JSON.stringify(saved, null, 2) + '\n');
});

test('shared Humanizer workflow is live source data separate from unchanged engine/style bundles', async () => {
  const f = await fixture();
  await f.put('.github/skills/humanizer/SKILL.md', '---\nname: humanizer\ndescription: Fixture prose pass\n---\nOriginal fixture pass.\n');
  await f.put('.github/skills/video-launcher/references/script-humanize.md', '# House pass\nKeep claims and line IDs.\n');
  const detail = await f.workspace.describeStyle('kinetic-typography');
  assert.deepEqual(detail.skills.map(skill => skill.id), ['style-skill', 'common']);
  assert.equal(detail.workflow.appliesTo, 'narrated-or-dialogue');
  assert.equal(detail.workflow.resources.humanizer.path, '.github/skills/humanizer/SKILL.md');
  assert.equal(detail.workflow.resources.humanizer.exists, true);
  assert.equal(detail.workflow.resources.guidance.exists, true);
  assert.equal(detail.workflow.resources.voiceSample, undefined);
  assert.match((await f.workspace.getSkill('humanizer')).content, /Original fixture pass/);
  await f.put('.github/skills/humanizer/SKILL.md', '---\nname: humanizer\ndescription: Fixture prose pass\n---\nUpdated live fixture pass.\n');
  assert.match((await f.workspace.getSkill('humanizer')).content, /Updated live fixture pass/);
  const doctor = await f.workspace.doctor();
  assert(doctor.checks.some(check => check.name === '.github/skills/humanizer/SKILL.md' && check.ok));
  assert(doctor.checks.some(check => check.name === '.github/skills/video-launcher/references/script-humanize.md' && check.ok));
  const plan = await f.workspace.planProject({ name: 'humanized-plan', style: 'kinetic-typography', format: '16:9', topic: 'One clear fact' });
  const steps = plan.steps.map(step => step.id);
  assert(steps.indexOf('research-script') < steps.indexOf('humanize-script'));
  assert(steps.indexOf('humanize-script') < steps.indexOf('fact-check-final-wording'));
  assert(steps.indexOf('fact-check-final-wording') < steps.indexOf('script-review'));
  assert.equal(plan.ending.mode, 'channel-outro');
});

test('missing shared authoring files warn during planning and private channel samples stay opt-in', async () => {
  const f = await fixture();
  const generic = await f.workspace.describeStyle('kinetic-typography');
  assert.equal(generic.workflow.resources.humanizer.exists, false);
  assert(generic.warnings.some(warning => /shared authoring resources/.test(warning)));
  await assert.rejects(f.workspace.describeStyle('my-channel'), /unavailable/);
  await f.put('.github/skills/my-channel/assets/voice-sample.md', 'Private fixture sample.\n');
  const local = await openWorkspace({ workspace: f.source, projectsRoot: f.output, includePrivate: true });
  const channel = await local.describeStyle('my-channel');
  assert.deepEqual(channel.workflow.resources.voiceSample, { path: '.github/skills/my-channel/assets/voice-sample.md', exists: true });
  assert.equal((await local.describeStyle('kinetic-typography')).workflow.resources.voiceSample, undefined);
  assert.equal((await f.workspace.listStyles()).some(style => style.id === 'my-channel'), false);
});

test('invalid input, output-in-source and traversal are rejected before writes', async () => {
  const f = await fixture();
  const input = { name: 'test-video', style: 'kinetic-typography', format: '16:9', topic: 'Test' };
  for (const name of ['../escape', 'UPPERCASE', '-option', 'a--b', 'a'.repeat(65)]) await assert.rejects(f.workspace.createProject({ ...input, name }));
  await assert.rejects(f.workspace.planProject({ ...input, format: '1:1' }), /supports/);
  await assert.rejects(f.workspace.getSkill('../escape'));
  await assert.rejects(openWorkspace({ workspace: f.source, projectsRoot: path.join(f.source, 'projects') }), /outside/);
  await assert.rejects(access(f.output));
});

test('junction escapes cannot expose external skill content or redirect output writes', async () => {
  const f = await fixture();
  const outside = path.join(f.root, 'external');
  await mkdir(outside);
  await writeFile(path.join(outside, 'SKILL.md'), 'External secret');
  await symlink(outside, path.join(f.source, '.github/skills/escape-skill'), process.platform === 'win32' ? 'junction' : 'dir');
  await f.put('styles/kinetic-typography.md', f.card('kinetic-typography').replace('style-skill, common', 'escape-skill'));
  await assert.rejects(f.workspace.describeStyle('kinetic-typography'), /Symbolic link leaves/);
  await f.put('styles/kinetic-typography.md', f.card('kinetic-typography'));
  await symlink(outside, f.output, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.workspace.createProject({ name: 'cannot-write', style: 'kinetic-typography', format: '16:9', topic: 'Test' }), /symbolic link or junction/);
  await assert.rejects(access(path.join(outside, 'cannot-write')));
});

test('relative configuration is resolved against its own file; explicit options take precedence', async () => {
  const f = await fixture();
  const configPath = path.join(f.root, 'scene-motion.config.json');
  await writeFile(configPath, JSON.stringify({ version: 1, sourceWorkspace: './source', projectsRoot: './from-config', includePrivate: true }));
  const fromConfig = await openWorkspace({ configPath });
  assert.equal(fromConfig.projectsRoot, path.join(f.root, 'from-config'));
  assert.equal((await fromConfig.listStyles()).length, 2);
  const explicit = await openWorkspace({ configPath, projectsRoot: f.output, includePrivate: false });
  assert.equal(explicit.projectsRoot, f.output);
  assert.equal((await explicit.listStyles()).length, 1);
});

test('channel export defaults remain separate from design dimensions and override generic tokens', async () => {
  const f = await fixture();
  await f.put('brand/default.json', JSON.stringify({ fps: 24, formats: { vertical: [720, 1280] } }));
  await f.put('channels/my-channel/channel.json', JSON.stringify(profile('my-channel', { style: 'my-channel', rules: 'my-channel', formats: { short: { design: [1080, 1920], export: [2160, 3840], fps: 30 } } })));
  const generic = await f.workspace.planProject({ name: 'generic', style: 'kinetic-typography', format: '9:16', topic: 'Test' });
  assert.equal(generic.width, 720);
  assert.equal(generic.fps, 24);
  assert.equal(generic.exportWidth, null);
  const local = await openWorkspace({ workspace: f.source, projectsRoot: f.output, includePrivate: true });
  const channel = await local.planProject({ name: 'channel', style: 'my-channel', format: '9:16', topic: 'Test' });
  assert.equal(channel.width, 1080);
  assert.equal(channel.exportWidth, 2160);
  assert.equal(channel.exportHeight, 3840);
  assert.equal(channel.fps, 30);
});

const workflowsFile = () => JSON.stringify({ schemaVersion: 1,
  steps: { brief: 'Agree the brief and format.', source: 'Find licensed sources.', review: 'Script and shotlist review before voice.' },
  workflows: {
    'explainer-short': { title: 'Explainer Short', summary: 'A vertical explainer.', formats: ['9:16'], defaultStyle: 'kinetic-typography', styles: ['kinetic-typography', 'my-channel'], skills: ['video-reference', 'my-channel'], steps: ['brief', 'review'] },
    'talking-comedy': { title: 'Talking comedy', summary: 'Private-only style.', formats: ['16:9', '9:16'], defaultStyle: 'my-channel', styles: ['my-channel'], skills: [], steps: ['brief'] },
    'source-assets': { title: 'Source assets', summary: 'Any style.', formats: ['16:9', '9:16'], defaultStyle: null, styles: [], skills: ['asset-sourcing'], steps: ['source'], scaffold: 'folder' }
  } });
const profile = (id, extra = {}) => ({ schemaVersion: 1, id, name: `Show ${id}`, style: 'kinetic-typography', formats: { long: { design: [1920, 1080], export: [3840, 2160], fps: 30 }, short: { design: [1080, 1920], export: [2160, 3840], fps: 60 } }, ...extra });

test('named workflows show only visible styles and unlock their skills without exposing private bundles', async () => {
  const f = await fixture();
  assert.deepEqual(await f.workspace.listWorkflows(), [], 'a missing catalogue is not an error');
  await f.put('workflows/workflows.json', workflowsFile());
  for (const id of ['video-reference', 'asset-sourcing', 'production-handoff']) await f.put(`.github/skills/${id}/SKILL.md`, `---\nname: ${id}\ndescription: Fixture\n---\n`);
  await assert.rejects(f.workspace.getSkill('unlisted-skill'), /SKILL_UNAVAILABLE|unavailable|outside/);
  assert.equal((await f.workspace.getSkill('production-handoff')).id, 'production-handoff', 'handoff is shared by every film');
  const listed = await f.workspace.listWorkflows();
  assert.deepEqual(listed.map(workflow => workflow.id), ['explainer-short', 'source-assets']);
  const explainer = listed.find(workflow => workflow.id === 'explainer-short');
  assert.deepEqual(explainer.styles, ['kinetic-typography']);
  assert.deepEqual(explainer.skills, ['video-reference']);
  assert.equal(explainer.scaffold, 'style');
  assert.equal((await f.workspace.describeWorkflow('source-assets')).scaffold, 'folder');
  assert.deepEqual((await f.workspace.listWorkflows({ format: '16:9' })).map(workflow => workflow.id), ['source-assets']);
  const detail = await f.workspace.describeWorkflow('explainer-short');
  assert.deepEqual(detail.steps, [{ id: 'brief', instruction: 'Agree the brief and format.' }, { id: 'review', instruction: 'Script and shotlist review before voice.' }]);
  await assert.rejects(f.workspace.describeWorkflow('talking-comedy'), /unavailable/);
  assert.equal((await f.workspace.getSkill('video-reference')).id, 'video-reference');
  assert.equal((await f.workspace.getSkill('asset-sourcing')).id, 'asset-sourcing');
  await assert.rejects(f.workspace.getSkill('my-channel'), /unavailable/);
  const local = await openWorkspace({ workspace: f.source, projectsRoot: f.output, channelsRoot: f.channels, includePrivate: true });
  assert.deepEqual((await local.listWorkflows()).map(workflow => workflow.id), ['explainer-short', 'source-assets', 'talking-comedy']);
  const report = await f.workspace.doctor();
  assert.equal(report.counts.workflows, 2);
  assert.equal(report.channelsRoot, f.channels);
  await f.put('workflows/workflows.json', JSON.stringify({ schemaVersion: 1, steps: {}, workflows: { broken: { title: 'Broken', summary: 'x', formats: ['16:9'], defaultStyle: null, styles: [], skills: [], steps: ['missing'] } } }));
  await assert.rejects(f.workspace.listWorkflows(), /Unknown step/);
});

test('channel store saves only to the user store, hides source channels in public mode and lets the user store win', async () => {
  const f = await fixture();
  await f.put('workflows/workflows.json', workflowsFile());
  await f.put('channels/my-channel/channel.json', JSON.stringify(profile('my-channel', { style: 'my-channel', rules: 'my-channel', identity: { name: 'Personal', palette: { ink: '#112233' } }, cast: { extra: true } })));
  await f.put('channels/_template/channel.json', JSON.stringify(profile('template')));
  assert.deepEqual(await f.workspace.listChannels(), []);
  await assert.rejects(f.workspace.describeChannel('my-channel'), /not found/);
  const saved = await f.workspace.saveChannel(profile('my-show', { identity: { logo: 'C:/logos/mine.png' }, series: [{ id: 'one' }] }));
  assert.equal(saved.path, path.join(f.channels, 'my-show', 'channel.json'));
  assert.equal(saved.created, true);
  assert.deepEqual(JSON.parse(await readFile(saved.path, 'utf8')).series, [{ id: 'one' }], 'channel-specific keys pass through');
  await assert.rejects(access(path.join(f.source, 'channels', 'my-show')));
  assert.deepEqual((await f.workspace.listChannels()).map(channel => [channel.id, channel.source]), [['my-show', 'user']]);
  const described = await f.workspace.describeChannel('my-show');
  assert(described.warnings.some(warning => /Logo paths are recorded/.test(warning)));
  await assert.rejects(f.workspace.createChannel({ id: 'my-show', name: 'Again', style: 'kinetic-typography' }), /already exists/);
  const updated = await f.workspace.saveChannel(profile('my-show', { name: 'Renamed' }));
  assert.equal(updated.created, false);
  await assert.rejects(f.workspace.saveChannel(profile('bad-colour', { identity: { palette: { ink: 'red' } } })), /INVALID_CHANNEL|palette/);
  await assert.rejects(f.workspace.saveChannel(profile('bad-ground', { identity: { ground: 'Paper Texture!' } })), /INVALID_CHANNEL|ground/);
  await assert.rejects(f.workspace.saveChannel(profile('unknown-ground', { identity: { ground: 'unknown-paper' } })), /INVALID_CHANNEL|ground/);
  await assert.rejects(f.workspace.saveChannel(JSON.parse('{"schemaVersion":1,"id":"x","name":"x","style":"x","formats":{"long":{"design":[1920,1080],"export":[1920,1080],"fps":30}},"__proto__":{"polluted":true}}')), /__proto__/);
  await assert.rejects(f.workspace.saveChannel(profile('../escape')));
  const created = await f.workspace.createChannel({ id: 'new-show', name: 'New Show', workflow: 'explainer-short' });
  assert.equal(created.profile.style, 'kinetic-typography');
  assert.equal(created.profile.defaultFormat, 'short');
  assert.equal(created.profile.private, true);
  const local = await openWorkspace({ workspace: f.source, projectsRoot: f.output, channelsRoot: f.channels, includePrivate: true });
  assert.deepEqual((await local.listChannels()).map(channel => [channel.id, channel.source]), [['my-channel', 'workspace'], ['my-show', 'user'], ['new-show', 'user']]);
  assert.equal((await local.describeChannel('my-channel')).profile.cast.extra, true);
  await local.saveChannel(profile('my-channel', { name: 'My override' }));
  const merged = await local.listChannels();
  assert.equal(merged.find(channel => channel.id === 'my-channel').source, 'user');
  assert.equal(merged.find(channel => channel.id === 'my-channel').overridesWorkspace, true);
  assert.equal((await local.describeChannel('my-channel')).profile.name, 'My override');
  assert.equal((await f.workspace.doctor()).counts.channels, 3);
});

test('channel stores inside the source workspace are rejected from options, environment and config', async () => {
  const f = await fixture();
  await assert.rejects(openWorkspace({ workspace: f.source, projectsRoot: f.output, channelsRoot: path.join(f.source, 'channels') }), /channel profile store outside/);
  await assert.rejects(openWorkspace({ workspace: f.source, projectsRoot: f.output, channelsRoot: f.root }), /channel profile store outside/);
  const previous = process.env.SCENE_MOTION_CHANNELS;
  process.env.SCENE_MOTION_CHANNELS = path.join(f.source, 'private-store');
  try {
    await assert.rejects(openWorkspace({ workspace: f.source, projectsRoot: f.output }), /channel profile store outside/);
    assert.equal((await openWorkspace({ workspace: f.source, projectsRoot: f.output, isolatedConfig: true, channelsRoot: f.channels })).channelsRoot, f.channels);
  } finally { if (previous === undefined) delete process.env.SCENE_MOTION_CHANNELS; else process.env.SCENE_MOTION_CHANNELS = previous; }
  const configPath = path.join(f.root, 'scene-motion.config.json');
  await writeFile(configPath, JSON.stringify({ version: 1, sourceWorkspace: './source', projectsRoot: './plans', channelsRoot: './source/channels' }));
  await assert.rejects(openWorkspace({ configPath }), /channel profile store outside/);
  await writeFile(configPath, JSON.stringify({ version: 1, sourceWorkspace: './source', projectsRoot: './plans', channelsRoot: './my-channels' }));
  assert.equal((await openWorkspace({ configPath })).channelsRoot, path.join(f.root, 'my-channels'));
});

test('plans take style, format, dimensions and steps from a channel and named workflow', async () => {
  const f = await fixture();
  await f.put('workflows/workflows.json', workflowsFile());
  await f.workspace.saveChannel(profile('my-show', { defaultFormat: 'short', defaultWorkflow: 'explainer-short', workflows: ['explainer-short'], voice: { name: 'af_heart', speed: 1.1 }, identity: { name: 'My Show', palette: { ink: '#112233' }, ground: 'blueprint' } }));
  const plan = await f.workspace.planProject({ name: 'channel-video', topic: 'How a lever works', channel: 'my-show' });
  assert.equal(plan.channel.identity.ground, 'blueprint');
  assert.equal(plan.style.id, 'kinetic-typography');
  assert.equal(plan.format, '9:16');
  assert.deepEqual([plan.width, plan.height, plan.exportWidth, plan.exportHeight, plan.fps], [1080, 1920, 2160, 3840, 60]);
  assert.equal(plan.dimensionsSource, 'channel:my-show#formats.short');
  assert.deepEqual(plan.selection, { style: 'channel', format: 'channel' });
  assert.equal(plan.channel.voice.name, 'af_heart');
  assert.equal(plan.namedWorkflow.id, 'explainer-short');
  assert.deepEqual(plan.namedWorkflow.steps.map(step => step.id), ['brief', 'review']);
  assert.deepEqual(plan.skills.map(skill => skill.id), ['style-skill', 'common'], 'style bundle pins stay unchanged');
  const fromWorkflow = await f.workspace.planProject({ name: 'workflow-video', topic: 'Test', workflow: 'explainer-short' });
  assert.deepEqual(fromWorkflow.selection, { style: 'workflow', format: 'workflow' });
  assert.equal(fromWorkflow.channel, undefined);
  await assert.rejects(f.workspace.planProject({ name: 'wrong-format', topic: 'Test', workflow: 'explainer-short', format: '16:9' }), /workflow supports/);
  await assert.rejects(f.workspace.planProject({ name: 'no-style', topic: 'Test', workflow: 'source-assets', format: '16:9' }), /no default style/);
  const anyStyle = await f.workspace.planProject({ name: 'any-style', topic: 'Test', workflow: 'source-assets', style: 'kinetic-typography', format: '16:9' });
  assert.equal(anyStyle.namedWorkflow.id, 'source-assets');
  await assert.rejects(f.workspace.planProject({ name: 'missing', topic: 'Test', channel: 'not-saved' }), /not found/);
  await assert.rejects(f.workspace.planProject({ name: 'bare', topic: 'Test' }), /Choose a style/);
  const created = await f.workspace.createProject({ name: 'channel-video', topic: 'How a lever works', channel: 'my-show' });
  const written = JSON.parse(await readFile(path.join(created.projectPath, 'scene-motion.plan.json'), 'utf8'));
  assert.equal(written.channel.id, 'my-show');
  assert.equal(written.namedWorkflow.id, 'explainer-short');
  const recipe = await readFile(path.join(created.projectPath, 'docs/production-recipe.md'), 'utf8');
  assert.match(recipe, /## Channel profile/);
  assert.match(recipe, /## Named workflow: Explainer Short/);
  assert.match(recipe, /1\. brief: Agree the brief and format\./);
  assert.match(await readFile(path.join(created.projectPath, 'docs/brief.md'), 'utf8'), /\| Named workflow \| Explainer Short \(explainer-short\) \|/);
});

test('assembly prefers its workflow style and carries its 4K Foley delivery through the saved plan', async () => {
  const f = await fixture();
  await f.put('styles/cinematic-assembly.md', f.card('cinematic-assembly')
    .replace('engine: hyperframes', 'engine: remotion')
    .replace('alt-engine: remotion\nalt-skills: [alt-skill]\n', '')
    .replace('formats: [16:9, 9:16]', 'formats: [9:16]'));
  await f.put('.github/skills/cinematic-assembly-short/SKILL.md', '# Assembly skill');
  const catalogue = JSON.parse(workflowsFile());
  const delivery = { export: [2160, 3840], voiceover: 'none' };
  catalogue.workflows['cinematic-assembly-short'] = {
    title: 'Cinematic assembly Short', summary: 'A portrait assembly delivered with timed Foley.',
    formats: ['9:16'], defaultStyle: 'cinematic-assembly', preferDefaultStyle: true, delivery,
    styles: ['cinematic-assembly'], skills: ['cinematic-assembly-short', 'remote-render'], steps: ['brief', 'review']
  };
  await f.put('workflows/workflows.json', JSON.stringify(catalogue));
  const listed = (await f.workspace.listWorkflows()).find(workflow => workflow.id === 'cinematic-assembly-short');
  assert.equal(listed.preferDefaultStyle, true);
  assert.deepEqual(listed.delivery, delivery);
  assert.deepEqual((await f.workspace.describeWorkflow(listed.id)).skills.map(skill => skill.id), ['cinematic-assembly-short']);
  assert.equal((await f.workspace.getSkill('cinematic-assembly-short')).content, '# Assembly skill');
  await assert.rejects(f.workspace.getSkill('remote-render'), /unavailable/);

  await f.workspace.saveChannel(profile('my-show', {
    defaultWorkflow: listed.id, workflows: [listed.id], voice: { name: 'af_heart' },
    formats: { short: { design: [720, 1280], export: [1440, 2560], fps: 60 } }
  }));
  const input = { name: 'assembly-audit', topic: 'How a display stand comes together', channel: 'my-show' };
  const { projectPath, plan } = await f.workspace.createProject(input);
  assert.equal(plan.style.id, 'cinematic-assembly');
  assert.equal(plan.engine, 'remotion');
  assert.equal(plan.selection.style, 'workflow');
  assert.deepEqual([plan.width, plan.height, plan.exportWidth, plan.exportHeight, plan.fps], [720, 1280, 2160, 3840, 60]);
  assert.match(plan.dimensionsSource, /workflows\.json#workflows\.cinematic-assembly-short\.delivery\.export/);
  assert.equal(plan.channel.voice.name, 'af_heart');
  assert.deepEqual(plan.namedWorkflow.delivery, delivery);
  assert.equal(plan.namedWorkflow.preferDefaultStyle, true);
  assert.equal(plan.steps.find(step => step.id === 'runtime-scaffold').state, 'available');
  assert.match(plan.gates.find(gate => gate.id === 'audio').requirement, /Foley onset/);
  const saved = JSON.parse(await readFile(path.join(projectPath, 'scene-motion.plan.json'), 'utf8'));
  assert.deepEqual(saved.namedWorkflow.delivery, delivery);
  const brief = await readFile(path.join(projectPath, 'docs/brief.md'), 'utf8');
  assert.match(brief, /\| Export dimensions \| 2160 × 3840 \|/);
  assert.match(brief, /\| Voiceover \| None by default\. Use timed Foley\./);
  const recipe = await readFile(path.join(projectPath, 'docs/production-recipe.md'), 'utf8');
  assert.match(recipe, /Voice option when narration is selected: af_heart/);

  const explicit = await f.workspace.planProject({ ...input, style: 'kinetic-typography' });
  assert.equal(explicit.style.id, 'kinetic-typography');
  assert.equal(explicit.selection.style, 'explicit');
  const workflowOnly = await f.workspace.planProject({ name: 'assembly-workflow-only', topic: input.topic, workflow: listed.id });
  assert.deepEqual([workflowOnly.width, workflowOnly.height, workflowOnly.exportWidth, workflowOnly.exportHeight], [1080, 1920, 2160, 3840]);

  const entry = catalogue.workflows[listed.id];
  entry.defaultStyle = null;
  await f.put('workflows/workflows.json', JSON.stringify(catalogue));
  await assert.rejects(f.workspace.listWorkflows(), /preferDefaultStyle needs a defaultStyle/);
  entry.defaultStyle = 'cinematic-assembly';
  entry.delivery.export = [63, 3840];
  await f.put('workflows/workflows.json', JSON.stringify(catalogue));
  await assert.rejects(f.workspace.listWorkflows(), /delivery\.export\.0/);
});

test('private channel styles read channels/<id>/ profiles and voice samples before legacy skill assets', async () => {
  const f = await fixture();
  await f.put('channels/my-channel/channel.json', JSON.stringify(profile('my-channel', { style: 'my-channel', rules: 'my-channel' })));
  await f.put('channels/my-channel/voice-sample.md', 'Private sample.\n');
  await f.put('.github/skills/my-channel/assets/channel.json', JSON.stringify({ formats: { short: { design: [720, 1280], export: [720, 1280], fps: 24 } } }));
  const local = await openWorkspace({ workspace: f.source, projectsRoot: f.output, channelsRoot: f.channels, includePrivate: true });
  const plan = await local.planProject({ name: 'private-video', style: 'my-channel', format: '9:16', topic: 'Test' });
  assert.equal(plan.dimensionsSource, 'channels/my-channel/channel.json#formats.short');
  assert.equal(plan.exportWidth, 2160);
  assert.deepEqual(plan.workflow.resources.voiceSample, { path: 'channels/my-channel/voice-sample.md', exists: true });
});

test('named plans keep explicit inputs, use compatible source defaults and preserve a workflow with no default style', async () => {
  const f = await fixture();
  const catalogue = JSON.parse(workflowsFile());
  catalogue.workflows['no-style-default'] = {
    title: 'Browse approaches', summary: 'Use a channel when no style is specified.', formats: ['4:5', '16:9', '9:16'],
    defaultStyle: null, styles: ['tile-explainer'], skills: [], steps: ['brief']
  };
  await f.put('styles/tile-explainer.md', f.card('tile-explainer'));
  await f.put('workflows/workflows.json', JSON.stringify(catalogue));
  await f.workspace.saveChannel(profile('short-show', { defaultFormat: 'short' }));
  await f.workspace.saveChannel(profile('undecided-show'));
  const short = await f.workspace.planProject({ name: 'default-short', topic: 'Test', channel: 'short-show' });
  assert.equal(short.namedWorkflow.id, 'explainer-short');
  assert.equal(short.format, '9:16');
  const landscape = await f.workspace.planProject({ name: 'explicit-landscape', topic: 'Test', channel: 'short-show', format: '16:9' });
  assert.equal(landscape.namedWorkflow, undefined);
  assert.equal(landscape.format, '16:9');
  assert.equal((await f.workspace.describeWorkflow('no-style-default')).defaultStyle, null);
  const fallback = await f.workspace.planProject({ name: 'channel-fallback', topic: 'Test', channel: 'undecided-show', workflow: 'no-style-default' });
  assert.equal(fallback.style.id, 'kinetic-typography');
  assert.equal(fallback.format, '16:9');
  assert.deepEqual(fallback.selection, { style: 'channel', format: 'workflow' });
});

test('private channel guidance and voice references stay bound to the selected source profile', async () => {
  const f = await fixture();
  const guide = 'projects/earth-show/AGENTS.md';
  const sample = 'channels/earth-show/voice-sample.md';
  await f.put('channels/earth-show/channel.json', JSON.stringify(profile('earth-show', { voiceSample: sample, guidance: guide, references: [{ path: 'projects/earth-show/first-film', style: 'kinetic-typography', note: 'Design reference.' }] })));
  await f.put(sample, 'Earth Show voice sample.');
  await f.put(guide, 'Earth Show production guidance.');
  await f.put('channels/own-rules/channel.json', JSON.stringify(profile('own-rules', { rules: 'own-rules' })));
  await f.put('.github/skills/own-rules/SKILL.md', 'Private channel rules.');
  await f.workspace.saveChannel(profile('unrelated', { voiceSample: sample }));
  assert.equal((await f.workspace.describeChannel('unrelated')).voiceSample, null);
  await assert.rejects(f.workspace.describeChannel('earth-show'), /not found/);
  const local = await openWorkspace({ workspace: f.source, projectsRoot: f.output, channelsRoot: f.channels, includePrivate: true });
  assert.equal((await local.describeChannel('unrelated')).voiceSample, null, 'one profile cannot resolve another channel’s sample');
  const channel = await local.describeChannel('earth-show');
  assert.deepEqual(channel.voiceSample, { path: sample, exists: true });
  assert.deepEqual(channel.guidance, { path: guide, exists: true });
  const custom = await local.describeChannel('own-rules');
  assert.deepEqual(custom.rules, { id: 'own-rules', path: '.github/skills/own-rules/SKILL.md', exists: true });
  await assert.rejects(local.getSkill('own-rules'), /outside/);
  await symlink(path.join(f.source, 'channels', 'earth-show'), path.join(f.source, 'channels', 'own-rules', 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  await f.put('channels/own-rules/channel.json', JSON.stringify(profile('own-rules', { voiceSample: 'channels/own-rules/alias/voice-sample.md' })));
  assert.equal((await local.describeChannel('own-rules')).voiceSample, null, 'a junction cannot redirect an owned sample');
  await local.saveChannel(profile('earth-show', { guidance: guide }));
  assert.equal((await local.describeChannel('earth-show')).guidance, undefined, 'a user profile override does not import private source guidance');
});

test('channel guidance comes from any source profile, and a missing file only warns', async () => {
  const f = await fixture();
  await f.put('channels/other-show/channel.json', JSON.stringify(profile('other-show', { guidance: 'notes/other-show.md' })));
  await f.put('channels/no-guide/channel.json', JSON.stringify(profile('no-guide')));
  await f.put('channels/lost-guide/channel.json', JSON.stringify(profile('lost-guide', { guidance: 'notes/missing.md' })));
  await f.put('notes/other-show.md', 'Own production guidance.');
  const local = await openWorkspace({ workspace: f.source, projectsRoot: f.output, channelsRoot: f.channels, includePrivate: true });
  const other = await local.describeChannel('other-show');
  assert.deepEqual(other.guidance, { path: 'notes/other-show.md', exists: true });
  assert.equal(other.warnings.some(warning => /Channel guidance/.test(warning)), false);
  assert.deepEqual((await local.planProject({ name: 'guided', topic: 'Test', channel: 'other-show', format: '16:9' })).channel.guidance, { path: 'notes/other-show.md', exists: true });
  assert.equal((await local.describeChannel('no-guide')).guidance, undefined);
  const lost = await local.describeChannel('lost-guide');
  assert.deepEqual(lost.guidance, { path: 'notes/missing.md', exists: false });
  assert(lost.warnings.includes("Channel guidance 'notes/missing.md' is missing or is not a bounded, unlinked source file."));
});

test('a rules skill is private only because a source channel profile names it', async () => {
  const f = await fixture();
  await f.put('styles/other-show.md', f.card('other-show').replace('style-skill, common', 'other-show, common'));
  await f.put('.github/skills/other-show/SKILL.md', '---\nname: other-show\ndescription: Fixture rules\n---\nRules\n');
  const open = includePrivate => openWorkspace({ workspace: f.source, projectsRoot: f.output, channelsRoot: f.channels, includePrivate });
  const isPrivate = async () => {
    const local = await open(true);
    const tier = (await local.doctor()).counts.private;
    const listed = (await local.listStyles()).some(style => style.id === 'other-show');
    return { tier, listed };
  };
  await (await open(false)).saveChannel(profile('user-show', { rules: 'other-show' }));
  assert.deepEqual(await isPrivate(), { tier: 1, listed: false }, 'a user-store profile does not make a style private');
  await assert.rejects((await open(false)).getSkill('other-show'), /outside the visible style bundles/);
  await f.put('channels/other-show/channel.json', JSON.stringify(profile('other-show', { rules: 'other-show', private: false })));
  assert.deepEqual(await isPrivate(), { tier: 1, listed: false }, 'a public profile does not make its rules private');
  await f.put('channels/other-show/channel.json', JSON.stringify(profile('other-show', { rules: 'other-show' })));
  assert.deepEqual(await isPrivate(), { tier: 2, listed: true });
  const local = await open(true);
  const style = await local.describeStyle('other-show');
  assert.equal(style.disposition.tier, 'private');
  assert.match(style.disposition.reason, /Personal channel identity/);
  assert.equal((await local.getSkill('other-show')).id, 'other-show');
  const ordinary = await open(false);
  await assert.rejects(ordinary.describeStyle('other-show'), /unavailable/);
  await assert.rejects(ordinary.getSkill('other-show'), /unavailable in public mode/);
});

test('pinned source connections ignore unrelated malformed cwd config, while explicit config errors remain visible', async () => {
  const f = await fixture();
  const configPath = path.join(f.root, 'scene-motion.config.json');
  await writeFile(configPath, '{broken');
  const moduleUrl = new URL('../packages/core/dist/index.js', import.meta.url).href;
  const script = `import {openWorkspace} from ${JSON.stringify(moduleUrl)}; const ws = await openWorkspace(${JSON.stringify({ workspace: f.source, projectsRoot: f.output, includePrivate: false })}); process.stdout.write(JSON.stringify(await ws.listStyles()));`;
  const env = { ...process.env };
  delete env.SCENE_MOTION_CONFIG;
  const styles = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: f.root, env, encoding: 'utf8', windowsHide: true }));
  assert.equal(styles.length, 1);
  await assert.rejects(openWorkspace({ configPath, workspace: f.source, projectsRoot: f.output }), /Invalid JSON/);
});

test('pack output protection resolves source junction aliases without requiring a connected source', async () => {
  const f = await fixture();
  const alias = path.join(f.root, 'source-alias');
  await symlink(f.source, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(openPackStore({ workspace: alias, projectsRoot: path.join(f.root, 'drafts'), packsRoot: path.join(f.source, 'packs') }), /outside and separate/);
  await assert.rejects(openPackStore({ workspace: alias, projectsRoot: path.join(f.source, 'drafts'), packsRoot: path.join(f.root, 'packs') }), /outside and separate/);
  await assert.rejects(access(path.join(f.source, 'packs')));
  const disconnected = await openPackStore({ workspace: path.join(f.root, 'missing-source'), projectsRoot: path.join(f.root, 'drafts'), packsRoot: path.join(f.root, 'packs') });
  assert.deepEqual(await disconnected.list(), []);
});

test('explicit editor pack settings ignore unrelated cwd config while selected configs remain strict', async () => {
  const f = await fixture();
  const configPath = path.join(f.root, 'scene-motion.config.json');
  await writeFile(configPath, '{malformed');
  const moduleUrl = new URL('../packages/core/dist/index.js', import.meta.url).href;
  const options = { projectsRoot: path.join(f.root, 'drafts'), packsRoot: path.join(f.root, 'packs'), skipCwdConfig: true };
  const script = `import {openPackStore} from ${JSON.stringify(moduleUrl)}; const store = await openPackStore(${JSON.stringify(options)}); process.stdout.write(JSON.stringify(await store.list()));`;
  const env = { ...process.env };
  for (const name of ['SCENE_MOTION_CONFIG', 'SCENE_MOTION_WORKSPACE', 'SCENE_MOTION_PROJECTS', 'SCENE_MOTION_PACKS']) delete env[name];
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: f.root, env, encoding: 'utf8', windowsHide: true })), []);
  await assert.rejects(openPackStore({ ...options, configPath }), /Invalid JSON/);
});
