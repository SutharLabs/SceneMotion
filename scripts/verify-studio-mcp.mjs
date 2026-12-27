import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { unzipSync } from 'fflate';

// Synthetic end-to-end proof. All approvals and outputs are inside this new artifact folder.
const root = await realpath(path.resolve(import.meta.dirname, '..'));
const { values } = parseArgs({ options: { workspace: { type: 'string' }, 'remotion-root': { type: 'string' } } });
const source = await realpath(values.workspace ?? path.join(root, 'content/motiongraphics'));
const remotionRoot = await realpath(values['remotion-root'] ?? path.join(source, 'engines/remotion'));
const artifacts = await realpath(path.join(root, 'artifacts'));
assert.equal(artifacts, path.join(root, 'artifacts'));
const proof = await mkdtemp(path.join(artifacts, 'studio-mcp-'));
const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const archive = await readFile(path.join(artifacts, `scene-motion-${version}-portable.zip`));
const install = path.join(proof, 'plugin');
for (const [name, bytes] of Object.entries(unzipSync(archive))) {
  assert(name.split('/').every(part => part && part !== '..' && part !== '.' && !/[:\\]/.test(part)));
  const file = path.join(install, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes, { flag: 'wx' });
}
const projectsRoot = path.join(proof, 'projects');
const channelsRoot = path.join(proof, 'channels');
const packsRoot = path.join(proof, 'packs');
const config = path.join(proof, 'scene-motion.config.json');
await writeFile(config, JSON.stringify({ version: 1, sourceWorkspace: source, projectsRoot, channelsRoot, packsRoot }) + '\n', { flag: 'wx' });

const { startStudio } = await import(pathToFileURL(path.join(install, 'server/studio-ui.mjs')).href);
const { server, url } = await startStudio({ configPath: config });
const names = { tile: 'tile-studio-calibration', assembly: 'assembly-studio-calibration' };
let plans;
try {
  const page = await fetch(url, { signal: AbortSignal.timeout(10000) });
  const token = /name="scene-motion-studio-token" content="([a-f0-9]{64})"/.exec(await page.text())?.[1];
  assert(token);
  async function studio(action, args) {
    const response = await fetch(url + '/api', { method: 'POST', headers: { 'content-type': 'application/json', origin: url, 'x-studio-token': token }, body: JSON.stringify({ action, args }), signal: AbortSignal.timeout(30000) });
    const body = await response.json();
    assert(response.ok, body.error);
    return body;
  }
  const state = await studio('state', {});
  assert(state.workflows.some(workflow => workflow.id === 'cinematic-assembly-short'));
  assert(state.styles.some(style => style.id === 'tile-explainer'));
  plans = {
    tile: await studio('create', { name: names.tile, style: 'tile-explainer', workflow: 'explainer-short', format: '9:16', topic: 'Synthetic Tile timing calibration' }),
    assembly: await studio('create', { name: names.assembly, workflow: 'cinematic-assembly-short', topic: 'Synthetic assembly contact and release calibration' })
  };
  assert.equal(plans.assembly.plan.style.id, 'cinematic-assembly');
  assert.deepEqual([plans.assembly.plan.exportWidth, plans.assembly.plan.exportHeight], [2160, 3840]);
  assert.equal(plans.assembly.plan.namedWorkflow.delivery.voiceover, 'none');
  console.error('Packaged Studio created both plans.');
} finally { await new Promise(resolve => server.close(resolve)); }

