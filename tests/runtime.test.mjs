import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { access, link, mkdir, mkdtemp, readFile, readdir, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SceneMotionWorkspace, ProductionRuntime, executeRuntimeJob } from '../packages/core/dist/index.js';

const KIT = '.github/skills/explainer-kit/kit';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function fixture(t, { style = 'tile-explainer', audioMode = 'silent', qualityGuides = false, channelVoice, voiceProbe = false } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'scene-motion-runtime-test-'));
  t.after(async () => {
    assert(path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep));
    assert(path.basename(directory).startsWith('scene-motion-runtime-test-'));
    await rm(directory, { recursive: true, force: true });
  });
  const source = path.join(directory, 'source');
  const projects = path.join(directory, 'projects');
  const installed = path.join(directory, 'installed', 'hyperframes');
  const put = async (root, relative, content) => {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
    return target;
  };
  const sourceFile = (relative, content) => put(source, relative, content);
  await sourceFile('.github/copilot-instructions.md', '# Fixture rules\nUse deterministic local resources.\n');
  await sourceFile('brand/default.json', JSON.stringify({ fps: 30, voice: { default: 'af_heart' } }));
  await sourceFile('.github/skills/video-launcher/engines.json', JSON.stringify({ engines: { hyperframes: { label: 'Fixture HTML engine', skills: ['hyperframes'] } } }));
  for (const skill of ['video-launcher', 'video-thumbnail', 'explainer-kit', 'hyperframes']) {
    await sourceFile(`.github/skills/${skill}/SKILL.md`, `---\nname: ${skill}\ndescription: Fixture workflow\n---\n# ${skill}\n`);
  }
  await sourceFile('.github/skills/video-launcher/templates/brief.md', '# Brief\nFixture goal.\n');
  await sourceFile('.github/skills/video-launcher/templates/shotlist.md', '# Shotlist\nA moving gear.\n');
  await sourceFile('.github/skills/video-launcher/references/shorts-layout.md', '# Portrait fixture guide\n');
  await sourceFile('.github/skills/video-launcher/references/script-humanize.md', '# Humanize, then fact-check\nPreserve line tags, claims and anchors.\n');
  if (qualityGuides) {
    await sourceFile('.github/skills/video-launcher/references/production-quality.md', '# Production quality\nRecord actual native motion and the current review scope.\n');
    await sourceFile('.github/skills/video-launcher/references/render-quality.md', '# Render quality\nCheck encoded typography and decode.\n');
  }
  await sourceFile('.github/skills/humanizer/SKILL.md', '---\nname: humanizer\ndescription: Fixture editorial pass\n---\nUse file mode.\n');
  const card = (id) => `---\nstyle: ${id}\ntitle: Fixture ${id}\nbest-for: Explaining a mechanism\nengine: hyperframes\nskills: [explainer-kit, video-thumbnail]\nscaffold: Never execute this source prose\nsetup: none\nneeds: [${KIT}/assets/lib.js, ${KIT}/assets/shared.css, ${KIT}/tools/kit.py]\nformats: [16:9, 9:16]\nreference: none\nlicence: Fixture only\n---\n# Fixture card\n`;
  await sourceFile('styles/tile-explainer.md', card('tile-explainer'));
  await sourceFile('styles/kinetic-typography.md', card('kinetic-typography'));
  await sourceFile(`${KIT}/assets/lib.js`, '/* Fixture kit library, never executed. */\nwindow.K = {};\n');
  await sourceFile(`${KIT}/assets/shared.css`, ':root { --ink: #1d2433; --ground: #eef1f5; }\n');
  await sourceFile(`${KIT}/tools/kit.py`, '# Fixture helper. Tests never invoke this script.\n');
  await sourceFile('audio/tts.py', voiceProbe ? "console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = 23;\n" : '# Fixture voice helper. Tests never invoke synthesis.\n');
  await sourceFile('audio/pyproject.toml', '[project]\nname = "fixture-audio"\nversion = "0.0.0"\n');
  await sourceFile('audio/uv.lock', 'version = 1\n');
  await mkdir(path.join(source, 'engines', 'hyperframes'), { recursive: true });
  if (channelVoice) {
    await sourceFile('channels/fixture-channel/channel.json', JSON.stringify({
      schemaVersion: 1, id: 'fixture-channel', name: 'Fixture Channel', style, defaultWorkflow: 'fixture-workflow',
      rules: 'explainer-kit', voice: channelVoice,
      formats: { long: { design: [1920, 1080], export: [1920, 1080], fps: 30 } }
    }));
    await sourceFile('workflows/workflows.json', JSON.stringify({
      schemaVersion: 1, steps: { brief: 'Complete the brief.' },
      workflows: { 'fixture-workflow': { title: 'Fixture workflow', summary: 'Review a tile explainer.', formats: ['16:9'], defaultStyle: style, styles: [style], skills: ['video-launcher'], steps: ['brief'] } }
    }));
  }

  const commandMarker = path.join(directory, 'unexpected-command.txt');
  await put(installed, 'package.json', JSON.stringify({ name: 'hyperframes', version: '0.9.39', type: 'module' }));
  await put(installed, 'bin/hyperframes.mjs', `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(commandMarker)}, 'unexpected');throw new Error('No renderer command belongs in these unit tests.');\n`);
  await put(installed, 'dist/vendor/npm/gsap@3.15.0/dist/gsap.min.js', '/* Fixture pinned GSAP bytes, never executed. */\n');
  const fontBytes = Buffer.from('wOF2 fixture font bytes');
  const fontEntries = [['nunito', [400, 700, 900]], ['inter', [400, 700, 900]], ['jetbrains-mono', [400, 700]]]
    .flatMap(([family, weights]) => weights.map((weight) => [`@fontsource/${family}:${weight}:normal`, `data:font/woff2;base64,${fontBytes.toString('base64')}`]));
  await put(installed, 'dist/fontData.generated-fixture.js', `export const EMBEDDED_FONT_DATA = new Map(${JSON.stringify(fontEntries)});\n`);
  // Executable availability is exercised without launching a browser, Python or FFmpeg.
  const runtimeOptions = { hyperframesPackage: installed, browser: process.execPath, python: process.execPath, ffmpeg: process.execPath, ffprobe: process.execPath };
  const workspace = new SceneMotionWorkspace(source, projects, !!channelVoice, runtimeOptions, path.join(directory, 'profiles'));
  const plan = await workspace.createProject({ name: 'mechanism', style, format: '16:9', topic: 'How a hinge guides motion', ...(channelVoice ? { channel: 'fixture-channel' } : {}) });
  const project = plan.projectPath;
  // Even a gate regression cannot launch a real worker: this path is deliberately absent.
  const runtime = new ProductionRuntime(workspace, path.join(directory, 'worker.cjs'));
  const scaffold = () => runtime.scaffold('mechanism', { audioMode });
  const projectFile = (relative, content) => put(project, relative, content);
  const assertNoCommands = async () => {
    await assert.rejects(access(commandMarker), { code: 'ENOENT' });
    await assert.rejects(access(path.join(projects, '.scene-motion', 'jobs')), { code: 'ENOENT' });
  };
  return { directory, source, projects, installed, sourceFile, project, projectFile, workspace, runtime, scaffold, fontBytes, assertNoCommands };
}

