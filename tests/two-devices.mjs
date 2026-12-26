// 실제 맥 서버(시험용 폴더·키)와 저장소가 따로인 Chrome 두 개로 기기 두 대를 흉내 낸다.
// node tests/two-devices.mjs [스크린샷 폴더]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SERVER = process.env.DRUM_SERVER ?? path.join(import.meta.dirname, '../../드럼반주받기/server.py');
const shots = process.argv[2];
const root = path.join(import.meta.dirname, '..');
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png', webmanifest: 'application/json' };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

const web = http.createServer(async (request, response) => {
  const name = decodeURIComponent(new URL(request.url, 'http://x').pathname).replace(/\/$/, '/index.html');
  const body = await readFile(path.join(root, name)).catch(() => null);
  if (!body) return response.writeHead(404).end();
  response.writeHead(200, { 'content-type': types[name.split('.').pop()] ?? 'text/plain', 'cache-control': 'no-store' }).end(name === '/sw.js' ? '' : body);
});
const url = `http://127.0.0.1:${await listen(web)}/`;
const folder = await mkdtemp(path.join(tmpdir(), 'drum-sync-'));
const spare = http.createServer();
const macPort = await listen(spare);
await new Promise((resolve) => spare.close(resolve));

let mac;
async function startMac() {
  mac = spawn('/opt/homebrew/bin/python3', ['-B', SERVER], {
    stdio: 'ignore',
    env: { ...process.env, DRUM_PORT: macPort, DRUM_KEY_FILE: path.join(folder, 'key'), DRUM_DATA: path.join(folder, 'library'), DRUM_ORIGIN: url.slice(0, -1) },
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${macPort}/`).catch(() => null)) return;
    await wait(50);
  }
  throw new Error('시험 서버가 켜지지 않음');
}
const stopMac = () => new Promise((resolve) => { mac.once('exit', resolve); mac.kill(); });
await startMac();
const code = `http://127.0.0.1:${macPort}/drum#${(await readFile(path.join(folder, 'key'), 'utf8')).trim()}`;

const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${path.join(folder, 'chrome')}`, '--no-first-run', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
let endpoint;
for (let i = 0; i < 100 && !endpoint; i++) {
  await wait(100);
  const [port, browser] = (await readFile(path.join(folder, 'chrome/DevToolsActivePort'), 'utf8').catch(() => '')).split('\n');
  if (browser) endpoint = `ws://127.0.0.1:${port}${browser}`;
}
const socket = new WebSocket(endpoint);
await new Promise((resolve) => { socket.onopen = resolve; });
const waiting = new Map();
const errors = [];
let id = 0;
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) waiting.get(message.id)(message);
  else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description);
};
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  waiting.set(++id, ({ result, error }) => (error ? reject(new Error(error.message)) : resolve(result)));
  socket.send(JSON.stringify({ id, method, params, sessionId }));
});

