import assert from 'node:assert/strict';
import test from 'node:test';
import { pack, rekey, unpack } from '../backup.js';
import { validateBundle } from '../db.js';
import { applyChartFix, chartBundle, chartInkHistory, chartLoopForPages, chartPage, layoutChart, readChart, reflowChart, replaceChartPages, undoChartFix } from '../chart.js';
import { setNote, splitBeat } from '../drill.js';
import { layoutDrill, S } from '../drill-score.js';
import { describeSong } from '../sync.js';
import { endSec, linesOf, pageForTime, weakBars } from '../timing.js';

const ids = () => {
  let next = 0;
  return () => `id-${++next}`;
};
const asset = (id, mime, bytes = 'file') => ({ id, mime, blob: new Blob([bytes], { type: mime }) });
const phraseA = [[0, ['kick', 'hihat']], [12, ['hihat']], [24, ['snare', 'hihat']], [36, ['hihat']],
  [48, ['kick', 'hihat']], [60, ['hihat']], [72, ['snare', 'hihat']], [84, ['hihat']]];
const phraseB = [[0, ['crash', 'kick']], [24, ['tom1']], [48, ['floor']], [72, ['rim']]];

function notation(hits) {
  const at = new Map([[0, []], ...hits]);
  const ticks = [...at.keys(), 96].sort((a, b) => a - b);
  return { notes: ticks.slice(0, -1).map((tick, i) => ({ tick, dur: ticks[i + 1] - tick, on: at.get(tick), seen: false })) };
}

function chartOf(patterns) {
  let previous = 0;
  const bars = patterns.map((pattern, i) => {
    const start = previous;
    previous += i % 2 ? 2.32 : 2.08;
    const beats = Array.from({ length: 5 }, (_, beat) => start + beat * (previous - start) / 4);
    if (i === 0) beats[0] = -0.13;
    return { ...notation(pattern), start, beats };
  });
  const chart = readChart({ meter: '4/4', bpm: 110, bars });
  chart.title = '채보';
  chart.pages = layoutChart(chart);
  return chart;
}

function bundleFor(chart, newId) {
  const pages = chart.pages.map(() => asset(newId(), 'image/png'));
  const media = asset(newId(), 'audio/mpeg');
  const duration = chart.bars.at(-1).start + 1.02;
  return chartBundle({ id: newId(), chart, title: chart.title, pages, media, duration, newId });
}

for (const count of [1, 8, 9, 33, 200]) {
  test(`채보 ${count}마디를 늘리거나 자르지 않고 비균등 시각으로 저장한다`, () => {
    const chart = chartOf(Array.from({ length: count }, () => phraseA));
    const bundle = bundleFor(chart, ids());
    validateBundle(bundle);
    assert.equal(chart.bars[0].beats[0], -0.13);
    assert.equal(new Set(chart.bars.map(({ src }) => src)).size, count);
    assert.deepEqual(bundle.bars.map(({ start }) => start), chart.bars.map(({ start }) => start));
    assert.equal(bundle.bars.length, count);
    assert.equal(bundle.song.tempo, undefined);
    assert.equal(bundle.song.loop.a, null);
    assert.equal(bundle.song.loop.b, null);
    const duration = bundle.bars.at(-1).end;
    assert.ok(duration > chart.bars.at(-1).start);
    assert.ok(bundle.bars.every(({ joinsNext }) => joinsNext));
    if (count > 1) assert.equal(endSec(bundle.bars, 0, duration), bundle.bars[1].start);
    const lines = linesOf(bundle.bars, duration, bundle.song.score.lines.map(({ count: n }) => n));
    assert.deepEqual(lines.map(({ start }) => start), bundle.song.score.lines.map(({ start }) => start));
    for (let page = 0; page < chart.pages.length; page++) {
      const { layout } = chartPage(chart, page);
      assert.ok(layout.rows.length <= 8);
      assert.equal(layout.width / layout.height, 3 / 4);
      if (page < chart.pages.length - 1) assert.equal(layout.rows.length, 8);
    }
    if (count === 9) assert.equal(lines.at(-1).count, 1);
    if (count === 200) assert.ok(bundle.song.pageIds.length > 1);
  });
}

test('사진과 일치한 반복 구절을 고치고 곡 시각과 주변의 수동 수정을 유지한다', () => {
  const different = phraseA.map(([tick, on]) => [tick, tick === 12 || tick === 36 ? ['ride'] : on]);
  const chart = chartOf([phraseA, phraseB, phraseA, phraseB, different, phraseB, phraseB]);
  const manual = setNote(chart, 6, 24, { on: ['ride'] });
  const photo = { meter: '4/4', bars: [notation(phraseA), notation(phraseB)] };
  for (const bar of photo.bars) for (const note of bar.notes) note.seen = true;
  const fixed = applyChartFix(manual, photo);
  assert.deepEqual(fixed.changed, [1, 2, 3, 4]);
  assert.equal(fixed.chart.bars[4], manual.bars[4]);
  assert.equal(fixed.chart.bars[6], manual.bars[6]);
  assert.deepEqual(fixed.chart.bars.map(({ start, src }) => [start, src]), chart.bars.map(({ start, src }) => [start, src]));
  assert.deepEqual(undoChartFix(fixed.chart, fixed.changes), manual);
  const later = setNote(fixed.chart, 0, 12, { on: ['rim'] });
  const undone = undoChartFix(later, fixed.changes);
  assert.equal(undone.bars[0].notes.find(({ tick }) => tick === 12).on[0], 'rim');
  assert.equal(undone.bars[0].notes[0].seen, false);
});