async function writeActualScript(f) {
  await f.projectFile('docs/script.txt', '[s1a] A hinge guides rotation around one axis.\n');
}

test('quality guides and the review record bind to the existing visual review', async (t) => {
  const f = await fixture(t, { qualityGuides: true });
  const reviewPath = 'docs/production-quality.md';
  const qualityGuide = '.github/skills/video-launcher/references/production-quality.md';
  const renderGuide = '.github/skills/video-launcher/references/render-quality.md';
  const authored = '# Fixture evidence\nViewed the representative hinge motion at native size.\n';
  await f.projectFile(reviewPath, authored);
  const scaffolded = await f.scaffold();
  const pins = new Map(scaffolded.manifest.sourcePins.map(pin => [pin.path, pin.sha256]));
  for (const guide of [qualityGuide, renderGuide]) assert.equal(pins.get(guide), hash(await readFile(path.join(f.source, guide))));
  assert.equal(await readFile(path.join(f.project, reviewPath), 'utf8'), authored);
  await writeActualScript(f);
  const scriptReview = await f.runtime.review('mechanism', 'script-shotlist');
  assert(!scriptReview.files.some(file => file.path === reviewPath));
  await f.runtime.approve('mechanism', 'script-shotlist', scriptReview.digest);
  await f.projectFile('index.html', '<!doctype html><title>Fixture proof</title>\n');
  await f.projectFile('snapshots/fixture/proof.png', 'fixture bytes');
  const visual = await f.runtime.review('mechanism', 'visual-delivery');
  assert.equal(visual.files.find(file => file.path === reviewPath)?.sha256, hash(authored));
  await f.runtime.approve('mechanism', 'visual-delivery', visual.digest);
  await f.projectFile(reviewPath, authored + 'The font check remains pending.\n');
  assert.equal((await f.runtime.review('mechanism', 'visual-delivery')).status, 'stale');
  assert.equal((await f.runtime.review('mechanism', 'script-shotlist')).status, 'approved');
  await rm(path.join(f.project, reviewPath));
  await assert.rejects(f.runtime.review('mechanism', 'visual-delivery'), /PRODUCTION_QUALITY_REVIEW_REQUIRED/);
  await f.sourceFile(qualityGuide, '# Changed live guide\n');
  await assert.rejects(f.runtime.start('mechanism', 'build'), /Source changed since scaffolding.*production-quality/);
  await f.assertNoCommands();
});

