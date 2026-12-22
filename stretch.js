// 음높이를 지키며 빠르기를 바꾼다. 북을 친 순간은 원래 소리를 한 번만 그대로 옮기고, 그 사이만 늘이거나 줄인다.
const HOP = 1024; // 겹쳐 잇는 길이
const SEEK = 480; // 잘 이어지는 자리를 찾는 폭(10ms)
const POST = 2160; // 친 뒤 그대로 두는 길이(45ms)
const PRE = 240; // 치기 직전 그대로 두는 길이(5ms)
const STEP = 64;
export const PAD = 4096; // 조각 앞뒤에 더 필요한 소리
export const TAIL = 240; // 다음 조각과 겹치는 길이

// 높은 소리의 힘이 갑자기 커지는 자리(표본 번호). 약한 하이햇도 시각이 밀리지 않게 넉넉히 잡는다.
export function attacks(mono) {
  const n = Math.floor(mono.length / STEP);
  const sum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    let power = 0;
    for (let j = Math.max(2, i * STEP); j < (i + 1) * STEP; j++) power += (mono[j] - 2 * mono[j - 1] + mono[j - 2]) ** 2;
    sum[i + 1] = sum[i] + power;
  }
  const mean = (from, to) => {
    from = Math.max(0, from); to = Math.min(n, to);
    return to > from ? (sum[to] - sum[from]) / (to - from) : 0;
  };
  const rise = new Float32Array(n);
  for (let i = 0; i + 4 <= n; i++) {
    const after = mean(i, i + 4);
    if (after > 1e-7 && after > mean(i - 375, i + 375) * 0.03) rise[i] = after / (mean(i - 12, i) + 1e-9);
  }
  const found = [];
  for (let i = 0; i < n; i++) {
    if (rise[i] < 1.6) continue;
    let top = true;
    for (let j = Math.max(0, i - 22); top && j <= i + 22 && j < n; j++) top = j < i ? rise[j] < rise[i] : rise[j] <= rise[i];
    if (top) found.push(i * STEP);
  }
  return found;
}

function mix(channels) {
  if (channels.length === 1) return channels[0];
  const mono = new Float32Array(channels[0].length);
  for (const channel of channels) for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / channels.length;
  return mono;
}

// 앞 소리가 이어질 자리(want)와 가장 닮은 곳을 low~high에서 찾는다.
function similar(mono, want, low, high, length) {
  let best = low, score = -Infinity;
  const search = (from, to, step, skip) => {
    for (let at = from; at <= to; at += step) {
      let cross = 0, power = 1e-9;
      for (let i = 0; i < length; i += skip) {
        const value = mono[at + i];
        cross += mono[want + i] * value;
        power += value * value;
      }
      cross /= Math.sqrt(power);
      if (cross > score) { score = cross; best = at; }
    }
  };
  search(low, high, 4, 4);
  const near = best;
  score = -Infinity;
  search(Math.max(low, near - 4), Math.min(high, near + 4), 1, 2);
  return best;
}

// anchors: 시각이 꼭 맞아야 하는 자리들. place: 원래 자리 → 나올 자리. out은 둥글게 채운다.
function render(channels, mono, anchors, place, out) {
  const start = place(anchors[0]);
  const size = out[0].length;
  const blend = (at, length, one, two) => {
    for (let c = 0; c < channels.length; c++) {
      const from = channels[c], to = out[c];
      for (let i = 0; i < length; i++) {
        const mixed = one === two ? 0 : 0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / length);
        to[(at - start + i) % size] = from[at - one + i] * (1 - mixed) + from[at - two + i] * mixed;
      }
    }
  };
  for (let k = 0; k + 1 < anchors.length; k++) {
    const from = anchors[k], to = anchors[k + 1];
    const outFrom = place(from), outTo = place(to);
    const room = Math.min(to - from, outTo - outFrom);
    const post = Math.min(POST, Math.floor(room / 2)), pre = Math.min(PRE, Math.floor(room / 5));
    const inGap = to - pre - from - post, outGap = outTo - pre - outFrom - post;
    blend(outFrom, post, outFrom - from, outFrom - from);
    // 두 번 치는 소리가 나지 않게, 겹치는 조각이 앞뒤의 친 순간에 닿지 않는 길이로 나눈다.
    const count = Math.max(1, Math.ceil(outGap / Math.max(32, Math.min(HOP, Math.floor(inGap / 2)))));
    let at = outFrom + post, shift = outFrom - from;
    for (let i = 1; i <= count; i++) {
      const next = outFrom + post + Math.round(outGap * i / count);
      const length = next - at;
      let nextShift = outTo - to;
      if (i < count) {
        const middle = from + post + Math.round(inGap * i / count);
        const low = Math.max(from + post, middle - length - SEEK), high = Math.min(to - pre - 2 * length, middle - length + SEEK);
        nextShift = at - (low < high ? similar(mono, at - shift, low, high, length) : Math.max(from + post, Math.min(middle - length, to - pre - 2 * length)));
      }
      blend(at, length, shift, nextShift);
      at = next;
      shift = nextShift;
    }
    blend(outTo - pre, pre, outTo - to, outTo - to);
  }
}

// 둥글게 이어지는 소리를 length개로 늘인다. 끝과 처음이 저절로 이어진다.
export function stretchLoop(source, length) {
  const size = source[0].length;
  const first = attacks(mix(source.map(channel => channel.subarray(0, Math.min(size, 48000)))))[0] || 0;
  const lead = PAD + Math.max(0, HOP * 2 - size);
  const channels = source.map(channel => {
    const wide = new Float32Array(size + first + lead * 2);
    for (let i = 0; i < wide.length; i++) wide[i] = channel[((i - lead) % size + size) % size];
    return wide;
  });
  const mono = mix(channels);
  const start = lead + first;
  const anchors = [start, ...attacks(mono).filter(at => at > start + 256 && at < start + size - 256), start + size];
  const place = at => Math.round((at - lead) * length / size);
  const turned = source.map(() => new Float32Array(length));
  render(channels, mono, anchors, place, turned);
  const shift = place(start) % length;
  return turned.map(channel => {
    const out = new Float32Array(length);
    out.set(channel.subarray(0, length - shift), shift);
    out.set(channel.subarray(length - shift));
    return out;
  });
}

// 긴 곡의 한 조각. from부터 to 근처의 친 순간까지 늘이고, 끝난 자리(end)를 돌려준다.
// channels는 앞뒤로 PAD만큼 더 있고, offset은 channels[0]의 0이 곡 구간에서 몇 번째인지.
export function stretchPart({ channels, from, to, offset, rate, last }) {
  const mono = mix(channels);
  const inside = attacks(mono).filter(at => at > from + 256 && at < to - 256);
  const end = !last && inside.at(-1) > (from + to) / 2 ? inside.pop() : to;
  const place = at => Math.round((at + offset) / rate);
  const length = place(end) - place(from);
  const out = channels.map(() => new Float32Array(length + TAIL));
  render(channels, mono, [from, ...inside, end], place, out);
  // 다음 조각의 첫머리와 같은 소리라 겹쳐도 그대로다.
  for (let c = 0; c < out.length; c++) for (let i = 0; i < TAIL; i++) out[c][length + i] = channels[c][end + i] * (1 - (i + 0.5) / TAIL);
  return { channels: out, start: place(from), length, end: end + offset };
}
