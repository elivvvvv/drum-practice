// 드릴 악보를 캔버스에 그린다. 치수는 올려 둔 악보에서 잰 것이고, S는 오선 한 칸이다.
import { barTicks, beatTicks, isCue } from './drill.js';

export const S = 14;
const WIDTH = 110 * S;
const STAFF = 3 * S;
export const LEADIN = 2.3 * S; // 마디줄에서 첫 음표까지
export const TAIL = 0.8 * S; // 마지막 16분음표 뒤, 마디줄 앞
// 첫 줄은 박자표만큼 더 들어간다.
const starts = (row) => (row ? 1.9 : 4.9) * S;
// 맨 윗줄에서 잰 음표 머리 높이(S)
export const HEADS = { crash: -0.6, hihat: -0.6, hihat_open: -0.6, hihat_half: -0.6, ride: -1.1, tom1: 0.5, tom2: 1, snare: 1.5, rim: 1.5, floor: 2.5, kick: 3.5, hihat_pedal: 4.5 };
const HAT_GLYPHS = { open: 'o', half: 'ø', closed: '+' };
const PRINTED_HAND_SIZE = 1.7;
const CROSS = new Set(['crash', 'hihat', 'hihat_open', 'hihat_half', 'hihat_pedal', 'ride', 'rim']);
const FLAGS = { 18: 1, 12: 1, 8: 1, 9: 2, 6: 2, 4: 2, 3: 3, 2: 3 };
const DOTTED = new Set([72, 36, 18, 9]);
const BINARY = [36, 24, 18, 12, 9, 6, 3];
const TRIPLET = [16, 12, 8, 6, 4, 2];
export const PRINTED_DURATIONS = new Map([
  [96, '온음표'], [72, '점2분음표'], [48, '2분음표'], [36, '점4분음표'], [24, '4분음표'],
  [18, '점8분음표'], [16, '4분 셋잇단음표'], [12, '8분음표'], [9, '점16분음표'], [8, '8분 셋잇단음표'],
  [6, '16분음표'], [4, '16분 셋잇단음표'], [3, '32분음표'], [2, '32분 셋잇단음표'],
]);

// 한 마디를 음표와 쉼표로 자른다. 박에서 끊고, 4분음표보다 길면 나머지는 쉰다.
export function pieces(notes, meter, { printed = false } = {}) {
  const total = barTicks(meter);
  const beat = beatTicks(meter);
  const triplet = (tick) => {
    const start = tick - tick % beat;
    return beat === 24 && notes.some((note) => note.tick >= start && note.tick < start + beat && (note.tick - start) % 3);
  };
  const length = (from, to) => {
    const room = Math.min(to - from, beat - from % beat);
    return (triplet(from) ? TRIPLET : BINARY).find((size) => size <= Math.min(room, beat)) ?? room;
  };
  const out = [];
  const rests = (from, to) => {
    for (let at = from; at < to; at += out.at(-1).len) out.push({ tick: at, len: length(at, to), triplet: triplet(at) });
  };
  rests(0, notes[0]?.tick ?? total);
  notes.forEach((note, i) => {
    const next = notes[i + 1]?.tick ?? total;
    const len = printed && note.dur && note.dur <= next - note.tick ? note.dur : length(note.tick, next);
    out.push({ tick: note.tick, len, triplet: triplet(note.tick), note });
    rests(note.tick + len, next);
  });
  return out;
}

// 16분음표는 4마디, 32분음표는 2마디처럼 음표 사이가 좁아지면 한 줄의 마디를 줄인다.
function barsPerLine(drill, events, staffWidth) {
  const total = barTicks(drill.meter);
  // 가장 빽빽한 자리. 플램은 앞 꾸밈음 때문에 더 벌어져야 한다.
  const tightest = Math.min(...events.flatMap((list) => list.map((event, i) =>
    ((list[i + 1]?.tick ?? total) - event.tick) / (list[i + 1]?.note?.flam ? 2.6 * S : 1.35 * S))));
  return [4, 2].find((per) => tightest * ((staffWidth - starts(0)) / per - LEADIN - TAIL) / total >= 1) ?? 1;
}

