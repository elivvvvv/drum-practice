// 채보 마디의 음표와 곡 시각을 보통 곡의 악보·재생 정보로 묶는다.
import { barTicks, beatsOf, cuesIn, METERS, readBar, toggleCue } from './drill.js';
import { drawDrill, layoutDrill, PRINTED_DURATIONS, printedTies } from './drill-score.js';
import { linesFromScore } from './autofill.js';
import { problemOf } from './repeats.js';
import { barForPoint, barPoint, splitBox } from './timing.js';

const ROWS_PER_PAGE = 8;
const MAX_SONG_BYTES = 4 * 1024 * 1024;

function checkSize(bundle) {
  const { song, bars } = bundle;
  const assets = bundle.assets.map(({ id, mime, blob }) => ({ id, mime, size: blob.size }));
  if (new Blob([JSON.stringify({ song, assets, bars })]).size > MAX_SONG_BYTES) {
    throw new Error('악보 정보가 너무 커서 기기 사이에 맞출 수 없습니다.');
  }
  return bundle;
}

const AT_END = new Set(['repeat', 'tocoda', 'ds', 'dc', 'fine']);
const METER_CHANGE = '박자가 바뀌는 악보는 새로 그릴 수 없습니다.';
const UNREADABLE = '읽지 못한 악보 쪽이 있습니다.';
const cleanReason = (value) => typeof value === 'string' ? value.trim().slice(0, 100) : '';

export function printedSheet(raw, pages) {
  const { lines, dropped, emptyPages, bpm, beats } = linesFromScore(raw, pages, { printed: true });
  if (raw?.meterChanged || lines.some(({ unsure }) => /(?:박자표?|박자 기호).{0,12}(?:바뀌|변경|변화|달라)/.test(unsure))) throw new Error(METER_CHANGE);
  if (dropped || emptyPages) throw new Error(UNREADABLE);
  let volta; // 앞 마디의 괄호 번호. 괄호는 줄을 넘어 이어진다.
  const rows = lines.map(({ pageId, x, y, w, h, measures, marks, unsure }) => {
    let at = 0;
    const bars = measures.map((measure, src) => {
      const { span } = measure;
      const signs = (marks ?? []).filter(({ bar }) => bar >= at && bar < at + span).map(({ kind, times }) =>
        ({ kind, ...times && { times } }));
      const ending = signs.find(({ kind }) => /^end[123]$/.test(kind))?.kind.at(-1);
      at += span;
      const { badTimes, volta: seen, ...printed } = measure;
      // 재생 순서는 end 표시만 따르므로 그린 괄호와 어긋나면 지울 수 없는 확인 표시를 남긴다.
      const check = [
        seen && (ending ? seen !== ending : seen !== volta) && '1·2번 괄호를 원본과 맞춰 보세요',
        badTimes && '반복 횟수를 원본과 맞춰 보세요',
      ].filter(Boolean).join(' · ');
      volta = seen;
      return { ...printed, ...(ending ?? seen) && { volta: ending ?? seen }, src, signs, notes: [], ...check && { check } };
    });
    return { pageId, crop: { x, y, w: Math.min(w + 0.025, 1 - x), h }, bars, unsure };
  });
  return {
    meter: METERS.includes(raw?.meter) ? raw.meter : null, bpm, beats, rows,
  };
}

// Keep batches small enough for the structured note output as well as the JPEG request.
export function sheetBatches(rows) {
  const batches = [];
  let count = 0;
  for (const row of rows) {
    if (!batches.length || batches.at(-1).length === 8 || count + row.bars.length > 24) {
      batches.push([]);
      count = 0;
    }
    batches.at(-1).push(row);
    count += row.bars.length;
  }
  return batches;
}

function numbered(items, length) {
  const byNumber = new Map();
  let mismatch = false;
  for (const item of Array.isArray(items) ? items : []) {
    const n = item?.number;
    if (!Number.isInteger(n) || n < 1 || n > length || byNumber.has(n)) {
      mismatch = true;
      if (byNumber.has(n)) byNumber.set(n, null);
    } else byNumber.set(n, item);
  }
  return { byNumber, mismatch: mismatch || byNumber.size !== length };
}

const HAT_MARKS = ['open', 'half', 'closed'];
const TEXT_MARKS = ['text', 'dynamic'];
const HAIRPINS = ['crescendo', 'decrescendo'];

