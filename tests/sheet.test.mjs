import assert from 'node:assert/strict';
import test from 'node:test';
import { linesFromScore } from '../autofill.js';
import { pack, rekey, unpack } from '../backup.js';
import { comparePrintedSheets, finishPrintedSheet, printedSheet, readSheetBatch, replaceSheetPages, sheetBatches, sheetBundle, sheetIssues, sheetPage, sheetScore, usePrintedReading } from '../chart.js';
import { validateBundle } from '../db.js';
import { setNote, undoDrillEdit } from '../drill.js';
import { drawDrill, scoreBarAt } from '../drill-score.js';
import { expand } from '../repeats.js';
import { lineCrop, scorePageSize } from '../scan-ui.js';
import { describeSong } from '../sync.js';
import { buildBars, timeLines } from '../timing.js';

const assets = (id, mime, contents = id) => ({ id, mime, blob: new Blob([contents], { type: mime }) });
const sources = [assets('photo1', 'image/jpeg'), assets('photo2', 'image/png')];
const pages = [assets('png1', 'image/png'), assets('png2', 'image/png')];
const media = assets('song-audio', 'audio/mpeg');
const loop = { a: null, b: null, rate: 1, prepSec: 0 };
const note = (on = ['kick'], dur = 96, seen = true) => ({ tick: 0, dur, on, seen });
const line = (page, top, slots) => ({
  page, top, bottom: top + .07, unsure: '',
  measures: slots.map(([bars, marks, extra], i) => ({
    left: .12 + i * .78 / slots.length, right: .12 + (i + 1) * .78 / slots.length, bars, marks, ...extra,
  })),
});
const printed = {
  bpm: 120, beats: 4, meter: '4/4',
  lines: [
    line(1, .2, [[1, ['segno', 'start']], [1, ['end1', 'repeat']], [1, ['end2', 'tocoda']]]),
    line(1, .39, [[2, [], { symbol: 'rest' }], [1, ['ds']]]),
    line(2, .2, [[1, ['coda']], [1, ['fine']]]),
  ],
};

function sheetFixture(raw = printed, read = ({ span, symbol }) => [note(span > 1 || symbol ? [] : ['kick'])]) {
  const structure = printedSheet(raw, sources);
  const { rows, meter } = readSheetBatch(structure.rows, {
    meter: '4/4',
    lines: structure.rows.map(({ bars }, i) => ({
      number: i + 1, bars: bars.map((bar, j) => ({ number: j + 1, notes: read(bar, j, i) })),
    })),
  }, '4/4');
  return finishPrintedSheet(structure, meter, rows, sources.map(({ id }) => id));
}

function newBundle(sheet = sheetFixture()) {
  const pageIds = pages.map(({ id }) => id);
  const score = sheetScore(sheet, '연습곡', pageIds);
  const draft = { lines: expand(score.lines).map(({ pageId, x, y, w, h, count }) => ({ pageId, x, y, w, h, count, start: null })) };
  const song = { id: 'song', title: '연습곡', pageIds, mediaId: media.id, loop, score, printed: sheet, draft };
  return sheetBundle({ song, pages, sources, media });
}

test('인쇄 줄과 마디를 유지하고, 반복·괄호·세뇨·코다는 재생할 때만 펼친다', () => {
  const bundle = newBundle();
  const { lines } = bundle.song.score;
  assert.deepEqual(lines.map(({ pageId, count }) => [pageId, count]), [['png1', 3], ['png1', 3], ['png2', 2]]);
  assert.deepEqual(lines[1].groups, [2, 1]);
  assert.equal(lines[1].cells[0].w, lines[1].cells[1].w);
  const original = linesFromScore(printed, sources, { printed: true }).lines;
  const order = (rows) => expand(rows).flatMap(({ nums }) => nums);
  assert.deepEqual(order(lines), order(original));
  assert.deepEqual(order(lines), [1, 2, 1, 3, 4, 5, 6, 1, 3, 7, 8]);
  const { layout, drill } = sheetPage(bundle.song.printed, bundle.song.title, 0);
  assert.deepEqual(layout.rows.map(({ count }) => count), [3, 2]);
  assert.equal(scoreBarAt(layout, layout.rests[0].x, layout.rows[1].top), 3);
  assert.equal(layout.notes.find(({ bar }) => bar === 4).len, 96);
  assert.deepEqual(sheetIssues(bundle.song.printed), []);
  const written = [];
  const context = new Proxy({ fillText: (content) => written.push(content) }, {
    get: (object, property) => object[property] ?? (() => {}),
  });
  drawDrill(context, drill, layout, { marks: true });
  for (const text of ['1.', '2.', '2', 'D.S.', 'To Coda']) assert.ok(written.includes(text), text);
});