// 줄 상자와 음표 자리를 셈한다. 그리기 없이도 저장할 곡의 칸을 만들 수 있다.
export function layoutDrill(drill, { width = WIDTH, compact = false, per: fixed, chart = false, dense = false, printed, comparison = false } = {}) {
  const total = barTicks(drill.meter);
  const beat = beatTicks(drill.meter);
  const events = drill.bars.map(({ notes }) => pieces(notes, drill.meter, { printed: Boolean(printed) }));
  const staffWidth = width - 2 * STAFF;
  const per = fixed ?? (printed ? Math.max(...printed) : barsPerLine(drill, events, staffWidth));
  const rowCount = printed?.length ?? Math.ceil(drill.bars.length / per);
  const rows = [];
  const notes = [];
  const rests = [];
  const groups = [];
  const annotations = [];
  const annotated = printed && drill.bars.some(({ marks }) => marks?.some(({ kind, added }) =>
    !added && ['text', 'dynamic', 'crescendo', 'decrescendo'].includes(kind)));
  const firstTop = comparison ? (annotated ? 13.5 : 12) : compact ? 12 : 20;
  const bottom = comparison && !annotated ? 7 : annotated ? 10 : dense ? 7.5 : 11.5;
  const spacing = annotated ? 23 : printed ? 17 : dense ? 14.5 : 19.5;
  const contentHeight = (firstTop + spacing * (rowCount - 1) + bottom) * S;
  const height = dense ? Math.max(contentHeight, width * 4 / 3) : contentHeight;
  let first = 0;
  for (let row = 0; row < rowCount; row++) {
    const top = (firstTop + spacing * row) * S;
    const count = printed?.[row] ?? Math.min(per, drill.bars.length - first);
    const barW = (staffWidth - starts(row)) / (printed ? count : per);
    const from = STAFF + starts(row);
    const bars = Array.from({ length: count }, (_, i) => ({ left: from + barW * i, right: from + barW * (i + 1) }));
    const edges = [STAFF, ...bars.map(({ right }) => right)];
    const y = top - (annotated ? 13 : dense ? (row ? (printed ? 9.7 : 9.2) : 13) : (row || compact ? 10 : 14)) * S;
    const h = top + (annotated ? 9.8 : dense ? (printed ? 6.5 : 5.25) : 9.5) * S - y;
    const box = (x, w) => ({ x: x / width, y: y / height, w: w / width, h: h / height });
    rows.push({ ...box(STAFF, edges.at(-1) - STAFF), count, cells: bars.map((_, i) => box(edges[i], edges[i + 1] - edges[i])), top, bars,
      ...printed && { first } });

    const position = (slot, tick) => {
      const { left, right } = bars[slot];
      return tick === total ? right : left + LEADIN + tick * (barW - LEADIN - TAIL) / total;
    };
    bars.forEach(({ left, right }, i) => {
      const bar = first + i;
      const list = events[bar];
      const at = (tick) => position(i, tick);
      const printedMarks = printed && drill.bars[bar].marks;
      const hats = new Map();
      const mutes = new Set();
      for (const mark of printedMarks || []) {
        const { kind, tick, below, text, endBar, endTick, fromPrevious, toNext } = mark;
        if (mark.hidden) continue;
        const x = at(tick);
        // 뮤트는 원본처럼 그 음표 바로 위에, 음표가 없는 자리면 보표 바로 위에 적는다.
        if (isCue(mark, 'M')) {
          if (list.some((event) => event.tick === tick && event.note)) mutes.add(tick);
          // 빈 마디는 온쉼표가 가운데에 있다.
          else annotations.push({ x: drill.bars[bar].notes.length ? x : (left + right) / 2, y: top - 1.2 * S, text: 'M', kind: 'mute' });
          continue;
        }
        const glyph = Object.hasOwn(HAT_GLYPHS, kind) && HAT_GLYPHS[kind];
        if (glyph) {
          const hit = list.some((event) => event.tick === tick && event.note);
          if (hit) hats.set(tick, below ? '' : glyph);
          if (below || !hit) annotations.push({ x, y: top + (below ? 6 : -4.6) * S, glyph });
        } else if (endBar !== undefined) {
          annotations.push({ x: fromPrevious ? left : x, end: position(endBar, endTick),
            y: top + (below ? 7.15 : -9.5) * S, kind, below, fromPrevious, toNext });
        } else {
          const nav = drill.bars[bar].signs?.some(({ kind }) => kind === 'segno' || kind === 'coda');
          const minX = nav ? at(drill.bars[bar].notes[0]?.tick ?? 0) - 0.65 * S : STAFF;
          // 표시 줄이 따로 없는 쪽은 직접 넣은 브레이크가 줄 상자 안에 들어오게 낮춰 적는다.
          // 1.·2. 괄호가 있는 마디는 괄호 선 아래, 번호 오른쪽에 둔다.
          const volta = !annotated && drill.bars[bar].volta;
          const above = annotated ? -10.35 : volta ? -6.5 : -8;
          annotations.push({ x: volta ? Math.max(x, left + 2.8 * S) : x, y: top + (below ? 9.35 : above) * S, text, kind, below, minX,
            ...!below && isCue(mark, 'Break') && { clear: right } });
        }
      }
      // 반 마디가 8분음표 넷이면 한 보로 묶는다.
      const half = total / 2;
      const four = (start) => beat === 24 && half === 48 &&
        [0, 12, 24, 36].every((tick) => list.some((event) => event.tick === start + tick && event.note && event.len === 12));
      if (chart && !drill.bars[bar].notes.length) {
        const { span, symbol } = drill.bars[bar];
        rests.push({ bar, row, tick: 0, x: (left + right) / 2, y: top + S, whole: true,
          ...printed && { span, symbol } });
        return;
      }
      const showHands = printed || !chart || list.some(({ note, len }) => note &&
        (len <= 6 || note.on.some((name) => name === 'tom1' || name === 'tom2' || name === 'floor')));
      const mine = notes.length;
      const keys = new Map();
      for (const event of list) {
        const halfStart = event.tick - event.tick % half;
        const key = four(halfStart) ? `h${halfStart}` : event.tick - event.tick % beat;
        if (!keys.has(key)) keys.set(key, []);
        keys.get(key).push(event);
      }
      for (const members of keys.values()) {
        const played = members.filter((event) => event.note);
        for (const event of members) if (!event.note) rests.push({ bar, row, tick: event.tick, x: at(event.tick), y: top + 2 * S, len: event.len });
        if (!played.length) continue;
        const items = played.map((event) => ({
          bar, row, tick: event.tick, len: event.len, x: at(event.tick), note: event.note,
          heads: event.note.on.map((name) => ({ name, y: top + HEADS[name] * S })),
        }));
        const flagged = items.filter((item) => FLAGS[item.len]);
        const triplet = members.some((event) => event.triplet);
        const open = list.some((event) => event.note?.on.some((name) => name === 'hihat_open' || name === 'hihat_half'));
        const beamAt = (set) => Math.min(...set.flatMap((item) => item.heads.map((head) => head.y))) - 3.3 * S;
        const shared = flagged.length > 1 ? beamAt(flagged) : null;
        for (const item of items) {
          item.beam = shared !== null && FLAGS[item.len] ? shared : beamAt([item]);
          // 보 위로 3, 악센트, o/+, R/L 차례로 쌓는다.
          let cursor = item.beam - (triplet ? (dense ? 1.55 : 1.8) : 0.4) * S;
          const { accent, hand, on } = item.note;
          item.stack = [];
          const put = (text, tall) => {
            item.stack.push({ text, y: cursor });
            cursor -= tall * S;
          };
          if (accent) put('>', 0.9);
          const hat = hats.get(item.tick) ?? (on.includes('hihat_half') ? 'ø' : on.includes('hihat_open') ? 'o'
            : !printedMarks && open && on.includes('hihat') ? '+' : '');
          if (hat) put(hat, printed ? 1.55 : dense ? 1 : 1.2);
          if (showHands) for (const letter of hand === 'B' ? ['L', 'R'] : hand ? [hand] : []) put(letter, printed ? PRINTED_HAND_SIZE : dense ? 1.15 : 1.7);
          item.high = cursor;
          notes.push(item);
        }
        groups.push({
          row, beamed: shared === null ? [] : flagged,
          ...triplet && { three: { x: (items[0].x + items.at(-1).x) / 2 + 0.5 * S, y: Math.min(...items.map((item) => item.beam)) - 0.4 * S } },
        });
      }
      // 악보처럼 한 마디의 손 글자는 같은 높이에 적는다.
      const hands = notes.slice(mine).flatMap((item) => {
        const letters = item.stack.filter(({ text }) => text === 'R' || text === 'L');
        return letters.length ? [{ item, letters }] : [];
      });
      const line = Math.min(...hands.map(({ letters }) => letters[0].y));
      for (const { item, letters } of hands) {
        const up = letters[0].y - line;
        for (const letter of letters) letter.y -= up;
        item.high -= up;
      }
      for (const item of notes.slice(mine)) {
        if (!mutes.has(item.tick)) continue;
        item.stack.push({ text: 'M', y: item.high });
        item.high -= PRINTED_HAND_SIZE * S;
      }
    });
    first += count;
  }
  return { per, width, height, rows, notes, rests, groups, annotations, chart, dense, ...printed && { printed: true } };
}