export function validSheetMark(mark, total, bar, count) {
  const tickOK = (tick) => Number.isInteger(tick) && tick >= 0 && tick <= total;
  if (!mark || !tickOK(mark.tick) || typeof mark.below !== 'boolean') return false;
  if (HAT_MARKS.includes(mark.kind)) return true;
  if (TEXT_MARKS.includes(mark.kind)) return typeof mark.text === 'string' && Boolean(mark.text.trim()) && mark.text.length <= 80;
  return HAIRPINS.includes(mark.kind) && Number.isInteger(mark.endBar) &&
    mark.endBar >= bar && mark.endBar < count && tickOK(mark.endTick) &&
    (mark.endBar > bar || mark.endTick > mark.tick) &&
    typeof mark.fromPrevious === 'boolean' && typeof mark.toNext === 'boolean' &&
    (!mark.fromPrevious || (bar === 0 && mark.tick === 0)) &&
    (!mark.toNext || (mark.endBar === count - 1 && mark.endTick === total));
}

function readSheetMarks(raw, total, bar, count) {
  return Array.isArray(raw) ? raw.flatMap((item) => {
    const { kind, tick, below, text, endBar, endTick, fromPrevious, toNext } = item ?? {};
    const mark = { kind, tick, below,
      ...TEXT_MARKS.includes(kind) && { text: cleanReason(text).slice(0, 80) },
      ...HAIRPINS.includes(kind) && { endBar: Number.isInteger(endBar) ? endBar - 1 : null, endTick, fromPrevious, toNext },
    };
    return validSheetMark(mark, total, bar, count) ? [mark] : [];
  }) : [];
}

export function readSheetBatch(rows, raw, meterHint) {
  if (raw?.meterChanged || (meterHint && METERS.includes(raw?.meter) && meterHint !== raw.meter)) throw new Error(METER_CHANGE);
  const meter = meterHint ?? raw?.meter;
  if (!METERS.includes(meter)) throw new Error('박자표를 읽지 못했습니다.');
  const lines = numbered(raw?.lines, rows.length);
  return {
    meter,
    rows: rows.map((row, index) => {
      const rawLine = lines.byNumber.get(index + 1);
      const slots = numbered(rawLine?.bars, row.bars.length);
      let hasRead = false;
      const bars = row.bars.map((bar, i) => {
        const item = slots.byNumber.get(i + 1);
        const { notes, unsure } = readBar(item, meter);
        const marks = readSheetMarks(item?.marks, barTicks(meter), i, row.bars.length);
        const read = Array.isArray(item?.notes) && item.notes.length > 0;
        hasRead ||= read && (!unsure || notes.length > 0);
        const durs = new Map(read ? item.notes.filter(Boolean).map(({ tick, dur }) => [tick, dur]) : []);
        const issue = [...new Set([
          lines.mismatch && '읽은 줄 수가 맞지 않아요',
          slots.mismatch && '읽은 마디 수가 맞지 않아요',
          row.unsure, cleanReason(rawLine?.unsure), cleanReason(item?.unsure),
          Array.isArray(item?.marks) && item.marks.length !== marks.length && '인쇄 표시의 위치를 확인해 주세요',
          read ? unsure : '음표를 읽지 못했어요',
          read && item.notes.some((note) => note?.seen !== true) && '확실하지 않은 음표나 쉼표가 있어요',
          bar.symbol && notes.length && '쉼표나 반복 기호를 확인해 주세요',
        ].filter(Boolean))].join(' · ');
        // 읽는 쪽은 ø를 표시로만 알려 준다. 그 자리의 하이햇은 반열림 소리가 되게 바꾼다.
        const half = new Set(marks.filter((mark) => mark.kind === 'half' && !mark.below).map(({ tick }) => tick));
        return { ...bar, ...Array.isArray(item?.marks) && { marks }, notes: bar.symbol ? [] : notes.map((read) => {
          const note = !half.has(read.tick) ? read
            : { ...read, on: [...new Set(read.on.map((name) => (name === 'hihat' || name === 'hihat_open' ? 'hihat_half' : name)))] };
          const dur = durs.get(note.tick);
          return !unsure && PRINTED_DURATIONS.has(dur) ? { ...note, dur } : note;
        }), ...issue && { issue } };
      });
      const { unsure, ...rest } = row;
      return { ...rest, bars, hasRead };
    }),
  };
}

