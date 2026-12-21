// 화면 전체 흐름 확인. 창을 띄우지 않는 Chrome을 쓴다.
// node tests/browser.mjs [세로|가로|전화] [스크린샷 폴더]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [view = '세로', shots] = process.argv.slice(2);
const [width, height] = { 세로: [820, 1180], 가로: [1180, 820], 전화: [390, 844] }[view];
const root = path.join(import.meta.dirname, '..');
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png', webmanifest: 'application/json' };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const server = http.createServer(async (request, response) => {
  const name = decodeURIComponent(new URL(request.url, 'http://x').pathname).replace(/\/$/, '/index.html');
  try {
    const body = name === '/sw.js' ? '' : await readFile(path.join(root, name));
    response.writeHead(200, { 'content-type': types[name.split('.').pop()] ?? 'text/plain', 'cache-control': 'no-store' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const profile = await mkdtemp(path.join(tmpdir(), 'drum-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
  '--mute-audio', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });

let port;
for (let i = 0; i < 100 && !port; i++) {
  await wait(100);
  port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0];
}
const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(({ type }) => type === 'page');
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => { socket.onopen = resolve; });
const waiting = new Map();
const errors = [];
let id = 0;
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) waiting.get(message.id)(message);
  else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description);
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  waiting.set(++id, ({ result, error }) => (error ? reject(new Error(error.message)) : resolve(result)));
  socket.send(JSON.stringify({ id, method, params }));
});
const run = async (expression) => {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
};
const text = (selector) => run(`document.querySelector('${selector}').textContent`);
const until = async (expression, label = expression) => {
  for (let i = 0; i < 140; i++) {
    if (await run(expression)) return;
    await wait(50);
  }
  throw new Error(`기다렸지만 안 됨: ${label}`);
};
const mouse = async (type, [x, y]) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });
const center = (selector) => run(`(() => {
  const node = document.querySelector('${selector}');
  const r = node.getBoundingClientRect();
  const point = [r.x + r.width / 2, r.y + r.height / 2];
  if (!r.width || !node.contains(document.elementFromPoint(...point))) throw new Error('누를 수 없음: ${selector}');
  return point;
})()`);
// 실제 손가락처럼 그 자리에 보이는 것을 누른다.
const tap = async (selector) => {
  const point = await center(selector);
  await mouse('mousePressed', point);
  await mouse('mouseReleased', point);
  await wait(60);
};
const resize = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
const at = (sec) => run(`(async () => {
  const v = document.querySelector('#video');
  if (Math.abs(v.currentTime - ${sec}) > 0.01) await new Promise((r) => { v.onseeked = r; v.currentTime = ${sec}; });
})()`);
const stored = (title) => run(`(async () => {
  const repo = await (await import('./db.js')).openRepo();
  const song = (await repo.list()).findLast((s) => s.title === ${JSON.stringify(title)});
  if (!song) return null;
  const { bars } = await repo.load(song.id);
  return { song, bars };
})()`);
const round = (values) => values.map((value) => Math.round(value * 10) / 10);

const problems = [];
let shot = 0;
async function check(name) {
  await wait(120);
  const found = await run(`(() => {
    const light = (c) => { const v = c.match(/[\\d.]+/g).slice(0, 3).map((x) => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]; };
    const back = (e) => { for (; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; const a = c.match(/[\\d.]+/g); if (a.length < 4 || +a[3] === 1) return c; } return 'rgb(255,255,255)'; };
    const out = [];
    const dialog = document.querySelector('dialog[open]');
    const root = dialog ?? document.body;
    const seen = (e) => e.checkVisibility({ visibilityProperty: true });
    const label = (e) => e.id || e.ariaLabel || e.textContent;
    const controls = [...root.querySelectorAll('button, input, summary')].filter((e) => seen(e) && !e.matches('.hit-bar, .cell, [type=checkbox]'));
    for (const e of controls) {
      const r = e.getBoundingClientRect();
      if (r.width < 44 || r.height < 43.9) out.push('작음 ' + label(e) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
      if (!e.closest('.songs, .thumbs, .body, .mark-list') || e.closest('.paper-body, .sync')) if (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1) out.push('화면 밖 ' + label(e));
      if (e.tagName === 'BUTTON' && e.scrollWidth > e.clientWidth + 1 && !e.matches('.song')) out.push('글자 넘침 ' + label(e));
    }
    for (const [i, a] of controls.entries()) for (const b of controls.slice(i + 1)) {
      const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
      if (!a.closest('#toast, .thumbs, .mark-list') && !b.closest('#toast, .thumbs, .mark-list') && p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) out.push('겹침 ' + label(a) + ' / ' + label(b));
    }
    for (const e of root.querySelectorAll('button, p, h1, h2, b, span, output, label, small, i')) {
      if (!seen(e) || e.closest('.later, button:disabled, fieldset:disabled') || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const x = light(getComputedStyle(e).color), y = light(back(e)), k = (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
      if (k < 4.5) out.push('대비 ' + k.toFixed(1) + ' ' + e.textContent.slice(0, 14));
    }
    const sheet = document.querySelector('#sheet');
    if (seen(sheet)) {
      const s = sheet.getBoundingClientRect();
      const lines = [...sheet.children].map((e) => e.getBoundingClientRect());
      if (lines.some((r) => r.top < s.top || r.bottom > s.bottom || r.left < s.left || r.right > s.right)) out.push('악보 잘림');
    }
    const main = [...root.querySelectorAll('.go')].filter(seen);
    if (main.length > 1) out.push('주 버튼 ' + main.length + '개');
    return [...new Set(out)];
  })()`);
  problems.push(...found.map((problem) => `${name}: ${problem}`));
  if (shots) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(shots, `${view}-${String(++shot).padStart(2, '0')}-${name}.png`), Buffer.from(data, 'base64'));
  }
}

