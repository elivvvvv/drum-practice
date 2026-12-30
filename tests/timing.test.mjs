import assert from 'node:assert/strict';
import { test } from 'node:test';
import { barForPoint, countIn, barsForRange, buildBars, draftOf, endOf, endSec, fillStarts, firstFromTap, firstOf, lateBy, linesOf, measuredBpm, medianBpm, originalBpm, rampBarRange, rateForSpeed, requiredCountIn, saveDetectedFirst, shiftLines, stepTen, timeLines, validFirst, weakBars, weakSections } from '../timing.js';
import { validateBundle } from '../db.js';
import { beatMap, clickTimes } from '../player.js';

test('입력한 BPM은 반올림 전 원본을 기준으로 빠르기를 계산한다', () => {
  assert.equal(rateForSpeed(105, 120.4), 105 / 120.4);
  assert.equal(rateForSpeed(120, 120.4), 1);
  assert.equal(rateForSpeed(87, null), 0.87);
  assert.equal(rateForSpeed(29, 120.4), 0.25);
  assert.equal(rateForSpeed(181, 120.4), 1.5);
});

test('±10은 10단위로 올리거나 내리고 양 끝에서 멈춘다', () => {
  assert.equal(stepTen(103, 1, 20, 400), 110);
  assert.equal(stepTen(103, -1, 20, 400), 100);
  assert.equal(stepTen(110, 1, 20, 400), 120);
  assert.equal(stepTen(110, -1, 20, 400), 100);
  assert.equal(stepTen(395, 1, 20, 400), 400);
  assert.equal(stepTen(23, -1, 20, 400), 20);
  // 원본 125: 버튼은 원본에서 멈추고 거기서 내리면 120이다.
  assert.equal(stepTen(110, 1, 31, 125), 120);
  assert.equal(stepTen(120, 1, 31, 125), 125);
  assert.equal(stepTen(125, -1, 31, 125), 120);
  assert.equal(stepTen(40, -1, 31, 125), 31);
  assert.equal(stepTen(31, 1, 31, 125), 40);
  assert.equal(stepTen(150, -1, 25, 100), 140);
});

function bar(id, start, { end = null, joinsNext = true } = {}) {
  return { id, start, end, joinsNext };
}

test('메모 위치는 연주 회차와 상관없이 악보의 같은 칸에 있다', () => {
  const cell = { pageId: 'p', x: 0.2, y: 0.3, w: 0.3, h: 0.1 };
  const bars = [{ ...cell, start: 0 }, { ...cell, start: 5 }];
  const point = { page: 0, x: 0.3, y: 0.35 };
  assert.equal(barForPoint(bars, ['p'], point), 0);
  assert.equal(barForPoint(bars, ['p'], { ...point, page: 1 }), -1);
  assert.equal(barForPoint(bars, ['p'], { ...point, y: 0.8 }), -1);
  assert.deepEqual(weakBars(bars, ['p'], [point, point]), [0]);
});

test('가속 범위는 시작 바로 앞의 재생 가능한 마디만 포함한다', () => {
  const available = (i) => i >= 0 && i !== 2;
  const range = { first: 5, last: 8 };
  for (const [index, first, last] of [[6, 4, 8], [9, 8, 9], [0, 0, 0], [3, 3, 3]]) {
    assert.deepEqual(rampBarRange(index, range, available), {
      base: index === 6 ? range : { first: index, last: index }, bars: { first, last },
    });
  }
});

test('필수 카운트인은 첫 마디에서 BPM 없이 세고, 길이를 알 수 없으면 BPM을 사용한다', () => {
  const bars = [bar('a', 0, { end: 1 })];
  assert.deepEqual(requiredCountIn(bars, 0, 1, null), { from: 0, length: 1, times: [0, 0.25, 0.5, 0.75] });
  assert.deepEqual(requiredCountIn(bars, 0, 0, { bpm: 120, beats: 3 }), { from: 0, length: 1.5, times: [0, 0.5, 1] });
  assert.equal(requiredCountIn(bars, 0, 0, null), null);
});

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

