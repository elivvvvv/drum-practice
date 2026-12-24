import assert from 'node:assert/strict';
import test from 'node:test';
import { expand, groupsOf, orderText, playedGroups, problemOf } from '../repeats.js';

// '1:start 4:repeat' → 한 줄 4마디인 악보의 마디 번호에 기호를 붙인다.
function score(bars, marks = '', perLine = 4) {
  const lines = Array.from({ length: bars / perLine }, (_, i) => ({ pageId: 'p', x: 0, y: i / 10, w: 1, h: 0.05, count: perLine, marks: [] }));
  for (const item of marks.split(' ').filter(Boolean)) {
    const [bar, kind, times] = item.split(':');
    lines[Math.floor((bar - 1) / perLine)].marks.push({ bar: (bar - 1) % perLine, kind, ...times && { times: Number(times) } });
  }
  return lines;
}
const played = (lines, again) => expand(lines, again).flatMap(({ nums }) => nums).join(' ');
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i).join(' ');

for (const [name, bars, marks, expected, again] of [
  ['기호 없음', 8, '', range(1, 8)],
  ['도돌이표', 8, '5:start 8:repeat', `${range(1, 8)} ${range(5, 8)}`],
  ['시작 표시 없는 도돌이표', 8, '4:repeat', `${range(1, 4)} ${range(1, 8)}`],
  ['이어진 도돌이표 둘', 8, '4:repeat 8:repeat', `${range(1, 4)} ${range(1, 8)} ${range(5, 8)}`],
  ['세 번 반복', 4, '3:start 4:repeat:3', '1 2 3 4 3 4 3 4'],
  ['한 마디 반복', 4, '2:start 2:repeat', '1 2 2 3 4'],
  ['1·2번 괄호', 8, '1:start 4:end1 4:repeat 5:end2', '1 2 3 4 1 2 3 5 6 7 8'],
  ['줄 가운데 괄호', 4, '1:start 3:end1 3:repeat 4:end2', '1 2 3 1 2 4'],
  ['2번 괄호 표시가 없어도', 8, '4:end1 4:repeat', '1 2 3 4 1 2 3 5 6 7 8'],
  ['1·2번 같은 괄호, 3번 괄호', 4, '2:end1 2:repeat:3 3:end3', '1 2 1 2 1 3 4'],
  ['1·2·3번 괄호', 4, '2:end1 2:repeat 3:end2 3:repeat 4:end3', '1 2 1 3 1 4'],
  ['다카포', 8, '8:dc', `${range(1, 8)} ${range(1, 8)}`],
  ['D.C. al Fine', 8, '4:fine 8:dc', `${range(1, 8)} ${range(1, 4)}`],
  ['D.S. al Coda', 12, '3:segno 6:tocoda 8:ds 9:coda', `${range(1, 8)} ${range(3, 6)} ${range(9, 12)}`],
  ['D.S. 뒤에는 마지막 괄호로', 12, '1:segno 1:start 4:end1 4:repeat 5:end2 6:tocoda 8:ds 9:coda', `1 2 3 4 1 2 3 5 6 7 8 1 2 3 5 6 ${range(9, 12)}`],
  ['D.S. 뒤에도 도돌이표', 8, '1:segno 1:start 2:repeat 8:ds', `1 2 ${range(1, 8)} 1 2 ${range(1, 8)}`, true],
  ['코다 안의 도돌이표는 그대로', 8, '2:tocoda 4:dc 5:coda 5:start 6:repeat', `1 2 3 4 1 2 5 6 ${range(5, 8)}`],
  ['2번 괄호 안의 D.S.', 8, '2:segno 3:end1 4:repeat 5:end2 6:ds', '1 2 3 4 1 2 5 6 2 5 6 7 8'],
]) {
  test(name, () => {
    const lines = score(bars, marks);
    assert.equal(problemOf(lines), '');
    assert.equal(played(lines, again), expected);
  });
}

test('짝이 없는 기호를 알려 준다', () => {
  for (const [marks, message] of [
    ['4:ds', /세뇨/], ['5:segno 4:ds', /세뇨/], ['2:segno', /D\.S\./], ['2:tocoda 4:dc', /코다/], ['5:coda', /To Coda/],
    ['2:fine', /D\.C\./], ['2:start', /도돌이표 끝/], ['3:end1', /도돌이표 끝/], ['3:repeat 4:end2', /1번 괄호/], ['3:end1 4:end2 5:repeat', /도돌이표 끝/],
  ]) assert.match(problemOf(score(8, marks)), message, marks);
});

test('연주하는 줄은 악보의 칸과 번호를 지킨다', () => {
  const lines = score(8, '1:start 3:end1 3:repeat 4:end2 8:dc');
  const rows = expand(lines);
  assert.equal(orderText(rows, lines), '1줄(1–3마디) → 1줄(1·2·4마디) → 2줄 → 1줄(1·2·4마디) → 2줄');
  assert.deepEqual(rows.map(({ via }) => via), [undefined, 'repeat', undefined, 'dc', undefined]);
  assert.deepEqual([rows[0].x, rows[0].w, rows[1].w], [0, 0.75, 1]);
  assert.deepEqual(rows[1].cells.map(({ x }) => x), [0, 0.25, 0.75]);
  const plain = score(12);
  assert.equal(orderText(expand(plain), plain), '1–3줄');
  assert.ok(expand(score(4, '1:start 4:repeat:8 4:dc'), true).length < 2000);
});

test('마디 수가 다른 큰 칸과 일부만 연주한 칸', () => {
  const widths = [0.05, 0.05, 0.05, 0.05, 0.1, 0.1, 0.1, 0.5];
  let x = 0;
  const cells = widths.map((w) => ({ x: (x += w) - w, y: 0, w, h: 0.1 }));
  const line = { pageId: 'p', x: 0, y: 0, w: 1, h: 0.1, count: 8, groups: [4, 3, 1], cells };
  assert.deepEqual(groupsOf(line).map(({ first, count, w }) => [first, count, Number(w.toFixed(3))]), [[0, 4, 0.2], [4, 3, 0.3], [7, 1, 0.5]]);
  assert.deepEqual(playedGroups(line, [2, 3, 7]).map(({ index, offset, count }) => [index, offset, count]), [[0, 0, 4], [2, 2, 1]]);
  assert.equal(groupsOf({ ...line, groups: undefined, cells: undefined }).length, 1);
});