// 화면 안에서 쓰는 시험용 악보와 음악(앞 3초 뒤 한 줄에 4초)
const helpers = `
window.makePage = (rows = 5, w = 1000, h = 1400) => {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.fillStyle = '#111';
  for (let r = 0; r < rows; r++) {
    const y = h * (r + 1) / (rows + 1);
    g.font = '30px serif'; g.fillText('Line ' + (r + 1), w * .06, y - 40);
    for (let l = 0; l < 5; l++) g.fillRect(w * .06, y + l * 12, w * .88, 2);
    for (let b = 0; b <= 4; b++) g.fillRect(w * (.06 + b * .22), y, 3, 50);
    for (let k = 0; k < 16; k++) { g.beginPath(); g.ellipse(w * (.08 + k * .055), y + (k % 4 ? 10 : 42), 8, 6, 0, 0, 7); g.fill(); g.fillRect(w * (.08 + k * .055) + 6, y - 26, 2, 40); }
  }
  return new Promise((r) => c.toBlob(r, 'image/png'));
};
window.makeSound = (sec) => {
  const rate = 8000, data = new DataView(new ArrayBuffer(44 + sec * rate));
  const str = (o, s) => [...s].forEach((ch, i) => data.setUint8(o + i, ch.charCodeAt()));
  str(0, 'RIFF'); data.setUint32(4, 36 + sec * rate, true); str(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, rate, true); data.setUint32(28, rate, true); data.setUint16(32, 1, true); data.setUint16(34, 8, true); str(36, 'data'); data.setUint32(40, sec * rate, true);
  for (let i = 0; i < sec * rate; i++) data.setUint8(44 + i, 128 + (i % 4000 < 300 ? 60 * Math.sin(i * .5) : 0));
  return new Blob([data.buffer], { type: 'audio/mpeg' });
};
window.pick = (selector, files) => { const t = new DataTransfer(); for (const f of files) t.items.add(f); const n = document.querySelector(selector); n.files = t.files; n.dispatchEvent(new Event('change')); };
`;
const open = async () => {
  await send('Page.navigate', { url });
  await until(`document.readyState === 'complete' && !document.querySelector('#new-song')?.disabled`);
  await run(helpers);
};
const openSong = async (title) => {
  await run(`[...document.querySelectorAll('.song')].find((b) => b.textContent.includes(${JSON.stringify(title)})).click()`);
  await until(`document.querySelector('#home').hidden`);
};
const paperAt = (x, y) => run(`(() => { const r = document.querySelector('#paper').getBoundingClientRect(); return [r.x + ${x} * r.width, r.y + ${y} * r.height]; })()`);
const touchPaper = async (x, y) => {
  const point = await paperAt(x, y);
  await mouse('mousePressed', point);
  await mouse('mouseReleased', point);
  await wait(60);
};
const dragPaper = async (x1, y1, x2, y2) => {
  await mouse('mousePressed', await paperAt(x1, y1));
  await mouse('mouseMoved', await paperAt(x2, y2));
  await mouse('mouseReleased', await paperAt(x2, y2));
  await wait(60);
};
const shownLines = () => run(`[...document.querySelectorAll('#sheet [data-line]')].map((n) => +n.dataset.line + 1)`);
const row = (r) => (r + 1) / 6 + 0.012;