test('BPM과 첫 박만으로 모든 줄의 시작을 계산한다', () => {
  // 90 BPM, 4박, 스틱 네 번(2.667초) 뒤에 시작하는 16마디
  const four = [0.1, 0.3, 0.5, 0.7].map((y) => line(y, null));
  const lines = timeLines(four, 8 / 3, { bpm: 90, beats: 4 });
  assert.deepEqual(at(lines), [2.667, 13.333, 24, 34.667]);
  const bars = buildBars(lines, 60, 's', newId);
  assert.equal(bars.length, 16);
  assert.ok(bars.every(({ start }, i) => Math.abs(start - 8 / 3 * (i + 1)) < 1e-9));
  assert.ok(Math.abs(bars.at(-1).end - 45.333) < 0.001);
  // 한 줄짜리 곡도 음악 끝까지 늘어나지 않고, 음악이 조금 먼저 끝나도 간격은 그대로다.
  assert.deepEqual(at(buildBars(timeLines([line(0.1, 9)], 1, { bpm: 60, beats: 3 }), 60, 's', newId)), [1, 4, 7, 10]);
  const cut = buildBars(lines, 44, 's', newId);
  assert.deepEqual(at(cut), at(bars));
  assert.equal(cut.at(-1).end, 44);
  assert.ok(lateBy(lines, 44) < 0);
  assert.ok(lateBy(lines, 42) > 0);
});

test('첫 줄이 8마디이면 BPM으로 계산한 둘째 줄은 8마디 뒤에 시작한다', () => {
  const lines = [line(0.1, null, 8), line(0.3, null)];
  assert.deepEqual(at(timeLines(lines, 3, { bpm: 120, beats: 4 })), [3, 19]);
});

test('고른 줄에서 앞의 쉬는 마디를 빼고, 한 박도 남지 않으면 거절한다', () => {
  const lines = [9, 12, 4].map((count, i) => line(0.1 + i * 0.2, null, count));
  const tempo = { bpm: 120, beats: 3 };
  assert.equal(firstFromTap(lines, 0, 2, tempo), 2);
  const first = firstFromTap(lines, 2, 33.5, tempo);
  assert.deepEqual(at(timeLines(lines, first, tempo)), [2, 15.5, 33.5]);
  assert.ok(Math.abs(firstFromTap(lines, 2, 31.2, tempo) + 0.3) < 1e-9, '못갖춘마디면 0초보다 앞이 된다');
  assert.equal(firstFromTap(lines, 2, 29, tempo), null);
  assert.equal(firstFromTap(lines, 2, 36.5, tempo, 2), 2);
  assert.ok(Math.abs(firstFromTap(lines, 2, 34.2, tempo, 2) + 0.3) < 1e-9);
  assert.equal(firstFromTap(lines, 2, 32, tempo, 2), null);
});

test('못갖춘마디는 첫 마디만 짧고 나머지는 BPM 간격을 지킨다', () => {
  const tempo = { bpm: 115, beats: 4 };
  const step = 240 / 115;
  const starts = (items) => items.map(({ start }) => start);
  const near = (a, b) => a.forEach((value, i) => assert.ok(Math.abs(value - b[i]) < 1e-9, `${a} / ${b}`));
  const lines = [line(0.1, null, 1), line(0.25, null, 4), line(0.4, null, 4)];
  const first = firstFromTap(lines, 1, 1.46, tempo);
  near([first], [1.46 - step]);
  const timed = timeLines(lines, first, tempo);
  near(starts(timed), [0, 1.46, 1.46 + 4 * step]);
  const bars = buildBars(timed, 60, 's', newId);
  near(starts(bars), [0, ...Array.from({ length: 8 }, (_, i) => 1.46 + i * step)]);
  near([bars.at(-1).end], [1.46 + 8 * step]);
  near([firstOf(bars, tempo), firstOf(timed, tempo)], [first, first]);
  // 한 줄에 여러 마디가 있어도 첫 마디만 짧다.
  near(starts(buildBars(timeLines([line(0.1, null, 4)], first, tempo), 60, 's', newId)), [0, 1.46, 1.46 + step, 1.46 + 2 * step]);
  const clicks = clickTimes(bars, 4, 60);
  assert.deepEqual(clicks.slice(0, 3).map(({ beat }) => beat), [2, 3, 0]);
  near(clicks.slice(0, 3).map(({ time }) => time), [1.46 - step / 2, 1.46 - step / 4, 1.46]);
  const count = countIn(bars, 4, 0, 60, tempo);
  assert.equal(count.from, 0);
  const beats = (count.length + 1.46) / (step / 4);
  assert.ok(Math.abs(beats - Math.round(beats)) < 1e-9, '센 박이 둘째 마디 첫 박까지 이어진다');
  near([count.length + clicks[0].time - count.times.at(-1)], [step / 4]);
  assert.equal(firstOf([{ start: 0 }, { start: step }], tempo), 0);
  assert.equal(firstOf([{ start: 0 }, { start: 1 }], null), 0);
});

