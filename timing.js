export function endOf(bars, index, duration) {
  const bar = bars[index];
  if (!bar || !Number.isFinite(duration)) return null;

  const ordered = bars.every(({ start }, i) =>
    Number.isFinite(start) && start >= 0 && (i === 0 || start > bars[i - 1].start)
  );
  if (!ordered) return null;

  const next = bars[index + 1];
  const previous = bars[index - 1];
  let sec;
  let source;

  if (bar.end != null) {
    sec = bar.end;
    source = 'explicit';
  } else if (!bar.joinsNext) {
    return null;
  } else if (next) {
    sec = next.start;
    source = 'next';
  } else if (previous?.joinsNext) {
    sec = bar.start + (bar.start - previous.start);
    source = 'estimated';
  } else {
    return null;
  }

  sec = Math.min(sec, duration);
  return sec > bar.start ? { sec, source } : null;
}

// 끝을 알 수 없는 옛 마디도 연습할 수 있게 다음 마디나 곡 끝까지로 본다.
export function endSec(bars, index, duration) {
  return endOf(bars, index, duration)?.sec ?? bars[index + 1]?.start ?? duration;
}

export const beatSnapFraction = 0.03;

// 들어가기 전에 칠 한 마디. from에서 재생을 누르면 어디서(from), 얼마 동안(length), 언제(times) 치는지 곡 시각으로 준다.
// 마디 가운데면 그 마디 처음부터 들어간다. 전주에서는 박이 이어지게 다음 박까지 남은 만큼 짧게 센다.
export function countIn(bars, beats, from, duration, tempo = null) {
  const at = bars.findLastIndex(({ start }) => start <= from + 0.02);
  const { start } = bars[Math.max(0, at)];
  const length = endSec(bars, Math.max(0, at), duration) - start;
  // 못갖춘마디는 다음 마디의 박으로 세고, 그 마디 첫 박에 맞게 들어간다.
  const whole = at === 0 && tempo && bars[1] ? endSec(bars, 1, duration) - bars[1].start : length;
  const step = Math.max(length, whole) / beats;
  if (!(step > 0)) return null;
  if (at === 0 && start === 0 && length < whole - 1e-6) {
    let left = length % step;
    if (left < 0.02 || step - left < Math.max(0.02, step * beatSnapFraction)) left = 0;
    // 마지막 예비 박은 예약 구간이 끝나기 1ms보다 앞에 있어야 한다.
    const leadLength = Math.max(step * beats - left, step * (beats - 1) + 0.002);
    return { from: from < start + length ? start : from, length: leadLength,
      times: Array.from({ length: beats }, (_, i) => i * step) };
  }
  let left = at < 0 ? (start - from) % step : 0;
  if (step - left < 0.02) left = 0;
  return { from: at >= 0 && from < start + step * beats ? start : from, length: step * beats - left,
    times: Array.from({ length: beats }, (_, i) => i * step) };
}

export function requiredCountIn(bars, from, duration, tempo) {
  if (!bars.length) return null;
  const beats = tempo?.beats ?? 4;
  const lead = countIn(bars, beats, from, duration, tempo);
  if (lead && validCountIn(lead) && lead.times.length === beats) return lead;
  const length = 60 * beats / tempo?.bpm;
  return Number.isFinite(length) && length > 0 && Number.isFinite(from)
    ? { from, length, times: Array.from({ length: beats }, (_, i) => i * length / beats) }
    : null;
}

export function validCountIn(lead) {
  return lead && Number.isFinite(lead.from) && lead.from >= 0 && Number.isFinite(lead.length) && lead.length > 0 &&
    Array.isArray(lead.times) && lead.times.length > 0 && lead.times.every((time, i, times) =>
      Number.isFinite(time) && time >= 0 && time < lead.length - 0.001 && (!i || time > times[i - 1]));
}

export function rampBarRange(index, range, hasTime) {
  const base = range && index >= range.first && index <= range.last ? range : { first: index, last: index };
  const { first, last } = base;
  return { base, bars: { first: hasTime(first - 1) ? first - 1 : first, last } };
}

export function barsForRange(bars, a, b, duration) {
  const same = (x, y) => Math.abs(x - y) < 1e-6;
  const first = bars.findIndex(({ start }) => same(start, a));
  if (first < 0) return null;
  const last = bars.findLastIndex(({ start }, i) => i >= first && start < b && same(endSec(bars, i, duration), b));
  return last < 0 ? null : { first, last };
}

export function pageForTime(bars, pageIds, time, slack = 0) {
  const index = Math.max(0, bars.findLastIndex(({ start }) => start <= time + slack));
  return pageIds.indexOf(bars[index].pageId);
}

