export function pointAt(clientX, clientY, { left, top, width, height }) {
  if (width <= 0 || height <= 0) return null;
  const x = (clientX - left) / width;
  const y = (clientY - top) / height;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

export function boxFrom(p, q) {
  return {
    x: Math.min(p.x, q.x), y: Math.min(p.y, q.y),
    w: Math.abs(p.x - q.x), h: Math.abs(p.y - q.y),
  };
}

const middle = ({ y, h }) => y + h / 2;

export function lineAt(lines, pageId, { x, y }) {
  return lines.findIndex((line) => line.pageId === pageId &&
    x >= line.x && x <= line.x + line.w && y >= line.y && y <= line.y + line.h);
}

export function overlaps(lines, line) {
  return lines.some((other) => other.pageId === line.pageId &&
    line.x < other.x + other.w && other.x < line.x + line.w &&
    Math.abs(middle(line) - middle(other)) < Math.max(line.h, other.h) / 2);
}

export const MIN_LINE_WIDTH = 0.1;
export const MIN_LINE_HEIGHT = 0.015;

export function resizeBox({ x, y, w, h }, side, by) {
  const box = { x, y, w, h };
  if (!by) return box;
  const horizontal = side === 'left' || side === 'right';
  const origin = horizontal ? 'x' : 'y';
  const size = horizontal ? 'w' : 'h';
  const min = horizontal ? MIN_LINE_WIDTH : MIN_LINE_HEIGHT;
  const start = box[origin];
  const end = start + box[size];
  if (side === 'left' || side === 'top') {
    const edge = Math.max(0, Math.min(end - min, start + by));
    if (edge !== start) Object.assign(box, { [origin]: edge, [size]: end - edge });
  } else {
    const edge = Math.min(1, Math.max(start + min, end + by));
    if (edge !== end) box[size] = edge - start;
  }
  return box;
}

export function resizeLines(written, lines, index, box) {
  const original = written[index];
  const next = { ...original, ...box };
  if (overlaps(written.toSpliced(index, 1), next)) return null;
  const sx = box.w / original.w;
  const sy = box.h / original.h;
  const move = (item) => ({
    ...item,
    ...(sx !== 1 || box.x !== original.x) && { x: box.x + (item.x - original.x) * sx, w: item.w * sx },
    ...(sy !== 1 || box.y !== original.y) && { y: box.y + (item.y - original.y) * sy, h: item.h * sy },
  });
  const moveCells = (line) => ({
    ...move(line),
    ...line.cells && { cells: line.cells.map(move) },
    ...line.bars && { bars: line.bars.map(move) },
  });
  return {
    written: written.with(index, { ...moveCells(original), ...box }),
    lines: lines.map((line) => line.id === original.id ? moveCells(line) : line),
  };
}

// 이미 정한 연주 순서는 그대로 두고, 새 줄만 악보에서 읽는 순서에 끼워 넣는다.
export function insertLine(lines, line, pageIds) {
  const after = (other) => {
    const page = pageIds.indexOf(other.pageId) - pageIds.indexOf(line.pageId);
    if (page) return page > 0;
    const y = middle(other) - middle(line);
    return Math.abs(y) < Math.min(line.h, other.h) / 2 ? other.x > line.x : y > 0;
  };
  const index = lines.findIndex(after);
  return lines.toSpliced(index < 0 ? lines.length : index, 0, line);
}

// 지금 칠 두 줄은 항상 온전히 보이게 하고, 남는 자리에만 다음 줄을 보여 준다.
// 노래방 보기: 곡 전체에서 같은 크기로, 지금 줄과 다음 줄이 꼭 보이고 자리가 남으면 더 보인다.
export function fitRows(sizes, width, height) {
  const gap = 32;
  const tallest = Math.max(...sizes);
  const scale = (count) => Math.max(0, Math.min(width, (height / count - gap) / tallest));
  const count = [4, 3].find((rows) => scale(rows) >= scale(2) * 0.85) ?? 2;
  return { count, scale: scale(count) };
}