async function newSong() {
  await check('곡 없음');
  await tap('#new-song');
  await check('악보 찍기');
  await run(`makePage().then((b) => pick('#capture-page', [new File([b], '사진.png', { type: 'image/png' })]))`);
  await until(`!document.querySelector('#scan-preview').hidden`);
  await check('모서리 맞추기');
  await tap('#scan-preview');
  await check('모서리 결과');
  await tap('#scan-use');
  await until(`document.querySelectorAll('#page-list li').length === 1`);
  await run(`makePage(5).then((b) => pick('#pages', [new File([b], '둘째.png', { type: 'image/png' })]))`);
  await until(`document.querySelectorAll('#page-list li').length === 2`);
  await check('악보 두 장');

  // 저장 전에 나가도 되돌릴 수 있다.
  await tap('#step-back');
  assert.equal(await run(`document.querySelectorAll('.song').length`), 0);
  await tap('#toast button');
  assert.equal(await run(`document.querySelectorAll('#page-list li').length`), 2);
  await run(`document.querySelectorAll('#page-list li')[1].querySelector('button:last-child').click()`);
  assert.equal(await run(`document.querySelectorAll('#page-list li').length`), 1);
  await tap('#toast button');
  assert.equal(await run(`document.querySelectorAll('#page-list li').length`), 2);
  // 첫 장은 모서리를 맞추며 잘렸을 수 있으니, 좌표를 아는 악보로 바꾼다.
  await run(`document.querySelectorAll('#page-list li')[0].querySelector('button:last-child').click()`);
  await run(`makePage(5).then((b) => pick('#pages', [new File([b], '셋째.png', { type: 'image/png' })]))`);
  await until(`document.querySelectorAll('#page-list li').length === 2`);
  await tap('#step-next');
  await check('음악');

  await run(`(() => { window.calls = []; window.realFetch = fetch; window.fetch = (u, o) => String(u).includes('/drum/') ? new Promise((done) => calls.push({ done, ...o })) : realFetch(u, o); })()`);
  await run(`document.querySelector('#youtube-link').value = 'https://youtu.be/example'; document.querySelector('#youtube-link').dispatchEvent(new Event('input'))`);
  await tap('#get-youtube');
  assert.match(await text('#connection-state'), /연결해 주세요/);
  await check('연결 코드');
  await run(`document.querySelector('#connection-code').value = 'https://server.example/drum#test'`);
  await tap('#save-connection');
  await tap('#get-youtube');
  await check('가져오는 중');
  await tap('#cancel-youtube');
  assert.equal(await run(`calls[0].signal.aborted`), true);
  await tap('#get-youtube');
  const reply = (index, title) => run(`calls[${index}].done(new Response(makeSound(45), { headers: { 'Content-Type': 'audio/mpeg', 'X-Title': encodeURIComponent('${title}') } }))`);
  await reply(0, '취소한 곡');
  await wait(100);
  assert.equal(await run(`document.querySelector('#title-field').hidden`), true, '취소한 응답은 쓰지 않는다');
  await reply(1, '<b>시험</b> 곡');
  await until(`!document.querySelector('#title-field').hidden`);
  assert.equal(await run(`document.querySelector('#title').value`), '<b>시험</b> 곡');
  await check('곡 이름');
  await tap('#step-next');
  await until(`document.querySelector('#paper').checkVisibility()`);
  await check('줄 표시 전');

  await dragPaper(0.04, row(0) - 0.05, 0.96, row(0) + 0.05);
  for (const r of [1, 2]) await touchPaper(0.5, row(r));
  assert.equal(await run(`document.querySelectorAll('.box').length`), 3);
  await touchPaper(0.5, row(1));
  assert.match(await text('#count'), /2번째 줄 4마디/);
  await check('줄 고름');
  await tap('#count-less');
  await tap('#count-less');
  await touchPaper(0.5, row(1));
  assert.match(await text('#count'), /한 줄 4마디/);
  await touchPaper(0.5, row(3));
  await run(`document.querySelectorAll('.box button')[3].click()`);
  assert.equal(await run(`document.querySelectorAll('.box').length`), 3);
  await check('줄 지움');
  await tap('#toast button');
  assert.equal(await run(`document.querySelectorAll('.box').length`), 4);
  await tap('#step-next');
  assert.equal(await text('#page-number'), '2 / 2쪽');
  await dragPaper(0, row(0) - 0.05, 1, row(0) + 0.05); // 악보 끝에서 끝까지
  await check('둘째 쪽 끝까지 그은 줄');
  assert.equal(await text('#step-next'), '5줄 표시 완료');
  await tap('#step-next');
  await until(`!document.querySelector('#sync-play').disabled`);
  await check('시작 맞추기 전');

  await tap('#sync-play');
  await at(3);
  await check('첫 음');
  await tap('#pad');
  await tap('#pad'); // 두 번 들어온 탭
  await at(7);
  await tap('#pad');
  await check('두 번째 침');
  // 화면을 껐다 켜도 이어서 맞춘다.
  await run(`(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.hidden; })()`);
  await until(`!document.querySelector('#sync-ready').hidden`);
  await check('멈춘 뒤');
  await tap('#step-exit');
  await check('나간 뒤 목록');
  await open();
  assert.match(await text('.song'), /<b>시험<\/b> 곡이어서 만들기/);
  await openSong('시험');
  await until(`!document.querySelector('#sync-play').disabled`);
  assert.match(await text('#step-help'), /5줄 중 2줄/);
  await tap('#sync-play');
  await at(9);
  await tap('#pad');
  await check('세 번째 침');
  await tap('#sync-undo');
  await until(`document.querySelector('#video').currentTime < 7`);
  await at(9);
  await tap('#pad');
  await tap('#sync-fill');
  await until(`!document.querySelector('#sync-done').hidden`);
  await check('다 맞춤');
  const { song, bars } = await stored('<b>시험</b> 곡');
  assert.equal(song.draft, undefined);
  assert.equal(bars.length, 18);
  const starts = round(bars.map(({ start }) => start));
  assert.ok(Math.abs(starts[4] - 7) < 0.4 && Math.abs(starts[6] - 9) < 0.4, `${starts}`);
  await tap('#step-next');
  await until(`!document.querySelector('#play-toggle').disabled`);
}

