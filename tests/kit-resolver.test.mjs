import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = path.resolve(process.env.SCENE_MOTION_TEST_WORKSPACE || path.join(productRoot, 'standalone-content'));
const helper = path.join(sourceRoot, '.github', 'skills', 'explainer-kit', 'kit', 'tools', 'kit.py');
const kitRoot = path.dirname(path.dirname(helper));
const python = process.env.SCENE_MOTION_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const canRun = existsSync(helper) && spawnSync(python, ['--version'], { encoding: 'utf8', timeout: 5000 }).status === 0;

test('authoritative kit omits empty/default Short end cards while preserving a supplied factual payoff', { skip: !canRun && 'The Tile Explainer kit and local Python are required.' }, async t => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'scene-motion-ending-test-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  for (const [name, format, outro, expected] of [
    ['short-default', { width: 1080, height: 1920, fps: 30 }, undefined, false],
    ['short-empty', { width: 1080, height: 1920, fps: 30 }, '', false],
    ['short-payoff', { width: 1080, height: 1920, fps: 30 }, 'The signal returns to the start.', true],
    ['long-default', { width: 1920, height: 1080, fps: 30 }, undefined, true],
  ]) {
    const project = path.join(temporary, name);
    await mkdir(path.join(project, 'assets/vo'), { recursive: true });
    await mkdir(path.join(project, 'compositions'));
    await writeFile(path.join(project, 'explainer.json'), JSON.stringify({ title: 'Subscribe protocol timing', subtitle: '', format, ...(outro === undefined ? {} : { outro }), pacing: { leadIn: 0, lineGap: 0, chapterGap: 0, tail: 0.2 }, scenes: [{ id: 'intro', tint: '#eef1f5' }], gsap: 'assets/vendor/gsap.min.js' }));
    await writeFile(path.join(project, 'assets/shared.css'), ':root { --ground: #eef1f5; }\n');
    await writeFile(path.join(project, 'assets/vo/vo.json'), JSON.stringify({ clips: [{ id: 's1a', text: 'Subscribe protocols carry a signal.', duration: 1, words: [] }] }));
    for (const step of ['timeline', 'scenes']) {
      const result = execute([helper, step], { SCENE_MOTION_PROJECT_ROOT: project, SCENE_MOTION_WORKSPACE: sourceRoot }, temporary);
      assert.equal(result.status, 0, result.stderr || result.stdout);
    }
    const scene = await readFile(path.join(project, 'compositions/intro.html'), 'utf8');
    assert.equal(scene.includes('id="intro-end"'), expected, name);
    assert.equal(scene.includes('gsap.set("#intro-end"'), expected, name);
    assert.match(scene, /Subscribe protocol timing/);
    if (outro) assert(scene.includes(outro));
  }
});

function execute(args, environment = {}, cwd = productRoot) {
  return spawnSync(python, ['-B', ...args], {
    cwd,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...environment },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
  });
}