test('Shine의 못갖춘마디와 정박에서 네 번 세고 바로 첫 본박을 친다', () => {
  const tempo = { bpm: 116, beats: 4 };
  const step = 0.51725;
  const whole = step * 4;
  for (const [start, length, firstClick, countLength] of [
    [0, 1.36, 0.3255, 1.7435],
    [0, 2 * step, 0, whole],
    [0, whole, 0, whole],
    [0, 2 * step + 0.01, 0.01, whole],
    [0, 2 * step - 0.0005, 0, whole],
    [0, whole - 0.05, step - 0.05, 3 * step + 0.05],
    [0.298, whole, 0.298, 1.771],
  ]) {
    const duration = start + length + whole;
    const bars = [{ start, joinsNext: true }, { start: start + length, end: duration }];
    const lead = countIn(bars, 4, 0, duration, tempo);
    const [click] = clickTimes(bars, 4, duration, 1, true);
    assert.deepEqual(requiredCountIn(bars, 0, duration, tempo), lead);
    assert.equal(lead.times.length, 4);
    const actual = [...lead.times, lead.length, click.time, lead.length + click.time];
    const expected = [0, step, 2 * step, 3 * step, countLength, firstClick, countLength + firstClick];
    actual.forEach((time, i) => assert.ok(Math.abs(time - expected[i]) < 1e-9, `${time} / ${expected[i]}`));
  }
});

test('0초 직전에 정박이 있으면 네 박을 다 세고 0초에 그 정박을 친다', () => {
  const tempo = { bpm: 116, beats: 4 };
  const step = 60 / tempo.bpm;
  const duration = 10;
  const lines = [line(0.1, null, 1), line(0.25, null, 1)];
  for (const [first, beat] of [[-0.001, 0], [-0.01, 0], [-0.015, 0], [-step - 0.01, 1]]) {
    const bars = buildBars(timeLines(lines, first, tempo), duration, 's', newId);
    const lead = countIn(bars, tempo.beats, 0, duration, tempo);
    const map = beatMap(bars, tempo.beats, duration, true);
    assert.equal(lead.from, 0);
    assert.equal(lead.times.length, tempo.beats);
    assert.ok(Math.abs(lead.length - lead.times.at(-1) - step) < 1e-9, `첫 박 ${first}초`);
    assert.equal(map.beat(0), beat);
    assert.equal(map.time(beat), 0);
    for (const split of [1, 2]) {
      const [click] = clickTimes(bars, tempo.beats, duration, split, true);
      assert.deepEqual([click.time, click.beat, click.part], [0, beat, 0]);
    }
  }
});

test('0초 직전에 쪼갠 박이 있어도 함께 듣는 첫 클릭은 다음 정박이다', () => {
  const tempo = { bpm: 116, beats: 4 };
  const step = 60 / tempo.bpm;
  const duration = 10;
  const lines = [line(0.1, null, 1), line(0.25, null, 1)];
  const bars = buildBars(timeLines(lines, -step / 2 - 0.01, tempo), duration, 's', newId);
  const [click] = clickTimes(bars, tempo.beats, duration, 2, true);
  assert.deepEqual([click.beat, click.part], [1, 0]);
  assert.ok(Math.abs(click.time - (step / 2 - 0.01)) < 1e-9);
});

