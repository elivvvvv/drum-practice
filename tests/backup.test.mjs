import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pack, rekey, unpack } from '../backup.js';
import { MissingSourceError } from '../db.js';
import { wavOf } from '../drill-sound.js';

test('WAV 드릴과 기존 곡을 함께 백업해 형식과 원본 소리를 복원한다', async () => {
  const original = bundle();
  let id = 0;
  const [drill] = rekey([original], () => `드릴 ${++id}`);
  const wav = wavOf(Float32Array.of(0, 1, -1));
  Object.assign(drill.assets[2], { mime: wav.type, blob: wav });
  const [old, restored] = await unpack(pack([original, drill]));
  assert.deepEqual(old.song, original.song);
  assert.deepEqual(restored.song, drill.song);
  assert.deepEqual(restored.bars, drill.bars);
  assert.equal(restored.assets[2].mime, 'audio/wav');
  assert.equal(restored.assets[2].blob.type, 'audio/wav');
  assert.deepEqual(await restored.assets[2].blob.arrayBuffer(), await wav.arrayBuffer());
});

function bundle() {
  return {
    song: {
      id: '곡', title: '드럼 연습', pageIds: ['p2', 'p1'], mediaId: 'media',
      loop: { a: 10, b: 14.3, rate: 0.7, prepSec: 2 },
    },
    assets: [
      { id: 'p1', mime: 'image/png', blob: new Blob([Uint8Array.of(0, 255)]) },
      { id: 'p2', mime: 'image/jpeg', blob: new Blob(['jpg']) },
      { id: 'media', mime: 'video/mp4', blob: new Blob(['mp4']) },
    ],
    bars: [{
      id: 'bar', songId: '곡', pageId: 'p2', x: 0.25, y: 0.25, w: 0.5, h: 0.25,
      start: 10, end: 14.3, joinsNext: false,
    }],
  };
}

test('DRUM 헤더와 한글 곡명, 악보 순서, 마디, 반복 설정, 원본 바이트를 왕복한다', async () => {
  const original = bundle();
  const box = { x: 0, y: 0.2, w: 1, h: 0.1 };
  const line = { ...box, pageId: 'p2', count: 3, groups: [2, 1],
    cells: [0, 0.2, 0.4].map((x, i) => ({ ...box, x, w: i === 2 ? 0.6 : 0.2 })) };
  original.song.score = { lines: [line] };
  original.bars = line.cells.map((cell, i) => ({ ...original.bars[0], ...cell, id: `bar-${i}`,
    start: 10 + i, end: i === 2 ? 14.3 : null, joinsNext: i < 2 }));
  original.song.loop.weak = [{ page: 0, x: 0.3, y: 0.25 }];
  original.song.barMemos = [{ page: 0, x: 0.3, y: 0.25, text: '킥 주의' }];
  const strokes = [{ color: '#430001', points: [[0.25, 0.25, 0.05]] }];
  original.song.notes = { p2: strokes };
  let id = 0;
  const [second] = rekey([bundle()], () => `추가 ${++id}`);
  second.song.title = '두 번째 곡';
  second.song.scoreView = 'page';
  second.assets[2].blob = new Blob(['두 번째 음원']);
  const file = pack([original, second]);
  const header = new DataView(await file.slice(0, 10).arrayBuffer());
  assert.equal(await file.slice(0, 4).text(), 'DRUM');
  assert.equal(header.getUint16(4, true), 1);
  const bodyBytes = [...original.assets, ...second.assets].reduce((sum, { blob }) => sum + blob.size, 0);
  assert.equal(10 + header.getUint32(6, true) + bodyBytes, file.size);

  const restored = await unpack(file);
  assert.equal(restored.length, 2);
  const [grouped, rekeyed] = rekey(restored, () => `복원 ${++id}`);
  assert.deepEqual(grouped.song.score.lines, [{ ...line, pageId: grouped.song.pageIds[0] }]);
  assert.deepEqual(grouped.song.barMemos, original.song.barMemos);
  assert.deepEqual(grouped.song.loop, original.song.loop);
  assert.deepEqual(grouped.song.notes[grouped.song.pageIds[0]], strokes);
  assert.equal(rekeyed.song.scoreView, 'page');
  for (const [index, expected] of [original, second].entries()) {
    const { song, bars, assets } = restored[index];
    assert.deepEqual(song, expected.song);
    assert.deepEqual(bars, expected.bars);
    for (const [assetIndex, { id, mime, blob }] of assets.entries()) {
      const source = expected.assets[assetIndex];
      assert.equal(id, source.id);
      assert.equal(mime, source.mime);
      assert.equal(blob.type, mime);
      assert.deepEqual(await blob.arrayBuffer(), await source.blob.arrayBuffer());
    }
  }
  assert.deepEqual(await unpack(pack([])), []);
});