const INK = '#000';
const GUESS = '#8a4a00';

export function printedTies(previous, next) {
  const first = next?.bars[0].notes[0];
  return { tieIn: previous?.bars.at(-1), tieOut: first?.tie && first.tick === 0 ? first.on : undefined };
}

export function drawDrill(context, drill, layout, { selected, selectedBars, marks = false, compact = false } = {}) {
  const g = context;
  const ink = compact ? '#14181f' : INK;
  const { width, height, rows, notes, rests, groups, chart, dense } = layout;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, width, height);
  g.lineCap = 'butt';
  const paint = (color) => { g.fillStyle = g.strokeStyle = color; };
  const line = (x1, y1, x2, y2, w) => {
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.stroke();
  };
  const oval = (x, y, rx, ry, hollow = false) => {
    g.beginPath();
    g.ellipse(x, y, rx, ry, -Math.PI / 9, 0, 2 * Math.PI);
    if (hollow) { g.lineWidth = 0.15 * S; g.stroke(); }
    else g.fill();
  };
  const circle = (x, y, r, fill) => {
    g.beginPath();
    g.arc(x, y, r, 0, 2 * Math.PI);
    if (fill) g.fill();
    else g.stroke();
  };
  const font = (size, face = 'serif', weight = '', style = '') =>
    [style, weight, `${size * S}px`, face].filter(Boolean).join(' ');
  const write = (value, x, y, size, { face, weight, align = 'center', style, maxWidth } = {}) => {
    g.font = font(size, face, weight, style);
    g.textAlign = align;
    g.textBaseline = 'alphabetic';
    if (maxWidth) g.fillText(value, x, y, maxWidth);
    else g.fillText(value, x, y);
  };

  const hatMark = (glyph, x, y) => {
    const w = (layout.printed ? 0.56 : 0.5) * S;
    const h = (layout.printed ? 1.25 : 1) * S;
    const stroke = (layout.printed ? 0.19 : 0.15) * S;
    if (glyph === '+') {
      line(x - w, y - h / 2, x + w, y - h / 2, stroke);
      line(x, y - h, x, y, stroke);
    } else {
      g.lineWidth = stroke;
      g.beginPath();
      g.ellipse(x, y - 0.45 * h, 0.9 * w, 0.45 * h, 0, 0, 2 * Math.PI);
      g.stroke();
      if (glyph === 'ø') line(x - 1.04 * w, y + 0.07 * h, x + 1.04 * w, y - 0.97 * h, stroke);
    }
  };

  const picked = selected && ([...notes, ...rests].find((item) => item.bar === selected.bar && item.tick === selected.tick) ??
    (chart ? rests.find((item) => item.whole && item.bar === selected.bar) : null));
  if (picked) {
    paint('#ffbf66');
    g.fillRect(picked.x - 0.9 * S, rows[picked.row].top - 5 * S, 2 * S, 11 * S);
  }

  if (selectedBars?.length) {
    paint(ink);
    g.save();
    g.setLineDash([S, 0.5 * S]);
    for (const [index, row] of rows.entries()) {
      for (const [i, cell] of row.cells.entries()) {
        if (selectedBars.includes((row.first ?? index * layout.per) + i)) {
          const y = Math.min((cell.y + cell.h) * height, height) - 0.2 * S;
          line(cell.x * width + S / 2, y, (cell.x + cell.w) * width - S / 2, y, 0.25 * S);
        }
      }
    }
    g.restore();
  }

  paint(ink);
  // 멈춘 가로 화면은 첫 줄 상자 위로 쪽 높이의 2%만 남긴다.
  const header = layout.printed && dense ? Math.max(0, (rows[0].y - 0.02) * height) + 2.6 * S : 3.4 * S;
  if (!compact) write(drill.title, width / 2, header, 2.6, {
    face: 'sans-serif', weight: 'bold', maxWidth: layout.printed ? width - 26 * S : chart ? width - 2 * STAFF : undefined,
  });
  const firstNotes = new Map();
  for (const item of notes) if (!firstNotes.has(item.bar)) firstNotes.set(item.bar, item);
  const signsAbove = [];
  const navUnit = 0.8 * S;
  rows.forEach(({ top, bars, first }, row) => {
    const end = bars.at(-1).right;
    for (let i = 0; i < 5; i++) line(STAFF, top + i * S, end, top + i * S, 0.13 * S);
    const repeatAtStart = layout.printed && row > 0 && drill.bars[first].signs.some(({ kind }) => kind === 'start');
    const clef = STAFF + (repeatAtStart ? 0.35 : 1) * S;
    g.fillRect(clef, top + S, 0.5 * S, 2 * S);
    g.fillRect(clef + 0.75 * S, top + S, 0.5 * S, 2 * S);
    for (const { right } of bars) line(right, top, right, top + 4 * S, 0.2 * S);
    if (row === rows.length - 1 && (!layout.printed || drill.final)) line(end - 0.75 * S, top, end - 0.75 * S, top + 4 * S, 0.2 * S);
    if (!row) drill.meter.split('/').forEach((digit, i) => write(digit, STAFF + 3.8 * S, top + (2 + 2 * i) * S, 2.9, { weight: 'bold' }));
    if (!layout.printed) return;
    const rowBars = drill.bars.slice(first, first + bars.length);
    const barline = (x, direction) => {
      const offset = (n) => x + n * direction * S;
      line(x, top, x, top + 4 * S, 0.47 * S);
      line(offset(0.5), top, offset(0.5), top + 4 * S, 0.15 * S);
      for (const gap of [1.5, 2.5]) circle(offset(0.95), top + gap * S, 0.18 * S, true);
    };
    rowBars.forEach(({ signs, volta, issue }, i) => {
      const { left, right } = bars[i];
      const mark = (kind) => signs.find((item) => item.kind === kind);
      if (mark('start')) barline(left, 1);
      if (mark('repeat')) barline(right, -1);
      const x = (firstNotes.get(first + i)?.x ?? left + LEADIN) - 2.1 * S;
      const y = top - 7.25 * S;
      if (mark('segno') || mark('coda')) signsAbove.push({
        left: x - 1.5 * navUnit, right: x + 1.5 * navUnit, top: y - 1.6 * navUnit, bottom: y + 1.6 * navUnit,
      });
      if (mark('segno')) {
        write('S', x, y + 0.95 * navUnit, 2.6, { style: 'italic', weight: 'bold' });
        line(x - 1.25 * navUnit, y + 1.35 * navUnit, x + 1.25 * navUnit, y - 1.35 * navUnit, 0.22 * navUnit);
        for (const side of [-1, 1]) circle(x + side * 0.98 * navUnit, y + side * 0.63 * navUnit, 0.21 * navUnit, true);
      }
      if (mark('coda')) {
        g.lineWidth = 0.23 * navUnit;
        circle(x, y, 0.86 * navUnit);
        line(x - 1.35 * navUnit, y, x + 1.35 * navUnit, y, 0.23 * navUnit);
        line(x, y - 1.45 * navUnit, x, y + 1.45 * navUnit, 0.23 * navUnit);
      }
      const labels = [['ds', 'D.S.'], ['dc', 'D.C.'], ['tocoda', 'To Coda'], ['fine', 'Fine']]
        .filter(([kind]) => mark(kind)).map(([, label]) => label);
      if (mark('repeat')?.times > 2) labels.push(`×${mark('repeat').times}`);
      const uncertain = marks && (issue || rowBars[i].notes.some(({ seen }) => !seen));
      if (labels.length) write(labels.join(' '), right - 0.55 * S, top + 7.15 * S, 2, {
        align: 'right', weight: 'bold', maxWidth: right - left - (uncertain ? 2.8 : 1.1) * S,
      });
      if (volta) {
        const y = top - 8.65 * S;
        const foot = y + 1.65 * S;
        const baseline = y + 1.75 * S;
        signsAbove.push({ left, right, top: y, bottom: baseline });
        const start = rowBars[i - 1]?.volta !== volta;
        const end = rowBars[i + 1]?.volta !== volta;
        line(left, y, right, y, 0.22 * S);
        if (start && mark(`end${volta}`)) {
          line(left, y, left, foot, 0.22 * S);
          write(`${volta}.`, left + 0.45 * S, baseline, 2, { align: 'left', weight: 'bold' });
        }
        if (end && (mark('repeat') || rowBars[i + 1])) line(right, y, right, foot, 0.22 * S);
      }
      if (uncertain) {
        paint(GUESS);
        write('?', labels.length ? left + S : (left + right) / 2, top + 5.8 * S, 1.4, { weight: 'bold' });
        paint(ink);
      }
    });
  });

  const labelsAt = new Map();
  const hairpins = [];
  for (const { x, y, end, kind, below, fromPrevious, toNext, text, glyph, minX, clear } of layout.annotations) {
    if (glyph) hatMark(glyph, x, y);
    else if (kind === 'mute') write(text, x, y, PRINTED_HAND_SIZE, { weight: 'bold' });
    else if (text) {
      if (!labelsAt.has(y)) labelsAt.set(y, []);
      const face = kind === 'dynamic' ? 'serif' : 'sans-serif';
      const style = kind === 'dynamic' ? 'italic' : '';
      const size = kind === 'dynamic' ? 1.9 : 2.2;
      g.font = font(size, face, 'bold', style);
      const measured = g.measureText(text);
      labelsAt.get(y).push({ x, text, face, style, size, below, minX, clear, w: (measured?.width ?? size * S * text.length) + 0.6 * S,
        ascent: measured?.actualBoundingBoxAscent ?? size * S, descent: measured?.actualBoundingBoxDescent ?? 0 });
    } else {
      hairpins.push({ x, y, end, kind, below, fromPrevious, toNext });
    }
  }
  const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const textBoxes = [];
  const roomAbove = [...signsAbove, ...(labelsAt.size ? notes : []).map(({ x, high, row }) =>
    ({ left: x - 2 * S, right: x + 1.5 * S, top: high, bottom: rows[row].top }))];
  for (const { x, y, glyph } of layout.annotations) {
    if (glyph) roomAbove.push({ left: x - S, right: x + S, top: y - 1.75 * S, bottom: y + 0.2 * S });
  }
  for (const { x, y, end } of hairpins) {
    roomAbove.push({ left: Math.min(x, end), right: Math.max(x, end), top: y - 0.6 * S, bottom: y + 2.1 * S });
  }
  for (const [y, labels] of labelsAt) {
    // Make room from the right edge first, then keep each label near its tick.
    labels.sort((a, b) => a.x - b.x);
    const reversed = [...labels].reverse();
    const right = width - STAFF;
    let remaining = 0;
    let scale = 1;
    for (const { w, minX } of reversed) {
      remaining += w;
      scale = Math.min(scale, (right - minX) / remaining);
    }
    let limit = right;
    for (const label of reversed) {
      label.latest = limit - label.w * scale;
      limit = label.latest;
    }
    let left = STAFF;
    for (const { x, text, face, style, size, below, w, latest, minX, ascent, descent, clear } of labels) {
      const start = Math.max(left, minX, Math.min(x, latest));
      let at = start + 0.3 * S * scale;
      const maxWidth = (w - 0.6 * S) * scale;
      // 브레이크는 높이 쌓인 손 글자·뮤트를 피해 마디 안에서 오른쪽으로 비킨다.
      if (clear) {
        const hit = (from) => roomAbove.some((other) => !signsAbove.includes(other) &&
          overlaps({ left: from, right: from + maxWidth, top: y - ascent, bottom: y + descent }, other));
        let free = at;
        while (hit(free) && free + maxWidth < clear) free += 0.5 * S;
        if (!hit(free)) at = free;
      }
      const box = { left: at, right: at + maxWidth, top: y - ascent, bottom: y + descent };
      const lower = { ...box, top: box.top + 2.25 * S, bottom: box.bottom + 2.25 * S };
      const shift = !below && text.startsWith('[') && !roomAbove.some((other) => overlaps(lower, other)) ? 2.25 * S : 0;
      write(text, at, y + shift, size, {
        face, style, weight: 'bold', align: 'left', maxWidth,
      });
      textBoxes.push(shift ? lower : box);
      left = at + maxWidth + 0.3 * S * scale;
    }
  }
  for (const { x, y, end, kind, below, fromPrevious, toNext } of hairpins) {
    const gap = 0.46 * S;
    const bound = { left: Math.min(x, end), right: Math.max(x, end), top: y - 0.9 * S, bottom: y + 0.9 * S };
    const colliding = textBoxes.filter((box) => overlaps(box, bound));
    // 아래쪽 글자는 아래 여백을 쓰므로 선을 글자 위로 피한다.
    let at = y;
    if (colliding.length) {
      at = below ? Math.min(y, ...colliding.map(({ top }) => top - 0.65 * S))
        : Math.max(y + 1.5 * S, ...colliding.map(({ bottom }) => bottom + 0.65 * S));
    }
    const startGap = kind === 'crescendo' ? (fromPrevious ? gap * 0.45 : 0) : gap;
    const endGap = kind === 'decrescendo' ? (toNext ? gap * 0.45 : 0) : gap;
    for (const side of [-1, 1]) line(x, at + side * startGap, end, at + side * endGap, 0.13 * S);
  }

  // 첫 줄 위의 [제목]과 빠르기는 음표 표시보다 위에 둔다.
  if (!compact && drill.bpm) {
    const first = notes.filter((item) => !item.row);
    const label = Math.min(rows[0].top - 6 * S, ...first.map((item) => item.high - 0.3 * S));
    const at = layout.printed ? STAFF : STAFF + starts(0) + LEADIN - 0.6 * S;
    if (!chart) write(`[${drill.title}]`, at, label, 1.9, { face: 'sans-serif', align: 'left' });
    const low = layout.printed ? dense ? header : 4.2 * S : label - (chart ? 0.8 : 2.3) * S;
    oval(at + 0.6 * S, low - 0.4 * S, 0.62 * S, 0.42 * S);
    line(at + 1.15 * S, low - 0.5 * S, at + 1.15 * S, low - (layout.printed && dense ? 2.4 : 3.2) * S, 0.15 * S);
    const dotted = beatTicks(drill.meter) === 36;
    if (dotted) circle(at + 1.8 * S, low - 0.4 * S, 0.18 * S, true);
    write(`=${drill.bpm}`, at + (dotted ? 2.2 : 1.6) * S, low, 1.9, { align: 'left' });
  }

  for (const { x, y, len, whole, span, symbol, row, bar } of rests) {
    if (whole) {
      if (symbol === 'rest') {
        const middle = y + S;
        const { left, right } = rows[row].bars[bar - rows[row].first];
        const half = 0.375 * (right - left);
        line(x - half, middle, x + half, middle, 0.72 * S);
        for (const side of [-1, 1]) line(x + side * half, middle - 0.8 * S, x + side * half, middle + 0.8 * S, 0.22 * S);
        write(String(span), x, y - 1.55 * S, 3, { weight: 'bold' });
      } else if (symbol === 'same') {
        for (let i = 0; i < Math.min(2, span); i++) {
          const at = x + (i - (Math.min(2, span) - 1) / 2) * 0.65 * S;
          line(at - 0.6 * S, y + 2 * S, at + 0.6 * S, y, 0.33 * S);
        }
        circle(x - S, y + 0.37 * S, 0.2 * S, true);
        circle(x + S, y + 1.63 * S, 0.2 * S, true);
      } else g.fillRect(x - 0.8 * S, y, 1.6 * S, 0.5 * S);
      continue;
    }
    if (len >= 16) {
      // 4분쉼표
      g.lineWidth = 0.28 * S;
      g.beginPath();
      g.moveTo(x - 0.25 * S, y - 1.3 * S);
      g.lineTo(x + 0.3 * S, y - 0.5 * S);
      g.lineTo(x - 0.25 * S, y + 0.15 * S);
      g.lineTo(x + 0.3 * S, y + 0.8 * S);
      g.quadraticCurveTo(x - 0.6 * S, y + 0.6 * S, x + 0.05 * S, y + 1.4 * S);
      g.stroke();
    } else {
      const flags = FLAGS[len] ?? 1;
      line(x + 0.45 * S, y - 0.8 * S, x - 0.15 * S, y + (flags - 0.2) * S, 0.15 * S);
      for (let i = 0; i < flags; i++) {
        const dy = y - 0.6 * S + i * 0.8 * S;
        circle(x - 0.35 * S - i * 0.15 * S, dy, 0.25 * S, true);
        line(x - 0.35 * S - i * 0.15 * S, dy + 0.2 * S, x + (0.4 - i * 0.15) * S, dy - 0.15 * S, 0.12 * S);
      }
    }
    if (DOTTED.has(len)) circle(x + 0.9 * S, y - 0.5 * S, 0.2 * S, true);
  }

  const hands = layout.printed ? notes.filter(({ stack }) => stack.some(({ text }) => text === 'R' || text === 'L')) : [];
  const handWidths = new Map(hands.map((item, i) => {
    const gap = (other) => other?.row === item.row ? Math.abs(other.x - item.x) : Infinity;
    return [item, Math.min(gap(hands[i - 1]), gap(hands[i + 1])) * 0.9];
  }));
  for (const item of notes) {
    const { x, heads, beam, note, len, row } = item;
    const { top } = rows[row];
    paint(marks && !note.seen ? GUESS : ink);
    // 짐작한 음표는 색만이 아니라 물음표로도 알린다.
    if (marks && !note.seen) write('?', x, top - 2.6 * S, 1.3, { weight: 'bold' });
    for (const { name, y } of heads) {
      if (CROSS.has(name)) {
        line(x - 0.55 * S, y - 0.47 * S, x + 0.55 * S, y + 0.47 * S, 0.17 * S);
        line(x - 0.55 * S, y + 0.47 * S, x + 0.55 * S, y - 0.47 * S, 0.17 * S);
        g.lineWidth = 0.18 * S;
        if (name === 'crash') circle(x, y, 0.7 * S);
        if (name === 'ride') line(x - 0.85 * S, y, x + 0.85 * S, y, 0.13 * S);
      } else oval(x, y, 0.64 * S, 0.42 * S, len >= 48);
      // 오선 밖 아래의 음표에는 덧줄
      if (y > top + 4.6 * S) line(x - S, top + 5 * S, x + S, top + 5 * S, 0.13 * S);
      if (DOTTED.has(len)) circle(x + 1.1 * S, y - 0.3 * S, 0.2 * S, true);
    }
    const stem = x + 0.55 * S;
    if (len < 96) line(stem, Math.max(...heads.map((head) => head.y)) - 0.1 * S, stem, beam, 0.15 * S);
    for (const { text, y } of item.stack) {
      if (text === '>') {
        g.lineWidth = 0.15 * S;
        g.beginPath();
        g.moveTo(x - 0.55 * S, y - 0.6 * S);
        g.lineTo(x + 0.55 * S, y - 0.3 * S);
        g.lineTo(x - 0.55 * S, y);
        g.stroke();
      } else if (['o', 'ø', '+'].includes(text)) {
        hatMark(text, x, y);
      } else if (layout.printed) {
        const maxWidth = handWidths.get(item);
        write(text, x, y, PRINTED_HAND_SIZE, { weight: 'bold', maxWidth: Number.isFinite(maxWidth) ? maxWidth : undefined });
      } else write(text, x, y, dense ? 1.1 : 1.65);
    }
    if (note.flam) {
      const gx = x - 1.7 * S;
      const gy = heads[0].y;
      oval(gx, gy, 0.33 * S, 0.23 * S);
      line(gx + 0.28 * S, gy, gx + 0.28 * S, gy - 2.2 * S, 0.12 * S);
      line(gx + 0.28 * S, gy - 2.2 * S, gx + 0.85 * S, gy - 1.3 * S, 0.15 * S);
      line(gx - 0.2 * S, gy - 0.9 * S, gx + 0.85 * S, gy - 1.8 * S, 0.1 * S);
      g.lineWidth = 0.12 * S;
      g.beginPath();
      g.moveTo(gx, gy + 0.5 * S);
      g.quadraticCurveTo(gx + 0.85 * S, gy + 1.4 * S, x - 0.2 * S, gy + 0.65 * S);
      g.stroke();
    }
  }

  paint(ink);
  // 붙임줄. 맨 위 머리는 위로, 맨 아래 머리는 아래로 둥글게 잇는다. 줄이나 쪽이 바뀌면 반씩 그린다.
  const total = barTicks(drill.meter);
  const arc = (x1, x2, y, up) => {
    g.lineWidth = (layout.printed ? 0.22 : 0.17) * S;
    g.beginPath();
    g.moveTo(x1, y + up * 0.65 * S);
    g.quadraticCurveTo((x1 + x2) / 2, y + up * 1.9 * S, x2, y + up * 0.65 * S);
    g.stroke();
  };
  // 편집 화면의 한 줄이나 그림 한 쪽 밖의 음표도 이어서 그린다.
  const before = drill.tieIn && pieces(drill.tieIn.notes, drill.meter, { printed: true }).at(-1);
  const after = drill.tieOut && { note: { on: drill.tieOut, tie: true }, row: -1 };
  [...notes, ...after ? [after] : []].forEach((item, i) => {
    if (!item.note.tie) return;
    const last = notes[i - 1];
    const next = item === after;
    const joined = !last ? !layout.printed || (item.bar === 0 && item.tick === 0 && before?.note)
      : (next ? last.tick + last.len === total && last.bar === drill.bars.length - 1
      : last.bar === item.bar ? last.tick + last.len === item.tick
        : last.bar === item.bar - 1 && item.tick === 0 && last.tick + last.len === total);
    const previous = last?.note ?? before?.note;
    const names = item.note.on.filter((name) => !previous || previous.on.includes(name)).sort((a, b) => HEADS[a] - HEADS[b]);
    if (!joined || !names.length) return;
    for (const [name, up] of names.length > 1 ? [[names[0], -1], [names.at(-1), 1]] : [[names[0], 1]]) {
      const y = (row) => rows[row].top + HEADS[name] * S;
      const same = last && !next && last.row === item.row;
      if (same) arc(last.x + 0.2 * S, item.x - 0.2 * S, y(item.row), up);
      else {
        if (last) arc(last.x + 0.2 * S, rows[last.row].bars.at(-1).right, y(last.row), up);
        if (!next) arc(item.x - (layout.printed ? 2.15 : 1.8) * S, item.x - 0.2 * S, y(item.row), up);
      }
    }
  });
  for (const { beamed, three, row } of groups) {
    for (let level = 1; level <= 3; level++) {
      beamed.forEach((item, i) => {
        if (FLAGS[item.len] < level) return;
        const next = beamed[i + 1];
        const previous = beamed[i - 1];
        const x = item.x + 0.55 * S - 0.075 * S;
        const y = item.beam + (level - 1) * 0.75 * S;
        if (next && FLAGS[next.len] >= level) g.fillRect(x, y, next.x - item.x + 0.15 * S, 0.45 * S);
        else if (!previous || FLAGS[previous.len] < level) g.fillRect(next ? x : x - S, y, S, 0.45 * S);
      });
    }
    if (three) write('3', three.x, three.y, 1.3, { style: 'italic' });
  }
  // 혼자인 8분음표 아래는 보 대신 깃발
  const beamedItems = new Set(groups.flatMap(({ beamed }) => beamed));
  for (const item of notes) {
    if (!FLAGS[item.len] || beamedItems.has(item)) continue;
    const x = item.x + 0.55 * S;
    for (let i = 0; i < FLAGS[item.len]; i++) {
      line(x, item.beam + i * 0.75 * S, x + 0.9 * S, item.beam + (i * 0.75 + 1.3) * S, 0.3 * S);
    }
  }
}