export const barPoint = ({ pageId, x, y, w, h }, pageIds) => ({ page: pageIds.indexOf(pageId), x: x + w / 2, y: y + h / 2 });

export function barForPoint(bars, pageIds, { page, x, y }) {
  const pageId = pageIds[page];
  if (pageId === undefined) return -1;
  let nearest = -1;
  let distance = Infinity;
  for (const [i, bar] of bars.entries()) {
    if (bar.pageId !== pageId || x < bar.x || x > bar.x + bar.w || y < bar.y || y > bar.y + bar.h) continue;
    const squared = (x - (bar.x + bar.w / 2)) ** 2 + (y - (bar.y + bar.h / 2)) ** 2;
    if (squared < distance) {
      nearest = i;
      distance = squared;
    }
  }
  return nearest;
}

export function weakBars(bars, pageIds, points) {
  const indices = new Set(points.map((point) => barForPoint(bars, pageIds, point)).filter((i) => i >= 0));
  return [...indices].sort((a, b) => a - b);
}

export function weakSections(indices) {
  const sections = [];
  for (const index of indices) {
    const last = sections.at(-1);
    if (last && index === last.last + 1) last.last = index;
    else sections.push({ first: index, last: index });
  }
  return sections;
}

export function splitBox({ x, y, w, h }, count) {
  return Array.from({ length: count }, (_, i) => ({ x: x + (w * i) / count, y, w: w / count, h }));
}

// 연주 순서대로 이어진 마디를 줄로 묶는다. 저장된 마디는 바꾸지 않는다.
// 반복 기호로 펼친 곡은 줄마다 마디가 몇 개인지(counts) 이미 안다.
export function linesOf(bars, duration, counts) {
  const rows = [];
  let taken = 0;
  for (const count of counts ?? []) {
    rows.push(bars.slice(taken, taken + count).map((bar, i) => ({ bar, index: taken + i })));
    taken += count;
  }
  for (const [index, bar] of counts ? [] : bars.entries()) {
    const row = rows.at(-1);
    const last = row?.at(-1).bar;
    const joins = last && last.pageId === bar.pageId && bar.x > last.x &&
      Math.abs(last.y + last.h / 2 - bar.y - bar.h / 2) < Math.max(last.h, bar.h) * 0.6;
    if (joins) row.push({ bar, index });
    else rows.push([{ bar, index }]);
  }
  return rows.map((row) => {
    const items = row.map(({ bar }) => bar);
    const x = Math.min(...items.map((bar) => bar.x));
    const y = Math.min(...items.map((bar) => bar.y));
    return {
      pageId: items[0].pageId, x, y,
      w: Math.max(...items.map((bar) => bar.x + bar.w)) - x,
      h: Math.max(...items.map((bar) => bar.y + bar.h)) - y,
      count: items.length, start: items[0].start,
      end: endSec(bars, row.at(-1).index, duration), first: row[0].index, bars: items,
    };
  });
}

function barLength(lines) {
  const count = lines.slice(0, -1).reduce((sum, line) => sum + line.count, 0);
  return count ? (lines.at(-1).start - lines[0].start) / count : Infinity;
}

export function nextUntimedLine(lines, from = 0) {
  return lines.findIndex(({ start }, index) => index >= from && start === null);
}

export function measuredBpm(lines, beats, from = 0) {
  const next = nextUntimedLine(lines, from);
  const known = lines.slice(from, next < 0 ? lines.length : next);
  if (known.length < 2) return null;
  const bpm = 60 * beats / barLength(known);
  if (!Number.isFinite(bpm) || bpm <= 0) return null;
  const span = known.at(-1).start - known[0].start;
  const nearest = Math.round(bpm);
  return nearest > 0 && Math.abs(bpm - nearest) <= Math.min(0.5, bpm * 0.08 / span) ? nearest : bpm;
}

export function medianBpm(lines, beats) {
  const lengths = lines.slice(0, -1).map(({ count, start }, i) => ({ count, length: (lines[i + 1].start - start) / count }));
  let middle = lengths.reduce((sum, { count }) => sum + count, 0) / 2;
  for (const { count, length } of lengths.sort((a, b) => a.length - b.length)) {
    middle -= count;
    if (middle <= 0) return 60 * beats / length;
  }
  return null;
}

export function originalBpm(tempo, lines) {
  const bpm = tempo?.bpm ?? (lines.every(({ start }) => Number.isFinite(start)) ? medianBpm(lines, 4) : null);
  return Number.isFinite(bpm) && bpm > 0 ? bpm : null;
}

export function rateForSpeed(value, bpm) {
  return bpm !== null && value === Math.round(bpm) ? 1
    : Math.min(1.5, Math.max(0.25, value / (bpm ?? 100)));
}

