import { barTicks, beatTicks } from './drill.js';
import { LEADIN, S, TAIL } from './drill-score.js';

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// 어느 방향으로 문질러도 잡히게 여덟 방향에서 오간 횟수를 재어 가장 큰 값을 쓴다.
function reversals(points) {
  let most = 0;
  for (let k = 0; k < 8; k++) {
    const cos = Math.cos(k * Math.PI / 8), sin = Math.sin(k * Math.PI / 8);
    let extreme = points[0].x * cos + points[0].y * sin;
    let direction = 0, count = 0;
    for (const { x, y } of points) {
      const at = x * cos + y * sin, delta = at - extreme;
      if (Math.abs(delta) >= 0.7 * S && Math.sign(delta) !== direction) {
        if (direction) count++;
        direction = Math.sign(delta);
        extreme = at;
      } else if (delta * direction > 0) extreme = at;
    }
    most = Math.max(most, count);
  }
  return most;
}

// 바깥 사각형 가운데를 중심으로 획이 돈 각도. 덜 닫히거나 겹쳐 그린 동그라미도 한 바퀴 가깝게 나온다.
function turned(points, center, skip) {
  let last = null, total = 0, swept = 0;
  for (const { x, y } of points) {
    if (Math.hypot(x - center.x, y - center.y) < skip) continue;
    const angle = Math.atan2(y - center.y, x - center.x);
    if (last !== null) {
      const step = Math.atan2(Math.sin(angle - last), Math.cos(angle - last));
      total += step;
      swept += Math.abs(step);
    }
    last = angle;
  }
  // 동그라미는 한쪽으로만 돈다. 지그재그는 왔다 갔다 해서 뺀다.
  return Math.abs(total) >= swept * 0.7 ? total : 0;
}

function boxOf(points) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { width: right - left, height: bottom - top, center: { x: (left + right) / 2, y: (top + bottom) / 2 } };
}