async function device(name, [width, height]) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(`${name}: ${exceptionDetails.exception?.description}`);
    return result.value;
  };
  const until = async (expression, label = expression) => {
    for (let i = 0; i < 200; i++) {
      if (await run(expression)) return;
      await wait(50);
    }
    throw new Error(`${name}에서 기다렸지만 안 됨: ${label} / ${await run(`document.querySelector('#sync-state').textContent`)}`);
  };
  await send('Runtime.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true }, sessionId);
  const self = {
    run, until,
    async open() {
      await send('Page.navigate', { url }, sessionId);
      await until(`document.readyState === 'complete' && document.querySelector('#new-song')?.disabled === false`);
      await run(`import('./db.js').then((m) => m.openRepo()).then((r) => { window.repo = r; })`);
    },
    click: (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`),
    songs: () => run(`[...document.querySelectorAll('.song')].map((n) => n.textContent)`),
    // 다시 맞추고 끝날 때까지 기다린다.
    async sync(expected = /모두 같은/) {
      await run(`document.querySelector('#sync-state').textContent = ''; dispatchEvent(new Event('online'))`);
      await until(`!['', '곡을 맞추는 중입니다…'].includes(document.querySelector('#sync-state').textContent)`);
      assert.match(await run(`document.querySelector('#sync-state').textContent`), expected);
    },
    async connect() {
      await self.click('#open-connect');
      await run(`document.querySelector('#connection-code').value = ${JSON.stringify(code)}`);
      await self.click('#save-connection');
      await until(`/모두 같은/.test(document.querySelector('#sync-state').textContent)`);
    },
    // v12까지 쓰던 것과 같은 모양의 곡
    add: (title, draft = false) => run(`(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 800 });
      canvas.getContext('2d').fillRect(50, 100, 500, 60);
      const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await new Promise((r) => canvas.toBlob(r)) };
      const data = new DataView(new ArrayBuffer(80044));
      const str = (o, s) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt()));
      str(0, 'RIFF'); data.setUint32(4, 80036, true); str(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
      data.setUint32(24, 8000, true); data.setUint32(28, 8000, true); data.setUint16(32, 1, true); data.setUint16(34, 8, true); str(36, 'data'); data.setUint32(40, 80000, true);
      const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: new Blob([data.buffer], { type: 'audio/mpeg' }) };
      const id = crypto.randomUUID();
      const box = (i) => ({ pageId: page.id, x: .05, y: .1 + i * .2, w: .9, h: .1 });
      await repo.addAll([{ song: { id, title: ${JSON.stringify(title)}, pageIds: [page.id], mediaId: media.id, loop: { a: null, b: null, rate: 1, prepSec: 0 },
        ...${draft} && { tempo: { bpm: 92.5, beats: 3 }, draft: { lines: [0, 1].map((i) => ({ ...box(i), count: 4, start: i ? null : 1.5 })) } } }, assets: [page, media],
        bars: ${draft} ? [] : [0, 1].map((i) => ({ id: crypto.randomUUID(), songId: id, ...box(i), start: 1 + i * 3, end: null, joinsNext: false })) }]);
    })()`),
    find: (title) => run(`(async () => {
      const song = (await repo.list()).find((s) => s.title === ${JSON.stringify(title)});
      if (!song) return null;
      const { assets, bars } = await repo.load(song.id);
      return { song, starts: bars.map((b) => b.start), sizes: assets.map((a) => a.blob.size), types: assets.map((a) => a.blob.type) };
    })()`),
    press: (title, selector = '.song') => run(`[...document.querySelectorAll('#song-list li')].find((n) => n.textContent.includes(${JSON.stringify(title)})).querySelector(${JSON.stringify(selector)}).click()`),
    async shoot(label) {
      if (!shots) return;
      const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
      await writeFile(path.join(shots, `${name}-${label}.png`), Buffer.from(data, 'base64'));
    },
  };
  await self.open();
  return self;
}

try {
  const [a, b] = await Promise.all([device('맥', [1180, 820]), device('아이패드', [820, 1180])]);
  await a.add('맥 곡');
  await b.add('아이패드 곡');
  await b.add('만들던 곡', true);
  await Promise.all([a.open(), b.open()]);
  await a.shoot('연결 전');
  await a.click('#open-connect');
  await a.shoot('연결 창');
  await a.click('#close-connect');
  await a.connect();
  await b.connect();
  await a.sync();
  const names = ['만들던 곡이어서 만들기 ›', '맥 곡연습하기 ›', '아이패드 곡연습하기 ›'];
  assert.deepEqual([await a.songs(), await b.songs()], [names, names]);
  for (const title of ['맥 곡', '아이패드 곡', '만들던 곡']) assert.deepEqual(await a.find(title), await b.find(title));
  await b.shoot('연결 후');
  console.log('합치기 통과');

  // 받은 곡이 실제로 열리고, 빠르기를 바꾸면 다른 기기에도 간다. 열어 둔 동안은 바뀌지 않는다.
  await a.press('아이패드 곡');
  await a.until(`document.querySelector('#play-toggle').disabled === false`, '받은 곡 재생 준비');
  await a.click('#slower');
  await a.sync();
  await b.sync();
  assert.equal((await b.find('아이패드 곡')).song.loop.rate, 70 / 80);
  await b.press('아이패드 곡');
  await b.until(`document.querySelector('#play-toggle').disabled === false`);
  await b.click('#slower');
  await b.sync();
  await a.sync();
  assert.equal((await a.find('아이패드 곡')).song.loop.rate, 70 / 80);
  await a.click('#back-to-songs');
  await a.sync();
  assert.equal((await a.find('아이패드 곡')).song.loop.rate, 60 / 80);
  await b.click('#back-to-songs');
  console.log('빠르기와 열어 둔 곡 통과');

  // 만들던 곡을 다른 기기에서 이어서 연다.
  await a.press('만들던 곡');
  await a.until(`document.querySelector('#sync-ready').checkVisibility()`);
  await a.click('#step-exit');

  // 맥이 꺼져 있어도 쓰고, 켜지면 맞춘다. 지우기 되돌리기 동안에는 다른 기기에서 지우지 않는다.
  await stopMac();
  await b.add('꺼진 동안 만든 곡');
  await b.sync(/연결하지 못했습니다/);
  await b.shoot('맥 꺼짐');
  await startMac();
  await b.sync();
  await a.sync();
  assert.ok(await a.find('꺼진 동안 만든 곡'));
  await a.press('맥 곡', 'button:last-child');
  await a.sync();
  assert.ok(!(await a.songs()).some((name) => name.startsWith('맥 곡')));
  await b.sync();
  assert.ok(await b.find('맥 곡'));
  await a.press('꺼진 동안 만든 곡');
  await a.until(`document.querySelector('#home').hidden`);
  await a.click('#back-to-songs');
  await a.sync();
  await b.sync();
  assert.equal(await b.find('맥 곡'), null);
  assert.equal((await b.songs()).length, 3);
  // 다시 열어도 그대로다.
  await Promise.all([a.open(), b.open()]);
  await a.sync();
  await b.sync();
  assert.deepEqual(await a.songs(), await b.songs());
  console.log('꺼짐과 지우기 통과');
  // 채보를 한 기기에서 열어 음표를 고치면 새 쪽과 원곡이 함께 맞춰진다.
  const chartTitle = '두 기기 채보';
  await a.run(`(async () => {
    const { chartBundle, layoutChart, readChart, renderChartPages } = await import('./chart.js');
    const newId = () => crypto.randomUUID();
    const chart = readChart({ meter: '4/4', bpm: 120, bars: [
      { start: 0.2, beats: [0.2, 0.7, 1.2, 1.7, 2.2], notes: [{ tick: 0, dur: 96, on: ['kick'], seen: false }] },
    ] });
    chart.title = '${chartTitle}';
    chart.pages = layoutChart(chart);
    const old = (await repo.list()).find(({ title }) => title === '아이패드 곡');
    const { assets } = await repo.load(old.id);
    const media = { ...assets.find(({ id }) => id === old.mediaId), id: newId() };
    const id = newId();
    const pages = await renderChartPages(chart, newId);
    await repo.addAll([chartBundle({ id, chart, title: chart.title, pages, media, duration: 10, newId })]);
  })()`);
  await a.sync();
  await b.sync();
  const firstChart = await b.find(chartTitle);
  assert.equal(firstChart.song.chart.bars[0].notes[0].seen, false);
  await b.press(chartTitle);
  await b.until(`document.querySelector('#play-toggle').disabled === false`);
  await b.click('#open-fix');
  await b.click('#fix-chart');
  await b.run(`document.querySelector('#drill-more').open = document.querySelector('#drill-correction').open = true;`);
  await b.until(`document.querySelector('#drill-note').textContent.startsWith('1마디')`);
  await b.click('#drill-drums [data-drum="rim"]');
  await b.click('#drill-save');
  await b.until(`!document.querySelector('#practice').hidden`);
  await b.click('#back-to-songs');
  await b.sync();
  await a.sync();
  const changedChart = await a.find(chartTitle);
  assert.notDeepEqual(changedChart.song.pageIds, firstChart.song.pageIds);
  assert.equal(changedChart.song.mediaId, firstChart.song.mediaId);
  assert.deepEqual(changedChart.starts, firstChart.starts);
  assert.deepEqual(changedChart.song.chart.bars[0].notes[0].on, ['kick', 'rim']);
  console.log('두 기기 채보 수정 통과');
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(error, errors);
  process.exitCode = 1;
} finally {
  socket.close();
  await Promise.all([stopMac(), new Promise((resolve) => { chrome.once('exit', resolve); chrome.kill(); })]);
  web.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
}