test('project status shows a planned or scaffolded handoff through the same project ID', async t => {
  const f = await fixture(t);
  const planned = await f.runtime.status('mechanism');
  assert.equal(planned.scaffolded, false);
  assert.equal(planned.manifest, null);
  assert.match(planned.next, /scaffold_project/);
  assert.equal(planned.gates.find(gate => gate.gate === 'script-shotlist')?.status, 'pending');
  await assert.rejects(readFile(path.join(f.project, '.scene-motion/project.json')), { code: 'ENOENT' });

  await f.scaffold();
  const scaffolded = await f.runtime.status('mechanism');
  assert.equal(scaffolded.scaffolded, true);
  assert.equal(scaffolded.manifest.audioMode, 'silent');
  assert.equal(scaffolded.gates.find(gate => gate.gate === 'script-shotlist')?.status, 'pending');
});

test('managed voiceover leaves a channel’s external narration provider to its source workflow', async t => {
  const f = await fixture(t, { audioMode: 'voiceover', channelVoice: { name: 'am_fenrir', source: 'voicecaster' } });
  await assert.rejects(f.scaffold(), /Managed voiceover supports local Kokoro/);
  await assert.rejects(readFile(path.join(f.project, '.scene-motion/project.json')), { code: 'ENOENT' });
});

test('the local tile voice respects channel defaults and reviewed project overrides', async (t) => {
  const channelVoice = { name: 'am_fenrir', lang: 'a', speed: 1.05, pause: 0.45 };
  const f = await fixture(t, { audioMode: 'voiceover', channelVoice, voiceProbe: true });
  const scaffolded = await f.scaffold();
  for (const relative of ['workflows/workflows.json', 'channels/fixture-channel/channel.json']) {
    const pin = scaffolded.manifest.sourcePins.find(entry => entry.path === relative);
    assert.equal(pin?.sha256, hash(await readFile(path.join(f.source, relative))));
  }
  const config = JSON.parse(await readFile(path.join(f.project, 'explainer.json'), 'utf8'));
  assert.deepEqual(config.voice, channelVoice);
  await writeActualScript(f);
  const runVoiceProbe = async (expected) => {
    const review = await f.runtime.review('mechanism', 'script-shotlist');
    await f.runtime.approve('mechanism', 'script-shotlist', review.digest);
    const logs = [];
    await assert.rejects(executeRuntimeJob({
      schemaVersion: 1, sourceWorkspace: f.source, projectsRoot: f.projects, runtime: f.workspace.runtimeOptions,
      project: 'mechanism', step: 'voiceover'
    }, { jobId: randomUUID(), signal: new AbortController().signal, log(line) { logs.push(line); }, progress() {} }), /Runtime command failed \(23\)/);
    const argv = JSON.parse(logs.find(line => line.startsWith('[')));
    assert.deepEqual(argv.slice(3), ['--voice', expected.name, '--lang', expected.lang, '--speed', String(expected.speed),
      '--pause', String(expected.pause), '--engine', 'kokoro', '--remote', 'off', '--words']);
  };
  await runVoiceProbe(channelVoice);
  const override = { name: 'bf_emma', lang: 'b', speed: 1.2, pause: 0.25 };
  await f.projectFile('explainer.json', JSON.stringify({ ...config, voice: override }));
  assert.equal((await f.runtime.review('mechanism', 'script-shotlist')).status, 'stale');
  await runVoiceProbe(override);
  await f.assertNoCommands();
});

