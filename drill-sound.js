// 드릴의 연습 소리를 직접 만든다. 영상 소리를 쓰지 않아 빠르기가 정확하다.
import { barTicks, beatTicks, cuesIn, LEAD } from './drill.js';

export const RATE = 44100;
const FLAM = 0.03;

// [길이(초), 음정 시작, 음정 끝, 음정 세기, 잡음 세기]
const VOICES = {
  kick: [0.18, 120, 50, 1, 0],
  snare: [0.14, 190, 190, 0.45, 0.6],
  rim: [0.04, 1700, 1700, 0.7, 0.1],
  hihat: [0.05, 0, 0, 0, 0.45],
  hihat_open: [0.35, 0, 0, 0, 0.4],
  hihat_half: [0.16, 0, 0, 0, 0.43],
  hihat_pedal: [0.03, 0, 0, 0, 0.35],
  ride: [0.5, 3100, 3100, 0.12, 0.2],
  crash: [1.2, 0, 0, 0, 0.5],
  tom1: [0.22, 200, 170, 0.9, 0.05],
  tom2: [0.24, 150, 128, 0.9, 0.05],
  floor: [0.28, 100, 80, 0.9, 0.05],
};
// 손으로 잡아 끊는 심벌
const CHOKED = new Set(['crash', 'ride', 'hihat_open', 'hihat_half']);
const HIGH = new Set(['hihat', 'hihat_open', 'hihat_half', 'hihat_pedal', 'ride', 'crash']);

function add(out, at, name, gain, stop = Infinity) {
  const [length, from, to, tone, noise] = VOICES[name];
  const start = Math.round(at * RATE);
  const end = Math.min(out.length - start, Math.round(length * RATE));
  let seed = 1234567 + name.length;
  let last = 0;
  let phase = 0;
  for (let i = 0; i < end; i++) {
    const t = i / RATE;
    seed = (seed * 16807) % 2147483647;
    const white = seed / 1073741823.5 - 1;
    // 심벌은 앞 값과의 차이만 남겨 높은 소리로 만든다.
    const hiss = HIGH.has(name) ? (white - last) / 2 : white;
    last = white;
    phase += 2 * Math.PI * (from + (to - from) * (i / end)) / RATE;
    const fade = Math.exp(-5 * t / length) * Math.min(1, i / 20) * Math.max(0, Math.min(1, 1 - (at + t - stop) / 0.03));
    if (start + i >= 0) out[start + i] += gain * fade * (tone * Math.sin(phase) + noise * hiss);
  }
}

export function renderDrill(drill, bpm = drill.bpm) {
  const spt = 60 / bpm / beatTicks(drill.meter);
  const total = barTicks(drill.meter);
  const out = new Float32Array(Math.round((LEAD + drill.bars.length * total * spt + 1) * RATE));
  const mutes = drill.bars.flatMap((item, bar) => cuesIn(item, 'M').map(({ tick }) => bar * total + tick)).sort((a, b) => a - b);
  drill.bars.forEach(({ notes }, bar) => {
    for (const { tick, on, hand, accent, flam, dur } of notes) {
      const struck = bar * total + tick;
      const at = LEAD + struck * spt;
      const gain = (accent ? 0.8 : 0.5);
      // 뮤트는 울리던 심벌을 그 자리에서 끊는다. 같은 음표에 적혀 있으면 음길이만큼 울리고 끊는다.
      const after = mutes.find((point) => point > struck) ?? Infinity;
      const own = mutes.includes(struck) ? struck + (dur ?? beatTicks(drill.meter) / 2) : Infinity;
      const stop = LEAD + Math.min(after, own) * spt;
      for (const name of on) {
        const end = CHOKED.has(name) ? stop : Infinity;
        add(out, at, name, gain, end);
        if (flam) add(out, at - FLAM, name, gain * 0.35, end);
      }
      // 양손은 딱 소리를 겹쳐 한 손과 다르게 들리게 한다.
      if (hand === 'B') add(out, at, 'rim', gain);
    }
  });
  // 반복은 첫 박에서 시작하므로, 첫 음의 꾸밈음은 끝에도 넣어야 되풀이할 때 들린다.
  const first = drill.bars[0].notes[0];
  if (first?.tick === 0 && first.flam) {
    for (const name of first.on) add(out, LEAD + drill.bars.length * total * spt - FLAM, name, (first.accent ? 0.8 : 0.5) * 0.35);
  }
  let peak = 0;
  for (const value of out) if (Math.abs(value) > peak) peak = Math.abs(value);
  if (peak > 0.9) for (let i = 0; i < out.length; i++) out[i] *= 0.9 / peak;
  return out;
}

export function wavOf(pcm, rate = RATE) {
  const view = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const tag = (at, text) => [...text].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  tag(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length * 2, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  pcm.forEach((value, i) => view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, value)) * 32767), true));
  return new Blob([view], { type: 'audio/wav' });
}
