import assert from 'node:assert/strict';
import test from 'node:test';
import { replaceSheetPages, sheetBundle } from '../chart.js';
import { validateBundle } from '../db.js';
import { setNote } from '../drill.js';
import { HEADS, layoutDrill, LEADIN, S, TAIL } from '../drill-score.js';
import { classifyStroke, pencilInstrument, pencilPosition, rubbedHeads } from '../pencil.js';

const points = (pairs) => pairs.map(([x, y]) => ({ x: x * S, y: y * S }));
const classify = (pairs) => classifyStroke(points(pairs));

test('classifies imperfect circles, diagonals, scribbles and taps', () => {
  assert.equal(classify([[1, 0], [.7, .6], [0, .8], [-.8, .4], [-1.1, -.2], [-.5, -.8], [.3, -.7], [.95, -.2]]).kind, 'o');
  assert.equal(classify([[-1, -1], [-.4, -.3], [.3, .2], [1, .8]]).kind, 'slash');
  assert.equal(classify([[-1, -1], [1, -.7], [-1, -.3], [1, 0], [-1, .3], [1, .6]]).kind, 'scribble');
  assert.equal(classify([[0, 0], [.15, .12], [.01, .02], [.1, .1]]).kind, 'tap');
  assert.equal(classify([[0, 0], [1, .12], [.94, .1], [2, 0], [1.9, -.1], [3, .2]]), null);
});

test('uses head heights for circles and shapes for cymbals', () => {
  for (const name of ['tom1', 'tom2', 'snare', 'floor', 'kick']) assert.equal(pencilInstrument('o', HEADS[name]), name);
  assert.deepEqual([-3, -.85, .7, 3].map((y) => pencilInstrument('slash', y)), ['hihat', 'hihat', 'rim', 'hihat_pedal']);
  for (const y of [-3, -.6, 2]) assert.deepEqual([pencilInstrument('v', y), pencilInstrument('a', y)], ['ride', 'crash']);
});

const note = (tick, ...on) => ({ tick, on });
const drill = { meter: '4/4', bars: [
  { notes: [note(0, 'hihat', 'kick'), note(8, 'snare'), note(28, 'snare'), note(51, 'ride')] },
  { notes: [] },
] };
const layout = layoutDrill(drill, { chart: true, printed: [1, 1] });
const pointAt = (row, tick, y) => {
  const { left, right } = row.bars[0];
  return { x: left + LEADIN + tick * (right - left - LEADIN - TAIL) / 96, y: row.top + y * S };
};

test('locates rows, snaps to existing notes and follows each beat subdivision', () => {
  const [first, second] = layout.rows;
  const tickAt = (tick) => pencilPosition(layout, drill, pointAt(first, tick, 2)).tick;
  assert.deepEqual(pencilPosition(layout, drill, pointAt(first, .5, 3.5)), { bar: 0, tick: 0, y: 3.5 });
  assert.equal(tickAt(15.5), 16);
  assert.equal(tickAt(32), 32);
  assert.equal(tickAt(56.7), 57);
  assert.deepEqual(pencilPosition(layout, drill, pointAt(second, 19, 1.5)), { bar: 1, tick: 18, y: 1.5 });
  assert.equal(pencilPosition(layout, drill, pointAt(second, 96, 2)).tick, 90);
  assert.equal(pencilPosition(layout, drill, pointAt(first, 12, -6)), null);
  assert.equal(pencilPosition(layout, drill, { x: 0, y: first.top }), null);
});

test('rubbing a head selects just that instrument of a shared tick', () => {
  const { x, y } = pointAt(layout.rows[0], 0, HEADS.kick);
  const zigzag = [-.6, -.2, .2, .6].map((dy, i) => ({ x: x + (i % 2 ? S : -S), y: y + dy * S }));
  assert.deepEqual(rubbedHeads(layout, { points: zigzag }), [{ bar: 0, tick: 0, names: ['kick'] }]);
  // 비스듬히 그은 선의 바깥 사각형 안에만 있는 머리는 남는다.
  assert.deepEqual(rubbedHeads(layout, { points: [{ x: x - S, y: y - 12 * S }, { x: x + 30 * S, y: y + S }] }), []);
});