export function finishPrintedSheet({ bpm, beats }, meter, rows, sourceIds) {
  const pages = sourceIds.map((id) => {
    const page = rows.filter(({ pageId }) => pageId === id);
    if (!page.some(({ hasRead }) => hasRead)) throw new Error(UNREADABLE);
    return page.map(({ crop, bars }) => ({ crop, bars }));
  });
  const sheet = { sourceIds, pages, meter, bpm, beats: beats ?? beatsOf(meter) };
  return sheet;
}

export const sheetIssues = (sheet) => {
  const { pages } = sheet;
  // 반복 순서 문제는 저장할 때마다 다시 따져, 음표를 확인해도 지워지지 않는다.
  const problem = problemOf(pages.flat(1).map(({ bars }) => lineRepeats(bars)));
  let number = 1;
  return pages.flat(1).flatMap(({ bars }, line) => bars.flatMap(({ span, issue, check, signs, notes }, bar) => {
    const start = number;
    number += span;
    const reason = [check, signs?.length && problem,
      issue || (notes.some(({ seen }) => !seen) && '확실하지 않은 음표가 있어요')].filter(Boolean).join(' · ');
    return reason ? [{ number: start, span, reason, line, bar }] : [];
  }));
};

export function sheetPage(sheet, title, index) {
  const rows = sheet.pages[index];
  const drill = { title, meter: sheet.meter, bpm: sheet.bpm, bars: rows.flatMap(({ bars }) => bars), final: index === sheet.pages.length - 1,
    ...printedTies(sheet.pages[index - 1]?.at(-1), sheet.pages[index + 1]?.[0]) };
  const layout = layoutDrill(drill, { chart: true, dense: true, printed: rows.map(({ bars }) => bars.length) });
  return { drill, layout };
}

export async function renderSheetPages(sheet, title, newId) {
  return renderPages(sheet.pages.length, (index) => sheetPage(sheet, title, index), newId);
}

export async function sheetPageImages(song, byId) {
  const pages = song.pageIds.map((id) => byId.get(id));
  if (song.printed?.pages.length !== pages.length) return pages;
  const images = await renderSheetPages(song.printed, song.title, (index) => song.pageIds[index]).catch(() => []);
  // Keep the original asset bytes for any save that uses the loaded pages.
  return pages.map((page, index) => page && images[index] ? { ...page, displayBlob: images[index].blob } : page);
}

// 한 줄의 마디 수와 반복 기호. 반복 순서를 따질 때는 이것만 있으면 된다.
function lineRepeats(bars) {
  let offset = 0;
  const marks = bars.flatMap(({ span, signs = [] }) => {
    const result = signs.map((mark) => ({ ...mark, bar: offset + (AT_END.has(mark.kind) ? span - 1 : 0) }));
    offset += span;
    return result;
  });
  return { count: offset, ...marks.length && { marks } };
}

export function sheetScore(sheet, title, pageIds) {
  return { lines: pageIds.flatMap((pageId, index) => {
    const { layout } = sheetPage(sheet, title, index);
    return layout.rows.map(({ x, y, w, h, cells }, row) => {
      const { bars } = sheet.pages[index][row];
      const groups = bars.map(({ span }) => span);
      const { count, marks } = lineRepeats(bars);
      return { pageId, x, y, w, h, count, cells: cells.flatMap((cell, i) => splitBox(cell, groups[i])),
        ...groups.some((span) => span > 1) && { groups }, ...marks && { marks } };
    });
  }) };
}

export function sheetBundle({ song, pages, sources, media }) {
  const assets = [...pages, ...media ? [media] : [], ...sources];
  if (assets.some(({ blob }) => blob.size > 500 * 1024 * 1024)) {
    throw new Error('파일은 500MB까지 기기 사이에 맞출 수 있습니다.');
  }
  return checkSize({ song, assets, bars: [] });
}

// Printed rows never reflow during a note edit, so all coordinates stay in place.
export function replaceSheetPages({ song, assets, bars }, printed, pages) {
  const pageIds = pages.map(({ id }) => id);
  const moveId = (id) => chartPageId(id, song.pageIds, pageIds);
  const move = (items) => items.map((item) => ({ ...item, pageId: moveId(item.pageId) }));
  return checkSize({
    song: {
      ...song, printed, pageIds,
      ...song.score && { score: { ...song.score, lines: move(song.score.lines) } },
      ...song.draft && { draft: { ...song.draft, lines: move(song.draft.lines) } },
      ...song.notes && { notes: Object.fromEntries(Object.entries(song.notes).map(([id, strokes]) => [moveId(id), strokes])) },
    },
    assets: [...pages, ...assets.filter((asset) => asset && !song.pageIds.includes(asset.id))],
    bars: move(bars),
  });
}