// 유노가 아이패드에서 직접 쓴 a(2026-12-31, 칸 단위). 새 기록이 오면 여기에 한 줄 더 넣으면 배운다.
const MY_A = [
  '0.0,0.0 -0.1,-0.5 0.1,-0.6 0.1,-0.7 0.1,-0.8 0.1,-1.0 0.3,-1.5 0.5,-2.1 0.6,-2.5 0.4,-2.5 -0.3,-1.6 -1.2,-0.4 -1.8,0.5 -1.9,1.0 -1.4,0.9 -0.8,0.4 -0.1,-0.2 0.4,-0.7 0.5,-0.9 0.5,-0.8 0.4,-0.1 0.5,0.7 1.0,1.4 1.5,1.7 2.0,1.7',
  '0.0,0.0 -0.1,-0.2 -0.1,-0.3 -0.1,-0.5 -0.1,-0.7 -0.1,-0.9 -0.2,-1.0 -0.4,-1.1 -0.8,-0.8 -1.3,-0.2 -1.5,0.3 -1.3,0.5 -0.9,0.5 -0.3,0.2 0.1,-0.2 0.3,-0.4 0.2,-0.4 -0.1,-0.2 -0.4,0.3 -0.4,0.6 0.2,0.8 1.1,0.9 1.8,1.1 2.0,1.1',
  '0.0,0.0 0.1,-0.5 0.2,-0.8 0.1,-1.1 -0.1,-1.5 -0.4,-1.7 -0.8,-1.6 -1.1,-1.1 -1.4,-0.6 -1.4,-0.3 -1.0,-0.3 -0.4,-0.5 0.3,-0.8 0.7,-0.9 0.8,-0.9 0.6,-0.6 0.4,-0.3 0.5,0.0 1.0,0.1 1.9,0.2 2.1,0.2',
  '0.0,0.0 0.1,-0.4 0.3,-0.8 0.3,-1.4 0.1,-1.8 -0.4,-2.0 -0.8,-1.9 -1.5,-0.9 -1.8,-0.4 -1.5,-0.2 -1.0,-0.3 -0.2,-0.8 0.3,-1.1 0.4,-1.3 0.1,-1.3 -0.3,-0.9 -0.5,-0.3 -0.3,0.1 0.8,0.7 1.4,0.9 1.6,1.1',
  '0.0,0.0 -0.3,-0.4 -0.4,-0.6 -0.6,-0.7 -0.7,-0.8 -0.9,-0.6 -1.3,-0.2 -1.4,0.2 -1.3,0.4 -0.9,0.4 -0.5,0.1 -0.1,-0.2 0.0,-0.4 0.1,-0.5 -0.1,-0.5 -0.2,-0.3 -0.2,0.2 0.3,0.7 1.1,1.2 1.8,1.6 2.0,1.7',
  '0.0,0.0 -0.3,-0.3 -0.6,-0.5 -0.7,-0.6 -1.1,-0.6 -1.4,-0.5 -1.6,0.1 -1.6,0.3 -0.9,0.3 -0.5,0.0 0.0,-0.3 0.1,-0.5 -0.2,-0.7 -0.4,-0.7 -0.6,-0.6 -0.6,-0.5 -0.5,-0.3 -0.4,-0.2 -0.3,0.2 -0.1,0.5 0.6,0.7 1.3,0.5 1.7,0.4 1.7,0.3',
  '0.0,0.0 -0.1,-0.2 -0.1,-0.3 0.1,-0.5 0.2,-0.8 0.2,-1.1 0.1,-1.4 -0.2,-1.5 -0.6,-1.3 -1.0,-0.8 -1.1,-0.3 -1.0,0.0 -0.5,-0.1 0.1,-0.4 0.5,-0.7 0.6,-1.0 0.6,-1.0 0.3,-0.8 0.1,-0.5 0.1,-0.2 0.3,0.1 0.8,0.1 1.2,0.1 1.4,0.1',
  '0.0,0.0 0.1,-0.5 0.2,-0.7 0.2,-0.9 0.1,-1.1 -0.1,-1.1 -0.4,-1.0 -0.8,-0.6 -1.2,-0.1 -1.3,0.3 -1.0,0.4 -0.6,0.3 -0.1,0.1 0.4,-0.3 0.6,-0.5 0.5,-0.5 0.2,-0.2 -0.1,0.4 0.1,0.8 0.7,1.1 1.8,1.2 2.3,1.1',
  '0.0,0.0 -0.2,-0.6 -0.2,-0.9 -0.2,-1.1 -0.3,-1.4 -0.5,-1.4 -0.8,-1.3 -1.1,-0.9 -1.4,-0.4 -1.4,-0.1 -1.2,0.0 -0.7,-0.2 -0.2,-0.5 0.3,-0.8 0.4,-0.9 0.3,-0.8 0.1,-0.4 0.1,0.1 0.2,0.3 0.6,0.5 1.1,0.5 1.4,0.5',
  '0.0,0.0 0.1,-0.1 0.1,-0.2 0.2,-0.5 0.3,-1.0 0.1,-1.4 -0.5,-1.4 -1.2,-0.5 -1.5,0.2 -1.2,0.4 -0.6,0.3 -0.1,0.1 0.2,-0.1 0.4,-0.4 0.5,-0.8 0.6,-0.9 0.6,-0.9 0.6,-0.8 0.6,-0.6 0.6,-0.2 0.6,0.2 1.0,0.4 1.6,0.5 1.9,0.6 1.9,0.6',
  '0.0,0.0 0.1,-0.7 0.1,-1.0 -0.2,-1.4 -0.7,-1.7 -1.3,-1.7 -1.8,-1.1 -2.1,-0.2 -2.0,0.3 -1.6,0.3 -1.0,-0.1 -0.5,-0.5 -0.1,-0.9 0.1,-1.2 -0.1,-1.3 -0.2,-1.2 -0.3,-1.2 -0.3,-1.2 -0.3,-1.1 -0.3,-1.0 -0.3,-0.3 -0.1,0.7 0.6,1.1 1.0,1.3',
].map((path) => shapeOf(path.split(' ').map((pair) => {
  const [x, y] = pair.split(',').map(Number);
  return { x, y };
})));

// 크기와 자리를 지우고 모양만 남긴다. 획을 같은 간격의 점 32개로 바꾼다.
function shapeOf(points, count = 32) {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + distance(points[i - 1], points[i]));
  const even = [];
  for (let k = 0, i = 1; k < count; k++) {
    const at = lengths.at(-1) * k / (count - 1);
    while (i < points.length - 1 && lengths[i] < at) i++;
    const a = points[i - 1], b = points[i], t = Math.min(1, (at - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1));
    even.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  const { width, height } = boxOf(even), size = Math.hypot(width, height) || 1;
  const x = even.reduce((sum, point) => sum + point.x, 0) / count, y = even.reduce((sum, point) => sum + point.y, 0) / count;
  return even.map((point) => ({ x: (point.x - x) / size, y: (point.y - y) / size }));
}