test('원본 사진이 빠지면 곡 이름과 이유를 안내하고 전체 백업을 중단한다', async () => {
  const healthy = bundle();
  let id = 0;
  const [missing] = rekey([healthy], () => `추가 ${++id}`);
  missing.song.title = '원본이 없는 악보';
  const sourceIds = ['source-a', 'source-b'];
  const row = { crop: { x: 0, y: 0, w: 1, h: 0.2 }, bars: [{ src: 0, span: 1, symbol: '', signs: [], notes: [] }] };
  missing.song.printed = { sourceIds, meter: '4/4', bpm: 120, beats: 4, pages: [[row], [row]] };
  const sources = sourceIds.map((id) => ({ id, mime: 'image/jpeg', blob: new Blob(['사진'], { type: 'image/jpeg' }) }));
  missing.assets.push(sources[0], undefined);
  const snapshot = structuredClone(missing);
  assert.throws(() => pack([healthy, missing]), {
    constructor: MissingSourceError, message: '「원본이 없는 악보」 곡의 원본 사진 파일이 없습니다.',
  });
  assert.deepEqual(missing, snapshot);
  missing.assets[missing.assets.length - 1] = sources[1];
  assert.deepEqual((await unpack(pack([healthy, missing])))[1].song, missing.song);
});

test('원본은 읽지 않고 헤더와 JSON 조각만 읽는다', async () => {
  const original = bundle();
  const unreadable = () => assert.fail('원본 전체를 읽었다');
  for (const { blob } of original.assets) blob.arrayBuffer = unreadable;
  const file = pack([original]);
  const header = new DataView(await file.slice(0, 10).arrayBuffer());
  const bodyStart = 10 + header.getUint32(6, true);
  const slice = file.slice.bind(file);
  file.arrayBuffer = file.text = file.stream = unreadable;
  file.slice = (start, end, type) => {
    const part = slice(start, end, type);
    if (end > bodyStart) part.arrayBuffer = part.text = part.stream = unreadable;
    return part;
  };

  const [restored] = await unpack(file);
  assert.deepEqual(restored.assets.map(({ blob }) => blob.size), [2, 3, 3]);
});

async function editMetadata(file, edit) {
  const header = new DataView(await file.slice(0, 10).arrayBuffer());
  const bodyStart = 10 + header.getUint32(6, true);
  const metadata = JSON.parse(await file.slice(10, bodyStart).text());
  edit(metadata);
  const json = new TextEncoder().encode(JSON.stringify(metadata));
  header.setUint32(6, json.byteLength, true);
  return new Blob([header.buffer, json, file.slice(bodyStart)]);
}

test('겹친 바이트 범위, 중복 ID, 잘못된 참조와 과도한 JSON 길이를 거부한다', async () => {
  const file = pack([bundle()]);
  const invalidEdits = [
    ([entry]) => { entry.assets[1].offset = 1; },
    ([entry]) => { entry.assets[1].length = -1; },
    ([entry]) => { entry.bars[0].pageId = 'missing'; },
    (entries) => { entries.push({ ...entries[0], assets: [] }); },
  ];
  for (const edit of invalidEdits) await assert.rejects(unpack(await editMetadata(file, edit)));

  const header = new DataView(await file.slice(0, 10).arrayBuffer());
  header.setUint32(6, 0xffffffff, true);
  const oversized = new Blob([header.buffer]);
  Object.defineProperty(oversized, 'size', { value: 10 + 0xffffffff });
  await assert.rejects(unpack(oversized), /곡 정보 길이/);
});

test('모든 ID와 참조를 새 값으로 바꾸며 입력은 유지한다', () => {
  const original = bundle();
  let id = 0;
  const [copy] = rekey([original], () => `새 ID ${++id}`);
  assert.equal(id, 5);
  assert.equal(copy.song.mediaId, copy.assets[2].id);
  assert.deepEqual(copy.song.pageIds, [copy.assets[1].id, copy.assets[0].id]);
  assert.equal(copy.bars[0].songId, copy.song.id);
  assert.equal(copy.bars[0].pageId, copy.song.pageIds[0]);
  assert.match(copy.bars[0].id, /^새 ID /);
  assert.strictEqual(copy.assets[0].blob, original.assets[0].blob);
  assert.deepEqual(original.song.pageIds, ['p2', 'p1']);
  assert.equal(original.bars[0].songId, '곡');
});

test('만드는 중인 곡은 줄 표시와 친 시각까지 백업하고 악보 연결을 새 ID로 바꾼다', async () => {
  const original = bundle();
  original.bars = [];
  original.song.draft = { lines: [
    { pageId: 'p2', x: 0, y: 0.1, w: 1, h: 0.1, count: 4, start: null },
    { pageId: 'p1', x: 0, y: 0.1, w: 1, h: 0.1, count: 4, start: 3.5 },
    { pageId: 'p1', x: 0, y: 0.3, w: 1, h: 0.1, count: 2, start: null },
  ] };
  const [restored] = await unpack(pack([original]));
  assert.deepEqual(restored.song.draft, original.song.draft);
  let id = 0;
  const [copy] = rekey([restored], () => `새 ${++id}`);
  const [firstPage, secondPage] = copy.song.pageIds;
  assert.deepEqual(copy.song.draft.lines.map(({ pageId }) => pageId), [firstPage, secondPage, secondPage]);
  assert.doesNotThrow(() => pack([copy]));
  assert.equal(original.song.draft.lines[0].pageId, 'p2');
  original.song.draft.lines[0].pageId = 'missing';
  assert.throws(() => pack([original]), /줄 표시/);
});
