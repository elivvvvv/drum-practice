// 드릴(짧은 연습 패턴)의 음표를 다루는 순수 함수. 4분음표 한 박이 24틱이다.
import { soundSide } from './exercises.js';
import { buildBars, endSec, timeLines } from './timing.js';

export const METERS = ['2/4', '3/4', '4/4', '5/4', '6/8', '9/8', '12/8'];
export const INSTRUMENTS = ['kick', 'snare', 'rim', 'hihat', 'hihat_open', 'hihat_half', 'hihat_pedal', 'ride', 'crash', 'tom1', 'tom2', 'floor'];
export const HANDS = ['R', 'L', 'B', ''];
export const MAX_DRILLS = 16;
export const MAX_BARS = 8;
export const LEAD = 0.25; // 만든 음원의 첫 박 앞 빈 시간(초)

export const barTicks = (meter) => {
  const [n, d] = meter.split('/').map(Number);
  return 96 * n / d;
};
// 빠르기를 세는 한 박. x/8은 점4분음표다.
export const beatTicks = (meter) => (meter.endsWith('/8') ? 36 : 24);
export const beatsOf = (meter) => barTicks(meter) / beatTicks(meter);

export const undoDrillEdit = (drill, previous) => ({ ...previous, title: drill.title, bpm: drill.bpm });

// 두 손 표시를 합친다. R과 L이 만나면 양손(B)이다.
const bothHands = (a, b) => (!a || a === b ? b : !b ? a : 'B');
const merge = (a, b) => ({
  tick: a.tick, on: [...new Set([...a.on, ...b.on])], hand: bothHands(a.hand, b.hand),
  accent: a.accent || b.accent, flam: a.flam || b.flam, seen: a.seen && b.seen, ...a.tie && b.tie && { tie: true },
});

const UNSURE = '박자가 맞지 않아 짐작했어요';

export function readBar(raw, meter) {
  const total = barTicks(meter);
  const beat = beatTicks(meter);
  let bad = false;
  const notes = [];
  // 두 줄 악보를 그대로 옮기면 같은 틱이 둘 올 수 있어, 길이를 보기 전에 합친다.
  const chain = new Map();
  for (const item of Array.isArray(raw?.notes) ? raw.notes : []) {
    const { tick, dur } = item ?? {};
    if (!Number.isInteger(tick) || tick < 0 || tick >= total) { bad = true; continue; }
    chain.set(tick, Math.min(chain.get(tick) ?? Infinity, Number.isInteger(dur) && dur > 0 ? dur : 0));
    const named = Array.isArray(item.on) ? item.on : [];
    const on = [...new Set(named.filter((name) => INSTRUMENTS.includes(name)))];
    if (on.length !== new Set(named).size) bad = true;
    if (on.length) {
      // 영상 응답에 표시가 없으면 그 음표에 물음표를 붙이지 않는다.
      notes.push({ tick, on, hand: HANDS.includes(item.hand) ? item.hand : '', accent: item.accent === true, flam: item.flam === true, seen: item.seen !== false,
        ...item.tie === true && { tie: true } }); // 붙임줄: 앞 음에서 이어져 다시 치지 않는다.
    }
  }
  let at = 0;
  for (const [tick, dur] of [...chain].sort((a, b) => a[0] - b[0])) {
    if (tick !== at || !dur) bad = true;
    at = tick + dur;
  }
  if (at !== total) bad = true;

  const merged = new Map();
  for (let start = 0; start < total; start += beat) {
    const inside = notes.filter(({ tick }) => tick >= start && tick < start + beat);
    const binary = inside.every(({ tick }) => (tick - start) % 3 === 0);
    const triplet = beat === 24 && inside.every(({ tick }) => (tick - start) % 2 === 0);
    for (let note of inside) {
      if (!binary && !triplet) {
        const tick = Math.min(start + beat - 3, start + Math.round((note.tick - start) / 3) * 3);
        note = { ...note, tick, seen: false };
      }
      merged.set(note.tick, merged.has(note.tick) ? merge(merged.get(note.tick), note) : note);
    }
  }
  const list = [...merged.values()].sort((a, b) => a.tick - b.tick);
  return { notes: bad ? list.map((note) => ({ ...note, seen: false })) : list, ...bad && { unsure: UNSURE } };
}