const node = process.execPath;
const execute = promisify(execFile);
const child = spawn(node, [path.join(install, 'server/server.js'), '--config', config], { cwd: install, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
const lines = createInterface({ input: child.stdout });
const waiting = new Map();
let diagnostic = '';
let nextId = 0;
child.stderr.on('data', chunk => { diagnostic = (diagnostic + String(chunk)).slice(-2000); });
lines.on('line', line => {
  const result = JSON.parse(line);
  const receive = waiting.get(result.id);
  if (receive) {
    waiting.delete(result.id);
    receive(result);
  }
});
function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`MCP timed out at ${method}. ${diagnostic}`)); }, 30000);
    waiting.set(id, response => {
      clearTimeout(timer);
      if (response.error) reject(new Error(response.error.message));
      else resolve(response.result);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
async function call(tool, args = {}, expectedError) {
  const result = await request('tools/call', { name: tool, arguments: args });
  const text = result.content.find(item => item.type === 'text')?.text;
  if (expectedError) {
    assert(result.isError && expectedError.test(text), `${tool}: ${text}`);
    return;
  }
  assert(!result.isError, `${tool}: ${text}`);
  return JSON.parse(text);
}
async function approve(project, gate) {
  const review = await call('review_project', { project, gate });
  assert.equal(review.status, 'pending');
  await execute(node, [path.join(root, 'packages/cli/dist/main.js'), 'approve', project, '--gate', gate, '--digest', review.digest, '--config', config], { windowsHide: true });
  assert.equal((await call('review_project', { project, gate })).status, 'approved');
}
async function job(project, step, inputs = {}, expectedFailure) {
  const started = await call('run_step', { project, step, ...inputs });
  const timeLimit = Date.now() + 240000;
  do {
    const status = await call('job_status', { id: started.id });
    if (expectedFailure && status.state === 'failed') {
      assert.match(status.error, expectedFailure);
      return;
    }
    if (status.state === 'succeeded') {
      assert(!expectedFailure, `Expected ${step} to reject the fixture.`);
      console.error(`MCP ${project} ${step} passed.`);
      return status.result;
    }
    assert(['queued', 'running'].includes(status.state), `${step}: ${status.error ?? status.state}`);
    await delay(700);
  } while (Date.now() < timeLimit);
  throw new Error(`${step} timed out. Inspect job ${started.id}.`);
}
const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = async file => fingerprint(await readFile(file));
const writeJson = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n');

try {
  const init = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'studio-mcp-verifier', version: '1.0.0' } });
  assert.equal(init.serverInfo.name, 'scene-motion');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const inventory = await request('tools/list', {});
  assert(inventory.tools.some(tool => tool.name === 'scaffold_project'));
  assert((await call('list_workflows')).some(workflow => workflow.id === 'cinematic-assembly-short'));
  await call('get_skill', { id: 'cinematic-assembly-short' });
  await call('get_skill', { id: 'production-handoff' });
  const tileProbe = await call('probe_runtime');
  const assemblyProbe = await call('probe_runtime', { style: 'cinematic-assembly' });
  assert(tileProbe.ready, tileProbe.missing.join(', '));
  assert(assemblyProbe.ready, assemblyProbe.missing.join(', '));
  const tile = plans.tile.projectPath;
  const assembly = plans.assembly.projectPath;
  assert.equal((await call('scaffold_project', { project: names.tile, audioMode: 'silent' })).manifest.audioMode, 'silent');
  assert.equal((await call('scaffold_project', { project: names.assembly })).manifest.audioMode, 'foley');
  await call('run_step', { project: names.assembly, step: 'verify' }, /AWAITING_REVIEW|Too small/i);

  const example = path.join(root, 'standalone-content/examples/silent-tile');
  for (const file of ['brief.md', 'shotlist.md', 'script.txt']) await copyFile(path.join(example, file), path.join(tile, 'docs', file));
  await copyFile(path.join(example, 'scene-motion.timeline.json'), path.join(tile, 'scene-motion.timeline.json'));
  const explainer = JSON.parse(await readFile(path.join(tile, 'explainer.json'), 'utf8'));
  const timing = JSON.parse(await readFile(path.join(tile, 'scene-motion.timeline.json'), 'utf8'));
  assert(timing.clips.length >= 2);
  explainer.pacing.gapAfter = { [timing.clips[0].id]: 0.75 };
  explainer.automaticSfx = false;
  await writeJson(path.join(tile, 'explainer.json'), explainer);
  await approve(names.tile, 'script-shotlist');
  await job(names.tile, 'build');
  const recordedTiming = JSON.parse(await readFile(path.join(tile, 'assets/vo/vo_timed.json'), 'utf8'));
  assert(Math.abs(recordedTiming.clips[1].start - recordedTiming.clips[0].start - recordedTiming.clips[0].duration - 0.75) <= 1 / explainer.format.fps + 0.0001);
  await job(names.tile, 'check');
  await job(names.tile, 'snapshot', { times: [0, 1, 2] });
  await job(names.tile, 'render', { quality: 'draft' });
  const tileProof = await job(names.tile, 'verify');

  // This small, deterministic composition is an operator-side renderer fixture outside the managed project.
  const author = path.join(proof, 'remotion-authoring');
  await mkdir(author);
  await symlink(await realpath(path.join(remotionRoot, 'node_modules')), path.join(author, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(path.join(author, 'package.json'), '{"private":true,"type":"module"}\n');
  const frames = 30;
  const sourceEntry = path.join(author, 'entry.tsx');
  await writeFile(sourceEntry, `import React from 'react';
import {AbsoluteFill, Composition, interpolate, registerRoot, useCurrentFrame} from 'remotion';
const Scene = () => {
 const f = useCurrentFrame();
 const settle = interpolate(f,[0,6,15,23,29],[160,130,0,0,160]);
 return <AbsoluteFill style={{background:'#131b26',display:'grid',placeItems:'center'}}>
   <div style={{width:420,height:160,borderRadius:24,background:'#34475c',position:'absolute',top:1100}}/>
   <div style={{width:280,height:200,borderRadius:20,background:'#71d3bc',position:'absolute',top:900-settle,transform:'rotateX(12deg)'}}/>
 </AbsoluteFill>;
};
registerRoot(() => <Composition id="AssemblyCalibration" component={Scene} width={1080} height={1920} fps={30} durationInFrames={${frames}}/>);
`);
  const remotionCli = path.join(remotionRoot, 'node_modules/@remotion/cli/remotion-cli.js');
  const ffmpeg = assemblyProbe.tools.ffmpeg.path;
  async function picture(output, scale) {
    await execute(node, [remotionCli, 'render', sourceEntry, 'AssemblyCalibration', output, '--scale='+scale, '--muted', '--codec=h264', '--concurrency=1', '--browser-executable='+tileProbe.tools.browser.path, '--log=error'], { cwd: author, timeout: 180000, maxBuffer: 512 * 1024, windowsHide: true, env: { ...process.env, DO_NOT_TRACK: '1' } });
  }
  async function media(args) { await execute(ffmpeg, ['-hide_banner','-loglevel','error','-nostdin', ...args], { timeout: 120000, windowsHide: true }); }
  const resolveAssembly = file => path.join(assembly, file);
  await mkdir(resolveAssembly('review'));
  const cuePath = resolveAssembly('assembly.cues.json');
  await writeJson(cuePath, { schemaVersion: 1, frames, frameRate: 30, sampleRate: 48000, events: [{ id: 'contact', frame: 15, sample: 24000 }] });
  await writeFile(resolveAssembly('docs/shotlist.md'), '# Synthetic assembly calibration\n\nThe plate seats at frame 15; hold the contact and reset to frame zero.\n');
  await call('run_step', { project: names.assembly, step: 'check' }, /AWAITING_REVIEW: script-shotlist/);
  await approve(names.assembly, 'script-shotlist');
  // Original non-musical Foley test impulse, confined to the disposable renderer fixture.
  const pcm = Buffer.alloc(44 + 48000 * 2);
  pcm.write('RIFF'); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write('WAVEfmt ', 8);
  pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(48000, 24); pcm.writeUInt32LE(96000, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34);
  pcm.write('data', 36); pcm.writeUInt32LE(96000, 40);
  for (let n = 0; n < 320; n++) pcm.writeInt16LE(Math.round(11000 * Math.exp(-n / 70) * (n % 2 === 0 ? 1 : -1)), 44 + (24000 + n) * 2);
  const foley = path.join(author, 'contact.wav');
  const previewPicture = path.join(author, 'preview-picture.mp4');
  const nativePicture = path.join(author, 'native-picture.mp4');
  await writeFile(foley, pcm);
  await picture(previewPicture, 0.5);
  const preview = resolveAssembly('review/approved-preview.mp4');
  await media(['-i', previewPicture, '-i', foley, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', preview]);
  const releaseFile = resolveAssembly('assembly.release.json');
  const release = JSON.parse(await readFile(releaseFile, 'utf8'));
  release.approvedPreview.sha256 = await hash(preview);
  release.timing.sha256 = await hash(cuePath);
  release.native.verification = 'review/native/verification.json';
  const delayed = resolveAssembly('review/delayed-preview.mp4');
  await media(['-itsoffset', '0.1', '-i', preview, '-i', preview, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', delayed]);
  await writeJson(releaseFile, { ...release, approvedPreview: { path: 'review/delayed-preview.mp4', sha256: await hash(delayed) } });
  await job(names.assembly, 'check', {}, /zero-origin CFR/);
  await writeJson(releaseFile, release);
  await job(names.assembly, 'check');
  await call('run_step', { project: names.assembly, step: 'verify' }, /AWAITING_REVIEW: audio/);
  await approve(names.assembly, 'audio');

  await picture(nativePicture, 2);
  await mkdir(resolveAssembly('out'), { recursive: true });
  const master = resolveAssembly(release.native.video);
  const cover = resolveAssembly('out/cover.jpg');
  const upload = resolveAssembly('YOUTUBE-UPLOAD.md');
  await media(['-i', nativePicture, '-i', preview, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', master]);
  await media(['-ss', '0.5', '-i', master, '-frames:v', '1', '-vf', 'scale=1080:1920', '-update', '1', cover]);
  await writeFile(upload, '# Synthetic calibration\n\n[Master](out/assembly.mp4) · [Cover](out/cover.jpg)\n');
  release.upload = {
    thumbnail: { path: 'out/cover.jpg', frame: 15, sha256: await hash(cover) },
    guide: { path: 'YOUTUBE-UPLOAD.md', sha256: await hash(upload) }
  };
  await writeJson(releaseFile, release);
  const assemblyProof = await job(names.assembly, 'verify');
  assert.equal(assemblyProof.fullDecode, true);
  assert.equal(assemblyProof.audio.matchesSource, true);
  assert.equal(assemblyProof.receipt, resolveAssembly(release.native.verification));
  assert.deepEqual([assemblyProof.width, assemblyProof.height], [2160, 3840]);
  await call('run_step', { project: names.assembly, step: 'package' }, /AWAITING_REVIEW/);
  await approve(names.assembly, 'visual-delivery');
  const approvedCopy = await readFile(upload);
  await writeFile(upload, 'Changed synthetic upload copy.\n');
  await call('run_step', { project: names.assembly, step: 'package' }, /fingerprint mismatch/i);
  await writeFile(upload, approvedCopy);
  const delivery = await job(names.assembly, 'package');
  const members = unzipSync(await readFile(delivery.output));
  assert.deepEqual(Object.keys(members).sort(), ['YOUTUBE-UPLOAD.md', 'assembly.mp4', 'cover.jpg']);
  assert.equal(fingerprint(members['assembly.mp4']), assemblyProof.sha256);
  assert.equal(fingerprint(members['cover.jpg']), release.upload.thumbnail.sha256);
  assert.equal(fingerprint(members['YOUTUBE-UPLOAD.md']), release.upload.guide.sha256);
  const summary = { portableSha256: fingerprint(archive), tools: inventory.tools.length, studioProjects: names, tile: tileProof, assembly: assemblyProof, delivery };
  const receipt = path.join(proof, 'verification.json');
  await writeJson(receipt, summary);
  console.log(JSON.stringify({ receipt, ...summary }, null, 2));
} finally {
  lines.close();
  child.stdin.end();
  child.kill();
}
