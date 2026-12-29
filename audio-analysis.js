import { onsets } from './beat.js';

// 순간 피크 대신 10ms 구간의 교류 에너지를 본다. 한 채널만 울려도 첫 소리다.
export function firstSound(channels, rate, fps) {
  const length = channels[0]?.length ?? 0;
  const levels = new Float32Array(Math.ceil(length * fps / rate));
  for (const [i] of levels.entries()) {
    const start = Math.floor(i * rate / fps);
    const end = Math.min(length, Math.floor((i + 1) * rate / fps));
    const count = end - start;
    if (!count) continue;
    for (const channel of channels) {
      let sum = 0;
      let squares = 0;
      for (let j = start; j < end; j++) {
        const sample = channel[j];
        sum += sample;
        squares += sample * sample;
      }
      levels[i] = Math.max(levels[i], Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2)));
    }
  }
  const floor = 0.012;
  const audible = levels.filter((level) => level >= floor).sort();
  const reference = audible[Math.floor(audible.length * 0.9)] ?? 0;
  const gate = Math.max(floor, reference * 0.06);
  // 5칸 안에서 3칸이 문턱을 넘어야 하고, 시각은 첫 칸으로 돌려준다.
  for (let i = 0; i < levels.length; i++) {
    if (levels[i] < gate) continue;
    let heard = 1;
    for (let j = i + 1; j < Math.min(i + 5, levels.length); j++) {
      if (levels[j] >= gate && ++heard === 3) return i / fps;
    }
  }
  return null;
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) self.onmessage = ({ data: { channels, rate, fps } }) => {
  const first = firstSound(channels, rate, fps);
  const pcm = channels[0];
  if (channels.length > 1) {
    for (let i = 0; i < pcm.length; i++) {
      let sum = 0;
      for (const channel of channels) sum += channel[i];
      pcm[i] = sum / channels.length;
    }
  }
  const strength = onsets(pcm, rate, fps);
  const peaks = new Float32Array(Math.ceil(pcm.length * fps / rate));
  for (let i = 0; i < peaks.length; i++) {
    const end = Math.min(pcm.length, Math.floor((i + 1) * rate / fps));
    for (let j = Math.floor(i * rate / fps); j < end; j++) {
      peaks[i] = Math.max(peaks[i], Math.abs(pcm[j]));
    }
  }
  self.postMessage({ strength, peaks, first }, [strength.buffer, peaks.buffer]);
};
