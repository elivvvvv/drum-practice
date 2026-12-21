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

export function barsForRange(bars, a, b, duration) {
  const same = (x, y) => Math.abs(x - y) < 1e-6;
  const first = bars.findIndex(({ start }) => same(start, a));
  if (first < 0) return null;
  const last = bars.findLastIndex(({ start }, i) => i >= first && start < b && same(endSec(bars, i, duration), b));
  return last < 0 ? null : { first, last };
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

// 앞에서 친 줄의 한 마디 평균 길이로 남은 줄을 채운다. 곡이 짧으면 끝에 맞춰 줄인다.
export function fillStarts(lines, duration) {
  const known = lines.findIndex(({ start }) => start == null);
  if (known < 2) return lines;
  const done = lines.slice(0, known);
  const left = lines.slice(known - 1).reduce((sum, line) => sum + line.count, 0);
  const step = Math.min(barLength(done), (duration - done.at(-1).start) / left);
  const filled = [...done];
  for (const line of lines.slice(known)) {
    const previous = filled.at(-1);
    filled.push({ ...line, start: previous.start + step * previous.count });
  }
  return filled;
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
    const end = Math.min(duration, next ?? Infinity, line.end ?? next ?? line.start + length * line.count);
    const gap = next !== null && end < next;
    return (line.cells ?? splitBox(line, line.count)).map(({ x, y, w, h }, i) => ({
      id: newId(), songId, pageId: line.pageId, x, y, w, h,
      start: line.start + ((end - line.start) * i) / line.count,
      end: (next === null || gap) && i === line.count - 1 ? end : null, joinsNext: true,
    }));
  });
}