test('0초 뒤에 시작하는 첫 마디는 둘째 줄을 당겨도 네 박을 다 센다', () => {
  const tempo = { bpm: 116, beats: 4 };
  const whole = 60 * tempo.beats / tempo.bpm;
  const start = 0.298;
  const duration = 10;
  for (const shift of [0.01, 0.1]) {
    const lines = [line(0.1, null, 1), { ...line(0.25, null, 1), nudge: -shift }, line(0.4, null, 1)];
    const bars = buildBars(timeLines(lines, start, tempo), duration, 's', newId);
    const lead = countIn(bars, tempo.beats, start, duration, tempo);
    const step = (whole + shift) / tempo.beats;
    assert.equal(lead.from, start);
    assert.equal(lead.times.length, tempo.beats);
    assert.ok(Math.abs(lead.length - lead.times.at(-1) - step) < 1e-9, `둘째 줄을 ${shift}초 당김`);
    const map = beatMap(bars, tempo.beats, duration, true);
    const click = clickTimes(bars, tempo.beats, duration, 1, true).find(({ bar }) => bar === 0);
    assert.equal(map.beat(start), 0);
    assert.equal(map.time(0), start);
    assert.ok(Math.abs(click.time - start) < 1e-9);
  }
});

test('8마디 쉼표 뒤 4마디씩 치면 자동으로 채운 줄도 120 BPM에서 한 마디가 2초다', () => {
  const lines = [line(0.1, 3, 8), line(0.25, 19), line(0.4, 27), line(0.55, null), line(0.7, null)];
  const filled = fillStarts(lines, 60, 4);
  assert.deepEqual(at(filled), [3, 19, 27, 35, 43]);
  assert.deepEqual(at(buildBars(filled, 60, 's', newId)), Array.from({ length: 24 }, (_, i) => 3 + i * 2));
  assert.equal(buildBars(filled, 60, 's', newId).at(-1).end, 51);
});

test('앞에서 연달아 친 줄의 마디 수와 한 마디 박 수로 BPM을 구한다', () => {
  const lines = [line(0.1, 3, 8), line(0.25, 19), line(0.4, 27, 6), line(0.55, null)];
  assert.equal(measuredBpm(lines, 4), 120);
  assert.equal(measuredBpm(lines, 3), 90);
  assert.equal(measuredBpm(lines.with(2, line(0.4, 28, 6)), 4), 115);
  assert.equal(measuredBpm([lines[0], lines[3], lines[2]], 4), null);
  assert.equal(measuredBpm(lines.slice(0, 1), 4), null);
  assert.equal(measuredBpm([lines[0], line(0.25, 3)], 4), null);
  assert.equal(measuredBpm([lines[0], line(0.25, 2)], 4), null);
});

test('둘째 줄부터 재면 전주를 건너뛰고 120 BPM으로 남은 줄을 채운다', () => {
  const lines = [line(0.1, 0.81, 8), line(0.25, 18.967), line(0.4, 26.988), line(0.55, null), line(0.7, null)];
  assert.equal(measuredBpm(lines, 4, 1), 120);
  assert.notEqual(measuredBpm(lines, 4), 120);
  assert.equal(measuredBpm(lines.slice(0, 2), 4, 1), null);
  const incomplete = lines.with(2, { ...lines[2], start: null });
  assert.equal(fillStarts(incomplete, 60, 4, 1), incomplete);
  const filled = fillStarts(lines, 60, 4, 1);
  assert.deepEqual(filled.slice(0, 3), lines.slice(0, 3));
  assert.deepEqual(at(filled), [0.81, 18.967, 26.988, 34.988, 42.988]);
  assert.notDeepEqual(at(fillStarts(lines, 60, 4)), at(filled));
  assert.deepEqual(at(fillStarts(lines, 44.988, 4, 1)), [0.81, 18.967, 26.988, 32.988, 38.988]);
});

