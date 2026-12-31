import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { chartBundle, finishPrintedSheet, layoutChart, printedSheet, readChart, readSheetBatch, replaceChartPages, replaceSheetPages, sheetBundle, sheetScore } from '../chart.js';
import { MissingSourceError, validateBundle } from '../db.js';
import { wavOf } from '../drill-sound.js';
import { describeSong, syncSongs, SyncError } from '../sync.js';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const DELETED = '{"deleted":true}';

// server.py와 같은 규칙으로 답하는 가짜 서버
function makeServer(t) {
  const server = { songs: new Map(), files: new Map(), down: false, loseReply: false, uploads: 0 };
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, { method, body, headers }) => {
    if (server.down) throw new TypeError('offline');
    if (headers['X-Key'] !== 'key') return new Response('{}', { status: 401 });
    const [, kind, id] = /\/drum\/sync(?:\/(songs|files)\/(.+))?$/.exec(url);
    const rev = (name) => (server.songs.has(name) ? sha(server.songs.get(name)) : '');
    if (!kind) {
      return Response.json({
        songs: Object.fromEntries([...server.songs.keys()].map((name) => [name, rev(name)])),
        files: Object.fromEntries([...server.files].map(([name, blob]) => [name, blob.size])),
      });
    }
    if (method === 'GET') return new Response(server[kind].get(id), { status: server[kind].has(id) ? 200 : 404 });
    if (kind === 'files') {
      server.uploads++;
      if (server.breakUpload) throw new TypeError('cut');
      server.files.set(id, body);
      return Response.json({});
    }
    const record = JSON.parse(body);
    if (!record.deleted && !record.assets.every((asset) => server.files.get(asset.id)?.size === asset.size)) return new Response('{}', { status: 422 });
    if (rev(id) !== sha(body) && rev(id) !== (headers['X-Base'] ?? '')) return Response.json({}, { status: 409 });
    server.songs.set(id, body);
    if (server.loseReply) throw new TypeError('lost');
    return Response.json({});
  };
  return server;
}

function makeDevice() {
  const songs = new Map();
  const repo = {
    list: async () => [...songs.values()].map(({ song }) => song),
    load: async (id) => {
      if (!songs.has(id)) throw new Error('없음');
      return { ...songs.get(id), bars: songs.get(id).bars.toSorted((a, b) => a.start - b.start) };
    },
    saveSong: async (bundle) => { validateBundle(bundle); songs.set(bundle.song.id, { ...bundle, bars: bundle.bars.toSorted((a, b) => a.start - b.start) }); },
    addAll: async (bundles) => { for (const bundle of bundles) await repo.saveSong(bundle); },
    deleteSong: async (id) => { songs.delete(id); },
    setStar: async (id, on) => {
      const { star, ...song } = songs.get(id).song;
      songs.set(id, { ...songs.get(id), song: on ? { ...song, star: true } : song });
    },
  };
  const device = {
    songs, repo, state: { base: {}, sent: {}, removed: [] }, open: new Set(), beforeLock: null,
    once: () => syncSongs({
      repo, state: device.state, saveState() {}, connection: { endpoint: 'https://mac/drum/mp3', key: 'key' },
      lock: async (id, work) => { device.beforeLock?.(); if (!device.open.has(id)) await work(); },
    }),
    async sync() {
      let result;
      for (let i = 0; i < 4 && (!result || result.again); i++) result = await device.once();
      assert.equal(result.failure, null);
    },
    edit(id, change) {
      const next = structuredClone({ song: songs.get(id).song, bars: songs.get(id).bars });
      change(next);
      songs.set(id, { ...songs.get(id), ...next });
    },
    remove(id) { device.state.removed.push(id); songs.delete(id); },
    titles: () => [...songs.values()].map(({ song }) => song.title).sort(),
    async add(title, sound = new Blob([`${title} sound`], { type: 'audio/mpeg' })) {
      const [id, page, media] = [randomUUID(), randomUUID(), randomUUID()];
      await repo.addAll([{
        song: { id, title, pageIds: [page], mediaId: media, loop: { a: null, b: null, rate: 1, prepSec: 0 } },
        assets: [{ id: page, mime: 'image/png', blob: new Blob([`${title} page`], { type: 'image/png' }) },
          { id: media, mime: sound.type, blob: sound }],
        bars: [0, 1].map((i) => ({ id: randomUUID(), songId: id, pageId: page, x: i / 2, y: 0, w: 0.5, h: 0.1, start: i * 2 + 0.123456789, end: null, joinsNext: true })),
      }]);
      return id;
    },
  };
  return device;
}