test('runtime scaffold pins source bytes, materializes local resources, and preserves an existing planning project', async (t) => {
  const f = await fixture(t);
  const briefBefore = await readFile(path.join(f.project, 'docs/brief.md'));
  const shotlistBefore = await readFile(path.join(f.project, 'docs/shotlist.md'));
  const sourceBefore = await readFile(path.join(f.source, KIT, 'assets', 'lib.js'));
  const result = await f.scaffold();
  assert.equal(result.projectPath, f.project);
  assert.equal(result.manifest.adapter, 'tile-explainer-hyperframes');
  assert.equal(result.manifest.audioMode, 'silent');
  assert.equal(result.manifest.sourceWorkspace, f.source);
  assert(result.manifest.sourcePins.some((pin) => pin.path === `${KIT}/tools/kit.py`));
  assert(result.manifest.sourcePins.some((pin) => pin.path === 'brand/default.json'));
  for (const pin of result.manifest.sourcePins) assert.equal(pin.sha256, hash(await readFile(path.join(f.source, pin.path))));
  for (const resource of result.manifest.materialized) assert.equal(resource.sha256, hash(await readFile(path.join(f.project, resource.path))));
  assert.deepEqual(await readFile(path.join(f.project, 'assets/lib.js')), sourceBefore);
  assert.deepEqual(await readFile(path.join(f.source, KIT, 'assets', 'lib.js')), sourceBefore);
  assert.deepEqual(await readFile(path.join(f.project, 'docs/brief.md')), briefBefore);
  assert.deepEqual(await readFile(path.join(f.project, 'docs/shotlist.md')), shotlistBefore);
  const config = JSON.parse(await readFile(path.join(f.project, 'explainer.json'), 'utf8'));
  assert.equal(config.gsap, 'assets/vendor/gsap.min.js');
  assert.deepEqual(config.styles, ['assets/fonts.css']);
  assert.equal(config.format.width, 1920);
  assert.equal(config.format.height, 1080);
  assert.deepEqual(await readFile(path.join(f.project, 'assets/fonts/nunito-700.woff2')), f.fontBytes);
  assert.deepEqual(await readFile(path.join(f.project, 'assets/fonts/jetbrains-mono-400.woff2')), f.fontBytes);
  assert.equal((await readdir(f.project)).includes('node_modules'), false);
  await f.projectFile('assets/lib.js', 'User-edited library must survive repeat scaffolding.\n');
  await assert.rejects(f.scaffold(), /already has a runtime manifest/i);
  assert.match(await readFile(path.join(f.project, 'assets/lib.js'), 'utf8'), /User-edited library/);
  await f.assertNoCommands();
});

test('scaffold refuses to overwrite a pre-existing project resource', async (t) => {
  const f = await fixture(t);
  await f.projectFile('assets/lib.js', 'Existing project resource.\n');
  await assert.rejects(f.scaffold(), /exist/i);
  assert.equal(await readFile(path.join(f.project, 'assets/lib.js'), 'utf8'), 'Existing project resource.\n');
  await assert.rejects(access(path.join(f.project, '.scene-motion/project.json')), { code: 'ENOENT' });
  await f.assertNoCommands();
});