test('둘째 줄부터 두 번 치면 전주와 뒷줄을 같은 빠르기로 채운다', () => {
  const lines = [line(0.1, null, 8), line(0.25, 18.842), line(0.4, 26.842), line(0.55, null), line(0.7, null)];
  assert.equal(measuredBpm(lines, 4, 1), 120);
  const incomplete = lines.with(2, { ...lines[2], start: null });
  assert.equal(fillStarts(incomplete, 60, 4, 1), incomplete);
  const filled = fillStarts(lines, 60, 4, 1);
  assert.deepEqual(at(filled).map((start) => Number(start.toFixed(3))), [2.842, 18.842, 26.842, 34.842, 42.842]);
  assert.deepEqual(filled.slice(1, 3), lines.slice(1, 3));
});

test('전주 시간이 모자라면 0초부터 친 줄까지 마디 수에 맞춰 나눈다', () => {
  const lines = [line(0.1, null, 8), line(0.25, null, 4), line(0.4, 6), line(0.55, 14), line(0.7, null)];
  assert.deepEqual(at(fillStarts(lines, 60, 4, 2)), [0, 4, 6, 14, 22]);
});

test('앞에 시각이 섞여 있으면 기존 시각 사이의 빈 줄만 채운다', () => {
  const lines = [line(0.1, null), line(0.25, 4), line(0.4, null), line(0.55, 8), line(0.7, 16)];
  assert.deepEqual(at(fillStarts(lines, 60, 4, 3)), [0, 4, 6, 8, 16]);
});

test('마지막 줄까지 직접 치면 건너뛴 앞 줄만 채운다', () => {
  const lines = [line(0.1, null, 8), line(0.25, 19), line(0.4, 27), line(0.55, 36), line(0.7, 43)];
  const filled = fillStarts(lines, 60, 4, 1);
  assert.equal(filled[0].start, 3);
  assert.deepEqual(filled.slice(1), lines.slice(1));
  assert.equal(lines[0].start, null);
});

test('긴 구간에서 잰 BPM은 허용 폭을 벗어나면 반올림 없이 채운다', () => {
  for (const bpm of [117.4, 117.43]) {
    const span = 64 * 240 / bpm;
    const lines = [line(0.1, 0, 64), line(0.25, span), line(0.4, null)];
    assert.ok(Math.abs(measuredBpm(lines, 4) - bpm) < 1e-10);
    assert.ok(Math.abs(fillStarts(lines, 200, 4)[2].start - (span + 960 / bpm)) < 1e-10);
  }
});

test('확인 BPM은 마지막 줄을 빼고 마디 수로 가중해 전주에 끌려가지 않는다', () => {
  const lines = [line(0.1, 0.81, 8), line(0.25, 18.967), line(0.4, 26.988), line(0.55, 34.988), line(0.7, 42.988), line(0.85, 50.988)];
  assert.equal(medianBpm(lines, 4), 120);
  assert.equal(medianBpm(lines.slice(0, 1), 4), null);
  // 전주가 두 줄이어도 본 연주 한 줄의 마디 수가 더 많다.
  const weighted = [line(0.1, 0, 1), line(0.25, 3, 1), line(0.4, 6, 4), { ...line(0.55, 14, 64), end: 206 }];
  assert.equal(medianBpm(weighted, 4), 120);
});

test('손으로 맞춘 곡은 간격을 그대로 두고 통째로 옮긴다', () => {
  const lines = [{ ...line(0.1, 2), end: 6, bars: [bar('a', 2), bar('b', 4, { end: 6 })] }, line(0.3, 7)];
  assert.deepEqual(shiftLines(lines, 0.5), [{ ...line(0.1, 2.5), end: 6.5, bars: [bar('a', 2.5), bar('b', 4.5, { end: 6.5 })] }, line(0.3, 7.5)]);
});

test('첫 박에 3.5초를 적으면 첫 줄과 뒤 줄이 함께 움직이고 잘못된 값은 유지한다', () => {
  const lines = [line(0.1, 2), line(0.3, 7)];
  const apply = (first) => validFirst(first, 30) ? shiftLines(lines, first - lines[0].start) : lines;
  assert.deepEqual(at(apply(3.5)), [3.5, 8.5]);
  assert.deepEqual(at(timeLines(lines, 3.5, { bpm: 120, beats: 4 })), [3.5, 11.5]);
  assert.equal(validFirst(0, 30), true);
  for (const first of [-1, NaN, Infinity, '', '숫자', 30, 31]) assert.equal(apply(first), lines);
});

