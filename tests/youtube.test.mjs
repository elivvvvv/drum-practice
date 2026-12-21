import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pack } from '../backup.js';
import { downloadBackingTrack, isYouTubeLink, parseConnectionCode } from '../youtube.js';

const code = 'https://server.example/drum#sample-secret';
const link = 'https://youtu.be/example';
const mp3 = (title = '한글 반주', data = 'mp3') => new Response(data, {
  headers: { 'Content-Type': 'audio/mpeg', 'X-Title': encodeURIComponent(title) },
});

test('연결 코드는 HTTPS와 명시된 로컬 HTTP 주소만 허용하고 키와 요청 주소를 분리한다', () => {
  assert.deepEqual(parseConnectionCode(` ${code}\n`), {
    endpoint: 'https://server.example/drum/mp3', key: 'sample-secret',
  });
  for (const host of ['localhost', '127.0.0.1']) {
    assert.deepEqual(parseConnectionCode(`http://${host}:8794/drum#local-key`), {
      endpoint: `http://${host}:8794/drum/mp3`, key: 'local-key',
    });
  }
  for (const input of [
    '', 'http://server.example/drum#key', 'http://127.1/drum#key', 'http://2130706433/drum#key',
    'http://localhost.example/drum#key', 'https://server.example/drum#', 'https://server.example/nope#key',
    'https://server.example/drum?key=secret#key', 'https://user@server.example/drum#key',
    'https://server.example/drum#bad key', 'https://server.example/drum#bad\nkey',
  ]) assert.equal(parseConnectionCode(input), null, input);
  assert.equal(isYouTubeLink(link), true);
  assert.equal(isYouTubeLink('https://www.youtube.com/watch?v=example'), true);
  for (const input of ['https://youtu.be.example/a', 'https://youtube.com@server.example/', 'http://youtu.be/a']) {
    assert.equal(isYouTubeLink(input), false);
  }
});

test('X-Key로만 인증하고 MP3 본문과 영상 제목을 File로 변환한다', async (t) => {
  const { signal } = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', async () => mp3('연습 / 반주'));
  const { file, title } = await downloadBackingTrack(parseConnectionCode(code), link, signal);
  assert.deepEqual(fetch.mock.calls[0].arguments, ['https://server.example/drum/mp3', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Key': 'sample-secret' },
    body: JSON.stringify({ url: link }), cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
  }]);
  assert.equal(title, '연습 / 반주');
  assert.ok(file instanceof File);
  assert.equal(file.name, '연습 - 반주.mp3');
  assert.equal(file.type, 'audio/mpeg');
  assert.equal(await file.text(), 'mp3');
});

test('서버 연결, 인증, 요청 제한과 잘못된 MP3를 한국어로 안내한다', async (t) => {
  let reply;
  t.mock.method(globalThis, 'fetch', () => reply());
  const request = () => downloadBackingTrack(parseConnectionCode(code), link, new AbortController().signal);
  for (const [status, message] of [[400, /공유 링크/], [401, /연결 코드가 맞지/], [429, /잠시 후/], [502, /MP3를 받지 못했습니다/]]) {
    reply = async () => new Response(null, { status });
    await assert.rejects(request(), message);
  }
  reply = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(request(), /맥이 켜져 있는지/);
  for (const response of [new Response('text'), mp3('제목', '')]) {
    reply = async () => response;
    await assert.rejects(request(), /MP3를 받지 못했습니다/);
  }
});

