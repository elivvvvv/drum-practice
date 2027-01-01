import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { CLICKS } from '../metronome.js';

const scope = 'https://example.test/drum/';
const local = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFile(local(path), 'utf8');

async function worker() {
  const handlers = new Map();
  const entries = new Map();
  const caches = new Map();
  const cache = {
    addAll(requests) {
      for (const { url } of requests) entries.set(url, `cached ${url}`);
      return Promise.resolve();
    },
    match(url) { return Promise.resolve(entries.get(url)); },
  };
  runInNewContext(await read('sw.js'), {
    URL, Request,
    self: {
      location: new URL('./sw.js', scope),
      registration: { scope },
      clients: { claim: async () => {} },
      addEventListener(type, handler) { handlers.set(type, handler); },
    },
    caches: {
      async open(name) {
        if (!caches.has(name)) caches.set(name, cache);
        return caches.get(name);
      },
      keys: async () => [...caches.keys()],
      delete: async (name) => caches.delete(name),
    },
    fetch: async () => { throw new Error('오프라인'); },
  });

  await new Promise((resolve) => handlers.get('install')({ waitUntil: resolve }));
  return { handlers, entries, caches };
}

test('하위 경로에서 시작 URL, 아이콘, 앱의 모든 자산을 찾고 설치 때 캐시한다', async () => {
  const manifest = JSON.parse(await read('manifest.webmanifest'));
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#0e131b');
  assert.equal(manifest.theme_color, '#0e131b');
  assert.equal(new URL(manifest.start_url, scope).href, scope);
  assert.equal(new URL(manifest.scope, scope).href, scope);
  assert.deepEqual(manifest.icons.map(({ sizes }) => sizes).sort(), ['192x192', '512x512']);
  for (const { src, sizes, type } of manifest.icons) {
    assert.ok(src.startsWith('./'));
    assert.equal(type, 'image/png');
    const png = await readFile(local(src));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes);
  }

  const html = await read('index.html');
  assert.match(html, /<meta name="theme-color" content="#0e131b">/);
  assert.match(html, /rel="manifest" href="\.\/manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon" href="\.\/icons\/192\.png"/);
  assert.match(await read('app.js'), /\.register\(['"]\.\/sw\.js['"]\)/);

  const { entries } = await worker();
  for (const name of ['audio-analysis.js', 'autofill.js', 'beat.js', 'mp3.js', 'scan.js', 'scan-ui.js', 'sync.js', 'waveform.js', 'youtube.js']) assert.ok(entries.has(`${scope}${name}`));
  const files = new Set(['./index.html', ...manifest.icons.map(({ src }) => src)]);
  for (const id of CLICKS.flatMap(({ id }) => [id, `${id}_loud`])) files.add(`./sounds/${id}.wav`).add(`./sounds/${id}_weak.wav`);
  for (const [, link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) files.add(link);
  for (const file of files) {
    assert.ok(file.startsWith('./'), file);
    const url = new URL(file, scope);
    assert.ok(url.href.startsWith(scope), url.href);
    assert.ok(entries.has(url.href), `캐시 누락: ${file}`);
    const content = await readFile(local(file));
    if (file.endsWith('.js')) {
      for (const [, dependency] of content.toString().matchAll(/^import .* from ['"]([^'"]+)['"]/gm)) {
        files.add(dependency);
      }
      for (const [, worker] of content.toString().matchAll(/new Worker\(new URL\(['"]([^'"]+)['"], import\.meta\.url\)/g)) {
        files.add(worker);
      }
    }
  }
  assert.equal(entries.size, files.size);
});

test('캐시가 갱신되면 이 설치 경로의 이전 버전만 삭제한다', async () => {
  const { handlers, caches } = await worker();
  const [current] = caches.keys();
  assert.equal(current, 'drum-practice:/drum/:v104');
  const previous = 'drum-practice:/drum/:v92';
  caches.set(previous, {});
  const otherScope = 'drum-practice:/other/:v1';
  caches.set(otherScope, {});
  caches.set('other-app:v1', {});

  await new Promise((resolve) => handlers.get('activate')({ waitUntil: resolve }));
  assert.deepEqual([...caches.keys()], [current, otherScope, 'other-app:v1']);
});

test('오프라인에서 시작 화면과 앱 모듈만 응답하고 개인 미디어는 가로채지 않는다', async () => {
  const { handlers } = await worker();
  function fetch(url, mode = 'same-origin', method = 'GET') {
    let response;
    handlers.get('fetch')({
      request: { url, mode, method },
      respondWith(value) { response = value; },
    });
    return response;
  }

  assert.equal(await fetch(`${scope}?source=home`, 'navigate'), `cached ${scope}index.html`);
  assert.equal(await fetch(`${scope}index.html`, 'navigate'), `cached ${scope}index.html`);
  assert.equal(await fetch(`${scope}app.js`), `cached ${scope}app.js`);
  assert.equal(await fetch(`${scope}scan.js`), `cached ${scope}scan.js`);
  assert.equal(await fetch(`${scope}scan-ui.js`), `cached ${scope}scan-ui.js`);
  assert.equal(await fetch(`${scope}youtube.js`), `cached ${scope}youtube.js`);
  assert.equal(fetch(`${scope}song.mp4`), undefined);
  assert.equal(fetch(`blob:${scope}media`), undefined);
  assert.equal(fetch('https://example.test/another/', 'navigate'), undefined);
  assert.equal(fetch(`${scope}app.js`, 'same-origin', 'POST'), undefined);
  assert.equal(fetch(`${scope}mp3`, 'same-origin', 'POST'), undefined);
  assert.equal(fetch('https://server.example/drum/mp3', 'cors', 'POST'), undefined);
});

test('홈 화면 앱에서 영구 저장이 거절되면 한국어로 안내한다', async (t) => {
  const nodes = new Map();
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let requested = 0;
  let workerPath;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      standalone: true,
      serviceWorker: { async register(path) { workerPath = path; } },
      storage: { async persist() { requested++; return false; } },
    },
  });
  globalThis.document = {
    addEventListener() {},
    getElementById(id) { return this.querySelector(`#${id}`); },
    querySelectorAll: () => [],
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, { addEventListener() {}, querySelector: () => null });
      return nodes.get(selector);
    },
  };
  globalThis.window = { addEventListener() {} };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
  });

  await import('../app.js');
  await new Promise(setImmediate);
  assert.equal(workerPath, './sw.js');
  assert.equal(requested, 1);
  assert.equal(nodes.get('#install-hint').hidden, true);
  assert.match(nodes.get('#storage-state').textContent, /백업/);
});

test('일반 곡은 음악으로 시작하고 저장 연습과 이어 치기는 음악을 비활성화한다', async () => {
  const read = (name) => readFile(new URL(`../${name}`, import.meta.url), 'utf8');
  const [html, app] = await Promise.all([read('index.html'), read('app.js')]);
  assert.match(html, /data-mode="music">음악<\/button>/);
  assert.match(html, /id="mix-click" min="0"/);
  assert.match(app, /let clickMode = 'music';/);
  assert.match(html, /id="exercise-click-why" hidden>저장한 연습에는 메트로놈이 항상 납니다/);
  assert.match(app, /let exerciseMode = 'mixed';/);
  assert.match(app, /requiresPracticeClick\(\) \? exerciseMode : clickMode/);
  assert.match(app, /const requiredWhy = chaining \? chainWhy : exercise \? exerciseWhy : null;/);
  assert.match(app, /musicButton\.disabled = Boolean\(requiredWhy\);/);
  assert.match(app, /musicButton\.setAttribute\('aria-describedby', requiredWhy\.id\)/);
  assert.match(app, /chainSettings\.mode === 'music' \? 'mixed' : chainSettings\.mode/);
  assert.match(app, /savedChain\.mode : 'mixed',/);
});