test('반복 구간을 마디 번호로 되찾는다', () => {
  const bars = [bar('a', 1), bar('b', 3), bar('c', 5, { end: 8 })];
  assert.deepEqual(barsForRange(bars, 3, 8, 60), { first: 1, last: 2 });
  assert.equal(barsForRange(bars, 3.1, 8, 60), null);
});

test('약한 마디는 점을 품은 가장 가까운 상자의 첫 연주 순서로 찾는다', () => {
  const box = { pageId: 'p1', x: 0, y: 0, w: 0.5, h: 0.5 };
  const bars = [
    box, { ...box, x: 0.25 }, { ...box, pageId: 'p2' }, { ...box }, { ...box, x: 0.25 },
  ];
  const point = (page, x, y = 0.25) => ({ page, x, y });

  assert.deepEqual(weakBars(bars, ['p1', 'p2'], [point(1, 0.25), point(0, 0.375), point(0, 0.3)]), [0, 2]);
  assert.deepEqual(weakBars(bars, ['p1', 'p2'], [point(0, 0.5), point(0, 0.6)]), [1]);
  assert.deepEqual(weakBars(bars, ['p2', 'p1'], [point(1, 0.6), point(0, 0.25)]), [1, 2]);
  assert.deepEqual(weakBars(bars, ['p1', 'p2'], [point(0, 0.8), point(1, 0.25, 0.6), point(2, 0.25)]), []);
});

test('약한 마디의 연주 순서가 이어지는 곳만 한 조각으로 묶는다', () => {
  assert.deepEqual(weakSections([]), []);
  assert.deepEqual(weakSections([0, 1, 4, 7, 8, 9]), [
    { first: 0, last: 1 }, { first: 4, last: 4 }, { first: 7, last: 9 },
  ]);
});

test('연습 빠르기에 쓸 원본 BPM은 저장된 BPM이나 줄 시각에서 얻는다', () => {
  const lines = [{ start: 1, count: 4 }, { start: 9, count: 4 }];
  assert.equal(originalBpm({ bpm: 128.5 }, lines), 128.5);
  assert.equal(originalBpm(null, lines), 120);
  assert.equal(originalBpm(null, lines.slice(0, 1)), null);
  assert.equal(originalBpm(null, [{ ...lines[0], start: null }, lines[1]]), null);
  assert.equal(originalBpm(null, [{ ...lines[0], start: undefined }, lines[1]]), null);
  assert.equal(originalBpm(null, [lines[0], lines[0]]), null);
  for (const bpm of [NaN, Infinity, 0, -120]) assert.equal(originalBpm({ bpm }, lines), null);
});

test('들어가기 전 한 마디: 마디 가운데는 그 마디 처음부터, 전주는 다음 박에 이어지게 센다', () => {
  const bars = [{ start: 3, end: null, joinsNext: true }, { start: 5, end: null, joinsNext: true }, { start: 8, end: null, joinsNext: true }];
  assert.deepEqual(countIn(bars, 4, 3, 20), { from: 3, length: 2, times: [0, 0.5, 1, 1.5] });
  assert.deepEqual(countIn(bars, 3, 6.7, 20), { from: 5, length: 3, times: [0, 1, 2] });
  const near = countIn(bars, 4, 0.2, 20);
  assert.equal(near.from, 0.2);
  assert.ok(Math.abs(near.length - 1.7) < 1e-9); // 다음 박은 0.5초
  assert.deepEqual(countIn(bars, 4, 0, 20), { from: 0, length: 2, times: [0, 0.5, 1, 1.5] });
});

test('따로 옮긴 줄의 nudge는 첫 박을 옮겨도 남고, 첫 박을 다시 읽어도 같다', () => {
  const tempo = { bpm: 120, beats: 4 };
  const lines = [{ count: 4 }, { count: 4, nudge: 0.5 }, { count: 4 }];
  const timed = timeLines(lines, -0.5, tempo);
  assert.deepEqual(timed.map(({ start }) => start), [0, 8, 15.5]);
  assert.equal(timed[0].lead, -0.5);
  assert.equal(firstOf(timed, tempo), -0.5);
  assert.equal(firstOf([{ count: 4, start: null }], tempo), null);
  assert.deepEqual(timeLines(timed, 0.5, tempo).map(({ start }) => start), [0.5, 9, 16.5]);
});

