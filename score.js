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
export function fitLines(current, following, width, height, previews) {
  const gap = 16;
  const caption = 40;
  const sum = (sizes) => sizes.reduce((total, { h }) => total + h, 0);
  const scale = (count, size) => Math.min(width,
    (height - gap * (current.length + count) - caption) / (sum(current) + sum(following.slice(0, count)) * size));
  const alone = scale(0, 1);
  for (const [count, size] of [[2, 1], [1, 1], [1, 0.6]]) {
    if (count > Math.min(previews, following.length)) continue;
    const both = scale(count, size);
    if (both >= alone * 0.85) return { scale: both, count, preview: both * size };
  }
  return { scale: Math.max(0, alone), count: 0, preview: 0 };
}