test('무음 또는 비슷한 두 위치를 구분하기 어려우면 자동으로 고치지 않는다', () => {
  const rival = phraseA.map(([tick, on]) => [tick, tick === 12 ? ['ride'] : on]);
  const target = phraseA.map(([tick, on]) => [tick, tick === 12 ? ['tom1'] : on]);
  const chart = chartOf([phraseA, phraseB, rival]);
  for (const hits of [[], target, [[0, ['kick']]]]) {
    assert.deepEqual(applyChartFix(chart, { meter: chart.meter, bars: [notation(hits)] }).changed, []);
  }
});

test('채보의 빈 마디는 온쉼표 하나이며 손 표시는 필인에만 나온다', () => {
  const chart = chartOf([[], phraseA, phraseB, [[0, ['snare']], [6, ['snare']]]]);
  for (const bar of chart.bars) for (const note of bar.notes) note.hand = 'R';
  const { layout } = chartPage(chart, 0);
  assert.deepEqual(layout.rests.filter(({ bar }) => bar === 0).map(({ whole }) => whole), [true]);
  assert.deepEqual([...new Set(layout.notes.filter(({ stack }) => stack.some(({ text }) => text === 'R')).map(({ bar }) => bar))], [2, 3]);
  assert.equal(chart.bars[1].notes[0].hand, 'R');
  const original = layoutDrill(chart);
  assert.equal(original.rests.filter(({ bar }) => bar === 0).length, 4);
  assert.ok(original.notes.find(({ bar }) => bar === 1).stack.some(({ text }) => text === 'R'));
  const packed = chartOf(Array.from({ length: 32 }, () => phraseA));
  const rows = chartPage(packed, 0).layout.rows;
  assert.equal((rows[1].top - rows[0].top) / S, 14.5);
  assert.ok(rows.slice(1).every((row, i) => rows[i].y + rows[i].h <= row.y));
});

test('앞뒤 사진 줄 사이의 틀린 줄을 실제 반복 위치마다 고친다', () => {
  const verse = [phraseA, phraseA, phraseA, phraseB];
  const chorus = [phraseB, phraseA, phraseB, phraseB];
  const wrong = Array(4).fill([]);
  const played = [...verse, ...wrong, ...chorus];
  const chart = chartOf([phraseB, ...played, phraseA, ...played, phraseB]);
  const photo = { meter: chart.meter, bars: [...verse, ...chorus, ...chorus].map(notation) };
  const fixed = applyChartFix(chart, photo);
  assert.equal(fixed.remaining, 0);
  assert.deepEqual(fixed.changed, [6, 7, 8, 9, 19, 20, 21, 22]);
  assert.deepEqual(undoChartFix(fixed.chart, fixed.changes), chart);
});

test('시작 마디를 직접 고르면 사진 길이만큼 적용하고 범위를 벗어난 선택은 거절한다', () => {
  const chart = chartOf([phraseA, phraseA, phraseA, phraseA]);
  const photo = { meter: chart.meter, bars: [notation(phraseB), notation([])] };
  assert.equal(applyChartFix(chart, photo).placed, false);
  assert.equal(applyChartFix(chart, photo, 3).placed, false);
  const fixed = applyChartFix(chart, photo, 1);
  assert.deepEqual(fixed.changed, [2, 3]);
  assert.equal(fixed.remaining, 0);
  assert.deepEqual(undoChartFix(fixed.chart, fixed.changes), chart);
});

test('새 쪽 ID로 저장하고 원음·마디 ID·반복·필기·초안을 백업과 복원에서 유지한다', async () => {
  const newId = ids();
  const chart = chartOf(Array.from({ length: 200 }, () => phraseA));
  const original = bundleFor(chart, newId);
  const pageId = original.song.pageIds[0];
  original.song.notes = { [pageId]: [{ color: '#430001', points: [[0.25, 0.25, 0.05]] }] };
  original.song.draft = { lines: [original.song.score.lines[0]] };
  original.song.loop.rate = 0.65;
  const changed = setNote(chart, 0, 12, { on: ['ride'] });
  const pages = chart.pages.map(() => asset(newId(), 'image/png', 'NEW!'));
  const bundle = replaceChartPages(original, changed, pages);
  validateBundle(bundle);
  assert.deepEqual(bundle.song.loop, original.song.loop);
  assert.equal(bundle.assets.at(-1), original.assets.at(-1));
  assert.ok(pages.every(({ id }) => !original.song.pageIds.includes(id)));
  assert.deepEqual(bundle.bars.map(({ id, start, end }) => [id, start, end]), original.bars.map(({ id, start, end }) => [id, start, end]));
  assert.deepEqual(bundle.song.notes[pages[0].id], original.song.notes[pageId]);
  assert.equal(bundle.song.draft.lines[0].pageId, pages[0].id);
  assert.ok(new Blob([(await describeSong(bundle)).text]).size < 4 * 1024 * 1024);
  const [restored] = await unpack(pack([bundle]));
  assert.deepEqual(restored.song, bundle.song);
  const [copy] = rekey([restored], newId);
  validateBundle(copy);
  assert.deepEqual(copy.song.chart, changed);
  assert.equal(copy.song.draft.lines[0].pageId, copy.song.pageIds[0]);
  assert.deepEqual(copy.song.notes[copy.song.pageIds[0]], original.song.notes[pageId]);
});

