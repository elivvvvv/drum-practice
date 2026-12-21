import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pack, rekey, unpack } from '../backup.js';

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
  const [, rekeyed] = rekey(restored, () => `복원 ${++id}`);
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

test('복원 화면은 잘린 파일을 저장하지 않고 같은 백업을 매번 새 곡으로 한 번에 추가한다', async (t) => {
  const nodes = new Map();
  const transactions = [];
  const stored = bundle();
  function element(tag) {
    return {
      tag, children: [], files: [], listeners: {},
      closest() { return {}; },
      addEventListener(type, listener) { this.listeners[type] = listener; },
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
    };
  }
  const document = {
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, element());
      return nodes.get(selector);
    },
    createElement: element,
  };
  const indexedDB = {
    open() {
      const request = { result: {
        transaction(stores, mode) {
          const records = { songs: [], assets: [], bars: [] };
          const tx = {
            objectStore(name) {
              return {
                getAll: () => ({ result: [stored.song] }),
                index(indexName) {
                  assert.equal(name, 'bars');
                  assert.equal(indexName, 'songId');
                  return { count: (id) => ({ result: stored.bars.filter((bar) => bar.songId === id).length }) };
                },
                add: (record) => records[name].push(record),
              };
            },
          };
          if (mode === 'readwrite') transactions.push(records);
          queueMicrotask(() => tx.oncomplete());
          return tx;
        },
      } };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  Object.assign(globalThis, { document, indexedDB });
  t.after(() => { delete globalThis.document; delete globalThis.indexedDB; });
  await import('../app.js');
  const input = document.querySelector('#restore-file');
  const list = document.querySelector('#song-list');
  const [songRow] = list.children;
  const [songButton] = songRow.children;
  assert.equal(songButton.tag, 'button');
  assert.deepEqual(songButton.children.map((child) => child.textContent), ['드럼 연습', '마디 1개']);
  const file = pack([bundle()]);

  input.files = [file.slice(0, -1)];
  await input.listeners.change();
  assert.equal(transactions.length, 0);

  for (let attempt = 0; attempt < 2; attempt++) {
    input.files = [file];
    await input.listeners.change();
  }
  assert.equal(transactions.length, 2);
  assert.deepEqual(list.children.map((row) => row.children[0].children[1].textContent),
    ['마디 1개', '마디 1개', '마디 1개']);
  const ids = new Set();
  for (const { songs, assets, bars } of transactions) {
    assert.equal(songs.length, 1);
    assert.equal(assets.length, 3);
    assert.equal(bars.length, 1);
    const [song] = songs;
    assert.equal(bars[0].songId, song.id);
    assert.equal(bars[0].pageId, song.pageIds[0]);
    assert.ok(assets.some(({ id }) => id === song.pageIds[0]));
    for (const { id } of [...songs, ...assets, ...bars]) ids.add(id);
  }
  assert.equal(ids.size, 10);
});
