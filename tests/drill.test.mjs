import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateBundle } from '../db.js';
import { barTicks, beatsOf, confirmBars, drillBundle, dropBar, LEAD, METERS, readDrills, removeNote, replaceBarNotes, reviewBars, setNote, splitBeat, readBar, cuesIn, toggleCue } from '../drill.js';
import { HEADS, layoutDrill, noteAt, pieces } from '../drill-score.js';
import { renderDrill, wavOf, RATE } from '../drill-sound.js';
import { barsForRange } from '../timing.js';
import { sheetPage, usePrintedReading } from '../chart.js';

const note = (tick, dur, on = ['snare'], extra = {}) => ({ tick, dur, on, hand: '', accent: false, flam: false, seen: true, ...extra });
// 한 마디를 같은 간격으로 채운다.
const even = (step, meter = '4/4', extra = () => ({})) => ({ notes: Array.from({ length: barTicks(meter) / step }, (_, i) => note(i * step, step, ['snare'], extra(i))) });
const read = (bars, extra = {}) => readDrills({ drills: [{ title: '싱글', bpm: 90, meter: '4/4', unsure: '', bars, ...extra }] }).drills[0];

test('마디 복사와 비우기는 연결된 마디를 함께 고치고 채보에 수동 편집 표시를 남긴다', () => {
  const target = { src: 1, start: 3, notes: [note(0, 96)], issue: '원본을 확인해 주세요' };
  const source = { src: 0, notes: [note(0, 24, ['kick'], { seen: false }), note(24, 72, ['kick'], { tie: true })] };
  const drill = { meter: '4/4', pages: [], bars: [source, target, { ...target, start: 5 }] };
  const copied = replaceBarNotes(drill, 1, drill, 0);
  assert.equal(copied.bars[0], source);
  for (const [i, bar] of copied.bars.slice(1).entries()) {
    assert.deepEqual(bar, { ...drill.bars[i + 1], notes: source.notes, manual: true });
    assert.notEqual(bar.notes[0].on, source.notes[0].on);
  }
  assert.deepEqual(replaceBarNotes(copied, 2).bars, [source, ...copied.bars.slice(1).map((bar) => ({ ...bar, notes: [] }))]);
  assert.equal(target.notes.length, 1);
});

test('앞 줄 음표를 복사하고, 마디 밖에서 시작한 붙임줄과 기호는 옮기지 않는다', () => {
  const drill = { meter: '4/4', bars: [
    { src: 0, span: 1, notes: [], signs: [{ kind: 'start' }] },
    { src: 1, span: 2, symbol: 'rest', notes: [] },
    { src: 2, span: 1, symbol: 'same', notes: [] },
  ] };
  const source = { meter: '4/4', bars: [{ src: 0, span: 1, notes: [note(0, 96, ['ride'], { tie: true })] }] };
  const copied = replaceBarNotes(drill, 0, source, 0);
  assert.deepEqual(copied.bars[0], { ...drill.bars[0], notes: [note(0, 96, ['ride'], { tie: undefined })] });
  assert.equal(replaceBarNotes(drill, 0), drill);
  assert.equal(replaceBarNotes(drill, 1, source, 0), drill);
  assert.equal(replaceBarNotes(drill, 2, source, 0), drill);
  assert.equal(replaceBarNotes(drill, 0, drill, 1), drill);
  assert.equal(replaceBarNotes(drill, 0, { ...source, meter: '3/4' }, 0), drill);
  assert.equal(replaceBarNotes(drill, 0, source, 1), drill);
});

test('모든 박자표의 마디 길이와 박 수', () => {
  assert.deepEqual(METERS.map(barTicks), [48, 72, 96, 120, 72, 108, 144]);
  assert.deepEqual(METERS.map(beatsOf), [2, 3, 4, 5, 2, 3, 4]);
});

