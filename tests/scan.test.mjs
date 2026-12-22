import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectQuad, enhancePaper, solveHomography, warpPerspective } from '../scan.js';

const point = (x, y) => ({ x, y });
const square = [point(0, 0), point(1, 0), point(1, 1), point(0, 1)];
const rgba = (values) => Uint8ClampedArray.from(values.flatMap((v) => [v, v, v, 255]));

test('그림자와 오선이 있어도 사다리꼴 종이의 네 모서리를 5px 이내로 찾는다', () => {
  const w = 256, h = 192;
  const corners = [point(54, 20), point(202, 31), point(226, 171), point(30, 158)];
  const gray = Uint8Array.from({ length: w * h }, (_, i) => {
    const x = i % w, y = Math.floor(i / w);
    const inside = corners.every(({ x: ax, y: ay }, j) => {
      const { x: bx, y: by } = corners[(j + 1) % 4];
      return (bx - ax) * (y - ay) >= (by - ay) * (x - ax);
    });
    if (!inside) return 55;
    if (x > 62 && x < 192 && y > 44 && y < 145 && y % 8 === 0) return 20;
    return 220 - Math.max(0, x - 134) * 1.6;
  });
  const { quad, automatic } = detectQuad(gray, w, h);
  assert.equal(automatic, true);
  for (const [i, { x, y }] of quad.entries()) {
    assert.ok(Math.hypot(x * (w - 1) - corners[i].x, y * (h - 1) - corners[i].y) <= 5,
      `모서리 ${i}: ${x}, ${y}`);
  }
});

test('균일하거나 거의 균일한 사진은 사진 전체에서 수동 편집을 시작한다', () => {
  for (const gray of [new Uint8Array(64).fill(140), Uint8Array.from({ length: 64 }, (_, i) => 140 + i % 5)]) {
    assert.deepEqual(detectQuad(gray, 8, 8), { automatic: false, quad: square });
  }
});

test('오선이 가장자리까지 차고 한쪽이 그늘진 사진은 전체를 선택한다', () => {
  const w = 256, h = 192;
  const gray = Uint8Array.from({ length: w * h }, (_, i) => {
    const x = i % w, y = Math.floor(i / w);
    const staffRow = y % 48;
    if (staffRow < 25 && staffRow % 5 < 2) return 25;
    return 232 - Math.max(0, x - w / 2) * 0.9;
  });
  assert.deepEqual(detectQuad(gray, w, h), { automatic: false, quad: square });
});

test('호모그래피로 네 점을 0.01px 미만 오차로 대응시키고 잘못된 사각형을 거부한다', () => {
  const from = [point(0, 0), point(249, 0), point(249, 199), point(0, 199)];
  const to = [point(37, 20), point(191, 34), point(220, 184), point(15, 165)];
  const matrix = solveHomography(from, to);
  assert.ok(matrix instanceof Float64Array);
  const [a, b, c, d, e, f, g, h, k] = matrix;
  for (const [i, { x, y }] of from.entries()) {
    const z = g * x + h * y + k;
    assert.ok(Math.hypot((a * x + b * y + c) / z - to[i].x, (d * x + e * y + f) / z - to[i].y) < 0.01);
  }
  assert.equal(solveHomography(from.map(({ x }) => point(x, 0)), to), null);
  assert.equal(solveHomography(from, [to[0], to[2], to[1], to[3]]), null);
  assert.equal(solveHomography(from, [point(0, 0), point(1, 0), point(1, 0.0001), point(0, 1)]), null);
});

test('원근 보정은 픽셀 중심에서 항등 변환과 양선형 보간을 수행한다', () => {
  const pixels = rgba([0, 100, 100, 200]);
  assert.deepEqual(warpPerspective(pixels, 2, 2, square), { data: pixels, width: 2, height: 2 });
  const inset = [point(0.5, 0.5), point(1, 0.5), point(1, 1), point(0.5, 1)];
  const { data } = warpPerspective(pixels, 2, 2, inset);
  assert.ok(Math.abs(data[0] - 100) <= 1);
  assert.equal(warpPerspective(pixels, 2, 2, [square[0], square[2], square[1], square[3]]), null);
  assert.equal(warpPerspective(new Uint8ClampedArray(2300 * 8 * 4), 2300, 8, square).width, 2200);
});

test('종이 밝기를 고르게 하면서 한 픽셀 오선의 대비와 원본을 보존한다', () => {
  const w = 256, h = 96;
  const pixels = rgba(Array.from({ length: w * h }, (_, i) => {
    return Math.floor(i / w) % 12 === 6 ? 35 : 150 + 85 * (i % w) / (w - 1);
  }));
  const result = enhancePaper(pixels, w, h);
  const average = (y, x) => Array.from({ length: 12 }, (_, i) => result[(y * w + x + i) * 4])
    .reduce((sum, value) => sum + value, 0) / 12;
  assert.ok(Math.abs(average(5, 0) - average(5, w - 12)) <= 15);
  assert.ok(average(5, 0) - average(6, 0) >= 80);
  assert.ok(average(5, w - 12) - average(6, w - 12) >= 80);
  assert.equal(pixels[0], 150);
});
