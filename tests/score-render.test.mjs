import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import test from 'node:test';
import { renderSheetPages, sheetPage, sheetPageImages, sheetScore } from '../chart.js';
import { drawDrill, layoutDrill, printedTies, S } from '../drill-score.js';

const library = new URL('../../v71-run/library-copy/', import.meta.url);
const directories = new URL('songs/', library);
const copiedSongs = () => readdirSync(directories).sort()
  .map((file) => JSON.parse(readFileSync(new URL(file, directories))))
  .filter(({ song }) => song?.printed);

function pen() {
  const curves = [];
  const symbols = [];
  const labels = [];
  const lines = [];
  const rectangles = [];
  let point;
  const context = new Proxy({
    quadraticCurveTo: (...curve) => {
      if (context.lineWidth === 0.22 * S) curves.push(curve);
    },
    arc: (...symbol) => symbols.push(symbol),
    moveTo: (x, y) => { point = [x, y]; },
    lineTo: (x, y) => {
      lines.push({ x1: point[0], y1: point[1], x2: x, y2: y, width: context.lineWidth });
      point = [x, y];
    },
    fillRect: (...box) => rectangles.push(box),
    measureText: (text) => ({ width: Array.from(text).reduce((width, letter) =>
      width + (letter.codePointAt(0) > 255 ? 2.8 : 1.8) * S, 0), actualBoundingBoxAscent: 2.5 * S, actualBoundingBoxDescent: 0.25 * S }),
    fillText: (text, x, y, limit) => labels.push({ text, x, y, limit, font: context.font, align: context.textAlign }),
  }, { get: (object, key) => object[key] ?? (() => {}) });
  return { context, curves, symbols, labels, lines, rectangles };
}

test('사본 22곡의 줄·칸과 50쪽 PNG 크기가 수정 전과 같다', { skip: !existsSync(directories) }, () => {
  const songs = copiedSongs();
  const hash = createHash('sha256');
  let count = 0;
  for (const { song } of songs) {
    const { printed, title, pageIds } = song;
    const score = sheetScore(printed, title, pageIds);
    assert.deepEqual(score.lines, song.score.lines, title);
    const dimensions = pageIds.map((id, index) => {
      const { layout, drill } = sheetPage(printed, title, index);
      const { width, height } = layout;
      const expected = [Math.ceil(width), Math.ceil(height)];
      const header = Buffer.alloc(24);
      const image = openSync(new URL('files/' + id, library), 'r');
      try {
        assert.equal(readSync(image, header), header.length);
      } finally {
        closeSync(image);
      }
      assert.equal(header.toString('ascii', 12, 16), 'IHDR');
      assert.deepEqual([header.readUInt32BE(16), header.readUInt32BE(20)], expected, title);

      const { context, labels } = pen();
      drawDrill(context, drill, layout, { marks: true });
      const lines = new Map();
      const baselines = new Map(layout.annotations.filter(({ text }) => text).flatMap(({ y }) => [[y, y], [y + 2.25 * S, y]]));
      for (const label of labels.filter(({ y, limit, align }) => baselines.has(y) && limit && align === 'left')) {
        const y = baselines.get(label.y);
        if (!lines.has(y)) lines.set(y, []);
        lines.get(y).push(label);
      }
      for (const row of lines.values()) {
        let last = 0;
        for (const { x, limit } of row.sort((a, b) => a.x - b.x)) {
          assert.ok(x >= last && x + limit <= width, title);
          last = x + limit;
        }
      }
      return expected;
    });
    count += dimensions.length;
    hash.update(JSON.stringify({ dimensions, score }));
  }
  assert.equal(songs.length, 22);
  assert.equal(count, 50);
  // Captured with the original sheetScore and sheetPage before the renderer change.
  assert.equal(hash.digest('hex'), 'a448aab254839f2a8d524dac5c13264f4be8428ca279b8382722430025bd6049');
});

const note = (extra = {}) => ({ tick: 0, dur: 96, on: ['crash', 'kick'], seen: true, ...extra });
const row = (notes, extra = {}) => ({ bars: [{ span: 1, notes, signs: [], ...extra }] });