// 화면에 보이는 정수를 10단위로 올리거나 내린다.
export function stepTen(value, by, min, max) {
  return by < 0 ? Math.max(min, (Math.ceil(value / 10) - 1) * 10) : Math.min(max, (Math.floor(value / 10) + 1) * 10);
}

// 처음 친 줄에서 거꾸로 채운다. 시간이 모자라면 앞 줄을 0초부터 마디 수에 맞춰 나눈다.
export function fillBefore(lines, from, step) {
  const filled = lines.slice(0, from);
  for (let right = from; right > 0;) {
    let left = right - 1;
    let count = 0;
    while (left >= 0 && lines[left].start === null) count += lines[left--].count;
    if (count) {
      const end = lines[right].start;
      const previous = lines[left];
      const available = end - (previous?.start ?? 0);
      const fit = available / (count + (previous?.count ?? 0));
      const barSec = Math.min(step, fit);
      let start = step < fit ? Math.max(0, end - count * step) : previous ? previous.start + previous.count * fit : 0;
      for (let i = left + 1; i < right; i++) {
        filled[i] = { ...lines[i], start };
        start += lines[i].count * barSec;
      }
    }
    right = left;
  }
  return filled;
}

// 친 줄에서 잰 한 마디 길이로 빈 앞뒤 줄을 채운다.
export function fillStarts(lines, duration, beats, from = 0) {
  const next = nextUntimedLine(lines, from);
  if (next >= 0 && lines.slice(next).some(({ start }) => start !== null)) return lines;
  const missingBefore = lines.slice(0, from).some(({ start }) => start === null);
  if (next < 0 && !missingBefore) return lines;
  const bpm = measuredBpm(lines, beats, from);
  if (bpm === null) return lines;
  const barSec = 60 * beats / bpm;
  const knownEnd = next < 0 ? lines.length : next;
  const filled = missingBefore
    ? [...fillBefore(lines, from, barSec), ...lines.slice(from, knownEnd)]
    : lines.slice(0, knownEnd);
  if (next < 0) return filled;
  const left = lines.slice(next - 1).reduce((sum, line) => sum + line.count, 0);
  const step = Math.min(barSec, (duration - filled.at(-1).start) / left);
  for (const line of lines.slice(next)) {
    const previous = filled.at(-1);
    filled.push({ ...line, start: previous.start + step * previous.count });
  }
  return filled;
}

// 못갖춘마디로 시작하는 곡은 첫 마디의 앞이 잘려 첫 박이 0초보다 앞에 있다. 한 박은 남긴다.
export const lowestFirst = ({ bpm, beats }) => -((beats - 1) * 60) / bpm;

// 저장된 시각에는 잘린 앞이 없으므로 다음 자리에서 거꾸로 구한다. 자리는 마디나 줄이다.
// count는 마디로 받을 때 첫 줄의 마디 수다. 첫 줄만 옮겼으면 마디 길이가 BPM과 달라 둘째, 셋째 마디에서 잰다.
export function firstOf([at, next, third], tempo, count = 1) {
  if (at?.start == null) return null;
  const own = at.start - (at.nudge ?? 0);
  if (!tempo || at.start !== 0 || next?.start == null) return own;
  const to = third?.start ?? next.end;
  const length = at.count == null && count > 1 && to != null ? to - next.start : (tempo.beats * 60) / tempo.bpm;
  const first = next.start - (next.nudge ?? 0) - (at.count ?? 1) * length;
  return first < -1e-6 && first >= lowestFirst(tempo) - 1e-6 ? first : 0;
}

// 처음 친 줄에서 앞의 마디를 뺀다.
export function firstFromTap(lines, from, tap, { bpm, beats }, offset = 0) {
  const count = lines.slice(0, from).reduce((sum, line) => sum + line.count, offset);
  const first = tap - count * ((beats * 60) / bpm);
  const lowest = lowestFirst({ bpm, beats });
  return first < lowest - 0.3 ? null : Math.max(lowest, first);
}

// 다음 줄이 올 수 있는 가장 이른 때. 첫 마디가 0초 앞이면 첫 줄의 마디들이 겹치지 않을 만큼 뒤여야 한다.
export const lowestNext = ({ start, lead, count }, gap) => start + gap - (lead ?? 0) * (count - 1);

// 첫 박과 빠르기로 모든 줄의 시작을 계산한다. nudge는 그 줄만 따로 옮긴 초다.
export function timeLines(lines, first, { bpm, beats }) {
  const step = (beats * 60) / bpm;
  let count = 0;
  let previous;
  return lines.map(({ bars, end, lead, ...line }, index) => {
    const at = first + count * step;
    const raw = at + (line.nudge ?? 0);
    // 둘째 줄부터는 앞 줄의 모든 마디보다 뒤에 둔다. 밀린 만큼은 nudge에 남겨야 끌기·다시 열기가 맞는다.
    const start = previous ? Math.max(raw, lowestNext(previous, 0.1)) : Math.max(0, raw);
    const moved = index && start !== raw && { nudge: start - at };
    count += line.count;
    previous = { ...line, ...moved, start, ...!index && raw < 0 && { lead: raw } };
    return { ...previous, ...index === lines.length - 1 && { end: (index ? start : raw) + line.count * step } };
  });
}

