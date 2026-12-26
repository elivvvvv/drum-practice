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

export function defaultLineCount(lines, fallback = 4) {
  const counts = new Map();
  for (const { count } of lines) {
    if (count <= 8) counts.set(count, (counts.get(count) ?? 0) + 1);
  }
  let best = 0;
  for (const [count, total] of counts) {
    if (total > best) {
      best = total;
      fallback = count;
    }
  }
  return fallback;
}

export function moveBox({ x, y, w, h }, dx, dy) {
  return {
    x: Math.max(0, Math.min(1 - w, x + dx)),
    y: Math.max(0, Math.min(1 - h, y + dy)),
    w, h,
  };
}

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

export function moveLines(written, lines, index, { x, y }, pageIds) {
  const original = written[index];
  const { w, h } = original;
  const changed = resizeLines(written, lines, index, { x, y, w, h });
  if (!changed) return null;
  const rest = written.toSpliced(index, 1);
  const next = changed.written[index];
  const inserted = insertLine(rest, next, pageIds);
  // 이미 정한 순서는 읽는 자리가 달라질 때만 바꾼다.
  const reordered = insertLine(rest, original, pageIds).indexOf(original) !== inserted.indexOf(next);
  return { ...changed, written: reordered ? inserted : changed.written, reordered };
}

// 올라온 줄 위에 적힌 작은 기호가 잘리지 않게 띄우는 자리
export const PAPER_PAD = 10;

export function paperLayout(pages, width, height, portrait = false) {
  const used = pages.filter(({ lines }) => lines.length).map(({ ratio, lines, ...page }) => ({
    ...page, ratio, lines: [...lines].sort((a, b) => a.y - b.y || a.x - b.x),
  }));
  if (!used.length) return { crops: [], scale: 0, rows: [] };
  const gaps = used.flatMap(({ ratio, lines }) => lines.slice(1).map((line, i) =>
    Math.max(0, line.y - lines[i].y - lines[i].h) / ratio));
  // 양쪽 쪽 여백을 합쳐도 악보 안의 줄 간격을 넘지 않게 한다.
  const seam = gaps.length ? Math.min(...gaps) / 2 : 0;
  const rows = [];
  let top = 0;
  const crops = used.map(({ id, ratio, lines }, i) => {
    const x = Math.max(0, Math.min(...lines.map((line) => line.x)) - 0.02);
    const right = Math.min(1, Math.max(...lines.map((line) => line.x + line.w)) + 0.02);
    // 제목은 앱 위쪽에 이미 있으니 악보만 남긴다.
    const y = Math.max(0, lines[0].y - (i ? Math.min(0.03, seam * ratio) : 0.03));
    const bottom = Math.min(1, Math.max(...lines.map((line) => line.y + line.h)) +
      (i === used.length - 1 ? 0.03 : Math.min(0.03, seam * ratio)));
    for (const line of lines) rows.push({
      id: line.id, top: top + (line.y - y) / ratio, bottom: top + (line.y + line.h - y) / ratio,
    });
    top += (bottom - y) / ratio;
    return { id, ratio, x, y, w: right - x, h: bottom - y };
  });
  // 네 줄이 보이게 맞춘다. 낮은 화면(전화 가로)에서 그러면 폭을 한참 남기고 작아지니 두 줄까지 줄인다.
  const wide = width / Math.max(...crops.map(({ w }) => w));
  let scale;
  for (let count = Math.min(4, rows.length); ; count--) {
    let span = 0;
    for (let i = 0; i <= rows.length - count; i++) {
      span = Math.max(span, Math.max(...rows.slice(i, i + count).map((row) => row.bottom)) - (i ? rows[i].top : 0));
    }
    scale = Math.min(wide, (height - PAPER_PAD) / span);
    // 반으로 자른 줄(id에 ':')은 큰 화면에서도 줄 수를 줄인다. 한 곳의 넓은 여백 때문에 곡 전체가 작아지지 않게 한다.
    const halved = String(used[0].id).includes(':');
    if (portrait || count <= 2 || (!(halved && height > width && width < 600) && height >= 500) || scale >= wide * 0.85) break;
  }
  return { crops, scale, rows: rows.map(({ id, top, bottom }) => ({ id, top: top * scale, bottom: bottom * scale })) };
}

export function splitFits(full, halved, width, height) {
  const scale = paperLayout(full, width, height).scale;
  return scale > 0 && paperLayout(halved, width, height).scale >= scale * 1.3;
}

// 세로 화면처럼 폭에 막힐 때 쓰는 반 토막 줄. cuts는 마디가 시작하는 x이고, 가운데에 가장 가까운 곳에서 자른다.
// 위아래는 이웃 줄과의 사이 절반(많아야 0.03)까지 넓혀 구간 이름과 가사가 잘리지 않게 한다.
export function splitLines(lines) {
  return lines.flatMap((line) => {
    const others = lines.filter((other) => other.pageId === line.pageId && other !== line);
    const room = (gaps) => Math.max(0, Math.min(0.03, ...gaps.filter((gap) => gap >= 0).map((gap) => gap / 2)));
    const top = Math.max(0, line.y - room(others.map((other) => line.y - other.y - other.h)));
    const h = Math.min(1, line.y + line.h + room(others.map((other) => other.y - line.y - line.h))) - top;
    const strip = (x, right, part) => ({ id: `${line.id}:${part}`, line: line.id, pageId: line.pageId, x, y: top, w: right - x, h });
    const middle = line.x + line.w / 2;
    const [cut] = line.cuts.filter((x) => Math.abs(x - middle) <= line.w / 4)
      .sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
    return cut === undefined ? [strip(line.x, line.x + line.w, 0)]
      : [strip(line.x, cut, 0), strip(cut, line.x + line.w, 1)];
  });
}

// 화면에 온전히 보이는 줄 수로 위 반을 정한다. scrollTop의 픽셀 반올림은 허용한다.
export function paperScroll(rows, target, { top, height, max, loop }) {
  const full = ({ top: start, bottom }) => start >= top - 0.5 && bottom <= top + height + 0.5;
  const visible = rows.filter(full);
  const row = rows[target];
  const clamp = (y) => Math.max(0, Math.min(max, y));
  if (!row) return top;
  if (loop && loop.bottom - loop.top + PAPER_PAD <= height + 0.5) {
    return full(loop) ? top : clamp(loop.top - PAPER_PAD);
  }
  const upper = visible.slice(0, Math.max(1, Math.floor(visible.length / 2)));
  return upper.includes(row) ? top : clamp(row.top - PAPER_PAD);
}