// 기록으로 재면 유노의 a끼리는 0.12 이하, 사선·○·지그재그는 0.14 이상 떨어진다.
function isMyA(points) {
  const shape = shapeOf(points);
  return MY_A.some((mine) => mine.reduce((sum, point, i) => sum + distance(point, shape[i]), 0) / mine.length <= 0.13);
}

const areaOf = (points) => Math.abs(points.reduce((sum, { x, y }, i) => {
  const next = points[(i + 1) % points.length];
  return sum + x * next.y - next.x * y;
}, 0)) / 2;

// 한 획 소문자 a: 왼쪽으로 돌아 고리를 만들고, 오른쪽 위에서 되돌아 아래로 내린다.
// 왼쪽으로 겹쳐 그린 ○는 오른쪽에서 올라가기만 하고, 오른쪽으로 돈 ○는 도는 방향이 달라 빠진다.
function isLetterA(points) {
  for (let i = Math.round(points.length * 0.4); i < points.length - 1; i++) {
    const top = points[i];
    if (top.y > points[i - 1].y || top.y > points[i + 1].y) continue;
    const loop = points.slice(0, i + 1), { center, width, height } = boxOf(loop);
    if (top.x < center.x + width * 0.15 || turned(loop, center, Math.hypot(width, height) * 0.1) > -1.2 * Math.PI) continue;
    // 지그재그는 돌아도 안쪽이 비지 않는다.
    if (areaOf(loop) < width * height * 0.5) continue;
    const rest = points.slice(i);
    const foot = rest.reduce((low, point) => point.y > low.y ? point : low, top);
    const drop = foot.y - top.y;
    const stem = rest.slice(0, rest.indexOf(foot) + 1);
    if (drop >= Math.max(0.5 * S, height * 0.5) && Math.abs(foot.x - top.x) <= drop * 0.8 &&
        stem.every(({ x }) => x >= center.x)) return true;
  }
  return false;
}

// v: 가장 낮은 곳에서 갈라지는 두 획. 바닥이 둥글거나 다리 길이가 달라도, 끝이 조금 삐쳐도 받는다.
// 사선 끝의 되돌아온 꼬리는 벌어지지 않고, ○는 두 다리가 휘어서 빠진다.
function isVee(points) {
  const at = points.reduce((low, point, i) => point.y > points[low].y ? i : low, 0);
  const leg = (path) => {
    const far = path.reduce((best, point, i) => distance(path[0], point) > distance(path[0], path[best]) ? i : best, 0);
    const x = path[far].x - path[0].x, y = path[far].y - path[0].y, reach = Math.hypot(x, y);
    let run = 0, flick = 0;
    for (let i = 1; i < path.length; i++) {
      const step = distance(path[i - 1], path[i]);
      if (i <= far) run += step; else flick += step;
    }
    return { x, y, reach, good: reach >= 0.4 * S && reach / run > (reach < 1.2 * S ? 0.65 : 0.8) && flick <= reach * 0.35 };
  };
  const a = leg(points.slice(0, at + 1).reverse()), b = leg(points.slice(at));
  if (!a.good || !b.good) return false;
  const ratio = Math.min(a.reach, b.reach) / Math.max(a.reach, b.reach);
  const open = Math.acos(Math.max(-1, Math.min(1, (a.x * b.x + a.y * b.y) / (a.reach * b.reach)))) * 180 / Math.PI;
  return ratio >= 0.25 && open <= 135 && open >= (ratio >= 0.7 ? 14 : 22);
}

// 끝에서 살짝 되돌아온 꼬리는 떼고, 가장 멀리 간 데까지를 한 획으로 본다.
function isSlash(points) {
  const start = points[0];
  const tip = points.reduce((best, point) => distance(start, point) > distance(start, best) ? point : best, start);
  const reach = distance(start, tip), last = points.indexOf(tip);
  let run = 0, tail = 0;
  for (let i = 1; i < points.length; i++) {
    const step = distance(points[i - 1], points[i]);
    if (i <= last) run += step; else tail += step;
  }
  const angle = Math.atan2(Math.abs(tip.y - start.y), Math.abs(tip.x - start.x)) * 180 / Math.PI;
  return reach >= 0.5 * S && reach <= 16 * S && angle >= 15 && angle <= 80 &&
    reach / run > (reach < S ? 0.85 : 0.65) && tail <= reach * 0.7;
}