test('줄과 마디를 번호로 배치하고, 누락·마디 길이·불확실한 쉼표를 표시한다', () => {
  const { rows: [row] } = printedSheet(printed, sources);
  const { rows } = readSheetBatch([row], { meter: '4/4', lines: [{ number: 1, bars: [
    { number: 3, notes: [note([], 96, false)] },
    { number: 1, notes: [note(['ride'], 72)] },
    { number: 4, notes: [note(['snare'])] },
  ] }] }, null);
  const [first, middle, last] = rows[0].bars;
  assert.deepEqual(first.notes.map(({ on, seen }) => [on, seen]), [[['ride'], false]]);
  assert.match(first.issue, /마디 수.*박자/);
  assert.match(middle.issue, /음표를 읽지/);
  assert.deepEqual(middle.notes, []);
  assert.deepEqual(last.notes, []);
  assert.match(last.issue, /쉼표/);
  assert.equal(sheetIssues({ pages: [rows] }).length, 3);
  const warnings = [];
  const { drill, layout } = sheetPage({ meter: '4/4', pages: [rows] }, '확인', 0);
  drawDrill(new Proxy({ fillText: (text) => warnings.push(text) }, { get: (object, key) => object[key] ?? (() => {}) }),
    drill, layout, { marks: true });
  assert.ok(warnings.filter((text) => text === '?').length >= 3);
});

test('ø 표시가 읽힌 자리의 하이햇은 반열림 소리가 된다', () => {
  const { rows: [row] } = printedSheet(printed, sources);
  const { rows } = readSheetBatch([row], { meter: '4/4', lines: [{ number: 1, bars: [
    { number: 1, notes: [note(['hihat_open', 'kick'], 48), { ...note(['hihat'], 48), tick: 48 }],
      marks: [{ kind: 'half', tick: 0, below: false }] },
  ] }] }, null);
  assert.deepEqual(rows[0].bars[0].notes.map(({ on }) => on), [['hihat_half', 'kick'], ['hihat']]);
});

test('읽을 수 없는 쪽과 바뀌는 박자는 사진 방식으로 돌아갈 수 있게 알린다', () => {
  assert.throws(() => printedSheet({ ...printed, lines: printed.lines.slice(0, 2) }, sources), /읽지 못한 악보 쪽/);
  assert.throws(() => printedSheet({ ...printed, meterChanged: true }, sources), /박자가 바뀌/);
  const structure = printedSheet(printed, sources);
  assert.throws(() => readSheetBatch(structure.rows, { meter: '6/8' }, '4/4'), /박자가 바뀌/);
  assert.throws(() => finishPrintedSheet(structure, '4/4', structure.rows, sources.map(({ id }) => id)), /읽지 못한 악보 쪽/);
  const jobs = sheetBatches(Array.from({ length: 13 }, () => ({ bars: Array(4) })));
  assert.deepEqual(jobs.map((job) => job.length), [6, 6, 1]);
});

test('그린 악보와 원본 사진을 백업·복사하고 동기화 형식에 맞춘다', async () => {
  const bundle = newBundle();
  validateBundle(bundle);
  const doc = await describeSong(bundle);
  assert.ok(Buffer.byteLength(doc.text) < 4 * 1024 * 1024);
  assert.deepEqual(JSON.parse(doc.text).assets.map(({ id }) => id), ['png1', 'png2', 'song-audio', 'photo1', 'photo2']);
  const restored = await unpack(pack([bundle]));
  assert.equal((await describeSong(restored[0])).text, doc.text);
  assert.deepEqual(await Promise.all(restored[0].assets.map(({ blob }) => blob.text())),
    await Promise.all(bundle.assets.map(({ blob }) => blob.text())));
  let id = 0;
  const [copy] = rekey(restored, () => `copy-${++id}`);
  validateBundle(copy);
  assert.deepEqual(copy.song.printed.sourceIds, ['copy-5', 'copy-6']);
  assert.deepEqual(copy.song.printed.pages, bundle.song.printed.pages);
  assert.throws(() => validateBundle({ ...copy, assets: copy.assets.slice(0, -1) }), /그린 악보/);
  assert.throws(() => newBundle({ ...bundle.song.printed, extra: '가'.repeat(1_400_000) }), /악보 정보가 너무 커서/);
});