test('곡 등록에서 중복과 취소를 처리하고 받은 MP3와 직접 선택한 파일을 같은 흐름으로 저장한다', async (t) => {
  const nodes = new Map();
  const writes = [];
  const storage = new Map();
  function element() {
    return {
      children: [], handlers: {}, files: [], value: '',
      closest() { return {}; },
      addEventListener(type, handler) { this.handlers[type] = handler; },
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
      focus() { document.activeElement = this; },
      get firstElementChild() { return this.children[0]; },
      get lastElementChild() { return this.children.at(-1); },
    };
  }
  function get(selector) {
    if (!nodes.has(selector)) nodes.set(selector, element());
    return nodes.get(selector);
  }
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (name) => storage.get(name) ?? null,
    setItem: (name, value) => storage.set(name, value),
  } });
  globalThis.document = { querySelector: get, createElement: element };
  globalThis.indexedDB = {
    open() {
      const request = { result: {
        transaction(_stores, mode) {
          const records = { songs: [], assets: [], bars: [] };
          if (mode === 'readwrite') writes.push(records);
          const tx = { objectStore: (name) => ({
            getAll: () => ({ result: [] }), add: (record) => records[name].push(record),
          }) };
          queueMicrotask(() => tx.oncomplete());
          return tx;
        },
      } };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  t.after(() => {
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor);
    else delete globalThis.localStorage;
    delete globalThis.document;
    delete globalThis.indexedDB;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((resolve) => requests.push({ resolve, signal })));
  const click = (selector) => get(selector).handlers.click();
  const title = get('#title');
  const filename = get('#media-filename');
  const fileInput = get('#media');
  get('#registration').reset = () => {
    title.value = get('#youtube-link').value = '';
    fileInput.files = [];
  };
  const save = () => get('#registration').handlers.submit({ preventDefault() {} });
  const addPage = () => {
    const input = get('#pages');
    input.files = [new File(['score'], '악보.png', { type: 'image/png' })];
    input.handlers.change();
  };

  await import('../app.js');
  click('#open-registration');
  await click('#get-youtube');
  assert.match(get('#youtube-state').textContent, /연결 코드를 저장/);
  assert.equal(get('#connection-settings').open, true);
  assert.equal(requests.length, 0);
  get('#connection-code').value = code;
  click('#save-connection');
  assert.deepEqual([...storage.values()], [code]);
  assert.equal(get('#connection-code').value, '');

  get('#youtube-link').value = link;
  const pending = click('#get-youtube');
  await click('#get-youtube');
  assert.equal(requests.length, 1);
  assert.match(get('#youtube-state').textContent, /받는 중/);
  assert.equal(get('#get-youtube').disabled, true);
  assert.equal(get('#cancel-youtube').hidden, false);
  await save();
  assert.equal(writes.length, 0);
  click('#cancel-youtube');
  assert.equal(requests[0].signal.aborted, true);
  assert.match(get('#youtube-state').textContent, /취소/);

  const next = click('#get-youtube');
  requests[0].resolve(mp3('취소한 곡'));
  await pending;
  assert.equal(get('#get-youtube').disabled, true);
  assert.equal(title.value, '');
  assert.equal(filename.textContent ?? '', '');
  click('#close-registration');
  assert.equal(requests[1].signal.aborted, true);
  click('#open-registration');
  assert.match(get('#connection-state').textContent, /저장되어 있습니다/);
  assert.equal(get('#connection-settings').open, false);

  const successful = click('#get-youtube');
  requests[2].resolve(mp3());
  await successful;
  requests[1].resolve(mp3('떠난 곡'));
  await next;
  assert.equal(filename.textContent, '한글 반주.mp3');
  assert.equal(title.value, '한글 반주');
  addPage();
  await save();
  const [{ songs: [song], assets, bars }] = writes;
  const media = assets.find(({ id }) => id === song.mediaId);
  assert.equal(song.title, '한글 반주');
  assert.ok(media.blob instanceof File);
  assert.equal(media.mime, 'audio/mpeg');
  assert.equal(await media.blob.text(), 'mp3');
  assert.equal((await pack([{ song, assets, bars }]).text()).includes('sample-secret'), false);

  click('#open-registration');
  addPage();
  title.value = '직접 쓴 곡명';
  get('#youtube-link').value = link;
  const update = click('#get-youtube');
  requests[3].resolve(mp3('다른 영상 제목'));
  await update;
  assert.equal(title.value, '직접 쓴 곡명');
  const replaced = click('#get-youtube');
  fileInput.files = [new File(['local'], '직접 선택.mp4', { type: 'video/mp4' })];
  fileInput.handlers.change();
  assert.equal(requests[4].signal.aborted, true);
  requests[4].resolve(mp3('늦게 받은 곡'));
  await replaced;
  assert.equal(filename.textContent, '직접 선택.mp4');
  await save();
  assert.equal(writes[1].songs[0].title, '직접 쓴 곡명');
  assert.equal(writes[1].assets[1].mime, 'video/mp4');
  assert.equal(await writes[1].assets[1].blob.text(), 'local');
});
