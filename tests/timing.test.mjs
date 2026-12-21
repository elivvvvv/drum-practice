import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeBar, endOf, nudge, rangeFor } from '../timing.js';

function bar(id, start, { end = null, joinsNext = true } = {}) {
  return { id, start, end, joinsNext };
}

test('이어진 마지막 두 마디의 시작 간격으로 끝을 추정한다', () => {
  const bars = [bar('a', 10), bar('b', 12)];

  assert.deepEqual(endOf(bars, 0, 20), { sec: 12, source: 'next' });
  assert.deepEqual(endOf(bars, 1, 20), { sec: 14, source: 'estimated' });
  assert.deepEqual(rangeFor(bars, 'a', 'b', 20), { a: 10, b: 14 });
});

test('직접 찍은 끝을 다음 시작과 추정 끝보다 우선한다', () => {
  const bars = [bar('a', 10, { end: 11.5 }), bar('b', 12, { end: 14.3 })];

  assert.deepEqual(endOf(bars, 0, 20), { sec: 11.5, source: 'explicit' });
  assert.deepEqual(endOf(bars, 1, 20), { sec: 14.3, source: 'explicit' });
  assert.deepEqual(rangeFor(bars, 'a', 'b', 20), { a: 10, b: 14.3 });
});

test('직접 찍은 끝과 추정 끝을 곡 길이로 제한한다', () => {
  const bars = [bar('a', 10), bar('b', 12)];

  assert.deepEqual(endOf(bars, 1, 13.8), { sec: 13.8, source: 'estimated' });
  assert.deepEqual(rangeFor(bars, 'a', 'b', 13.8), { a: 10, b: 13.8 });
  bars[1].end = 14.3;
  assert.deepEqual(endOf(bars, 1, 13.8), { sec: 13.8, source: 'explicit' });
  assert.equal(endOf(bars, 1, 12), null);
});

test('시작은 포함하고 끝과 마디 사이 빈 구간은 제외한다', () => {
  const bars = [bar('a', 10, { end: 11.5, joinsNext: false }), bar('b', 12, { end: 14 })];

  assert.equal(activeBar(bars, 9.9, 20), null);
  assert.equal(activeBar(bars, 10, 20), 'a');
  assert.equal(activeBar(bars, 11.5, 20), null);
  assert.equal(activeBar(bars, 11.8, 20), null);
  assert.equal(activeBar(bars, 12, 20), 'b');
  assert.equal(activeBar(bars, 14, 20), null);
});

test('불연속 마디는 직접 찍은 끝이 필요하고, 끊긴 시작 간격으로 추정하지 않는다', () => {
  const bars = [bar('a', 10, { joinsNext: false }), bar('b', 12)];

  assert.equal(endOf(bars, 0, 20), null);
  assert.equal(endOf(bars, 1, 20), null);
  assert.equal(activeBar(bars, 10.5, 20), null);
  assert.equal(rangeFor(bars, 'a', 'b', 20), null);

  bars[0].joinsNext = true;
  bars[1].joinsNext = false;
  assert.equal(endOf(bars, 1, 20), null);
});

test('마디 하나는 직접 찍은 끝이 있을 때 범위를 만든다', () => {
  const bars = [bar('a', 10)];

  assert.equal(rangeFor(bars, 'a', 'a', 20), null);
  bars[0].end = 12;
  assert.deepEqual(rangeFor(bars, 'a', 'a', 20), { a: 10, b: 12 });
});

test('시작 시각이 같거나 역순인 마디 배열을 거부한다', () => {
  for (const starts of [[10, 10], [12, 10]]) {
    const bars = [bar('a', starts[0], { end: 14 }), bar('b', starts[1], { end: 15 })];

    assert.equal(endOf(bars, 0, 20), null);
    assert.equal(activeBar(bars, 13, 20), null);
    assert.equal(rangeFor(bars, 'a', 'b', 20), null);
  }
});

test('순서가 뒤집혔거나 없는 마디를 지정한 범위를 거부한다', () => {
  const bars = [bar('a', 10), bar('b', 12)];

  assert.equal(rangeFor(bars, 'b', 'a', 20), null);
  assert.equal(rangeFor(bars, 'missing', 'b', 20), null);
  assert.equal(rangeFor(bars, 'a', 'missing', 20), null);
});

test('한 단계에 0.1초씩 보정하고 곡의 시작과 끝에서 제한한다', () => {
  assert.equal(nudge(10, -1, 20), 9.9);
  assert.equal(nudge(10, 2, 20), 10.2);
  assert.equal(nudge(10.25, -1, 20), 10.15);
  assert.equal(nudge(0.05, -1, 20), 0);
  assert.equal(nudge(19.95, 1, 20), 20);
});

test('템포로 이어지는 마디 시작을 계산하고 곡 끝에서 멈춘다', async () => {
  const { tempoStarts, splitBox } = await import('../timing.js');
  assert.deepEqual(tempoStarts(1, 120, 4, 3, 100), [3, 5, 7]);
  assert.deepEqual(tempoStarts(1, 120, 4, 3, 5.5), [3, 5]);
  assert.deepEqual(tempoStarts(1, 120, 4, 3, 2), []);
  assert.deepEqual(splitBox({ x: 0.1, y: 0.2, w: 0.8, h: 0.1 }, 4).map(({ x }) => Number(x.toFixed(2))), [0.1, 0.3, 0.5, 0.7]);
  assert.equal(splitBox({ x: 0.1, y: 0.2, w: 0.8, h: 0.1 }, 2)[1].w, 0.4);
});