async function practice() {
  assert.deepEqual(await shownLines(), [1, 2]);
  await tap('#play-toggle');
  await at(5);
  await check('연습 재생');
  assert.equal(await run(`document.querySelectorAll('.ln.now').length`), 1);
  await at(8);
  assert.deepEqual(await shownLines(), [1, 2]);
  await until(`document.querySelector('#sheet [data-line]').dataset.line === '2'`, '두 줄을 다 치면 다음 두 줄로');
  assert.deepEqual(await shownLines(), [3, 4]);
  // 돌려도 재생이 끊기지 않는다.
  await resize(height, width);
  await wait(150);
  await check('돌린 화면');
  assert.equal(await run(`document.querySelector('#video').paused`), false);
  await resize(width, height);
  await wait(150);

  // 두 번째~세 번째 줄 반복: 두 줄 안이므로 악보가 고정된다.
  await tap('#loop-toggle');
  assert.equal(await run(`document.querySelector('#video').paused`), true);
  await tap('[data-bar="6"]');
  await tap('[data-bar="7"]');
  assert.match(await text('#tip'), /7–8번 마디를 골랐습니다/);
  await check('마디 고르는 중');
  await run(`(() => { const s = document.querySelector('#scrub'); s.value = 4; s.dispatchEvent(new Event('input')); })()`);
  await until(`document.querySelector('[data-bar="5"]')`);
  await tap('[data-bar="5"]');
  for (let i = 0; i < 3; i++) await tap('#slower');
  await tap('#play-toggle');
  assert.match(await text('#tip'), /6–8번 마디 반복 중/);
  assert.match(await text('#speed'), /70%/);
  assert.deepEqual(await shownLines(), [2, 3]);
  await check('반복 재생');
  const { song } = await stored('<b>시험</b> 곡');
  await at(song.loop.b - 0.3);
  await until(`document.querySelector('#video').currentTime < ${song.loop.a + 0.5}`, '반복 처음으로');
  assert.deepEqual(await shownLines(), [2, 3]);
  assert.equal(await run(`document.querySelector('#video').playbackRate`), 0.7);
  await tap('#play-toggle');

  await open();
  await openSong('시험');
  await until(`!document.querySelector('#play-toggle').disabled`);
  assert.match(await text('#tip'), /6–8번 마디 반복 중/, '반복은 다시 열어도 그대로');
  await tap('#loop-toggle');
  assert.equal(await text('#tip'), '');

  // 줄 하나를 지워도 나머지 시각은 그대로다.
  const before = (await stored('<b>시험</b> 곡')).bars;
  await tap('#open-fix');
  await check('고치기');
  await tap('#fix-lines');
  await check('줄 고치기');
  await run(`document.querySelectorAll('.box button')[1].click()`);
  await tap('#step-back');
  assert.equal((await stored('<b>시험</b> 곡')).bars.length, 18, '완료 전에는 원본 그대로');
  await tap('#toast button');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const after = (await stored('<b>시험</b> 곡')).bars;
  assert.deepEqual(after.map(({ id, start }) => [id, start]), before.filter((_, i) => i < 4 || i > 5).map(({ id, start }) => [id, start]));

  // 지운 줄을 다시 표시하면 그 줄만 친다.
  await tap('#open-fix');
  await tap('#fix-lines');
  await touchPaper(0.5, row(1));
  await tap('#step-next');
  await until(`!document.querySelector('#sync-play').disabled`);
  await tap('#sync-play');
  await at(7);
  await tap('#pad');
  await until(`!document.querySelector('#sync-done').hidden`);
  const again = (await stored('<b>시험</b> 곡')).bars;
  assert.deepEqual(again.slice(-12).map(({ id, start }) => [id, start]), before.slice(-12).map(({ id, start }) => [id, start]));

  // 빠진 줄을 치지 않은 채 음악이 끝나도, 뒤에 맞춰 둔 시작을 짐작으로 덮어쓰지 않는다.
  await tap('#step-next');
  await tap('#open-fix');
  await tap('#fix-lines');
  await run(`document.querySelectorAll('.box button')[2].click()`);
  await touchPaper(0.5, row(2));
  await tap('#step-next');
  await until(`!document.querySelector('#sync-play').disabled`);
  await tap('#sync-play');
  await at(await run(`document.querySelector('#video').duration - 0.3`));
  await until(`!document.querySelector('#sync-ready').hidden`);
  assert.deepEqual((await stored('<b>시험</b> 곡')).bars, again);
  await tap('#step-back');
  await tap('#open-fix');
  await tap('#fix-sync');
  await tap('#step-back');
  assert.deepEqual((await stored('<b>시험</b> 곡')).bars, again);
  await tap('#back-to-songs');
}