test('a new printed note can share a tick or follow a longer printed duration', () => {
  const bars = [{ src: 0, span: 1, symbol: '', signs: [], notes: [{
    tick: 0, dur: 96, on: ['hihat'], hand: 'R', accent: true, flam: false, seen: true,
  }] }];
  const score = { meter: '4/4', bars };
  const where = layoutDrill(score, { chart: true, printed: [1] });
  const place = pencilPosition(where, score, pointAt(where.rows[0], .5, HEADS.kick));
  const merged = setNote(score, place.bar, place.tick, { on: [...bars[0].notes[0].on, 'kick'] });
  assert.deepEqual(merged.bars[0].notes, [{ ...bars[0].notes[0], on: ['hihat', 'kick'] }]);
  const crop = { x: .1, y: .2, w: .8, h: .1 };
  const printed = { meter: score.meter, bpm: 120, beats: 4, sourceIds: ['source'], pages: [[{ crop, bars }]] };
  const asset = (id) => ({ id, mime: 'image/png', blob: new Blob(['image']) });
  const song = { id: 'song', title: 'Pencil', pageIds: ['page'], printed, loop: { a: null, b: null, rate: 1, prepSec: 0 } };
  const before = sheetBundle({ song, pages: [asset('page')], sources: [asset('source')] });
  const changed = setNote(merged, 0, 24, { on: ['snare'] });
  const after = replaceSheetPages(before, { ...printed, pages: [[{ crop, bars: changed.bars }]] }, [asset('new-page')]);
  validateBundle(after);
  assert.equal(after.song.printed.pages[0][0].bars[0].notes[0].dur, 96);
});

// 악보가 작게 보여도 손에 편한 크기(지름 60px쯤)로 그린 것을 알아본다.
test('크게 그린 동그라미와 길게 그은 줄', () => {
  const at = (x, y) => ({ x: x * S, y: y * S });
  const circle = Array.from({ length: 25 }, (_, i) => at(5 * Math.cos(i / 24 * 2 * Math.PI), 5 * Math.sin(i / 24 * 2 * Math.PI)));
  assert.equal(classifyStroke(circle).kind, 'o');
  assert.equal(classifyStroke([at(0, 0), at(4, 4), at(8, 8)]).kind, 'slash', '긴 사선도 하이햇이다');
});

test('흔들린 펜슬 톡은 선택이다', () => {
  assert.equal(classify([[0, 0], [0.4, 0.2], [0.1, 0.5], [0.5, 0.4]]).kind, 'tap');
});

test('납작한 왕복 획은 동그라미가 아니라 문지르기다', () => {
  for (const h of [0, .15, .3]) assert.equal(classify([[0, 0], [3.5, h], [0, h / 2], [3.5, h], [0, 0]]).kind, 'scribble');
});

// 2026-12-31 아이패드 기록의 크기(1칸 7px)를 닮은 입력.
const oval = (rx, ry, from, to) => Array.from({ length: 40 }, (_, i) => {
  const a = from + (to - from) * i / 39;
  return { x: rx * Math.cos(a) * S, y: ry * Math.sin(a) * S };
});
test('작고 납작하거나 덜 닫힌·겹쳐 그린 동그라미', () => {
  for (const [rx, ry] of [[1.4, .55], [1, .5], [.9, .8], [1.8, 1.35]]) {
    for (const turn of [1.65 * Math.PI, 2 * Math.PI, 2.6 * Math.PI]) {
      assert.equal(classifyStroke(oval(rx, ry, 0, turn)).kind, 'o', `${rx}x${ry} ${turn}`);
    }
  }
});
test('흔들리거나 휘어진 짧은 사선', () => {
  const along = (offset) => Array.from({ length: 40 }, (_, i) => ({ x: (-2 * i / 39 + offset(i)) * S, y: (2.4 * i / 39) * S }));
  assert.equal(classifyStroke(along((i) => (i % 2 ? .04 : -.04))).kind, 'slash');
  assert.equal(classifyStroke(along((i) => .5 * Math.sin(Math.PI * i / 39))).kind, 'slash');
});

test('비스듬히 나아가는 지그재그도 문지르기다', () => {
  // 오른쪽 위에서 왼쪽 아래로 세 번만 오간 획
  const pass = [[0, 0], [-3, .5], [-1, 2.5], [-4, 3], [-2, 5]];
  for (const n of [4, 5]) assert.equal(classify(pass.slice(0, n)).kind, 'scribble');
});