test('한 마디 드릴은 네 마디로 늘고, 합이 틀리면 짐작으로 표시한다', () => {
  const drill = read([even(12)]);
  assert.equal(drill.bars.length, 4);
  assert.equal(drill.unsure, '');
  assert.ok(drill.bars[0].notes.every(({ seen }) => seen));
  const wrong = read([{ notes: [note(0, 24), note(24, 24)] }]);
  assert.match(wrong.unsure, /박자/);
  assert.ok(wrong.bars[0].notes.every(({ seen }) => !seen));
  const unmarked = read([even(24, '4/4', () => ({ seen: undefined }))]);
  assert.ok(unmarked.bars[0].notes.every(({ seen }) => seen), '표시를 받지 못한 음표에는 물음표를 붙이지 않는다');
  // 쉼(on이 빈 것)은 저장하지 않지만 길이에는 센다.
  const rest = read([{ notes: [note(0, 24), note(24, 72, [])] }]);
  assert.equal(rest.unsure, '');
  assert.equal(rest.bars[0].notes.length, 1);
});

test('셋잇단과 32분음표는 그대로, 어긋난 자리는 마디 안에서 3의 배수로 맞춘다', () => {
  assert.deepEqual(read([even(8)]).bars[0].notes.slice(0, 3).map((n) => n.tick), [0, 8, 16]);
  assert.equal(read([even(3)]).bars[0].notes.length, 32);
  const messy = read([{ notes: [note(0, 1), note(1, 8), note(9, 86), note(95, 1)] }]);
  const ticks = messy.bars[0].notes.map((n) => n.tick);
  assert.deepEqual(ticks, [0, 9, 93]);
  assert.equal(messy.bars[0].notes[0].seen, false);
});

test('두 줄 악보의 같은 틱은 음 하나로 합치고 R과 L은 양손이 된다', () => {
  const notes = [note(0, 24, ['snare'], { hand: 'R' }), note(0, 12, ['snare'], { hand: 'L' }), note(12, 12, ['snare'], { hand: 'L' }), note(24, 72, ['kick'], { hand: 'B' })];
  const drill = read([{ notes }]);
  assert.equal(drill.unsure, '');
  assert.deepEqual(drill.bars[0].notes.map((n) => [n.tick, n.hand, n.on.join()]), [[0, 'B', 'snare'], [12, 'L', 'snare'], [24, 'B', 'kick']]);
  const layout = layoutDrill(drill);
  assert.deepEqual(layout.notes[0].stack.map((mark) => mark.text), ['L', 'R']);
  assert.ok(layout.notes[0].stack[1].y < layout.notes[0].stack[0].y, 'R이 위');
  const one = read([{ notes: [note(0, 96, ['snare'], { hand: 'R' })] }]);
  const two = read([{ notes: [note(0, 96, ['snare'], { hand: 'B' })] }]);
  assert.notDeepEqual(renderDrill(one, 80).slice(11000, 12000), renderDrill(two, 80).slice(11000, 12000));
});

test('드릴은 16개까지, 빈 것과 이상한 것은 버리고 센다', () => {
  const bars = [even(24)];
  const many = readDrills({ drills: Array.from({ length: 18 }, () => ({ title: '', bpm: null, meter: '7/8', bars })) });
  assert.equal(many.drills.length, 16);
  assert.equal(many.dropped, 2);
  assert.equal(many.drills[1].title, '연습 2');
  assert.equal(many.drills[0].bpm, 80);
  assert.equal(many.drills[0].meter, '4/4');
  assert.match(many.drills[0].unsure, /빠르기/);
  assert.deepEqual(readDrills(null), { drills: [], dropped: 0 });
  assert.deepEqual(readDrills({ drills: [null, { bars: 'x' }, { bars: [{ notes: [note(0, 96, ['gong'])] }] }] }), { drills: [], dropped: 3 });
  const bad = read([{ notes: [note(0, 48, ['snare', 'gong']), note(48, 48), { tick: 1.5 }, note(200, 3)] }]);
  assert.equal(bad.bars[0].notes.length, 2);
  assert.match(bad.unsure, /박자/);
});

