export interface TimedAudioClip { start: number }
export interface TimedSoundEffect extends TimedAudioClip { gain: number }
export interface AudioMixPlan { filterGraph: string; expectedSamples: number; sampleRate: 48000 }

/** Numeric-only filter graph; file paths remain separate, confined -i arguments. */
export function buildAudioMix(clips: readonly TimedAudioClip[], timelineSeconds: number, effects: readonly TimedSoundEffect[] = []): AudioMixPlan {
  const sampleRate = 48000 as const;
  if (!Number.isFinite(timelineSeconds) || timelineSeconds <= 0 || timelineSeconds > 86400) throw new Error('Audio timeline must be a finite duration from 0 to 86400 seconds.');
  if (!Array.isArray(clips) || clips.length < 1 || clips.length > 100) throw new Error('Audio mix requires 1–100 timed clips.');
  if (!Array.isArray(effects) || effects.length > 43 || effects.some(effect => !effect || !Number.isFinite(effect.gain) || effect.gain < 0 || effect.gain > 1)) {
    throw new Error('Audio mix accepts at most 43 timed effects with gains from 0 to 1.');
  }
  const expectedSamples = Math.round(timelineSeconds * sampleRate);
  if (expectedSamples < 1) throw new Error('Audio timeline must contain at least one output sample.');
  const inputs = [...clips, ...effects];
  const filters = inputs.map((clip, index) => {
    if (!clip || !Number.isFinite(clip.start) || clip.start < 0 || clip.start >= timelineSeconds) throw new Error('Audio clip starts must be finite, non-negative and inside the timeline.');
    const delaySamples = Math.round(clip.start * sampleRate);
    if (delaySamples >= expectedSamples) throw new Error('Audio clip starts must precede the final output sample.');
    const effect = effects[index - clips.length];
    const volume = effect ? `volume=${effect.gain.toFixed(6)},` : '';
    return `[${index}:a]aresample=${sampleRate},asetpts=N/SR/TB,${volume}adelay=${delaySamples}S:all=1[a${index}]`;
  });
  // loudnorm may operate at 192 kHz and emit timestamps offset by its internal
  // buffering. Limit the final PCM stream by sample count after resampling,
  // rather than relying on output -t, which can truncate that offset twice.
  filters.push(`${inputs.map((_, index) => `[a${index}]`).join('')}amix=inputs=${inputs.length}:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=7,aresample=${sampleRate},apad=whole_len=${expectedSamples},atrim=end_sample=${expectedSamples},asetpts=N/SR/TB[mix]`);
  return { filterGraph: filters.join(';'), expectedSamples, sampleRate };
}
