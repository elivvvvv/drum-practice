import { splitBox } from './timing.js';

// 악보에 적힌 줄과 반복 기호를 실제로 연주하는 순서로 펼친다.
// 줄: { pageId, x, y, w, h, count, cells?: 마디 칸, marks?: [{ bar, kind, times? }] }
export const KINDS = ['start', 'segno', 'coda', 'end1', 'end2', 'end3', 'repeat', 'tocoda', 'ds', 'dc', 'fine'];
const MAX_BARS = 2000;

export const cellsOf = (line) => line.cells ?? splitBox(line, line.count);

// 줄 하나를 마디 수가 다른 큰 칸(groups)으로 나눈 것. first는 그 줄 안의 첫 마디 번호다.
export function groupsOf(line) {
  const cells = cellsOf(line);
  let first = 0;
  return (line.groups ?? [line.count]).map((count, index) => {
    const { x } = cells[first];
    const last = cells[first + count - 1];
    const group = { index, first, count, x, w: last.x + last.w - x };
    first += count;
    return group;
  });
}

// 실제로 연주하는 큰 칸. offset은 이번 연주에서 그 칸이 시작하는 마디 위치다.
export function playedGroups(line, played) {
  return groupsOf(line).flatMap((group) => {
    const offset = played.findIndex((bar) => bar >= group.first && bar < group.first + group.count);
    return offset < 0 ? [] : [{ ...group, offset }];
  }).sort((a, b) => a.offset - b.offset);
}

export const hasMarks = (lines) => lines.some(({ marks }) => marks?.length);

function flatten(lines) {
  const bars = lines.flatMap((line, index) => Array.from({ length: line.count }, (_, bar) => ({ line: index, bar, marks: new Map() })));
  let first = 0;
  for (const line of lines) {
    for (const { bar, kind, times } of line.marks ?? []) bars[first + bar].marks.set(kind, times ?? 2);
    first += line.count;
  }
  return bars;
}

// ‖:가 없으면 바로 앞 반복이 끝난 곳(없으면 처음)부터 반복한다.
function sectionsOf(bars) {
  const sections = [];
  let now = { start: 0, ends: [], endings: [] };
  const close = (start) => {
    sections.push(now);
    now = { start, ends: [], endings: [] };
  };
  for (const [i, { marks }] of bars.entries()) {
    const later = marks.has('end2') || marks.has('end3');
    if (i > now.start && (marks.has('start') || (now.ends.at(-1)?.at === i - 1 && !later))) close(i);
    if (marks.has('end1') || later) now.endings.push(i);
    if (marks.has('repeat')) now.ends.push({ at: i, times: marks.get('repeat') });
  }
  sections.push(now);
  return sections.filter(({ ends }) => ends.length).map((section) => {
    const total = section.ends.reduce((sum, { times }) => sum + times - 1, 1);
    let covered = 0;
    const endings = section.endings.map((at, i) => {
      const end = section.ends.find((item) => item.at >= at && item.at < (section.endings[i + 1] ?? Infinity));
      covered = end ? covered + end.times - 1 : Infinity;
      return { at, until: covered };
    });
    return { ...section, total, endings, after: section.ends.at(-1).at + 1 };
  });
}

function play(bars, again) {
  const sections = sectionsOf(bars);
  const pass = new Map();
  const used = new Set();
  const order = [];
  let jumped = false;
  let via;
  for (let i = 0; i < bars.length && order.length < MAX_BARS;) {
    // 괄호 앞에 오면 이번이 몇 번째인지에 맞는 괄호로 간다.
    const branch = sections.find(({ endings }) => endings[0]?.at === i);
    if (branch) {
      const turn = pass.get(branch) ?? 1;
      const target = branch.endings.find(({ until }) => turn <= until)?.at ?? branch.after;
      if (target !== i) {
        i = target;
        via = 'ending';
        continue;
      }
    }
    const { marks } = bars[i];
    order.push({ index: i, via });
    via = undefined;
    const section = sections.find(({ ends }) => ends.some(({ at }) => at === i));
    if (section && (pass.get(section) ?? 1) < section.total) {
      pass.set(section, (pass.get(section) ?? 1) + 1);
      i = section.start;
      via = 'repeat';
      continue;
    }
    if (jumped && marks.has('fine')) break;
    const coda = jumped && marks.has('tocoda') ? bars.findIndex((bar, at) => at > i && bar.marks.has('coda')) : -1;
    if (coda >= 0) {
      i = coda;
      via = 'coda';
      continue;
    }
    const back = ['ds', 'dc'].find((kind) => marks.has(kind));
    if (back && !used.has(i)) {
      used.add(i);
      jumped = true;
      if (again) pass.clear();
      via = back;
      i = back === 'dc' ? 0 : Math.max(0, bars.findLastIndex((bar, at) => at <= i && bar.marks.has('segno')));
      continue;
    }
    i++;
  }
  return order;
}

