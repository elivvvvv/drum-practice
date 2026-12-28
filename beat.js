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

// 적은 BPM 주변에서 찾고, 먼 후보에는 더 강한 박과 구간 일치를 요구한다.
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
  const score = (bpm, from = 0, to = strength.length) => [1, 2].reduce((total, part) => {
    const { re, im, sum } = fold(bpm, part, from, to);
    return total + (sum ? Math.hypot(re, im) / sum : 0);
  }, 0);
  const peak = (from, to, step, measure = score) => {
    let best = { bpm: from, value: -1 };
    for (let bpm = from; bpm <= to; bpm += step) {
      const value = measure(bpm);
      if (value > best.value) best = { bpm, value };
    }
    return best;
  };
  const coarse = 60 / span / 8;
  const sample = (bpm) => [0.2, 0.5, 0.8].reduce((total, at) => {
    const from = Math.round((seconds * at - span / 2) * fps);
    return total + score(bpm, from, from + span * fps);
  }, 0);
  // 한 옥타브 폭에서 악보와 가장 가까운 박 범위를 고른다.
  const min = Math.max(30, near / Math.SQRT2);
  const max = Math.min(300, near * Math.SQRT2);
  const found = peak(min, max, coarse, sample).bpm;
  const fine = 60 / seconds / 8;
  const refined = peak(Math.max(min, found - coarse), Math.min(max, found + coarse), fine).bpm;
  const { bpm: exact, value } = peak(Math.max(min, refined - fine), Math.min(max, refined + fine), fine / 20);
  const rival = (ratio) => peak(exact * ratio - fine, exact * ratio + fine, fine / 2).value;
  // 1.5배처럼 박이 가끔만 겹치는 빠르기에 걸렸으면 권하지 않는다.
  if ([2 / 3, 3 / 4, 4 / 3, 3 / 2].some((ratio) => rival(ratio) > value)) return null;
  const far = Math.abs(exact / near - 1) > 0.08;
  if (rival(0.5) >= value * 0.87 || rival(2) > value + 0.08 || (far && value < 0.55)) return null;
  const bpm = Math.abs(exact - Math.round(exact)) <= 0.05 ? Math.round(exact) : Math.round(exact * 10) / 10;

  // 구간마다 박 자리가 곡 전체와 얼마나 다른지 본다.
  const part = far ? 1 : 2;
  const parts = Array.from({ length: count }, (_, i) => fold(exact, part, i * span * fps, (i + 1) * span * fps))
    .filter(({ re, im, sum }) => sum && Math.hypot(re, im) / sum > (far ? 0.24 : 0.15));
  const all = parts.reduce(([re, im], part) => [re + part.re, im + part.im], [0, 0]);
  const middle = Math.atan2(all[1], all[0]);
  const period = 60 / (part * exact);
  const off = parts.map(({ re, im }) => {
    const turn = (Math.atan2(im, re) - middle) / (2 * Math.PI);
    return Math.abs(turn - Math.round(turn)) * period;
  });
  const steady = off.filter((sec) => sec <= 0.03).length;
  return parts.length >= count * 0.8 && steady >= parts.length * 0.85 ? bpm : null;
}

// 박의 위상에 맞는 시작 후보마다 줄 경계와 곡의 시작·끝을 비교한다.
export function guessFirst(peaks, strength, fps, counts, { bpm, beats }, duration, pickup) {
  const beat = 60 / bpm;
  const bar = beats * beat;
  const span = counts.reduce((sum, count) => sum + count, 0) * bar;
  const lowest = pickup ? -(beats - 1) * beat : 0;
  const latest = duration - span;
  if (!(beat > 0 && Number.isFinite(latest)) || counts.length < 2 || latest < lowest - 0.05) return null;

  // 전주와 후주 소리가 커도, 후보가 덮는 구간의 박 위상만 잰다.
  const re = new Float64Array(strength.length + 1);
  const im = new Float64Array(re.length);
  const energy = new Float64Array(re.length);
  for (let i = 0; i < strength.length; i++) {
    const turn = 2 * Math.PI * ((i + 0.5) / fps) / beat;
    re[i + 1] = re[i] + strength[i] * Math.cos(turn);
    im[i + 1] = im[i] + strength[i] * Math.sin(turn);
    energy[i + 1] = energy[i] + strength[i];
  }
  const sums = new Float64Array(peaks.length + 1);
  for (let i = 0; i < peaks.length; i++) sums[i + 1] = sums[i] + Math.log(1e-3 + peaks[i]);
  const floor = Math.log(1e-3);
  const level = (from, to) => {
    const a = Math.round(from * fps);
    const b = Math.round(to * fps);
    const left = Math.max(0, Math.min(peaks.length, a));
    const right = Math.max(0, Math.min(peaks.length, b));
    return b > a ? (sums[right] - sums[left] + (b - a - right + left) * floor) / (b - a) : floor;
  };
  const edge = (rise) => Math.min(2, Math.max(0, rise));
  const changesAt = counts.slice(0, -1);
  let best = null;
  let second = -Infinity;
  for (let n = Math.round(lowest / beat); n * beat <= latest + beat / 2 + 0.05; n++) {
    const start = n * beat;
    const a = Math.max(0, Math.round(start * fps));
    const b = Math.min(strength.length, Math.round((start + span) * fps));
    const sum = energy[b] - energy[a];
    const x = re[b] - re[a];
    const y = im[b] - im[a];
    if (!sum || Math.hypot(x, y) / sum < 0.18) continue;
    const aligned = start + Math.atan2(y, x) * beat / (2 * Math.PI);
    if (aligned < lowest - 0.05 || aligned > latest + 0.05) continue;
    const first = Math.max(lowest, aligned);
    const end = first + span;
    if (level(Math.max(0, first), end) < floor + 0.5) continue;
    let at = first;
    let changes = 0;
    for (const count of changesAt) {
      at += count * bar;
      changes += Math.min(2, Math.abs(level(at, at + beat) - level(at - beat, at)));
    }
    const score = changes / (counts.length - 1) +
      0.5 * edge(level(first, first + beat) - level(first - beat, first)) +
      0.5 * edge(level(end - beat, end) - level(end, end + beat));
    if (!best || score > best.score) {
      second = best?.score ?? -Infinity;
      best = { first, score };
    } else second = Math.max(second, score);
  }
  return best && best.score >= 0.65 && best.score - second >= 0.28
    ? Math.round(best.first * 1000) / 1000 : null;
}