const setRate = (rate) => ({ song }) => { song.loop.rate = rate; };
const setStart = (start) => ({ bars }) => { bars[0].start = start; };

function printedBundle() {
  const file = (mime) => ({ id: randomUUID(), mime, blob: new Blob(['file'], { type: mime }) });
  const [source, page, media] = [file('image/jpeg'), file('image/png'), file('audio/mpeg')];
  const raw = { meter: '4/4', lines: [{ page: 1, top: .2, bottom: .3, measures: [{ left: .1, right: .9, bars: 1 }] }] };
  const structure = printedSheet(raw, [source]);
  const read = readSheetBatch(structure.rows, { meter: '4/4', lines: [
    { number: 1, bars: [{ number: 1, notes: [{ tick: 0, dur: 96, on: ['kick'], seen: true }] }] },
  ] }, '4/4');
  const printed = finishPrintedSheet(structure, read.meter, read.rows, [source.id]);
  const song = { id: randomUUID(), title: '그린 악보', pageIds: [page.id], mediaId: media.id,
    loop: { a: null, b: null, rate: 1, prepSec: 0 }, printed, score: sheetScore(printed, '그린 악보', [page.id]) };
  return sheetBundle({ song, pages: [page], sources: [source], media });
}

test('사진 원본도 두 기기에 맞추고 음표를 고칠 때는 바뀐 PNG만 보낸다', async (t) => {
  const { mac, ipad, id: oldId, server } = await pair(t);
  const old = await ipad.repo.load(oldId);
  const first = printedBundle();
  const { song } = first;
  const { printed, mediaId } = song;
  const sourceId = printed.sourceIds[0];
  await mac.repo.addAll([first]);
  await mac.sync();
  await ipad.sync();
  const synced = await ipad.repo.load(song.id);
  assert.deepEqual(synced.song, song);
  assert.equal(await synced.assets[2].blob.text(), 'file');
  const count = server.uploads;
  const changed = structuredClone(printed);
  changed.pages[0][0].bars[0].notes[0].on = ['snare'];
  const newPage = { ...first.assets[0], id: randomUUID() };
  await mac.repo.saveSong(replaceSheetPages(first, changed, [newPage]));
  await mac.sync();
  await ipad.sync();
  const after = await ipad.repo.load(song.id);
  assert.equal(server.uploads, count + 1);
  assert.deepEqual(after.song.printed, changed);
  assert.deepEqual(after.assets.map(({ id }) => id), [newPage.id, mediaId, sourceId]);
  assert.deepEqual(await ipad.repo.load(oldId), old);
});

test('원본 사진이 없는 곡은 안내하고 그 곡의 서버 원본과 동기화 기준은 보존한다', async (t) => {
  const { mac, ipad, server } = await pair(t);
  const bundle = printedBundle();
  const { id, printed } = bundle.song;
  await mac.repo.addAll([bundle]);
  await mac.sync();
  await ipad.sync();
  const sourceId = printed.sourceIds[0];
  const source = server.files.get(sourceId);
  const remote = server.songs.get(id);
  const base = structuredClone(ipad.state.base[id]);
  // IndexedDB에서 원본 사진을 찾지 못하면 해당 파일 자리에 undefined가 온다.
  const local = ipad.songs.get(id);
  local.assets = local.assets.map((asset) => asset.id === sourceId ? undefined : asset);
  ipad.edit(id, ({ song }) => { song.title = '음표를 고친 악보'; });
  const healthy = await ipad.add('원본이 있는 다른 곡');
  const { failure } = await ipad.once();
  assert.ok(failure instanceof MissingSourceError);
  assert.equal(failure.message, '「음표를 고친 악보」 곡의 원본 사진 파일이 없습니다.');
  assert.deepEqual(ipad.state.base[id], base);
  assert.equal(server.songs.get(id), remote);
  assert.equal(server.files.get(sourceId), source);
  assert.deepEqual((await ipad.repo.load(id)).assets, local.assets);
  await mac.sync();
  const copied = await mac.repo.load(healthy);
  assert.equal(copied.song.title, '원본이 있는 다른 곡');
  assert.equal(await copied.assets[0].blob.text(), '원본이 있는 다른 곡 page');
});