test('고치면 본 것으로 바뀌고, 되풀이한 마디는 함께 바뀐다', () => {
  const drill = read([even(12, '4/4', () => ({ seen: false }))]);
  const changed = setNote(drill, 0, 12, { hand: 'L' });
  assert.ok(changed.bars.every((bar) => bar.notes[1].hand === 'L' && bar.notes[1].seen));
  assert.equal(drill.bars[0].notes[1].hand, '', '원래 것은 그대로');
  assert.equal(removeNote(drill, 1, 0).bars[0].notes.length, 7);
  const split = splitBeat(setNote(drill, 0, 0, { hand: 'R' }), 0, 12, 4);
  assert.deepEqual(split.bars[0].notes.slice(0, 4).map((n) => [n.tick, n.hand]), [[0, 'R'], [6, ''], [12, ''], [18, '']]);
  assert.equal(splitBeat(drill, 0, 0, 8).bars[0].notes.filter((n) => n.tick < 24).length, 8);
  const compound = read([even(12, '6/8')], { meter: '6/8' });
  assert.equal(splitBeat(compound, 0, 0, 8), compound);
  assert.equal(splitBeat(compound, 0, 40, 6).bars[0].notes.filter((n) => n.tick >= 36).length, 6);
  assert.equal(dropBar(drill, 0).bars.length, 3);
  const one = { ...drill, bars: drill.bars.slice(0, 1) };
  assert.equal(dropBar(one, 0), one);
});

test('길이는 박에서 끊고 4분음표를 넘지 않게 쉼표로 채운다', () => {
  assert.deepEqual(pieces([note(0, 48)], '4/4').map((p) => [p.tick, p.len, Boolean(p.note)]), [[0, 24, true], [24, 24, false], [48, 24, false], [72, 24, false]]);
  assert.deepEqual(pieces([note(6, 6)], '2/4').slice(0, 2).map((p) => [p.tick, p.len]), [[0, 6], [6, 18]]);
  assert.deepEqual(pieces([note(0, 72)], '6/8').map((p) => p.len), [36, 36]);
  assert.ok(pieces([note(8, 16)], '4/4').slice(0, 2).every((p) => p.triplet));
});

test('줄 상자는 페이지 안에서 겹치지 않고, 빽빽하면 마디를 줄인다', () => {
  const layout = (step, extra) => layoutDrill(read([even(step, '4/4', extra)]));
  assert.equal(layout(6).per, 4);
  assert.equal(layout(3).per, 2);
  assert.equal(layout(6, (i) => ({ flam: i === 3 })).per, 2);
  assert.equal(layout(12, (i) => ({ flam: i === 2 })).per, 4);
  const long = layoutDrill(read([even(3), even(3), even(3), even(3), even(3)]));
  assert.equal(long.rows.length, 3);
  assert.equal(long.rows[2].count, 1);
  for (const [i, row] of long.rows.entries()) {
    assert.ok(row.x >= 0 && row.y >= 0 && row.x + row.w <= 1 && row.y + row.h <= 1);
    if (i) assert.ok(row.y >= long.rows[i - 1].y + long.rows[i - 1].h - 1e-9);
    row.cells.forEach((cell, c) => assert.ok(Math.abs(cell.x - (c ? row.cells[c - 1].x + row.cells[c - 1].w : row.x)) < 1e-9));
    assert.ok(Math.abs(row.cells.at(-1).x + row.cells.at(-1).w - row.x - row.w) < 1e-9);
  }
  const kit = layoutDrill(read([{ notes: [note(0, 96, Object.keys(HEADS))] }]));
  for (const head of kit.notes[0].heads) assert.ok(Math.abs(head.y - kit.rows[0].top - HEADS[head.name] * 14) < 1e-9, head.name);
  assert.equal(noteAt(kit, kit.notes[1].x + 3, kit.rows[0].top), kit.notes[1]);
});

test('만든 소리는 박 자리에서 시작하고 넘치지 않는다', () => {
  const drill = read([even(24, '4/4', (i) => ({ accent: i === 1 }))]);
  const pcm = renderDrill(drill, 60);
  assert.equal(pcm.length, Math.round((LEAD + 16 + 1) * RATE));
  for (let beat = 0; beat < 16; beat++) {
    const from = Math.round((LEAD + beat - 0.1) * RATE);
    const onset = pcm.subarray(from, from + RATE / 2).findIndex((v) => Math.abs(v) > 0.02);
    assert.ok(Math.abs((from + onset) / RATE - LEAD - beat) < 0.005, `${beat}번째 박`);
  }
  const peakAt = (beat) => Math.max(...pcm.subarray((LEAD + beat) * RATE, (LEAD + beat + 0.2) * RATE).map(Math.abs));
  assert.ok(peakAt(1) > peakAt(0) * 1.3);
  assert.ok(pcm.every((v) => Math.abs(v) <= 0.9 + 1e-6));
  // 첫 음의 꾸밈음은 반복 구간 끝에도 있다.
  const flammed = renderDrill(read([even(24, '4/4', (i) => ({ flam: i === 0 }))]), 60);
  const loopEnd = Math.round((LEAD + 16) * RATE);
  const loudness = (pcmOf) => Math.max(...pcmOf.subarray(loopEnd - 0.025 * RATE, loopEnd).map(Math.abs));
  assert.ok(loudness(flammed) > 0.05 && loudness(pcm) < 0.01);
});

