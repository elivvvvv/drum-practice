import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxFrom, defaultLineCount, insertLine, lineAt, moveBox, moveLines, overlaps, paperLayout, paperScroll, pointAt, resizeBox, resizeLines, splitFits, splitLines } from '../score.js';
import { buildBars } from '../timing.js';

test('이미지 크기와 화면 위치가 바뀌어도 같은 비율 좌표를 구한다', () => {
  const original = { left: 20, top: 80, width: 400, height: 200 };
  const enlarged = { left: 10, top: 20, width: 800, height: 400 };

  assert.deepEqual(pointAt(120, 180, original), { x: 0.25, y: 0.5 });
  assert.deepEqual(pointAt(210, 220, enlarged), { x: 0.25, y: 0.5 });
});

test('이미지 밖과 크기가 없는 이미지는 거부하고 테두리는 포함한다', () => {
  const rect = { left: 20, top: 80, width: 400, height: 200 };

  for (const [x, y] of [[19, 180], [421, 180], [120, 79], [120, 281]]) {
    assert.equal(pointAt(x, y, rect), null);
  }
  assert.deepEqual(pointAt(20, 80, rect), { x: 0, y: 0 });
  assert.deepEqual(pointAt(420, 280, rect), { x: 1, y: 1 });
  assert.equal(pointAt(20, 80, { ...rect, height: 0 }), null);
});

test('역방향으로 드래그해도 왼쪽 위와 양수 크기를 구한다', () => {
  const box = { x: 0.25, y: 0.25, w: 0.5, h: 0.25 };
  const first = { x: 0.75, y: 0.5 };
  const second = { x: 0.25, y: 0.25 };

  assert.deepEqual(boxFrom(first, second), box);
  assert.deepEqual(boxFrom(second, first), box);
});

test('새 줄은 긴 쉼표를 빼고 가장 흔한 마디 수를 쓰며, 같으면 앞줄을 따른다', () => {
  const lines = (...counts) => counts.map((count) => ({ count }));
  assert.equal(defaultLineCount(lines(9, 3, 8, 8, 9, 9)), 8);
  assert.equal(defaultLineCount(lines(8, 3, 3, 8)), 8);
  assert.equal(defaultLineCount(lines(9, 64), 5), 5);
  assert.equal(defaultLineCount([]), 4);
});

test('새 줄은 읽는 순서에 끼워 넣고 원래 연주 순서는 바꾸지 않는다', () => {
  const line = (pageId, x, y) => ({ pageId, x, y, w: 0.4, h: 0.1 });
  const pages = ['p1', 'p2'];
  let lines = [];
  for (const args of [['p2', 0, 0.1], ['p1', 0, 0.5], ['p1', 0.5, 0.11], ['p1', 0, 0.1]]) lines = insertLine(lines, line(...args), pages);
  assert.deepEqual(lines.map(({ pageId, x, y }) => [pageId, x, y]),
    [['p1', 0, 0.1], ['p1', 0.5, 0.11], ['p1', 0, 0.5], ['p2', 0, 0.1]]);
  const repeated = [line('p1', 0, 0.1), line('p1', 0, 0.3), line('p1', 0, 0.1)];
  assert.deepEqual(insertLine(repeated, line('p1', 0, 0.8), pages).slice(0, 3), repeated);
  assert.equal(lineAt(lines, 'p1', { x: 0.6, y: 0.15 }), 1);
  assert.equal(overlaps(lines, line('p1', 0.1, 0.12)), true);
  assert.equal(overlaps(lines, line('p1', 0, 0.3)), false);
});

test('이어진 악보는 빈 쪽과 제목을 빼고 같은 배율로 맞추고 낮은 화면에서는 줄 수를 줄여 키운다', () => {
  const line = (id, y) => ({ id, x: 0.1, y, w: 0.8, h: 0.125 });
  const pages = [
    { id: 'a', ratio: 0.5, lines: [line(1, 0.125), line(2, 0.375), line(3, 0.625)] },
    { id: 'empty', ratio: 1, lines: [] },
    { id: 'b', ratio: 1, lines: [line(5, 0.5), line(4, 0.25)] },
  ];
  const { crops, rows, scale } = paperLayout(pages, 800, 400);
  assert.deepEqual(crops.map(({ id, y }) => [id, y]), [['a', 0.095], ['b', 0.22]]);
  assert.deepEqual(rows.map(({ id }) => id), [1, 2, 3, 4, 5]);
  assert.ok(Math.abs(crops[0].x - 0.08) < 1e-9 && Math.abs(crops[0].w - 0.84) < 1e-9);
  assert.ok(rows[3].top - rows[2].bottom <= rows[2].top - rows[1].bottom);
  assert.ok(rows[1].bottom <= 390 && rows[3].bottom > 390, '네 줄을 다 넣느라 작아지지 않는다');
  assert.ok(rows[4].bottom - rows[3].top <= 400, '적어도 두 줄은 보인다');
  assert.ok(Math.abs((rows[0].bottom - rows[0].top) / (rows[3].bottom - rows[3].top) - 2) < 1e-9);
  assert.ok(scale < 800 / crops[0].w);

  const portrait = paperLayout(pages, 800, 400, true);
  assert.deepEqual(portrait.crops, crops);
  assert.ok(Math.abs(portrait.rows[3].bottom - 390) < 1e-9, '세로에서는 악보 영역이 낮아도 네 줄을 맞춘다');
  assert.ok(portrait.rows[4].bottom - portrait.rows[1].top <= 390);
  assert.ok(portrait.scale < scale);

  const one = paperLayout([pages[0]], 80, 800);
  assert.ok(Math.abs(one.crops[0].w * one.scale - 80) < 1e-9, '줄이 적으면 폭을 채운다');
  assert.deepEqual(paperLayout([pages[1]], 80, 800), { crops: [], scale: 0, rows: [] });
});

