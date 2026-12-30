import { barTicks, beatTicks } from './drill.js';
import { LEADIN, S, TAIL } from './drill-score.js';

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function reversals(points, axis) {
  let extreme = points[0][axis];
  let direction = 0;
  let count = 0;
  for (const point of points) {
    const delta = point[axis] - extreme;
    if (Math.abs(delta) >= 0.4 * S && Math.sign(delta) !== direction) {
      if (direction) count++;
      direction = Math.sign(delta);
      extreme = point[axis];
    } else if (delta * direction > 0) extreme = point[axis];
  }
  return count;
}

export function classifyStroke(points) {
  const start = points[0];
  if (!start) return null;
  const end = points.at(-1);
  let left = start.x, right = start.x, top = start.y, bottom = start.y;
  let length = 0, area = 0;
  for (let i = 1; i < points.length; i++) {
    const { x, y } = points[i];
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    const previous = points[i - 1];
    length += distance(previous, points[i]);
    area += (previous.x - start.x) * (y - start.y) - (previous.y - start.y) * (x - start.x);
  }
  const width = right - left, height = bottom - top;
  const size = Math.hypot(width, height);
  const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
  // 펜슬로 톡 치면 몇 px 흔들린다. 가장 먼저 본다.
  if (size < S) return { kind: 'tap', center };
  if (Math.max(reversals(points, 'x'), reversals(points, 'y')) >= 3 &&
      Math.abs(area) / 2 < width * height * 0.35) return { kind: 'scribble', left, right, top, bottom };
  const reach = distance(start, end);
  if (size <= 16 * S && reach <= size * 0.4 && length > size * 2) return { kind: 'o', center };
  const angle = Math.atan2(Math.abs(end.y - start.y), Math.abs(end.x - start.x)) * 180 / Math.PI;
  if (reach / length > 0.8 && angle >= 20 && angle <= 75 && length >= S && length <= 14 * S) {
    return { kind: 'diagonal', start, end, center, slope: Math.sign((end.x - start.x) * (end.y - start.y)) };
  }
  return null;
}

export function pairDiagonals(a, b) {
  if (!a || a.slope === b.slope) return null;
  const side = ({ start, end }, point) =>
    (end.x - start.x) * (point.y - start.y) - (end.y - start.y) * (point.x - start.x);
  const crosses = side(a, b.start) * side(a, b.end) <= 0 && side(b, a.start) * side(b, a.end) <= 0;
  if (!crosses && distance(a.center, b.center) >= 0.8 * S) return null;
  return { kind: 'x', center: { x: (a.center.x + b.center.x) / 2, y: (a.center.y + b.center.y) / 2 } };
}

export function pencilInstrument(kind, y) {
  // 손으로 그리면 몇 px 빗나가므로 자주 쓰는 스네어·하이햇 자리를 넓게 잡는다.
  if (kind === 'o') return y < 0.6 ? 'tom1' : y < 1.15 ? 'tom2' : y < 2.1 ? 'snare' : y < 3 ? 'floor' : 'kick';
  if (y < -2.4) return 'crash';
  if (y < -1.05) return 'ride';
  if (y < 0.7) return 'hihat';
  return y < 3 ? 'rim' : 'hihat_pedal';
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

export function rubbedHeads(layout, { left, right, top, bottom }) {
  const pad = 0.5 * S;
  return layout.notes.flatMap(({ bar, tick, x, heads }) => {
    if (x < left - pad || x > right + pad) return [];
    const names = heads.filter(({ y }) => y >= top - pad && y <= bottom + pad).map(({ name }) => name);
    return names.length ? [{ bar, tick, names }] : [];
  });
}