test('WAV 머리말', async () => {
  const blob = wavOf(new Float32Array([0, 1, -1]));
  const view = new DataView(await blob.arrayBuffer());
  assert.equal(blob.type, 'audio/wav');
  assert.equal(view.byteLength, 50);
  assert.equal(view.getUint32(24, true), 44100);
  assert.equal(view.getUint32(40, true), 6);
  assert.equal(view.getInt16(46, true), 32767);
});

test('저장할 곡 기록은 검사를 통과하고 드릴 전체가 반복 구간이 된다', () => {
  for (const [meter, step] of [['4/4', 6], ['6/8', 12], ['4/4', 3]]) {
    const drill = read([even(step, meter)], { meter, bpm: 100 });
    const layout = layoutDrill(drill);
    const barSec = beatsOf(meter) * 0.6;
    const duration = LEAD + 4 * barSec + 1;
    let n = 0;
    const bundle = drillBundle({
      drill, layout, duration, newId: () => `id${++n}`,
      page: { id: 'p', mime: 'image/png', blob: new Blob(['p']) },
      media: { id: 'm', mime: 'audio/mp4', blob: new Blob(['m']) },
    });
    validateBundle(bundle);
    const { song, bars } = bundle;
    assert.equal(bars.length, 4);
    assert.deepEqual(song.tempo, { bpm: 100, beats: beatsOf(meter) });
    bars.forEach((bar, i) => assert.ok(Math.abs(bar.start - LEAD - i * barSec) < 1e-9));
    assert.equal(song.loop.a, bars[0].start);
    assert.ok(Math.abs(song.loop.b - LEAD - 4 * barSec) < 1e-9);
    assert.deepEqual(barsForRange(bars, song.loop.a, song.loop.b, duration), { first: 0, last: 3 });
  }
});

test('바로 치는 연습은 빠진 것 없이 읽힌다', async () => {
  const { PRESETS } = await import('../drill-presets.js');
  for (const [name, count] of [['pad', 6], ['kit', 3]]) {
    const { drills, dropped } = readDrills(PRESETS[name]);
    assert.deepEqual([drills.length, dropped], [count, 0]);
    for (const drill of drills) {
      assert.equal(drill.unsure, '');
      assert.equal(drill.bars.length, 4);
      assert.ok(drill.bars.every(({ notes }) => notes.length && notes.every(({ seen }) => seen)), drill.title);
    }
  }
});

test('여러 줄의 물음표를 한 번에 지우고 다음 마디나 앞에 남은 마디를 찾는다', () => {
  const uncertain = { span: 1, notes: [note(0, 24, ['snare'], { seen: false })] };
  const structure = { ...uncertain, check: '반복 횟수 확인', issue: '음표 확인', span: 2 };
  const unchecked = [{ bars: [uncertain, structure] }, { bars: [uncertain, uncertain] }];
  const issues = reviewBars(unchecked);
  assert.deepEqual(issues.map(({ number }) => number), [1, 2, 4, 5]);

  const { changed, next } = confirmBars(unchecked, issues.slice(1, 3));
  assert.deepEqual([...changed.keys()], [0, 1]);
  assert.equal(next.number, 5);
  assert.equal(changed.get(0).bars[1].check, structure.check);
  assert.equal(changed.get(0).bars[1].issue, undefined);
  assert.equal(changed.get(1).bars[0].notes[0].seen, true);
  assert.equal(unchecked[1].bars[0].notes[0].seen, false, '이전 줄을 그대로 되돌릴 수 있다');

  const partial = unchecked.map((row, i) => changed.get(i) ?? row);
  const last = confirmBars(partial, [next]);
  assert.equal(last.next.number, 1);
  assert.equal(confirmBars([partial[0], last.changed.get(1)], [last.next]).next, undefined);
});