test('크래시·킥 붙임줄을 쪽과 편집 줄 양쪽에 그리고 틈이나 다른 악기를 잇지 않는다', () => {
  const before = row([note()]);
  const after = row([note({ tie: true })]);
  const sheet = { meter: '4/4', pages: [[before, after]] };
  const snapshot = structuredClone(sheet);
  const arcs = ({ drill, layout }) => {
    const { context, curves } = pen();
    drawDrill(context, drill, layout);
    return curves;
  };
  const { layout, drill } = sheetPage(sheet, '', 0);
  const [outTop, inTop, outBottom, inBottom] = arcs({ drill, layout });
  const [first, second] = layout.rows;
  assert.equal(outTop[2], first.bars[0].right);
  assert.equal(outBottom[2], first.bars[0].right);
  assert.ok(outTop[3] < first.top && outBottom[3] > first.top + 4 * S);
  assert.equal(inTop[2], inBottom[2]);
  assert.ok(inTop[3] < second.top && inBottom[3] > second.top + 4 * S);

  const separate = { ...sheet, pages: [[before], [after]] };
  for (const index of [0, 1]) assert.equal(arcs(sheetPage(separate, '', index)).length, 2);
  for (const [previous, current, next] of [[null, before, after], [before, after, null]]) {
    const line = { ...current, title: '', meter: sheet.meter };
    const layout = layoutDrill(line, { chart: true, printed: [1], comparison: true });
    assert.equal(arcs({ drill: { ...line, ...printedTies(previous, next) }, layout }).length, 2);
  }
  const gap = row([note({ dur: 48 })]);
  const unrelated = row([note({ on: ['ride'] })]);
  for (const previous of [gap, unrelated]) {
    const bad = { ...sheet, pages: [[previous], [after]] };
    for (const index of [0, 1]) assert.equal(arcs(sheetPage(bad, '', index)).length, 0);
  }
  assert.deepEqual(sheet, snapshot);
});

test('Shine 46마디 끝과 47마디 첫 음에 크래시·킥 붙임줄을 두 개씩 그린다', { skip: !existsSync(directories) }, () => {
  const { song } = copiedSongs().find(({ song }) => song.title === 'Shine (새 악보)');
  const { drill, layout } = sheetPage(song.printed, song.title, 2);
  const { context, curves } = pen();
  drawDrill(context, drill, layout);
  const last = layout.rows[1];
  const next = layout.notes.find(({ row }) => row === 2);
  const outgoing = curves.filter(([, , endX, endY]) =>
    endX === last.bars.at(-1).right && Math.abs(endY - last.top) < 5 * S);
  const incoming = curves.filter(([, , endX, endY]) =>
    endX === next.x - 0.2 * S && Math.abs(endY - layout.rows[next.row].top) < 5 * S);
  assert.equal(outgoing.length, 2);
  assert.equal(incoming.length, 2);
});

test('세뇨·코다는 첫 음표 기둥의 왼쪽 위에 있고 긴 글자는 굵고 나란히 그린다', () => {
  const text = (tick, text) => ({ kind: 'text', tick, text, below: false });
  const first = row([note()], {
    signs: [{ kind: 'coda' }],
    marks: [text(0, '[절A,B] <HH closed>'), text(1, '하이햇을 조금씩 열어서 크레셴도를 표현합니다.')],
  });
  const second = row([note()], { signs: [{ kind: 'segno' }] });
  const { layout, drill } = sheetPage({ meter: '4/4', pages: [[first, second]] }, '', 0);
  const { context, symbols, labels } = pen();
  drawDrill(context, drill, layout);
  const [[x, y, radius]] = symbols;
  const [firstNote, secondNote] = layout.notes;
  assert.ok(x + radius < firstNote.x && y + radius < firstNote.beam);
  const segno = labels.find(({ text }) => text === 'S');
  assert.ok(segno.x < secondNote.x && segno.y < secondNote.beam);
  assert.match(segno.font, /bold/);
  const [a, b] = labels.filter(({ text }) => text.startsWith('[절') || text.startsWith('하이햇'));
  assert.ok(a.x > x);
  assert.ok(a.x + a.limit < b.x);
  for (const label of [a, b]) {
    assert.match(label.font, /bold/);
    assert.equal(parseFloat(label.font.split(' ')[1]), 2.2 * S);
  }
});