test('함께 고른 악기를 다시 읽을 수 있고 같은 곡·마디의 기록과 잉크가 남는다', async () => {
  const bundle = newBundle();
  let id = 0;
  bundle.bars = buildBars(timeLines(expand(bundle.song.score.lines), .2, { bpm: 120, beats: 4 }), 40, bundle.song.id, () => `bar-${++id}`);
  const { x, y, w, h } = bundle.bars[0];
  const ink = [{ color: '#dd2222', points: [[x * 1000, y * 1000, 3], [(x + w / 2) * 1000, (y + h / 2) * 1000, 4]] }];
  bundle.song.notes = { png1: ink };
  bundle.song.loop = { ...loop, weak: [{ page: 0, x: x + w / 2, y: y + h / 2 }] };
  const changed = structuredClone(bundle.song.printed);
  const row = changed.pages[0][0];
  const on = ['kick', 'rim', 'hihat_half', 'hihat_pedal'];
  row.bars = setNote({ bars: row.bars }, 0, 0, { on }).bars;
  const updated = replaceSheetPages(bundle, changed, pages.map(({ id }) => assets(id + '-new', 'image/png')));
  validateBundle(updated);
  const [replaced] = await unpack(pack([updated]));
  assert.deepEqual(replaced.song.printed.pages[0][0].bars[0].notes[0].on, on);
  assert.deepEqual(bundle.song.printed.pages[0][0].bars[0].notes[0].on, ['kick']);
  assert.equal(replaced.song.id, bundle.song.id);
  assert.deepEqual(replaced.song.notes, { 'png1-new': ink });
  assert.deepEqual(replaced.bars, bundle.bars.map((bar) => ({ ...bar, pageId: bar.pageId + '-new' })));
  assert.deepEqual(replaced.song.loop, bundle.song.loop);
  assert.deepEqual(replaced.assets.slice(2).map(({ id, mime }) => ({ id, mime })),
    bundle.assets.slice(2).map(({ id, mime }) => ({ id, mime })));
  assert.deepEqual(await Promise.all(replaced.assets.slice(2).map(({ blob }) => blob.text())),
    await Promise.all(bundle.assets.slice(2).map(({ blob }) => blob.text())));
  assert.deepEqual(replaced.song.draft.lines, bundle.song.draft.lines.map((row) => ({ ...row, pageId: row.pageId + '-new' })));
});

test('전체 쪽에서 악기와 붙임줄 차이를 찾고, 기호와 물음표가 있는 새 판독은 건너뛴다', () => {
  const current = sheetFixture();
  const reading = structuredClone(current);
  const [first, second, third] = reading.pages.flat().map(({ bars }) => bars);
  first[0].notes[0].on = ['ride'];
  first[1].notes[0].tie = true;
  first[2].notes[0].seen = false;
  second[0].symbol = 'same';
  second[1].notes = []; // 확실히 읽은 일반 쉼표는 후보가 된다.
  third[0].issue = '짐작';
  const { changes, skipped } = comparePrintedSheets(current, reading, [0, 1]);
  assert.deepEqual(changes.map(({ number }) => number), [1, 2, 6]);
  assert.equal(skipped, 3);
  assert.deepEqual(comparePrintedSheets(current, current), { changes: [], skipped: 0, skippedRows: [] });
  assert.deepEqual(comparePrintedSheets(current, { ...reading, meter: '3/4' }), { changes: [], skipped: 7, skippedRows: [] });
});

test('사진 일부나 줄 구성이 달라지면 연속한 마디를 찾고 같은 구절이 여럿이면 보류한다', () => {
  const plain = (on, extra) => ({ span: 1, symbol: '', notes: [{ ...note([on]), hand: '', ...extra }] });
  const [a, b, c, d] = ['kick', 'ride', 'snare', 'hihat'].map((on) => plain(on));
  const rest = { span: 2, symbol: 'rest', notes: [] };
  const repeat = { span: 1, symbol: 'same', notes: [] };
  const row = (...bars) => ({ crop: { x: .1, y: .2, w: .8, h: .1 }, bars });
  const score = (...pages) => ({ meter: '4/4', pages });
  const current = score([row(d)], [row(a, rest, b), row(c, repeat, d)]);
  const changed = plain('tom1');
  const reading = score([row(a, rest), row(changed, c, repeat, d)]);
  const expected = comparePrintedSheets(current, reading);
  assert.deepEqual(expected.changes.map(({ number, line, bar }) => [number, line, bar]), [[5, 1, 2]]);
  assert.equal(expected.skipped, 0);
  assert.deepEqual(comparePrintedSheets(current, score([row(d)], reading.pages[0])).changes.map(({ number }) => number), [5]);
  assert.deepEqual(comparePrintedSheets(score([row(a, rest, b, c, repeat, d, a, rest, b, c, repeat, d)]), reading),
    { changes: [], skipped: 6, skippedRows: [] });
  assert.deepEqual(comparePrintedSheets(current, score([row(rest, repeat)])), { changes: [], skipped: 2, skippedRows: [] });
});

