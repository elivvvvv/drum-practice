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