test('온전히 보이는 줄의 절반부터 움직이고 끝에서는 스크롤 범위에 맞춘다', () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ top: i * 100 + 10, bottom: i * 100 + 90 }));
  const target = (index, top = 10, height = 400, options) => paperScroll(rows, index, { top, height, max: 400, ...options });
  assert.equal(target(1), 10);
  assert.equal(target(2), 200, '올라온 줄 위에 10px을 남긴다');
  assert.equal(target(3, 200), 200);
  assert.equal(target(4, 200), 400);
  assert.equal(target(7, 400), 400);
  assert.equal(target(2, 11, 389), 200, '잘린 첫 줄은 보이는 줄 수에 넣지 않는다');
  assert.equal(target(1, 10, 300), 100, '세 줄이면 위 반은 한 줄이다');
  assert.equal(target(0, 10, 100), 10, '한 줄만 보이는 화면에서도 그 줄은 고정한다');
  assert.equal(target(1, 200), 100, '도돌이표로 이전 줄에 돌아간다');
  assert.equal(target(3, 200), 200, '건너가도 위 반에 이미 보이면 유지한다');
  assert.equal(target(4, 210, 400, { loop: { top: 310, bottom: 590 } }), 210);
  assert.equal(target(1, 210, 400, { loop: { top: 10, bottom: 390 } }), 0);
});

test('줄의 한 변만 움직이고 악보 경계와 최소 크기에서 멈춘다', () => {
  const box = { x: 0.125, y: 0.25, w: 0.5, h: 0.125 };
  assert.deepEqual(resizeBox(box, 'left', -1), { ...box, x: 0, w: 0.625 });
  assert.deepEqual(resizeBox(box, 'right', 1), { ...box, w: 0.875 });
  assert.deepEqual(resizeBox(box, 'top', -1), { ...box, y: 0, h: 0.375 });
  assert.deepEqual(resizeBox(box, 'bottom', 1), { ...box, h: 0.75 });
  for (const [side, by, size, min] of [
    ['left', 1, 'w', 0.1], ['right', -1, 'w', 0.1], ['top', 1, 'h', 0.015], ['bottom', -1, 'h', 0.015],
  ]) assert.ok(Math.abs(resizeBox(box, side, by)[size] - min) < 1e-12);
});

test('상자는 크기를 유지한 채 악보의 네 변에서 멈춘다', () => {
  const box = { x: 0.125, y: 0.25, w: 0.5, h: 0.125 };
  assert.deepEqual(moveBox(box, -1, 1), { ...box, x: 0, y: 0.875 });
  assert.deepEqual(moveBox(box, 1, -1), { ...box, x: 0.5, y: 0 });
});