async function pair(t) {
  const server = makeServer(t);
  const [mac, ipad] = [makeDevice(), makeDevice()];
  const id = await mac.add('곡');
  await mac.sync();
  await ipad.sync();
  return { server, mac, ipad, id };
}

test('WAV 드릴의 MIME과 파일 바이트를 새 기기에 그대로 보낸다', async (t) => {
  const { server, mac, ipad, id } = await pair(t);
  const old = await ipad.repo.load(id);
  const wav = wavOf(Float32Array.of(0, 0.25, -0.5));
  const drill = await mac.add('새 드릴', wav);
  await mac.sync();
  await ipad.sync();
  const { song, assets } = await ipad.repo.load(drill);
  const sound = assets.find((asset) => asset.id === song.mediaId);
  assert.equal(JSON.parse(server.songs.get(drill)).assets.find(({ id }) => id === song.mediaId).mime, 'audio/wav');
  assert.equal(sound.mime, 'audio/wav');
  assert.equal(sound.blob.type, 'audio/wav');
  assert.deepEqual(await sound.blob.arrayBuffer(), await wav.arrayBuffer());
  assert.deepEqual(await ipad.repo.load(id), old);
});

test('채보를 고치면 같은 크기의 새 PNG를 보내고 기존 곡은 그대로 둔다', async (t) => {
  const { mac, ipad, id, server } = await pair(t);
  const original = await ipad.repo.load(id);
  const chart = readChart({ meter: '4/4', bpm: 120, bars: [
    { start: 0.1, beats: [0.1, 0.6, 1.1, 1.6, 2.1], notes: [{ tick: 0, dur: 96, on: ['kick'] }] },
  ] });
  chart.title = '채보';
  chart.pages = layoutChart(chart);
  const [chartId, pageId, mediaId] = [randomUUID(), randomUUID(), randomUUID()];
  const page = { id: pageId, mime: 'image/png', blob: new Blob(['old'], { type: 'image/png' }) };
  const media = { id: mediaId, mime: 'audio/mpeg', blob: new Blob(['sound'], { type: 'audio/mpeg' }) };
  const first = chartBundle({ id: chartId, chart, title: chart.title, pages: [page], media, duration: 2, newId: randomUUID });
  await mac.repo.addAll([first]);
  await mac.sync();
  await ipad.sync();
  const count = server.uploads;
  const picked = structuredClone(chart);
  picked.bars[0].notes[0].on = ['rim'];
  const next = replaceChartPages(first, picked, [{ ...page, id: randomUUID(), blob: new Blob(['new'], { type: 'image/png' }) }]);
  await mac.repo.saveSong(next);
  await mac.sync();
  await ipad.sync();
  const { song, assets, bars } = await ipad.repo.load(chartId);
  assert.equal(server.uploads, count + 1);
  assert.equal(await assets.find(({ id: assetId }) => assetId === song.pageIds[0]).blob.text(), 'new');
  assert.equal(song.mediaId, mediaId);
  assert.equal(bars[0].id, first.bars[0].id);
  assert.deepEqual(song.chart, picked);
  assert.deepEqual(await ipad.repo.load(id), original);
});

test('앞 줄을 건너뛴 초안의 빈 시각도 기기 사이에 그대로 전달된다', async (t) => {
  const { mac, ipad, id } = await pair(t);
  mac.edit(id, ({ song, bars }) => {
    bars.length = 0;
    const pageId = song.pageIds[0];
    song.draft = { lines: [null, 18.842, 26.842, null].map((start, index) => ({
      pageId, x: 0, y: index / 4, w: 1, h: 0.1, count: index === 0 ? 8 : 4, start,
    })) };
  });
  await mac.sync();
  await ipad.sync();
  const received = await ipad.repo.load(id);
  assert.deepEqual(received.song.draft.lines.map(({ start }) => start), [null, 18.842, 26.842, null]);
  assert.deepEqual(received.bars, []);
});

