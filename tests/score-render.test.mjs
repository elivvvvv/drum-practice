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
  const context = new Proxy({
    quadraticCurveTo: (...curve) => {
      if (context.lineWidth === 0.22 * S) curves.push(curve);
    },
    arc: (...symbol) => symbols.push(symbol),
    measureText: (text) => ({ width: Array.from(text).reduce((width, letter) =>
      width + (letter.codePointAt(0) > 255 ? 2.8 : 1.8) * S, 0) }),
    fillText: (text, x, y, limit) => labels.push({ text, x, y, limit, font: context.font, align: context.textAlign }),
  }, { get: (object, key) => object[key] ?? (() => {}) });
  return { context, curves, symbols, labels };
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
      const baselines = new Set(layout.annotations.filter(({ text }) => text).map(({ y }) => y));
      for (const label of labels.filter(({ y, limit, align }) => baselines.has(y) && limit && align === 'left')) {
        if (!lines.has(label.y)) lines.set(label.y, []);
        lines.get(label.y).push(label);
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
    assert.ok(parseFloat(label.font.split(' ')[1]) >= 2.79 * S);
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