export function readChart(raw) {
  if (!METERS.includes(raw?.meter) || !Array.isArray(raw.bars) || !raw.bars.length) return null;
  const { meter, bpm } = raw;
  const bars = [];
  for (const [src, bar] of raw.bars.entries()) {
    const { start, beats } = bar ?? {};
    // 못갖춘마디의 첫 박은 음원 시작보다 앞일 수 있다.
    if (!Number.isFinite(start) || start < 0 || (src && start <= bars.at(-1).start) ||
        !Array.isArray(beats) || beats.length !== beatsOf(meter) + 1 ||
        !beats.every((time, i) => Number.isFinite(time) && (!i || time > beats[i - 1]))) return null;
    bars.push({ ...readBar(bar, meter), start, beats: [...beats], src });
  }
  return { meter, bpm: Number.isFinite(bpm) && bpm > 0 ? bpm : 80, bars };
}

export function layoutChart(chart) {
  const pages = [];
  for (let first = 0; first < chart.bars.length;) {
    const sample = chart.bars.slice(first, first + ROWS_PER_PAGE * 4);
    const { per } = layoutDrill({ ...chart, bars: sample }, { chart: true });
    const count = Math.min(sample.length, ROWS_PER_PAGE * per);
    pages.push({ first, count, per, dense: true });
    first += count;
  }
  return pages;
}

export function chartPage(chart, index) {
  const { first, count, per, dense } = chart.pages[index];
  const drill = { ...chart, bars: chart.bars.slice(first, first + count) };
  return { first, drill, layout: layoutDrill(drill, { per, chart: true, dense }) };
}

export async function renderChartPages(chart, newId) {
  return renderPages(chart.pages.length, (index) => chartPage(chart, index), newId);
}

async function renderPages(count, layoutPage, newId) {
  const pages = [];
  for (let index = 0; index < count; index++) {
    const { drill, layout } = layoutPage(index);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(layout.width);
    canvas.height = Math.ceil(layout.height);
    const context = canvas.getContext('2d');
    context.scale(canvas.width / layout.width, canvas.height / layout.height);
    drawDrill(context, drill, layout, { marks: true });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      .finally(() => { canvas.width = canvas.height = 1; });
    if (!blob) throw new Error('악보 그림을 만들지 못했습니다.');
    pages.push({ id: newId(index), mime: 'image/png', blob });
  }
  return pages;
}

export function chartBundle({ id, chart, title, pages, media, duration, newId }) {
  if (!Number.isFinite(duration) || duration <= chart.bars.at(-1).start) {
    throw new Error('곡 길이와 마디 시작이 맞지 않습니다.');
  }
  const lines = [];
  const bars = [];
  for (const [index, page] of pages.entries()) {
    const { first, layout } = chartPage(chart, index);
    let at = first;
    for (const { x, y, w, h, count, cells } of layout.rows) {
      lines.push({ x, y, w, h, count, cells, pageId: page.id, start: chart.bars[at].start });
      for (const cell of cells) {
        const { start } = chart.bars[at++];
        const end = at === chart.bars.length ? duration : null;
        bars.push({ ...cell, id: newId(), songId: id, pageId: page.id, start, end, joinsNext: true });
      }
    }
  }
  const loop = { a: null, b: null, rate: 1, prepSec: 0 };
  const song = { id, title, pageIds: pages.map(({ id }) => id), mediaId: media.id, chart, score: { lines }, loop };
  return checkSize({ song, assets: [...pages, media], bars });
}

// Keep page boundaries so existing ink stays attached to the same page of music.
export function reflowChart(chart) {
  const pages = chart.pages.map((page) => {
    const bars = chart.bars.slice(page.first, page.first + page.count);
    const { per } = layoutDrill({ ...chart, bars }, { chart: true });
    return { ...page, per };
  });
  return { ...chart, pages };
}

export function chartPageId(pageId, previousIds, pageIds) {
  return pageIds[previousIds.indexOf(pageId)];
}