test('첫 줄만 0초 앞으로 옮긴 곡은 저장하고 다시 열기를 되풀이해도 그대로다', () => {
  const tempo = { bpm: 120, beats: 4 };
  for (const count of [2, 4, 1]) {
    let lines = [line(0.1, null, count), line(0.3, null, 2), line(0.5, null, 2)];
    lines = timeLines(lines.map((item, i) => (i ? { ...item, nudge: 1 } : item)), -1, tempo);
    let bars = buildBars(lines, 60, 's', newId);
    const saved = at(bars);
    let previous;
    for (let again = 0; again < 3; again++) {
      const first = firstOf(bars, tempo, count);
      if (count > 1) assert.ok(Math.abs(first + 1) < 1e-9, `${count}마디 첫 박 ${first}`);
      else if (previous !== undefined) assert.equal(first, previous);
      previous = first;
      let taken = 0;
      const read = lines.map((item) => { const start = bars[taken].start; taken += item.count; return { ...item, start, nudge: undefined }; });
      const grid = timeLines(read, first, tempo);
      lines = timeLines(read.map((item, i) => (item.start > 0 ? { ...item, nudge: item.start - grid[i].start } : item)), first, tempo);
      bars = buildBars(lines, 60, 's', newId);
      assert.deepEqual(at(bars), saved);
    }
  }
});

test('마디 수를 줄이거나 첫 박이 0초 앞이어도 줄 순서와 마디가 겹치지 않는다', () => {
  const tempo = { bpm: 120, beats: 4 };
  const moved = timeLines([line(0.1, null, 1), { ...line(0.3, null, 2), nudge: -5 }, line(0.5, null, 2)], 1, tempo);
  assert.ok(moved[1].start > moved[0].start);
  assert.equal(firstOf(moved, tempo), 1);
  assert.ok(Math.abs(moved[1].nudge - (moved[1].start - 3)) < 1e-9, '밀린 만큼 남긴다');
  for (const count of [1, 4]) {
    const lines = timeLines([line(0.1, null, count), { ...line(0.3, null, 2), nudge: -20 }], -1.5, tempo);
    assert.equal(lines[1].lead, undefined);
    const starts = at(buildBars(lines, 60, 's', newId));
    assert.ok(starts.every((start, i) => !i || start > starts[i - 1]), `${starts}`);
  }
});

function firstSoundFixture(tempo = null, secondStart = null) {
  const media = { id: 'audio', mime: 'audio/mpeg', blob: new Blob(['test']) };
  const page = { id: 'page', mime: 'image/png', blob: new Blob(['test']) };
  const lines = [0.2, 0.5].map((y, i) => ({
    pageId: page.id, x: 0.1, y, w: 0.8, h: 0.2, count: 2, start: i === 0 ? null : secondStart,
  }));
  const song = {
    id: 'song', title: '연습곡', pageIds: [page.id], mediaId: media.id,
    draft: draftOf(lines), ...(tempo && { tempo }),
    notes: { [page.id]: [{ color: '#d3261c', points: [[20, 30, 2], [22, 31, 2]] }] },
    loop: { a: null, b: null, rate: 0.75, prepSec: 1, weak: [{ page: 0, x: 0.3, y: 0.3 }] },
    score: { lines: draftOf(lines).lines.map(({ start, ...line }) => line) },
  };
  const old = { song, bars: [], assets: [page, media] };
  const snapshot = structuredClone(old);
  let saved;
  const repo = {
    async load(id) {
      assert.equal(id, song.id);
      return old;
    },
    async saveSong(bundle, expected, expectedBars) {
      assert.equal(expected, old.song);
      assert.equal(expectedBars, old.bars);
      validateBundle(bundle);
      assert.deepEqual(old, snapshot, '읽은 곡과 마디를 직접 바꾸지 않는다');
      saved = bundle;
    },
  };
  let id = 0;
  return { old, input: { song: snapshot.song, media, lines, tempo }, repo, saved: () => saved, newId: () => `bar-${++id}` };
}

