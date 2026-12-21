import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxFrom, fitLines, insertLine, lineAt, overlaps, pointAt } from '../score.js';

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

test('두꺼운 줄도 지금 칠 두 줄은 화면 안에 다 들어온다', () => {
  for (const h of [0.08, 0.15, 0.3, 0.6]) {
    for (const [width, height] of [[1100, 540], [740, 900], [700, 300]]) {
      const line = { h };
      const { scale, count, preview } = fitLines([line, line], [line, line], width, height, 2);
      assert.ok(scale <= width && scale > 0);
      assert.ok(scale * h * 2 + preview * h * count <= height, `${h} ${width}x${height}`);
    }
  }
});