test('pending and stale script reviews prevent runtime job submission before worker or command execution', async (t) => {
  const f = await fixture(t);
  await f.scaffold();
  await writeActualScript(f);
  assert.equal((await f.runtime.review('mechanism', 'script-shotlist')).status, 'pending');
  await assert.rejects(f.runtime.start('mechanism', 'build'), /AWAITING_REVIEW.*script-shotlist.*pending/);
  const review = await f.runtime.review('mechanism', 'script-shotlist');
  const approved = await f.runtime.approve('mechanism', 'script-shotlist', review.digest);
  assert.equal(approved.status, 'approved');
  await f.projectFile('docs/shotlist.md', '# Revised shotlist\nShow the hinge from another angle.\n');
  assert.equal((await f.runtime.review('mechanism', 'script-shotlist')).status, 'stale');
  await assert.rejects(f.runtime.start('mechanism', 'build'), /AWAITING_REVIEW.*script-shotlist.*stale/);
  await f.assertNoCommands();
});

test('clip gap overrides bind to script review and require a following clip', async t => {
  const f = await fixture(t);
  await f.scaffold();
  await f.projectFile('docs/script.txt', '[s1a] A hinge guides rotation.\n[s1b] Its pin sets the axis.\n');
  await f.projectFile('scene-motion.timeline.json', JSON.stringify({ schemaVersion: 1, clips: [{ id: 's1a', duration: 1 }, { id: 's1b', duration: 1 }] }));
  const config = JSON.parse(await readFile(path.join(f.project, 'explainer.json'), 'utf8'));
  assert.equal(config.automaticSfx, false);
  const baseline = await f.runtime.review('mechanism', 'script-shotlist');
  await f.runtime.approve('mechanism', 'script-shotlist', baseline.digest);
  const changeGap = gapAfter => f.projectFile('explainer.json', JSON.stringify({ ...config, pacing: { ...config.pacing, gapAfter } }));
  await changeGap({ s1a: 1.375 });
  assert.equal((await f.runtime.review('mechanism', 'script-shotlist')).status, 'stale');
  await assert.rejects(f.runtime.start('mechanism', 'build'), /AWAITING_REVIEW.*stale/);
  for (const id of ['s1b', 's1missing']) {
    await changeGap({ [id]: 1 });
    await assert.rejects(f.runtime.start('mechanism', 'build'), /gapAfter must name a clip that has a following clip/);
  }
  await changeGap({ s1a: -0.1 });
  await assert.rejects(f.runtime.start('mechanism', 'build'), /gapAfter/);
  await f.projectFile('explainer.json', JSON.stringify({ ...config, automaticSfx: true }));
  await assert.rejects(f.runtime.start('mechanism', 'build'), /silent mode does not include sound effects/);
  await f.assertNoCommands();
});

test('the reviewed narrated mix binds resolved sound cues and their local WAV inputs', async t => {
  const f = await fixture(t, { audioMode: 'voiceover' });
  await f.scaffold();
  await writeActualScript(f);
  const config = JSON.parse(await readFile(path.join(f.project, 'explainer.json'), 'utf8'));
  const cue = { shot: 's1a', sound: 'hinge-touch', gain: 0.35 };
  await f.projectFile('explainer.json', JSON.stringify({ ...config, automaticSfx: false, cues: [cue] }));
  await f.projectFile('assets/vo/vo.json', '{}');
  await f.projectFile('assets/soundtrack.wav', 'fixture mix');
  await f.projectFile('assets/cues.json', '[]');
  await assert.rejects(f.runtime.review('mechanism', 'audio'), /did not resolve every requested sound cue/);
  await f.projectFile('assets/cues.json', JSON.stringify([{ file: 'sfx/../outside.wav', time: 0.4, gain: 0.35 }]));
  await assert.rejects(f.runtime.review('mechanism', 'audio'), /Invalid string/);
  await f.projectFile('assets/cues.json', JSON.stringify([{ file: 'sfx/hinge-touch.wav', time: 0.4, gain: 0.35 }]));
  await f.projectFile('assets/sfx/hinge-touch.wav', 'fixture effect');
  const audio = await f.runtime.review('mechanism', 'audio');
  assert(audio.files.some(file => file.path === 'assets/cues.json'));
  assert(audio.files.some(file => file.path === 'assets/sfx/hinge-touch.wav'));
  await f.runtime.approve('mechanism', 'audio', audio.digest);
  await f.projectFile('assets/sfx/hinge-touch.wav', 'updated fixture effect');
  assert.equal((await f.runtime.review('mechanism', 'audio')).status, 'stale');
  await f.assertNoCommands();
});