export function chartInkHistory(history, previousIds, pageIds) {
  return history?.flatMap((item) => {
    const pageId = chartPageId(item.pageId, previousIds, pageIds);
    return pageId === undefined ? [] : [{ ...item, pageId }];
  });
}

export function moveChartPoints(points, previousBars, previousIds, bars, pageIds) {
  const byId = new Map(bars.map((bar) => [bar.id, bar]));
  return points?.map((point) => {
    const bar = byId.get(previousBars[barForPoint(previousBars, previousIds, point)]?.id);
    if (!bar || !pageIds.includes(bar.pageId)) throw new Error('약한 마디나 메모의 위치를 옮길 수 없습니다. 악보를 다시 확인해 주세요.');
    return { ...point, ...barPoint(bar, pageIds) };
  });
}

export function chartLoopForPages(loop, previousBars, previousIds, bars, pageIds) {
  if (!loop.weak?.length) return loop;
  return { ...loop, weak: moveChartPoints(loop.weak, previousBars, previousIds, bars, pageIds) };
}

export function replaceChartPages({ song, assets, bars }, chart, pages) {
  const pageIds = pages.map(({ id }) => id);
  const moveId = (id) => chartPageId(id, song.pageIds, pageIds);
  const moveLines = (part) => ({ ...part, lines: part.lines.map((line) => ({ ...line, pageId: moveId(line.pageId) })) });
  const lines = [];
  const next = [];
  for (const [index, pageId] of pageIds.entries()) {
    const { first, layout } = chartPage(chart, index);
    let at = first;
    for (const { x, y, w, h, count, cells } of layout.rows) {
      lines.push({ x, y, w, h, count, cells, pageId, start: bars[at].start });
      for (const cell of cells) next.push({ ...bars[at++], ...cell, pageId });
    }
  }
  const reflowed = chart.pages.some(({ per }, i) => per !== song.chart.pages[i].per);
  return checkSize({
    song: {
      ...song, chart, pageIds,
      score: { ...song.score, lines },
      loop: reflowed ? chartLoopForPages(song.loop, bars, song.pageIds, next, pageIds) : song.loop,
      ...reflowed && song.barMemos && { barMemos: moveChartPoints(song.barMemos, bars, song.pageIds, next, pageIds) },
      ...song.draft && { draft: moveLines(song.draft) },
      ...song.notes && { notes: Object.fromEntries(Object.entries(song.notes).map(([id, strokes]) => [moveId(id), strokes])) },
    },
    assets: [...pages, ...assets.filter(({ id }) => id === song.mediaId)],
    bars: next,
  });
}

const ticksOf = ({ notes }) => new Map(notes.map((note) => [note.tick, note]));

const sameMarks = (left, right) => (left?.hand || '') === (right?.hand || '') &&
  Boolean(left?.flam) === Boolean(right?.flam) && Boolean(left?.accent) === Boolean(right?.accent);

// 친 자리와 악기를 비교한다. 쉼이 많다고 다른 리듬을 비슷하게 보지 않는다.
function similarity(a, b) {
  let same = 0;
  let total = 0;
  for (const tick of new Set([...a.keys(), ...b.keys()])) {
    const left = a.get(tick);
    const right = b.get(tick);
    const on = left?.on ?? [];
    const other = right?.on ?? [];
    total += 1 + new Set([...on, ...other]).size;
    if (left && right) {
      same += 1 + on.filter((name) => other.includes(name)).length;
      if (!sameMarks(left, right)) same -= 0.05;
    }
  }
  return total ? same / total : 1;
}

const comparableBars = (a, b) => a.span === b.span && a.symbol === b.symbol;
const certainBar = ({ issue, check, notes }) => !issue && !check && notes.every(({ seen }) => seen);
export function samePrintedNote(a, b) {
  return Boolean(a && b && a.tick === b.tick && (a.dur == null || b.dur == null || a.dur === b.dur) &&
    a.on.every((name) => b.on.includes(name)) && b.on.every((name) => a.on.includes(name)) &&
    sameMarks(a, b) && Boolean(a.tie) === Boolean(b.tie));
}

function comparisonBars(sheet) {
  let line = 0;
  let number = 1;
  return sheet.pages.map((rows, page) => rows.map(({ bars, crop }, row) => {
    const rowLine = line++;
    return bars.map((value, bar) => {
      const entry = { value, line: rowLine, row, bar, page, crop, number, ticks: ticksOf(value) };
      number += value.span;
      return entry;
    });
  }));
}