export function classifyStroke(points) {
  const start = points[0];
  if (!start) return null;
  const end = points.at(-1);
  let left = start.x, right = start.x, top = start.y, bottom = start.y;
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const { x, y } = points[i];
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    length += distance(points[i - 1], points[i]);
  }
  const width = right - left, height = bottom - top;
  const size = Math.hypot(width, height);
  const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
  // 펜슬로 톡 치면 몇 px 흔들린다. 반 칸 넘게 곧게 그었으면 작은 사선이다.
  if (size < S) return { kind: isSlash(points) ? 'slash' : 'tap', center };
  const reach = distance(start, end);
  // 꼬리가 길게 나가도 음표 자리는 앞쪽 고리로 잡는다.
  if (size <= 16 * S && (isMyA(points) || isLetterA(points))) return { kind: 'a', center: boxOf(points.slice(0, Math.ceil(points.length * 0.6))).center };
  if (size <= 16 * S && isVee(points)) return { kind: 'v', center };
  // 실기의 작은 동그라미는 납작하고(2.8×1.1칸) 끝이 덜 만난다.
  const round = Math.min(width, height) >= 0.4 * S && size <= 16 * S ? Math.abs(turned(points, center, size * 0.1)) : 0;
  if (round >= 2 * Math.PI || (round >= 1.5 * Math.PI && reach <= size * 0.75)) return { kind: 'o', center };
  // 두 번 이상 되돌아오면 문지르기다. 사선은 되돌아오지 않는다.
  if (reversals(points) >= 2) return { kind: 'scribble', points };
  return isSlash(points) ? { kind: 'slash', center } : null;
}

export function pencilInstrument(kind, y) {
  // 손으로 그리면 몇 px 빗나가므로 자주 쓰는 스네어·하이햇 자리를 넓게 잡는다.
  if (kind === 'o') return y < 0.6 ? 'tom1' : y < 1.15 ? 'tom2' : y < 2.1 ? 'snare' : y < 3 ? 'floor' : 'kick';
  if (kind === 'a') return 'crash';
  if (kind === 'v') return 'ride';
  // 사선은 오선 위면 하이햇, 오선 안이면 림, 오선 아래면 발 하이햇. 오선은 0~4칸이고 줄에 걸친 획은 바깥으로 본다.
  if (y < 0.25) return 'hihat';
  return y <= 3.75 ? 'rim' : 'hihat_pedal';
}

export function pencilPosition(layout, drill, { x, y }) {
  const delta = (row) => Math.abs(y - row.top - 2 * S);
  const row = layout.rows.reduce((best, item) => !best || delta(item) < delta(best) ? item : best, null);
  if (!row || delta(row) > 7 * S) return null;
  const slot = row.bars.findIndex(({ left, right }) => x >= left && x < right);
  if (slot < 0) return null;
  const bar = (row.first ?? layout.rows.indexOf(row) * layout.per) + slot;
  const { left, right } = row.bars[slot];
  const total = barTicks(drill.meter), beat = beatTicks(drill.meter);
  const step = (right - left - LEADIN - TAIL) / total;
  const raw = Math.max(0, Math.min(total - 1, (x - left - LEADIN) / step));
  const start = Math.floor(raw / beat) * beat;
  const notes = drill.bars[bar].notes;
  const inBeat = notes.filter(({ tick }) => tick >= start && tick < start + beat);
  const triplets = inBeat.filter(({ tick }) => tick % 3 && (tick - start) % 4 === 0);
  const grid = triplets.length ? (triplets.some(({ tick }) => (tick - start) % 8) ? 4 : 8)
    : inBeat.some(({ tick, dur }) => tick % 6 === 3 || dur === 3) ? 3 : 6;
  const dx = (note) => Math.abs(left + LEADIN + note.tick * step - x);
  const nearest = notes.reduce((best, note) => !best || dx(note) < dx(best) ? note : best, null);
  const tick = nearest && dx(nearest) <= Math.min(grid * step / 2, 0.8 * S) ? nearest.tick
    : start + grid * Math.min(Math.floor((total - grid - start) / grid), Math.round((raw - start) / grid));
  return { bar, tick, y: (y - row.top) / S };
}

// 펜슬이 실제로 지나간 선에서 가까운 머리만 지운다.
export function rubbedHeads(layout, { points }) {
  const near = (x, y) => points.some((b, i) => {
    const a = points[Math.max(0, i - 1)];
    const size = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const t = size ? Math.min(1, Math.max(0, ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / size)) : 0;
    return Math.hypot(a.x + (b.x - a.x) * t - x, a.y + (b.y - a.y) * t - y) <= 1.2 * S;
  });
  return layout.notes.flatMap(({ bar, tick, x, heads }) => {
    const names = heads.filter(({ y }) => near(x, y)).map(({ name }) => name);
    return names.length ? [{ bar, tick, names }] : [];
  });
}