async function oldSongs() {
  // v11에서 저장한 모양: 불규칙한 마디, 직접 정한 끝, 저장된 반복, 두꺼운 줄, 마디 없는 곡
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const make = async (title, starts, h, loop) => {
      const id = crypto.randomUUID();
      const pages = [];
      for (const _ of [0, 1]) pages.push({ id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(3) });
      const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(45) };
      const bars = starts.map((start, i) => ({ id: title + i, songId: id, pageId: pages[Math.floor(i / 6)].id, x: .06 + (i % 2) * .44, y: .1 + Math.floor(i % 6 / 2) * .3 + (i % 2) * .005, w: .43, h, start, end: null, joinsNext: true }));
      if (bars.length) Object.assign(bars[3], { end: 9.3, joinsNext: false });
      return { song: { id, title, pageIds: pages.map((p) => p.id), mediaId: media.id, loop: { a: null, b: null, rate: 1, prepSec: 0, ...loop }, scoreView: 'page' }, assets: [...pages, media], bars };
    };
    await repo.addAll([
      await make('옛 곡', [1, 3.2, 5, 8, 10, 13, 15, 18, 20, 24], .12, { a: 3.2, b: 8, rate: .8, prepSec: 2 }),
      await make('두꺼운 줄', [1, 3, 5, 7, 10, 13, 15, 18], .28, {}),
      await make('마디 없는 곡', [], .1, {}),
      await make('아주 긴 이름의 곡 '.repeat(12), [1, 3, 5, 7], .1, {}),
    ]);
  })()`);
  await open();
  await check('곡 목록');
  assert.ok(await run(`[...document.querySelectorAll('.songs li')].every((n) => n.lastElementChild.getBoundingClientRect().right <= innerWidth)`), '긴 이름도 지우기 버튼을 밀어내지 않는다');
  const before = await stored('옛 곡');
  await openSong('옛 곡');
  await until(`!document.querySelector('#play-toggle').disabled`);
  assert.match(await text('#tip'), /2–3번 마디 반복 중/);
  assert.match(await text('#speed'), /80%/);
  assert.deepEqual(await stored('옛 곡'), before, '열기만 하면 아무것도 바꾸지 않는다');
  await tap('#loop-toggle');
  await at(9.6); // 직접 정한 끝과 다음 마디 사이
  assert.deepEqual(await shownLines(), [1, 2]);
  assert.equal(await run(`document.querySelectorAll('.ln.now').length`), 0);
  await at(16);
  assert.deepEqual(await shownLines(), [3, 4]);
  await check('옛 곡 연습');
  await tap('#open-fix');
  await tap('#fix-lines');
  await tap('#step-next');
  assert.deepEqual((await stored('옛 곡')).bars, before.bars);
  await tap('#back-to-songs');
  await openSong('두꺼운 줄');
  await until(`!document.querySelector('#play-toggle').disabled`);
  await check('두꺼운 줄');
  await tap('#back-to-songs');
  await openSong('마디 없는 곡');
  assert.match(await text('#step-title'), /첫 번째 줄/);
  await touchPaper(0.5, 0.3);
  await tap('#step-exit');
}

async function libraryAndBackup() {
  const count = () => run(`document.querySelectorAll('.song').length`);
  const total = await count();
  const remove = () => run(`document.querySelector('.songs li button:last-child').click()`);
  await remove();
  assert.equal(await count(), total - 1);
  await check('곡 지움');
  await tap('#toast button');
  assert.equal(await count(), total);

  await tap('#open-backup');
  await tap('#prepare-backup');
  await until(`!document.querySelector('#share-backup').hidden`);
  await check('백업');
  // 내려받는 대신 파일을 붙잡아 그대로 되살린다.
  await run(`(() => { navigator.canShare = () => true; navigator.share = async ({ files }) => { window.saved = files[0]; }; })()`);
  await tap('#share-backup');
  await run(`pick('#restore-file', [new File([saved.slice(0, -1)], '잘린.drum')])`);
  await until(`/손상/.test(document.querySelector('#backup-state').textContent)`);
  assert.equal(await count(), total);
  await run(`pick('#restore-file', [saved])`);
  await until(`document.querySelectorAll('.song').length === ${total * 2}`);
  await tap('#close-backup');
  const { song } = await stored('마디 없는 곡');
  assert.equal(song.draft.lines[0].pageId, song.pageIds[0]);

  // 되돌리지 않으면 악보와 음악까지 지운다.
  for (let i = 0; i < total * 2; i++) await remove();
  await run(`document.querySelector('#toast button').hidden = true`);
  await tap('#new-song');
  await wait(200);
  const left = await run(`new Promise((done) => { const r = indexedDB.open('drum-practice', 1); r.onsuccess = async () => {
    const tx = r.result.transaction(['songs', 'assets', 'bars']);
    const all = ['songs', 'assets', 'bars'].map((s) => tx.objectStore(s).count());
    tx.oncomplete = () => done(all.map((q) => q.result)); }; })`);
  assert.deepEqual(left, [0, 0, 0]);
}

// 도돌이표·괄호·달세뇨·코다를 넣으면 그 순서대로 맞추고 넘긴다.
async function repeatSigns() {
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(3) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(40) };
    const lines = [0, 1, 2].map((i) => ({ pageId: page.id, x: .05, y: .2 + i * .25, w: .9, h: .1, count: 4, start: null }));
    await repo.addAll([{ song: { id: crypto.randomUUID(), title: '기호 곡', pageIds: [page.id], mediaId: media.id, loop: { a: null, b: null, rate: 1, prepSec: 0 }, draft: { lines } }, assets: [page, media], bars: [] }]);
  })()`);
  await open();
  await openSong('기호 곡');
  const mark = async (cell, ...kinds) => {
    await tap(`[data-cell="${cell}"]`);
    for (const kind of kinds) {
      await run(`document.querySelector('[data-kind="${kind}"]').scrollIntoView({ block: 'center' })`);
      await tap(`[data-kind="${kind}"]`);
    }
  };
  const close = () => tap('#close-mark');
  await tap('#open-marks');
  await check('기호 넣기 전');
  await mark('0-0', 'segno', 'start');
  await check('기호 고르기');
  await close();
  assert.match(await text('#step-state'), /D\.S\./);
  assert.equal(await run(`document.querySelector('#step-next').disabled`), true);
  await mark('0-3', 'end1', 'repeat');
  await tap('#times-more');
  assert.equal(await text('#times'), '모두 3번 연주');
  await tap('#times-less');
  await close();
  await mark('1-0', 'end2'); await close();
  await mark('1-1', 'tocoda'); await close();
  await mark('1-3', 'dc', 'ds'); await close();
  await mark('2-0', 'coda'); await close();
  assert.equal(await text('#step-state'), '');
  assert.equal(await text('#step-help'), '연주 순서: 1줄 → 1줄(1–3마디) → 2줄 → 1줄(1–3마디) → 2줄(1–2마디) → 3줄');
  await check('기호 넣은 뒤');
  await tap('#mark-again');
  assert.match(await text('#step-help'), /2줄 → 1줄 → 1줄\(1–3마디\) → 2줄\(1–2마디\)/);
  await tap('#mark-again');
  await tap('#step-next');
  await check('기호가 있는 줄 표시');
  assert.equal(await text('#open-marks'), '반복 기호 고치기');
  await tap('#step-next');
  await until(`!document.querySelector('#sync-play').disabled`);
  await tap('#sync-play');
  await at(2);
  await tap('#pad');
  assert.match(await text('#sync-target'), /도돌이표로 돌아가서 1번째 줄/);
  await check('돌아가는 줄 맞추기');
  await at(6);
  await tap('#pad');
  // 치던 곡을 다시 열어도 순서와 맞춘 곳이 남는다.
  await tap('#step-exit');
  await open();
  await openSong('기호 곡');
  assert.match(await text('#step-help'), /6줄 중 2줄/);
  // 짝이 없는 기호를 남기고 나가면, 다시 열 때 줄 표시에서 알려 준다.
  await tap('#step-back');
  await tap('#open-marks');
  await mark('2-0', 'coda'); await close();
  await tap('#step-exit');
  await openSong('기호 곡');
  assert.match(await text('#step-state'), /코다/);
  await tap('#open-marks');
  await mark('2-0', 'coda'); await close();
  await tap('#step-next');
  await tap('#step-next');
  assert.match(await text('#step-help'), /6줄 중 2줄/);
  await until(`!document.querySelector('#sync-play').disabled`);
  await tap('#sync-play');
  await at(9);
  await tap('#pad');
  await tap('#sync-fill');
  await until(`!document.querySelector('#sync-done').hidden`);
  const saved = await stored('기호 곡');
  assert.equal(saved.bars.length, 20);
  assert.equal(saved.song.score.lines.length, 3);
  const x = (i) => Math.round(saved.bars[i].x * 1000);
  assert.deepEqual([x(4), x(11), x(14), x(16)], [x(0), x(0), x(7), x(0)]);
  await tap('#step-next');
  await until(`!document.querySelector('#play-toggle').disabled`);
  await check('기호 곡 첫 두 줄');
  assert.match(await text('.via'), /도돌이표/);
  assert.match(await text('.cap'), /2번째 줄/);
  await at(saved.bars[11].start + 0.1);
  await until(`document.querySelector('#sheet [data-line]').dataset.line === '2'`);
  await check('기호 곡 달세뇨');
  assert.match(await run(`document.querySelectorAll('.via')[0].textContent`), /세뇨로/);
  await tap('#loop-toggle');
  await tap('[data-bar="10"]');
  await tap('[data-bar="11"]');
  assert.match(await text('#tip'), /8번에서 1번 마디까지/);
  await tap('#loop-toggle');
  await tap('#loop-toggle');
  assert.deepEqual((await stored('기호 곡')).song.score, saved.song.score);

  // 기호를 고치다 나오면 그대로, 뺐다 다시 넣으면 맞춘 시작도 그대로다.
  await tap('#open-fix');
  await tap('#fix-marks');
  await mark('1-3', 'ds');
  await close();
  await tap('#step-back');
  assert.deepEqual((await stored('기호 곡')).bars, saved.bars);
  await tap('#open-fix');
  await tap('#fix-marks');
  await mark('1-3', 'ds', 'ds');
  await close();
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  assert.deepEqual((await stored('기호 곡')).bars.map(({ start }) => start), saved.bars.map(({ start }) => start));

  // 기호를 모두 빼면 순서가 달라진 곳부터만 다시 맞춘다.
  await tap('#open-fix');
  await tap('#fix-marks');
  await mark('0-0', 'segno', 'start'); await close();
  await mark('0-3', 'end1', 'repeat'); await close();
  await mark('1-0', 'end2'); await close();
  await mark('1-1', 'tocoda'); await close();
  await mark('1-3', 'ds'); await close();
  await mark('2-0', 'coda'); await close();
  assert.equal(await text('#step-help'), '연주 순서: 1–3줄');
  await tap('#step-next');
  assert.match(await text('#step-help'), /3줄 중 1줄/);
  await until(`!document.querySelector('#sync-play').disabled`);
  await tap('#sync-play');
  for (const sec of [6, 10]) { await at(sec); await tap('#pad'); }
  await until(`!document.querySelector('#sync-done').hidden`);
  const plain = await stored('기호 곡');
  assert.equal(plain.song.score, undefined);
  assert.equal(plain.bars.length, 12);
  await tap('#step-next');
  await tap('#back-to-songs');
  assert.equal((await stored('<b>시험</b> 곡')).song.score, undefined);
}