test('처음 맞추면 양쪽 곡이 합쳐지고 파일까지 같다', async (t) => {
  const { server, mac, ipad, id } = await pair(t);
  await ipad.add('아이패드 곡');
  await ipad.sync();
  await mac.sync();
  assert.deepEqual(mac.titles(), ['곡', '아이패드 곡']);
  assert.deepEqual(ipad.titles(), mac.titles());
  assert.equal(await ipad.songs.get(id).assets[1].blob.text(), '곡 sound');
  assert.equal(ipad.songs.get(id).assets[0].blob.type, 'image/png');
  const { uploads } = server;
  await mac.sync();
  await ipad.sync();
  assert.equal(server.uploads, uploads);
});

test('고친 것과 지운 것이 전달된다', async (t) => {
  const { mac, ipad, id } = await pair(t);
  ipad.edit(id, setStart(0.5));
  await ipad.sync();
  await mac.sync();
  assert.equal(mac.songs.get(id).bars[0].start, 0.5);
  mac.remove(id);
  await mac.sync();
  await ipad.sync();
  assert.deepEqual([mac.songs.size, ipad.songs.size, mac.state.removed.length], [0, 0, 0]);
});

test('옛 동기화 기준이 남아 있어도 다른 기기에서 지운 약한 마디 곡이 되살아나지 않는다', async (t) => {
  for (const syncBeforeDelete of [false, true]) {
    const { server, mac, ipad, id } = await pair(t);
    mac.edit(id, ({ song }) => { song.loop.weak = [{ page: 0, x: 0.25, y: 0.05 }]; });
    await mac.sync();
    await ipad.sync();
    const { rev, content, legacyContent } = await describeSong(await ipad.repo.load(id));
    assert.notEqual(legacyContent, content);
    ipad.state.base[id] = { rev, content: legacyContent };
    if (syncBeforeDelete) {
      await ipad.sync();
      assert.deepEqual(ipad.state.base[id], { rev, content });
      ipad.edit(id, setRate(0.8));
    }
    mac.remove(id);
    await mac.sync();
    await ipad.sync();
    assert.equal(ipad.songs.has(id), false);
    assert.equal(server.songs.get(id), DELETED);
  }
});

test('v78 기준의 손대지 않은 곡은 다른 기기의 약한 마디 변경을 사본이나 재전송 없이 받는다', async (t) => {
  const { server, mac, ipad, id } = await pair(t);
  const mark = (x) => ({ song }) => { song.loop.weak = [{ page: 0, x, y: 0.05 }]; };
  mac.edit(id, mark(0.25));
  await mac.sync();
  await ipad.sync();

  const { rev, legacyContent } = await describeSong(await mac.repo.load(id));
  for (const device of [mac, ipad]) device.state.base[id] = { rev, content: legacyContent };

  mac.edit(id, mark(0.75));
  await mac.sync();
  const uploaded = server.songs.get(id);
  assert.deepEqual(JSON.parse(uploaded).song.loop.weak, [{ page: 0, x: 0.75, y: 0.05 }]);
  const fetch = t.mock.method(globalThis, 'fetch');
  await ipad.sync();

  assert.equal((await describeSong(await ipad.repo.load(id))).text, uploaded);
  assert.deepEqual([...ipad.songs.keys()], [id]);
  assert.deepEqual([...server.songs], [[id, uploaded]]);
  assert.equal(fetch.mock.calls.some(({ arguments: [, { method }] }) => method === 'PUT'), false);
});

test('기기 저장소가 비워져도 지운 것으로 보지 않고 다시 받는다', async (t) => {
  const { mac, ipad, id } = await pair(t);
  ipad.songs.clear();
  await ipad.sync();
  await mac.sync();
  assert.ok(ipad.songs.has(id) && mac.songs.has(id));
  // 서버가 비워지면 기기에 있는 곡을 다시 올린다.
  const empty = makeServer(t);
  await mac.sync();
  assert.ok(empty.songs.has(id) && mac.songs.has(id));
});

