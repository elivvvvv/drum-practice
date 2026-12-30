import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateBundle } from '../db.js';

function bundle() {
  return {
    song: {
      id: 'song', title: '드럼 연습', pageIds: ['p2', 'p1'], mediaId: 'media',
      loop: { a: null, b: null, rate: 1, prepSec: 0 },
    },
    assets: [
      { id: 'p1', mime: 'image/png', blob: new Blob(['png']) },
      { id: 'p2', mime: 'image/jpeg', blob: new Blob(['jpg']) },
      { id: 'media', mime: 'audio/mpeg', blob: new Blob(['mp3']) },
    ],
    bars: [],
  };
}

test('악보 순서를 유지하고 검증 중 원본 미디어를 읽지 않는다', () => {
  const entry = bundle();
  entry.assets[2].blob.arrayBuffer = () => assert.fail('원본 미디어를 읽었다');

  assert.equal(validateBundle(entry), undefined);
  assert.deepEqual(entry.song.pageIds, ['p2', 'p1']);
});

test('없는 미디어를 참조하는 곡을 거부한다', () => {
  const entry = bundle();
  entry.song.mediaId = 'missing';

  assert.throws(() => validateBundle(entry), /소리나 영상의 형식/);
});

test('악보가 없는 곡을 거부한다', () => {
  const entry = bundle();
  entry.song.pageIds = [];

  assert.throws(() => validateBundle(entry), /악보/);
});

test('중복 에셋 ID와 지원하지 않는 미디어 형식을 거부한다', () => {
  const duplicate = bundle();
  duplicate.assets[1].id = 'p1';
  assert.throws(() => validateBundle(duplicate), /중복/);

  const unsupported = bundle();
  unsupported.assets[2].mime = 'audio/ogg';
  assert.throws(() => validateBundle(unsupported), /소리나 영상의 형식/);
});

test('곡의 악보를 참조하는 마디만 허용한다', () => {
  const entry = bundle();
  entry.bars.push({
    id: 'bar', songId: 'song', pageId: 'p2', x: 0.25, y: 0.25, w: 0.5, h: 0.25,
    start: 10, end: null, joinsNext: true,
  });
  assert.doesNotThrow(() => validateBundle(entry));

  entry.bars[0].pageId = 'missing';
  assert.throws(() => validateBundle(entry), /마디/);
});

test('약한 마디는 곡의 쪽 순번과 쪽 안의 좌표만 받는다', () => {
  const entry = bundle();
  const point = { page: 1, x: 0, y: 1 };
  for (const weak of [undefined, [], [point]]) {
    entry.song.loop.weak = weak;
    assert.doesNotThrow(() => validateBundle(entry));
  }
  const invalid = [
    { page: -1 }, { page: 0.5 }, { page: 2 }, { page: 'p1' }, { x: -0.1 }, { x: NaN }, { y: 1.1 }, { y: Infinity },
  ].map((change) => [{ ...point, ...change }]);
  for (const weak of [null, point, [null], ...invalid]) {
    entry.song.loop.weak = weak;
    assert.throws(() => validateBundle(entry), /약한 마디 위치/);
  }
});

test('마디 메모는 선택 필드이며 유효한 좌표와 200자 이하의 글을 받는다', () => {
  const entry = bundle();
  const point = { page: 1, x: 0, y: 1, text: '<b>왼손</b>' };
  for (const memos of [undefined, [], [point]]) {
    entry.song.barMemos = memos;
    assert.doesNotThrow(() => validateBundle(entry));
  }
  const invalid = [{ page: 2 }, { x: NaN }, { y: 1.1 }, { text: '  ' }, { text: 3 }, { text: '가'.repeat(201) }];
  for (const memos of [null, point, [null], ...invalid.map((change) => [{ ...point, ...change }])]) {
    entry.song.barMemos = memos;
    assert.throws(() => validateBundle(entry), /마디 메모/);
  }
});

test('줄의 마디 수는 초안과 반복 악보에서 1~64 정수만 허용한다', () => {
  const entry = bundle();
  const line = { pageId: 'p1', x: 0, y: 0, w: 1, h: 0.1, count: 64 };
  entry.song.draft = { lines: [{ ...line, start: null }] };
  entry.song.score = { lines: [line] };
  assert.doesNotThrow(() => validateBundle(entry));

  for (const count of [0, 7.5, 65]) {
    entry.song.draft.lines[0].count = count;
    assert.throws(() => validateBundle(entry), /줄 표시/);
    entry.song.draft.lines[0].count = 64;
    line.count = count;
    assert.throws(() => validateBundle(entry), /반복 기호/);
  }
});

test('큰 칸의 마디 수 합과 마디 좌표를 검사한다', () => {
  const entry = bundle();
  const box = { x: 0, y: 0.2, w: 1, h: 0.1 };
  const line = { ...box, pageId: 'p1', count: 8, groups: [4, 3, 1],
    cells: Array.from({ length: 8 }, (_, i) => ({ ...box, x: i / 8, w: 1 / 8 })) };
  entry.song.score = { lines: [line] };
  assert.doesNotThrow(() => validateBundle(entry));
  const invalid = [
    { groups: [4, 3] }, { groups: [4, 3, 1, 0] }, { groups: [4.5, 2.5, 1] },
    { groups: [9, -1] }, { groups: [4, , 4] }, { groups: '4,3,1' },
    { groups: [64, 1], count: 65 }, { cells: undefined }, { cells: line.cells.slice(1) },
  ];
  for (const change of invalid) {
    entry.song.score.lines = [{ ...line, ...change }];
    assert.throws(() => validateBundle(entry), /반복 기호/);
  }
  entry.song.score.lines = [{ ...line, groups: undefined }];
  assert.doesNotThrow(() => validateBundle(entry));
});