// 2026-12-31 08:00 유노의 아이패드 시험 기록 그대로(칸 단위). 바꾸지 않는다.
const recorded = [
  ['scribble', '0.0,0.0 -0.1,-0.5 -0.5,-0.2 -1.8,1.1 -3.4,2.6 -4.2,3.1 -3.4,2.8 -1.9,1.9 -0.6,1.1 -0.5,1.0 -1.6,1.8 -2.9,2.7 -3.5,3.2 -2.6,3.0 -1.3,2.4 -0.8,2.1 -1.4,2.7 -2.7,3.6 -3.4,4.2 -2.9,4.1 -1.0,3.4 -0.1,3.0'],
  ['slash', '0.0,0.0 -0.3,-0.1 -0.5,-0.1 -0.8,0.0 -1.1,0.3 -1.6,0.6 -2.1,1.2 -2.9,2.1 -4.0,3.2 -4.9,4.1 -5.9,5.1 -6.7,5.9 -7.1,6.3 -7.3,6.6 -7.3,6.7 -7.4,6.7'],
  ['slash', '0.0,0.0 -0.3,-0.1 -0.3,-0.1 -0.3,-0.1 -0.4,0.0 -0.5,0.2 -0.8,0.5 -1.1,1.0 -1.4,1.6 -2.0,2.3 -2.5,3.2 -3.1,4.0 -3.6,4.7 -4.0,5.3 -4.1,5.6 -4.3,5.9 -4.3,6.1 -4.4,6.4 -4.5,6.6 -4.6,6.7'],
  ['slash', '0.0,0.0 0.0,-0.1 0.0,-0.2 -0.1,-0.2 -0.2,-0.2 -0.5,-0.1 -0.8,0.1 -1.2,0.4 -1.8,0.8 -2.5,1.3 -3.2,1.9 -4.0,2.7 -4.7,3.2 -5.3,3.6 -5.6,3.9 -5.7,3.9 -5.7,3.9 -5.6,3.9 -5.4,3.8'],
  ['slash', '0.0,0.0 -0.1,-0.1 -0.4,-0.1 -0.5,-0.1 -0.7,0.1 -0.9,0.3 -1.0,0.5 -1.3,1.0 -1.6,1.5 -2.1,2.2 -2.6,3.0 -3.2,3.7 -4.0,4.5 -4.7,5.2 -5.1,5.7 -5.4,6.0 -5.5,6.2 -5.5,6.3 -5.4,6.3 -5.3,6.3 -5.1,6.2'],
  ['slash', '0.0,0.0 -0.1,0.1 -0.1,0.1 -0.1,0.1 -0.1,0.1 -0.3,0.3 -0.3,0.3 -0.5,0.5 -0.5,0.5 -0.8,0.9 -0.8,0.9 -1.0,1.2 -1.0,1.2 -1.0,1.4 -1.0,1.4 -1.2,1.5 -1.2,1.5 -1.2,1.5 -1.2,1.5 -1.0,1.4 -1.0,1.4 -1.0,1.2'],
  ['slash', '0.0,0.0 0.0,0.1 0.0,0.4 0.0,0.4 0.3,0.8 0.3,0.8 0.5,1.0 0.5,1.0 0.8,1.2 0.8,1.2 1.0,1.2 1.0,1.2 1.2,1.3 1.2,1.3 1.3,1.4 1.3,1.4 1.4,1.4'],
  ['slash', '0.0,0.0 -0.4,0.1 -0.5,0.2 -0.8,0.4 -1.1,0.7 -1.4,1.0 -1.6,1.3 -1.9,1.4 -1.9,1.6 -1.9,1.6 -1.8,1.4 -1.6,1.3 -1.5,1.2 -1.4,1.0 -1.3,0.8 -1.2,0.6'],
  ['slash', '0.0,0.0 -0.1,-0.1 -0.2,-0.2 -0.2,-0.2 -0.3,-0.2 -0.2,-0.2 -0.1,-0.1 0.1,-0.1 0.3,0.1 0.5,0.3 0.8,0.5 1.1,0.7 1.4,0.8 1.6,1.0'],
  ['slash', '0.0,0.0 0.1,-0.1 0.1,-0.2 0.1,-0.2 0.1,-0.2 0.1,-0.2 0.0,-0.2 -0.1,-0.1 -0.3,0.2 -0.6,0.5 -0.8,0.8 -1.1,1.0 -1.3,1.3 -1.4,1.4 -1.5,1.6 -1.5,1.6 -1.4,1.7'],
  ['o', '0.0,0.0 0.1,0.0 0.1,0.1 0.2,0.1 0.3,0.1 0.4,0.1 0.6,0.1 0.7,0.1 0.8,-0.1 0.8,-0.3 0.7,-0.5 0.5,-0.7 0.2,-0.8 0.0,-0.8 -0.4,-0.8 -0.5,-0.7 -0.8,-0.4 -0.8,-0.3 -0.7,0.0 -0.5,0.1 -0.1,0.1 0.2,0.1 0.7,0.1 0.9,0.0 1.0,-0.1'],
  ['o', '0.0,0.0 0.0,0.0 0.1,-0.1 0.2,-0.1 0.3,-0.1 0.3,-0.1 0.4,-0.2 0.5,-0.3 0.5,-0.4 0.5,-0.5 0.3,-0.6 0.2,-0.7 -0.1,-0.7 -0.3,-0.7 -0.8,-0.5 -0.9,-0.3 -1.0,-0.1 -1.0,0.0 -0.8,0.1 -0.5,0.1 0.1,-0.1 0.4,-0.2 0.7,-0.3 0.8,-0.4'],
  // v83, 크게 보기(1칸 14.3px)
  ['slash', '0.0,0.0 -0.0,-0.2 -0.1,-0.2 -0.1,-0.2 -0.1,-0.1 -0.2,-0.1 -0.2,0.0 -0.3,0.1 -0.5,0.3 -0.6,0.5 -0.8,0.7 -0.9,0.9 -1.1,1.0 -1.3,1.2 -1.3,1.2 -1.4,1.3 -1.4,1.3 -1.4,1.3 -1.3,1.2 -1.2,1.2 -1.1,1.1 -1.0,1.0'],
  ['slash', '0.0,0.0 0.0,-0.1 -0.1,-0.2 -0.1,-0.2 -0.1,-0.2 -0.1,-0.1 -0.1,0.0 -0.1,0.1 -0.0,0.2 0.0,0.3 0.1,0.4 0.2,0.5 0.3,0.5 0.5,0.6 0.6,0.7 0.8,0.7 1.0,0.7 1.1,0.8 1.2,0.8 1.2,0.8 1.2,0.8 1.3,0.9'],
  ['slash', '0.0,0.0 0.0,-0.0 0.0,-0.1 -0.0,-0.1 -0.1,-0.1 -0.1,-0.1 -0.2,-0.1 -0.3,0.0 -0.5,0.2 -0.7,0.5 -0.9,0.7 -1.2,0.9 -1.4,1.1 -1.6,1.2 -1.7,1.3 -1.8,1.3 -1.8,1.3 -1.8,1.3 -1.8,1.3'],
  ['slash', '0.0,0.0 -0.0,-0.0 -0.1,-0.0 -0.1,0.0 -0.2,0.1 -0.3,0.2 -0.5,0.5 -0.6,0.7 -0.9,1.1 -1.1,1.4 -1.3,1.6 -1.4,1.7 -1.4,1.7 -1.4,1.7 -1.3,1.6 -1.2,1.5 -1.1,1.4 -1.0,1.3'],
  ['slash', '0.0,0.0 0.0,-0.0 0.0,-0.0 0.0,0.0 0.0,0.1 0.1,0.1 0.1,0.3 0.3,0.5 0.4,0.6 0.6,0.8 0.9,1.0 1.2,1.1 1.4,1.2 1.5,1.3 1.6,1.3 1.6,1.4 1.6,1.4 1.6,1.4'],
  ['slash', '0.0,0.0 -0.1,-0.2 -0.1,-0.3 -0.0,-0.3 -0.0,-0.3 -0.1,-0.2 -0.2,-0.1 -0.4,0.2 -0.6,0.5 -0.8,0.7 -0.9,1.0 -1.1,1.2 -1.2,1.3 -1.3,1.3 -1.3,1.2 -1.2,1.0'],
  ['slash', '0.0,0.0 0.0,-0.1 0.0,-0.0 0.1,0.1 0.2,0.2 0.3,0.3 0.5,0.5 0.7,0.6 1.0,0.8 1.3,0.8 1.5,0.9 1.7,1.0 1.9,1.0 1.9,1.1 2.0,1.1'],
  ['scribble', '0.0,0.0 -0.1,-0.4 -0.2,-0.4 -0.4,-0.1 -0.7,0.2 -1.2,0.7 -1.3,0.7 -0.7,0.3 -0.2,-0.0 0.2,-0.4 0.2,-0.3 -0.2,-0.1 -0.7,0.4 -1.0,0.7 -1.0,0.8 -0.7,0.7 0.0,0.5 0.4,0.4 0.5,0.4 0.3,0.5 -0.1,0.6 -0.2,0.7 0.1,0.7'],
  ['scribble', '0.0,0.0 -0.1,-0.1 -0.4,0.3 -1.0,0.9 -1.4,1.6 -1.3,1.5 -0.7,1.1 -0.1,0.6 0.1,0.3 -0.1,0.4 -0.5,0.8 -0.8,1.3 -0.8,1.6 -0.4,1.5 0.2,1.1 0.6,0.8 0.7,0.8 0.4,1.1 -0.0,1.5 -0.4,2.1 -0.5,2.3 -0.2,2.4 0.1,2.3 0.5,2.1 0.6,2.0'],
  ['scribble', '0.0,0.0 0.1,-0.3 0.5,-0.8 0.9,-1.5 0.9,-1.5 0.7,-1.3 0.1,-0.5 -0.3,0.0 -0.5,0.4 -0.1,-0.1 0.6,-0.9 1.5,-2.0 1.6,-2.0 1.2,-1.6 0.6,-0.7 -0.2,0.5 -0.3,0.8 0.1,0.4 0.6,-0.3 1.5,-1.5 1.9,-1.8 1.9,-1.1 1.6,-0.4 1.5,-0.2 1.7,-0.4'],
  ['o', '0.0,0.0 0.0,0.1 0.0,0.1 0.0,0.1 0.0,0.2 0.1,0.2 0.2,0.2 0.4,0.1 0.6,-0.2 0.7,-0.5 0.7,-0.7 0.5,-0.7 0.2,-0.8 -0.0,-0.7 -0.2,-0.5 -0.3,-0.2 -0.4,0.1 -0.2,0.2 0.0,0.2 0.2,-0.1 0.5,-0.3 0.6,-0.5 0.6,-0.6'],
  // v86
  ['slash', '0.0,0.0 -0.1,-0.1 -0.1,0.1 -0.3,0.3 -0.6,0.7 -1.0,1.2 -1.6,1.8 -2.2,2.4 -2.8,3.0 -3.2,3.4 -3.4,3.6 -3.6,3.8 -3.6,3.8 -3.5,3.9'],
  ['slash', '0.0,0.0 -0.1,0.0 -0.2,0.0 -0.6,0.2 -0.6,0.2 -0.8,0.5 -0.8,0.5 -1.2,1.0 -1.2,1.0 -1.6,1.5 -1.6,1.5 -2.1,2.0 -2.1,2.0 -2.5,2.5 -2.5,2.5 -2.9,2.8 -2.9,2.8 -3.2,3.0 -3.2,3.0 -3.2,3.1 -3.2,3.1 -3.3,3.2'],
  ['slash', '0.0,0.0 -0.2,-0.1 -0.2,-0.1 -0.3,0.1 -0.3,0.1 -0.5,0.3 -0.5,0.3 -0.8,0.7 -0.8,0.7 -1.2,1.2 -1.2,1.2 -1.6,1.7 -1.6,1.7 -2.1,2.3 -2.1,2.3 -2.4,2.7 -2.4,2.7 -2.7,3.0 -2.7,3.0 -2.9,3.3 -2.9,3.3 -2.9,3.4 -2.9,3.4 -3.0,3.4'],
  ['slash', '0.0,0.0 -0.1,0.0 -0.1,0.0 -0.1,0.0 -0.1,0.0 -0.1,0.0 -0.1,0.0 -0.1,0.0 -0.1,0.0 -0.1,0.0 -0.2,0.0 -0.2,0.0 -0.3,0.1 -0.3,0.1 -0.3,0.2 -0.3,0.2 -0.4,0.3 -0.4,0.3 -0.5,0.3'],
  ['slash', '0.0,0.0 -0.1,0.1 -0.2,0.1 -0.2,0.1 -0.3,0.1 -0.3,0.1 -0.3,0.2 -0.3,0.2 -0.5,0.3 -0.5,0.3 -0.5,0.5 -0.5,0.5 -0.6,0.5 -0.6,0.5 -0.7,0.7 -0.7,0.7 -0.8,0.8'],
  ['slash', '0.0,0.0 0.0,-0.1 -0.1,-0.1 -0.1,-0.1 0.0,-0.1 0.0,-0.1 0.0,-0.1 0.0,-0.1 -0.1,0.1 -0.3,0.4 -0.6,0.8 -1.0,1.3 -1.3,1.8 -1.6,2.1 -1.6,2.4 -1.6,2.5 -1.6,2.6'],
  ['scribble', '0.0,0.0 0.1,-0.8 -0.3,-1.0 -1.4,-0.4 -2.9,0.6 -4.4,1.6 -4.7,1.6 -2.9,0.3 -0.4,-1.6 1.2,-2.7 0.3,-2.4 -2.2,-1.0 -5.1,1.0 -6.0,1.7 -4.3,1.2 -1.4,-0.1 0.3,-0.9 -0.7,-0.2 -2.7,1.5 -3.5,2.4 -1.0,1.4 1.4,0.3'],
  ['scribble', '0.0,0.0 -0.3,-0.2 -0.5,-0.1 -0.9,0.2 -1.2,0.5 -1.4,0.9 -1.4,1.0 -1.2,1.0 -0.7,0.8 0.0,0.4 0.6,0.0 1.0,-0.2 1.0,-0.3 0.3,0.1 -0.5,0.8 -1.2,1.4 -1.6,1.9 -1.5,1.9 -0.9,1.6 0.1,1.2 0.8,0.8 1.3,0.7 1.3,0.8 1.2,1.0 1.0,1.1'],
  ['scribble', '0.0,0.0 -0.2,-0.9 0.7,-1.4 1.6,-1.7 2.0,-1.9 1.4,-1.4 0.2,-0.4 -0.8,0.5 -0.8,0.7 0.8,-0.3 2.2,-1.3 2.5,-1.4 1.4,-0.3 0.1,0.8 -0.8,1.3 -0.2,1.1 0.8,0.7 1.4,0.5 1.4,0.5 1.9,0.5 2.7,0.2 2.9,0.1'],
];
test('유노가 아이패드에서 그은 획', () => {
  const seen = recorded.map(([, path]) => classify(path.split(' ').map((pair) => pair.split(',').map(Number)))?.kind);
  assert.deepEqual(seen, recorded.map(([kind]) => kind));
});