// 손으로 줄마다 맞춘 곡은 사이 간격을 그대로 두고 통째로 옮긴다.
export function shiftLines(lines, by) {
  const move = (item) => ({ ...item, start: item.start + by, ...item.end != null && { end: item.end + by } });
  return lines.map((line) => ({ ...move(line), ...line.bars && { bars: line.bars.map(move) } }));
}

export function validFirst(first, duration, lowest = 0) {
  return Number.isFinite(first) && first >= lowest && first < duration;
}

export const draftOf = (lines) => ({
  lines: lines.map(({ pageId, x, y, w, h, count, start, nudge }) => ({ pageId, x, y, w, h, count, start, ...nudge && { nudge } })),
});

// 분석하는 사이 다른 화면에서 첫 박이나 악보를 고쳤으면 그 저장을 우선한다.
export async function saveDetectedFirst(repo, { song: original, media, lines, tempo }, first, duration, newId) {
  if (!lines.length || lines[0].start !== null || !validFirst(first, duration) ||
      lines.some(({ start }) => start !== null && start <= first)) return null;
  const { song, assets, bars } = await repo.load(original.id);
  const draft = song.draft?.lines;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (bars.length || song.mediaId !== media.id || !same(song.pageIds, original.pageIds) ||
      !same(song.tempo ?? null, tempo ?? null) ||
      (draft ? !same(draftOf(draft), draftOf(lines)) : !same(song.score, original.score))) return null;

  const withFirst = lines.map((line, index) => index === 0 ? { ...line, start: first } : line);
  const grid = tempo && timeLines(lines, first, tempo);
  // 뒤에 먼저 맞춘 줄은 그 자리에 두고 빈 줄만 BPM으로 채운다.
  const fit = grid && timeLines(lines.map((line, i) => line.start === null ? line : {
    ...line, nudge: line.start - grid[i].start + (grid[i].nudge ?? 0),
  }), first, tempo);
  const keepsStarts = fit && lines.every(({ start }, i) => start === null || Math.abs(fit[i].start - start) < 1e-6);
  const timed = keepsStarts ? fit : withFirst;
  const ready = keepsStarts && lateBy(timed, duration) < 0;
  const updated = { ...song };
  const nextBars = ready ? buildBars(timed, duration, song.id, newId) : [];
  if (ready) delete updated.draft;
  else updated.draft = draftOf(withFirst);
  await repo.saveSong({ song: updated, assets: assets.filter(Boolean), bars: nextBars }, song, bars);
  return { song: updated, bars: nextBars, lines: timed };
}

// 마지막 마디가 음악이 끝난 뒤에 시작하면 몇 초 늦는지
export function lateBy(lines, duration) {
  const { start, end, count } = lines.at(-1);
  return (end == null ? start : end - (end - start) / count) - duration;
}

// 건드리지 않은 줄은 원래 마디를 쓰고, 새로 맞춘 줄만 같은 간격으로 나눈다.
export function buildBars(lines, duration, songId, newId) {
  const length = barLength(lines);
  return lines.flatMap((line, index) => {
    const next = lines[index + 1]?.start ?? null;
    const last = line.bars?.at(-1);
    if (last && (next === null || next > last.start)) {
      const kept = { ...last };
      if (next === null) kept.end ??= line.end ?? null;
      else if (kept.end === null && line.end < next - 1e-6) kept.end = line.end;
      else if (kept.end > next) Object.assign(kept, { end: null, joinsNext: true });
      return [...line.bars.slice(0, -1), kept];
    }
    const full = Math.min(next ?? Infinity, line.end ?? next ?? line.start + length * line.count);
    const end = Math.min(duration, full);
    // 끝을 알면 음악이 조금 먼저 끝나도 마디 간격을 줄이지 않는다.
    const from = line.lead ?? line.start;
    const span = (line.end == null ? end : full) - from;
    const gap = next !== null && end < next;
    return (line.cells ?? splitBox(line, line.count)).map(({ x, y, w, h }, i) => ({
      id: newId(), songId, pageId: line.pageId, x, y, w, h,
      start: Math.max(line.start, from + (span * i) / line.count),
      end: (next === null || gap) && i === line.count - 1 ? end : null, joinsNext: true,
    }));
  });
}