test('delivery review requires actual proof files and becomes stale when same-length output bytes change', async (t) => {
  const f = await fixture(t);
  await f.scaffold();
  await writeActualScript(f);
  const scriptReview = await f.runtime.review('mechanism', 'script-shotlist');
  await f.runtime.approve('mechanism', 'script-shotlist', scriptReview.digest);

  await assert.rejects(f.runtime.review('mechanism', 'visual-delivery'), /Create snapshots or a draft render/);
  await assert.rejects(f.runtime.start('mechanism', 'render', { quality: 'delivery' }), /Create snapshots or a draft render/);
  await f.assertNoCommands();

  // These are fingerprint fixtures, not decoded media or actual render outputs.
  const snapshotPath = 'snapshots/fixture/frame-0.png';
  const renderPath = 'renders/fixture.mp4';
  const snapshotBytes = Buffer.from('fixture-png-v1');
  const renderBytes = Buffer.from('fixture-mp4-v1');
  await f.projectFile('index.html', '<!doctype html><title>Fixture visual</title>\n');
  await f.projectFile(snapshotPath, snapshotBytes);
  await f.projectFile(renderPath, renderBytes);

  const pending = await f.runtime.review('mechanism', 'visual-delivery');
  assert.equal(pending.status, 'pending');
  const reviewedFiles = new Map(pending.files.map(file => [file.path, file]));
  assert(reviewedFiles.has('index.html'));
  assert.equal(reviewedFiles.get(snapshotPath)?.sha256, hash(snapshotBytes));
  assert.equal(reviewedFiles.get(renderPath)?.sha256, hash(renderBytes));
  assert.equal(reviewedFiles.get(renderPath)?.bytes, renderBytes.length);
  await assert.rejects(f.runtime.start('mechanism', 'render', { quality: 'delivery' }), /AWAITING_REVIEW.*visual-delivery.*pending/);
  await f.assertNoCommands();

  assert.equal((await f.runtime.approve('mechanism', 'visual-delivery', pending.digest)).status, 'approved');
  const changedBytes = Buffer.from('fixture-mp4-v2');
  assert.equal(changedBytes.length, renderBytes.length);
  await f.projectFile(renderPath, changedBytes);
  const stale = await f.runtime.review('mechanism', 'visual-delivery');
  assert.equal(stale.status, 'stale');
  assert.notEqual(stale.digest, pending.digest);
  assert.equal(stale.approval?.digest, pending.digest);
  assert.equal(stale.files.find(file => file.path === renderPath)?.sha256, hash(changedBytes));
  await assert.rejects(f.runtime.start('mechanism', 'render', { quality: 'delivery' }), /AWAITING_REVIEW.*visual-delivery.*stale/);
  await f.assertNoCommands();
});

test('config resource traversal, scene traversal and narration markup are rejected before commands', async (t) => {
  const f = await fixture(t);
  await f.scaffold();
  await writeActualScript(f);
  const config = JSON.parse(await readFile(path.join(f.project, 'explainer.json'), 'utf8'));
  for (const changed of [
    { ...config, gsap: '../outside.js' },
    { ...config, styles: ['../outside.css'] },
    { ...config, scenes: [{ ...config.scenes[0], id: '../escape' }] },
    { ...config, title: '<script>unexpected()</script>' },
  ]) {
    await f.projectFile('explainer.json', JSON.stringify(changed));
    await assert.rejects(f.runtime.start('mechanism', 'build'));
    await f.assertNoCommands();
  }
  await f.projectFile('explainer.json', JSON.stringify(config));
  for (const script of ['[../escape] Cannot become a path.\n', '[s1a] <script>unexpected()</script>\n', '[s2a] Missing configured scene.\n']) {
    await f.projectFile('docs/script.txt', script);
    await assert.rejects(f.runtime.start('mechanism', 'build'), /narration|plain text|scene/i);
    await f.assertNoCommands();
  }
  await assert.rejects(f.runtime.start('../escape', 'check'));
  await f.assertNoCommands();
});