test('줄 구성이 같은 새 사진의 쪽 순서가 바뀌어도 내용이 맞는 쪽을 고른다', () => {
  const makePage = (on) => [.2, .4].map((y) => ({
    crop: { x: .1, y, w: .8, h: .1 },
    bars: Array.from({ length: 4 }, () => ({ span: 1, symbol: '', notes: [note([on])] })),
  }));
  const current = { meter: '4/4', pages: [makePage('kick'), makePage('hihat'), makePage('ride')] };
  const reading = structuredClone(current);
  [reading.pages[1], reading.pages[2]] = [reading.pages[2], reading.pages[1]];
  assert.deepEqual(comparePrintedSheets(current, reading), { changes: [], skipped: 0, skippedRows: [] });
  reading.pages[1][1].bars[1].notes[0].on.push('snare');
  const result = comparePrintedSheets(current, reading);
  assert.deepEqual(result.changes.map(({ number, page }) => [number, page]), [[22, 1]]);
  assert.equal(result.skipped, 0);
});

test('저장된 사진은 줄 하나가 짧아져도 반복되는 다음 줄과 다른 쪽의 마디를 밀지 않는다', () => {
  const row = (y) => ({
    crop: { x: .1, y, w: .8, h: .08 },
    bars: Array.from({ length: 4 }, () => ({ span: 1, symbol: '', notes: [note(['hihat'])] })),
  });
  const current = { meter: '4/4', pages: [[row(.2), row(.4), row(.6)], [row(.2), row(.4)]] };
  const reading = structuredClone(current);
  reading.pages[0][0].bars.pop();
  reading.pages[0][1].crop.y += .02;
  reading.pages[0][1].bars[0].notes[0].on.push('kick');
  reading.pages[1][1].bars[0].notes[0].on.push('snare');
  const result = comparePrintedSheets(current, reading, [0, 1]);
  assert.deepEqual(result.changes.map(({ number }) => number), [5, 17]);
  assert.equal(result.skipped, 3);
  assert.deepEqual(result.skippedRows, [{ page: 0, row: 0 }]);

  const partial = comparePrintedSheets(current, { ...reading, pages: [[reading.pages[1][1]]] }, [1]);
  assert.deepEqual(partial.changes.map(({ number }) => number), [17]);
});

test('자동 음표 길이와 물음표 해소만으로는 후보가 생기지 않는다', () => {
  const current = sheetFixture();
  delete current.pages[0][0].bars[0].notes[0].dur;
  current.pages[0][0].bars[1].notes[0].seen = false;
  const reading = sheetFixture();
  assert.deepEqual(comparePrintedSheets(current, reading), { changes: [], skipped: 0, skippedRows: [] });
  reading.pages[0][0].bars[0].notes[0].on.push('snare');
  reading.pages[0][0].bars[2].notes[0].dur = 72;
  assert.deepEqual(comparePrintedSheets(current, reading).changes.map(({ number }) => number), [1, 3]);
});

