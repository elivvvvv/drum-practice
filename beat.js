// 소리가 커지는 순간의 세기. 기본 해상도는 100분의 1초다.
export function onsets(pcm, rate, fps = 100) {
  const hop = rate / fps;
  const frames = Math.floor(pcm.length / hop);
  const low = new Float32Array(frames);
  const high = new Float32Array(frames);
  let filtered = 0;
  let previous = 0;
  for (let i = 0; i < frames; i++) {
    const from = Math.floor(i * hop);
    const to = Math.floor((i + 1) * hop);
    let lowEnergy = 0;
    let highEnergy = 0;
    for (let j = from; j < to; j++) {
      const sample = pcm[j];
      filtered += 0.08 * (sample - filtered);
      lowEnergy += filtered * filtered;
      const delta = sample - previous;
      previous = sample;
      highEnergy += delta * delta;
    }
    low[i] = Math.log(1e-6 + lowEnergy / (to - from));
    high[i] = Math.log(1e-6 + highEnergy / (to - from));
  }
  const strength = new Float32Array(frames);
  for (let i = 2; i < frames; i++) {
    strength[i] = Math.max(0, low[i] - low[i - 2]) * 0.5 + Math.max(0, high[i] - high[i - 2]);
  }
  return strength;
}

function wave(strength, fps, from, to, period, origin) {
  let re = 0;
  let im = 0;
  let sum = 0;
  const first = Math.max(0, Math.round(from * fps));
  const end = Math.min(strength.length, Math.round(to * fps));
  for (let i = first; i < end; i++) {
    const phase = 2 * Math.PI * ((i + 0.5) / fps - origin) / period;
    re += strength[i] * Math.cos(phase);
    im += strength[i] * Math.sin(phase);
    sum += strength[i];
  }
  return {
    power: sum ? Math.hypot(re, im) / sum : 0,
    shift: Math.atan2(im, re) / (2 * Math.PI) * period,
  };
}

// 친 줄의 { start, count }와 남은 줄의 마디 수로 시작을 찾는다.
// 앞 줄을 거꾸로 채울 수 있도록 첫 구간에서 찾은 한 박도 돌려준다.
export function follow(strength, fps, known, rest, beats) {
  if (known.length < 2) return null;
  const bars = known.slice(0, -1).reduce((sum, line) => sum + line.count, 0);
  const first = known[0].start;
  const last = known.at(-1).start;
  const span = last - first;
  const tapped = span / bars / beats;
  if (!Number.isFinite(tapped) || tapped <= 0) return null;

  const slack = Math.min(0.06, 0.4 / span);
  const end = last + 40;
  let best = { power: 0 };
  for (let r = -slack; r <= slack; r += 0.0005) {
    const beat = tapped * (1 + r);
    let power = 0;
    for (const subdivision of [1, 2]) {
      power += wave(strength, fps, first, end, beat / subdivision, first).power;
    }
    if (power > best.power) best = { power, beat };
  }
  if (best.power < 0.25) return null;

  let beat = best.beat;
  let at = first + bars * beat * beats;
  let count = 0;
  let offset = 0;
  for (const line of known) {
    offset += line.start - (first + count * beat * beats);
    count += line.count;
  }
  at += offset / known.length;

  const half = beat / 2;
  const reference = wave(strength, fps, first, at + 8, half, at).shift;
  const lines = [];
  count = known.at(-1).count;
  for (const next of rest) {
    at += count * beat * beats;
    count = next;
    const { power, shift } = wave(strength, fps, at - 8 * beat, at + 8 * beat, half, at);
    let error = shift - reference;
    error -= Math.round(error / half) * half;
    if (power > 0.15) {
      at += error * 0.6;
      beat *= 1 + 0.25 * error / (16 * beat);
    }
    lines.push({ start: at, power });
  }
  return Object.defineProperty(lines, 'beat', { value: best.beat });
}

