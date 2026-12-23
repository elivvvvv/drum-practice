import assert from 'node:assert/strict';
import test from 'node:test';
import { rekey } from '../backup.js';
import { inkPath, inkPoint, touchesInk, validateNotes } from '../ink.js';

test('세게 누를수록 굵고, 가장 살살 써도 보인다', () => {
  const widths = [0, 0.3, 1].map((force) => inkPoint(0, 0, force)[2]);
  assert.deepEqual(widths, [1.7, 3.9, 9]);
});

test('점 하나도, 같은 자리에 머문 획도 그려진다', () => {
  for (const points of [[[5, 5, 2]], [[5, 5, 2], [5, 5, 3]], [[0, 0, 2], [9, 0, 3], [9, 9, 4]]]) {
    assert.match(inkPath(points), /^M/);
    assert.doesNotMatch(inkPath(points), /NaN|Infinity/);
  }
});

test('지우개는 점이 드문 획의 가운데에도 닿고, 떨어진 곳은 지우지 않는다', () => {
  const stroke = { points: [[0, 0, 2], [200, 0, 2]] };
  assert.equal(touchesInk(stroke, 100, 10), true);
  assert.equal(touchesInk(stroke, 100, 30), false);
  assert.equal(touchesInk({ points: [[5, 5, 2]] }, 6, 6), true);
});

test('없는 쪽이나 깨진 획은 받지 않고, 복사한 곡은 새 쪽 ID로 필기를 옮긴다', () => {
  const stroke = { color: '#d3261c', points: [[1, 2, 3]] };
  const song = { pageIds: ['p'] };
  assert.doesNotThrow(() => validateNotes(song, undefined));
  assert.doesNotThrow(() => validateNotes(song, { p: [stroke] }));
  for (const notes of [{ x: [stroke] }, { p: [{ ...stroke, color: 'red' }] }, { p: [{ ...stroke, points: [[1, null, 3]] }] }]) {
    assert.throws(() => validateNotes(song, notes), /필기/);
  }
  let id = 0;
  const [copy] = rekey([{ song: { id: 's', pageIds: ['p'], mediaId: 'm', notes: { p: [stroke] } }, assets: [{ id: 'p' }, { id: 'm' }], bars: [] }], () => `새 ${++id}`);
  assert.deepEqual(copy.song.notes, { [copy.song.pageIds[0]]: [stroke] });
});