test('고른 AI 마디만 편집하고 되돌린 뒤 다시 저장하면 필기·첫 박·반복·원본 ID가 남는다', async () => {
  const bundle = newBundle();
  const { song } = bundle;
  const current = song.printed;
  const bars = current.pages[0][0].bars;
  Object.assign(bars[0].notes[0], { hand: 'R', accent: true });
  Object.assign(bars[1].notes[0], { tie: true, hand: 'L' });
  song.notes = { png1: [{ color: '#dd2222', points: [[120, 200, 3], [160, 240, 4]] }] };
  song.draft.lines[0].start = 1.25;
  song.draft.lines[1].nudge = .05;
  song.tempo = { bpm: 120, beats: 4 };
  song.loop = { a: 1.25, b: 5, rate: .8, prepSec: 1 };
  const reading = structuredClone(current);
  reading.pages[0][0].bars[0].notes[0] = { ...note(['ride']), hand: '' };
  reading.pages[0][0].bars[1].notes[0] = { ...note(['floor']), hand: '' };
  const before = structuredClone(song);
  const { changes } = comparePrintedSheets(current, reading, [0, 1]);
  assert.deepEqual(changes.map(({ number }) => number), [1, 2]);
  assert.deepEqual(song, before);
  const drill = { title: song.title, bpm: 120, bars };
  const applied = usePrintedReading(drill, changes[0]);
  assert.equal(applied.bars[1], bars[1]);
  assert.deepEqual(applied.bars[0], { ...bars[0], notes: reading.pages[0][0].bars[0].notes });
  assert.equal(undoDrillEdit(applied, drill).bars, drill.bars);
  const printed = { ...current, pages: [[{ ...current.pages[0][0], bars: applied.bars }, current.pages[0][1]], current.pages[1]] };
  const replacement = replaceSheetPages(bundle, printed, pages.map(({ id }) => assets(id + '-new', 'image/png')));
  const [{ song: reopened }] = await unpack(pack([replacement]));
  const remap = (rows) => rows.map((row) => ({ ...row, pageId: row.pageId + '-new' }));
  assert.deepEqual(reopened, { ...before, printed, pageIds: ['png1-new', 'png2-new'], notes: { 'png1-new': before.notes.png1 },
    draft: { lines: remap(before.draft.lines) }, score: { lines: remap(before.score.lines) } });
  const missing = replaceSheetPages({ ...bundle, assets: bundle.assets.with(-1, undefined) }, printed, pages);
  assert.throws(() => validateBundle(missing), /그린 악보/);
  validateBundle(missing, before.printed.sourceIds);
  assert.deepEqual(missing.song.printed.sourceIds, before.printed.sourceIds);
});

test('사진 악보로 저장된 옛 곡과 예전 마디·잉크는 백업과 동기화에서 그대로다', async () => {
  const page = assets('old-page', 'image/jpeg');
  const song = {
    id: 'old-song', title: '옛 곡', pageIds: [page.id], mediaId: media.id, loop,
    notes: { [page.id]: [{ color: '#dd2222', points: [[200, 300, 3], [300, 400, 4]] }] },
  };
  const bars = [{ id: 'old-bar', songId: song.id, pageId: page.id, start: 1.23, end: null,
    x: .1, y: .2, w: .8, h: .1, joinsNext: true }];
  const old = { song, assets: [page, media], bars };
  const before = await describeSong(old);
  const [restored] = await unpack(pack([old]));
  assert.deepEqual(restored.song, song);
  assert.deepEqual(restored.bars, bars);
  assert.equal(await restored.assets[0].blob.text(), await page.blob.text());
  assert.deepEqual(await describeSong(restored), before);
  assert.equal('printed' in restored.song, false);
});

test('괄호 번호와 재생 표시가 어긋나면 음표를 확인해도 남는 표시를 한다', () => {
  const raw = { meter: '4/4', bpm: 120, beats: 4, lines: [line(1, .2, [[1, ['start']], [1, []], [1, ['repeat'], { volta: '1' }], [1, [], { volta: '2' }]])] };
  const sheet = printedSheet(raw, [{ id: 'p' }]);
  sheet.sourceIds = ['p'];
  sheet.pages = [sheet.rows.map(({ crop, bars }) => ({ crop, bars }))];
  const flagged = sheetIssues(sheet).filter(({ reason }) => /괄호/.test(reason)).map(({ number }) => number);
  assert.deepEqual(flagged, [3, 4]);
});

