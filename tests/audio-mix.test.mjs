import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { transform } from 'esbuild';

const source = await readFile(new URL('../packages/core/src/audio-mix.ts', import.meta.url), 'utf8');
const compiled = await transform(source, { loader: 'ts', format: 'esm', target: 'node22' });
const { buildAudioMix } = await import(`data:text/javascript;base64,${Buffer.from(compiled.code).toString('base64')}`);

function pcmWav(duration, frequency) {
  const sampleRate = 24000;
  const frames = Math.round(duration * sampleRate);
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8);
  bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  for (let index = 0; index < frames; index++) bytes.writeInt16LE(Math.round(Math.sin(2 * Math.PI * frequency * index / sampleRate) * 8000), 44 + index * 2);
  return bytes;
}

function readPcm(bytes) {
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF'); assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  let rate, align, samples;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4); const start = offset + 8;
    assert(start + size <= bytes.length);
    if (bytes.toString('ascii', offset, offset + 4) === 'fmt ') {
      assert.equal(bytes.readUInt16LE(start), 1); assert.equal(bytes.readUInt16LE(start + 2), 1); assert.equal(bytes.readUInt16LE(start + 14), 16);
      rate = bytes.readUInt32LE(start + 4); align = bytes.readUInt16LE(start + 12);
    }
    if (bytes.toString('ascii', offset, offset + 4) === 'data') samples = bytes.subarray(start, start + size);
    offset = start + size + size % 2;
  }
  assert.equal(rate, 48000); assert.equal(align, 2); assert(samples);
  return { frames: samples.length / align, sample: frame => samples.readInt16LE(frame * align) };
}

test('audio mix rejects invalid timing data before constructing FFmpeg filters', () => {
  for (const duration of [0, -1, 1e-10, NaN, Infinity, '4', 86401]) assert.throws(() => buildAudioMix([{ start: 0 }], duration));
  for (const clips of [[], Array.from({ length: 101 }, () => ({ start: 0 })), [{ start: NaN }], [{ start: -1 }], [{ start: 1 }], [{ start: '0;movie=other' }]]) assert.throws(() => buildAudioMix(clips, 1));
  assert.throws(() => buildAudioMix([{ start: 0.99999999 }], 1));
  for (const gain of [-1, 1.1, NaN, Infinity, '0.5;movie=other']) assert.throws(() => buildAudioMix([{ start: 0 }], 1, [{ start: 0.5, gain }]));
});

test('real FFmpeg mix has exact timeline samples and preserves sub-millisecond clip offsets', async t => {
  const available = spawnSync('ffmpeg', ['-version'], { windowsHide: true, timeout: 10000, stdio: 'ignore' });
  if (available.error?.code === 'ENOENT') { t.skip('FFmpeg is not installed; numeric boundary test still runs.'); return; }
  assert.equal(available.status, 0, 'Installed FFmpeg must start successfully.');
  const directory = await mkdtemp(path.join(tmpdir(), 'scene-motion-audio-test-'));
  t.after(async () => {
    const canonical = await realpath(directory); const temporaryRoot = await realpath(tmpdir());
    assert(canonical.startsWith(temporaryRoot + path.sep) && path.basename(canonical).startsWith('scene-motion-audio-test-'));
    await rm(canonical, { recursive: true, force: true });
  });
  const inputs = ['one.wav', 'two.wav', 'cue.wav', 'muted.wav'].map(file => path.join(directory, file));
  await Promise.all(inputs.map((file, index) => writeFile(file, pcmWav(0.08, 375 * (index + 1)))));
  const starts = [0.125, 0.5667]; const total = 1.5333;
  const effects = [{ start: 0.80123, gain: 0.5 }, { start: 1.1, gain: 0 }];
  const plan = buildAudioMix(starts.map(start => ({ start })), total, effects);
  const output = path.join(directory, 'mixed.wav');
  const inputArgs = inputs.flatMap(file => ['-protocol_whitelist', 'file', '-f', 'wav', '-i', path.basename(file)]);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...inputArgs, '-filter_complex', plan.filterGraph, '-map', '[mix]', '-ar', '48000', '-c:a', 'pcm_s16le', output], { cwd: directory, windowsHide: true, timeout: 20000, maxBuffer: 128 * 1024 });
  const pcm = readPcm(await readFile(output));
  assert.equal(pcm.frames, Math.round(total * 48000), 'The padded PCM stream must match the timeline to one output sample.');
  for (const start of [...starts, effects[0].start]) {
    const expected = Math.round(start * 48000); let actual;
    for (let frame = expected - 80; frame <= expected + 80; frame++) if (Math.abs(pcm.sample(frame)) > 100) { actual = frame; break; }
    assert(actual !== undefined && Math.abs(actual - expected) <= 5, `Audio starts at its intended sample: expected ${expected}, observed ${actual}.`);
  }
  for (let frame = Math.round(0.9 * 48000); frame < pcm.frames; frame++) assert.equal(pcm.sample(frame), 0, 'The remaining timeline and the zero-gain cue are silent.');
});