test('한쪽은 빠르기만, 다른 쪽은 마디를 바꾸면 마디를 지키고 사본을 만들지 않는다', async (t) => {
  for (const loopFirst of [true, false]) {
    const { mac, ipad, id } = await pair(t);
    mac.edit(id, setRate(0.7));
    ipad.edit(id, setStart(0.9));
    for (const device of loopFirst ? [mac, ipad, mac] : [ipad, mac, ipad]) await device.sync();
    for (const device of [mac, ipad]) {
      assert.deepEqual(device.titles(), ['곡']);
      assert.equal(device.songs.get(id).bars[0].start, 0.9);
    }
  }
});

test('양쪽에서 마디를 다르게 고치면 둘 다 남긴다', async (t) => {
  const { mac, ipad, id } = await pair(t);
  mac.edit(id, setStart(0.1));
  ipad.edit(id, setStart(0.2));
  for (const device of [mac, ipad, mac]) await device.sync();
  assert.deepEqual(mac.titles(), ['곡', '곡 (이 기기에서 고친 것)']);
  assert.deepEqual(ipad.titles(), mac.titles());
  assert.equal(mac.songs.get(id).bars[0].start, 0.1);
  const copy = [...mac.songs.values()].find(({ song }) => song.id !== id);
  assert.equal(copy.bars[0].start, 0.2);
});

test('메모를 올리고 지울 때 다른 기기의 배속 변경으로 사라지지 않는다', async (t) => {
  const { mac, ipad, id } = await pair(t);
  const memo = { page: 0, x: 0.25, y: 0.05, text: '마지막 킥' };
  mac.edit(id, setRate(0.85));
  ipad.edit(id, ({ song }) => { song.barMemos = [memo]; });
  for (const device of [mac, ipad, mac]) await device.sync();
  assert.deepEqual(mac.songs.get(id).song.barMemos, [memo]);
  assert.deepEqual(mac.titles(), ['곡']);
  mac.edit(id, ({ song }) => { song.barMemos[0].text = '왼발부터'; });
  await mac.sync();
  await ipad.sync();
  assert.equal(ipad.songs.get(id).song.barMemos[0].text, '왼발부터');
  ipad.edit(id, ({ song }) => { song.barMemos = []; });
  await ipad.sync();
  await mac.sync();
  assert.deepEqual(mac.songs.get(id).song.barMemos, []);
});

test('다른 기기에서 새 메모와 약한 마디를 고치면 충돌 사본에 두 변경을 보존한다', async (t) => {
  const { mac, ipad, id } = await pair(t);
  const point = { page: 0, x: 0.25, y: 0.05 };
  const memo = { ...point, text: '왼손' };
  mac.edit(id, ({ song }) => { song.barMemos = [memo]; });
  ipad.edit(id, ({ song }) => { song.loop.weak = [point]; });
  for (const device of [mac, ipad, mac]) await device.sync();
  assert.deepEqual(mac.songs.get(id).song.barMemos, [memo]);
  const copy = [...mac.songs.values()].find(({ song }) => song.id !== id);
  assert.deepEqual(copy.song.loop.weak, [point]);
});

test('반복 기호가 있는 곡도 전달되고 사본의 악보를 가리킨다', async (t) => {
  const { mac, ipad, id } = await pair(t);
  const addScore = (kind) => ({ song }) => {
    song.score = { lines: [{ pageId: song.pageIds[0], x: 0, y: 0, w: 1, h: 0.1, count: 2, marks: [{ bar: 1, kind }] }] };
  };
  mac.edit(id, addScore('repeat'));
  ipad.edit(id, addScore('dc'));
  for (const device of [mac, ipad, mac]) await device.sync();
  assert.equal(ipad.songs.get(id).song.score.lines[0].marks[0].kind, 'repeat');
  const copy = [...mac.songs.values()].find(({ song }) => song.id !== id).song;
  assert.equal(copy.score.lines[0].marks[0].kind, 'dc');
  assert.equal(copy.score.lines[0].pageId, copy.pageIds[0]);
});