// 연주하는 줄마다 번호(no), 마디 번호(nums), 어떻게 왔는지(via)를 함께 준다.
export function expand(lines, again = false) {
  const bars = flatten(lines);
  const firsts = lines.map((_, i) => lines.slice(0, i).reduce((sum, { count }) => sum + count, 0));
  const rows = [];
  for (const { index, via } of play(bars, again)) {
    const { line, bar } = bars[index];
    const row = rows.at(-1);
    // 괄호만 건너뛴 것은 같은 줄에서 이어서 본다.
    if (row?.line === line && bar > row.bars.at(-1) && (!via || via === 'ending')) row.bars.push(bar);
    else rows.push({ line, bars: [bar], via });
  }
  return rows.map(({ line, bars: played, via }) => {
    const { marks, cells: _, count, ...written } = lines[line];
    const cells = played.map((bar) => cellsOf(lines[line])[bar]);
    if (played.length < count) {
      const x = Math.min(...cells.map((cell) => cell.x));
      written.w = Math.max(...cells.map((cell) => cell.x + cell.w)) - x;
      written.x = x;
    }
    return { ...written, count: played.length, cells, line, played, via, no: line + 1, nums: played.map((bar) => firsts[line] + bar + 1) };
  });
}

// 악보의 마디마다 재생 위치를 모은다. 건너뛰는 마디에도 악보 위의 자리는 있다.
export function printedBars(written, nums, bars) {
  const printed = written.flatMap((line) => cellsOf(line).map((cell) => ({
    line: line.id, box: { ...cell, pageId: line.pageId }, positions: [],
  })));
  for (const [index, num] of nums.entries()) {
    const bar = printed[num - 1];
    if (!bar.positions.length) bar.box = bars[index];
    bar.positions.push(index);
  }
  return printed;
}

export function repeatPasses(written, rows, printed) {
  const sections = new Map(sectionsOf(flatten(written)).map(({ start, after, endings }) =>
    [start + 1, Math.max(after, (endings.at(-1)?.at ?? -1) + 1)]));
  const jumps = new Set();
  for (const { via, nums } of rows) {
    if (via === 'ds' || via === 'dc' || via === 'coda') jumps.add(nums[0]);
  }
  const atStart = new Map();
  for (const num of new Set([...sections.keys(), ...jumps])) {
    const positions = printed[num - 1].positions;
    positions.forEach((index, pass) => atStart.set(index, {
      num,
      text: positions.length > 1 ? `${num}번 마디(시작 마디) · ${pass + 1}/${positions.length}회째` : '',
    }));
  }
  const labels = new Map();
  let active;
  const nums = rows.flatMap(({ nums }) => nums);
  for (const [index, num] of nums.entries()) {
    active = atStart.get(index) ?? active;
    // 괄호는 한 번만 쳐도 반복 구간에 속한다. 세뇨·다카포는 다시 치는 마디까지 표시한다.
    if (!active?.text) continue;
    const inside = num >= active.num && num <= (sections.get(active.num) ?? 0);
    if (inside || (jumps.has(active.num) && printed[num - 1].positions.length > 1)) labels.set(index, active.text);
    else active = undefined;
  }
  return labels;
}

export function barRuns(nums) {
  const runs = [];
  for (const num of nums) {
    const run = runs.at(-1);
    if (run && num === run.last + 1) run.last = num;
    else runs.push({ first: num, last: num });
  }
  return runs;
}

const partial = (row, lines) => row.count < lines[row.line].count;