// AI가 돌려준 것은 여기서만 검사한다.
export function readDrills(raw) {
  const drills = [];
  let dropped = 0;
  for (const item of Array.isArray(raw?.drills) ? raw.drills : []) {
    const reasons = [String(item?.unsure ?? '').trim().slice(0, 120)];
    const meter = METERS.includes(item?.meter) ? item.meter : '4/4';
    if (meter !== item?.meter) reasons.push('박자표를 못 읽었어요');
    let bars = (Array.isArray(item?.bars) ? item.bars : []).slice(0, MAX_BARS).map((bar, src) => ({ ...readBar(bar, meter), src }));
    if (!bars.some(({ notes }) => notes.length) || drills.length >= MAX_DRILLS) {
      dropped++;
      continue;
    }
    let bpm = item.bpm;
    if (!Number.isInteger(bpm) || bpm < 30 || bpm > 300) {
      bpm = 80;
      reasons.push('빠르기를 못 읽었어요');
    }
    reasons.push(...new Set(bars.map((bar) => bar.unsure).filter(Boolean)));
    // 한두 마디짜리는 한 줄이 차게 되풀이한다. src가 같은 마디는 함께 고쳐진다.
    if (bars.length <= 2) bars = Array.from({ length: 4 }, (_, i) => bars[i % bars.length]);
    const title = String(item.title ?? '').trim().slice(0, 40) || `연습 ${drills.length + 1}`;
    drills.push({ title, bpm, meter, unsure: reasons.filter(Boolean).join(' · '), bars });
  }
  return { drills, dropped };
}

const change = (drill, bar, edit) => {
  const { src } = drill.bars[bar];
  return { ...drill, bars: drill.bars.map((item) => (item.src === src ? { ...item, notes: edit(item.notes), ...drill.pages && { manual: true } } : item)) };
};

// 손으로 치는 하이햇은 닫힘·열림·하프오픈 중 하나다. 새로 넣은 것이 앞의 것을 밀어낸다.
export const HATS = ['hihat', 'hihat_open', 'hihat_half'];
const isHatMark = ({ kind }) => ['open', 'half', 'closed'].includes(kind);

// 뮤트(M)와 브레이크는 악보에서 읽은 것과 같은 글자 표시다. 직접 넣은 것은 added, 읽은 것을 끈 것은 hidden으로 남긴다.
// 줄 간격은 인쇄된 표시로 정해지므로, 둘 다 있어야 저장한 쪽의 줄과 필기가 밀리지 않는다.
const CUES = { M: /^M$/, Break: /^↓?\s*break$/i };
export const isCue = (mark, name) => mark.kind === 'text' && CUES[name].test(mark.text?.trim() ?? '');
export const cuesIn = (bar, name, from = 0, to = Infinity) =>
  (bar.marks ?? []).filter((mark) => !mark.hidden && isCue(mark, name) && mark.tick >= from && mark.tick < to);
const dropCues = (marks, found) => marks.flatMap((mark) => !found.includes(mark) ? [mark] : mark.added ? [] : [{ ...mark, hidden: true }]);
const addCue = (marks, name, tick, to = tick + 1) => {
  const old = marks.find((mark) => mark.hidden && mark.tick >= tick && mark.tick < to && isCue(mark, name));
  if (!old) return [...marks, { kind: 'text', text: name, tick, below: false, added: true }];
  const { hidden, ...shown } = old;
  return marks.map((mark) => (mark === old ? shown : mark));
};
export function toggleCue(drill, bar, name, from = 0, to = Infinity) {
  const { src } = drill.bars[bar];
  return { ...drill, bars: drill.bars.map((item) => {
    if (item.src !== src) return item;
    const found = cuesIn(item, name, from, to);
    const marks = found.length ? dropCues(item.marks, found) : addCue(item.marks ?? [], name, from, to);
    return { ...item, marks };
  }), ...drill.pages && { manual: true } };
}
export function setNote(drill, bar, tick, patch) {
  const before = drill.bars[bar].notes.find((note) => note.tick === tick)?.on ?? [];
  const added = patch.on?.findLast((name) => HATS.includes(name) && !before.includes(name));
  const on = added ? patch.on.filter((name) => name === added || !HATS.includes(name)) : patch.on;
  const next = change(drill, bar, (notes) => {
    if (on?.length && !notes.some((note) => note.tick === tick)) {
      return [...notes, { tick, hand: '', accent: false, flam: false, ...patch, on, seen: true }].sort((a, b) => a.tick - b.tick);
    }
    return notes.map((note) => note.tick === tick ? { ...note, seen: true, ...patch, ...on && { on } } : note);
  });
  if (!on || HATS.every((name) => on.includes(name) === before.includes(name))) return next;
  // 그 자리에 인쇄에서 읽은 o·ø·+ 표시가 남으면 고친 음표 대신 그 표시가 보인다.
  const { src } = drill.bars[bar];
  return { ...next, bars: next.bars.map((item) => item.src === src && item.marks
    ? { ...item, marks: item.marks.filter((mark) => mark.tick !== tick || !isHatMark(mark)) }
    : item) };
}
// 뺀 음표의 뮤트는 함께 끈다. 남으면 보이지 않는 음표 대신 앞에서 울리던 심벌을 끊는다.
export function removeNote(drill, bar, tick) {
  const next = change(drill, bar, (notes) => notes.filter((note) => note.tick !== tick));
  const { src } = drill.bars[bar];
  return { ...next, bars: next.bars.map((item) => item.src === src && item.marks
    ? { ...item, marks: dropCues(item.marks, cuesIn(item, 'M', tick, tick + 1)) }
    : item) };
}