async function optionalRead(file) {
  try { return await readFile(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

test('authoritative kit helper writes an external timeline and uses the configured local GSAP asset', { skip: !canRun && 'The Tile Explainer kit and local Python are required.' }, async (t) => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'scene-motion-kit-resolver-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const project = path.join(temporary, 'external-project');
  for (const directory of ['assets/vo', 'compositions']) await mkdir(path.join(project, directory), { recursive: true });
  await writeFile(path.join(project, 'explainer.json'), JSON.stringify({
    format: { width: 1920, height: 1080, fps: 30 },
    pacing: { leadIn: 0, lineGap: 0, chapterGap: 0, tail: 1 },
    scenes: [{ id: 'intro' }],
    gsap: 'assets/vendor/gsap.min.js',
  }));
  await writeFile(path.join(project, 'assets/shared.css'), ':root { --ground: #eef1f5; }\n');
  // This is a test clock, not generated speech or episode audio.
  await writeFile(path.join(project, 'assets/vo/vo.json'), JSON.stringify({ clips: [{ id: 's1a', text: 'Fixture timing only', duration: 1, words: [] }] }));
  const sourceOutputs = ['index.html', 'assets/timeline.js', 'assets/cues.json', 'assets/vo/vo_timed.json'];
  const before = await Promise.all(sourceOutputs.map((relative) => optionalRead(path.join(kitRoot, relative))));
  const result = execute([helper, 'timeline'], { SCENE_MOTION_PROJECT_ROOT: project, SCENE_MOTION_WORKSPACE: sourceRoot }, temporary);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const html = await readFile(path.join(project, 'index.html'), 'utf8');
  assert.match(html, /<script src="assets\/vendor\/gsap\.min\.js"><\/script>/);
  assert.equal(html.includes('cdn.jsdelivr.net/npm/gsap'), false);
  const timelineText = await readFile(path.join(project, 'assets/timeline.js'), 'utf8');
  const timeline = JSON.parse(timelineText.slice('window.TL='.length).trim().replace(/;$/, ''));
  assert.equal(timeline.total, 2);
  assert.equal(timeline.shots.s1a.text, 'Fixture timing only');
  const after = await Promise.all(sourceOutputs.map((relative) => optionalRead(path.join(kitRoot, relative))));
  assert.deepEqual(after, before, 'The authoritative source kit must remain unchanged by external-project execution.');
});

test('Tile kit replaces chapter gaps by clip ID and preserves explicit cues with automatic effects disabled', { skip: !canRun && 'The Tile Explainer kit and local Python are required.' }, async t => {
  const temporaryRoot = await realpath(tmpdir());
  const project = await realpath(await mkdtemp(path.join(temporaryRoot, 'scene-motion-kit-pacing-')));
  t.after(async () => {
    assert.equal(path.dirname(project), temporaryRoot);
    assert(path.basename(project).startsWith('scene-motion-kit-pacing-'));
    await rm(project, { recursive: true, force: true });
  });
  for (const directory of ['assets/vo', 'compositions']) await mkdir(path.join(project, directory), { recursive: true });
  await writeFile(path.join(project, 'assets/shared.css'), ':root { --ground: #eef1f5; }\n');
  const clips = ['s1a', 's2a', 's2b'].map(id => ({ id, text: 'Fixture timing only', duration: 1, words: [] }));
  await writeFile(path.join(project, 'assets/vo/vo.json'), JSON.stringify({ clips }));
  const config = {
    format: { width: 1920, height: 1080, fps: 30 },
    pacing: { leadIn: 0, lineGap: 0.3, chapterGap: 0.8, tail: 1, gapAfter: { s1a: 1.5 } },
    scenes: [{ id: 'intro' }, { id: 'motion' }],
    gsap: 'assets/vendor/gsap.min.js', automaticSfx: false,
    cues: [{ shot: 's2a', sound: 'click', gain: 0.35 }]
  };
  const timeline = async value => {
    await writeFile(path.join(project, 'explainer.json'), JSON.stringify(value));
    return execute([helper, 'timeline'], { SCENE_MOTION_PROJECT_ROOT: project, SCENE_MOTION_WORKSPACE: sourceRoot }, project);
  };
  let result = await timeline(config);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const timed = JSON.parse(await readFile(path.join(project, 'assets/vo/vo_timed.json'), 'utf8'));
  assert.deepEqual(timed.clips.map(clip => clip.start), [0, 2.5, 3.8]);
  const explicit = JSON.parse(await readFile(path.join(project, 'assets/cues.json'), 'utf8'));
  assert.deepEqual(explicit, [{ file: 'sfx/click.wav', time: 2.533, gain: 0.35 }]);
  result = await timeline({ ...config, automaticSfx: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const automatic = JSON.parse(await readFile(path.join(project, 'assets/cues.json'), 'utf8'));
  assert.deepEqual(automatic.map(cue => cue.file), ['sfx/whoosh.wav', 'sfx/click.wav']);
  result = await timeline({ ...config, pacing: { ...config.pacing, gapAfter: { s2b: 1 } } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /gapAfter must name a clip that has a following clip/);
});

test('kit resolver preserves the copied-project default and validates an explicit content workspace without running generation', { skip: !canRun && 'The Tile Explainer kit and local Python are required.' }, async (t) => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'scene-motion-kit-resolution-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const inspectResolver = [
    'import ast, json, os, sys',
    'from pathlib import Path',
    'source = Path(sys.argv[1])',
    'tree = ast.parse(source.read_text(encoding="utf-8-sig"), filename=str(source))',
    'nodes = [node for node in tree.body if (isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == "ROOT" for target in node.targets)) or (isinstance(node, ast.FunctionDef) and node.name == "workspace_root")]',
    'scope = {"__file__": str(source), "os": os, "Path": Path, "sys": sys}',
    'exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), "exec"), scope)',
    'print(json.dumps({"root": str(scope["ROOT"]), "workspace": str(scope["workspace_root"]())}))',
  ].join('\n');
  const original = execute(['-c', inspectResolver, helper], { SCENE_MOTION_PROJECT_ROOT: '', SCENE_MOTION_WORKSPACE: '' });
  assert.equal(original.status, 0, original.stderr);
  const resolved = JSON.parse(original.stdout);
  assert.equal(resolved.root, kitRoot);
  assert.equal(resolved.workspace, sourceRoot);
  const external = execute(['-c', inspectResolver, helper], { SCENE_MOTION_PROJECT_ROOT: temporary, SCENE_MOTION_WORKSPACE: sourceRoot });
  assert.equal(external.status, 0, external.stderr);
  assert.equal(JSON.parse(external.stdout).workspace, sourceRoot);
  const invalid = execute(['-c', inspectResolver, helper], { SCENE_MOTION_PROJECT_ROOT: temporary, SCENE_MOTION_WORKSPACE: temporary });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /SCENE_MOTION_WORKSPACE.*brand\/default\.json/);
});