test('BPM이 있는 빈 초안은 첫 소리로 마디를 만들어 저장하고 필기와 반복 설정을 보존한다', async () => {
  const { old, input, repo, saved, newId } = firstSoundFixture({ bpm: 120, beats: 4 });
  const result = await saveDetectedFirst(repo, input, 1.2, 12, newId);
  assert.deepEqual(result.bars.map(({ start }) => Number(start.toFixed(2))), [1.2, 3.2, 5.2, 7.2]);
  const { draft, ...before } = old.song;
  assert.deepEqual(saved().song, before);
  assert.deepEqual(saved().assets, old.assets);
  assert.deepEqual(saved().bars, result.bars);
  assert.equal(firstOf(result.bars, old.song.tempo), 1.2);
});

test('BPM이 없거나 악보가 음원보다 길면 초안에는 첫 박만 저장한다', async () => {
  for (const tempo of [null, { bpm: 60, beats: 4 }]) {
    const { old, input, repo, saved, newId } = firstSoundFixture(tempo);
    await saveDetectedFirst(repo, input, 0, 8, newId);
    assert.deepEqual(saved().bars, []);
    assert.deepEqual(saved().song, { ...old.song, draft: draftOf([{ ...input.lines[0], start: 0 }, input.lines[1]]) });
    assert.equal(firstOf(saved().song.draft.lines, tempo), 0);
  }
});

test('빈 첫 박을 넣을 때 이미 맞춘 뒷줄은 제자리에 둔다', async () => {
  for (const tempo of [null, { bpm: 120, beats: 4 }]) {
    const { input, repo, saved, newId } = firstSoundFixture(tempo, 6);
    assert.equal(await saveDetectedFirst(repo, input, 7, 12, newId), null);
    assert.equal(saved(), undefined);
    const result = await saveDetectedFirst(repo, input, 1, 12, newId);
    assert.deepEqual(result.lines.map(({ start }) => start), [1, 6]);
    if (tempo) assert.deepEqual(saved().bars.map(({ start }) => start), [1, 3.5, 6, 8]);
    else assert.deepEqual(saved().song.draft.lines.map(({ start }) => start), [1, 6]);
  }
});

test('기존 첫 박, 일부 맞춘 줄, 바뀐 악보·빠르기·음원은 자동 저장하지 않는다', async () => {
  const edits = [
    ({ song }) => { song.draft.lines[0].start = 0; },
    ({ song }) => { song.draft.lines[1].start = 4; },
    ({ bars }) => { bars.push({ start: 0 }); },
    ({ song }) => { song.draft.lines[0].count = 3; },
    ({ song }) => { song.pageIds = ['other-page']; },
    ({ song }) => { song.tempo = { bpm: 123, beats: 4 }; },
    ({ song }) => { song.mediaId = 'other-audio'; },
  ];
  for (const edit of edits) {
    const { old, input, repo, saved, newId } = firstSoundFixture();
    edit(old);
    assert.equal(await saveDetectedFirst(repo, input, 2, 16, newId), null);
    assert.equal(saved(), undefined);
  }
});

test('늦게 끝난 첫 소리 감지는 손으로 고친 초안과 마디를 덮지 않는다', async () => {
  const tempo = { bpm: 120, beats: 4 };
  for (const ready of [false, true]) {
    const { old, input, repo, saved, newId } = firstSoundFixture(ready ? tempo : null);
    const lines = [{ ...input.lines[0], start: 9 }, input.lines[1]];
    if (ready) {
      old.bars = buildBars(timeLines(lines, 9, tempo), 36, old.song.id, newId);
      delete old.song.draft;
    } else old.song.draft = draftOf(lines);
    const corrected = structuredClone(old);
    assert.equal(await saveDetectedFirst(repo, input, 10, 36, newId), null);
    assert.equal(saved(), undefined);
    assert.deepEqual(old, corrected);
  }
});