test('changed authoritative helper bytes invalidate a scaffold before review or command execution', async (t) => {
  const f = await fixture(t);
  await f.scaffold();
  await writeActualScript(f);
  await f.sourceFile(`${KIT}/tools/kit.py`, '# Source helper changed after project materialization.\n');
  await assert.rejects(f.runtime.start('mechanism', 'build'), /Source changed since scaffolding.*kit\.py/);
  await f.assertNoCommands();
});

test('the executable adapter refuses other discoverable styles before materializing resources', async (t) => {
  const f = await fixture(t, { style: 'kinetic-typography' });
  await assert.rejects(f.scaffold(), /tile-explainer.*HyperFrames only/);
  await assert.rejects(access(path.join(f.project, 'assets')), { code: 'ENOENT' });
  await f.assertNoCommands();
});

test('runtime discovery respects the configured HyperFrames pin instead of silently choosing another installed version', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.runtime.probe()).ready, true);
  await writeFile(path.join(f.installed, 'package.json'), JSON.stringify({ name: 'hyperframes', version: '0.9.59', type: 'module' }));
  const report = await f.runtime.probe();
  assert.equal(report.ready, false);
  assert(report.missing.includes('hyperframes'));
  assert.match(report.tools.hyperframes.detail, /0\.9\.39/);
  await assert.rejects(f.scaffold(), /0\.9\.39/);
  await assert.rejects(access(path.join(f.project, 'assets')), { code: 'ENOENT' });
  await f.assertNoCommands();
});

test('a top-level composition junction cannot redirect helper writes outside the project', async (t) => {
  const f = await fixture(t);
  await f.scaffold();
  await writeActualScript(f);
  const review = await f.runtime.review('mechanism', 'script-shotlist');
  await f.runtime.approve('mechanism', 'script-shotlist', review.digest);
  const outside = path.join(f.directory, 'outside-compositions');
  await mkdir(outside);
  const victim = path.join(outside, 'intro.html');
  const original = 'Protected fixture outside the runtime project.\n';
  await writeFile(victim, original);
  // The scaffold's compositions folder is empty; rmdir cannot recursively remove content.
  await rmdir(path.join(f.project, 'compositions'));
  await symlink(outside, path.join(f.project, 'compositions'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.runtime.start('mechanism', 'build'), /symbolic links?|junctions?/i);
  assert.equal(await readFile(victim, 'utf8'), original);
  await f.assertNoCommands();
});

for (const kind of ['hardlink', 'symlink']) {
  test(`a root index ${kind} cannot redirect timeline generation to an external file`, async (t) => {
    const f = await fixture(t);
    await f.scaffold();
    await writeActualScript(f);
    const review = await f.runtime.review('mechanism', 'script-shotlist');
    await f.runtime.approve('mechanism', 'script-shotlist', review.digest);
    const victim = path.join(f.directory, 'outside-index.html');
    const original = '<!doctype html><title>Protected external fixture</title>\n';
    await writeFile(victim, original);
    const index = path.join(f.project, 'index.html');
    if (kind === 'hardlink') await link(victim, index);
    else {
      try { await symlink(victim, index, 'file'); }
      catch (error) {
        if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip('This host does not permit file symlinks; the hard-link and directory-junction cases still run.'); return; }
        throw error;
      }
    }
    await assert.rejects(f.runtime.start('mechanism', 'build'), /hard links?|symbolic links?|junctions?/i);
    assert.equal(await readFile(victim, 'utf8'), original);
    await f.assertNoCommands();
  });
}

