import { onsets } from './beat.js';

self.onmessage = ({ data: { channels, rate, fps } }) => {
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
  self.postMessage({ strength, peaks }, [strength.buffer, peaks.buffer]);
};