// 손으로 그린 듯 흔들린 v와 a. 난수 대신 정해진 떨림을 쓴다.
const shaky = (pairs) => classify(pairs.map(([x, y], i) => [x + .05 * Math.sin(i * 7.3), y + .05 * Math.cos(i * 5.1)]));
const lineTo = (from, to, n = 12) => Array.from({ length: n }, (_, i) => from.map((v, k) => v + (to[k] - v) * i / (n - 1)));
const ring = (from, to, start, turn, n = 40) => Array.from({ length: n }, (_, i) => {
  const r = from + (to - from) * i / (n - 1), a = start + turn * i / (n - 1);
  return [r * Math.cos(a), r * Math.sin(a)];
});
test('v는 라이드, a는 크래시이고 ○와 섞이지 않는다', () => {
  for (const [w, h] of [[.6, 1.5], [1, 2], [2, 4]]) {
    assert.equal(shaky([...lineTo([0, 0], [w, h]), ...lineTo([w, h], [2.2 * w, -.1 * h])])?.kind, 'v', `${w}x${h}`);
  }
  for (const size of [1.2, 2, 4]) {
    for (const [open, foot, tail] of [[1.8, 1, 0], [2, 1.2, .3], [1.6, .9, .4]]) {
      const loop = ring(size, size, -.7, -open * Math.PI);
      const top = [size * .95, -size * .9], down = [size, size * foot];
      const a = [...loop, ...lineTo(loop.at(-1), top, 5), ...lineTo(top, down), ...tail ? lineTo(down, [size * (1 + tail), size * (foot - .2)], 4) : []];
      assert.equal(shaky(a)?.kind, 'a', `a ${size} ${open}`);
    }
    for (const way of [-1, 1]) for (const start of [-1.5, -.5, 1, 3]) for (const turn of [1.7, 2.2, 2.8]) {
      assert.equal(shaky(ring(size, size * .95, start, way * turn * Math.PI, 60))?.kind, 'o', `○ ${size} ${way} ${start} ${turn}`);
    }
  }
});