const sameBarSpans = (a, b) => a.length === b.length && a.every(({ value }, i) => value.span === b[i].value.span);

function matchStoredRows(current, reading) {
  const center = ({ y, h }) => y + h / 2;
  const rowsAt = (crop, rows) => rows.filter(([row]) =>
    Math.abs(center(crop) - center(row.crop)) <= Math.min(crop.h, row.crop.h) / 2);
  return reading.flatMap((bars) => {
    const { crop } = bars[0];
    const candidates = rowsAt(crop, current);
    const row = candidates[0];
    if (candidates.length !== 1 || rowsAt(row[0].crop, reading).length !== 1 || !sameBarSpans(row, bars)) {
      return bars.map(() => undefined);
    }
    return row;
  });
}

function pageSimilarity(current, reading) {
  if (current.length !== reading.length || !current.every((row, i) => sameBarSpans(row, reading[i]))) return 0;
  const bars = reading.flat();
  const scores = current.flat().flatMap((now, i) => {
    const read = bars[i];
    if (!now.ticks.size && !read.ticks.size) return [];
    return comparableBars(now.value, read.value) ? [similarity(now.ticks, read.ticks)] : [0];
  });
  return scores.length ? average(scores) : 0;
}

function matchNewPhoto(pages, reading, current) {
  const candidates = pages.flatMap((rows) => Array.from({ length: rows.length - reading.length + 1 }, (_, start) => {
    const candidate = rows.slice(start, start + reading.length);
    return { candidate, score: pageSimilarity(candidate, reading) };
  }));
  const [best, next] = candidates.sort((a, b) => b.score - a.score);
  if (best?.score >= .72) return !next || best.score - next.score >= .05 ? best.candidate.flat() : [];
  return matchPrintedPassages(current, reading.flat());
}

// On partial or reflowed photos, two audible anchors support a continuous passage.
// Empty and symbol bars can lie between anchors but cannot identify a passage.
function matchPrintedPassages(current, reading) {
  const votes = reading.map(() => new Map());
  for (let from = 0; from < reading.length - 1; from++) {
    if (!reading[from].ticks.size || !certainBar(reading[from].value)) continue;
    for (let at = 0; at < current.length - 1; at++) {
      let anchors = 0;
      let total = 0;
      for (let i = 0; i < Math.min(8, reading.length - from, current.length - at); i++) {
        const left = current[at + i];
        const right = reading[from + i];
        if (!comparableBars(left.value, right.value)) break;
        const score = similarity(left.ticks, right.ticks);
        const anchor = score >= .8 && left.ticks.size && right.ticks.size && certainBar(right.value);
        if (!i && !anchor) break;
        if (anchor) anchors++;
        total += score;
        const mean = total / (i + 1);
        if (!anchor || anchors < 2 || mean < .72) continue;
        const support = mean + .05 * anchors;
        for (let j = 0; j <= i; j++) {
          const vote = votes[from + j];
          vote.set(at + j, Math.max(support, vote.get(at + j) ?? 0));
        }
      }
    }
  }
  const positions = votes.map((vote) => {
    const [best, next] = [...vote].sort((a, b) => b[1] - a[1]);
    return best && (!next || best[1] - next[1] >= .05) ? best[0] : null;
  });
  // Discard conflicting positions instead of choosing an order for them.
  let latest = -1;
  let earliest = current.length;
  const inOrder = positions.map((at) => {
    const previous = latest;
    if (at !== null) latest = Math.max(latest, at);
    return at !== null && at > previous;
  });
  const matched = [];
  for (let i = positions.length - 1; i >= 0; i--) {
    const at = positions[i];
    if (inOrder[i] && at < earliest) matched[i] = current[at];
    if (at !== null) earliest = Math.min(earliest, at);
  }
  return matched;
}