test('인쇄 악보의 글자 크기, 쉼표 폭, 첫 줄 머리말과 도돌이 간격을 그리기에만 적용한다', () => {
  const section = { kind: 'text', tick: 0, text: '[절A] <HH half-open>', below: false };
  const silence = row([], { symbol: 'rest', span: 8, marks: [section] });
  const playing = row([note({ hand: 'B' })], { signs: [{ kind: 'start' }, { kind: 'tocoda' }] });
  const sheet = { meter: '4/4', bpm: 120, pages: [[silence, playing]] };
  const { drill, layout } = sheetPage(sheet, '시험 악보', 0);
  const { context, lines, labels, rectangles } = pen();
  drawDrill(context, drill, layout);
  const [first, second] = layout.rows;
  const label = (text) => labels.find((item) => item.text === text);
  const size = (text) => Number(label(text).font.match(/([\d.]+)px/)[1]) / S;
  assert.equal(size(section.text), 2.2);
  assert.ok(label(section.text).y > layout.annotations[0].y + 2 * S);
  assert.ok(size('8') >= 2.8);
  const rest = lines.find(({ width }) => width === 0.72 * S);
  assert.ok(Math.abs((rest.x2 - rest.x1) / (first.bars[0].right - first.bars[0].left) - 0.75) < 1e-9);
  for (const hand of ['R', 'L']) assert.equal(size(hand), 1.7);
  assert.ok(Math.abs(label('L').y - label('R').y - 1.7 * S) < 1e-9);
  assert.ok(label('To Coda').y - second.top >= 7 * S);
  const clef = rectangles.filter(([, y, w, h]) => y === second.top + S && w === 0.5 * S && h === 2 * S);
  assert.equal(clef.length, 2);
  assert.ok(clef.at(-1)[0] + 0.5 * S < second.bars[0].left - 0.235 * S);
  const cropTop = Math.max(0, (first.y - 0.02) * layout.height);
  assert.ok(label(drill.title).y - 2.6 * S >= cropTop - 1e-9);
  assert.ok(label('=120').y - 2.4 * S > cropTop);
});

test('셈여림표 선은 겹치는 글자를 피하고 먼 글자의 영향을 받지 않는다', () => {
  const hairpin = { kind: 'crescendo', tick: 0, endBar: 0, endTick: 24, below: false };
  for (const [tick, shift] of [[0, 1.5], [72, 0]]) {
    const label = { kind: 'text', tick, text: '섹션(악센트)', below: false };
    const line = row([note()], { marks: [label, hairpin] });
    const { drill, layout } = sheetPage({ meter: '4/4', pages: [[line]] }, '', 0);
    const { context, lines } = pen();
    drawDrill(context, drill, layout);
    const { x, y, end } = layout.annotations[1];
    const strokes = lines.filter(({ x1, x2 }) => x1 === x && x2 === end);
    assert.equal(strokes.length, 2);
    for (const stroke of strokes) assert.equal(stroke.y1, y + shift * S);
  }
});

test('곡을 열 때 새 그림을 표시하고 저장된 곡·필기·페이지 Blob은 그대로 둔다', async (t) => {
  const drawn = new Blob(['new display'], { type: 'image/png' });
  const original = new Blob(['stored page'], { type: 'image/png' });
  const page = { id: 'page', mime: original.type, blob: original };
  const { context } = pen();
  context.scale = () => {};
  const document = { createElement: () => ({ getContext: () => context, toBlob: (resolve) => resolve(drawn) }) };
  t.mock.method(document, 'createElement');
  globalThis.document = document;
  t.after(() => { delete globalThis.document; });

  const song = { title: '시험', pageIds: ['page'], printed: { meter: '4/4', pages: [[row([note()])]] },
    notes: { page: [{ color: '#000', points: [[100, 100, 2]] }] }, loop: { a: 0, b: 2 } };
  const snapshot = structuredClone(song);
  const byId = new Map([[page.id, page]]);
  const [display] = await sheetPageImages(song, byId);
  assert.equal(display.displayBlob, drawn);
  assert.deepEqual({ ...display, displayBlob: undefined }, { ...page, displayBlob: undefined });
  assert.equal(display.blob, original);
  assert.deepEqual(await renderSheetPages(song.printed, song.title, () => 'fresh'), [{ ...page, id: 'fresh', blob: drawn }]);
  assert.deepEqual(song, snapshot);
  assert.equal(byId.get(page.id), page);
  assert.deepEqual(await sheetPageImages({ ...song, printed: undefined }, byId), [page]);
  document.createElement.mock.mockImplementation(() => { throw new Error('canvas'); });
  assert.deepEqual(await sheetPageImages(song, byId), [page]);
});