test('줄 크기를 바꾸면 모든 반복의 마디 좌표만 옮기고 다른 줄과 겹치면 거부한다', () => {
  const box = { x: 0.125, y: 0.125, w: 0.5, h: 0.125 };
  const cells = [
    { x: 0.125, y: 0.125, w: 0.375, h: 0.125 },
    { x: 0.5, y: 0.15625, w: 0.125, h: 0.09375 },
  ];
  const written = [
    { ...box, pageId: 'p', id: 1, count: 2, cells, marks: [{ kind: 'repeat', bar: 1 }] },
    { ...box, pageId: 'p', id: 2, count: 1, y: 0.5 },
  ];
  const first = { ...written[0], start: 1, end: 4.5, bars: cells.map((cell, i) => ({
    ...cell, id: `a${i}`, pageId: 'p', songId: 's', start: [1, 2.5][i], end: i ? 4.5 : null,
  })) };
  const repeat = { ...first, ...cells[1], count: 1, cells: [cells[1]], start: 5, end: 7,
    bars: [{ ...first.bars[1], id: 'repeat', start: 5, end: 7 }] };
  const other = { ...written[1], start: 8, end: 10 };
  const lines = [first, repeat, other];
  const next = { ...box, w: 0.25, h: 0.25 };
  const resized = resizeLines(written, lines, 0, next);
  const scaled = [
    { x: 0.125, y: 0.125, w: 0.1875, h: 0.25 },
    { x: 0.3125, y: 0.1875, w: 0.0625, h: 0.1875 },
  ];
  assert.deepEqual(resized.written[0], { ...written[0], ...next, cells: scaled });
  assert.deepEqual(resized.lines[0].cells, scaled);
  assert.deepEqual(resized.lines[1].cells, scaled.slice(1));
  assert.equal(resized.lines[1].x, scaled[1].x);
  assert.equal(resized.lines[2], other);
  assert.deepEqual(resized.lines.map(({ id, start, end }) => [id, start, end]), [[1, 1, 4.5], [1, 5, 7], [2, 8, 10]]);
  const bars = buildBars(resized.lines, 12, 's', () => 'new');
  assert.deepEqual(bars.slice(0, 3), [
    { ...first.bars[0], ...scaled[0] }, { ...first.bars[1], ...scaled[1] }, { ...repeat.bars[0], ...scaled[1] },
  ]);
  assert.equal(resizeLines(written, lines, 0, { ...box, h: 0.5 }), null);

  const moved = moveLines(written, lines, 0, moveBox(box, 0.125, 0.125), ['p']);
  const shifted = cells.map((cell) => ({ ...cell, x: cell.x + 0.125, y: cell.y + 0.125 }));
  assert.equal(moved.reordered, false);
  assert.deepEqual(moved.written[0], { ...written[0], x: 0.25, y: 0.25, cells: shifted });
  assert.deepEqual(moved.lines[0].cells, shifted);
  assert.deepEqual(moved.lines[1], { ...repeat, ...shifted[1], cells: shifted.slice(1),
    bars: [{ ...repeat.bars[0], ...shifted[1] }] });
  assert.equal(moved.lines[2], other);
  assert.deepEqual(moved.lines.map(({ id, start, end }) => [id, start, end]), [[1, 1, 4.5], [1, 5, 7], [2, 8, 10]]);
  assert.deepEqual(moved.lines[0].bars, first.bars.map((bar, i) => ({ ...bar, ...shifted[i] })));
  assert.equal(moveLines(written, lines, 0, moveBox(box, 0, 0.375), ['p']), null);
  const otherPage = { ...written[1], pageId: 'q' };
  assert.ok(moveLines([written[0], otherPage], lines, 0, moveBox(box, 0, 0.375), ['p', 'q']));
});

test('상자가 읽는 순서에서 다른 줄을 넘을 때만 새 자리에 끼운다', () => {
  const line = (id, x, y) => ({ id, pageId: 'p', x, y, w: 0.25, h: 0.125 });
  const top = line(1, 0, 0.125);
  const right = line(2, 0.5, 0.125);
  const bottom = line(3, 0, 0.5);
  const written = [right, bottom, top];
  const moved = (dx, dy) => moveLines(written, written, 2, moveBox(top, dx, dy), ['p']);
  const small = moved(0, 0.03125);
  assert.equal(small.reordered, false);
  assert.deepEqual(small.written.map(({ id }) => id), [2, 3, 1]);
  for (const [dx, dy, order] of [[0, 0.625, [2, 3, 1]], [0.75, 0, [2, 1, 3]]]) {
    const crossed = moved(dx, dy);
    assert.equal(crossed.reordered, true);
    assert.deepEqual(crossed.written.map(({ id }) => id), order);
  }
});

test('폭에 막힌 줄은 가운데에 가까운 마디 사이에서 반으로 자른다', () => {
  const line = { id: 1, pageId: 'a', x: 0.1, y: 0.2, w: 0.8, h: 0.1, cuts: [0.1, 0.3, 0.52, 0.7] };
  const rest = { ...line, id: 2, y: 0.34, cuts: [0.1] };
  const strips = splitLines([line, rest]);
  assert.deepEqual(strips.map(({ id, line: of }) => [id, of]), [['1:0', 1], ['1:1', 1], ['2:0', 2]]);
  assert.ok(Math.abs(strips[0].w - 0.42) < 1e-9 && Math.abs(strips[1].x - 0.52) < 1e-9);
  assert.ok(Math.abs(strips[0].y - 0.17) < 1e-9 && strips[0].y + strips[0].h <= strips[2].y + 1e-9, '이웃 줄과 겹치지 않는다');
  assert.equal(strips[2].w, 0.8);
});

test('반 줄로 나눴을 때 배율이 충분히 커지는지 비교한다', () => {
  const lines = Array.from({ length: 6 }, (_, id) => ({ id, pageId: 'a', x: 0.06, y: 0.05 + id * 0.16, w: 0.88, h: 0.1, cuts: [0.5] }));
  const full = [{ id: 'a', ratio: 1, lines }];
  const halved = splitLines(lines).map((line) => ({ id: line.id, ratio: 1, lines: [line] }));
  assert.equal(splitFits(full, halved, 366, 550), true);
  assert.equal(splitFits(full, halved, 820, 230), false);
  assert.equal(splitFits([], [], 366, 550), false);
});