export function comparePrintedSheets(current, reading, sourcePages) {
  const old = comparisonBars(current);
  const fresh = comparisonBars(reading);
  const whole = old.flat(2);
  const pairs = fresh.flatMap((rows, page) => {
    const bars = rows.flat();
    let matches = [];
    if (current.meter === reading.meter) {
      if (sourcePages) {
        matches = matchStoredRows(old[sourcePages[page]] ?? [], rows);
      } else {
        matches = matchNewPhoto(old, rows, whole);
      }
    }
    return bars.map((read, i) => ({ read, now: matches[i] }));
  });
  const counts = new Map();
  for (const { now } of pairs) if (now) counts.set(now, (counts.get(now) ?? 0) + 1);
  let skipped = 0;
  const skippedRows = new Map();
  const changes = [];
  for (const { now, read } of pairs) {
    if (!now || counts.get(now) !== 1 || !comparableBars(now.value, read.value) || !certainBar(read.value)) {
      skipped++;
      if (sourcePages) {
        const page = sourcePages[read.page];
        skippedRows.set(`${page}:${read.row}`, { page, row: read.row });
      }
    } else if (!now.value.symbol && (now.value.notes.length !== read.value.notes.length ||
        now.value.notes.some((note, i) => !samePrintedNote(note, read.value.notes[i])))) {
      changes.push({ line: now.line, bar: now.bar, number: now.number, page: read.page, crop: read.crop, read: read.value });
    }
  }
  return { changes: changes.sort((a, b) => a.number - b.number), skipped, skippedRows: [...skippedRows.values()] };
}

export function usePrintedReading(drill, { bar, read }) {
  const { issue, ...current } = drill.bars[bar];
  // 다시 읽어 사라진 음표의 뮤트는 끈다. 처음부터 쉼표 위에 있던 뮤트는 그대로 둔다.
  const now = new Set(read.notes.map(({ tick }) => tick));
  const next = current.notes.filter(({ tick }) => !now.has(tick)).reduce((bar, { tick }) =>
    (cuesIn(bar, 'M', tick, tick + 1).length ? toggleCue({ bars: [bar] }, 0, 'M', tick, tick + 1).bars[0] : bar), current);
  return { ...drill, bars: drill.bars.with(bar, { ...next, notes: read.notes }) };
}

const PHOTO_ROW = 4;
const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

// 연속한 사진 줄을 최대 네 줄까지 함께 본다. 한 줄 안의 틀린 마디는
// 남은 마디로, 틀린 줄은 양옆의 맞는 줄로 위치를 정한다.
export function matchChart(chart, bars) {
  const target = bars.map(ticksOf);
  const source = chart.bars.map(ticksOf);
  const notation = bars.map(({ notes }) => JSON.stringify(notes));
  const rows = Array.from({ length: Math.ceil(target.length / PHOTO_ROW) }, (_, row) => {
    const first = row * PHOTO_ROW;
    const notes = target.slice(first, first + PHOTO_ROW);
    const scores = source.slice(0, source.length - notes.length + 1).map((_, at) =>
      notes.map((bar, i) => bar.size ? similarity(bar, source[at + i]) : 0));
    return { first, count: notes.length, scores };
  });
  const matches = [];
  const occupied = new Map();
  const samePassage = (a, b, count) => {
    const scores = source.slice(a, a + count).map((bar, i) => {
      const other = source[b + i];
      for (const tick of new Set([...bar.keys(), ...other.keys()])) {
        if (!sameMarks(bar.get(tick), other.get(tick))) return 0;
      }
      return similarity(bar, other);
    });
    return average(scores) >= 0.91 && scores.every((score) => score >= 0.82);
  };
  const canPlace = (positions, first, offset, count) => {
    for (let i = 0; i < count; i++) {
      const previous = positions.get(first + i);
      if (previous !== undefined && notation[previous] !== notation[offset + i]) return false;
    }
    return true;
  };

  const find = (group) => {
    const offset = group[0].first;
    const count = group.at(-1).first + group.at(-1).count - offset;
    if (target.slice(offset, offset + count).reduce((sum, ticks) => sum + ticks.size, 0) < 2) return;
    const candidates = [];
    for (let first = 0; first <= source.length - count; first++) {
      if (chart.bars.slice(first, first + count).every(({ manual }) => manual)) continue;
      const rowScores = group.map(({ first: at, scores }) => scores[first + at - offset]);
      const means = rowScores.map(average);
      const score = average(rowScores.flat());
      if (group.length === 1) {
        if (score < 0.76 || rowScores[0].filter((value) => value >= 0.55).length < Math.ceil(count * 0.75)) continue;
      } else {
        const anchors = means.filter((value) => value >= 0.76);
        const supported = means.every((value, i) => value >= 0.68 ||
          (value >= 0.55 && rowScores[i].filter((bar) => bar >= 0.72).length >= 2 && (means[i - 1] >= 0.76 || means[i + 1] >= 0.76)) ||
          (means[i - 1] >= 0.76 && means[i + 1] >= 0.76));
        if (anchors.length < 2 || !supported || (score < 0.73 && average(anchors) < 0.85)) continue;
      }
      candidates.push({ first, score });
    }
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if (!best) return;
    const margin = group.length > 1 ? 0.012 : 0.04;
    const safe = new Map();
    const accepted = [];
    for (const item of candidates) {
      const difference = best.score - item.score;
      if (difference > 0.075) break;
      const repeat = item === best || samePassage(best.first, item.first, count);
      const compatible = canPlace(occupied, item.first, offset, count) && canPlace(safe, item.first, offset, count);
      // 겹치는 구간에 서로 다른 음표를 넣게 되면 자동 배치를 보류한다.
      if (!repeat || !compatible) {
        if (difference < margin) return;
        continue;
      }
      for (let i = 0; i < count; i++) safe.set(item.first + i, offset + i);
      accepted.push(item.first);
    }
    for (const [at, photo] of safe) occupied.set(at, photo);
    for (const first of accepted) matches.push({ first, offset, count });
  };

  const placed = new Set();
  for (let length = Math.min(4, rows.length); length >= 1; length--) {
    for (let row = 0; row <= rows.length - length; row++) {
      const group = rows.slice(row, row + length);
      if (group.every(({ first }) => placed.has(first))) continue;
      const previous = matches.length;
      find(group);
      if (matches.length > previous) group.forEach(({ first }) => placed.add(first));
    }
  }
  return matches.sort((a, b) => a.first - b.first);
}

