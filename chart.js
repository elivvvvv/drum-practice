// 채보 마디의 음표와 곡 시각을 보통 곡의 악보·재생 정보로 묶는다.
import { beatsOf, METERS, readBar } from './drill.js';
import { drawDrill, layoutDrill } from './drill-score.js';
import { weakBars } from './timing.js';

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
  const pages = [];
  for (let index = 0; index < chart.pages.length; index++) {
    const { drill, layout } = chartPage(chart, index);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(layout.width);
    canvas.height = Math.ceil(layout.height);
    const context = canvas.getContext('2d');
    context.scale(canvas.width / layout.width, canvas.height / layout.height);
    drawDrill(context, drill, layout, { marks: true });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('악보 그림을 만들지 못했습니다.');
    pages.push({ id: newId(), mime: 'image/png', blob });
    canvas.width = canvas.height = 1;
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

export function chartLoopForPages(loop, previousBars, previousIds, bars, pageIds) {
  if (!loop.weak?.length) return loop;
  const byId = new Map(bars.map((bar) => [bar.id, bar]));
  const weak = weakBars(previousBars, previousIds, loop.weak).flatMap((i) => {
    const bar = byId.get(previousBars[i].id);
    if (!bar) return [];
    const { pageId, x, y, w, h } = bar;
    return [{ page: pageIds.indexOf(pageId), x: x + w / 2, y: y + h / 2 }];
  });
  return { ...loop, weak };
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
      ...song.draft && { draft: moveLines(song.draft) },
      ...song.notes && { notes: Object.fromEntries(Object.entries(song.notes).map(([id, strokes]) => [moveId(id), strokes])) },
    },
    assets: [...pages, assets.find(({ id }) => id === song.mediaId)],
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