export function scoreBarAt(layout, x, y) {
  const row = layout.rows.findIndex((box) => y >= box.y * layout.height && y < (box.y + box.h) * layout.height);
  const col = layout.rows[row]?.cells.findIndex((box) => x >= box.x * layout.width && x < (box.x + box.w) * layout.width);
  return col >= 0 ? (layout.rows[row].first ?? row * layout.per) + col : null;
}

// 누른 자리(악보 좌표)에서 가장 가까운 음표
export function noteAt(layout, x, y, { rests = false, meter } = {}) {
  const distance = (item) => Math.hypot(item.x - x, (layout.rows[item.row].top + 2 * S - y) / 3);
  let choices = rests ? [...layout.notes, ...layout.rests] : layout.notes;
  if (layout.chart) {
    const bar = scoreBarAt(layout, x, y);
    choices = choices.filter((item) => item.bar === bar);
    const whole = choices[0];
    if (whole?.whole) {
      const row = layout.rows[whole.row];
      const { left, right } = row.bars[bar - (row.first ?? whole.row * layout.per)];
      const total = barTicks(meter);
      const tick = Math.round((x - left - LEADIN) / (right - left - LEADIN - TAIL) * total / 6) * 6;
      return { ...whole, tick: Math.min(total - 6, Math.max(0, tick)) };
    }
  }
  return choices.reduce((best, item) => (!best || distance(item) < distance(best) ? item : best), null);
}