export function applyChartFix(chart, raw, start) {
  const empty = { chart, changed: [], changes: [], placed: false, remaining: 0 };
  if (raw?.meter !== chart.meter || !Array.isArray(raw.bars) || !raw.bars.length) return empty;
  const bars = raw.bars.map((bar) => readBar(bar, chart.meter));
  if (bars.some(({ unsure }) => unsure)) return empty;
  const result = { ...empty, remaining: bars.length };
  const manual = start !== undefined;
  if (manual && (!Number.isInteger(start) || start < 0 || start + bars.length > chart.bars.length)) return result;
  const matches = manual ? [{ first: start, offset: 0, count: bars.length }] : matchChart(chart, bars);
  const next = [...chart.bars];
  const changes = [];
  const placed = new Set();
  for (const { first, offset, count } of matches) {
    for (let i = 0; i < count; i++) {
      const at = first + i;
      if (!manual && next[at].manual) continue;
      placed.add(offset + i);
      const { notes } = bars[offset + i];
      if (JSON.stringify(next[at].notes) === JSON.stringify(notes)) continue;
      const { unsure, ...old } = next[at];
      next[at] = { ...old, notes };
      changes.push({ at, before: chart.bars[at], after: next[at] });
    }
  }
  return {
    chart: changes.length ? { ...chart, bars: next } : chart,
    changed: changes.map(({ at }) => at + 1).sort((a, b) => a - b),
    changes,
    placed: matches.length > 0,
    remaining: bars.length - placed.size,
  };
}

export function undoChartFix(chart, changes) {
  const bars = [...chart.bars];
  for (const { at, before, after } of changes) {
    const current = bars[at];
    if (current === after) {
      bars[at] = before;
      continue;
    }
    const old = ticksOf(before);
    const fixed = ticksOf(after);
    // 사진으로 바꾼 음표가 하나도 안 남았으면 그 마디는 통째로 다시 쓴 것이라 그대로 둔다.
    if (after.notes.length && !after.notes.some((note) => current.notes.includes(note))) continue;
    const now = ticksOf(current);
    for (const tick of new Set([...old.keys(), ...fixed.keys()])) {
      if (now.get(tick) !== fixed.get(tick)) continue;
      if (old.has(tick)) now.set(tick, old.get(tick));
      else now.delete(tick);
    }
    bars[at] = { ...current, notes: [...now.values()].sort((a, b) => a.tick - b.tick) };
  }
  return { ...chart, bars };
}

function openChartWork() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('drum-practice-chart-work', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('source');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// 보내는 중인 원곡은 곡 저장소와 동기화에 넣지 않는다.
export async function chartSource(id, value) {
  const db = await openChartWork();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('source', value === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('source');
      const request = value === undefined ? store.get(id) : value === null ? store.delete(id) : store.put(value, id);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? request.error);
    });
  } finally {
    db.close();
  }
}