test('반복 기호가 없어도 큰 칸과 마디 좌표를 동기화한다', async (t) => {
  const { mac, ipad, id } = await pair(t);
  const box = { x: 0, y: 0.2, w: 1, h: 0.1 };
  const cells = [0, 0.2, 0.4].map((x, i) => ({ ...box, x, w: i === 2 ? 0.6 : 0.2 }));
  mac.edit(id, ({ song, bars }) => {
    bars.length = 0;
    song.score = { lines: [{ ...box, pageId: song.pageIds[0], count: 3, groups: [2, 1], cells }] };
    song.draft = { lines: [{ ...box, pageId: song.pageIds[0], count: 3, start: null }] };
  });
  await mac.sync();
  await ipad.sync();
  assert.deepEqual(ipad.songs.get(id).song.score, mac.songs.get(id).song.score);
});

test('지운 곡을 다른 기기에서 고쳤으면 고친 쪽을 살린다', async (t) => {
  for (const removeFirst of [true, false]) {
    const { mac, ipad, id } = await pair(t);
    mac.remove(id);
    ipad.edit(id, setStart(0.8));
    for (const device of removeFirst ? [mac, ipad, mac] : [ipad, mac, ipad]) await device.sync();
    assert.equal(mac.songs.get(id)?.bars[0].start, 0.8);
    assert.equal(ipad.songs.get(id)?.bars[0].start, 0.8);
  }
});

test('응답을 못 받았거나 올리다 끊겨도 다음에 이어서 맞춘다', async (t) => {
  const { server, mac, ipad, id } = await pair(t);
  mac.edit(id, setStart(0.3));
  server.loseReply = true;
  assert.ok((await mac.once()).failure instanceof SyncError);
  server.loseReply = false;
  mac.edit(id, setStart(0.4));
  await mac.sync();
  await ipad.sync();
  assert.deepEqual([mac.titles(), ipad.titles()], [['곡'], ['곡']]);
  assert.equal(ipad.songs.get(id).bars[0].start, 0.4);

  await mac.add('새 곡');
  server.breakUpload = true;
  const other = await ipad.add('다른 곡');
  server.breakUpload = false;
  await ipad.sync();
  server.breakUpload = true;
  // 올리지 못하는 곡이 있어도 다른 기기의 곡은 받는다.
  assert.ok((await mac.once()).failure);
  assert.ok(mac.songs.has(other));
  server.breakUpload = false;
  server.down = true;
  await assert.rejects(mac.sync(), /맥에 연결/);
  server.down = false;
  await mac.sync();
  await ipad.sync();
  assert.deepEqual(ipad.titles(), ['곡', '다른 곡', '새 곡']);
});

test('열어 둔 곡은 바꾸지 않고, 받는 사이 고친 것도 잃지 않는다', async (t) => {
  const { mac, ipad, id } = await pair(t);
  mac.edit(id, setStart(0.6));
  await mac.sync();
  ipad.open.add(id);
  await ipad.sync();
  assert.equal(ipad.songs.get(id).bars[0].start, 0.123456789);
  ipad.open.clear();
  ipad.beforeLock = () => {
    ipad.beforeLock = null;
    ipad.edit(id, setStart(0.7));
  };
  await ipad.sync();
  await mac.sync();
  assert.deepEqual(mac.titles(), ['곡', '곡 (이 기기에서 고친 것)']);
  assert.deepEqual([...ipad.songs.values()].map(({ bars }) => bars[0].start).sort(), [0.6, 0.7]);
});

test('한 기기에서 음원을 바꾸면 다른 기기도 새 음원과 마디 시각을 받고 필기는 남는다', async (t) => {
  const server = makeServer(t);
  const [mac, ipad] = [makeDevice(), makeDevice()];
  const id = await mac.add('곡');
  await mac.sync();
  await ipad.sync();
  const old = mac.songs.get(id);
  const media = randomUUID();
  const blob = new Blob(['new recording'], { type: 'audio/mpeg' });
  await mac.repo.saveSong({
    song: { ...old.song, mediaId: media },
    assets: [old.assets[0], { id: media, mime: blob.type, blob }],
    bars: old.bars.map((bar) => ({ ...bar, start: bar.start + 1 })),
  });
  await mac.sync();
  await ipad.sync();
  const got = ipad.songs.get(id);
  assert.equal(got.song.mediaId, media);
  assert.equal(await got.assets.find((asset) => asset.id === media).blob.text(), 'new recording');
  assert.equal(got.bars[0].start, old.bars[0].start + 1);
  assert.equal(server.songs.size, 1);
});

