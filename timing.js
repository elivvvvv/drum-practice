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

export function activeBar(bars, time, duration) {
  for (let index = bars.length - 1; index >= 0; index--) {
    if (bars[index].start <= time) {
      const end = endOf(bars, index, duration);
      return end && time < end.sec ? bars[index].id : null;
    }
  }
  return null;
}

export function rangeFor(bars, firstId, lastId, duration) {
  const first = bars.findIndex(({ id }) => id === firstId);
  const last = bars.findIndex(({ id }) => id === lastId);
  if (first < 0 || last < first) return null;

  const end = endOf(bars, last, duration);
  return end ? { a: bars[first].start, b: end.sec } : null;
}

export function barsForRange(bars, a, b, duration) {
  const tolerance = 1e-6;
  const first = bars.findIndex(({ start }) => Math.abs(start - a) < tolerance);
  if (first < 0) return null;

  const last = bars.findLastIndex(({ start }, index) => {
    if (index < first || start >= b) return false;
    const end = endOf(bars, index, duration);
    return end && Math.abs(end.sec - b) < tolerance;
  });
  return last < 0 ? null : { first, last };
}

export function nudge(sec, steps, duration) {
  return Math.min(duration, Math.max(0, sec + steps / 10));
}

export function tempoStarts(lastStart, bpm, beats, count, duration) {
  const barSec = (60 / bpm) * beats;
  const starts = [];
  for (let i = 1; i <= count; i++) {
    const start = Math.round((lastStart + barSec * i) * 1000) / 1000;
    if (!(start < duration)) break;
    starts.push(start);
  }
  return starts;
}

export function splitBox({ x, y, w, h }, count) {
  return Array.from({ length: count }, (_, i) => ({ x: x + (w * i) / count, y, w: w / count, h }));
}