test('network code in a referenced local asset is rejected before any HyperFrames child starts', async (t) => {
  const f = await fixture(t);
  await f.scaffold();
  await writeActualScript(f);
  await f.projectFile('index.html', '<!doctype html><script src="assets/lib.js"></script>\n');
  await f.projectFile('assets/lib.js', "fetch('https://example.invalid/blocked-runtime-request');\n");
  const review = await f.runtime.review('mechanism', 'script-shotlist');
  await f.runtime.approve('mechanism', 'script-shotlist', review.digest);
  await assert.rejects(executeRuntimeJob({
    schemaVersion: 1,
    sourceWorkspace: f.source,
    projectsRoot: f.projects,
    runtime: f.workspace.runtimeOptions,
    project: 'mechanism',
    step: 'check',
  }, { jobId: randomUUID(), signal: new AbortController().signal, log() {}, progress() {} }), /External or live resource reference/i);
  await f.assertNoCommands();
});

test('voiceover execution rejects a changed pinned TTS source after script approval', async (t) => {
  const f = await fixture(t, { audioMode: 'voiceover' });
  const scaffolded = await f.scaffold();
  for (const relative of ['audio/tts.py', 'audio/pyproject.toml', 'audio/uv.lock']) {
    assert(scaffolded.manifest.sourcePins.some(pin => pin.path === relative), `Missing voice dependency pin: ${relative}`);
  }
  await writeActualScript(f);
  const review = await f.runtime.review('mechanism', 'script-shotlist');
  await f.runtime.approve('mechanism', 'script-shotlist', review.digest);
  await f.sourceFile('audio/tts.py', '# A different voice implementation must trigger a fresh review.\n');
  await assert.rejects(f.runtime.start('mechanism', 'voiceover'), /Source changed since scaffolding.*tts\.py/);
  await f.assertNoCommands();
});

test('narrated script review includes editorial evidence and source workflow changes block execution', async t => {
  const f = await fixture(t, { audioMode: 'voiceover' });
  const scaffolded = await f.scaffold();
  for (const relative of ['.github/skills/video-launcher/SKILL.md', '.github/skills/humanizer/SKILL.md', '.github/skills/video-launcher/references/script-humanize.md']) assert(scaffolded.manifest.sourcePins.some(pin => pin.path === relative));
  await writeActualScript(f);
  await f.projectFile('docs/script-review.md', '# Script review\n\n## Humanizer pass\nReviewed fixture line s1a.\n\n## Final-wording fact check\nChecked the fixture claim.\n');
  const review = await f.runtime.review('mechanism', 'script-shotlist');
  assert(review.files.some(file => file.path === 'docs/script-review.md'));
  await f.runtime.approve('mechanism', 'script-shotlist', review.digest);
  await f.projectFile('docs/script-review.md', '# Script review\n\n## Humanizer pass\nRevised the fixture editorial notes.\n\n## Final-wording fact check\nChecked the same claim again.\n');
  assert.equal((await f.runtime.review('mechanism', 'script-shotlist')).status, 'stale');
  const updated = await f.runtime.review('mechanism', 'script-shotlist');
  await f.runtime.approve('mechanism', 'script-shotlist', updated.digest);
  await f.sourceFile('.github/skills/video-launcher/references/script-humanize.md', '# Changed editorial rules\n');
  await assert.rejects(f.runtime.start('mechanism', 'voiceover'), /Source changed since scaffolding.*script-humanize/);
  await f.assertNoCommands();
});

test('a narrated project without the review artifact cannot approve or start voiceover', async t => {
  const f = await fixture(t, { audioMode: 'voiceover' });
  await f.scaffold(); await writeActualScript(f);
  await rm(path.join(f.project, 'docs/script-review.md'));
  await assert.rejects(f.runtime.review('mechanism', 'script-shotlist'), /SCRIPT_REVIEW_REQUIRED/);
  await assert.rejects(f.runtime.approve('mechanism', 'script-shotlist', 'a'.repeat(64)), /SCRIPT_REVIEW_REQUIRED/);
  await assert.rejects(f.runtime.start('mechanism', 'voiceover'), /SCRIPT_REVIEW_REQUIRED/);
  await f.assertNoCommands();
});