// 마디의 자리와 기호는 두고 음표만 바꾼다. source가 없으면 음표를 비운다.
export function replaceBarNotes(drill, bar, source, from) {
  const regular = (item) => item && !item.symbol && (item.span ?? 1) === 1;
  const target = drill.bars[bar];
  const original = source?.bars[from];
  if (!regular(target) || (source && (!regular(original) || source.meter !== drill.meter))) return drill;
  const linked = drill.bars.filter(({ src }) => src === target.src);
  if (!linked.every(regular) || (source ? source === drill && original.src === target.src : linked.every((item) => !item.notes.length && !cuesIn(item, 'M').length))) return drill;
  const next = change(drill, bar, () => (original?.notes ?? []).map((note, i) => ({
    ...note, on: [...note.on], ...!i && note.tie && { tie: undefined },
  })));
  // 하이햇 o·ø·+ 와 뮤트 표시는 음표를 따라간다. 받는 마디에 옛 표시가 남으면 복사한 소리와 어긋난다.
  const hats = (original?.marks ?? []).filter(isHatMark);
  const mutes = original ? cuesIn(original, 'M') : [];
  return { ...next, bars: next.bars.map((item) => {
    if (item.src !== target.src || !(item.marks || hats.length || mutes.length)) return item;
    const kept = dropCues(item.marks ?? [], cuesIn(item, 'M')).filter((mark) => !isHatMark(mark));
    return { ...item, marks: [...mutes.reduce((marks, { tick }) => addCue(marks, 'M', tick), kept), ...hats] };
  }) };
}

// 쉼만 있는 박도 다시 나눌 수 있게 틱으로 박을 고른다. x/8의 점4분음표는 8로 나눠지지 않는다.
export const SPLITS = [1, 2, 3, 4, 6, 8];
export function splitBeat(drill, bar, tick, n) {
  const beat = beatTicks(drill.meter);
  if (!SPLITS.includes(n) || beat % n) return drill;
  const start = tick - tick % beat;
  return change(drill, bar, (notes) => [
    ...notes.filter((note) => note.tick < start || note.tick >= start + beat),
    ...Array.from({ length: n }, (_, i) => start + i * beat / n).map((at) => notes.find((note) => note.tick === at) ??
      { tick: at, on: ['snare'], hand: '', accent: false, flam: false, seen: true }),
  ].sort((a, b) => a.tick - b.tick));
}

export const dropBar = (drill, bar) => (drill.bars.length > 1 ? { ...drill, bars: drill.bars.filter((_, i) => i !== bar) } : drill);

// 드릴 하나를 보통의 곡 기록으로 만든다. layout.rows는 drill-score.js가 만든 줄 상자다.
export function drillBundle({ drill, page, media, duration, layout, newId }) {
  const songId = newId();
  const tempo = { bpm: drill.bpm, beats: beatsOf(drill.meter) };
  const lines = timeLines(layout.rows.map(({ x, y, w, h, count, cells }) => ({ pageId: page.id, x, y, w, h, count, cells })), LEAD, tempo);
  const bars = buildBars(lines, duration, songId, newId);
  const loop = { a: bars[0].start, b: endSec(bars, bars.length - 1, duration), rate: 1, prepSec: 0 };
  const song = { id: songId, title: drill.title.trim() || '드릴', pageIds: [page.id], mediaId: media.id, tempo, score: { lines }, loop, exercise: soundSide(drill) };
  return { song, assets: [page, media], bars };
}

// 음표 확인과 반복 구조의 경고는 독립적으로 남긴다.
export function reviewBars(list) {
  let number = 1;
  return list.flatMap(({ bars }, line) => bars.flatMap(({ issue, notes, span }, bar) => {
    const reason = issue || (notes.some(({ seen }) => !seen) && '확실하지 않은 음표가 있어요');
    const at = { line, bar, number, span, reason };
    number += span;
    return reason ? [at] : [];
  }));
}

export function confirmBars(list, selected) {
  const requested = new Set(selected.map(({ line, bar }) => `${line}:${bar}`));
  const issues = reviewBars(list);
  const confirmed = issues.filter(({ line, bar }) => requested.has(`${line}:${bar}`));
  const last = confirmed.at(-1)?.number ?? Infinity;
  const remaining = issues.filter(({ line, bar }) => !requested.has(`${line}:${bar}`));
  const changed = new Map();
  for (const { line, bar } of confirmed) {
    const row = changed.get(line) ?? { ...list[line], bars: [...list[line].bars] };
    const { issue, notes, ...rest } = row.bars[bar];
    row.bars[bar] = { ...rest, notes: notes.map((note) => ({ ...note, seen: true })) };
    changed.set(line, row);
  }
  return { changed, next: remaining.find(({ number }) => number > last) ?? remaining[0] };
}
