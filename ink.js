// 악보에 쓴 필기. 한 쪽의 가로를 1000으로 보고, 획마다 색과 점 [x, y, 굵기]를 둔다.
export const INK_WIDTH = 1000;
const round = (value) => Math.round(value * 10) / 10;

// 누르는 힘(0~1)을 굵기로. 살살 쓰면 가늘고 세게 누르면 굵다.
export const inkPoint = (x, y, force) => [round(x), round(y), round(1.7 + 7.3 * force)];

const mix = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);

// 굵기가 이어지는 한 모양으로 채운다. 원과 마디가 모두 같은 방향이라 겹쳐도 비지 않는다.
export function inkPath(points) {
  const dots = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const from = mix(points[i - 1], points[i], 0.5);
    const to = mix(points[i], points[i + 1], 0.5);
    for (let t = 0; t <= 1; t += 0.25) dots.push(mix(mix(from, points[i], t), mix(points[i], to, t), t));
  }
  dots.push(points.at(-1));
  let path = '';
  for (const [i, [x, y, w]] of dots.entries()) {
    const r = round(w / 2);
    path += `M${round(x - r)} ${round(y)}a${r} ${r} 0 1 1 ${round(2 * r)} 0a${r} ${r} 0 1 1 ${round(-2 * r)} 0z`;
    const [px, py, pw] = dots[Math.max(0, i - 1)];
    const length = Math.hypot(x - px, y - py);
    if (!length) continue;
    const nx = (py - y) / length / 2;
    const ny = (x - px) / length / 2;
    path += `M${round(px - nx * pw)} ${round(py - ny * pw)}L${round(x - nx * w)} ${round(y - ny * w)}` +
      `L${round(x + nx * w)} ${round(y + ny * w)}L${round(px + nx * pw)} ${round(py + ny * pw)}z`;
  }
  return path;
}

// 지우개가 획에 닿았는지. 빨리 그어 점이 드문 곳도 점 사이 선으로 본다.
export function touchesInk({ points }, x, y, reach = 13) {
  return points.some(([bx, by, w], i) => {
    const [ax, ay] = points[Math.max(0, i - 1)];
    const size = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = size ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / size)) : 0;
    return Math.hypot(ax + (bx - ax) * t - x, ay + (by - ay) * t - y) <= reach + w / 2;
  });
}

const isStroke = (stroke) => /^#[0-9a-f]{6}$/.test(stroke?.color) && Array.isArray(stroke.points) && stroke.points.length > 0 &&
  stroke.points.every((point) => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite) && point[2] > 0);

// notes: { [악보 쪽 ID]: 획 목록 }
export function validateNotes({ pageIds }, notes) {
  if (notes == null) return;
  if (typeof notes !== 'object' || !Object.entries(notes).every(([id, strokes]) =>
    pageIds.includes(id) && Array.isArray(strokes) && strokes.every(isStroke))) throw new Error('필기가 올바르지 않습니다.');
}
