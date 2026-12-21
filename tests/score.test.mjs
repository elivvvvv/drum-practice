import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxFrom, pointAt } from '../score.js';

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