test('잘못된 곡은 충돌 사본을 만들지 않고 건너뛰고 무음원 곡은 음원 추가까지 맞춘다', async (t) => {
  const { server, mac, ipad, id } = await pair(t);
  const valid = server.songs.get(id);
  const bad = JSON.parse(valid);
  bad.song.mediaId = 'missing';
  server.songs.set(id, JSON.stringify(bad));
  ipad.edit(id, ({ song }) => { song.title = '이 기기의 편집'; });
  const page = { id: randomUUID(), mime: 'image/png', blob: new Blob(['photo']) };
  const song = { id: randomUUID(), title: '음원 없는 악보', mediaId: null, pageIds: [page.id],
    loop: { a: null, b: null, rate: 1, prepSec: 0 },
    notes: { [page.id]: [{ color: '#d3261c', points: [[100, 100, 2], [130, 100, 2]] }] },
  };
  const bundle = { song, assets: [page], bars: [] };
  await mac.repo.saveSong(bundle);
  await mac.once();
  const result = await ipad.once();
  assert.match(result.failure?.message, /소리나 영상/);
  assert.equal(result.changed, true);
  assert.deepEqual(ipad.titles(), ['이 기기의 편집', song.title].sort());
  const pulled = await ipad.repo.load(song.id);
  assert.deepEqual(pulled.song, song);
  assert.equal(await pulled.assets[0].blob.text(), 'photo');

  server.songs.set(id, valid);
  const audio = { id: randomUUID(), mime: 'audio/mpeg', blob: new Blob(['audio']) };
  await ipad.repo.saveSong({ ...pulled, song: { ...song, mediaId: audio.id }, assets: [...pulled.assets, audio] });
  await ipad.sync();
  await mac.sync();
  const after = await mac.repo.load(song.id);
  assert.deepEqual(after.song, { ...song, mediaId: audio.id });
  assert.deepEqual(await Promise.all(after.assets.map(({ blob }) => blob.text())), ['photo', 'audio']);
});

test('별표는 곡 내용으로 치지 않지만 저장본에는 실린다', async () => {
  const bundle = printedBundle();
  const plain = await describeSong(bundle);
  const starred = await describeSong({ ...bundle, song: { ...bundle.song, star: true } });
  assert.equal(starred.content, plain.content);
  assert.notEqual(starred.rev, plain.rev);
  assert.match(starred.text, /"star":true/);
});

test('한 기기에서 별표하고 다른 기기에서 고쳐도 둘 다 남고 사본이 생기지 않는다', async (t) => {
  for (const first of ['mac', 'ipad']) {
    for (const on of [true, false]) {
      const devices = await pair(t);
      const { mac, ipad, id } = devices;
      if (!on) {
        await mac.repo.setStar(id, true);
        await mac.sync();
        await ipad.sync();
      }
      await mac.repo.setStar(id, on);
      ipad.edit(id, setStart(0.5));
      await devices[first].sync();
      const second = first === 'mac' ? ipad : mac;
      // 별표만 받은 쪽도 목록을 다시 그려야 하니 changed가 참이어야 한다.
      const had = Boolean(second.songs.get(id).song.star);
      const result = await second.once();
      if (had !== Boolean(second.songs.get(id).song.star)) assert.equal(result.changed, true);
      await second.sync();
      await devices[first].sync();
      for (const device of [mac, ipad]) {
        assert.equal(device.songs.size, 1);
        assert.equal(Boolean(device.songs.get(id).song.star), on, `${first} ${on}`);
        assert.equal(device.songs.get(id).bars[0].start, 0.5);
      }
    }
  }
});
