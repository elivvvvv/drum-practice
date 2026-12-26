// 실제 맥 서버(시험용 폴더·키, 가짜 claude)로 드릴 영상을 올려 연습곡이 되기까지 확인한다.
// 영상은 우리가 그린 악보와 만든 소리로 여기서 합성한다.
// node tests/drill-live.mjs [스크린샷 폴더]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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
  const body = await readFile(name === '/drill.mp4' ? path.join(folder, 'drill.mp4') : path.join(root, name)).catch(() => null);
  if (!body) return response.writeHead(404).end();
  response.writeHead(200, { 'content-type': types[name.split('.').pop()] ?? 'text/plain', 'cache-control': 'no-store' }).end(name === '/sw.js' ? '' : body);
});
const url = `http://127.0.0.1:${await listen(web)}/`;
const folder = await mkdtemp(path.join(tmpdir(), 'drum-drill-'));
const spare = http.createServer();
const macPort = await listen(spare);
await new Promise((resolve) => spare.close(resolve));

let mac;
async function startMac() {
  mac = spawn('/opt/homebrew/bin/python3', ['-B', SERVER], {
    stdio: 'ignore',
    env: { ...process.env, DRUM_CLAUDE: path.join(folder, 'claude'), DRUM_PORT: macPort, DRUM_KEY_FILE: path.join(folder, 'key'), DRUM_DATA: path.join(folder, 'library'), DRUM_ORIGIN: url.slice(0, -1) },
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${macPort}/`).catch(() => null)) return;
    await wait(50);
  }
  throw new Error('시험 서버가 켜지지 않음');
}
const stopMac = () => new Promise((resolve) => { mac.once('exit', resolve); mac.kill(); });
// 두 줄 악보를 읽은 것처럼 답한다.
const notes = [0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88].map((tick) => ({ tick, dur: 8, on: ['snare'], hand: tick % 24 ? 'L' : 'B', accent: false, flam: false, seen: true }));
const reply = { drills: [{ title: 'Triplets 왼손', bpm: 70, meter: '4/4', unsure: '', bars: [{ notes }] }] };
await writeFile(path.join(folder, 'claude'), '#!/bin/sh\ncat >/dev/null\ncat <<\'EOF\'\n'
  + JSON.stringify({ type: 'system', subtype: 'init', apiKeySource: 'none' }) + '\n'
  + JSON.stringify({ type: 'result', is_error: false, structured_output: reply }) + '\nEOF\n', { mode: 0o700 });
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
  const tablet = await device('iPad', [820, 1180]);
  const { run, until } = tablet;
  await tablet.open();
  await tablet.connect();

  // 연습 영상 만들기: 악보 그림 한 장과 그 소리
  const made = await run(`(async () => {
    const { readDrills } = await import('./drill.js');
    const { drawDrill, layoutDrill } = await import('./drill-score.js');
    const { renderDrill, wavOf } = await import('./drill-sound.js');
    const [drill] = readDrills(${JSON.stringify(reply)}).drills;
    const layout = layoutDrill(drill);
    const canvas = Object.assign(document.createElement('canvas'), { width: layout.width, height: layout.height });
    drawDrill(canvas.getContext('2d'), drill, layout);
    const bytes = new Uint8Array(await wavOf(renderDrill(drill)).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { png: canvas.toDataURL().split(',')[1], wav: btoa(text) };
  })()`);
  const at = (name) => path.join(folder, name);
  await writeFile(at('page.png'), Buffer.from(made.png, 'base64'));
  await writeFile(at('hits.wav'), Buffer.from(made.wav, 'base64'));
  execFileSync('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-loop', '1', '-framerate', '10', '-i', at('page.png'), '-i', at('hits.wav'),
    '-vf', 'scale=1280:-2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', at('drill.mp4')]);

  await tablet.click('#open-drill');
  await run(`fetch('/drill.mp4').then((r) => r.blob()).then((blob) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'drill.mp4', { type: 'video/mp4' }));
    const input = document.querySelector('#drill-file');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  })`);
  await until(`!document.querySelector('#drill-review').hidden`, '드릴을 다 읽음');
  assert.equal(await run(`document.querySelector('#drill-heading').textContent`), 'Triplets 왼손');
  await tablet.click('#drill-more > summary');
  await tablet.click('#drill-correction > summary');
  assert.match(await run(`document.querySelector('#drill-note').textContent`), /양손/);
  await tablet.click('#drill-next-note');
  await tablet.click('#drill-hands [data-hand="R"]');
  await tablet.click('#drill-faster');
  await tablet.click('#drill-save');
  await until(`document.querySelector('#drill-state').textContent.includes('저장했습니다')`, '저장');
  await tablet.click('#open-songs');
  await until(`!document.querySelector('dialog[open]')`);
  await tablet.sync();

  // 맥의 동기화 폴더까지 갔는지
  const [name] = await readdir(at('library/songs'));
  const record = JSON.parse(await readFile(at(`library/songs/${name}`), 'utf8'));
  assert.equal(record.song.title, 'Triplets 왼손');
  assert.equal(record.song.tempo.bpm, 75);
  const media = at(`library/files/${record.song.mediaId}`);
  const start = record.bars[0].start;

  // 저장된 소리의 첫 타격이 첫 마디 시작과 10ms 안에서 맞는지, FFmpeg·Chrome·Apple 세 해석기로 잰다.
  await copyFile(media, at('saved.m4a'));
  const onsetOf = (samples, rate) => samples.findIndex((value) => Math.abs(value) > 0.02) / rate;
  const raw = execFileSync('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-i', at('saved.m4a'), '-f', 'f32le', '-ac', '1', '-ar', '44100', '-'], { maxBuffer: 1 << 26 });
  const ffmpeg = onsetOf(new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4), 44100);
  execFileSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@44100', at('saved.m4a'), at('apple.wav')]);
  const wav = await readFile(at('apple.wav'));
  const data = wav.indexOf('data') + 8;
  const apple = onsetOf(Float32Array.from({ length: (wav.length - data) >> 1 }, (_, i) => wav.readInt16LE(data + i * 2) / 32768), 44100);
  const chromeOnset = await run(`(async () => {
    const { song, assets } = await repo.load((await repo.list())[0].id);
    const context = new OfflineAudioContext(1, 1, 44100);
    const buffer = await context.decodeAudioData(await assets.at(-1).blob.arrayBuffer());
    return buffer.getChannelData(0).findIndex((value) => Math.abs(value) > 0.02) / buffer.sampleRate;
  })()`);
  console.log(`첫 타격(초): 마디 시작 ${start}, FFmpeg ${ffmpeg.toFixed(4)}, Chrome ${chromeOnset.toFixed(4)}, Apple ${apple.toFixed(4)}`);
  for (const onset of [ffmpeg, chromeOnset, apple]) assert.ok(Math.abs(onset - start) < 0.01);

  // 연습 화면에서 드릴 전체가 되풀이된다.
  await run(`document.querySelector('.song').click()`);
  await until(`!document.querySelector('#practice').hidden && !document.querySelector('#play-toggle').disabled`);
  assert.equal(await run(`document.querySelector('#loop-toggle').textContent`), '반복 끄기');
  await tablet.click('#play-toggle');
  await until(`document.querySelector('#play-toggle').textContent === '멈추기'`);
  await wait(1500);
  assert.equal(await run(`document.querySelector('#play-toggle').textContent`), '멈추기');
  assert.deepEqual(errors, []);
  assert.deepEqual(await readdir(at('library/pending')), []);
  console.log('드릴 영상 → 연습곡 통과');
} finally {
  socket.close();
  const closed = new Promise((resolve) => { chrome.once('exit', resolve); });
  chrome.kill();
  await stopMac();
  web.close();
  await closed;
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