export function orderText(rows, lines) {
  const groups = [];
  for (const row of rows) {
    const last = groups.at(-1);
    const whole = !partial(row, lines);
    if (last?.whole && whole && !row.via && row.no === last.to + 1) last.to = row.no;
    else groups.push({ from: row.no, to: row.no, whole, row });
  }
  return groups.map(({ from, to, whole, row }) => {
    if (whole) return from === to ? `${from}줄` : `${from}–${to}줄`;
    const bars = row.played.map((bar) => bar + 1);
    const joined = bars.at(-1) - bars[0] === bars.length - 1 && bars.length > 1 ? `${bars[0]}–${bars.at(-1)}` : bars.join('·');
    return `${from}줄(${joined}마디)`;
  }).join(' → ');
}

// 짝이 없는 기호를 쉬운 말로 알려 준다.
export function problemOf(lines) {
  const bars = flatten(lines);
  const at = (kind) => bars.findIndex(({ marks }) => marks.has(kind));
  const has = (kind) => at(kind) >= 0;
  const jump = has('ds') || has('dc');
  if (bars.some(({ marks }, i) => marks.has('ds') && !bars.slice(0, i + 1).some((bar) => bar.marks.has('segno')))) return 'D.S.가 돌아갈 세뇨를 앞쪽 마디에 넣어 주세요.';
  if (has('segno') && !has('ds')) return '세뇨로 돌아오라는 D.S.를 넣어 주세요.';
  if (bars.some(({ marks }, i) => marks.has('tocoda') && !bars.slice(i + 1).some((bar) => bar.marks.has('coda')))) return 'To Coda에서 건너뛸 코다를 뒤쪽 마디에 넣어 주세요.';
  if (has('coda') && !has('tocoda')) return '코다로 건너뛰는 자리에 To Coda를 넣어 주세요.';
  if ((has('tocoda') || has('fine')) && !jump) return 'To Coda와 Fine은 D.C.나 D.S.로 돌아온 뒤에 쓰입니다. D.C.나 D.S.를 넣어 주세요.';
  const sections = sectionsOf(bars);
  if (bars.some(({ marks }, i) => marks.has('start') && !sections.some(({ start }) => start === i))) return '도돌이표 시작에 맞는 도돌이표 끝을 넣어 주세요.';
  const covered = new Set(sections.flatMap(({ endings }) => endings.map((ending) => ending.at)));
  for (const [i, { marks }] of bars.entries()) {
    if (!['end1', 'end2', 'end3'].some((kind) => marks.has(kind))) continue;
    if (!covered.has(i)) return '1번 괄호가 끝나는 마디에 도돌이표 끝을 넣어 주세요.';
    const { endings, ends } = sections.find((section) => section.endings.some((ending) => ending.at === i));
    if (!bars[endings[0].at].marks.has('end1')) return '1번 괄호가 시작하는 마디도 표시해 주세요.';
    if (ends[0].at < endings[0].at || (endings.length > 1 && endings[0].until === Infinity)) return '1번 괄호가 끝나는 마디에 도돌이표 끝을 넣어 주세요.';
  }
  return '';
}

// 사진의 같은 줄과 같은 마디를 가리키고, 연주 순서도 같아야 시각을 옮긴다.
export function redrawRows(written, photo, drawn, again, bars) {
  if (problemOf(photo) || problemOf(written) || problemOf(drawn)) return null;
  if (!written.length && !bars.length) return expand(drawn, again);

  const nearby = (a, b) => {
    const overlap = (start, size, other, otherSize) =>
      Math.min(start + size, other + otherSize) - Math.max(start, other);
    return overlap(a.x, a.w, b.x, b.w) >= Math.max(a.w, b.w) * 0.55 &&
      overlap(a.y, a.h, b.y, b.h) >= Math.min(a.h, b.h) * 0.65;
  };
  if (written.length !== photo.length || photo.length !== drawn.length ||
      written.some((line, i) => {
        const read = photo[i];
        return line.pageId !== read.pageId || line.count !== read.count || read.count !== drawn[i].count ||
          !cellsOf(line).every((cell, j) => nearby(cell, cellsOf(read)[j]));
      })) return null;

  const before = expand(written, again);
  const after = expand(drawn, again);
  if (before.length !== after.length || before.some(({ nums, via }, i) =>
    nums.join() !== after[i].nums.join() || via !== after[i].via)) return null;

  if (bars.length) {
    const cells = before.flatMap(({ pageId, cells }) => cells.map((cell) => ({ ...cell, pageId })));
    if (bars.length !== cells.length || bars.some((bar, i) =>
      bar.pageId !== cells[i].pageId || !nearby(bar, cells[i]))) return null;
  }
  return after;
}