test('붙임줄은 읽고, 고치고, 저장해도 남고 한 번 치는 음의 길이를 나눠 적는다', () => {
  const raw = { notes: [
    { tick: 0, dur: 36, on: ['crash', 'kick'], hand: '', tie: false },
    { tick: 36, dur: 12, on: ['crash', 'kick'], hand: '', tie: true },
    { tick: 48, dur: 48, on: [], hand: '', tie: true },
  ] };
  const { notes } = readBar(raw, '4/4');
  assert.deepEqual(notes.map(({ tie }) => tie), [undefined, true]);
  const drill = { meter: '4/4', bars: [{ src: 0, notes }] };
  assert.equal(setNote(drill, 0, 36, { accent: true }).bars[0].notes[1].tie, true);
  assert.equal(JSON.parse(JSON.stringify(setNote(drill, 0, 36, { tie: undefined }))).bars[0].notes[1].tie, undefined);
});

test('사진 수정 되돌리기는 비운 마디에 옛 음표를 섞지 않는다', async () => {
  const { undoChartFix } = await import('../chart.js');
  const note = (tick, on) => ({ tick, on: [on] });
  const before = { notes: [note(0, 'snare'), note(24, 'snare')] };
  const after = { notes: [note(0, 'kick')] };
  const chart = { bars: [{ notes: [] }] };
  assert.deepEqual(undoChartFix(chart, [{ at: 0, before, after }]).bars[0].notes, []);
});

test('손 하이햇은 하나만 남고, 바꾼 자리의 인쇄 표시는 지운다', async () => {
  const { setNote } = await import('../drill.js');
  const note = { tick: 0, on: ['kick', 'hihat'], hand: '', accent: true, flam: false, seen: true };
  const drill = { meter: '4/4', bars: [{ src: 0, notes: [note], marks: [{ kind: 'open', tick: 0 }, { kind: 'open', tick: 24 }, { kind: 'text', tick: 0 }] }] };
  const half = setNote(drill, 0, 0, { on: ['kick', 'hihat', 'hihat_half'] });
  assert.deepEqual(half.bars[0].notes[0].on, ['kick', 'hihat_half']);
  assert.equal(half.bars[0].notes[0].accent, true);
  assert.deepEqual(half.bars[0].marks, [{ kind: 'open', tick: 24 }, { kind: 'text', tick: 0 }]);
  assert.deepEqual(setNote(half, 0, 0, { on: ['kick', 'hihat_half', 'hihat'] }).bars[0].notes[0].on, ['kick', 'hihat']);
  assert.equal(setNote(drill, 0, 0, { accent: false }).bars[0].marks.length, 3);
});

test('마디를 복사하면 받는 마디의 옛 하이햇 표시가 남지 않는다', async () => {
  const { replaceBarNotes } = await import('../drill.js');
  const note = { tick: 0, on: ['hihat_half'], hand: '', accent: false, flam: false, seen: true };
  const drill = { meter: '4/4', bars: [
    { src: 0, notes: [note] },
    { src: 1, notes: [], marks: [{ kind: 'open', tick: 0 }, { kind: 'text', tick: 0 }] },
  ] };
  assert.deepEqual(replaceBarNotes(drill, 1, drill, 0).bars[1].marks, [{ kind: 'text', tick: 0 }]);
});