// 적은 BPM 가까이(±8%)에서 음원의 빠르기를 잰다. 두 배나 절반은 찾지 않는다.
// 끝까지 일정한 곡만 값을 주고, 흔들리거나 확실하지 않으면 null이다.
export function steadyBpm(strength, fps, near) {
  const seconds = strength.length / fps;
  if (!(near >= 30 && near <= 300) || seconds < 40) return null;
  const span = 8;
  const count = Math.floor(seconds / span);
  // 구간마다 박(1)과 반 박(2) 간격으로 접어 모은 벡터. 음원은 한 번만 훑으면 된다.
  const fold = (bpm, part, from, to) => {
    const turn = (2 * Math.PI * part * bpm) / 60 / fps;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    let [x, y] = [Math.cos(turn * from), Math.sin(turn * from)];
    let [re, im, sum] = [0, 0, 0];
    for (let i = from; i < to; i++) {
      re += strength[i] * x;
      im += strength[i] * y;
      sum += strength[i];
      [x, y] = [x * cos - y * sin, x * sin + y * cos];
    }
    return { re, im, sum };
  };
  const score = (bpm) => [1, 2].reduce((total, part) => {
    const { re, im, sum } = fold(bpm, part, 0, strength.length);
    return total + (sum ? Math.hypot(re, im) / sum : 0);
  }, 0);
  const peak = (from, to, step, strengthOnly = false) => {
    let best = { bpm: from, value: -1 };
    for (let bpm = from; bpm <= to; bpm += step) {
      const value = score(bpm);
      if (value > best.value) best = { bpm, value };
    }
    return strengthOnly ? best.value : best.bpm;
  };
  const coarse = 60 / seconds / 8; // 곡 전체에서 반 박이 1/4바퀴 어긋나는 간격
  const found = peak(near * 0.92, near * 1.08, coarse);
  const exact = peak(found - coarse, found + coarse, coarse / 20);
  // 1.5배처럼 박이 가끔만 겹치는 빠르기에 걸렸으면 권하지 않는다.
  const value = score(exact);
  if ([2 / 3, 3 / 4, 4 / 3, 3 / 2].some((ratio) => peak(exact * ratio - coarse, exact * ratio + coarse, coarse / 2, true) > value)) return null;
  const bpm = Math.abs(exact - Math.round(exact)) <= 0.05 ? Math.round(exact) : Math.round(exact * 10) / 10;

  // 구간마다 박 자리가 곡 전체와 얼마나 다른지 본다.
  const parts = Array.from({ length: count }, (_, i) => fold(exact, 2, i * span * fps, (i + 1) * span * fps))
    .filter(({ re, im, sum }) => sum && Math.hypot(re, im) / sum > 0.15);
  const all = parts.reduce(([re, im], part) => [re + part.re, im + part.im], [0, 0]);
  const middle = Math.atan2(all[1], all[0]);
  const half = 30 / exact;
  const off = parts.map(({ re, im }) => {
    const turn = (Math.atan2(im, re) - middle) / (2 * Math.PI);
    return Math.abs(turn - Math.round(turn)) * half;
  });
  const steady = off.filter((sec) => sec <= 0.03).length;
  return parts.length >= count * 0.8 && steady >= parts.length * 0.85 ? bpm : null;
}

// 아직 한 번도 치지 않은 곡의 첫 박을 짐작한다. 악보가 음원을 거의 다 채워
// 앞뒤 남는 시간이 두 마디 안일 때만 값을 주고, 아니면 null이다. 늘 사람이 확인해야 한다.
export function guessFirst(peaks, strength, fps, counts, { bpm, beats }, duration, pickup) {
  const beat = 60 / bpm;
  const bar = beats * beat;
  const room = duration - counts.reduce((sum, count) => sum + count, 0) * bar;
  if (!(beat > 0) || counts.length < 2 || !(room >= 0 && room <= 2 * bar)) return null;

  let re = 0;
  let im = 0;
  for (let i = 0; i < strength.length; i++) {
    const turn = 2 * Math.PI * ((i + 0.5) / fps) / beat;
    re += strength[i] * Math.cos(turn);
    im += strength[i] * Math.sin(turn);
  }
  const phase = (Math.atan2(im, re) / (2 * Math.PI) * beat + beat) % beat;

  const sums = new Float64Array(peaks.length + 1);
  for (let i = 0; i < peaks.length; i++) sums[i + 1] = sums[i] + Math.log(1e-3 + peaks[i]);
  const level = (from, to) => {
    const a = Math.max(0, Math.min(peaks.length, Math.round(from * fps)));
    const b = Math.max(0, Math.min(peaks.length, Math.round(to * fps)));
    return b > a ? (sums[b] - sums[a]) / (b - a) : Math.log(1e-3);
  };

  // 못갖춘마디가 아니면 첫 박은 음원 안에 있다.
  const lowest = pickup ? -(beats - 1) * beat : 0;
  let best = null;
  for (let n = Math.ceil((lowest - 0.05 - phase) / beat); phase + n * beat <= room + 0.05; n++) {
    const first = Math.max(lowest, phase + n * beat);
    let at = first;
    let score = 0;
    // 곡의 흐름은 줄이 바뀌는 곳에서 크게 달라진다.
    for (let i = 1; i < counts.length; i++) {
      at += counts[i - 1] * bar;
      score += Math.abs(level(at, at + bar) - level(at - bar, at));
    }
    if (!best || score > best.score) best = { first, score };
  }
  return best ? Math.round(best.first * 1000) / 1000 : null;
}
