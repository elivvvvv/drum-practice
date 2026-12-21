import assert from 'node:assert/strict';
import { test } from 'node:test';
import { barsForRange, buildBars, endOf, endSec, fillStarts, linesOf } from '../timing.js';

function bar(id, start, { end = null, joinsNext = true } = {}) {
  return { id, start, end, joinsNext };
}

test('이어진 마지막 두 마디의 시작 간격으로 끝을 추정한다', () => {
  const bars = [bar('a', 10), bar('b', 12)];

  assert.deepEqual(endOf(bars, 0, 20), { sec: 12, source: 'next' });
  assert.deepEqual(endOf(bars, 1, 20), { sec: 14, source: 'estimated' });
});

test('직접 찍은 끝을 다음 시작과 추정 끝보다 우선한다', () => {
  const bars = [bar('a', 10, { end: 11.5 }), bar('b', 12, { end: 14.3 })];

  assert.deepEqual(endOf(bars, 0, 20), { sec: 11.5, source: 'explicit' });
  assert.deepEqual(endOf(bars, 1, 20), { sec: 14.3, source: 'explicit' });
});

test('직접 찍은 끝과 추정 끝을 곡 길이로 제한한다', () => {
  const bars = [bar('a', 10), bar('b', 12)];

  assert.deepEqual(endOf(bars, 1, 13.8), { sec: 13.8, source: 'estimated' });
  bars[1].end = 14.3;
  assert.deepEqual(endOf(bars, 1, 13.8), { sec: 13.8, source: 'explicit' });
  assert.equal(endOf(bars, 1, 12), null);
});

test('불연속 마디는 직접 찍은 끝이 필요하고, 끊긴 시작 간격으로 추정하지 않는다', () => {
  const bars = [bar('a', 10, { joinsNext: false }), bar('b', 12)];

  assert.equal(endOf(bars, 0, 20), null);
  assert.equal(endOf(bars, 1, 20), null);

  bars[0].joinsNext = true;
  bars[1].joinsNext = false;
  assert.equal(endOf(bars, 1, 20), null);
});

test('시작 시각이 같거나 역순인 마디 배열을 거부한다', () => {
  for (const starts of [[10, 10], [12, 10]]) {
    const bars = [bar('a', starts[0], { end: 14 }), bar('b', starts[1], { end: 15 })];

    assert.equal(endOf(bars, 0, 20), null);
  }
});

const page = 'p';
const line = (y, start, count = 4) => ({ pageId: page, x: 0, y, w: 1, h: 0.1, count, start });
let n = 0;
const newId = () => `b${++n}`;
const at = (bars) => bars.map(({ start }) => Number(start.toFixed(3)));

test('줄을 친 시각으로 마디를 만들고, 만든 마디를 다시 같은 줄로 묶는다', () => {
  const lines = [line(0.1, 3), line(0.3, 11), line(0.5, 19, 2)];
  const bars = buildBars(lines, 60, 's', newId);
  assert.deepEqual(at(bars), [3, 5, 7, 9, 11, 13, 15, 17, 19, 21]);
  assert.equal(bars.at(-1).end, 23);
  assert.ok(bars.slice(0, -1).every(({ end }) => end === null));
  const back = linesOf(bars, 60);
  assert.deepEqual(back.map(({ start, end, count, first }) => [start, end, count, first]), [[3, 11, 4, 0], [11, 19, 4, 4], [19, 23, 2, 8]]);
  assert.deepEqual(buildBars(back, 60, 's', newId), bars);
  const [only] = linesOf(buildBars([line(0.1, 3, 1)], 9, 's', newId), 9);
  assert.deepEqual([only.start, only.end], [3, 9]);
});

test('불규칙한 옛 마디는 줄을 지우거나 더해도 다른 줄의 시각이 그대로다', () => {
  const box = (y, i) => ({ pageId: page, x: i * 0.5, y, w: 0.5, h: 0.1 });
  const old = [1, 2.2, 4, 7, 9.5, 10].map((start, i) => ({
    ...bar(`old${i}`, start), songId: 's', ...box(0.1 + Math.floor(i / 2) * 0.2, i % 2),
  }));
  old[5].end = 12.5;
  const lines = linesOf(old, 60);
  assert.equal(lines.length, 3);

  const removed = buildBars(lines.toSpliced(1, 1), 60, 's', newId);
  assert.deepEqual(removed, [old[0], { ...old[1], end: 4 }, old[4], old[5]]);

  const added = buildBars([...lines, line(0.8, 12, 2)], 60, 's', newId);
  assert.deepEqual(added.slice(0, 5), old.slice(0, 5));
  assert.equal(added[5].end, null);
  assert.equal(endSec(added, 5, 60), 12);
  assert.equal(added.length, 8);

  // 앞 줄이 걸쳐 있던 자리에 새 줄이 들어오면 앞 줄도 다시 나눈다.
  const between = buildBars([lines[0], line(0.2, 2, 2), ...lines.slice(1)], 60, 's', newId);
  assert.deepEqual(at(between), [1, 1.5, 2, 3, 4, 7, 9.5, 10]);
});

test('같은 줄을 두 번 지나는 곡은 연주 순서대로 따로 묶는다', () => {
  const bars = [0, 0.5, 0, 0.5].map((x, i) => ({ ...bar(`r${i}`, i), pageId: page, x, y: 0.1, w: 0.5, h: 0.1 }));
  assert.deepEqual(linesOf(bars, 60).map(({ first }) => first), [0, 2]);
});

test('남은 줄은 마디 평균 길이로 채우고 곡이 짧으면 끝을 넘지 않는다', () => {
  const lines = [line(0.1, 2), line(0.2, 10, 2), line(0.3, null), line(0.4, null)];
  assert.deepEqual(fillStarts(lines, 100).map(({ start }) => start), [2, 10, 14, 22]);
  const short = fillStarts(lines, 20);
  assert.deepEqual(short.map(({ start }) => start), [2, 10, 12, 16]);
  assert.equal(buildBars(short, 20, 's', newId).at(-1).end, 20);
  assert.equal(fillStarts([line(0.1, 2), line(0.2, null)], 20)[1].start, null);
});

test('반복 구간을 마디 번호로 되찾는다', () => {
  const bars = [bar('a', 1), bar('b', 3), bar('c', 5, { end: 8 })];
  assert.deepEqual(barsForRange(bars, 3, 8, 60), { first: 1, last: 2 });
  assert.equal(barsForRange(bars, 3.1, 8, 60), null);
});