test('뮤트·브레이크: 넣고 끄며, 읽은 표시는 숨겨 두어 줄 간격이 그대로다', () => {
  const bar = (src, marks) => ({ src, span: 1, symbol: '', ...marks && { marks },
    notes: [{ tick: 0, dur: 24, on: ['crash'], hand: '', accent: false, flam: false, seen: true }] });
  const drill = { meter: '4/4', bpm: 100, pages: 1, bars: [bar(0), bar(1, [{ kind: 'text', text: '↓Break', tick: 0, below: false }])] };
  const layout = (value) => layoutDrill(value, { printed: [value.bars.length] });
  const on = toggleCue(drill, 0, 'M', 0, 96);
  assert.equal(cuesIn(on.bars[0], 'M').length, 1);
  assert.equal(layout(on).notes[0].stack.at(-1).text, 'M');
  assert.equal(toggleCue(on, 0, 'M', 0, 96).bars[0].marks.length, 0);
  const off = toggleCue(drill, 1, 'Break');
  assert.equal(cuesIn(off.bars[1], 'Break').length, 0);
  assert.deepEqual(layout(off).rows, layout(drill).rows);
  assert.deepEqual(layout(toggleCue(drill, 0, 'Break')).rows, layout(drill).rows);
  assert.deepEqual(toggleCue(off, 1, 'Break').bars[1].marks, drill.bars[1].marks);
  const plain = { ...drill, bars: [bar(0)] };
  assert.deepEqual(layout(toggleCue(plain, 0, 'Break')).rows, layout(plain).rows);
  assert.equal(cuesIn(replaceBarNotes(on, 1, on, 0).bars[1], 'M').length, 1);
});

test('뮤트는 앞 마디에서 울리던 크래시까지 끊는다', () => {
  const note = { tick: 0, dur: 24, on: ['crash'], hand: '', accent: false, flam: false, seen: true };
  const drill = { meter: '4/4', bpm: 120, pages: 1, bars: [{ src: 0, span: 1, symbol: '', notes: [{ ...note, tick: 72 }] }, { src: 1, span: 1, symbol: '', notes: [] }] };
  const energy = (value, from, to) => renderDrill(value).slice(Math.round(from * RATE), Math.round(to * RATE)).reduce((sum, x) => sum + x * x, 0);
  const muted = toggleCue(drill, 1, 'M', 0, 1);
  const at = LEAD + 96 / 24 * 0.5;
  assert.ok(energy(drill, at + 0.05, at + 0.3) > 0);
  assert.equal(energy(muted, at + 0.05, at + 0.3), 0);
  assert.equal(energy(muted, LEAD + 1.5, at - 0.05), energy(drill, LEAD + 1.5, at - 0.05));
});

test('뮤트: 음표를 빼면 같이 꺼지고, ↓Break는 있던 자리에 다시 켜진다', () => {
  const marks = [{ kind: 'text', text: 'M', tick: 0, below: false }, { kind: 'text', text: '↓Break', tick: 48, below: false }];
  const drill = { meter: '4/4', bpm: 100, pages: 1, bars: [{ src: 0, span: 1, symbol: '', marks,
    notes: [{ tick: 0, dur: 24, on: ['crash'], hand: '', accent: false, flam: false, seen: true }] }] };
  const removed = removeNote(drill, 0, 0);
  assert.equal(cuesIn(removed.bars[0], 'M').length, 0);
  assert.equal(removed.bars[0].marks.length, 2);
  assert.deepEqual(toggleCue(toggleCue(drill, 0, 'Break'), 0, 'Break').bars[0].marks, marks);
});

test('다시 읽어 사라진 음표의 뮤트만 끄고, 저장할 쪽의 줄은 표시를 바꿔도 그대로다', () => {
  const note = { tick: 0, dur: 24, on: ['crash'], hand: '', accent: false, flam: false, seen: true };
  const m = (tick) => ({ kind: 'text', text: 'M', tick, below: false });
  const drill = { meter: '4/4', bars: [{ src: 0, span: 1, symbol: '', notes: [note], marks: [m(0), m(48)] }] };
  const read = usePrintedReading(drill, { bar: 0, read: { notes: [] } });
  assert.deepEqual(cuesIn(read.bars[0], 'M').map(({ tick }) => tick), [48]);
  const sheet = (bars) => ({ meter: '4/4', bpm: 100, pages: [[{ bars }]] });
  const shape = (bars) => { const { layout } = sheetPage(sheet(bars), 't', 0); return [layout.height, layout.rows]; };
  const plain = [{ src: 0, span: 1, symbol: '', signs: [], notes: [note] }];
  const label = [{ ...plain[0], marks: [{ kind: 'text', text: 'Break', tick: 0, below: false }] }];
  assert.deepEqual(shape(toggleCue({ bars: plain }, 0, 'Break').bars), shape(plain));
  assert.deepEqual(shape(toggleCue({ bars: label }, 0, 'Break').bars), shape(label));
});