test('악보 저장 전 필기 되돌리기 기록도 새 쪽 ID로 사용할 수 있다', () => {
  const original = bundleFor(chartOf([phraseA]), ids());
  const previous = original.song.pageIds;
  const pages = [asset('new-page', 'image/png')];
  const updated = replaceChartPages(original, original.song.chart, pages);
  const before = [{ color: '#430001', points: [[0.25, 0.25, 0.05]] }];
  const [undo] = chartInkHistory([{ pageId: previous[0], before }], previous, updated.song.pageIds);
  assert.equal(undo.pageId, 'new-page');
  assert.equal(undo.before, before);
  updated.song.notes = { [undo.pageId]: undo.before };
  validateBundle(updated);
});

test('사진 자동 적용은 손으로 고친 마디와 장식이 다른 반복 마디를 보호한다', () => {
  const original = chartOf(Array(3).fill(phraseA));
  const photo = { meter: original.meter, bars: [notation(phraseA)] };
  photo.bars[0].notes.forEach((note) => { note.seen = true; });
  for (const patch of [{ flam: true }, { hand: 'L' }, { accent: true }]) {
    const manual = setNote(original, 1, 12, patch);
    const fixed = applyChartFix(manual, photo);
    assert.deepEqual(fixed.changed, [1, 3]);
    assert.equal(fixed.chart.bars[1], manual.bars[1]);

    // 수동 수정 여부를 저장하기 전에 만든 악보에서도 장식을 비교한다.
    delete manual.bars[1].manual;
    assert.ok(!applyChartFix(manual, photo).changed.includes(2));
  }
});

test('다른 탭의 약한 마디를 새 악보의 같은 마디로 옮긴다', async () => {
  const newId = ids();
  const chart = chartOf(Array(32).fill(phraseA));
  const before = bundleFor(chart, newId);
  const changed = reflowChart(splitBeat(chart, 0, 0, 8));
  const page = asset(newId(), 'image/png');
  assert.equal(before.assets[0].blob.size, page.blob.size);
  const { x, y, w, h } = before.bars[8];
  const patch = { a: before.bars[8].start, b: before.bars[9].start,
    weak: [{ page: 0, x: x + w / 2, y: y + h / 2 }] };
  before.song.loop.weak = patch.weak;
  before.song.barMemos = [{ ...patch.weak[0], text: '오른손부터' }];
  const after = replaceChartPages(before, changed, [page]);
  const saved = chartLoopForPages(patch, before.bars, before.song.pageIds, after.bars, after.song.pageIds);
  assert.deepEqual([saved.a, saved.b], [patch.a, patch.b]);
  assert.deepEqual(weakBars(after.bars, after.song.pageIds, saved.weak), [8]);
  assert.deepEqual(after.song.loop.weak, saved.weak);
  assert.deepEqual(after.song.barMemos, [{ ...saved.weak[0], text: '오른손부터' }]);
  assert.notDeepEqual(after.song.barMemos, before.song.barMemos);
  assert.notEqual(after.song.pageIds[0], before.song.pageIds[0]);
  assert.notEqual((await describeSong(after)).rev, (await describeSong(before)).rev);
});

test('촘촘하게 고친 마디는 저장 전 줄을 다시 나눠 음표 간격을 확보한다', () => {
  const chart = chartOf(Array(32).fill(phraseA));
  assert.equal(chart.pages[0].per, 4);
  const edited = reflowChart(splitBeat(chart, 0, 0, 8));
  const { layout } = chartPage(edited, 0);
  assert.equal(edited.pages[0].count, chart.pages[0].count);
  assert.ok(edited.pages[0].per < 4);
  const notes = layout.notes.filter(({ bar }) => bar === 0);
  assert.ok(notes.slice(1).every(({ x }, i) => x - notes[i].x >= 1.28 * S));
});

test('연습으로 돌아갈 때 복원한 재생 시간으로 악보 쪽을 찾는다', () => {
  const chart = chartOf(Array(40).fill(phraseA));
  const { song, bars } = bundleFor(chart, ids());
  const start = bars[chart.pages[1].first].start;
  assert.equal(pageForTime(bars, song.pageIds, 0), 0);
  assert.equal(pageForTime(bars, song.pageIds, start - 0.04, 0.02), 0);
  assert.equal(pageForTime(bars, song.pageIds, start - 0.01, 0.02), 1);
  assert.equal(pageForTime(bars, song.pageIds, start + 0.5), 1);
});