test('하이햇·문자·셈여림과 마디 및 줄을 넘는 헤어핀을 같은 자리에 그려 저장한다', async () => {
  const structure = printedSheet(printed, sources);
  const mark = (kind, tick, extra = {}) => ({ kind, tick, below: false, ...extra });
  const wedge = (kind, tick, endBar, endTick, fromPrevious = false, toNext = false) =>
    mark(kind, tick, { below: true, endBar, endTick, fromPrevious, toNext });
  const annotations = [
    [
      [mark('open', 0), mark('half', 24), mark('closed', 48),
        mark('text', 0, { text: '<HH open>' }), wedge('crescendo', 24, 3, 96, false, true)],
      [mark('text', 24, { text: '«Half Time Feel»' })],
      [mark('dynamic', 48, { text: 'ff', below: true })],
    ],
    [[wedge('crescendo', 0, 2, 24, true)], [mark('text', 24, { text: 'rit.' }), mark('text', 60, { text: 'Break' })]],
    [[wedge('decrescendo', 0, 2, 96), mark('text', 0, { text: '<HH closed>' })], []],
  ];
  const rows = structure.rows.flatMap((row, i) => readSheetBatch([row], {
    meter: '4/4', lines: [{ number: 1, bars: row.bars.map(({ symbol }, j) => ({
      number: j + 1,
      notes: !i && !j ? [
        note(['hihat_open'], 24), { tick: 24, dur: 24, on: ['hihat'], seen: true },
        { tick: 48, dur: 24, on: [], seen: true }, { tick: 72, dur: 24, on: ['hihat'], seen: true, accent: true },
      ] : [note(symbol ? [] : ['snare'])],
      marks: annotations[i][j],
    })) }],
  }, '4/4').rows);
  const sheet = finishPrintedSheet(structure, '4/4', rows, sources.map(({ id }) => id));
  assert.deepEqual(sheetIssues(sheet), []);
  const bundle = newBundle(sheet);
  const [restored] = await unpack(await pack([bundle]));
  validateBundle(restored);
  const { drill, layout } = sheetPage(restored.song.printed, bundle.song.title, 0);
  assert.deepEqual(layout.notes.filter(({ bar }) => bar === 0).map(({ note: { tick }, stack }) =>
    [tick, stack.map(({ text }) => text)]), [[0, ['o']], [24, ['ø']], [72, ['>']]]);
  assert.equal(layout.annotations.find(({ glyph }) => glyph === '+').x, layout.rests.find(({ bar, tick }) => bar === 0 && tick === 48).x);
  const [first, next] = layout.annotations.filter(({ kind }) => kind === 'crescendo');
  assert.equal(first.end, layout.rows[0].bars.at(-1).right);
  assert.equal(next.x, layout.rows[1].bars[0].left);
  assert.ok(next.fromPrevious && first.toNext);
  const drawnText = [];
  const segments = [];
  const context = new Proxy({
    fillText: (text) => drawnText.push(text),
    moveTo: (x, y) => { segments.push([[x, y]]); },
    lineTo: (x, y) => { segments.at(-1).push([x, y]); },
  }, { get: (object, key) => object[key] ?? (() => {}) });
  drawDrill(context, drill, layout, { marks: true });
  const other = sheetPage(restored.song.printed, bundle.song.title, 1);
  drawDrill(context, other.drill, other.layout, { marks: true });
  for (const text of ['<HH open>', '«Half Time Feel»', 'ff', 'rit.', 'Break', '<HH closed>']) assert.ok(drawnText.includes(text));
  for (const { x, end } of [first, next, other.layout.annotations.find(({ kind }) => kind === 'decrescendo')]) {
    assert.equal(segments.filter(([[from], to]) => from === x && to?.[0] === end).length, 2);
  }
  const changed = structuredClone(bundle.song);
  changed.printed.pages[0][0].bars[0].marks[4].endBar = 3;
  assert.throws(() => validateBundle({ ...bundle, song: changed }), /그린 악보/);
});

test('음원 없는 사진과 다시 그린 악보를 백업하고 새 ID로 가져온다', async () => {
  const original = newBundle();
  const ink = [{ color: '#d3261c', points: [[100, 100, 2], [130, 100, 2]] }];
  const photo = assets('photo', 'image/jpeg');
  const raw = { song: { id: 'raw', title: '원본 악보', pageIds: [photo.id], loop, notes: { [photo.id]: ink } },
    assets: [photo], bars: [] };
  const printed = sheetBundle({ song: { ...original.song, mediaId: null, notes: { png1: ink } }, pages, sources });
  const decoded = await unpack(await pack([raw, printed]));
  let id = 0;
  for (const [i, imported] of rekey(decoded, () => `new-${++id}`).entries()) {
    validateBundle(imported);
    assert.equal(imported.song.mediaId, i ? null : undefined);
    assert.equal(imported.assets.length, i ? 4 : 1);
    assert.deepEqual(imported.song.notes[imported.song.pageIds[0]], ink);
    assert.equal(imported.bars.length, 0);
  }
  assert.throws(() => validateBundle({ ...printed, assets: [...printed.assets, media] }), /연결되지 않은 파일/);
  assert.throws(() => validateBundle({ ...printed, song: { ...printed.song, mediaId: media.id } }), /소리나 영상/);
});