// 영상 곡이면 영상이 보이고, 치다가 음악이 끝나면 남은 줄을 채운다.
async function videoSong() {
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 240 });
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(4) };
    const recorder = new MediaRecorder(canvas.captureStream(10), { mimeType: 'video/mp4' }), parts = [];
    recorder.ondataavailable = (e) => parts.push(e.data);
    const timer = setInterval(() => { canvas.getContext('2d').fillRect(Math.random() * 300, 9, 9, 9); }, 100);
    recorder.start(); await new Promise((r) => setTimeout(r, 5000));
    await new Promise((r) => { recorder.onstop = r; recorder.stop(); }); clearInterval(timer);
    const media = { id: crypto.randomUUID(), mime: 'video/mp4', blob: new Blob(parts, { type: 'video/mp4' }) };
    const lines = [0, 1, 2, 3].map((i) => ({ pageId: page.id, x: .05, y: .15 + i * .2, w: .9, h: .1, count: 2, start: null }));
    await repo.addAll([{ song: { id: crypto.randomUUID(), title: '영상 곡', pageIds: [page.id], mediaId: media.id, loop: { a: null, b: null, rate: 1, prepSec: 0 }, draft: { lines } }, assets: [page, media], bars: [] }]);
  })()`);
  await open();
  await openSong('영상 곡');
  // 저장한 곡의 이름을 바꾸고 그냥 나가면 저장했다고 하지 않고, 되돌리면 이어서 쓴다.
  await tap('#step-back');
  await run(`(() => { const t = document.querySelector('#title'); t.value = '바꾼 이름'; t.dispatchEvent(new Event('input')); })()`);
  await tap('#step-exit');
  assert.match(await text('#toast span'), /저장하지 않았습니다/);
  await tap('#toast button');
  assert.equal(await run(`document.querySelector('#title').value`), '바꾼 이름');
  await run(`(() => { const t = document.querySelector('#title'); t.value = '영상 곡'; t.dispatchEvent(new Event('input')); })()`);
  await tap('#step-next');
  await until(`document.querySelector('#paper').checkVisibility()`);
  await tap('#step-next');
  await until(`!document.querySelector('#sync-play').disabled`);
  const end = await run(`document.querySelector('#video').duration`);
  await tap('#sync-play');
  await wait(300);
  await tap('#pad');
  // 한 줄만 치고 음악이 끝나거나 기기가 멈춰도 다시 이어서 칠 수 있다.
  await at(end - 0.3);
  await until(`!document.querySelector('#sync-ready').hidden`, '한 줄만 치고 끝남');
  await tap('#sync-play');
  await until(`!document.querySelector('#sync-tap').hidden`);
  await run(`document.querySelector('#video').pause()`);
  await until(`!document.querySelector('#sync-ready').hidden`, '밖에서 멈춤');
  assert.equal(await text('#sync-play'), '이어서 틀기');
  await tap('#sync-play');
  await wait(1200);
  await tap('#pad');
  await check('영상 시작 맞추기');
  await until(`!document.querySelector('#sync-done').hidden`, '음악이 끝나면 자동으로 채움');
  assert.match(await text('#toast span'), /자동으로 채웠습니다/);
  const { bars } = await stored('영상 곡');
  assert.equal(bars.length, 8);
  assert.ok(bars.every(({ start }, i) => !i || start > bars[i - 1].start));
  await tap('#step-next');
  assert.equal(await run(`document.querySelector('#video').checkVisibility()`), true);
  await check('영상 연습');
  await tap('#play-toggle');
  await at(end - 0.3);
  await until(`document.querySelector('#play-toggle').textContent === '재생'`, '곡이 끝나면 재생 버튼으로');
  await tap('#loop-toggle');
  await tap('[data-bar="7"]');
  await tap('#play-toggle');
  const { song: { loop } } = await stored('영상 곡');
  await at(end - 0.1);
  await until(`!document.querySelector('#video').paused && document.querySelector('#video').currentTime < ${loop.a + 0.3}`, '마지막 마디도 반복');
  await tap('#play-toggle');
  await tap('#back-to-songs');
  assert.equal(await run(`document.querySelector('#video').checkVisibility()`), false);
}

let failed;
try {
  await send('Runtime.enable');
  await send('Page.enable');
  await resize(width, height);
  await open();
  for (const part of [newSong, practice, oldSongs, repeatSigns, videoSong, libraryAndBackup]) {
    await part();
    console.log(`${view} ${part.name} 통과`);
  }
} catch (error) {
  failed = error;
  if (shots) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(shots, `${view}-실패.png`), Buffer.from(data, 'base64'));
  }
} finally {
  socket.close();
  chrome.kill();
  server.close();
  await new Promise((resolve) => { chrome.once('exit', resolve); });
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
for (const problem of new Set([...problems, ...errors])) console.log(view, problem);
if (failed) console.log(view, failed.stack.split('\n').slice(0, 24).join('\n'));
process.exitCode = failed || problems.length || errors.length ? 1 : 0;
