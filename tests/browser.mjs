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
const [width, height] = { 세로: [820, 1180], 가로: [1180, 820], 전화: process.env.SIZE?.split('x').map(Number) ?? [390, 844] }[view];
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
const until = async (expression, label = expression, ms = 7000) => {
  for (let i = 0; i < ms / 50; i++) {
    if (await run(expression)) return;
    await wait(50);
  }
  throw new Error(`기다렸지만 안 됨: ${label}`);
};
const mouse = async (type, [x, y], timestamp) => send('Input.dispatchMouseEvent', { type, x, y, timestamp, button: 'left', buttons: 1, clickCount: 1 });
// 열린 창의 모션이 끝난 자리를 누른다.
const settled = () => run(`Promise.all((document.querySelector('dialog[open]')?.getAnimations() ?? []).map(({ finished }) => finished.catch(() => {}))).then(() => {})`);
const center = (selector) => settled().then(() => run(`(() => {
  const node = document.querySelector('${selector}');
  const r = node.getBoundingClientRect();
  const point = [r.x + r.width / 2, r.y + r.height / 2];
  if (!r.width || !node.contains(document.elementFromPoint(...point))) throw new Error('누를 수 없음: ${selector}');
  return point;
})()`));
// 실제 손가락처럼 그 자리에 보이는 것을 누른다.
const tap = async (selector) => {
  await run(`(() => {
    const node = document.querySelector('${selector}');
    if (node?.closest('.hub')) node.scrollIntoView({ block: 'nearest' });
  })()`);
  const point = await center(selector);
  await mouse('mousePressed', point);
  await mouse('mouseReleased', point);
  await wait(60);
  if (selector.startsWith('#close-')) await until(`!document.querySelector('dialog[open]')`);
};
// 숫자와 버튼을 마우스나 손가락으로 끌고, 꾹 누르고, 두 번 누른다. during은 떼기 전에 부른다.
const put = (touch, type, [x, y], timestamp) => touch
  ? send('Input.dispatchTouchEvent', { type: { Pressed: 'touchStart', Moved: 'touchMove', Released: 'touchEnd' }[type], timestamp, touchPoints: type === 'Released' ? [] : [{ x, y }] })
  : mouse(`mouse${type}`, [x, y], timestamp);
const typing = () => run(`document.activeElement.matches('input:not([type=range])')`);
async function dragNumber(selector, moves, { touch = false, during } = {}) {
  const [x, y] = await center(selector);
  await put(touch, 'Pressed', [x, y]);
  for (const dx of moves) await put(touch, 'Moved', [x + dx, y]);
  await during?.();
  await put(touch, 'Released', [x + moves.at(-1), y]);
  await wait(60);
  assert.equal(await typing(), false, '끌면 글자판이 뜨지 않는다');
}
async function holdButton(selector, { touch = false, during } = {}) {
  const point = await center(selector);
  await put(touch, 'Pressed', point);
  await wait(900);
  await during?.();
  await put(touch, 'Released', point);
  await wait(60);
}
const holdBarMenu = async (selector, touch = false) => {
  await run(`document.querySelector('${selector}').scrollIntoView({ block: 'nearest' })`);
  await wait(70);
  await holdButton(selector, { touch, during: () => until("document.querySelector('#bar-menu').open") });
  assert.equal(await run("document.querySelector('#bar-menu').open"), true);
};
const toggleWeakBar = async (selector) => {
  await holdBarMenu(selector);
  await tap('#bar-weak');
};
async function tapTwice(selector, touch = false) {
  await run(`document.querySelector('${selector}').scrollIntoView({ block: 'nearest' })`);
  const point = await center(selector);
  for (let i = 0; i < 2; i++) {
    await put(touch, 'Pressed', point);
    await put(touch, 'Released', point);
  }
  await wait(60);
  assert.equal(await typing(), false, `두 번 누르면 글자판이 남지 않는다: ${selector}`);
}
// 손가락으로 한 번 누르면 두 번째 누름을 기다린 뒤 글자판을 띄우고, 두 번 누르면 띄우지 않는다.
async function checkKeys(selector, input) {
  const watch = () => run(`(() => {
    window.keysSeen = [];
    window.keysWatch?.disconnect();
    window.keysWatch = new MutationObserver(() => keysSeen.push([document.querySelector('${input}').inputMode, document.activeElement.matches('${input}')]));
    keysWatch.observe(document.querySelector('${input}'), { attributes: true, attributeFilter: ['inputmode'] });
  })()`);
  const keys = await run(`document.querySelector('${input}').inputMode`);
  await wait(400);
  await watch();
  const point = await center(selector);
  await put(true, 'Pressed', point);
  await put(true, 'Released', point);
  await until(`document.activeElement.matches('${input}') && document.querySelector('${input}').inputMode === '${keys}'`, '한 번 누르면 글자판');
  assert.deepEqual(await run('keysSeen'), [['none', false], [keys, true]]);
  await run(`document.querySelector('${input}').blur()`);
  await wait(400);
  await watch();
  await tapTwice(selector, true);
  await wait(400);
  assert.ok((await run('keysSeen')).every(([mode, focused]) => mode === 'none' || !focused), '두 번 누르면 글자판을 띄우지 않는다');
  assert.equal(await run(`document.querySelector('${input}').inputMode`), keys);
}
// 약한 부분 모두 이어서는 연습 탭의 드럼 세트에 있다.
const tapWeakAll = async () => {
  await tap('#open-drill');
  await tap('#side [data-side="kit"]');
  await tap('#weak-all');
};
const toastClear = async () => assert.deepEqual(await run(`(() => {
  const toast = document.querySelector('#toast').getBoundingClientRect();
  return [...document.querySelectorAll('#pad, #paper, #boxes .box, #boxes .box b, #step button, #step[data-step="lines"] .foot')].filter((node) => {
    const r = node.getBoundingClientRect();
    // 스크롤해야 보이는 부분은 가린 것이 아니다.
    const pane = node.closest('.body:not(.paper-body)')?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight };
    return node.checkVisibility() && r.left < toast.right && r.right > toast.left &&
      Math.max(r.top, pane.top) < toast.bottom && Math.min(r.bottom, pane.bottom) > toast.top;
  }).map((node) => node.id || node.ariaLabel || node.className);
})()`), [], '알림이 치는 판, 악보, 상자와 버튼을 덮지 않는다');
const hideToast = () => run(`document.querySelector('#toast').hidden = true`);
// 전화에서는 새로 맞추기 카드까지 내려야 보인다.
const tapMode = async () => {
  await run(`document.querySelector('#sync-mode').scrollIntoView({ block: 'nearest' })`);
  await tap('#sync-mode');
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
const positions = (...selectors) => run(`${JSON.stringify(selectors)}.map((selector) =>
  Object.fromEntries(Object.entries(document.querySelector(selector).getBoundingClientRect().toJSON()).map(([k, v]) => [k, Math.round(v * 10) / 10])))`);

async function assertSpeed(prefix, value, original = null) {
  const state = await run(`(() => {
    const output = document.querySelector('#${prefix}speed');
    const group = output.closest('.speed');
    const note = group.querySelector('.original');
    const box = note.getBoundingClientRect();
    const items = [...group.children].filter((item) => item.checkVisibility());
    const playback = output.id === 'speed' ? document.querySelector('#play-toggle').getBoundingClientRect() : null;
    const row = group.getBoundingClientRect();
    const rowFits = items.every((item) => {
      const rect = item.getBoundingClientRect();
      return rect.left >= row.left && rect.right <= row.right && rect.right <= innerWidth &&
        (!playback || rect.right <= playback.left);
    });
    const shown = output.tagName === 'OUTPUT' ? output.textContent
      : output.value + (output.nextElementSibling.checkVisibility() ? output.nextElementSibling.textContent : '');
    return { shown, group: group.ariaLabel, value: output.ariaLabel, note: note.textContent,
      visible: note.checkVisibility(), fits: rowFits && (note.hidden ||
        (box.left >= 0 && box.right <= innerWidth && note.scrollWidth <= note.clientWidth &&
          parseFloat(getComputedStyle(note).fontSize) >= 12)) };
  })()`);
  assert.deepEqual(state, original === null
    ? { shown: String(value), group: '빠르기', value, note: prefix && value === '100%' ? '원본이 최고' : '원본', visible: true, fits: true }
    : { shown: String(value), group: 'BPM', value: `${value} BPM, 원본 ${original} BPM`,
      note: prefix && value === original ? '원본이 최고' : `원본 ${original}`, visible: true, fits: true });
}

async function lineBar() {
  const selectors = ['#pager', '#bar-count', '#open-marks', '#step-next'];
  const [pager, count, marks, done] = await positions(...selectors);
  const [foot] = await positions('#step .foot');
  for (const box of [pager, count, marks, done]) {
    assert.ok(box.width > 0 && box.left >= foot.left && box.right <= foot.right && box.top >= foot.top && box.bottom <= foot.bottom);
  }
  assert.equal(done.right, foot.right);
  assert.equal(await run(`(() => {
    const foot = document.querySelector('#step .foot');
    return foot.scrollWidth <= foot.clientWidth &&
      [...foot.querySelectorAll('button, #count-label, #count-hint')]
        .filter((node) => node.checkVisibility()).every((node) => node.scrollWidth <= node.clientWidth);
  })()`), true);
  if (view === '가로') {
    for (const box of [pager, count, marks, done]) assert.deepEqual([box.left, box.width], [foot.left, 320]);
    assert.ok(pager.bottom <= count.top && count.bottom <= marks.top && marks.bottom <= done.top);
  } else if (view === '전화') {
    assert.equal(count.width, foot.width);
    assert.ok(pager.bottom <= count.top && count.bottom <= marks.top && count.bottom <= done.top && marks.right <= done.left);
  } else {
    assert.ok(count.left - pager.right >= 24 && done.left - marks.right >= 24 && marks.left - count.right >= 8);
    assert.ok([pager, count, marks, done].every((box) => box.top < count.bottom && box.bottom > count.top));
    assert.equal(await run(`getComputedStyle(document.querySelector('#line-controls'), '::before').width`), '1px');
  }
  return [count, marks, done];
}

const countControlsVisible = () => run(`['#count-less', '#count', '#count-more'].map((id) => document.querySelector(id).checkVisibility())`);

const syncControlParents = () => run(`['#sync-play', '#sync-rate', '#sync-mode'].map((selector) => {
  const parent = document.querySelector(selector).parentElement;
  return parent.id || parent.className;
})`);

const reviewControlParents = ['sync-listen-controls', 'sync-listen-controls', 'sync-restart-controls'];

async function syncReviewLayout(manual) {
  assert.equal(await text('#step-title'), '들어 보고 어긋나면 고치세요');
  assert.equal(await text('#sync-bpm-label'), '곡 BPM');
  assert.equal(await text('#beats-label'), '한 마디 박 수');
  assert.equal(await text('#first-label'), '첫 박 시각');
  assert.equal(await text('#sync-mode-hint'), '지금 맞춘 것을 지우고 두 줄만 칩니다');
  assert.deepEqual(await syncControlParents(), reviewControlParents);
  const [body, listen, all, restart, foot, play, speed, score, redo, mode, stop] = await positions(
    '.body[data-step="sync"]', '#sync-first', '#sync-ready .set', '#sync-restart', '#step .foot',
    '#sync-play', '#sync-rate', '#tuned-line', '#sync-redo', '#sync-mode', '#sync-review-stop');
  assert.deepEqual([listen.left, listen.right], [all.left, all.right]);
  assert.deepEqual([listen.left, listen.right], [restart.left, restart.right]);
  assert.ok(all.top - listen.bottom >= 8 && restart.top - all.bottom >= 8);
  assert.ok(play.bottom <= listen.bottom && play.top - score.bottom >= 8 && speed.left - stop.right >= 8);
  assert.ok(stop.left - play.right >= 8 && stop.top === play.top && stop.height === play.height);
  assert.equal(play.top, speed.top);
  assert.ok(listen.top >= body.top && listen.bottom <= body.bottom && listen.bottom <= height);
  assert.ok(body.bottom <= foot.top && foot.bottom <= height);
  if (view !== '전화') {
    assert.ok(restart.bottom <= body.bottom);
    assert.equal(await run(`(() => {
      const body = document.querySelector('.body[data-step="sync"]');
      return body.scrollHeight === body.clientHeight && body.scrollWidth === body.clientWidth;
    })()`), true);
  }
  if (!manual && view === '전화') assert.ok(mode.top - redo.bottom >= 8);
  if (!manual && view !== '전화') assert.ok(mode.top === redo.top && mode.left - redo.right >= 8);
  assert.deepEqual(await run(`['#sync-redo-line', '#sync-bpm-hint', '#sync-redo', '#first-hint'].map(
    (selector) => document.querySelector(selector).checkVisibility())`), [manual, manual, !manual, true]);
  assert.deepEqual(await run(`[...document.querySelectorAll('#step .foot button, #step .go')]
    .filter((button) => button.checkVisibility()).map((button) => button.id)`), ['step-next']);
  assert.deepEqual(await run(`[...document.querySelectorAll('#sync-ready button, #sync-ready h3, #sync-ready small')]
    .filter((node) => node.checkVisibility()).filter((node) => {
      const box = node.getBoundingClientRect();
      return (node.matches('button') && (box.width < 44 || box.height < 44)) ||
        parseFloat(getComputedStyle(node).fontSize) < 12 || node.scrollWidth > node.clientWidth;
    }).map((node) => node.id || node.textContent)`), []);
  await check(manual ? '듣고 고치기 직접' : '듣고 고치기 BPM');
}

async function assertEarlierFirst() {
  const first = await firstValue();
  await tap('#first-less');
  assert.equal(await firstValue(), Math.round((first - 0.05) * 100) / 100);
  await tap('#first-more');
  assert.equal(await firstValue(), first);
}

async function check(name) {
  await wait(120);
  await settled();
  const found = await run(`(() => {
    const light = (c) => { const v = c.match(/[\\d.]+/g).slice(0, 3).map((x) => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]; };
    const back = (e) => { for (; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; const a = c.match(/[\\d.]+/g); if (a.length < 4 || +a[3] === 1) return c; } return 'rgb(255,255,255)'; };
    const out = [];
    const dialog = document.querySelector('dialog[open]');
    const root = dialog ?? document.body;
    const seen = (e) => e.checkVisibility({ visibilityProperty: true });
    const label = (e) => e.id || e.ariaLabel || e.textContent;
    const controls = [...root.querySelectorAll('button, input, summary')].filter((e) => seen(e) && !e.matches('.hit-bar, .cell, .group-cell, [type=checkbox]'));
    for (const e of controls) {
      const r = e.getBoundingClientRect();
      const width = e.closest('.num-unit')?.getBoundingClientRect().width ?? r.width;
      if (width < 44 || r.height < 43.9) out.push('작음 ' + label(e) + ' ' + Math.round(width) + 'x' + Math.round(r.height));
      if (!e.closest('.hub, .thumbs, .body, .mark-list') || e.closest('.paper-body, .sync')) if (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1) out.push('화면 밖 ' + label(e));
      const pane = e.closest('.hub, .step .body, dialog');
      if (pane && !e.closest('.wave, .paper-body') && (r.right > pane.getBoundingClientRect().right + 1 || r.left < pane.getBoundingClientRect().left - 1)) out.push('옆으로 잘림 ' + label(e));
      if (e.tagName === 'BUTTON' && e.scrollWidth > e.clientWidth + 1 && !e.matches('.song')) out.push('글자 넘침 ' + label(e));
    }
    const visibleControls = controls.filter((e) => !e.closest('#toast, .thumbs, .mark-list')).map((e) => {
      let { left, right, top, bottom } = e.getBoundingClientRect();
      for (let parent = e.parentElement; parent; parent = parent.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(parent);
        if (!/auto|scroll/.test(overflowX + overflowY)) continue;
        const r = parent.getBoundingClientRect();
        const x = r.left + parent.clientLeft, y = r.top + parent.clientTop;
        if (/auto|scroll/.test(overflowX)) {
          left = Math.max(left, x);
          right = Math.min(right, x + parent.clientWidth);
        }
        if (/auto|scroll/.test(overflowY)) {
          top = Math.max(top, y);
          bottom = Math.min(bottom, y + parent.clientHeight);
        }
      }
      return { e, left, right, top, bottom };
    }).filter((r) => r.left < r.right && r.top < r.bottom);
    for (const [i, p] of visibleControls.entries()) for (const q of visibleControls.slice(i + 1)) {
      if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) out.push('겹침 ' + label(p.e) + ' / ' + label(q.e));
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
      const weak = sheet.classList.contains('weak');
      const innerHeight = sheet.clientHeight - 2 * parseFloat(getComputedStyle(sheet).paddingTop);
      const scrolling = sheet.matches('.continuous') ||
        (weak && sheet.scrollHeight > sheet.clientHeight && lines.some((r) => r.top > lines[0].top + 1));
      if (lines.some((r) => r.left < s.left || r.right > s.right || (weak && r.height > innerHeight + 1) ||
        (!scrolling && (r.top < s.top || r.bottom > s.bottom)))) out.push('악보 잘림');
      const video = document.querySelector('#video');
      if (seen(video)) {
        const p = document.querySelector('#practice').getBoundingClientRect();
        const v = video.getBoundingClientRect();
        if ((p.bottom > v.top && p.right > v.left) || (s.bottom > v.top && s.right > v.left)) out.push('연습 화면과 영상 겹침');
      }
    }
    const wave = document.querySelector('#sync-wave');
    if (seen(wave)) {
      const r = wave.getBoundingClientRect();
      const playing = wave.parentElement.id === 'sync-tap';
      if (playing) {
        const preview = document.querySelector('#sync-next').getBoundingClientRect();
        const pad = document.querySelector('#pad').getBoundingClientRect();
        if (r.height !== 72 || preview.bottom > r.top || r.bottom > pad.top) out.push('치는 파형 자리');
      }
      if (wave.parentElement.id === 'sync-first') {
        const card = wave.parentElement.getBoundingClientRect();
        const score = document.querySelector('#tuned-line').getBoundingClientRect();
        const heading = wave.previousElementSibling.getBoundingClientRect();
        if (r.height !== 96 || r.top - heading.bottom < 8 || score.top - r.bottom < 8 ||
          Math.abs(r.width - card.width) > 1) out.push('확인 파형 자리');
      }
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
window.makePage = (rows = 5, w = 1000, h = 1400, positions, title) => {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.fillStyle = '#111';
  if (title) { g.font = 'bold 22px serif'; g.fillText(title, w * .36, h * .028); }
  for (let r = 0; r < rows; r++) {
    const y = h * (positions?.[r] ?? (r + 1) / (rows + 1));
    g.font = '30px serif'; g.fillText('Line ' + (r + 1), w * .06, y - 40);
    for (let l = 0; l < 5; l++) g.fillRect(w * .06, y + l * 12, w * .88, 2);
    for (let b = 0; b <= 4; b++) g.fillRect(w * (.06 + b * .22), y, 3, 50);
    for (let k = 0; k < 16; k++) { g.beginPath(); g.ellipse(w * (.08 + k * .055), y + (k % 4 ? 10 : 42), 8, 6, 0, 0, 7); g.fill(); g.fillRect(w * (.08 + k * .055) + 6, y - 26, 2, 40); }
  }
  return new Promise((r) => c.toBlob(r, 'image/png'));
};
window.makeSound = (sec, clicks = true, bpm = 120, beatUntil = sec) => {
  const rate = 8000, data = new DataView(new ArrayBuffer(44 + sec * rate));
  const str = (o, s) => [...s].forEach((ch, i) => data.setUint8(o + i, ch.charCodeAt()));
  str(0, 'RIFF'); data.setUint32(4, 36 + sec * rate, true); str(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, rate, true); data.setUint32(28, rate, true); data.setUint16(32, 1, true); data.setUint16(34, 8, true); str(36, 'data'); data.setUint32(40, sec * rate, true);
  const beat = 60 * rate / bpm;
  let seed = 1101;
  for (let i = 0; i < sec * rate; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = (seed / 2 ** 32 - .5) * 4;
    // 박을 추정하는 시험용 신호. 짧은 펄스는 첫 소리로 확정하지 않는다.
    const click = clicks && i < beatUntil * rate && i % beat < 64 ? 60 * Math.sin(i * .5) : 0;
    data.setUint8(44 + i, 128 + noise + click);
  }
  return new Blob([data.buffer], { type: 'audio/mpeg' });
};
window.pick = (selector, files) => { const t = new DataTransfer(); for (const f of files) t.items.add(f); const n = document.querySelector(selector); n.files = t.files; n.dispatchEvent(new Event('change')); };
`;
const open = async () => {
  await send('Page.navigate', { url });
  await until(`document.readyState === 'complete' && !document.querySelector('#new-song')?.disabled`);
  await run(helpers);
};
// 저장한 연습은 연습 탭의 지정한 연습에서 연다.
const openExercise = async (title) => {
  await tap('#open-drill');
  await run(`for (const side of ['pad', 'kit']) {
    document.querySelector('#side [data-side="' + side + '"]').click();
    const row = [...document.querySelectorAll('#mine-items li > button:first-child')].find((node) => node.textContent.includes(${JSON.stringify(title)}));
    if (row) { row.click(); break; }
  }`);
  await until(`document.querySelector('#drills').hidden`);
};
const openSong = async (title) => {
  await run(`[...document.querySelectorAll('.song')].find((b) => b.textContent.includes(${JSON.stringify(title)})).click()`);
  await until(`document.querySelector('#home').hidden`)
};
const paperAt = (x, y) => run(`(() => { const r = document.querySelector('#paper').getBoundingClientRect(); return [r.x + ${x} * r.width, r.y + ${y} * r.height]; })()`);
const pressAt = async (point) => {
  await mouse('mousePressed', point);
  await mouse('mouseReleased', point);
};
const dialogOpen = (id) => run(`document.querySelector('${id}').open`);
const backdrop = () => run(`(() => {
  const { left, top, right, bottom } = document.querySelector('dialog[open]').getBoundingClientRect();
  return [[2, 2], [innerWidth - 2, 2], [2, innerHeight - 2], [innerWidth - 2, innerHeight - 2]]
    .find(([x, y]) => x < left || x >= right || y < top || y >= bottom);
})()`);
async function closeBackdrop(id, from) {
  const outside = await backdrop();
  const padding = await run(`(() => {
    const rect = document.querySelector('${id}').getBoundingClientRect();
    return [rect.left + rect.width / 2, rect.top + 3];
  })()`);
  await pressAt(padding);
  assert.equal(await dialogOpen(id), true, id);
  await mouse('mousePressed', from ?? padding);
  await mouse('mouseMoved', outside);
  await mouse('mouseReleased', outside);
  assert.equal(await dialogOpen(id), true, id);
  await run(`document.querySelector('${id}').click()`);
  assert.equal(await dialogOpen(id), true, id);
  await run(`document.addEventListener('click', (event) => { window.backdropTarget = event.target.id; }, { capture: true, once: true })`);
  await pressAt(outside);
  await until(`!document.querySelector('${id}').open`);
  assert.equal(await run('backdropTarget'), id === '#click-dialog' ? 'click-backdrop' : id.slice(1));
}
// 창의 머리줄을 끌어내린다. 떼기 전에 쉬지 않으면(rest 0) 튕긴 것이 된다.
async function pullDown(id, dy, { touch = false, rest = 150, from = 'h2', during } = {}) {
  const [x, y] = await center(`${id} ${from}`);
  // 튕길 때는 기기가 바빠도 같은 빠르기가 되게 16ms마다 움직인 것으로 적는다.
  const began = Date.now() / 1000;
  const at = (step) => (rest ? undefined : began + step * 0.016);
  await put(touch, 'Pressed', [x, y], at(0));
  for (let i = 1; i <= 4; i++) {
    await put(touch, 'Moved', [x, y + dy * i / 4], at(i));
    await wait(10);
  }
  await wait(rest);
  await during?.();
  await put(touch, 'Released', [x, y + dy], at(5));
}
const sheetNow = (id) => run(`(() => {
  const dialog = document.querySelector('${id}');
  const backdrop = dialog.matches('#click-dialog:not(.practice)') ? document.querySelector('#click-backdrop') : null;
  return { open: dialog.open, y: Math.round(new DOMMatrix(getComputedStyle(dialog).transform).m42),
    dim: +getComputedStyle(backdrop ?? dialog, backdrop ? null : '::backdrop').opacity,
    inline: dialog.style.transform, state: dialog.className.replace(/ask|practice/g, '').trim() };
})()`);
const still = { open: true, y: 0, dim: 1, inline: '', state: '' };
const touchPaper = async (x, y) => {
  await pressAt(await paperAt(x, y));
  await wait(60);
};
const dragPaper = async (x1, y1, x2, y2) => {
  await mouse('mousePressed', await paperAt(x1, y1));
  await mouse('mouseMoved', await paperAt(x2, y2));
  await mouse('mouseReleased', await paperAt(x2, y2));
  await wait(60);
};
const typeBpm = async (value) => {
  await run(`(() => { const n = document.querySelector('#bpm'); n.value = '${value}'; n.dispatchEvent(new Event('input')); n.dispatchEvent(new Event('blur')); })()`);
  await wait(60);
};
async function checkNum(selector) {
  const { border, gap, height } = await run(`(() => {
    const input = document.querySelector('${selector}');
    const rect = input.getBoundingClientRect();
    const unit = input.closest('.num-unit')?.querySelector('span');
    return { border: getComputedStyle(input).borderTopWidth, height: rect.height,
      gap: unit?.hidden ? 0 : unit ? unit.getBoundingClientRect().left - rect.right : null };
  })()`);
  assert.equal(border, '0px', selector);
  assert.ok(height >= 44, selector);
  if (selector !== '#bpm') assert.ok(gap !== null && gap >= 0 && gap <= 4, selector);
}
const typeCount = (selector, value) => run(`(() => {
  const input = document.querySelector('${selector}');
  input.focus();
  input.value = ${JSON.stringify(String(value))};
  input.dispatchEvent(new Event('change'));
  input.blur();
})()`);
const setFirst = (value) => run(`(() => {
  const input = document.querySelector('#first');
  input.focus();
  input.value = ${JSON.stringify(String(value))};
})()`);
const firstValue = () => run(`document.querySelector('#first').valueAsNumber`);
const resizeState = () => run(`document.querySelectorAll('.resize-handle').length`);
const lineWidth = () => run(`parseFloat(document.querySelector('#boxes .box').style.width) / 100`);
const boxCount = () => run(`document.querySelectorAll('#boxes .box').length`);
async function pickResize(x, y) {
  await pressAt(await paperAt(x, y));
  await pressAt(await paperAt(x, y));
  assert.equal(await resizeState(), 4);
}
async function dragHandle(edge, dx, dy, onMove) {
  const point = await center(`.resize-handle[data-edge="${edge}"]`);
  const [left, top] = await paperAt(0, 0);
  const [right, bottom] = await paperAt(1, 1);
  const dest = [point[0] + dx * (right - left), point[1] + dy * (bottom - top)];
  await mouse('mousePressed', point);
  await mouse('mouseMoved', dest);
  await onMove?.();
  await mouse('mouseReleased', dest);
}
const scrubTo = (sec) => run(`(() => {
  const scrub = document.querySelector('#scrub');
  scrub.value = ${sec};
  scrub.dispatchEvent(new Event('input'));
})()`);
// 반복은 video가 아니라 loop.js가 소리를 내므로 화면이 보여 주는 시각과 재생 상태를 읽는다.
const heardTime = () => run(`document.querySelector('#scrub').valueAsNumber`);
const pageShown = () => run(`(() => {
  const pager = document.querySelector('#sheet-pager');
  return pager.checkVisibility() && document.querySelectorAll('#sheet > .page').length === 1 &&
    !document.querySelector('#sheet').matches('.continuous') ? document.querySelector('#sheet-number').textContent : null;
})()`);
// 악보 위에서 가로 dx, 세로 dy만큼 끈다. 손가락은 Chrome의 진짜 터치 입력으로 보낸다.
async function dragSheet(selector, dx, dy, touch = false) {
  const [x, y] = typeof selector === 'string' ? await center(selector) : selector;
  const points = [1, 2, 3, 4].map((i) => [x + dx * i / 4, y + dy * i / 4]);
  if (touch) {
    const dispatch = (type, ...touchPoints) => send('Input.dispatchTouchEvent', { type, touchPoints });
    await dispatch('touchStart', { x, y });
    for (const [px, py] of points) await dispatch('touchMove', { x: px, y: py });
    await dispatch('touchEnd');
  } else {
    await mouse('mousePressed', [x, y]);
    for (const point of points) await mouse('mouseMoved', point);
    await mouse('mouseReleased', points.at(-1));
  }
  await wait(60);
}
const ready = () => until(`document.querySelector('#video').duration > 0 && document.querySelector('#sync-ready').checkVisibility()`);
const near = (values, wanted, by = 0.02) => assert.ok(values.length === wanted.length && values.every((value, i) => Math.abs(value - wanted[i]) < by), `${values} / ${wanted}`);
const startsOf = ({ bars }) => bars.map(({ start }) => start);
const mediaTime = () => run(`document.querySelector('#video').currentTime`);

async function reviewPlayback({ index, beats, bpm, checkLayout = false }) {
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  await setFirst(3.37);
  await run(`document.querySelector('#first').blur()`);
  await typeBpm(bpm);
  const start = () => 3.37 + index * 60 * beats / bpm;
  near([await mediaTime()], [start()], 0.001);
  const playBox = await positions('#sync-play', '#sync-review-stop');
  if (checkLayout) await check('첫 박 재생 전');
  await run(`(() => {
    const video = document.querySelector('#video');
    video.play = function () {
      window.reviewPlayTime = this.currentTime;
      return HTMLMediaElement.prototype.play.call(this);
    };
  })()`);
  await tap('#sync-play');
  assert.equal(await text('#sync-play'), '일시정지');
  near([await run('reviewPlayTime')], [start()], 0.001);
  assert.deepEqual(await positions('#sync-play', '#sync-review-stop'), playBox);
  if (checkLayout) await check('첫 박 재생 중');
  await tap('#sync-play');
  const paused = await mediaTime();
  assert.ok(paused > start() + 0.02);
  assert.equal(await text('#sync-play'), '재생');
  await typeBpm(bpm + 1);
  near([await mediaTime()], [paused], 0.001);
  await tap('#sync-play');
  near([await run('reviewPlayTime')], [paused], 0.001);
  await tap('#sync-review-stop');
  const relocated = 3.37 + index * 60 * beats / (bpm + 1);
  near([await mediaTime()], [relocated], 0.001);
  assert.equal(await run(`document.querySelector('#video').paused`), true);
  await tap('#sync-play');
  await at(await run(`document.querySelector('#video').duration - 0.2`));
  await until(`document.querySelector('#sync-play').textContent === '재생'`);
  near([await mediaTime()], [relocated], 0.001);
  await run(`delete document.querySelector('#video').play`);
  await tap('#step-back');
}

async function directPracticeBpm() {
  const speedValue = () => run(`document.querySelector('#speed').value`);
  const rate = () => run(`document.querySelector('#video').playbackRate`);
  const enter = () => send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter' });
  const typeSpeed = (value) => run(`(() => {
    const input = document.querySelector('#speed');
    input.focus();
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input'));
  })()`);
  await checkNum('#speed');
  await tap('#speed');
  await send('Input.insertText', { text: '209' });
  assert.equal(await speedValue(), '209');
  await run(`document.querySelector('#video').dispatchEvent(new Event('durationchange'))`);
  assert.equal(await speedValue(), '209');
  assert.equal(await rate(), 1);
  await check('BPM 직접 적기');
  await enter();
  assert.equal(await rate(), 209 / 240);
  await tap('#play-toggle');
  await typeSpeed('210');
  await enter();
  assert.equal(await rate(), 210 / 240);
  assert.equal(await run(`document.querySelector('#video').paused`), false);
  await tap('#play-toggle');
  await tap('#back-to-songs');
  await openSong('시험');
  await until(`!document.querySelector('#play-toggle').disabled`);
  await assertSpeed('', 210, 240);
  await tap('#slower');
  await assertSpeed('', 200, 240);
  await typeSpeed('209');
  await enter();
  await tap('#faster');
  await assertSpeed('', 210, 240);
  for (const value of ['', '숫자']) {
    await typeSpeed(value);
    await tap('#practice-title');
    await assertSpeed('', 210, 240);
  }
  // 적던 숫자를 끝내지 않고 버튼을 눌러도 적던 값부터 센다.
  await typeSpeed('183');
  await run(`(() => {
    const button = document.querySelector('#faster');
    for (const type of ['pointerdown', 'pointerup']) button.dispatchEvent(new PointerEvent(type, { isPrimary: true, bubbles: true }));
    button.dispatchEvent(new MouseEvent('click', { detail: 1 }));
  })()`);
  await assertSpeed('', 190, 240);
  await typeSpeed('500');
  await enter();
  assert.equal(await text('#toast span'), '60~360 BPM 사이로 맞춥니다.');
  await assertSpeed('', 360, 240);
  assert.equal(await run(`document.querySelector('#faster').disabled`), true, '가장 빠르면 +10은 꺼진다');
  await tap('#slower');
  await assertSpeed('', 350, 240);
  // 끝값을 적다가 꺼지는 버튼을 눌러도 화면과 실제 빠르기가 같다. Safari는 이때 손을 뗀 것을 알리지 않는다.
  await typeSpeed('120');
  await enter();
  await typeSpeed('360');
  await run(`document.querySelector('#faster').dispatchEvent(new PointerEvent('pointerdown', { isPrimary: true, bubbles: true }))`);
  await wait(500);
  await assertSpeed('', 360, 240);
  await tap('#slower');
  await dragNumber('#speed', [60, 120]);
  await assertSpeed('', 360, 240);
  await dragNumber('#speed', [20, 12]);
  await assertSpeed('', 360, 240);
  await typeSpeed('1');
  await enter();
  await assertSpeed('', 60, 240);
  assert.deepEqual(await run(`['#slower', '#faster'].map((id) => document.querySelector(id).disabled)`), [true, false]);
  await typeSpeed('72');
  await enter();
  await holdButton('#slower');
  await assertSpeed('', 60, 240);
  assert.equal(await run(`document.querySelector('#slower').disabled`), true);
  await typeSpeed('240');
  await enter();
  assert.equal(await rate(), 1);
  await checkDial('', 240);
  // 적다가 [원본]을 누르면 적던 것은 버리고 원본으로 간다.
  await typeSpeed('150');
  await tap('.speed:has(#speed) .original');
  await assertSpeed('', 240, 240);
  assert.equal((await stored('<b>시험</b> 곡')).song.loop.rate, 1);
  // 빠르기 숫자는 두 번 누름을 기다리지 않고 바로 적는다.
  // 끌던 중에 곡을 닫으면 끌던 값은 버린다. 다시 연 곡에도 넘어가지 않는다.
  await dragNumber('#speed', [-40], { during: async () => {
    assert.equal(await speedValue(), '235');
    await run(`document.querySelector('#back-to-songs').click()`);
    await until(`!document.querySelector('#home').hidden`);
    await openSong('<b>시험</b> 곡');
    await until(`!document.querySelector('#play-toggle').disabled`);
  } });
  await wait(150);
  await assertSpeed('', 240, 240);
  assert.equal((await stored('<b>시험</b> 곡')).song.loop.rate, 1);
}

// 연습·맞추기 화면의 −10, 숫자, +10. 원본에서 시작해 원본으로 끝난다.
async function checkDial(prefix, original) {
  const [slower, number, faster] = ['slower', 'speed', 'faster'].map((name) => `#${prefix}${name}`);
  const speed = (value) => assertSpeed(prefix, value, original);
  // 원래 빠르기로는 오른쪽 [원본]을 눌러 간다. 숫자를 두 번 눌러서는 가지 않는다.
  const back = () => tap(prefix ? '#sync-rate .original' : '.speed:has(#speed) .original');
  const below = Math.ceil(original / 10) * 10 - 10;
  await wait(200); // 앞에서 바꾼 빠르기의 저장이 끝난 뒤부터 센다.
  await run(`(() => {
    window.applied = [];
    window.puts = 0;
    const video = document.querySelector('#video');
    const { get, set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate');
    Object.defineProperty(video, 'playbackRate', { configurable: true, get, set(rate) { applied.push(rate); set.call(this, rate); } });
    window.realPut ??= IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) { puts++; return realPut.apply(this, args); };
  })()`);
  // 손을 뗀 뒤 한 번만 적용하고, 연습 화면은 저장도 한 번만 한다.
  const once = async (work, count = 1) => {
    await run('applied.length = puts = 0');
    await work();
    await wait(100);
    const [rates, saves] = await run('[applied, puts]');
    assert.deepEqual([rates.length, saves], [count, prefix ? 0 : count]);
    return rates[0];
  };
  const waiting = (value) => async () => {
    if (value) assert.equal(await run(`(({ value, textContent }) => +(value ?? textContent))(document.querySelector('${number}'))`), value);
    // 그 사이 화면을 다시 그려도 숫자가 돌아가지 않는다.
    const shown = await run(`(() => {
      const node = document.querySelector('${number}');
      const before = node.value ?? node.textContent;
      document.querySelector('#video').dispatchEvent(new Event('durationchange'));
      return [before, node.value ?? node.textContent];
    })()`);
    assert.equal(shown[0], shown[1]);
    assert.deepEqual(await run('[applied.length, puts]'), [0, 0], '떼기 전에는 적용하지 않는다');
  };
  await speed(original);
  assert.equal(await once(() => tap(slower)), below / original);
  await speed(below);
  assert.equal(await once(() => tap(faster)), 1, '원본에서 멈춘다');
  const last = () => run(`document.querySelector('${faster}').disabled`);
  assert.equal(await last(), Boolean(prefix), '맞추기는 원본이 최고다');
  if (!prefix) {
    // 원본에서 다시 누르면 더 빨라지고, 150%에서만 꺼진다.
    const next = Math.floor(original / 10) * 10 + 10;
    assert.equal(await once(() => tap(faster)), next / original);
    await speed(next);
    await holdButton(faster);
    const fast = +await run(`document.querySelector('${number}').value`);
    assert.ok(fast >= next + 20 && fast <= original * 1.5, `원본 넘어 꾹 누르기 ${fast}`);
    while (!await last()) await tap(faster);
    await speed(original * 1.5);
    await back();
    await speed(original);
  }
  for (const touch of [false, true]) {
    assert.equal(await once(() => dragNumber(number, [-12, -26], { touch, during: waiting(original - 3) })), (original - 3) / original);
    await speed(original - 3);
    await once(() => dragNumber(number, [-30, 0], { touch }), 0);
    await speed(original - 3);
    assert.equal(await once(back), 1);
    await speed(original);
    await once(back, 0);
    await speed(original);
    await once(() => holdButton(slower, { touch, during: waiting() }));
    const held = await run(`(({ value, textContent }) => +(value ?? textContent))(document.querySelector('${number}'))`);
    assert.ok(held % 10 === 0 && held <= below - 10 && held >= below - 50, `꾹 누르기 ${held}`);
    await once(back);
    // 꾹 누르다 원본에 닿은 뒤에 떼도 적용된다.
    await dragNumber(number, [-30, -60], { touch });
    await speed(original - 7);
    assert.equal(await once(() => holdButton(faster, { touch, during: waiting(original) })), 1);
    await speed(original);
  }
  if (!prefix) {
    // 적고 Enter를 안 친 채 [원본]을 눌러도 적던 값이 아니라 원본으로 간다.
    await tap(slower);
    await tap(number);
    await send('Input.insertText', { text: String(below - 20) });
    await back();
    await wait(200);
    await speed(original);
  }
  await run(`delete document.querySelector('#video').playbackRate; IDBObjectStore.prototype.put = realPut`);
}
const row = (r) => (r + 1) / 6 + 0.012;

async function assertCurrentBar(num, index) {
  assert.equal(await run(`document.querySelectorAll('#sheet .head, #sheet .ln.now').length`), 0);
  const current = await run(`[...document.querySelectorAll('#sheet .hit-bar.now, #sheet [aria-current]')].map((hit) =>
    [+hit.dataset.num, +hit.dataset.bar, hit.matches('.hit-bar.now'), hit.getAttribute('aria-current')])`);
  assert.deepEqual(current, num === undefined ? [] : [[num, index, true, 'true']]);
}

async function touchSettings() {
  const touch = (selector) => run(`getComputedStyle(document.querySelector('${selector}')).touchAction`);
  for (const selector of ['html', 'body']) assert.equal(await touch(selector), 'pan-x pan-y');
  for (const selector of ['#paper', '#sheet']) assert.equal(await touch(selector), 'none');
  assert.equal(await touch('#scrub'), 'auto');
  const styles = await run(`['html', 'body', '.songs', '.body', 'dialog'].map((selector) => {
    const style = getComputedStyle(document.querySelector(selector));
    return [style.overscrollBehavior, style.overflow];
  })`);
  assert.deepEqual(styles, [['none', 'hidden'], ['none', 'hidden'], ['auto', 'visible'], ['none', 'auto'], ['none', 'auto']]);
  assert.match(await run(`document.querySelector('meta[name="viewport"]').content`), /maximum-scale=1, user-scalable=no/);
  assert.equal(await run(`(() => {
    const event = new Event('gesturestart', { cancelable: true });
    document.dispatchEvent(event);
    return event.defaultPrevented;
  })()`), true);
}

async function bottomNavigation() {
  const current = (id) => until(`document.querySelector('#bottom-nav [aria-current="page"]')?.id === '${id}'`);
  const tabsFit = () => run(`[...document.querySelectorAll('#bottom-nav button')].every((button) => {
    const { left, top, right, bottom, width, height } = button.getBoundingClientRect();
    const [x, y] = [(left + right) / 2, (top + bottom) / 2];
    const screen = document.querySelector('.hub:not([hidden])').getBoundingClientRect();
    return width >= 44 && height >= 44 && button.contains(document.elementFromPoint(x, y)) &&
      left >= 0 && right <= innerWidth && bottom <= innerHeight &&
      top >= screen.bottom;
  })`);
  assert.deepEqual(await run(`[...document.querySelectorAll('#bottom-nav button')].map((node) => node.textContent)`),
    ['내 곡', '연습', '메트로놈', '기록']);
  await current('open-songs');
  assert.equal(await tabsFit(), true);
  assert.equal(await text('#home > h1'), '내 곡');
  assert.equal(await text('#library-heading'), '곡 목록');
  assert.equal(await text('#new-song'), '새 곡 만들기');
  assert.equal(await run(`document.querySelector('#new-song').matches('.go') &&
    !document.querySelector('#home').textContent.includes('줄 표시 채우기')`), true);
  await tap('#open-drill');
  await current('open-drill');
  assert.equal(await run(`document.querySelector('#close-drill')`), null);
  assert.equal(await run(`document.activeElement.id === 'drill-heading' &&
    ['#drill-pick', '#drill-pad-items button', '#drill-source', '#drill-link'].every((id) => document.querySelector(id).checkVisibility())`), true);
  await check('하단바 연습');
  await tap('#open-records');
  await current('open-records');
  assert.equal(await run(`document.querySelector('#records-empty').checkVisibility()`), true);
  assert.equal(await text('#records-empty'), '연습하면 날마다 무엇을 쳤는지 남아요. 곡을 처음부터 끝까지 재생하거나 반복 구간을 한 바퀴 마치면 최고 빠르기가 기록돼요.');
  assert.equal(await run(`document.querySelector('#record-list').children.length`), 0);

  await run('history.back()');
  await current('open-drill');
  assert.equal(await run(`document.querySelector('#drill-pick').checkVisibility()`), true);
  await run('history.forward()');
  await current('open-records');
  await tap('#open-click');
  await current('open-click');
  assert.equal(await dialogOpen('#click-dialog'), true);
  assert.equal(await tabsFit(), true);
  await run('history.back()');
  await current('open-records');
  assert.equal(await dialogOpen('#click-dialog'), false);
  await run(spySounds);
  for (const tab of ['open-drill', 'open-records', 'open-records', 'open-songs']) {
    await tap('#open-click');
    await current('open-click');
    await settled();
    assert.equal(await tabsFit(), true);
    assert.equal(await run(`document.querySelector('#click-dialog').getBoundingClientRect().bottom <
      document.querySelector('#bottom-nav').getBoundingClientRect().top`), true);
    await run(`document.querySelector('#click-start').scrollIntoView({ block: 'center' })`);
    await run('sounds.length = 0');
    await tap('#click-start');
    assert.equal(await text('#click-start'), '멈추기');
    await until('sounds.some(({ on }) => on)');
    await tap('#' + tab);
    await current(tab);
    assert.equal(await dialogOpen('#click-dialog'), false);
    await until(`document.querySelector('#click-start').textContent === '시작' && !document.querySelector('#click-dots .on')`);
  }
  await tap('#new-song');
  assert.equal(await run(`document.querySelector('#bottom-nav').getClientRects().length`), 0);
  await tap('#step-back');
  await current('open-songs');

  const seed = await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const id = crypto.randomUUID();
    const other = crypto.randomUUID();
    const pageBlob = await makePage();
    const mediaBlob = makeSound(8);
    const bundles = [[id, '기록 확인 곡'], [other, '기록 없는 곡']].map(([id, title]) => {
      const page = { id: crypto.randomUUID(), mime: 'image/png', blob: pageBlob };
      const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: mediaBlob };
      const song = { id, title, pageIds: [page.id], mediaId: media.id, loop: { a: null, b: null, rate: 1, prepSec: 0 } };
      const bars = [{ id: crypto.randomUUID(), songId: id, pageId: page.id, x: 0.05, y: 0.25, w: 0.9, h: 0.2,
        start: 1, end: null, joinsNext: false }];
      return { song, assets: [page, media], bars };
    });
    await repo.addAll(bundles);
    const key = 'drum-practice.best';
    const previous = localStorage.getItem(key);
    const records = JSON.stringify({ ...JSON.parse(previous ?? '{}'), [id]: { loop: 90 } });
    localStorage.setItem(key, records);
    return { id, other, previous, records };
  })()`);
  await open();
  await tap('#open-records');
  assert.deepEqual(await run(`[...document.querySelectorAll('#record-list li')].map((row) => [...row.children].map((child) => child.textContent))`),
    [['기록 확인 곡', '반복 90%']]);
  assert.equal(await run(`localStorage.getItem('drum-practice.best')`), seed.records);
  await tap('#open-songs');
  await openSong('기록 확인 곡');
  await practiceReady();
  assert.equal(await run(`document.querySelector('#bottom-nav').getClientRects().length`), 0);
  assert.equal(await run(`(() => {
    const nav = document.querySelector('#bottom-nav');
    const measure = () => ['#sheet', '#play-toggle'].map((id) => document.querySelector(id).getBoundingClientRect().toJSON());
    const withNav = measure();
    nav.remove();
    const withoutNav = measure();
    document.querySelector('#app').append(nav);
    return JSON.stringify(withNav) === JSON.stringify(withoutNav);
  })()`), true, '숨겨진 하단바는 악보와 재생 버튼의 좌표 및 크기에 영향이 없다');
  await center('#play-toggle');
  await tap('#back-to-songs');
  await current('open-songs');
  assert.equal(await tabsFit(), true);
  await run(`(async ({ id, other, previous }) => {
    const repo = await (await import('./db.js')).openRepo();
    await repo.deleteSong(other);
    await repo.deleteSong(id);
    if (previous === null) localStorage.removeItem('drum-practice.best');
    else localStorage.setItem('drum-practice.best', previous);
  })(${JSON.stringify(seed)})`);
  await open();
}

async function newSong() {
  await check('곡 없음');
  await tap('#new-song');
  await check('악보 찍기');
  await run(`makePage().then((b) => pick('#capture-page', [new File([b], '사진.png', { type: 'image/png' })]))`);
  await until(`!document.querySelector('#scan-preview').hidden`);
  await closeBackdrop('#scan-dialog', await center('.scan-handle'));
  assert.equal(await run(`document.querySelectorAll('#page-list li, #scan-surface canvas').length`), 0);
  await run(`makePage().then((b) => pick('#capture-page', [new File([b], '다음 사진.png', { type: 'image/png' })]))`);
  await until(`!document.querySelector('#scan-preview').hidden && document.querySelector('#scan-dialog').open`);
  await check('모서리 맞추기');
  const scanPhoto = (clockwise = false) => run(`(() => {
    const canvas = document.querySelector('#scan-surface canvas');
    const { width, height } = canvas;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext('2d');
    // 원본에서 첫 오선 위와 그 반대편 여백의 픽셀을 비교한다.
    const points = [[100, 234], [899, 1165]];
    const pixels = points.map(([x, y]) => [...ctx.getImageData(
      ${clockwise} ? width - 1 - y : x, ${clockwise} ? x : y, 1, 1).data]);
    return { width, height, ratio: rect.width / rect.height, pixels };
  })()`);
  const original = await scanPhoto();
  assert.notDeepEqual(original.pixels[0], original.pixels[1]);
  await tap('#scan-rotate');
  const rotated = await scanPhoto(true);
  assert.deepEqual([rotated.width, rotated.height], [original.height, original.width]);
  near([rotated.ratio], [1 / original.ratio], 0.002);
  assert.deepEqual(rotated.pixels, original.pixels);
  await check('사진 돌림');
  for (let i = 0; i < 3; i++) await tap('#scan-rotate');
  assert.deepEqual(await scanPhoto(), original);
  assert.equal(await run(`document.querySelectorAll('.scan-handle').length`), 4);
  assert.equal(await run(`getComputedStyle(document.querySelector('.scan-handle')).touchAction`), 'none');
  assert.equal(await run(`getComputedStyle(document.querySelector('#paper-image')).webkitUserDrag`), 'none');
  for (const [i, [dx, dy]] of [[12, 12], [-12, 12], [-12, -12], [12, -12]].entries()) {
    const selector = `#scan-original .scan-handle:nth-of-type(${i + 1})`;
    assert.ok(await run(`(() => {
      const { left, top, right, bottom } = document.querySelector('${selector}').getBoundingClientRect();
      return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
    })()`), `화면 밖 손잡이: ${i + 1}`);
    const [x, y] = await center(selector);
    const position = () => run(`(() => {
      const { left, top } = document.querySelector('${selector}').style;
      return [left, top];
    })()`);
    const start = await position();
    await mouse('mousePressed', [x, y]);
    await mouse('mouseMoved', [x + dx, y + dy]);
    assert.notDeepEqual(await position(), start, `움직이지 않는 손잡이: ${i + 1}`);
    await mouse('mouseMoved', [x - dx / 2, y - dy / 2]);
    await mouse('mouseReleased', [x - dx / 2, y - dy / 2]);
    assert.deepEqual(await position(), start);
  }
  await tap('#scan-preview');
  assert.deepEqual([original.width, original.height], [1000, 1400]);
  assert.deepEqual(await run(`(() => {
    const { width, height } = document.querySelector('#scan-result canvas');
    return [width, height];
  })()`), [original.width, original.height]);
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
  // 이후 줄 좌표 시험에서는 두 장 모두 같은 PNG 시험 악보를 사용한다.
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
  assert.equal(await run('document.activeElement.id'), 'connection-code', '바로 붙여 넣을 수 있다');
  await closeBackdrop('#connect-dialog');
  await tap('#get-youtube');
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
  await run(`window.fetch = ((previous) => (url, options) => String(url).endsWith('/score')
    ? Promise.resolve(new Response(null, { status: 404 })) : previous(url, options))(fetch)`);
  await tap('#step-next');
  await until(`document.querySelector('#sheet-fallback').checkVisibility()`);
  await run(`window.confirm = () => true;`);
  await tap('#sheet-fallback');
  await until(`document.querySelector('#paper').checkVisibility()`);
  await check('줄 표시 전');

  const counts = () => run(`[...document.querySelectorAll('.box')].map((box) => box.querySelectorAll('u').length + 1)`);
  assert.equal(await text('#count-label'), '한 줄에');
  await tap('#count-more');
  assert.equal(await run(`document.querySelector('#count').value`), '5');
  await dragPaper(0.04, row(0) - 0.05, 0.96, row(0) + 0.05);
  assert.equal(await text('#count-label'), '1번째 줄');
  assert.deepEqual(await counts(), [5]);
  await typeCount('#count', 12);
  await touchPaper(0.5, row(2));
  assert.deepEqual(await counts(), [12, 5], '긴 쉼표만 있으면 처음 정한 마디 수로 넣는다');
  await typeCount('#count', 4);
  await touchPaper(0.5, row(1));
  assert.deepEqual(await counts(), [12, 4, 4], '긴 쉼표를 다음 줄에 복사하지 않는다');
  assert.equal(await text('.box.picked b'), '2', '중간에 넣은 줄을 고른다');
  assert.equal(await text('#step-title'), '2번째 줄은 몇 마디인가요?');
  assert.match(await text('#step-help'), /점선을 끌면 마디 폭을 바꿉니다/);
  if (view === '전화') {
    await resize(375, height);
    assert.ok(await run(`(() => {
      const help = document.querySelector('#step-help');
      return help.getBoundingClientRect().height <= 4 * parseFloat(getComputedStyle(help).lineHeight);
    })()`));
    await resize(width, height);
  }
  await pickResize(0.5, row(1));
  await touchPaper(0.5, row(4));
  assert.equal(await resizeState(), 0);
  await touchPaper(0.5, row(0));
  await typeCount('#count', 4);
  await touchPaper(0.5, row(0));
  await lineBar();
  await check('아래 바 처음 표시');
  await touchPaper(0.5, row(1));
  assert.equal(await text('#count-label'), '2번째 줄');
  await checkNum('#count');
  await check('줄 고름');
  await typeCount('#count', 7);
  assert.deepEqual(await counts(), [4, 7, 4]);
  for (const value of [0, 65, 7.5, '']) {
    await typeCount('#count', value);
    assert.equal(await run(`document.querySelector('#count').value`), '7');
  }
  // 두 번 누르면 고치기 전 마디 수로, 잘못 눌렀으면 되돌리기로 돌아온다.
  for (const touch of [false, true]) {
    await tapTwice('#count', touch);
    assert.equal(await run(`document.querySelector('#count').value`), '4');
    await tap('#toast button');
    assert.equal(await run(`document.querySelector('#count').value`), '7');
  }
  await tapTwice('#count');
  await hideToast();
  await tapTwice('#count');
  assert.equal(await run(`document.querySelector('#toast').hidden`), true, '이미 원래 값이면 아무 일도 없다');
  await tap('#count-less');
  await tap('#count-less');
  await touchPaper(0.5, row(1));
  assert.equal(await run(`document.querySelector('#count-hint').checkVisibility()`), true);
  assert.deepEqual(await countControlsVisible(), [false, false, false]);
  await typeCount('#count', 6);
  assert.deepEqual(await counts(), [4, 2, 4]);
  await touchPaper(0.5, row(3));
  assert.equal(await text('#count-label'), '4번째 줄');
  assert.deepEqual(await counts(), [4, 2, 4, 4]);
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
  await ready();
  assert.equal(await run(`document.querySelector('#sync-play').disabled`), true, 'BPM을 적어야 음악을 재생할 수 있다');
  await assertSpeed('sync-', '100%');
  const unknownSpeedButtons = await positions('#sync-slower', '#sync-faster');
  await check('BPM 적기 전');
  await checkNum('#bpm');
  assert.equal(await run(`document.querySelector('#bpm').placeholder`), '눌러서 적기');
  await typeBpm(20);
  assert.match(await text('#step-state'), /30에서 300/);
  // 새 곡은 두 번 누르면 BPM은 적기 전, 박 수는 4로 간다.
  const bpmText = () => run(`document.querySelector('#bpm').value`);
  await tapTwice('#bpm');
  assert.deepEqual([await bpmText(), await text('#step-state')], ['', '']);
  await typeBpm(240);
  for (const touch of [false, true]) {
    await tapTwice('#bpm', touch);
    assert.equal(await bpmText(), '');
    assert.equal((await stored('<b>시험</b> 곡')).song.tempo, undefined);
    await tap('#toast button');
    assert.equal(await bpmText(), '240');
  }
  await tap('#beats-more');
  await tap('#beats-more');
  assert.equal(await text('#beats'), '6박');
  await tapTwice('#beats');
  assert.equal(await text('#beats'), '4박');
  assert.deepEqual((await stored('<b>시험</b> 곡')).song.tempo, { bpm: 240, beats: 4 });
  await assertSpeed('sync-', 240, 240);
  assert.deepEqual(await positions('#sync-slower', '#sync-faster'), unknownSpeedButtons);
  assert.equal(await text('#step-state'), '');
  assert.equal(await text('#beats'), '4박');

  // 치지 않고 음악이 끝나면 다시 재생할 수 있다.
  await tap('#sync-play');
  await at(44.8);
  await ready();
  assert.match(await text('#toast span'), /첫 박에 한 번/);
  await tap('#sync-play');
  // 치는 중에도 느리게 할 수 있고, 친 시각은 원래 음악 기준이다.
  const playback = () => run(`(({ playbackRate, paused }) => [playbackRate, paused])(document.querySelector('#video'))`);
  for (let i = 0; i < 12; i++) await tap('#sync-slower');
  assert.deepEqual(await playback(), [0.5, false]);
  await assertSpeed('sync-', 120, 240);
  await at(3);
  assert.equal(await run(`document.querySelector('#toast').hidden`), true);
  await check('첫 박 치기');
  await run(`document.querySelector('#sync-faster').focus()`);
  await tap('#pad');
  assert.equal(await run(`document.activeElement.id`), 'sync-faster', '빠르기 버튼을 옮겨도 초점을 유지한다');
  near([await firstValue()], [3], 0.3);
  assert.deepEqual(await playback(), [0.5, false], '확인할 때도 느린 채로 듣는다');
  await tap('#sync-rate .original');
  assert.deepEqual(await playback(), [1, false]);
  assert.equal(await run(`document.querySelector('#first-row').checkVisibility()`), true, '한 번만 치면 끝난다');
  assert.equal(await run(`document.querySelector('#video').paused`), false, '치고 나면 이어서 들으며 확인한다');
  await until(`!document.querySelector('#sync-first .head').hidden`);
  await syncReviewLayout(false);
  await checkNum('#first');
  await checkNum('#tuned-count');
  await run(`(() => {
    const input = document.querySelector('#tuned-count');
    input.focus();
    input.value = '8';
    document.querySelector('#video').dispatchEvent(new Event('timeupdate'));
  })()`);
  assert.equal(await run(`document.activeElement.id`), 'tuned-count');
  assert.equal(await run(`document.querySelector('#video').paused`), true);
  assert.equal(await run(`document.activeElement.value`), '8');
  await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))`);
  const edited = (await stored('<b>시험</b> 곡')).song.draft.lines;
  assert.equal(edited[0].count, 8);
  near([edited[1].start], [edited[0].start + 8]);
  await typeCount('#tuned-count', 4);
  await at(7.3);
  await until(`/2번째 줄/.test(document.querySelector('#sync-first').textContent)`, '들어 보는 줄도 따라간다');
  // 화면을 껐다 켜거나 나갔다 와도 그대로다.
  await tap('#step-exit');
  await check('나간 뒤 목록');
  const drafted = (await stored('<b>시험</b> 곡')).song;
  assert.deepEqual(drafted.tempo, { bpm: 240, beats: 4 });
  const first = drafted.draft.lines[0].start;
  assert.ok(Math.abs(first - 3) < 0.6, `${first}`);
  near(drafted.draft.lines.map(({ start }) => start - first), [0, 4, 6, 10, 14]);
  await open();
  assert.match(await text('.song'), /<b>시험<\/b> 곡이어서 만들기/);
  await openSong('시험');
  await ready();
  assert.equal(await run(`document.querySelector('#bpm').value`), '240');
  // 만들던 곡은 다시 열었을 때의 값이 원래 값이다.
  for (const selector of ['#bpm', '#beats', '#first', '#tuned-count']) await tapTwice(selector);
  assert.equal(await run(`document.querySelector('#toast').hidden`), true);
  assert.deepEqual((await stored('<b>시험</b> 곡')).song, drafted);
  await typeBpm(200);
  await tapTwice('#bpm');
  assert.deepEqual((await stored('<b>시험</b> 곡')).song, drafted);
  // 악보가 음악보다 길면 알려 주고 막는다.
  await typeBpm(60);
  assert.match(await text('#step-state'), /음악보다 깁니다/);
  assert.equal(await run(`document.querySelector('#step-next').disabled`), true);
  await typeBpm(240);
  // 첫 박을 옮기면 모두 함께 움직인다.
  await tap('#sync-play');
  await setFirst(3.5);
  await run(`document.querySelector('#video').dispatchEvent(new Event('durationchange'))`);
  assert.equal(await run(`document.activeElement.id`), 'first');
  assert.equal(await run(`document.querySelector('#video').paused`), true);
  assert.equal(await firstValue(), 3.5);
  await check('첫 박 초 입력 중');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter' });
  await check('첫 박 초 적용');
  near((await stored('<b>시험</b> 곡')).song.draft.lines.map(({ start }) => start), [3.5, 7.5, 9.5, 13.5, 17.5]);
  await assertEarlierFirst();
  // 고친 첫 박은 두 번 누르면 친 때의 값으로 간다.
  for (const touch of [false, true]) {
    await tapTwice('#first', touch);
    near((await stored('<b>시험</b> 곡')).song.draft.lines.map(({ start }) => start), [0, 4, 6, 10, 14].map((start) => first + start), 1e-6);
    await tap('#toast button');
    assert.equal(await firstValue(), 3.5);
  }
  const bpmControlPositions = await positions('#sync-play', '#sync-rate', '#sync-mode');
  await run(`document.querySelector('#sync-redo').scrollIntoView({ block: 'nearest' })`);
  await tap('#sync-redo');
  assert.equal(await run(`document.querySelector('#pad').checkVisibility()`), true);
  assert.deepEqual(await syncControlParents(), ['sync-ready', 'foot', 'foot']);
  await tap('#toast button');
  assert.deepEqual(await syncControlParents(), reviewControlParents);
  assert.deepEqual(await positions('#sync-play', '#sync-rate', '#sync-mode'), bpmControlPositions);
  assert.equal(await firstValue(), 3.5);
  for (const bad of [-1, '', '숫자', 45, 46]) {
    await setFirst(bad);
    await run(`document.querySelector('#first').blur()`);
    assert.equal(await firstValue(), 3.5);
  }
  await check('잘못 적은 첫 박 복구');
  await tap('#first-more');
  await tap('#first-more');
  await tap('#first-less');
  await tap('#step-next');
  await until(`!document.querySelector('#play-toggle').disabled`);
  const saved = await stored('<b>시험</b> 곡');
  assert.equal(saved.song.draft, undefined);
  near(startsOf(saved), Array.from({ length: 18 }, (_, i) => 3.55 + i), 0.002);
}

// 음악 끝을 넘긴 시작, 되돌리기, 끝에서 다시 재생해도 들어 볼 자리가 맞는다.
// AI로 채우기. 맥 서버는 가짜가 답한다.
async function aiFill() {
  await open();
  await run(`localStorage.removeItem('drum-practice.youtube-connection')`);
  const fake = () => run(`(() => {
    window.aiCalls = [];
    window.aiReply = null;
    window.realFetch ??= fetch;
    const measures = (bars) => bars.map((count, i) => ({ left: 0.1 + i * 0.8 / bars.length, right: 0.1 + (i + 1) * 0.8 / bars.length, bars: count, marks: [] }));
    const lines = [[1, 0.2, [1, 1, 1, 1], ''], [1, 0.4, [1, 1, 1, 1], '기둥과 헷갈려요'], [1, 0.6, [2, 1, 1, 1], '']]
      .map(([page, top, bars, unsure]) => ({ page, top, bottom: top + 0.06, unsure, measures: measures(bars) }));
    window.fetch = async (url, options = {}) => {
      if (!String(url).includes('/drum/')) return realFetch(url, options);
      aiCalls.push({ url: String(url), method: options.method ?? 'GET', headers: options.headers, body: options.body });
      if (options.method === 'POST') return Response.json({ job: 'a'.repeat(32) }, { status: 202 });
      if (String(url).endsWith('/score')) return new Response('{}', { status: aiReply?.status ?? 200 });
      while (!aiReply) await new Promise((done) => setTimeout(done, 50));
      return Response.json(aiReply.state ?? { state: 'done', score: { bpm: 100, beats: 4, lines } });
    };
  })()`);
  await fake();
  await tap('#new-song');
  await run(`makePage(5).then((b) => pick('#pages', [new File([b], 'AI 악보.png', { type: 'image/png' })]))`);
  await until(`document.querySelectorAll('#page-list li').length === 1`);
  await tap('#step-next');
  await run(`pick('#media', [new File([makeSound(45)], 'AI 곡.wav', { type: 'audio/wav' })])`);
  await run(`(() => { const n = document.querySelector('#media'); if (!document.querySelector('#title').value) { pick('#media', [new File([makeSound(45)], 'AI 곡.mp3', { type: 'audio/mpeg' })]); } })()`);
  await until(`!document.querySelector('#title-field').hidden`);
  await run(`window.confirm = () => true;`);
  await tap('#sheet-fallback');
  await until(`document.querySelector('#paper').checkVisibility()`);
  const boxes = () => run(`[...document.querySelectorAll('.box b')].map((node) => node.textContent)`);

  await tap('#ai-start');
  assert.match(await text('#connection-state'), /맥의 AI/);
  await closeBackdrop('#connect-dialog');
  await run(`localStorage.setItem('drum-practice.youtube-connection', 'https://server.example/drum#test')`);

  await run(`window.aiLocks = 0;
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
      if (document.hidden) throw new DOMException('시험', 'NotAllowedError');
      aiLocks++;
      return { release: async () => { aiLocks--; } };
    } } });`);
  await tap('#ai-start');
  assert.equal(await text('#ai-start'), '취소');
  assert.match(await text('#ai-state'), /몇 분 걸릴 수 있으니 화면을 켜 두세요/);
  await until('aiLocks === 1', '읽는 동안 화면 켜짐 잠금');
  await run(`Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));`);
  await until('aiLocks === 0', '화면을 벗어나면 잠금을 푼다');
  await run(`delete document.hidden; document.dispatchEvent(new Event('visibilitychange'));`);
  await until('aiLocks === 1', '돌아오면 화면 잠금을 다시 얻는다');
  await check('AI가 읽는 중');
  await tap('#ai-start');
  assert.equal(await text('#ai-start'), 'AI로 채우기');
  await until('aiLocks === 0', '읽기를 취소하면 잠금을 푼다');

  await run(`aiReply = { status: 401 }`);
  await tap('#ai-start');
  await until(`document.querySelector('#connect-dialog').open`);
  await until('aiLocks === 0', '읽기에 실패하면 잠금을 푼다');
  await closeBackdrop('#connect-dialog');
  assert.match(await text('#ai-state'), /연결 코드가 맞지 않습니다.*직접 표시해도/);

  await run(`aiReply = { state: { state: 'failed', reason: 'quota', resetsAt: Date.now() / 1000 + 3600 } }`);
  await tap('#ai-start');
  await until(`document.querySelector('#ai-state').textContent.includes('한도가 찼습니다')`);
  await check('AI 한도');

  await run(`aiCalls.length = 0; aiReply = {}`);
  await tap('#ai-start');
  await until(`document.querySelectorAll('.box').length === 3`);
  await until('aiLocks === 0', '읽기가 끝나면 잠금을 푼다');
  const sent = await run(`aiCalls.find(({ method }) => method === 'POST')`);
  assert.equal(sent.url, 'https://server.example/drum/score');
  assert.equal(sent.headers['X-Key'], 'test');
  assert.ok(JSON.parse(sent.body).pages[0].startsWith('/9j/'), '사진은 JPEG로 다시 그려 보낸다');
  assert.deepEqual(await boxes(), ['1', '2?', '3']);
  assert.match(await text('#ai-state'), /3줄을 채웠습니다.*물음표가 붙은 1줄/);
  assert.equal(await run(`document.querySelector('#ai-start').hidden`), true);
  await check('AI가 채움');
  await tap('#toast button');
  assert.deepEqual(await boxes(), [], '되돌리면 모두 빠진다');
  assert.equal(await run(`document.querySelector('#ai-start').hidden`), false);

  // 기다리는 동안 손으로 그린 줄은 덮지 않는다.
  await run(`aiReply = null`);
  await tap('#ai-start');
  await dragPaper(0.04, row(0) - 0.05, 0.96, row(0) + 0.05);
  await run(`aiReply = {}`);
  await until(`document.querySelector('#ai-state').textContent.includes('직접 표시한 줄')`);
  assert.deepEqual(await boxes(), ['1']);
  await run(`document.querySelector('.box button').click()`);
  await tap('#ai-start');
  await until(`document.querySelectorAll('.box').length === 3`);

  await tap('#step-next');
  await until(`document.querySelector('#step').dataset.step === 'sync'`);
  assert.equal(await run(`document.querySelector('#bpm').value`), '100');
  // 짧은 클릭 신호에서는 첫 소리를 확정하지 않고 악보 BPM을 유지한다.
  await waveReady();
  assert.equal(await run(`document.querySelector('#step-next').hidden`), true);
  await until(`document.querySelector('#ai-first span').textContent.includes('첫 소리를 찾지 못했습니다')`);
  assert.equal(await run(`document.querySelector('#bpm').value`), '100');
  await check('AI 첫 박 화면');
  await tap('#step-back');
  assert.deepEqual(await boxes(), ['1', '2?', '3'], '줄 화면으로 돌아와도 표시가 남는다');
  // 줄을 못 찾으면 이유를 보여 주고 단추가 돌아온다.
  while (await run(`document.querySelectorAll('.box').length`)) await run(`document.querySelector('.box button').click()`);
  await run(`aiReply = { state: { state: 'done', score: { bpm: 100, beats: 4, lines: [] } } }`);
  await tap('#ai-start');
  await until(`document.querySelector('#ai-state').textContent.includes('줄을 찾지 못했습니다')`);
  assert.equal(await text('#ai-start'), 'AI로 채우기');
  await tap('#step-exit');
  await run(`window.fetch = realFetch; delete navigator.wakeLock;`);
}

async function syncPlaces() {
  const title = '자리 확인 곡';
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(4) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(40) };
    const lines = [0, 1, 2, 3].map((i) => ({ pageId: page.id, x: .05, y: .15 + i * .2, w: .9, h: .1, count: 2, start: i ? null : 20 }));
    await repo.addAll([{ song: { id: crypto.randomUUID(), title: '${title}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, tempo: { bpm: 120, beats: 4 }, draft: { lines } }, assets: [page, media], bars: [] }]);
  })()`);
  await open();
  await openSong(title);
  await ready();
  near([await mediaTime()], [18]);
  await at(5);
  await run(`document.querySelector('#sync-redo').scrollIntoView({ block: 'nearest' })`);
  await tap('#sync-redo');
  await tap('#toast button');
  near([await mediaTime()], [5]);
  await at(40);
  await run(`document.querySelector('#sync-play').scrollIntoView({ block: 'nearest' })`);
  await tap('#sync-play');
  await tap('#sync-play');
  near([await mediaTime()], [18.5], 0.5);
  await tap('#step-next');
  await until(`!document.querySelector('#play-toggle').disabled`);
  await tap('[data-bar="7"]');
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  near([await mediaTime()], [34]);
  const moveTo = async (first) => {
    await setFirst(first);
    await run(`document.querySelector('#first').blur()`);
  };
  await moveTo(30);
  near([await mediaTime()], [40]);
  await moveTo(20);
  near([await mediaTime()], [34]);
  await tap('#step-back');
  await tap('#back-to-songs');
}

// 애플 기기에서만 VBR MP3를 MOV로 감싸 재생하고, 저장한 것은 원본 그대로다.
async function playbackCopy() {
  const title = '고른 음악';
  const apple = () => run(`(() => {
    HTMLMediaElement.prototype.canPlayType = () => 'maybe';
    window.makeVbr = () => new Blob([5, 9, 11, 5].map((rate, i) => {
      const frame = new Uint8Array([192, 384, 576, 192][i]).fill(85);
      frame.set([255, 251, rate << 4 | 4, 0]);
      return frame;
    }));
  })()`);
  const playing = () => run(`fetch(document.querySelector('#video').src).then((r) => r.blob()).then(({ type }) => type)`);
  const media = () => run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const { id, mediaId } = (await repo.list()).find((s) => s.title === '${title}');
    const { blob, ...asset } = (await repo.load(id)).assets.find((a) => a.id === mediaId);
    return { keys: Object.keys(asset).sort(), mime: asset.mime, type: blob.type, size: blob.size };
  })()`);
  const gotMusic = () => until(`document.querySelector('#youtube-state').textContent.startsWith('✓')`);
  const toLines = async () => {
    const fallback = await run(`document.querySelector('#sheet-fallback').checkVisibility()`);
    if (fallback) await run(`window.confirm = () => true;`);
    await tap(fallback ? '#sheet-fallback' : '#step-next');
    await until(`document.querySelector('#paper').checkVisibility()`);
  };
  await open();
  await run(`localStorage.removeItem('drum-practice.youtube-connection')`);
  await apple();
  await tap('#new-song');
  await run(`makePage(5).then((b) => pick('#pages', [new File([b], '악보.png', { type: 'image/png' })]))`);
  await until(`document.querySelectorAll('#page-list li').length === 1`);
  await tap('#step-next');
  await run(`pick('#media', [new File([makeSound(1)], '${title}.m4a', { type: 'audio/x-m4a' })])`);
  await gotMusic();
  await toLines();
  const original = await media();
  assert.equal(original.mime, 'audio/mp4');
  assert.equal(original.type, 'audio/mp4');
  // 준비하는 사이에 취소하면 늦게 끝난 음악은 들어가지 않는다.
  await tap('#step-back');
  await run(`(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () {
      return new Promise((done) => { window.finishRead = () => { Blob.prototype.arrayBuffer = read; done(read.call(this)); }; });
    };
    pick('#media', [new File([makeVbr()], '취소.mp3', { type: 'audio/mpeg' })]);
  })()`);
  assert.equal(await run(`document.querySelector('#step-next').disabled`), true);
  await tap('#cancel-youtube');
  await run(`finishRead()`);
  await wait(100);
  await toLines();
  assert.deepEqual(await media(), original);
  await tap('#step-back');
  await run(`pick('#media', [new File([makeVbr()], '새 음악.mp3', { type: 'audio/mpeg' })])`);
  await gotMusic();
  await toLines();
  const vbr = { keys: original.keys, mime: 'audio/mpeg', type: 'audio/mpeg', size: 1344 };
  assert.deepEqual(await media(), vbr);
  await touchPaper(0.5, row(0));
  await tap('#step-next');
  await until(`document.querySelector('#step').dataset.step === 'sync'`);
  assert.equal(await playing(), 'video/quicktime');
  assert.deepEqual(await media(), vbr);
  for (const [mock, type] of [[true, 'video/quicktime'], [false, 'audio/mpeg']]) {
    await open();
    if (mock) await apple();
    await openSong(title);
    await until(`document.querySelector('#video').src`);
    assert.equal(await playing(), type);
    assert.deepEqual(await media(), vbr);
    if (!mock) continue;
    // 기기가 변환본을 거부하면 원래 음악으로 다시 연다.
    await run(`document.querySelector('#video').dispatchEvent(new Event('error'))`);
    assert.equal(await playing(), 'audio/mpeg');
    await until(`document.querySelector('#video').readyState > 0 || document.querySelector('#video').error`);
  }
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    for (const { id, title } of await repo.list()) if (['${title}', '자리 확인 곡'].includes(title)) await repo.deleteSong(id);
  })()`);
}

async function bpmEntryLine() {
  const title = '긴 쉼표 뒤에 치는 곡';
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(3) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(40) };
    const lines = [9, 9, 4].map((count, i) => ({ pageId: page.id, x: .05, y: .15 + i * .2, w: .9, h: .1, count, start: null }));
    await repo.addAll([{ song: { id: crypto.randomUUID(), title: '${title}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, tempo: { bpm: 240, beats: 4 }, draft: { lines } }, assets: [page, media], bars: [] }]);
  })()`);
  await open();
  await openSong(title);
  await ready();
  const picked = () => text('#fill-from-value');
  assert.equal(await picked(), '3번째 줄부터');
  assert.equal(await run(`document.querySelector('#sync-ready #sync-fill-from').checkVisibility() && document.querySelector('#sync-next').hidden`), true);
  await tap('#fill-from-less');
  await tap('#fill-from-less');
  assert.match(await text('#step-help'), /쉬고 들어가는 곡이면/);
  await tapTwice('#fill-from-value');
  assert.equal(await picked(), '3번째 줄부터');
  await tapMode();
  assert.equal(await picked(), '2번째 줄부터');
  assert.equal(await run(`document.querySelector('#fill-from-more').disabled`), true);
  await tap('#sync-stop');
  await tapMode();
  await typeBpm(240);
  await tap('#sync-play');
  await tap('#fill-from-less');
  assert.match(await text('#sync-target'), /^2번째 줄/);
  await tap('#fill-from-more');
  assert.equal(await text('#step-title'), '3번째 줄이 시작될 때 한 번 치세요');
  assert.equal(await text('#step-help'), '앞 줄은 듣기만 하세요.');
  assert.match(await text('#sync-target'), /^3번째 줄/);
  await at(16);
  await tap('#pad');
  assert.equal(await text('#toast span'), '앞의 쉬는 마디가 음악보다 깁니다. 앞 줄의 마디 수를 확인해 주세요.');
  assert.equal(await run(`!document.querySelector('#video').paused && !document.querySelector('#sync-tap').hidden`), true);
  await at(21);
  await tap('#pad');
  const draft = async () => (await stored(title)).song.draft.lines.map(({ start }) => start);
  near(await draft(), [3, 12, 21], 0.25);
  await assertEarlierFirst();
  const starts = await draft();
  await run(`document.querySelector('#sync-redo').scrollIntoView({ block: 'nearest' })`);
  await tap('#sync-redo');
  assert.equal(await picked(), '3번째 줄부터');
  await tap('#toast button');
  assert.deepEqual(await draft(), starts);
  await tap('#step-exit');
}

async function manualSync() {
  const title = '줄마다 친 곡';
  const draft = async () => (await stored(title)).song.draft.lines.map(({ start }) => start);
  const time = () => run(`document.querySelector('#video').currentTime`);
  const hit = async (start) => { await at(start); await tap('#pad'); };
  const bpm = () => run(`document.querySelector('#bpm').valueAsNumber`);
  const preview = (container) => run(`[...document.querySelectorAll('${container} .sync-score')]
    .filter((row) => row.querySelector('.crop').checkVisibility()).map((row) => row.querySelector('p').textContent)`);
  const padTop = () => run(`document.querySelector('#pad').getBoundingClientRect().top`);
  const pickerButtons = () => run(`[...document.querySelectorAll('#sync-fill-from button')].map((button) => button.disabled)`);
  const pickerPositions = () => run(`[...document.querySelectorAll('#sync-fill-from button')].map((button) => {
    const { left, top, width, height } = button.getBoundingClientRect();
    return [left, top, width, height];
  })`);
  const targetRow = () => run(`[...document.querySelectorAll('#sync-next .crop')].findIndex((crop) =>
    parseFloat(getComputedStyle(crop, '::after').borderTopWidth) > 0)`);
  const primary = () => run(`[...document.querySelectorAll('#step .go')].filter((button) => button.checkVisibility()).map((button) => button.id)`);
  const pickerHidden = () => run(`document.querySelector('#sync-fill-from').hidden`);
  const fillHidden = () => run(`document.querySelector('#sync-fill').hidden`);
  const tapBpm = (span, count, beats) => {
    const bpm = 60 * beats * count / span;
    const nearest = Math.round(bpm);
    return Math.abs(bpm - nearest) <= Math.min(0.5, bpm * 0.08 / span) ? nearest : bpm;
  };
  const tappingLayout = () => run(`(() => {
    const body = document.querySelector('#sync-tap').parentElement;
    const [first, second] = [...body.querySelectorAll('#sync-next .crop')].map((crop) => crop.getBoundingClientRect());
    const picker = document.querySelector('#sync-fill-from');
    const row = picker.getBoundingClientRect();
    const pad = document.querySelector('#pad').getBoundingClientRect();
    const foot = document.querySelector('#step .foot').getBoundingClientRect();
    const fill = document.querySelector('#sync-fill');
    return {
      fits: body.scrollHeight <= body.clientHeight + 1 && body.scrollWidth <= body.clientWidth + 1 &&
        first.height > 0 && second.height > 0 && first.bottom <= second.top && second.bottom <= pad.top &&
        pad.height >= 150 && Math.abs(pad.width - pad.height) <= 1 && pad.bottom <= innerHeight && foot.bottom <= innerHeight &&
        (pad.bottom <= foot.top || foot.right <= pad.left),
      sameScale: Math.abs(first.width - second.width) <= 1,
      fillAtEnd: !fill.checkVisibility() || Math.abs(fill.getBoundingClientRect().right - foot.right) <= 1,
      pickerFits: picker.hidden || (second.bottom <= row.top && row.bottom <= pad.top && picker.scrollWidth <= picker.clientWidth),
    };
  })()`);
  const firstRows = ['1번째 줄 · 여기가 시작될 때 톡!', '2번째 줄 · 다음 줄'];
  const paused = ([now, next]) => [now.replace('지금 연주 중', '방금 친 줄'), next];
  const secondRows = ['1번째 줄 · 지금 연주 중', '2번째 줄 · 여기가 시작될 때 톡!'];
  const listeningRows = ['1번째 줄 · 치지 않고 듣기', secondRows[1]];
  const thirdRows = ['2번째 줄 · 지금 연주 중', '3번째 줄 · 여기가 시작될 때 톡!'];
  const beforeHelp = '이 줄과 다음 줄, 두 번만 치면 나머지는 앱이 맞춥니다. 전주가 있으면 [치기 시작]을 드럼이 들어오는 줄로 바꾸세요.';
  const listeningHelp = '앞 줄은 듣기만 하세요. 이 줄과 다음 줄, 두 번만 치면 나머지는 앱이 맞춥니다.';
  const oneHitHelp = '다음 줄이 시작될 때 한 번 더 치세요.';
  const afterHelp = '이제 [나머지는 자동으로]를 누르세요. 앱이 음악의 박을 찾아 끝까지 맞춥니다.';
  const layout = { fits: true, sameScale: true, fillAtEnd: true, pickerFits: true };
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage() };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(60, false) };
    const lines = [8, 4, 4, 4, 4].map((count, i) => ({ pageId: page.id, x: .05, y: .15 + i * .16, w: .9, h: i % 2 ? .14 : .08, count, start: null }));
    const song = { id: crypto.randomUUID(), title: '${title}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, draft: { lines } };
    await repo.addAll([{ song, assets: [page, media], bars: [] }]);
  })()`);
  await open();
  await openSong(title);
  await tap('#step-next');
  await ready();
  await typeBpm(120);
  await tap('#beats-less');
  assert.equal(await pickerHidden(), false);
  assert.deepEqual(await preview('#sync-ready'), []);
  await tap('#sync-play');
  assert.equal(await pickerHidden(), false);
  assert.deepEqual(await preview('#sync-tap'), firstRows);
  assert.deepEqual(await tappingLayout(), layout);
  await tap('#sync-stop');
  await ready();
  assert.equal(await text('#sync-play'), '이어서 재생');
  await tapMode();
  assert.equal(await run(`document.querySelector('#bpm').value`), '');
  assert.equal(await run(`document.querySelector('#sync-mode').hidden`), true);
  assert.equal(await text('#pad small'), '줄 시작에 한 번');
  assert.equal(await text('#step-help'), beforeHelp);
  assert.equal(await text('#fill-from-label'), '치기 시작');
  assert.deepEqual(await run(`[...document.querySelectorAll('#sync-fill-from button')].map((button) => button.ariaLabel)`),
    ['치기 시작 줄 앞으로', '치기 시작 줄 뒤로']);
  assert.equal(await text('#fill-from-value'), '1번째 줄부터');
  assert.deepEqual(await pickerButtons(), [true, false]);
  assert.deepEqual(await preview('#sync-tap'), firstRows);
  assert.deepEqual(await tappingLayout(), layout);
  await check('줄마다 직접 치기');
  const top = await padTop();
  await assertSpeed('sync-', '100%');
  const speedButtons = await positions('#sync-slower', '#sync-faster');
  await hit(0.81);
  await assertSpeed('sync-', '100%');
  assert.deepEqual(await positions('#sync-slower', '#sync-faster'), speedButtons);
  const firstHit = await draft();
  near(firstHit.slice(0, 1), [0.81], 0.2);
  assert.deepEqual(firstHit.slice(1), [null, null, null, null]);
  assert.deepEqual(await preview('#sync-tap'), secondRows);
  assert.deepEqual(await pickerButtons(), [true, true]);
  assert.equal(await text('#step-help'), oneHitHelp);
  assert.ok(Math.abs(await padTop() - top) <= 2);
  assert.equal(await fillHidden(), true);
  // 같은 순간에 두 번 들어온 입력은 다음 줄로 넘어가지 않는다.
  await tap('#pad');
  assert.match(await text('#step-title'), /2번째 줄/);
  await at(7);
  await tap('#sync-stop');
  await ready();
  assert.equal(await run(`document.querySelector('#video').paused`), true);
  assert.deepEqual(await preview('#sync-ready'), paused(secondRows));
  assert.equal(await text('#sync-play'), '이어서 재생');
  await tap('#sync-play');
  near([await time()], [7], 0.6);
  await hit(18.967);
  const [one, two] = await draft();
  near([one, two], [0.81, 18.967], 0.2);
  const approx = `약 ${round([tapBpm(two - one, 8, 3)])[0]} BPM`;
  await assertSpeed('sync-', '100%');
  assert.equal(await text('#pad small'), approx);
  assert.equal(await text('#step-help'), afterHelp);
  assert.equal(await text('#sync-fill'), '나머지는 자동으로');
  assert.deepEqual(await primary(), ['sync-fill']);
  assert.deepEqual(await preview('#sync-tap'), thirdRows);
  assert.deepEqual(await tappingLayout(), layout);
  assert.ok(Math.abs(await padTop() - top) <= 2);
  await tap('#sync-stop');
  await ready();
  assert.deepEqual(await preview('#sync-ready'), paused(thirdRows));
  assert.equal(await text('#sync-bpm'), approx);
  assert.deepEqual(await primary(), ['sync-fill']);
  await tap('#sync-undo');
  assert.deepEqual(await draft(), [one, null, null, null, null]);
  assert.deepEqual(await pickerButtons(), [true, true]);
  await tap('#sync-undo');
  assert.deepEqual(await draft(), [null, null, null, null, null]);
  assert.deepEqual(await pickerButtons(), [true, false]);
  await tap('#fill-from-more');
  assert.equal(await text('#step-title'), '2번째 줄이 시작될 때 치세요');
  assert.deepEqual(await preview('#sync-ready'), listeningRows);
  await tap('#fill-from-less');
  await tap('#sync-play');
  await at(11);
  await tap('#fill-from-more');
  assert.equal(await text('#fill-from-value'), '2번째 줄부터');
  assert.deepEqual(await pickerButtons(), [false, false]);
  assert.equal(await text('#step-title'), '2번째 줄이 시작될 때 치세요');
  assert.equal(await text('#step-help'), listeningHelp);
  assert.deepEqual(await preview('#sync-tap'), listeningRows);
  assert.equal(await targetRow(), 1);
  assert.equal(await run(`getComputedStyle(document.querySelector('#sync-next .later .sync-crop')).opacity`), '0.45');
  assert.equal(await run(`document.querySelector('#video').paused`), false);
  near([await time()], [11], 0.6);
  const buttonPositions = await pickerPositions();
  assert.deepEqual(await tappingLayout(), layout);
  assert.ok(Math.abs(await padTop() - top) <= 2);
  await check('치기 시작 2번째 줄');
  await hit(0.1);
  const [skipped, early] = await draft();
  assert.equal(skipped, null);
  assert.ok(early > 0 && early < 0.5);
  await tapTwice('#fill-from-value');
  assert.equal(await text('#fill-from-value'), '2번째 줄부터', '친 줄이 있으면 치기 시작을 바꾸지 않는다');
  await tap('#sync-undo');
  assert.deepEqual(await draft(), [null, null, null, null, null]);
  assert.deepEqual(await pickerButtons(), [false, false]);
  for (const touch of [false, true]) {
    await tapTwice('#fill-from-value', touch);
    assert.equal(await text('#fill-from-value'), '1번째 줄부터');
    await tap('#fill-from-more');
  }
  await hit(18.842);
  const secondHit = await draft();
  assert.deepEqual([secondHit[0], ...secondHit.slice(2)], [null, null, null, null]);
  near([secondHit[1]], [18.842], 0.2);
  assert.deepEqual(await pickerButtons(), [true, true]);
  assert.deepEqual(await pickerPositions(), buttonPositions);
  assert.equal(await text('#step-title'), '3번째 줄이 시작될 때 치세요');
  assert.equal(await text('#step-help'), oneHitHelp);
  assert.deepEqual(await preview('#sync-tap'), thirdRows);
  assert.equal(await fillHidden(), true);
  assert.deepEqual(await tappingLayout(), layout);
  await check('2번째 줄 친 뒤');
  await toastClear();
  await hit(26.842);
  assert.ok(Math.abs(await padTop() - top) <= 2);
  assert.equal(await fillHidden(), false);
  assert.equal(await text('#step-help'), afterHelp);
  assert.deepEqual(await primary(), ['sync-fill']);
  assert.deepEqual(await tappingLayout(), layout);
  const before = await draft();
  assert.equal(before[0], null);
  near(before.slice(1, 3), [18.842, 26.842], 0.2);
  assert.deepEqual(before.slice(3), [null, null]);
  assert.equal((await stored(title)).song.tempo, undefined);
  await at(59.8);
  await ready();
  assert.equal(await text('#sync-play'), '이어서 재생');
  assert.deepEqual(await draft(), before, '음악이 끝나도 친 줄만 남는다');
  await check('직접 치기 멈춤');
  await toastClear();
  await open();
  await openSong(title);
  await ready();
  assert.equal(await text('#sync-mode-label'), 'BPM으로 맞추기');
  assert.equal(await text('#fill-from-value'), '2번째 줄부터');
  assert.deepEqual(await pickerButtons(), [true, true]);
  assert.equal(await fillHidden(), false);
  assert.equal(await text('#step-help'), afterHelp);
  assert.deepEqual(await preview('#sync-ready'), ['3번째 줄 · 방금 친 줄', '4번째 줄 · 여기가 시작될 때 톡!']);
  await tapMode();
  assert.match(await text('#toast span'), /처음부터 다시/);
  await tap('#toast button');
  assert.equal(await text('#fill-from-value'), '2번째 줄부터');
  assert.deepEqual(await draft(), before);
  await tap('#sync-play');
  near([await time()], [before[2] - 3], 0.6);
  await tap('#sync-undo');
  near([await time()], [before[2] - 3], 0.6);
  assert.deepEqual(await draft(), [...before.slice(0, 2), null, null, null]);
  await check('직접 치기 취소');
  await hit(27.4);
  const [, second, third] = await draft();
  await check('직접 치기 자동 채우기 전');
  await tap('#sync-fill');
  await until(`!document.querySelector('#sync-first').hidden`);
  assert.equal(await text('#toast span'), '박이 뚜렷하지 않아 친 빠르기로 채웠습니다.');
  await check('직접 치기 확인');
  assert.equal(await text('#sync-mode-label'), '두 번 쳐서 맞추기');
  assert.equal(await pickerHidden(), true);
  const step = 240 / tapBpm(third - second, 4, 4);
  const displayedBpm = (beats) => round([60 * beats / step])[0];
  const filledStarts = await draft();
  assert.deepEqual(filledStarts.slice(1, 3), [second, third]);
  const [first] = filledStarts;
  near([await time()], [Math.max(0, first - 2)]);
  near([first], [second - 8 * step]);
  near(filledStarts, [first, second, third, third + 4 * step, third + 8 * step]);
  const filled = await stored(title);
  assert.equal(await bpm(), displayedBpm(4));
  // 2번째 줄부터 쳐서 채운 첫 박이 원래 값이다. 치던 줄의 시각으로 가지 않는다.
  await hideToast();
  await tapTwice('#first');
  assert.equal(await run(`document.querySelector('#toast').hidden`), true);
  assert.deepEqual(await stored(title), filled);
  for (const touch of [false, true]) {
    await tap('#first-more');
    assert.notDeepEqual(await draft(), filledStarts);
    await tapTwice('#first', touch);
    near(await draft(), filledStarts, 1e-6);
    await hideToast();
  }
  await tap('#bpm');
  await run(`document.querySelector('#bpm').blur()`);
  assert.equal(await bpm(), displayedBpm(4));
  assert.deepEqual(await stored(title), filled);
  await tap('#beats-less');
  assert.equal(await text('#beats'), '3박');
  assert.equal(await bpm(), displayedBpm(3));
  await tap('#beats-less');
  await tap('#beats-less');
  assert.equal(await bpm(), displayedBpm(1));
  assert.ok(await bpm() < 30);
  assert.equal(await text('#step-state'), '');
  assert.deepEqual(await stored(title), filled, '보이는 BPM과 박 수만 바뀌어도 저장된 시각은 그대로다');
  // 적은 BPM으로 다시 맞춘 줄은 BPM을 두 번 누르면 손으로 맞춘 시각으로 돌아온다.
  await tapTwice('#beats');
  assert.equal(await bpm(), displayedBpm(4));
  await tap('#toast button');
  assert.deepEqual([await text('#beats'), await bpm()], ['1박', displayedBpm(1)]);
  await tapTwice('#beats');
  assert.equal(await bpm(), displayedBpm(4));
  await hideToast();
  await tapTwice('#bpm');
  assert.deepEqual(await stored(title), filled);
  for (const touch of [false, true]) {
    await typeBpm(100);
    near(await draft(), [0, 8, 12, 16, 20].map((bar) => first + bar * 2.4));
    await tapTwice('#bpm', touch);
    assert.deepEqual(await stored(title), filled);
    assert.equal(await bpm(), displayedBpm(4));
    await tap('#toast button');
    assert.equal(await bpm(), 100);
    assert.equal((await stored(title)).song.tempo.bpm, 100);
    await tapTwice('#bpm', touch);
    assert.deepEqual(await stored(title), filled);
  }
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const saved = await stored(title);
  assert.equal(saved.song.tempo, undefined);
  assert.equal(saved.bars.length, 24);
  assert.equal(saved.bars[0].start, first);
  near([0, 8, 12, 16, 20].map((i) => saved.bars[i].start), [first, second, third, third + 4 * step, third + 8 * step]);
  await check('직접 친 곡 연습');
  await tap('#open-fix');
  await tap('#fix-sync');
  assert.equal(await bpm(), displayedBpm(4));
  // 잘못 눌러도 맞춘 박자를 되돌린다.
  const keptFirst = await firstValue();
  await tapMode();
  assert.deepEqual(await syncControlParents(), ['sync-ready', 'foot', 'foot']);
  assert.match(await text('#toast span'), /처음부터 다시/);
  await tap('#toast button');
  assert.deepEqual(await syncControlParents(), reviewControlParents);
  assert.equal(await firstValue(), keptFirst);
  assert.equal(await run(`document.querySelector('#first-row').checkVisibility() && document.querySelector('#video').paused`), true);
  await tapMode();
  await hit(4);
  await run(`document.querySelector('#video').pause()`);
  await ready();
  await tapMode();
  assert.equal(await text('#step-title'), 'BPM을 적으세요');
  await check('직접 치기에서 BPM으로');
  await tap('#step-back');
  assert.deepEqual(await stored(title), saved, '고치기에서 바꾼 시각은 연습하기를 눌러야 저장된다');

  await tap('#open-fix');
  await tap('#fix-sync');
  await tapMode();
  for (let i = 0; i < 3; i++) await tap('#fill-from-more');
  assert.equal(await text('#fill-from-value'), '4번째 줄부터');
  assert.deepEqual(await pickerButtons(), [false, true]);
  await hit(35);
  assert.equal(await fillHidden(), true);
  await hit(43);
  await ready();
  assert.equal(await text('#step-title'), '들어 보고 어긋나면 고치세요');
  near([await firstValue()], [3], 0.25);
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const finished = await stored(title);
  near([0, 8, 12, 16, 20].map((i) => finished.bars[i].start), [3, 19, 27, 35, 43], 0.25);
  await tap('#back-to-songs');
}

async function seedWaveSong(title, beatUntil = 40) {
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(8) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(40, true, 120, ${beatUntil}) };
    const lines = Array.from({ length: 8 }, (_, i) => ({
      pageId: page.id, x: .05, y: .10 + i * .11, w: .9, h: .06, count: 2, start: null,
    }));
    const song = { id: crypto.randomUUID(), title: ${JSON.stringify(title)}, pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, draft: { lines } };
    await repo.addAll([{ song, assets: [page, media], bars: [] }]);
  })()`);
}

const waveTime = () => run(`document.querySelector('#video').currentTime`);
const wavePoint = (no) => `#sync-wave [aria-label="${no}번째 줄 시작"]`;
const startAt = (no) => run(`Number(document.querySelector('${wavePoint(no)}').getAttribute('aria-valuenow'))`);
const waveReady = () => until(`!document.querySelector('#sync-wave').hidden && !document.querySelector('#sync-wave canvas').hidden`);
const confirmSync = () => until(`!document.querySelector('#sync-first').hidden`);
const waveToast = () => text('#toast span');

async function waveDrag(from, seconds, marker = true) {
  const width = await run(`document.querySelector('#sync-wave').clientWidth`);
  const to = [from[0] + seconds * width / 12, from[1]];
  await mouse('mousePressed', from);
  await mouse('mouseMoved', to);
  const output = await run(`document.querySelector('#sync-wave output').hidden ? '' : document.querySelector('#sync-wave output').textContent`);
  if (marker) {
    assert.match(output, /^\d+\.\d\d초$/);
    assert.equal(await run(`document.querySelector('#video').paused`), true);
  } else assert.equal(output, '');
  await mouse('mouseReleased', to);
  await wait(60);
}

async function beatAndWaveform() {
  const title = '파형과 박 찾기';
  const draft = async () => (await stored(title)).song.draft.lines.map(({ start }) => start);
  const hit = async (start) => { await at(start); await tap('#pad'); };
  const expected = [3, 7, 11, 15, 19, 23, 27, 31];
  await seedWaveSong(title, 20);
  await open();
  await run(`(() => {
    const proto = OfflineAudioContext.prototype;
    const decode = proto.decodeAudioData;
    window.decodeCount = 0;
    proto.decodeAudioData = async function (data) {
      window.decodeCount++;
      await new Promise((resolve) => { window.releaseDecode = resolve; });
      return decode.call(this, data);
    };
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    window.waveFrames = 0;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.closest('#sync-wave')) window.waveFrames++;
      return clear.apply(this, args);
    };
  })()`);
  await openSong(title);
  await tap('#step-next');
  await ready();
  assert.equal(await text('#sync-wave p'), '파형을 그리는 중…');
  await tapMode();
  await hit(3.06);
  await hit(7.02);
  const tapped = await draft();
  await tap('#sync-fill');
  assert.equal(await text('#sync-fill'), '박을 찾는 중…');
  assert.equal(await run(`document.querySelector('#sync-fill').disabled && document.querySelector('#video').paused`), true);
  await tap('#step-back');
  await until(`typeof releaseDecode === 'function'`);
  await run(`releaseDecode()`);
  await tap('#step-next');
  await ready();
  await waveReady();
  assert.deepEqual(await draft(), tapped, '화면을 나갔다 돌아와도 이전 자동 채우기는 적용되지 않는다');
  assert.equal(await text('#sync-fill'), '나머지는 자동으로');
  assert.equal(await run(`document.querySelector('#wave-place-hint').checkVisibility()`), true);
  assert.equal(await run('decodeCount'), 1, '같은 음원의 파형과 박 찾기는 PCM을 한 번만 푼다');
  await tap('#sync-fill');
  await confirmSync();
  const filled = await draft();
  assert.deepEqual(filled.slice(0, 2), tapped.slice(0, 2));
  near(filled, expected, 0.25);
  const redo = await text('#sync-redo-line');
  assert.equal(redo, '이 줄부터 다시 치기');
  assert.match(await waveToast(), /빠르기가 바뀌는 것 같습니다/);
  assert.ok((await waveToast()).includes(`[${redo}]`));
  assert.equal(await text('#step-help'), '파형의 번호표를 옮기거나 [이 줄부터 다시 치기]를 누르세요.');
  await syncReviewLayout(true);

  await at(filled[2] + 0.02);
  await check('파형에서 맞추기');
  assert.equal(await run(`document.querySelector('#sync-wave').clientHeight`), 96);
  assert.equal(await run(`document.querySelector('#sync-wave canvas').width / document.querySelector('#sync-wave').clientWidth`), 2);
  assert.equal(await run(`document.querySelector('${wavePoint(8)}').hidden`), true, '화면 밖 번호표는 초점을 받지 않는다');
  await waveDrag(await center(wavePoint(3)), 0.75);
  const moved = await draft();
  near([moved[2]], [filled[2] + 0.75], 0.05);
  assert.deepEqual(moved.toSpliced(2, 1), filled.toSpliced(2, 1));
  assert.equal(await waveToast(), '3번째 줄을 옮겼습니다.');
  await tap('#toast button');
  assert.deepEqual(await draft(), filled);

  await waveDrag(await center(wavePoint(3)), 5);
  near([(await draft())[2]], [filled[3] - 0.5], 0.001);
  await tap('#toast button');
  await waveDrag(await center(wavePoint(3)), -5);
  near([(await draft())[2]], [filled[1] + 0.5], 0.001);
  await tap('#toast button');
  assert.deepEqual(await draft(), filled);

  // 1번 표만 옮긴 뒤 첫 박을 두 번 눌러도 다른 줄은 밀리지 않는다.
  await at(filled[0] + 0.02);
  await waveDrag(await center(wavePoint(1)), 0.5);
  const firstMoved = await draft();
  near([firstMoved[0]], [filled[0] + 0.5], 0.05);
  await tapTwice('#first');
  assert.deepEqual(await draft(), firstMoved);
  assert.deepEqual(firstMoved.slice(1), filled.slice(1));
  await tap('#toast button');
  assert.deepEqual(await draft(), filled);
  await run(`document.querySelectorAll('#step, #step *').forEach((node) => { if (node.scrollTop) node.scrollTop = 0; })`);
  await at(filled[2] + 0.02);

  await run(`document.querySelector('${wavePoint(3)}').focus()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await wait(60);
  near([(await draft())[2]], [filled[2] + 0.05], 0.001);
  await tap('#toast button');
  const blank = await run(`(() => {
    const r = document.querySelector('#sync-wave').getBoundingClientRect();
    return [r.left + r.width * .65, r.top + r.height * .8];
  })()`);
  const beforeSeek = await waveTime();
  await waveDrag(blank, -1.25, false);
  near([await waveTime()], [beforeSeek + 1.25], 0.05);
  assert.deepEqual(await draft(), filled);

  await typeBpm(100);
  assert.equal(await waveToast(), '모든 줄을 이 BPM으로 다시 맞췄습니다.');
  const retimed = await draft();
  near(retimed, filled.map((_, i) => filled[0] + i * 4.8), 0.001);
  await tap('#toast button');
  assert.deepEqual(await draft(), filled);

  await at(filled[2] + 0.08);
  const manualControlPositions = await positions('#sync-play', '#sync-rate', '#sync-mode', '#sync-redo-line');
  await tap('#sync-redo-line');
  assert.equal(await run(`document.querySelector('#pad').checkVisibility()`), true);
  assert.deepEqual(await syncControlParents(), ['sync-ready', 'foot', 'foot']);
  assert.equal(await waveToast(), '이 줄부터 다시 맞춥니다.');
  assert.deepEqual(await draft(), [...filled.slice(0, 2), ...Array(6).fill(null)]);
  near([await waveTime()], [filled[1]], 0.6);
  await check('이 줄부터 다시 치기');
  // 치는 동안 알림이 톡! 판을 덮지 않는다.
  await toastClear();
  await tap('#toast button');
  assert.deepEqual(await syncControlParents(), reviewControlParents);
  assert.deepEqual(await positions('#sync-play', '#sync-rate', '#sync-mode', '#sync-redo-line'), manualControlPositions);
  assert.deepEqual(await draft(), filled);

  await tap('#sync-redo-line');
  await hit(11.08);
  if (view !== '전화') {
    assert.equal(await run(`document.querySelector('#sync-wave').clientHeight`), 72);
    assert.equal(await run(`document.querySelectorAll('#sync-wave [role=slider]').length`), 1, '치는 동안 직접 친 줄만 보인다');
  }
  await check('파형 보며 치기');
  await hit(15.06);
  const again = await draft();
  assert.deepEqual(again.slice(0, 2), filled.slice(0, 2));
  await tap('#sync-fill');
  await confirmSync();
  const refilled = await draft();
  assert.deepEqual(refilled.slice(0, 4), again.slice(0, 4));
  near(refilled, expected, 0.25);
  assert.equal(await run('decodeCount'), 1);

  await at(refilled[7] + 0.08);
  await tap('#sync-redo-line');
  assert.deepEqual(await draft(), [...refilled.slice(0, 7), null]);
  near([await waveTime()], [refilled[6]], 0.6);
  await hit(31.25);
  await confirmSync();
  assert.equal(await run(`document.querySelector('#step-next').disabled`), false, '마지막 줄은 한 번 치면 완료된다');
  const final = await draft();
  assert.deepEqual(final.slice(0, 7), refilled.slice(0, 7));
  near([final[7]], [31.25], 0.2);

  await at(final[7] + 0.08);
  await waveDrag(await center(wavePoint(8)), 0.45);
  const savedStarts = await draft();
  near([savedStarts[7]], [final[7] + 0.45], 0.05);
  assert.equal(await run(`document.querySelector('#video').paused`), false);
  near([await waveTime()], [savedStarts[7] - 1], 0.6);
  assert.deepEqual(savedStarts.slice(0, 7), final.slice(0, 7));
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const saved = await stored(title);
  assert.deepEqual(saved.bars.filter((_, i) => i % 2 === 0).map(({ start }) => start), savedStarts);
  const frames = await run('waveFrames');
  await tap('#play-toggle');
  await wait(150);
  assert.equal(await run('waveFrames'), frames, '연습 화면에서 음악이 흘러도 파형을 다시 그리지 않는다');
  await tap('#play-toggle');

  await tap('#open-fix');
  await tap('#fix-sync');
  await waveReady();
  await setFirst(3.5);
  await run(`document.querySelector('#first').blur()`);
  await assertEarlierFirst();
  await tap('#step-back');
  await tap('#open-fix');
  await tap('#fix-sync');
  await waveReady();
  await typeBpm(120);
  assert.equal(await run(`document.querySelector('#sync-redo-line').hidden`), true);
  await at(savedStarts[0] + 8.05);
  const bpmBefore = await Promise.all([2, 3, 4].map(startAt));
  await waveDrag(await center(wavePoint(3)), 0.5);
  assert.equal(await waveToast(), '모든 줄을 함께 옮겼습니다.');
  near(await Promise.all([2, 3, 4].map(startAt)), bpmBefore.map((start) => start + 0.5), 0.05);
  await tap('#toast button');
  near(await Promise.all([2, 3, 4].map(startAt)), bpmBefore, 0.01);
  await waveDrag(await center(wavePoint(3)), 0.5);
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const bpmSaved = await stored(title);
  assert.deepEqual(bpmSaved.song.tempo, { bpm: 120, beats: 4 });
  near(bpmSaved.bars.filter((_, i) => i % 2 === 0).map(({ start }) => start), expected.map((sec) => sec + 0.5), 0.25);
  await tap('#back-to-songs');
}

async function waveDecodeFailure() {
  const title = '파형 없는 곡';
  await seedWaveSong(title);
  await open();
  await run(`OfflineAudioContext.prototype.decodeAudioData = async () => { throw new Error('시험용 디코딩 실패'); }`);
  await openSong(title);
  await tap('#step-next');
  await ready();
  await until(`document.querySelector('#sync-wave').hidden`);
  assert.equal(await run(`document.querySelector('#wave-place-hint').checkVisibility()`), false);
  await tapMode();
  await at(3);
  await tap('#pad');
  await at(7);
  await tap('#pad');
  const before = (await stored(title)).song.draft.lines;
  await tap('#sync-fill');
  await confirmSync();
  assert.equal(await waveToast(), '박이 뚜렷하지 않아 친 빠르기로 채웠습니다.');
  assert.equal(await run(`document.querySelector('#sync-wave').hidden`), true);
  const after = (await stored(title)).song.draft.lines;
  assert.deepEqual(after.slice(0, 2), before.slice(0, 2));
  const { fillStarts } = await import('../timing.js');
  assert.deepEqual(after.map(({ start }) => start), fillStarts(before, 40, 4).map(({ start }) => start));
  await tap('#step-exit');
}

async function bpmCheck() {
  const title = 'BPM을 잘못 적은 곡';
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(60, true, 144) };
    const step = 240 / 127;
    const bars = Array.from({ length: 24 }, (_, i) => ({ id: crypto.randomUUID(), pageId: page.id,
      x: .05 + i % 4 * .225, y: .1 + Math.floor(i / 4) * .13, w: .225, h: .08, start: 4 + i * step, end: i === 23 ? 4 + 24 * step : null, joinsNext: true }));
    const song = { id: crypto.randomUUID(), title: '${title}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, tempo: { bpm: 127, beats: 4 } };
    await repo.addAll([{ song, assets: [page, media], bars: bars.map((bar) => ({ ...bar, songId: song.id })) }]);
  })()`);
  if (view === '전화') await resize(375, height);
  await open();
  await openSong(title);
  const shown = () => run(`document.querySelector('#bpm-check button').checkVisibility()`);
  const bars = async () => (await stored(title)).bars.map(({ start }) => start).sort((a, b) => a - b);
  const before = await stored(title);
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  await waveReady();
  await until(`document.querySelector('#bpm-check').checkVisibility()`);
  assert.equal(await text('#bpm-check span'), '음원 원템포 144 BPM');
  assert.equal(await text('#bpm-check button'), '144로 바꾸기');
  await check('음원과 다른 BPM');
  assert.deepEqual(await stored(title), before, '누르기 전에는 아무것도 바꾸지 않는다');
  await tap('#bpm-check button');
  assert.equal(await run(`document.querySelector('#bpm').value`), '144');
  assert.equal(await shown(), false);
  await toastClear();
  await tap('#toast button');
  assert.equal(await run(`document.querySelector('#bpm').value`), '127');
  assert.equal(await shown(), true);
  await typeBpm(142);
  assert.equal(await text('#bpm-check button'), '144로 바꾸기');
  await typeBpm(72);
  assert.equal(await shown(), false, '절반 BPM에는 권하지 않는다');
  await typeBpm(288);
  assert.equal(await shown(), false, '두 배 BPM에는 권하지 않는다');
  await typeBpm(127);
  await tap('#bpm-check button');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  near(await bars(), Array.from({ length: 24 }, (_, i) => 4 + i * 240 / 144), 0.001);
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  await waveReady();
  await wait(300);
  assert.equal(await shown(), false, '같은 BPM이면 바꾸기 버튼을 숨긴다');
  assert.equal(await text('#bpm-check span'), '음원 원템포 144 BPM');
  await tap('#step-back');
  await tap('#back-to-songs');
  if (view === '전화') await resize(width, height);
}

async function pickupBar() {
  const title = '짧은 첫 마디로 시작하는 곡';
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(40) };
    const lines = [1, 4, 4].map((count, i) => ({ pageId: page.id, x: .05, y: .1 + i * .2, w: .9, h: .1, count, start: [0, 2, 10][i] }));
    const song = { id: crypto.randomUUID(), title: '${title}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, tempo: { bpm: 120, beats: 4 }, draft: { lines } };
    await repo.addAll([{ song, assets: [page, media], bars: [] }]);
  })()`);
  await open();
  await openSong(title);
  await ready();
  await waveReady();
  const draft = async () => (await stored(title)).song.draft.lines.map(({ start }) => start);
  await at(2.02);
  await waveDrag(await center(wavePoint(2)), -1);
  near(await draft(), [0, 1, 9], 0.05);
  assert.equal(await text('#first-hint'), '첫 마디를 짧게 맞췄습니다');
  await check('짧은 첫 마디');
  await tap('#toast button');
  near(await draft(), [0, 2, 10], 0.001);
  await at(2.02);
  await waveDrag(await center(wavePoint(2)), -1);
  const placed = await draft();
  // 만들다 나갔다 와도 이어서 맞춘다.
  await tap('#step-exit');
  await openSong(title);
  await ready();
  await waveReady();
  await tap('#first-more');
  near(await draft(), [0, placed[1] + 0.05, placed[2] + 0.05], 0.002);
  await tap('#first-less');
  near(await draft(), placed, 0.002);
  await at(1.02);
  await waveDrag(await center(wavePoint(2)), -3);
  near(await draft(), [0, 0.5, 8.5], 0.001);
  await tap('#toast button');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const starts = (await stored(title)).bars.map(({ start }) => start).sort((a, b) => a - b);
  near(starts, [0, ...Array.from({ length: 8 }, (_, i) => placed[1] + i * 2)], 0.002);
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  await tap('#first-more');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  near((await stored(title)).bars.map(({ start }) => start).sort((a, b) => a - b),
    [0, ...Array.from({ length: 8 }, (_, i) => placed[1] + 0.05 + i * 2)], 0.002);
  await tap('#back-to-songs');

  // 첫 줄이 여러 마디여도, 만드는 중 마디 폭을 바꿔도 첫 마디만 짧다.
  const wide = '여러 마디 첫 줄이 짧게 시작하는 곡';
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(40) };
    const lines = [0, 7].map((start, i) => ({ pageId: page.id, x: .1, y: .2 + i * .3, w: .8, h: .1, count: 4, start }));
    const song = { id: crypto.randomUUID(), title: '${wide}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, tempo: { bpm: 120, beats: 4 }, draft: { lines } };
    await repo.addAll([{ song, assets: [page, media], bars: [] }]);
  })()`);
  await open();
  await openSong(wide);
  await ready();
  await tap('#step-back');
  await touchPaper(0.2, 0.25);
  await dragPaper(0.5, 0.25, 0.55, 0.25);
  assert.equal(await text('#toast span'), '마디 폭을 바꿨습니다.');
  await check('마디 폭 조절');
  await tap('#step-next');
  await ready();
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  near((await stored(wide)).bars.map(({ start }) => start).sort((a, b) => a - b), [0, 1, 3, 5, 7, 9, 11, 13], 0.002);
  await tap('#back-to-songs');
}

async function wavePlace() {
  const title = '파형에서 줄 맞추기';
  const grouped = '파형에서 칸 맞추기';
  const starts = async (name = title) => (await stored(name)).song.draft.lines.map(({ start }) => start);
  const hintVisible = () => run(`document.querySelector('#wave-place-hint').checkVisibility()`);
  const waveAt = (offset) => run(`(() => {
    const r = document.querySelector('#sync-wave').getBoundingClientRect();
    const point = [r.x + r.width * (0.5 + ${offset} / 12), r.y + r.height / 2];
    if (!document.querySelector('#sync-wave').contains(document.elementFromPoint(...point))) throw new Error('파형을 누를 수 없습니다.');
    return point;
  })()`);
  const place = async (offset, by = 0) => {
    const [x, y] = await waveAt(offset);
    await mouse('mousePressed', [x, y]);
    if (by) await mouse('mouseMoved', [x + by, y]);
    await mouse('mouseReleased', [x + by, y]);
    await wait(60);
  };
  await seedWaveSong(title);
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const { splitBox } = await import('./timing.js');
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(40) };
    const line = { pageId: page.id, x: .05, y: .15, w: .9, h: .1, count: 8 };
    const groups = [4, 3, 1];
    const cells = groups.flatMap((count, i) => splitBox({ ...line, x: line.x + i * .3, w: .3 }, count));
    const song = { id: crypto.randomUUID(), title: '${grouped}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, tempo: { bpm: 240, beats: 4 },
      score: { lines: [{ ...line, groups, cells }] }, draft: { lines: [{ ...line, start: null }] } };
    await repo.addAll([{ song, assets: [page, media], bars: [] }]);
  })()`);
  if (view === '전화') await resize(375, height);
  await open();
  await openSong(title);
  await tap('#step-next');
  await ready();
  await waveReady();
  assert.equal(await hintVisible(), true);
  assert.equal(await text('#wave-place-hint'), '파형에서 소리가 시작되는 곳을 톡 누르세요');
  await place(-2);
  assert.equal(await run(`document.querySelector('#toast').hidden`), true, '음악 밖에는 막대를 놓지 않는다');
  await place(3);
  assert.equal(await waveToast(), 'BPM을 먼저 적어 주세요.');
  assert.deepEqual(await starts(), Array(8).fill(null));
  await tapMode();
  assert.equal(await hintVisible(), false);
  await tap('#sync-stop');
  await ready();
  await check('정지한 수동 맞추기');
  await at(4);
  await waveDrag(await waveAt(1), -1, false);
  near([await waveTime()], [5], 0.05);
  assert.deepEqual(await starts(), Array(8).fill(null), '끌기는 막대를 놓지 않는다');
  await place(-2, 7);
  near([await startAt(1), await waveTime()], [3, 5], 0.05);
  await place(2);
  near((await starts()).slice(0, 2), [3, 7], 0.05);
  assert.equal(await text('#sync-fill'), '나머지는 자동으로');
  assert.equal(await run(`document.querySelector('#sync-fill').checkVisibility()`), true);
  await check('파형에서 두 줄 맞춘 뒤');
  await tap('#sync-undo');
  assert.deepEqual((await starts()).slice(1), Array(7).fill(null));
  assert.equal(await run(`document.querySelector('#sync-fill').hidden`), true);
  await tap('#step-exit');

  await openSong(grouped);
  await ready();
  await waveReady();
  assert.equal(await text('#fill-from-value'), '1번째 줄 1번째 칸부터');
  await tap('#fill-from-more');
  assert.equal(await text('#fill-from-value'), '1번째 줄 2번째 칸부터');
  await tap('#fill-from-more');
  assert.equal(await text('#fill-from-value'), '1번째 줄 3번째 칸부터');
  assert.equal(await run(`(() => {
    const picker = document.querySelector('#sync-fill-from');
    const [less, more] = [...picker.querySelectorAll('button')].map((button) => button.getBoundingClientRect());
    return picker.scrollWidth <= picker.clientWidth && less.top === more.top && more.right <= innerWidth;
  })()`), true);
  await check('BPM으로 고른 칸에서 맞추기');
  await at(8);
  await place(2);
  await confirmSync();
  near(await starts(grouped), [3], 0.05);
  assert.equal(await hintVisible(), false);
  await toastClear();
  await tap('#toast button');
  assert.equal(await text('#fill-from-value'), '1번째 줄 3번째 칸부터');
  assert.deepEqual(await starts(grouped), [null]);

  await tapMode();
  await tap('#sync-stop');
  await ready();
  assert.equal(await run(`document.querySelector('#sync-fill-from').hidden`), true, '수동 방식은 칸을 고르지 않는다');
  await at(1);
  await place(2);
  await confirmSync();
  near(await starts(grouped), [3], 0.05);
  await tap('#toast button');
  assert.deepEqual(await starts(grouped), [null]);
  await tap('#step-exit');
  if (view === '전화') await resize(width, height);
}

async function barMenu() {
  const title = '마디 메뉴 시험 곡';
  const keys = ['click', 'master-volume', 'loop-options', 'best', 'log'].map((key) => 'drum-practice.' + key);
  const settings = await run(`Object.fromEntries(${JSON.stringify(keys)}.map((key) => [key, localStorage.getItem(key)]))`);
  const id = await run(`(async () => {
    localStorage.setItem('drum-practice.click', '{"lead":false,"click":0}');
    localStorage.setItem('drum-practice.master-volume', '100');
    localStorage.setItem('drum-practice.loop-options', '{"neighbors":true,"ramp":{"start":70,"every":1,"step":15}}');
    const { openRepo } = await import('./db.js');
    const { expand } = await import('./repeats.js');
    const { buildBars, splitBox, timeLines } = await import('./timing.js');
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(2) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(10) };
    const id = crypto.randomUUID();
    const lines = [0.3, 0.62].map((y, i) => {
      const line = { pageId: page.id, x: .05, y, w: .9, h: .12, count: 3 };
      return { ...line, cells: splitBox(line, 3), ...!i && { marks: [{ bar: 0, kind: 'start' }, { bar: 2, kind: 'repeat' }] } };
    });
    const bars = buildBars(timeLines(expand(lines), 0, { bpm: 240, beats: 4 }), 10, id, () => crypto.randomUUID());
    bars[7].end = 8;
    Object.assign(bars[8], { start: 12, end: null });
    const song = { id, title: ${JSON.stringify(title)}, pageIds: [page.id], mediaId: media.id, score: { lines },
      loop: { a: null, b: null, rate: 0.9, prepSec: 0, view: 'weak', weak: [{ page: 0, x: 0.01, y: 0.01 }] } };
    await (await openRepo()).addAll([{ song, assets: [page, media], bars }]);
    return id;
  })()`);
  const bar = (num) => `#sheet .hit-bar[data-num="${num}"]`;
  const menuOpen = "document.querySelector('#bar-menu').open";
  const playing = "document.querySelector('#play-toggle').textContent === '멈추기'";
  const act = async (num, action) => {
    await holdBarMenu(bar(num));
    await run(`document.querySelector('${action}').scrollIntoView({ block: 'nearest' })`);
    await tap(action);
  };
  const submitMemo = (value) => run(`(() => {
    document.querySelector('#bar-memo-text').value = ${JSON.stringify(value)};
    document.querySelector('#bar-memo-form').requestSubmit();
  })()`);
  const range = async () => {
    const { a, b, rate } = (await stored(title)).song.loop;
    return [a, b, rate];
  };
  const expectNoMenu = async () => {
    await wait(570);
    assert.equal(await run(menuOpen), false);
  };
  const seed = await stored(title);
  const reopen = async () => { await open(); await openSong(title); await practiceReady(); };
  try {
    await reopen();
    assert.deepEqual(await stored(title), seed);
    assert.equal(await run("document.querySelector('#sheet').matches('.whole') && document.querySelector('#weak-only').disabled"), true);
    assert.equal(await run("document.querySelector('#view-weak, #view-page')"), null);
    await tap(bar(2));
    near([await heardTime()], [1]);
    const point = await center(bar(3));
    await put(true, 'Pressed', point);
    await put(true, 'Released', point);
    await until("Math.abs(document.querySelector('#scrub').valueAsNumber - 2) < .02");

    await holdBarMenu(bar(1), true);
    near([await heardTime()], [2]);
    assert.equal(await text('#bar-menu-heading'), '1번 마디 · 2/2회째');
    await tap('#close-bar-menu');
    assert.deepEqual(await stored(title), seed, '메뉴를 열고 닫기만 해서는 저장하지 않는다');

    const a = await center(bar(2));
    for (const dx of [5, 16]) {
      await put(false, 'Pressed', a);
      await put(false, 'Moved', [a[0] + dx, a[1]]);
      if (dx === 5) await until(menuOpen);
      else {
        await put(false, 'Moved', a);
        await expectNoMenu();
      }
      await put(false, 'Released', a);
      if (dx === 5) await tap('#close-bar-menu');
      near([await heardTime()], [2]);
    }
    await run(`document.querySelector('#sheet').addEventListener('pointerdown', (event) => { window.menuPointer = event.pointerId; })`);
    for (const type of ['scroll', 'lostpointercapture']) {
      await put(false, 'Pressed', a);
      await run(`document.querySelector('#sheet').dispatchEvent(${type === 'scroll' ? "new Event('scroll')" :
        "new PointerEvent('lostpointercapture', { pointerId: menuPointer })"})`);
      await expectNoMenu();
      await put(false, 'Released', a);
    }
    const touch = (type, touchPoints = []) => send('Input.dispatchTouchEvent', { type, touchPoints });
    const finger = { x: a[0], y: a[1], id: 1 };
    await touch('touchStart', [finger]);
    await touch('touchCancel');
    await expectNoMenu();
    await touch('touchStart', [finger]);
    await touch('touchStart', [finger, { x: a[0] + 20, y: a[1] + 25, id: 2 }]);
    await expectNoMenu();
    await touch('touchEnd');

    await tap('#loop-toggle');
    await holdButton(bar(2));
    assert.equal(await run(menuOpen), false);
    assert.equal(await run(`document.querySelector('${bar(2)}').classList.contains('in')`), true);
    await tap('#loop-toggle');
    await tap('#loop-toggle');
    await holdButton(bar(6));
    assert.equal(await run(menuOpen), false);
    assert.match(await text('#toast span'), /6번 마디는 재생 구간이 없습니다/);

    await tap('#play-toggle');
    const playingPoint = await center(bar(2));
    await put(false, 'Pressed', playingPoint);
    // 앱 스크롤 이벤트가 도착하는 시점처럼 이미 맞춘 위치에서 이벤트를 보낸다.
    await run("document.querySelector('#sheet').dispatchEvent(new Event('scroll'))");
    await until("!document.querySelector('#toast').hidden && document.querySelector('#toast span').textContent === '멈춘 뒤 꾹 눌러 주세요.'");
    assert.equal(await run(menuOpen), false);
    await put(false, 'Released', playingPoint);
    assert.equal(await text('#toast span'), '멈춘 뒤 꾹 눌러 주세요.');
    await tap('#play-toggle');
    const [penX, penY] = await center(bar(2));
    const pen = (type) => send('Input.dispatchMouseEvent', { type, x: penX, y: penY, button: 'left', buttons: 1, pointerType: 'pen', force: .5 });
    await pen('mousePressed');
    await expectNoMenu();
    await pen('mouseReleased');
    await wait(550);
    assert.equal(Object.values((await stored(title)).song.notes).flat().length, 1);

    await toggleWeakBar(bar(3));
    assert.equal(await run(`document.querySelector('${bar(3)}').classList.contains('is-weak')`), true);
    const weak = (await stored(title)).song.loop.weak;
    assert.equal(weak.length, 2);
    assert.deepEqual(weak[0], seed.song.loop.weak[0]);
    await tap('#weak-only');
    assert.match(await text('.weak-card small'), /3번 마디/);
    await tap('#loop-toggle');
    await toggleWhileChoosing();
    await tap('#weak-only');
    assert.equal(await run("document.querySelector('#weak-only').disabled"), true);
    assert.deepEqual((await stored(title)).song.loop.weak, seed.song.loop.weak);
    await toggleWeakBar(bar(3));

    const memo = ('<b>왼손부터</b>\n<img src=x>\n' + ' · 마지막 킥'.repeat(18)).padEnd(200, '킥');
    await act(1, '#bar-memo');
    await run(`(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        const request = put.apply(this, args);
        if (args[0]?.id === ${JSON.stringify(id)}) {
          IDBObjectStore.prototype.put = put;
          const finish = this.transaction.oncomplete;
          this.transaction.oncomplete = () => { window.finishMemoWrite = finish; };
        }
        return request;
      };
      window.memoCloseConfirms = 0;
      window.confirm = () => { memoCloseConfirms++; return true; };
    })()`);
    await submitMemo(memo);
    await until('typeof window.finishMemoWrite === "function"');
    assert.equal(await run("document.querySelector('#bar-memo-text').readOnly && document.querySelector('#bar-memo-save').disabled"), true);
    await run("document.querySelector('#bar-memo-text').setSelectionRange(0, 1)");
    await send('Input.insertText', { text: 'X' });
    assert.equal(await run("document.querySelector('#bar-memo-text').value"), memo);
    for (const point of [await center('#close-bar-menu'), [1, 1]]) {
      await mouse('mousePressed', point);
      await mouse('mouseReleased', point);
    }
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    const [headX, headY] = await center('#bar-menu-heading');
    await put(false, 'Pressed', [headX, headY]);
    await put(false, 'Moved', [headX, headY + 150]);
    await put(false, 'Released', [headX, headY + 150]);
    assert.equal(await run(`${menuOpen} && !document.querySelector('#bar-menu').classList.contains('leaving') && memoCloseConfirms === 0`), true);
    await run('window.finishMemoWrite()');
    await until(`!${menuOpen}`);
    assert.equal(await text(`${bar(1)} .bar-memo`), memo);
    assert.equal(await run(`document.querySelector('${bar(1)} .bar-memo').childElementCount`), 0);
    assert.equal(await run(`getComputedStyle(document.querySelector('${bar(1)} .bar-memo')).textOverflow`), 'ellipsis');
    assert.equal(await run(`getComputedStyle(document.querySelector('${bar(1)} .bar-memo')).whiteSpace`), 'nowrap');
    assert.deepEqual(await run(`(() => {
      const hit = document.querySelector('${bar(1)}');
      const { width, height } = hit.style;
      const wasWeak = hit.classList.contains('is-weak');
      hit.classList.add('is-weak');
      Object.assign(hit.style, { width: '22px', height: '32px' });
      const dot = hit.querySelector('.bar-memo').getBoundingClientRect();
      const square = getComputedStyle(hit, '::after');
      const sizes = [dot.width, dot.height, square.width, square.height];
      Object.assign(hit.style, { width, height });
      hit.classList.toggle('is-weak', wasWeak);
      return sizes;
    })()`), [6, 6, '6px', '6px']);
    await resize(height, width);
    await until(`document.querySelector('${bar(1)} .bar-memo')?.textContent === ${JSON.stringify(memo)}`);
    await resize(320, 568);
    await holdBarMenu(bar(1));
    assert.equal(await run(`(() => {
      const bar = document.querySelector('${bar(1)}').getBoundingClientRect();
      const menu = document.querySelector('#bar-menu').getBoundingClientRect();
      return menu.bottom <= bar.top || menu.top >= bar.bottom;
    })()`), true);
    assert.equal(await text('#bar-memo-view'), memo);
    assert.equal(await run("document.querySelector('#bar-memo-view').childElementCount"), 0);
    await run("document.querySelector('#bar-memo').scrollIntoView({ block: 'nearest' })");
    await center('#bar-memo');
    await tap('#close-bar-menu');
    await resize(width, height);
    await reopen();
    assert.equal(await text(`${bar(1)} .bar-memo`), memo);
    await scrubTo(3.2);
    await act(1, '#bar-memo');
    assert.match(await text('#bar-menu-heading'), /2\/2회째/);
    assert.equal(await run("document.querySelector('#bar-memo-text').value"), memo);
    await submitMemo('둘째 회차도 같은 메모');
    await until(`!${menuOpen}`);
    assert.equal((await stored(title)).song.barMemos.length, 1);
    await act(1, '#bar-memo');
    await submitMemo('  ');
    await until(`!${menuOpen}`);
    assert.deepEqual((await stored(title)).song.barMemos, []);

    await run(`(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (window.failBarWrite && value?.id === ${JSON.stringify(id)}) {
          window.failBarWrite = false;
          throw new DOMException('시험', 'QuotaExceededError');
        }
        return put.call(this, value, ...args);
      };
    })()`);
    await resize(320, 568);
    await act(1, '#bar-memo');
    await run('window.failBarWrite = true');
    const saveBottom = () => run("document.querySelector('#bar-memo-save').getBoundingClientRect().bottom");
    const beforeError = await saveBottom();
    await submitMemo('다시 저장할 문장');
    await until("document.querySelector('#bar-memo-state').textContent.includes('저장 공간')");
    assert.equal(await run("!document.querySelector('#bar-memo-text').readOnly && !document.querySelector('#bar-memo-save').disabled"), true);
    assert.equal(await saveBottom(), beforeError);
    assert.equal(await run("document.querySelector('#bar-memo-text').value"), '다시 저장할 문장');
    assert.deepEqual((await stored(title)).song.barMemos, []);
    await run('window.confirm = () => false');
    const closeMemo = await center('#close-bar-menu');
    await mouse('mousePressed', closeMemo);
    await mouse('mouseReleased', closeMemo);
    assert.equal(await run(menuOpen), true);
    assert.equal(await run("document.querySelector('#bar-memo-text').value"), '다시 저장할 문장');
    await run('window.confirm = () => true');
    await tap('#close-bar-menu');
    await resize(width, height);
    await run('window.failBarWrite = true');
    await toggleWeakBar(bar(1));
    await until("document.querySelector('#toast span').textContent.includes('저장 공간')");
    assert.deepEqual((await stored(title)).song.loop.weak, weak);
    assert.equal(await run(`document.querySelector('${bar(1)}').classList.contains('is-weak')`), false);

    await holdBarMenu(bar(1));
    assert.equal(await run("document.querySelectorAll('#bar-loop, #bar-ramp').length"), 0);
    await tap('#close-bar-menu');
  } finally {
    await run(`(async () => {
      const { openRepo } = await import('./db.js');
      await (await openRepo()).deleteSong(${JSON.stringify(id)});
      for (const [key, value] of Object.entries(${JSON.stringify(settings)})) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    })()`);
    await open();
  }

  async function toggleWhileChoosing() {
    await holdButton(bar(3), { during: async () => assert.equal(await run(menuOpen), false) });
    assert.equal(await run(`document.querySelector('${bar(3)}').classList.contains('is-weak')`), false);
  }
}

async function weakParts() {
  const title = '약한 필인 곡';
  const loop = { a: 1, b: 2.5, rate: 1, prepSec: 0 };
  const saved = () => stored(title);
  const practiceReady = () => until(`!document.querySelector('#practice').hidden && !document.querySelector('#play-toggle').disabled`);
  const press = (i) => tap(`#sheet [data-bar="${i}"]`);
  const cards = () => run(`[...document.querySelectorAll('.weak-card')].map((card) =>
    [...card.querySelectorAll('[data-bar]')].map((hit) => +hit.dataset.bar))`);
  const activeCard = () => run(`document.querySelector('.weak-card.on[aria-current="true"] small').textContent`);
  const turn = (part, count) => until(`document.querySelector('#tip').textContent.startsWith('${part === 1 ? '2번 마디' : '4–5번 마디'} · ${count}/4번째')`);
  const originalLoop = async () => {
    const { a, b } = (await saved()).song.loop;
    assert.deepEqual({ a, b }, { a: loop.a, b: loop.b });
  };

  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const pages = await Promise.all([1, 2].map(async () => ({ id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) })));
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(4) };
    const id = crypto.randomUUID();
    const bars = Array.from({ length: 5 }, (_, i) => ({
      id: crypto.randomUUID(), songId: id, pageId: pages[i < 4 ? 0 : 1].id,
      x: 0.06 + (i % 4) * 0.22, y: 0.45, w: 0.22, h: 0.11, start: 1 + i / 2, end: null, joinsNext: i < 4,
    }));
    // 쪽 넘김을 확인하는 곡이므로 가로 화면에서도 줄이 반으로 잘리지 않게 둔다.
    const lines = [bars.slice(0, 4), bars.slice(4)].map((row) => {
      const cells = row.map(({ x, y, w, h }) => ({ x, y, w, h }));
      return { ...cells[0], pageId: row[0].pageId, w: .22 * row.length, count: row.length, cells, groups: [row.length] };
    });
    const song = { id, title: '${title}', pageIds: pages.map((p) => p.id), mediaId: media.id, score: { lines },
      loop: ${JSON.stringify(loop)}, tempo: { bpm: 240, beats: 2 } };
    await repo.addAll([{ song, assets: [...pages, media], bars }]);
  })()`);
  await open();
  await openSong(title);
  await practiceReady();
  assert.equal(await run("document.querySelector('#weak-only').disabled"), true);
  await toggleWeakBar('#sheet [data-bar="1"]');
  await tap('#weak-only');
  assert.equal(await text('#weak-only'), '악보로 돌아가기');
  await tap('#loop-toggle');
  assert.equal(await text('#loop-toggle'), '선택 완료');
  assert.equal(await run(`document.querySelector('#sheet').matches('.whole.pick')`), true);
  const choosingPage = () => run(`[...document.querySelectorAll('#sheet .page img')].map((img) => img.src)`);
  const [firstPage] = await choosingPage();
  assert.ok(firstPage);
  assert.deepEqual(await choosingPage(), [firstPage]);
  assert.equal(await run(`document.querySelector('#sheet').matches('.continuous')`), false);
  assert.equal(await run(`document.querySelector('#practice').matches('.playing-full')`), false);
  assert.equal(await text('#tip'), '약한 마디를 누르거나 끌어서 고르세요.');
  assert.equal(await pageShown(), '1 / 2쪽');
  assert.equal(await run(`document.querySelector('#scrub').checkVisibility({ visibilityProperty: true })`), false);
  await check('약한 마디 고르기');
  await press(3);
  assert.equal(await run(`document.querySelectorAll('#sheet .in').length`), 2);
  const choosingPlayAt = await positions('#play-toggle');
  const [blankX] = await center('#sheet [data-bar="2"]');
  const blankY = await run(`(() => {
    const hit = document.querySelector('#sheet [data-bar="2"]');
    return (hit.getBoundingClientRect().top + hit.closest('.page').getBoundingClientRect().top) / 2;
  })()`);
  await dragSheet([blankX, blankY], -90, 0);
  assert.equal(await pageShown(), '2 / 2쪽');
  await tap('#sheet-prev');
  assert.equal(await pageShown(), '1 / 2쪽');
  assert.deepEqual(await run(`[...document.querySelectorAll('#sheet .in')].map((n) => +n.dataset.bar)`), [1, 3], '밀 때 마디가 눌리지 않고 고른 표시가 남는다');
  await tap('#sheet-next');
  assert.deepEqual(await positions('#play-toggle'), choosingPlayAt);
  const [secondPage] = await choosingPage();
  assert.ok(secondPage && secondPage !== firstPage);
  assert.deepEqual(await choosingPage(), [secondPage]);
  await press(4);
  assert.equal((await saved()).song.loop.weak.length, 3);
  assert.equal(await text('#tip'), '약한 마디를 누르거나 끌어서 고르세요.');
  await check('다른 쪽 약한 마디 추가');

  await tap('#play-toggle');
  assert.deepEqual(await cards(), [[1], [3, 4]]);
  assert.equal(await activeCard(), '2번 마디');
  assert.equal(await run(`document.querySelectorAll('.weak-card:last-child .crop').length`), 2);
  const tops = await run(`[...document.querySelectorAll('.weak-card')].map((card) => card.getBoundingClientRect().top)`);
  assert.equal(tops[0], tops[1], '반 폭 카드 두 개가 같은 줄에 놓인다');
  assert.equal(await run(`(() => {
    const scrub = document.querySelector('#scrub');
    const tip = document.querySelector('#tip');
    return document.querySelector('#practice').matches('.playing-full') && scrub.disabled &&
      !scrub.checkVisibility({ visibilityProperty: true }) && tip.checkVisibility() && getComputedStyle(tip).whiteSpace === 'nowrap';
  })()`), true);
  await turn(1, 2);
  assert.ok((await heardTime()) < 2);
  await tap('#slower');
  assert.equal(await activeCard(), '2번 마디');
  assert.equal(await text('#tip'), '2번 마디 · 2/4번째 · 다음 4–5번 마디');
  await assertSpeed('', 230, 240);
  await check('첫 약한 조각 반복');
  await turn(1, 4);
  await turn(2, 1);
  assert.equal(await activeCard(), '4–5번 마디');
  await until(`document.querySelector('.weak-card.on .hit-bar.now[data-bar="3"]')`);
  await check('둘째 약한 조각 반복');
  await turn(2, 4);
  await turn(1, 1);
  await originalLoop();

  await press(3);
  await until(`document.querySelector('#play-toggle').textContent === '멈추기' && document.querySelector('.weak-card.on .hit-bar.now[data-bar="3"]')`);
  await tap('#play-toggle');
  await press(1);
  assert.equal(await run(`document.querySelector('#video').paused`), true);
  near([await heardTime()], [1.5]);
  await tap('#back-to-songs');
  await openSong(title);
  await practiceReady();
  assert.equal(await run(`document.querySelector('#sheet').matches('.whole')`), true);
  await tap('#weak-only');
  assert.deepEqual(await cards(), [[1], [3, 4]]);
  await check('약한 조각 다시 열기');
  await tap('#loop-toggle');
  await press(1);
  await tap('#loop-toggle');
  assert.deepEqual(await cards(), [[3, 4]]);
  assert.equal(await text('#tip'), '4–5번 마디 반복 중');
  await check('약한 조각 하나 남김');

  await tap('#weak-only');
  assert.equal(await text('#loop-toggle'), '반복 끄기');
  assert.equal(await text('#tip'), '1–3번 마디 반복 중');
  await tap('#play-toggle');
  await scrubTo(2.4);
  await until(`document.querySelector('#scrub').valueAsNumber < 1.35`, '원래 반복 처음으로');
  await originalLoop();
  await check('악보의 원래 반복');
  await tap('#play-toggle');
  await tap('#weak-only');

  const before = await saved();
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  await setFirst(1.25);
  await run(`document.querySelector('#first').blur()`);
  await check('약한 마디 곡의 첫 박 수정');
  await tap('#step-next');
  await practiceReady();
  const after = await saved();
  near(startsOf(after), [1.25, 1.75, 2.25, 2.75, 3.25]);
  assert.notEqual(after.bars[3].id, before.bars[3].id);
  assert.deepEqual(after.song.loop.weak, before.song.loop.weak);
  await tap('#weak-only');
  assert.deepEqual(await cards(), [[3, 4]]);
  await check('첫 박 수정 후 약한 조각');
  await tap('#back-to-songs');
  assert.equal(await text('#weak-all small'), '곡 1개 · 2마디');
}

async function weakDrag() {
  const title = '끌어서 약한 마디 고르기';
  await run(`(async () => {
    const { openRepo } = await import('./db.js');
    const { expand } = await import('./repeats.js');
    const { buildBars, splitBox, timeLines } = await import('./timing.js');
    const repo = await openRepo();
    const pages = await Promise.all([2, 1].map(async (n) => ({ id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(n) })));
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(20) };
    const id = crypto.randomUUID();
    const lines = [0.2, 0.5, 0.2].map((y, i) => {
      const line = { pageId: pages[i === 2 ? 1 : 0].id, x: .1, y, w: .8, h: .1, count: 3 };
      return { ...line, cells: splitBox(line, 3), marks: i === 0 ? [{ bar: 0, kind: 'start' }, { bar: 2, kind: 'repeat' }] : [] };
    });
    const tempo = { bpm: 240, beats: 4 };
    const bars = buildBars(timeLines(expand(lines), 1, tempo), 20, id, () => crypto.randomUUID());
    await repo.addAll([{ song: { id, title: '${title}', pageIds: pages.map(({ id }) => id), mediaId: media.id,
      score: { lines }, tempo, loop: { a: null, b: null, rate: 1, prepSec: 0 } }, assets: [...pages, media], bars }]);
  })()`);
  await open();
  await openSong(title);
  await practiceReady();
  const bar = (num) => `#sheet [data-num="${num}"]`;
  await toggleWeakBar(bar(6));
  await tap('#weak-only');
  await tap('#loop-toggle');
  const picked = () => run(`[...document.querySelectorAll('#sheet .hit-bar.in')].map((n) => +n.dataset.num)`);
  const { song, bars } = await stored(title);
  const values = (nums) => nums.map((num) => {
    const { x, y, w, h } = bars[num <= 3 ? num - 1 : num + 2];
    return { page: num <= 6 ? 0 : 1, x: x + w / 2, y: y + h / 2 };
  });
  const saved = async () => (await stored(title)).song.loop.weak;
  await tap('#sheet-next');
  await tap(bar(7));
  await tap('#sheet-prev');
  assert.deepEqual(await saved(), values([6, 7]));
  await run(`(() => {
    window.weakWrites = 0;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.name === 'songs' && value.id === '${song.id}') weakWrites++;
      return put.call(this, value, ...args);
    };
    document.querySelector('#sheet').addEventListener('pointerdown', (event) => { window.weakPointer = event.pointerId; });
  })()`);

  const drag = async (from, to, touch, during, cancel = false) => {
    const a = await center(bar(from));
    const b = await center(bar(to));
    await put(touch, 'Pressed', a);
    await put(touch, 'Moved', [a[0] + 5, a[1]]);
    await wait(150);
    await during('threshold');
    // 같은 마디 안에서 10px를 넘긴 뒤 줄 사이로 나가도 그 마디를 유지한다.
    const gap = [a[0], (a[1] + b[1]) / 2];
    await put(touch, 'Moved', [a[0] + 16, a[1]]);
    await put(touch, 'Moved', gap);
    await wait(150);
    await during('gap');
    await put(touch, 'Moved', b);
    await wait(150);
    await during('end');
    if (cancel && touch) await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    else {
      if (cancel) await run(`document.querySelector('#sheet').dispatchEvent(new PointerEvent('pointercancel', { pointerId: weakPointer, pointerType: 'mouse' }))`);
      await put(touch, 'Released', b);
    }
    await wait(60);
  };

  for (const touch of [true, false]) {
    const phases = ['threshold', 'gap', 'end'];
    const preview = (before, gap, end, writes) => async (phase) => {
      assert.deepEqual(await picked(), [before, gap, end][phases.indexOf(phase)]);
      assert.equal(await run('weakWrites'), writes, '손을 떼기 전에는 저장하지 않는다');
    };
    const count = await run('weakWrites');
    await drag(2, 5, touch, preview([6], [2, 6], [2, 3, 4, 5, 6], count), true);
    assert.deepEqual(await picked(), [6]);
    assert.deepEqual(await saved(), values([6, 7]));
    assert.equal(await run('weakWrites'), count);
    await drag(2, 5, touch, preview([6], [2, 6], [2, 3, 4, 5, 6], count));
    assert.deepEqual(await picked(), [2, 3, 4, 5, 6]);
    assert.deepEqual(await saved(), values([6, 7, 2, 3, 4, 5]), '도돌이 앞뒤에서도 악보 번호 범위만 고른다');
    assert.equal(await run('weakWrites'), count + 1);
    await drag(2, 5, touch, preview([2, 3, 4, 5, 6], [3, 4, 5, 6], [6], count + 1));
    assert.deepEqual(await picked(), [6]);
    assert.deepEqual(await saved(), values([6, 7]), '범위 밖과 다른 쪽의 표시가 남는다');
    assert.equal(await run('weakWrites'), count + 2);
  }
  assert.equal(await pageShown(), '1 / 2쪽');
  await tap('#weak-only');
  await tap('#loop-toggle');
  await drag(2, 5, false, async () => {});
  assert.deepEqual(await picked(), [1, 2, 3, 4, 5]);
  assert.equal((await stored(title)).song.loop.a, null);
  await tap('#loop-toggle');
  const { a, b, weak } = (await stored(title)).song.loop;
  assert.deepEqual([a, b, weak], [2, 9, values([6, 7])]);
  await tap('#back-to-songs');
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    await repo.deleteSong('${song.id}');
  })()`);
}

// 소리 예약을 가로채 적는다. 짧은 것은 메트로놈, 긴 것은 음악이다.
const spySounds = `(() => {
  window.sounds = [];
  const { start, stop } = AudioBufferSourceNode.prototype;
  const { connect } = AudioNode.prototype;
  AudioNode.prototype.connect = function (to, ...rest) {
    this.to = to;
    return connect.call(this, to, ...rest);
  };
  AudioBufferSourceNode.prototype.start = function (when = 0, ...rest) {
    const gains = [];
    for (let node = this.to; node instanceof GainNode || node instanceof WaveShaperNode; node = node.to) {
      if (node instanceof GainNode) gains.push(node);
    }
    const master = gains.at(-1), out = gains.at(-2);
    this.record = { when, context: this.context, length: this.buffer.duration, short: this.buffer.duration < 0.3, loops: this.loop, on: true, out, master,
      gain: gains[0]?.gain.value };
    sounds.push(this.record);
    return start.call(this, when, ...rest);
  };
  AudioBufferSourceNode.prototype.stop = function (when = 0) {
    if (this.record) this.record.stopped ??= when;
    if (this.record && this.context.currentTime < this.record.when && when <= this.record.when) this.record.on = false;
    return stop.call(this, when);
  };
})()`;
const clickSong = '메트로놈 곡';
const practiceReady = () => until(`!document.querySelector('#practice').hidden && !document.querySelector('#play-toggle').disabled`);
const chooseClick = async (mode) => {
  await tap('#click-toggle');
  await until(`!document.querySelector('#click-mode [data-mode="${mode}"]').disabled`);
  await tap(`#click-mode [data-mode="${mode}"]`);
};
const watchBars = `(() => {
  window.barsSeen = [];
  window.barWatch?.disconnect();
  window.barWatch = new MutationObserver(() => {
    const bar = document.querySelector('#sheet .hit-bar.now')?.dataset.bar;
    if (bar !== undefined && barsSeen.at(-1)?.bar !== bar) barsSeen.push({ bar, at: performance.now() });
  });
  barWatch.observe(document.querySelector('#sheet'), { subtree: true, childList: true, attributes: true });
})()`;

const bpmNow = () => run(`+document.querySelector('#click-bpm').value`);
const accented = () => run(`document.querySelector('#click-accent').checked`);
// iOS가 소리 장치를 멈춘 채 돌려줄 때: 알려 주고, 다시 누르거나 화면을 나갔다 오면 새 장치로 소리가 난다.
async function soundStuck() {
  const stuck = `(() => {
    window.made = 0; window.hits = 0;
    const Real = AudioContext;
    window.AudioContext = class extends Real {
      constructor(...args) { super(...args); this.bad = window.sick; made++; }
      get state() { return this.bad ? 'interrupted' : super.state; }
      resume() { return this.bad ? new Promise(() => {}) : super.resume(); }
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) { if (this.buffer?.duration < 2) hits++; return start.apply(this, args); };
  })()`;
  await open();
  await run(stuck);
  await run('window.sick = true');
  await tap('#open-click');
  await tap('#click-start');
  await until(`document.querySelector('#click-state').textContent.startsWith('소리를 내지 못했습니다')`);
  assert.equal(await text('#click-start'), '시작');
  await check('소리 장치 멈춤');
  await run('window.sick = false');
  await tap('#click-start');
  await until('hits > 2');
  assert.equal(await text('#click-start'), '멈추기');
  // 화면을 나갔다 오면 새 장치를 쓴다.
  const before = await run('made');
  await run(`(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); hits = 0; })()`);
  assert.equal(await text('#click-start'), '시작');
  await tap('#click-start');
  await until('hits > 2');
  assert.equal(await run('made'), before + 1);
  await tap('#click-start');
  await tap('#close-click');
  // 연습 화면도 같다.
  await openSong('<b>시험</b> 곡');
  await practiceReady();
  await tap('#click-toggle');
  await run(`document.querySelector('#click-mode [data-mode="click"]').click()`);
  await tap('#close-click');
  await run(`window.sick = true; Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.hidden; hits = 0;`);
  await tap('#play-toggle');
  await until(`document.querySelector('#toast').checkVisibility() && document.querySelector('#toast').textContent.includes('소리를 내지 못했습니다')`);
  await check('연습 소리 장치 멈춤');
  await run('window.sick = false');
  await tap('#play-toggle');
  await until('hits > 2');
  await tap('#play-toggle');
  await tap('#back-to-songs');
}

async function dragLoop() {
  const title = '끌어서 반복';
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const pages = [];
    for (const n of [1, 2]) pages.push({ id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(n) });
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(20) };
    const id = crypto.randomUUID();
    const bars = Array.from({ length: 16 }, (_, i) => ({ id: crypto.randomUUID(), songId: id, pageId: pages[i >> 3].id,
      x: .1 + i % 4 * .2, y: .15 + (i % 8 >> 2) * .2, w: .2, h: .1, start: 1 + i, end: i === 15 ? 17 : null, joinsNext: true }));
    // 쪽 넘기기를 시험할 수 있도록, 각 줄은 자를 수 없는 네 마디 묶음으로 둔다.
    const lines = Array.from({ length: 4 }, (_, i) => {
      const cells = bars.slice(i * 4, i * 4 + 4).map(({ x, y, w, h }) => ({ x, y, w, h }));
      return { pageId: bars[i * 4].pageId, ...cells[0], w: .8, count: 4, cells, groups: [4] };
    });
    await repo.addAll([{ song: { id, title: '${title}', pageIds: pages.map((page) => page.id), mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, tempo: { bpm: 240, beats: 4 }, score: { lines } }, assets: [...pages, media], bars }]);
  })()`);
  await open();
  await openSong(title);
  await practiceReady();
  const bar = (i) => `#sheet [data-bar="${i}"]`;
  const picked = () => run(`[...document.querySelectorAll('.hit-bar.in')].map((n) => Number(n.dataset.bar)).sort((a, b) => a - b)`);
  const shownPage = () => run(`Number(document.querySelector('#sheet .hit-bar').dataset.bar) >> 3`);
  const pull = async (from, to, { touch = true, during, cancel } = {}) => {
    const [a, b] = [await center(bar(from)), await center(bar(to))];
    await put(touch, 'Pressed', a);
    for (let i = 1; i <= 8; i++) await put(touch, 'Moved', a.map((v, k) => v + (b[k] - v) * i / 8));
    await during?.();
    if (cancel) await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    else await put(touch, 'Released', b);
    await wait(60);
  };
  await tap('#loop-toggle');
  assert.equal(await text('#tip'), '반복할 마디를 누르거나 쭉 끄세요.');
  await check('끌어서 고르기 전');
  // 옆으로 끌어도 쪽이 넘어가지 않고, 끄는 동안 바로 칠해진다.
  await pull(0, 2, { during: async () => {
    assert.deepEqual(await picked(), [0, 1, 2]);
    await check('끌어서 고르는 중');
  } });
  assert.deepEqual(await picked(), [0, 1, 2]);
  assert.equal(await shownPage(), 0);
  // 여러 줄, 거꾸로, 마우스. 새로 끌면 앞의 것 대신 고른다.
  await pull(1, 6);
  assert.deepEqual(await picked(), [1, 2, 3, 4, 5, 6]);
  await pull(5, 2);
  assert.deepEqual(await picked(), [2, 3, 4, 5]);
  await pull(3, 0, { touch: false });
  assert.deepEqual(await picked(), [0, 1, 2, 3]);
  // 기기가 손짓을 끊으면 끌기 전으로 돌아간다.
  await pull(5, 7, { cancel: true });
  assert.deepEqual(await picked(), [0, 1, 2, 3]);
  // 눌러서 고르기는 그대로이고, 다음 쪽을 누르면 거기까지 넓어진다.
  await tap(bar(2));
  assert.deepEqual(await picked(), [2]);
  await tap(bar(5));
  assert.deepEqual(await picked(), [2, 3, 4, 5]);
  await tap('#sheet-next');
  await tap(bar(9));
  assert.equal(await text('#tip'), '3–10번 마디를 골랐습니다. 더 누르면 넓어집니다.');
  await tap('#sheet-prev');
  await pull(1, 4);
  await tap('#loop-toggle');
  assert.equal(await text('#tip'), '2–5번 마디 반복 중');
  await wait(300);
  const { a, b } = (await stored(title)).song.loop;
  near([a, b], [2, 6], 0.001);
  // 고르는 중이 아닐 때는 옆으로 밀면 쪽이 넘어간다.
  await tap('#loop-toggle');
  await pull(3, 0);
  assert.equal(await shownPage(), 1);
  await tap('#back-to-songs');
}

// 반복할수록 빨라지기: 소리는 이음매의 같은 시각에 이어지고, 저장된 빠르기는 그대로다.
async function rampLoop() {
  const title = '빨라지는 곡';
  await open();
  await run(`(async () => {
    localStorage.setItem('drum-practice.loop-options', '{"neighbors":false}');
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(4) };
    const id = crypto.randomUUID();
    const bars = Array.from({ length: 4 }, (_, i) => ({ id: crypto.randomUUID(), songId: id, pageId: page.id,
      x: .1 + i * .2, y: .45, w: .2, h: .1, start: i, end: i === 3 ? 4 : null, joinsNext: true }));
    await repo.addAll([{ song: { id, title: '${title}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: .9, prepSec: 0, weak: [{ page: 0, x: .6, y: .5 }] } }, assets: [page, media], bars }]);
  })()`);
  await open();
  await run(spySounds);
  await openSong(title);
  await practiceReady();
  const speedNow = () => run(`+document.querySelector('#speed').value`);
  const type = async (id, value) => run(`(() => { const n = document.querySelector('${id}'); n.focus(); n.value = ${value}; n.dispatchEvent(new Event('input')); n.dispatchEvent(new Event('change')); n.blur(); })()`);
  const saved = async () => (await stored(title)).song.loop.rate;
  await tap('#loop-toggle');
  assert.equal(await run(`document.querySelector('#ramp-numbers').checkVisibility()`), false);
  assert.ok(await run(`['#loop-neighbors', '#loop-ramp'].every((id) => document.querySelector(id).getBoundingClientRect().height >= 44)`));
  await tap('#loop-ramp');
  assert.deepEqual(await run(`['start', 'every', 'step'].map((key) => +document.querySelector('#ramp-' + key).value)`), [70, 4, 5]);
  await tap('#sheet [data-bar="1"]');
  await check('반복할수록 빨라지기 고르기');
  await type('#ramp-every', 2);
  await type('#ramp-step', 15);
  await run('sounds.length = 0');
  await tap('#play-toggle');
  assert.equal(await speedNow(), 70);
  await until(`document.querySelector('#speed').value === '85'`, '85%로');
  await until(`document.querySelector('#speed').value === '100'`, '100%로');
  await wait(2300);
  assert.equal(await run(`document.querySelector('#play-toggle').textContent`), '멈추기', '원래 빠르기에서 계속 돈다');
  assert.equal(await speedNow(), 100);
  const starts = await run(`sounds.filter(({ loops, on }) => loops && on).map(({ when, stopped, length }) => ({ when, stopped, length }))`);
  assert.equal(starts.length, 3);
  for (const [i, { when, stopped, length }] of starts.slice(0, 2).entries()) {
    assert.equal(stopped, starts[i + 1].when, '끝과 시작이 같은 시각');
    near([starts[i + 1].when - when], [2 * length], 0.0001);
  }
  assert.equal(await saved(), 0.9, '저장된 빠르기는 그대로');
  assert.match(await run(`localStorage.getItem('drum-practice.best')`), /"loop":100/);
  await tap('#play-toggle');
  assert.equal(await text('#tip'), '2번 마디 반복 중 · 2번마다 15% 빠르게');
  await check('반복할수록 빨라지기 멈춤');
  // 다 오른 뒤에는 처음부터, 직접 바꾸면 거기서부터. 어느 쪽도 저장하지 않는다.
  await tap('#play-toggle');
  assert.equal(await speedNow(), 70);
  await tap('#faster');
  assert.equal(await speedNow(), 80);
  await until(`document.querySelector('#speed').value === '95'`, '80%에서 95%로');
  // 빨라지며 반복하는 중에도 [원본]은 원래 빠르기로 간다.
  await tap('.speed:has(#speed) .original');
  assert.equal(await speedNow(), 100);
  await wait(2300);
  assert.equal(await speedNow(), 100);
  assert.equal(await saved(), 0.9, '원본을 눌러도 저장된 빠르기는 그대로');
  await tap('#play-toggle');
  assert.equal(await saved(), 0.9);
  // 메트로놈만, 함께
  const beat = 0.25;
  for (const mode of ['click', 'mixed']) {
    await chooseClick(mode);
    await tap('#close-click');
    await tap('#loop-toggle');
    assert.equal(await speedNow(), 90, '반복을 끄면 평소 빠르기');
    await tap('#loop-toggle');
    await tap('#sheet [data-bar="1"]');
    await run('sounds.length = 0');
    await tap('#play-toggle');
    await until(`document.querySelector('#speed').value === '100'`, mode);
    await wait(1200);
    await tap('#play-toggle');
    const hits = await run(`sounds.filter(({ short, on, when, context }) => short && on && when <= context.currentTime).map(({ when }) => when).sort((a, b) => a - b)`);
    let at = hits[0];
    for (const [i, time] of hits.entries()) {
      near([time], [at], 0.002);
      at += beat / [0.7, 0.85, 1][Math.min(2, Math.floor(i / 8))];
    }
    assert.ok(hits.length >= 18, String(hits.length));
  }
  // [함께]로 다음 빠르기가 예약된 뒤 자리를 옮기거나 쉼을 바꿔도 박은 새 소리의 시각에 맞는다.
  await wait(300);
  await tap('#loop-toggle');
  await tap('#loop-toggle');
  await tap('#sheet [data-bar="1"]');
  await run('sounds.length = 0');
  await tap('#play-toggle');
  await until(`sounds.filter(({ loops, on }) => loops && on).length >= 2`, '예약');
  await wait(600);
  await run(`(() => { const s = document.querySelector('#scrub'); s.value = 1.5; s.dispatchEvent(new Event('input')); })()`);
  await until(`document.querySelector('#speed').value === '85'`, '옮긴 뒤 85%로');
  await run(`(() => { const s = document.querySelector('#scrub'); s.value = 1.25; s.dispatchEvent(new Event('input')); })()`);
  await until(`document.querySelector('#speed').value === '100'`, '옮긴 뒤 100%로');
  await wait(1500);
  await tap('#play-toggle');
  const all = await run(`sounds.filter(({ on, when, context }) => on && when <= context.currentTime).map(({ when, loops, short, length }) => ({ when, loops, short, length }))`);
  const last = all.filter(({ loops }) => loops).sort((a, b) => a.when - b.when).at(-1);
  const after = all.filter(({ short, when }) => short && when >= last.when - 0.002).map(({ when }) => when).sort((a, b) => a - b);
  near([last.length], [1], 0.001);
  assert.ok(after.length >= 5, String(after.length));
  after.forEach((time, i) => near([time], [last.when + i * beat], 0.002));
  // 켠 채로 약한 부분을 쳐도 빨라지지 않고, 다시 열면 시작 빠르기부터다.
  await tap('#back-to-songs');
  await openSong(title);
  await practiceReady();
  assert.equal(await speedNow(), 70);
  assert.equal(await saved(), 0.9);
  await tap('#weak-only');
  assert.equal(await speedNow(), 90, '약한 부분은 평소 빠르기');
  await tap('#weak-only');
  assert.equal(await speedNow(), 70, '악보로 돌아오면 시작 빠르기');
  assert.equal(await saved(), 0.9);
  await run(`localStorage.removeItem('drum-practice.loop-options')`);
  await tap('#back-to-songs');
}

async function practiceTools() {
  const title = '연습 도구 곡';
  await open();
  const settings = await run(`Object.fromEntries(['click', 'delay', 'loop-options'].map((key) => {
    const name = 'drum-practice.' + key;
    const value = localStorage.getItem(name);
    localStorage.removeItem(name);
    return [name, value];
  }))`);
  const id = await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(4) };
    const id = crypto.randomUUID();
    const bars = Array.from({ length: 4 }, (_, i) => ({ id: crypto.randomUUID(), songId: id, pageId: page.id,
      x: .1 + i * .2, y: .45, w: .2, h: .1, start: i, end: i === 3 ? 4 : null, joinsNext: true }));
    await repo.addAll([{ song: { id, title: '${title}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, tempo: { bpm: 240, beats: 4 } }, assets: [page, media], bars }]);
    return id;
  })()`);
  await open();
  await openSong(title);
  await practiceReady();
  const bar = (i) => `#sheet [data-bar="${i}"]`;
  const visible = (selector) => run(`document.querySelector('${selector}').checkVisibility()`);
  const scrollTo = (selector) => run(`document.querySelector('${selector}').scrollIntoView({ block: 'nearest' })`);
  const tapInDialog = async (selector) => { await scrollTo(selector); await tap(selector); };
  const toggle = '#loop-toggle';
  const playing = `document.querySelector('#play-toggle').textContent === '멈추기'`;
  const scrubAt = `document.querySelector('#scrub').valueAsNumber`;
  const musicAt = `document.querySelector('#video').currentTime`;
  const nowBar = `document.querySelector('#sheet .hit-bar.now')?.dataset.bar`;
  const best = () => run(`JSON.parse(localStorage.getItem('drum-practice.best') ?? '{}')['${id}']`);
  const speed = (bpm) => run(`(() => {
    const input = document.querySelector('#speed');
    input.focus();
    input.value = ${bpm};
    input.dispatchEvent(new Event('input'));
    input.blur();
  })()`);
  const seek = (sec) => run(`(() => {
    const scrub = document.querySelector('#scrub');
    scrub.value = ${sec};
    scrub.dispatchEvent(new Event('input'));
  })()`);

  assert.equal(await visible('#loop-options'), false);
  for (const [index, a, b] of [[1, 0, 3], [0, 0, 2], [3, 2, 4]]) {
    await tap(toggle);
    assert.equal(await visible('#loop-options'), true);
    if (index === 1) await tap('#loop-neighbors');
    await tap(bar(index));
    assert.equal(await text('#tip'), `${index + 1}번 마디를 골랐습니다. ${a + 1}–${b}번 마디를 반복합니다.`);
    if (index === 1) await check('앞뒤 한 마디 함께');
    await tap(toggle);
    assert.equal(await visible('#loop-options'), false);
    const { song } = await stored(title);
    near([song.loop.a, song.loop.b], [a, b]);
    await tap(toggle);
  }
  assert.equal(await run("document.querySelector('#weak-only').disabled"), true);
  assert.equal(await visible('#loop-options'), false);
  await tap('#back-to-songs');
  await tap('#open-click');
  await tapInDialog('#click-rest');
  assert.deepEqual(await run(`['#click-rest-on', '#click-rest-off'].map((id) => +document.querySelector(id).value)`), [2, 2]);
  await tap('#close-click');

  await openSong(title);
  await practiceReady();
  await tap(toggle);
  assert.equal(await run(`document.querySelector('#loop-neighbors').checked`), true);
  await tap('#loop-neighbors');
  await tap(bar(1));
  assert.equal(await text('#tip'), '2번 마디를 골랐습니다. 더 누르면 넓어집니다.');
  await tap(toggle);
  await speed(192);
  await run(spySounds);
  await chooseClick('click');
  assert.equal(await run(`document.querySelector('#click-rest').checked`), true, '시작 화면과 같은 쉼 설정');
  await tapInDialog('#click-split [data-split="2"]');
  await tap('#close-click');
  await run('sounds.length = 0');
  await tap('#play-toggle');
  assert.equal(await visible('#loop-options'), false);
  const heard = `sounds.filter(({ short, on, when, context }) => short && on && when <= context.currentTime)`;
  await until(`${heard}.length >= 17`, '두 마디 치고 두 마디 쉰 뒤 다시 친다');
  const times = await run(`${heard}.slice(0, 17).map(({ when }) => when)`);
  const gap = 30 / 192;
  near(times.map((time) => time - times[0]), [...Array.from({ length: 16 }, (_, i) => i * gap), 32 * gap], 0.002);
  assert.deepEqual(await best(), { loop: 80 });
  await tap('#click-toggle');
  await scrollTo('#click-rest-on');
  await dragNumber('.num-unit:has(#click-rest-on)', [8]);
  assert.equal(await run(`+document.querySelector('#click-rest-on').value`), 3);
  await typeCount('#click-rest-off', 12);
  assert.equal(await run(`+document.querySelector('#click-rest-off').value`), 8);
  await tapTwice('#click-rest-off');
  assert.equal(await run(`+document.querySelector('#click-rest-off').value`), 2);
  assert.equal(await run(playing), true, '쉬는 마디 수를 바꿔도 계속 재생한다');
  await check('빠졌다 들어오기');
  await tapInDialog('#click-rest');
  await tap('#close-click');
  await tap('#play-toggle');

  // 바퀴 도중 막대를 옮기면 다음 바퀴가 시작돼도 그 앞 바퀴의 빠르기는 기록하지 않는다.
  await speed(240);
  await tap('#play-toggle');
  await seek(1.5);
  await until(`${scrubAt} >= 1.5`);
  await until(`${scrubAt} < 1.3`, '옮긴 자리에서 바퀴 끝까지 재생');
  await tap('#play-toggle');
  assert.deepEqual(await best(), { loop: 80 });
  await tap(toggle);

  await chooseClick('music');
  assert.equal(await visible('#click-rest'), false);
  assert.ok(await run(`document.querySelector('#click-delay').getBoundingClientRect().height >= 44`));
  await tapInDialog('#click-delay');
  await typeCount('#click-delay-ms', 500);
  await check('소리 늦음 맞추기');
  await tap('#close-click');
  await seek(0);
  await tap('#play-toggle');
  await tap('#click-toggle');
  await tapInDialog('#click-delay-ms');
  await until(`${musicAt} > 1.02`);
  assert.equal(await run(nowBar), '0', '음악이 다음 마디에 들어가도 화면은 한 박 늦게 간다');
  await until(`${nowBar} === '1'`);
  const changedAt = await run(musicAt);
  assert.ok(changedAt >= 1.43 && changedAt < 1.72, changedAt);
  await until(`${musicAt} > 2.02`);
  assert.deepEqual(await run(`(() => {
    const before = ${nowBar};
    document.querySelector('#click-delay').click();
    return [before, ${nowBar}];
  })()`), ['1', '2'], '끄면 바로 지금 마디를 보인다');
  await tapInDialog('#click-delay');
  await tap('#close-click');
  await tap('#play-toggle');
  const stopped = await run(musicAt);
  near([await run(scrubAt)], [stopped], 0.04);
  await wait(550);
  near([await run(scrubAt), await run(musicAt)], [stopped, stopped], 0.04);

  // 전곡은 중간에 멈췄다 이어도 완료되며, 재생한 빠르기 중 가장 느린 값으로 남는다.
  await seek(0);
  await speed(192);
  await tap('#play-toggle');
  await until(`${musicAt} > 0.6`);
  await tap('#play-toggle');
  await speed(240);
  await tap('#play-toggle');
  await until(`!(${playing})`, '전곡 재생이 끝났다');
  assert.deepEqual(await best(), { loop: 80, whole: 80 });
  assert.equal(await text('#practice-best'), '전곡 80% · 반복 80%');
  await tap('#back-to-songs');
  assert.equal(await run(`[...document.querySelectorAll('.song')].find((button) => button.textContent.includes('${title}')).querySelector('.best').textContent`),
    '전곡 80% · 반복 80%');
  await check('연습 기록');
  await run(`for (const [key, value] of Object.entries(${JSON.stringify(settings)})) {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }`);
  await open();
}

async function homeMetronome() {
  await open();
  await run(spySounds);
  await run(`localStorage.removeItem('drum-practice.click')`);
  await open();
  await run(spySounds);
  await check('시작 화면 메트로놈 버튼');
  await tap('#open-click');
  assert.equal(await run(`document.querySelectorAll('#click-sounds button').length`), 2);
  assert.equal(await run(`document.querySelector('#click-practice').checkVisibility()`), false);
  await check('메트로놈');
  assert.deepEqual(await run(`(() => {
    const { left, right } = document.querySelector('#click-start').getBoundingClientRect();
    return [...document.querySelectorAll('#click-home :is(button, .num-unit)')].filter((n) => {
      const box = n.getBoundingClientRect();
      return box.left < left - 1 || box.right > right + 1 || (n.matches('button') && Math.min(box.width, box.height) < 44) || n.scrollWidth > n.clientWidth + 1;
    }).map((n) => n.id || n.className);
  })()`), [], '버튼이 창 줄을 벗어나지 않는다');
  await checkNum('#click-bpm');
  await run(`document.querySelector('#click-sounds button:nth-child(2)').scrollIntoView({ block: 'center' })`);
  await tap('#click-sounds button:nth-child(2)');
  await run(`document.querySelector('#click-body').scrollTop = 0`);
  await until(`sounds.filter((s) => s.short && s.on).length === 1`, '고른 소리를 한 번 들려준다');
  // [최대]는 설정에 남고, 다시 끄면 원래대로다.
  for (const max of [true, false]) {
    await run(`document.querySelector('#click-max').scrollIntoView({ block: 'center' })`);
    await tap('#click-max');
    assert.equal(await run(`JSON.parse(localStorage.getItem('drum-practice.click')).max`), max);
  }
  await run(`document.querySelector('#click-body').scrollTop = 0`);
  await run(`sounds.length = 0`);
  // 한 번 누르면 10단위, 꾹 누르면 계속, 끌면 1씩, 두 번 누르면 100, 짧게 누르면 적기
  await tap('#click-faster');
  assert.equal(await bpmNow(), 110);
  await tap('#click-slower');
  assert.equal(await bpmNow(), 100);
  await holdButton('#click-faster');
  const held = await bpmNow();
  assert.ok(held >= 120 && held <= 160 && held % 10 === 0, `꾹 누르기 ${held}`);
  await wait(400);
  assert.equal(await bpmNow(), held, '떼면 멈춘다');
  for (const [touch, dx, by] of [[false, 41, 5], [false, -57, -7], [true, 25, 3], [true, -81, -10]]) {
    const from = await bpmNow();
    await dragNumber('#click-bpm', [dx / 2, dx], { touch });
    assert.equal(await bpmNow(), from + by, `끌기 ${touch} ${dx}`);
  }
  for (const touch of [false, true]) {
    await typeCount('#click-bpm', 103);
    await tap('#click-faster');
    assert.equal(await bpmNow(), 110);
    await typeCount('#click-bpm', 103);
    await tap('#click-slower');
    assert.equal(await bpmNow(), 100);
    await typeCount('#click-bpm', 137);
    // 숫자 옆 글자를 눌러도, 적는 중이어도 같다.
    await tapTwice('#click-tempo .num-unit span', touch);
    assert.equal(await bpmNow(), 100);
    await typeCount('#click-bpm', 137);
    await tap('#click-bpm');
    assert.equal(await run('document.activeElement.id'), 'click-bpm');
    await wait(400);
    await tapTwice('#click-bpm', touch);
    assert.equal(await bpmNow(), 100);
    await tap('#click-beats-more');
    await tap('#click-beats-more');
    assert.equal(await text('#click-beats'), '6박');
    await tapTwice('#click-beats', touch);
    assert.equal(await text('#click-beats'), '4박');
  }
  await checkKeys('#click-bpm', '#click-bpm');
  // 천천히 두 번 누르거나, 눌렀다 끌면 되돌리지 않는다.
  await typeCount('#click-bpm', 137);
  for (let i = 0; i < 2; i++) {
    await tap('#click-bpm');
    await wait(400);
  }
  assert.deepEqual([await bpmNow(), await run('document.activeElement.id')], [137, 'click-bpm']);
  await run('document.activeElement.blur()');
  for (let i = 0; i < 2; i++) await dragNumber('#click-bpm', [16, 0]);
  assert.equal(await bpmNow(), 137);
  await tap('#click-bpm');
  assert.equal(await run('document.activeElement.id'), 'click-bpm');
  await typeCount('#click-bpm', 395);
  await tap('#click-faster');
  assert.equal(await bpmNow(), 400);
  // Safari처럼 버튼이 초점을 가져가지 않아도 적던 숫자부터 더한다.
  await tap('#click-bpm');
  await run(`document.querySelector('#click-bpm').select()`);
  await send('Input.insertText', { text: '150' });
  await run(`document.querySelector('#click-faster').dispatchEvent(new PointerEvent('pointerdown', { button: 0, isPrimary: true }))`);
  await run(`(() => { const n = document.querySelector('#click-faster'); n.dispatchEvent(new PointerEvent('pointerup')); n.dispatchEvent(new MouseEvent('click', { detail: 1 })); })()`);
  assert.equal(await bpmNow(), 160);
  await typeCount('#click-bpm', 241);
  await tap('#click-beats-less');
  assert.equal(await run(`document.querySelectorAll('#click-dots i').length`), 3);
  await run(`(() => {
    window.lit = []; sounds.length = 0;
    new MutationObserver(() => {
      const at = [...document.querySelectorAll('#click-dots i')].findIndex((dot) => dot.matches('.on'));
      if (at >= 0 && lit.at(-1) !== at) lit.push(at);
    }).observe(document.querySelector('#click-dots'), { subtree: true, attributes: true });
  })()`);
  await run(`document.querySelector('#click-start').scrollIntoView({ block: 'center' })`);
  await tap('#click-start');
  assert.equal(await text('#click-start'), '멈추기');
  await until('lit.length >= 7');
  await check('메트로놈 재생');
  assert.deepEqual(await run('lit.slice(0, 7)'), [0, 1, 2, 0, 1, 2, 0]);
  const gaps = await run(`sounds.filter(({ on }) => on).map(({ when }) => when).map((when, i, all) => all[i + 1] - when).slice(0, -1)`);
  assert.ok(gaps.every((gap) => Math.abs(gap - 60 / 241) < 1e-6), gaps.join());
  // 음표를 쪼개도 점은 박마다만 켜지고, 크기는 켜 둔 채 바꾼다.
  await run(`document.querySelector('#click-split').scrollIntoView({ block: 'center' })`);
  await tap('#click-split [data-split="3"]');
  await wait(400);
  await run('lit.length = sounds.length = 0');
  await wait(1200);
  const third = await run(`sounds.filter(({ on }) => on).map(({ when }) => when).map((when, i, all) => all[i + 1] - when).slice(0, -1)`);
  assert.ok(third.length >= 8 && third.every((gap) => Math.abs(gap - 20 / 241) < 1e-6), third.join());
  assert.ok(await run('lit.length') <= 6);
  assert.equal(await accented(), true);
  await run(`document.querySelector('#click-accent').scrollIntoView({ block: 'center' })`);
  await tap('#click-accent');
  assert.equal(await accented(), false);
  assert.equal(await text('#click-start'), '멈추기');
  await check('메트로놈 음표와 크기');
  await closeBackdrop('#click-dialog');
  await until(`!document.querySelector('#click-dots .on')`);
  const heard = await run('sounds.length');
  await wait(500);
  assert.equal(await run('sounds.length'), heard, '닫으면 멈춘다');
  await open();
  await tap('#open-click');
  assert.deepEqual(await run(`[document.querySelector('#click-bpm').value, document.querySelector('#click-beats').textContent,
    document.querySelector('#click-sounds [aria-pressed="true"]').dataset.sound,
    document.querySelector('#click-split [aria-pressed="true"]').textContent]`), ['241', '3박', 'cowbell', '3셋잇단']);
  assert.equal(await accented(), false, '강조 설정을 기억한다');
  await run(`document.querySelector('#click-split').scrollIntoView({ block: 'center' })`);
  await tap('#click-split [data-split="1"]');
  await run(`document.querySelector('[data-sound="woodblock"]').scrollIntoView({ block: 'center' })`);
  await tap('[data-sound="woodblock"]');
  await tap('#close-click');
}

// [시작]은 손이 닿는 순간 움직이고, 한 번 누르면 한 번만 바뀐다.
async function pressStart() {
  const saved = await run(`localStorage.getItem('drum-practice.click')`); // 뒤 시험이 이어 쓰는 설정
  // 지운 소리가 저장돼 있던 기기는 우드블록으로 바로 난다.
  await run(`localStorage.setItem('drum-practice.click', JSON.stringify({ sound: 'metronome' }))`);
  await open();
  await run(spySounds);
  await tap('#open-click');
  assert.equal(await run(`document.querySelector('#click-sounds [aria-pressed="true"]').dataset.sound`), 'woodblock');
  await run(`document.querySelector('#click-start').scrollIntoView({ block: 'center' })`);
  await wait(400); // 창을 여는 누름에 소리 장치가 켜진다.
  const label = () => text('#click-start');
  const point = await center('#click-start');
  for (const touch of [false, true]) {
    // 누르고만 있어도 시작하고, 떼도 다시 바뀌지 않는다.
    await run('sounds.length = 0');
    await put(touch, 'Pressed', point);
    await wait(150);
    assert.equal(await label(), '멈추기', '누르자마자 시작한다');
    assert.ok(await run(`sounds.some(({ on, short }) => on && short)`), '누르자마자 소리를 낸다');
    await wait(700);
    await put(touch, 'Released', point);
    await wait(80);
    assert.equal(await label(), '멈추기');
    await put(touch, 'Pressed', point);
    await put(touch, 'Released', point);
    await wait(80);
    assert.equal(await label(), '시작', '다시 누르면 한 번만 멈춘다');
  }
  // 밖으로 끌어 떼도 다음 누름과 키보드가 그대로 된다.
  await put(false, 'Pressed', point);
  await put(false, 'Released', [point[0], 2]);
  await wait(80);
  assert.equal(await label(), '멈추기');
  await run(`document.querySelector('#click-start').focus()`);
  for (const [key, code, typed, expected] of [['Enter', 13, '\r', '시작'], [' ', 32, ' ', '멈추기'], ['Enter', 13, '\r', '시작']]) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code, text: typed });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code });
    await wait(80);
    assert.equal(await label(), expected, `키보드 ${key}`);
  }
  // 적던 BPM은 시작하기 전에 반영한다.
  await run(`(() => { const input = document.querySelector('#click-bpm'); input.focus(); input.select(); sounds.length = 0; })()`);
  await send('Input.insertText', { text: '150' });
  await tap('#click-start');
  await until(`sounds.filter(({ on }) => on).length > 2`);
  const gaps = await run(`sounds.filter(({ on }) => on).map(({ when }) => when).map((when, i, all) => all[i + 1] - when).slice(0, -1)`);
  assert.ok(gaps.every((gap) => Math.abs(gap - 0.4) < 1e-6), gaps.join());
  await tap('#click-start');
  // 화면을 나갔다 와서 장치가 꺼져 있으면, 떼는 순간 켜서 한 번만 시작한다.
  await run(`(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.hidden; })()`);
  await tap('#click-start');
  await wait(300);
  assert.equal(await label(), '멈추기');
  await tap('#click-start');
  assert.equal(await label(), '시작');
  // iOS처럼 손을 뗀 뒤에만 화면 켜짐을 허락해도 잠금을 얻는다.
  await run(`(() => {
    window.locks = 0;
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: () => window.event?.type === 'pointerdown'
      ? Promise.reject(new DOMException('시험', 'NotAllowedError'))
      : Promise.resolve({ release: async () => { locks--; } }).then((lock) => { locks++; return lock; }) } });
  })()`);
  await tap('#click-start');
  await until('locks === 1', '재생 중에는 화면 켜짐 잠금');
  await tap('#click-start');
  await until('locks === 0', '멈추면 잠금을 푼다');
  await tap('#close-click');
  await run(`((saved) => saved === null ? localStorage.removeItem('drum-practice.click') : localStorage.setItem('drum-practice.click', saved))(${JSON.stringify(saved)})`);
}

// 창을 끌어내려 닫기. 시작 화면 메트로놈과 연결 창에서 본다.
async function sheets() {
  const id = '#click-dialog';
  await open();
  await run(spySounds);
  const closed = () => until(`!document.querySelector('dialog[open]')`, '창이 닫힘');
  for (const touch of [false, true]) {
    await tap('#open-click');
    assert.equal(await run(`document.activeElement.matches('.ask-close')`), false, '✕에 초점 테두리가 저절로 보이지 않는다');
    await run(`document.querySelector('#click-start').scrollIntoView({ block: 'center' })`);
    await tap('#click-start');
    // 손가락을 그대로 따라 내려가고 바탕이 옅어지며, 짧으면 되돌아온다.
    await pullDown(id, 70, { touch, during: async () => {
      const { y, dim, state } = await sheetNow(id);
      assert.deepEqual([y, state], [70, 'held']);
      assert.ok(dim > 0.7 && dim < 1, String(dim));
      if (touch && shots) await writeFile(path.join(shots, `${view}-창 끄는 중.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    } });
    await settled();
    assert.deepEqual(await sheetNow(id), still);
    // 위로는 조금만 버틴다.
    await pullDown(id, -60, { touch, during: async () => assert.equal((await sheetNow(id)).y, -10) });
    await settled();
    assert.deepEqual(await sheetNow(id), still);
    // 본문과 ✕에서 시작한 끌기는 창을 움직이지 않는다.
    for (const from of ['#click-tempo', '#close-click']) {
      if (from === '#click-tempo') await run(`document.querySelector('#click-body').scrollTop = 0`);
      await pullDown(id, 220, { touch, from: from === '#click-tempo' ? '#click-dots' : from, during: async () => assert.deepEqual(await sheetNow(id), still) });
      await wait(60);
      assert.deepEqual(await sheetNow(id), still);
    }
    assert.equal(await text('#click-start'), '멈추기');
    // 길게 끌면 닫히고 소리도 멈춘다.
    await pullDown(id, 240, { touch });
    await closed();
    await until(`document.querySelector('#click-start').textContent === '시작'`); // close 이벤트는 다음 프레임에 온다.
    const heard = await run('sounds.length');
    await wait(400);
    assert.equal(await run('sounds.length'), heard, '끌어 닫으면 소리가 멈춘다');
    // 짧아도 빠르게 튕기면 닫힌다. 다시 열면 제자리다.
    await tap('#open-click');
    await settled();
    assert.deepEqual(await sheetNow(id), still);
    await pullDown(id, 90, { touch, rest: 0 });
    await closed();
  }
  // 손가락을 빼앗기면 되돌아오고, 끄는 중에 창이 닫혀도 다음에 제자리로 열린다.
  await tap('#open-click');
  const [x, y] = await center(`${id} h2`);
  await put(true, 'Pressed', [x, y]);
  await put(true, 'Moved', [x, y + 250]);
  await wait(150);
  await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await settled();
  assert.deepEqual(await sheetNow(id), still);
  await pullDown(id, 200, { during: () => run(`document.querySelector('${id}').close()`) });
  await tap('#open-click');
  await settled();
  assert.deepEqual(await sheetNow(id), still);
  // Esc도 내려가며 닫힌다. 내려가는 동안 다시 눌러도 한 번만 닫힌다.
  await run(`(() => { window.closes = 0; document.querySelector('${id}').addEventListener('close', () => closes++); })()`);
  const esc = async () => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  };
  await esc();
  assert.equal((await sheetNow(id)).state, 'leaving');
  await esc();
  await closed();
  await wait(300);
  assert.equal(await run('closes'), 1);
  // 올라오는 중에도 누를 수 있다.
  const point = await run(`(async () => {
    document.querySelector('#open-click').click();
    await new Promise(requestAnimationFrame);
    for (const motion of document.querySelector('${id}').getAnimations()) { motion.pause(); motion.currentTime = 40; }
    const { left, top, width, height } = document.querySelector('#click-faster').getBoundingClientRect();
    return [left + width / 2, top + height / 2];
  })()`);
  assert.ok((await sheetNow(id)).y > 5);
  const from = await bpmNow();
  await pressAt(point);
  assert.equal(await bpmNow(), Math.floor(from / 10) * 10 + 10);
  await run(`for (const motion of document.querySelector('${id}').getAnimations()) motion.finish()`);
  await tapTwice('#click-bpm');
  await tap('#close-click');
  // 닫히는 중에 다시 열면 열린 채로 남는다.
  await tap('#open-connect');
  // 기기가 바쁘면 close 이벤트(다음 프레임)보다 닫기 타이머가 먼저 온다.
  await run(`(() => {
    const { setTimeout } = window;
    window.setTimeout = (work) => setTimeout(work);
    document.querySelector('#close-connect').click();
    document.querySelector('#open-connect').click();
    window.setTimeout = setTimeout;
  })()`);
  await wait(300);
  await settled();
  assert.deepEqual(await sheetNow('#connect-dialog'), still);
  await tap('#close-connect');
  // 모션을 줄이면 바로 열리고 닫힌다. 손가락은 그대로 따라간다.
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.deepEqual(await run(`(() => {
    const dialog = document.querySelector('${id}');
    document.querySelector('#open-click').click();
    const moving = dialog.getAnimations().length;
    document.querySelector('#close-click').click();
    return [moving, dialog.open];
  })()`), [0, false]);
  await tap('#open-click');
  await pullDown(id, 70, { touch: true, during: async () => assert.equal((await sheetNow(id)).y, 70) });
  await wait(30);
  assert.deepEqual(await sheetNow(id), still);
  await pullDown(id, 240, { touch: true });
  await closed();
  await send('Emulation.setEmulatedMedia', { features: [] });
}

async function seedClickSong(title, length = 7, loop = {}) {
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(2) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(${length}) };
    const id = crypto.randomUUID();
    const bars = Array.from({ length: 5 }, (_, i) => ({
      id: crypto.randomUUID(), songId: id, pageId: page.id, x: 0.06 + (i % 4) * 0.22, y: i < 4 ? 0.3 : 0.62, w: 0.22, h: 0.11,
      start: 1 + i, end: null, joinsNext: true,
    }));
    await repo.addAll([{ song: { id, title: ${JSON.stringify(title)}, pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0, ...${JSON.stringify(loop)} }, tempo: { bpm: 240, beats: 4 } }, assets: [page, media], bars }]);
  })()`);
}

async function seedShineTiming(title, starts, weak = []) {
  return run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(8, false) };
    const id = crypto.randomUUID();
    const bars = ${JSON.stringify(starts)}.map((start, i) => ({ id: crypto.randomUUID(), songId: id, pageId: page.id,
      x: .06 + i * .22, y: .42, w: .22, h: .13, start, end: null, joinsNext: true }));
    const weak = ${JSON.stringify(weak)}.map((i) => ({ page: 0, x: bars[i].x + .1, y: .48 }));
    await repo.addAll([{ song: { id, title: ${JSON.stringify(title)}, pageIds: [page.id], mediaId: media.id,
      tempo: { bpm: 116, beats: 4 }, loop: { a: null, b: null, rate: 1, prepSec: 0, weak } }, assets: [page, media], bars }]);
    return id;
  })()`);
}

async function masterVolume() {
  const title = '전체 음량 곡';
  const key = 'drum-practice.master-volume';
  const clickKey = 'drum-practice.click';
  const previous = await run(`[${JSON.stringify(key)}, ${JSON.stringify(clickKey)}].map((key) => localStorage.getItem(key))`);
  const keys = JSON.stringify([key, clickKey]);
  const media = "document.querySelector('#video')";
  const nativePlaying = `!${media}.paused && ${media}.readyState >= 2`;
  const value = () => run(`document.querySelector('#master-volume').valueAsNumber`);
  const setVolume = (value) => run(`(() => {
    const input = document.querySelector('#master-volume');
    input.value = ${value};
    for (const type of ['input', 'change']) input.dispatchEvent(new Event(type));
  })()`);
  const installSpies = async () => {
    await run(spySounds);
    await run(`(() => {
      window.mediaRoutes = [];
      const source = AudioContext.prototype.createMediaElementSource;
      AudioContext.prototype.createMediaElementSource = function (element) {
        const node = source.call(this, element);
        mediaRoutes.push(node);
        return node;
      };
    })()`);
  };
  const watchMix = async (kinds, volumes) => {
    for (const kind of kinds) await until(`sounds.some(({ on, short }) => on && short === ${kind})`);
    near(await run(`${JSON.stringify(kinds)}.map((kind) => {
      const { out, master } = sounds.findLast(({ on, short }) => on && short === kind);
      return out.gain.value * master.gain.value;
    })`), volumes, 0.01);
  };
  const playingFull = () => until(`document.querySelector('#practice').matches('.playing-full')`);
  try {
    await seedClickSong(title, 16);
    await run(`localStorage.removeItem('${key}'); localStorage.setItem('${clickKey}', '{"lead":false}')`);
    await open();
    await installSpies();
    await openSong(title);
    await practiceReady();
    const saved = await stored(title);
    await run(`window.nativeVideo = ${media}`);
    await tap('#click-toggle');
    assert.equal(await value(), 100);
    await check('연습 전체 음량');
    await tap('#close-click');
    await at(2);
    await tap('#play-toggle');
    await playingFull();
    await until(nativePlaying);
    assert.equal(await run(`${media} === nativeVideo && !mediaRoutes.length`), true);
    const score = await positions('#sheet');

    await tap('#click-toggle');
    const time = await mediaTime();
    const point = await center('#master-volume');
    await put(true, 'Pressed', point);
    await put(true, 'Released', point);
    await until(`document.querySelector('#master-volume').valueAsNumber < 100`);
    const quiet = await value();
    assert.ok(Math.abs(quiet - 50) <= 2);
    await until(`${nativePlaying} && ${media} !== nativeVideo && nativeVideo.paused`);
    assert.equal(await run(`mediaRoutes.length === 1 && mediaRoutes[0].mediaElement === ${media}`), true);
    near([await run('mediaRoutes[0].to.gain.value')], [quiet / 100], 0.01);
    assert.ok(await mediaTime() >= time, '곡이 같은 자리에서 계속된다');
    await setVolume(0);
    await until('mediaRoutes[0].to.gain.value < .001');
    await setVolume(100);
    await until(`${nativePlaying} && ${media} === nativeVideo`);
    assert.equal(await run('mediaRoutes.length'), 1);
    await setVolume(40);
    await until(`${nativePlaying} && ${media} === mediaRoutes[0].mediaElement`);
    await tap('#close-click');
    assert.deepEqual(await positions('#sheet'), score);
    await tap('#play-toggle');
    assert.deepEqual(await stored(title), saved);

    await open();
    await installSpies();
    await run(`(() => {
      const proto = OfflineAudioContext.prototype;
      const decode = proto.decodeAudioData;
      proto.decodeAudioData = async function (data) {
        if (data.byteLength === 44 + 16 * 8000) {
          proto.decodeAudioData = decode;
          await new Promise((resolve) => { window.releaseLoopDecode = resolve; });
        }
        return decode.call(this, data);
      };
    })()`);
    await openSong(title);
    await practiceReady();
    await run(`window.nativeVideo = ${media}`);
    await tap('#click-toggle');
    assert.equal(await value(), 40);
    await tap('#close-click');
    await tap('#loop-toggle');
    await tap('#sheet [data-bar="1"]');
    assert.equal(await text('#tip'), '2번 마디를 골랐습니다. 더 누르면 넓어집니다.');
    await tap('#loop-toggle'); // 선택 완료
    assert.match(await text('#tip'), /^2번 마디 반복 중/);
    await until('typeof window.releaseLoopDecode === "function"');
    await tap('#play-toggle');
    await playingFull();
    await run('releaseLoopDecode()');
    await watchMix([false], [0.4]);
    await until('sounds.some(({ loops }) => loops)');
    assert.equal(await run(`(() => {
      window.loopSound = sounds.find(({ loops }) => loops);
      const { master, context } = loopSound;
      const connected = master.to === context.destination;
      window.loopMeter = context.createAnalyser();
      master.connect(loopMeter);
      return connected;
    })()`), true);
    await until(`(() => {
      const { context, when, length } = loopSound;
      if (context.currentTime < when + 2 * length) return false;
      const samples = new Float32Array(loopMeter.fftSize);
      loopMeter.getFloatTimeDomainData(samples);
      return samples.some((sample) => Math.abs(sample) > 0.002);
    })()`, '두 바퀴 뒤에도 전체 음량을 거쳐 소리가 난다');
    assert.equal(await run(`${media} === nativeVideo && nativeVideo.paused && loopSound.stopped === undefined`), true);
    assert.equal(await run('mediaRoutes.length'), 0, '틈 없는 반복은 자체 소리 장치를 쓴다');
    await run('loopSound.master.disconnect(loopMeter)');
    await tap('#play-toggle');
    await chooseClick('mixed');
    await tap('#close-click');
    await run('sounds.length = 0');
    await tap('#play-toggle');
    await watchMix([false, true], [0.2, 0.2]);
    await tap('#play-toggle');
    await chooseClick('click');
    await tap('#close-click');
    await run('sounds.length = 0');
    await tap('#play-toggle');
    await watchMix([true], [0.4]);
    await tap('#play-toggle');

    await run(`localStorage.setItem('${clickKey}', '{"lead":true}')`);
    await open();
    await installSpies();
    await openSong(title);
    await practiceReady();
    assert.equal(await text('#loop-toggle'), '반복 끄기');
    await tap('#loop-toggle');
    await scrubTo(2);
    await tap('#play-toggle');
    await watchMix([true], [0.4]); // 들어가기 전 한 마디
    await until(`${nativePlaying} && mediaRoutes.length === 1`);
    await tap('#play-toggle');
    await tap('#back-to-songs');
    await tap('#open-drill');
    await tap('#side [data-side="pad"]');
    await tap('#drill-pad-items li:first-child button');
    await run('sounds.length = 0');
    await tap('#drill-listen');
    await watchMix([false, true], [0.2, 0.2]);
    assert.equal(await run('sounds.some(({ loops }) => loops)'), true);
    await tap('#open-click');
    assert.equal(await text('#drill-listen'), '재생');
    assert.equal(await run(`sounds.find(({ loops }) => loops).stopped !== undefined &&
      sounds.filter(({ short, stopped }) => short && stopped !== undefined).length > 0`), true, '메트로놈 창을 열면 드릴과 예약한 박을 멈춘다');
    assert.equal(await value(), 40);
    await setVolume(25);
    await until('Math.abs(sounds.find(({ loops }) => loops).master.gain.value - .25) < .01');
    await run('sounds.length = 0');
    await run(`document.querySelector('[data-sound="cowbell"]').scrollIntoView({ block: 'center' })`);
    await tap('[data-sound="cowbell"]');
    await watchMix([true], [0.25]); // 소리 고르기 미리듣기
    await tap('#close-click');
    await tap('#open-songs');
  } finally {
    await run(`${keys}.forEach((key, i) => {
      const value = ${JSON.stringify(previous)}[i];
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    })`);
  }
}

async function metronomePractice() {
  await seedClickSong(clickSong);
  await run(`localStorage.setItem('drum-practice.click', '{"lead":false,"accent":false}'); localStorage.removeItem('drum-practice.loop-options'); localStorage.removeItem('drum-practice.master-volume');`);
  await open();
  await run(spySounds);
  await openSong(clickSong);
  await practiceReady();
  assert.equal((await stored(clickSong)).song.exercise, undefined, '내 곡에서 연 일반 곡');
  await tap('#click-toggle');
  assert.deepEqual(await run(`[
    document.querySelector('#click-mode [data-mode=music]').ariaPressed,
    document.querySelector('#click-mode [data-mode=music]').disabled,
    document.querySelector('#exercise-click-why').hidden
  ]`), ['true', false, true]);
  assert.equal(await run(`document.querySelector('#click-notes').hidden && document.querySelector('#click-options').hidden`), true);
  assert.equal(await run(`document.querySelector('#click-mix').checkVisibility()`), false);
  await check('곡 연습 기본 소리');
  await tap('#close-click');
  await tap('#play-toggle');
  await until(`!document.querySelector('#video').paused && document.querySelector('#video').currentTime > 0.25`, '기본 설정에서 음악만 난다');
  assert.equal(await run(`sounds.some(({ short, on }) => short && on)`), false);
  await tap('#play-toggle');
  await scrubTo(0);
  await chooseClick('click');
  assert.equal(await run(`document.querySelector('#click-mix').checkVisibility()`), false);
  assert.match(await text('#click-why'), /^\[함께\]를 고르면/);
  await check('연습 메트로놈 고르기');
  // 소리를 못 읽으면 연습 창에서도 알린다.
  await run(`window.realFetch = fetch; window.fetch = (url, ...rest) => String(url).includes('cowbell') ? Promise.reject(new Error('끊김')) : realFetch(url, ...rest)`);
  await run(`document.querySelector('[data-sound="cowbell"]').scrollIntoView({ block: 'center' })`);
  await tap('[data-sound="cowbell"]');
  await until(`document.querySelector('#click-state').checkVisibility() && document.querySelector('#click-state').textContent.startsWith('소리를 내지 못했습니다')`);
  await check('연습 소리 오류');
  await run('window.fetch = realFetch');
  await run(`document.querySelector('[data-sound="woodblock"]').scrollIntoView({ block: 'center' })`);
  await tap('[data-sound="woodblock"]');
  assert.equal(await text('#click-state'), '');
  await tap('#close-click');
  assert.equal(await run(`document.querySelector('#click-toggle').ariaPressed`), 'true');
  // 8분으로 치면 한 마디에 여덟 번 난다.
  await tap('#click-toggle');
  await run(`document.querySelector('#click-split').scrollIntoView({ block: 'center' })`);
  await tap('#click-split [data-split="2"]');
  assert.equal(await accented(), false, '시작 화면과 같은 설정');
  await tap('#click-accent-row');
  assert.equal(await accented(), true);
  await check('연습 음표 고르기');
  await tap('#close-click');
  await check('메트로놈 켠 연습');
  await run(watchBars);
  await run('sounds.length = 0');
  await tap('#play-toggle');
  await check('메트로놈 연습 재생');
  await until(`document.querySelector('#play-toggle').textContent === '재생'`, '마지막 마디 뒤에 멈춤');
  assert.deepEqual(await run('barsSeen.map(({ bar }) => +bar)'), [0, 1, 2, 3, 4]);
  near(await run(`barsSeen.slice(1).map(({ at }, i) => (at - barsSeen[i].at) / 1000)`), [1, 1, 1, 1], 0.15);
  const played = await run(`sounds.filter(({ on }) => on).map(({ when }) => when)`);
  assert.equal(played.length, 40, '끝난 뒤 한 박 더 나지 않는다');
  assert.ok(played.slice(1).every((when, i) => Math.abs(when - played[i] - 0.125) < 1e-6));
  assert.equal(await run(`document.querySelector('#video').paused`), true);

  // 다시 누르면 처음부터, 마디를 누르면 그 마디부터 치고 느리게도 된다.
  await run(watchBars);
  await tap('#play-toggle');
  await until(`barsSeen.some(({ bar }) => bar === '0')`);
  await tap('#sheet [data-bar="3"]');
  await until(`barsSeen.at(-1).bar === '4'`);
  assert.deepEqual(await run(`barsSeen.map(({ bar }) => +bar)`), [0, 3, 4]);
  await run('sounds.length = 0');
  await tap('#sheet [data-bar="0"]');
  for (let i = 0; i < 4; i++) await tap('#slower');
  await wait(1500);
  await tap('#play-toggle');
  const slow = await run(`sounds.filter(({ on }) => on).map(({ when }) => when)`);
  assert.ok(Math.abs(slow.at(-1) - slow.at(-2) - 30 / 200) < 1e-6);
  const stopped = await heardTime();
  await wait(300);
  assert.equal(await heardTime(), stopped);
  for (let i = 0; i < 4; i++) await tap('#faster');

  // 마디 반복
  await scrubTo(1.5);
  await tap('#loop-toggle');
  await tap('#sheet [data-bar="1"]');
  await tap('#sheet [data-bar="2"]');
  await run(watchBars);
  await tap('#play-toggle');
  await until('barsSeen.length >= 6');
  await tap('#play-toggle');
  assert.deepEqual(await run('barsSeen.slice(-5).map(({ bar }) => +bar % 2)').then((v) => new Set(v.map((x, i) => (x + i) % 2)).size), 1);
  assert.deepEqual(await run('[...new Set(barsSeen.map(({ bar }) => +bar))].filter((b) => b).sort()'), [1, 2]);

  // 곡을 새로 열면 기본인 [음악]으로 돌아온다.
  await tap('#loop-toggle');
  await tap('#back-to-songs');
  await openSong(clickSong);
  await practiceReady();
  await tap('#click-toggle');
  assert.equal(await run(`document.querySelector('#click-mode [data-mode="music"]').ariaPressed`), 'true');
  assert.equal(await run(`document.querySelector('#click-toggle').ariaPressed`), 'false');
  await until(`!document.querySelector('#click-mode [data-mode="mixed"]').disabled`);
  await tap('#click-mode [data-mode="mixed"]');
  await tap('#close-click');
  await watchMixedPlayback();
  await mixing();
  await tap('#back-to-songs');
}

// 반복 이음매에서 video를 건드리지 않고, 함께 듣기의 박은 음악과 같은 시계로 난다.
async function seamlessLoop() {
  const title = '틈 없는 반복 시험 곡';
  await seedClickSong(title, 7, { a: 2, b: 4 });
  await run(`localStorage.setItem('drum-practice.click', '{"lead":false}'); localStorage.removeItem('drum-practice.loop-options'); localStorage.removeItem('drum-practice.master-volume');`);
  await open();
  await run(spySounds);
  await openSong(title);
  await practiceReady();
  assert.match(await text('#tip'), /2–3번 마디 반복 중/);
  await tap('#play-toggle');
  await until(`document.querySelector('#play-toggle').textContent === '멈추기' && document.querySelector('#video').paused`, '틈 없는 반복으로 갈아탐');
  await run(`(() => {
    window.videoEvents = [];
    for (const type of ['play', 'pause', 'seeking', 'playing']) document.querySelector('#video').addEventListener(type, () => videoEvents.push(type));
  })()`);
  await wait(200);
  await run('videoEvents.length = 0');
  await run(watchBars);
  await until(`barsSeen.length >= 7`, '세 바퀴');
  assert.deepEqual(await run('videoEvents'), []);
  assert.equal(await run(`document.querySelector('#video').paused`), true);
  const steps = await run(`barsSeen.slice(2).map(({ at }, i) => (at - barsSeen[i + 1].at) / 1000)`);
  near(steps, steps.map(() => 1), 0.12);
  // 빠르기를 바꿔도 끊기지 않고, 반복을 끄면 그 자리에서 이어진다.
  await tap('#slower');
  assert.equal(await text('#play-toggle'), '멈추기');
  await wait(1500);
  assert.deepEqual(await run('videoEvents'), []);
  // 꾹 눌러도 음악은 손을 뗐을 때 한 번만 다시 늘인다.
  await run(`(() => {
    window.stretches = 0;
    window.RealWorker = Worker;
    window.Worker = class extends RealWorker {
      constructor(url, ...rest) {
        super(url, ...rest);
        if (String(url).includes('stretch')) stretches++;
      }
    };
  })()`);
  await holdButton('#slower', { during: async () => assert.equal(await run('stretches'), 0) });
  await wait(1500);
  assert.equal(await run('stretches'), 1);
  assert.deepEqual(await run('videoEvents'), []);
  assert.equal(await text('#play-toggle'), '멈추기');
  await run('window.Worker = RealWorker');
  const before = await heardTime();
  await tap('#loop-toggle');
  await until(`!document.querySelector('#video').paused`);
  assert.ok(Math.abs(await heardTime() - before) < 0.6);
  await tap('#play-toggle');
  await tap('.speed:has(#speed) .original');

  await scrubTo(0.5);
  await tap('#play-toggle');
  await until(`!document.querySelector('#video').paused`);
  await tap('#click-toggle');
  assert.deepEqual(await run(`[document.querySelector('#play-toggle').textContent, document.querySelector('#video').paused]`), ['멈추기', false],
    '창을 열어도 음악이 이어진다');
  await tap('#click-mode [data-mode="mixed"]');
  assert.deepEqual(await run(`[document.querySelector('#play-toggle').textContent, document.querySelector('#video').paused]`), ['재생', true]);
  await check('함께 고르기');
  await tap('#close-click');
  await watchMixedPlayback();
  await tap('#play-toggle');
  await tap('#back-to-songs');

  await run('sounds.length = 0');

  const report = await run(`(async () => {
    const { createPlayer } = await import('./player.js');
    const { createLooper } = await import('./loop.js');
    const { createMetronome } = await import('./metronome.js');
    let looper;
    const video = document.createElement('video');
    const errors = [];
    const player = createPlayer(video, { onTime() {}, onCount() {}, onError: (m) => errors.push(m),
      createLooper: (hooks) => (looper = createLooper(hooks)), createMetronome });
    const music = makeSound(7);
    player.load(music, null, music);
    await new Promise((r) => { video.onloadedmetadata = r; });
    const bars = Array.from({ length: 5 }, (_, i) => ({ start: 1 + i, end: null, joinsNext: true }));
    player.setMetronome({ bars, beats: 4, bpm: 240, split: 2, mixed: true });
    await player.setSound('woodblock');
    const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); };
    const result = [];
    for (const [name, loop, seek] of [['처음부터', { a: null, b: null, rate: 1 }], ['60%', { a: null, b: null, rate: .6 }],
      ['반복', { a: 2, b: 4, rate: 1 }], ['60% 반복', { a: 2, b: 4, rate: .6 }], ['자리 옮김', { a: null, b: null, rate: 1 }, 4]]) {
      player.setLoop({ ...loop, prepSec: 0 });
      player.seek(loop.a ?? 0.5);
      const pressed = performance.now();
      void player.play();
      await until(() => looper.running);
      const waited = Math.round(performance.now() - pressed);
      if (seek) player.seek(seek);
      const { at, a, b, rate, loop: repeats } = looper.anchor;
      const from = sounds.findLastIndex((s) => !s.on || !s.short) + 1;
      await new Promise((r) => setTimeout(r, loop.a ? 4500 / rate * .8 : 2500));
      const clicks = sounds.slice(seek ? sounds.length - 1 - 4 : from).filter((s) => s.short && s.on);
      const span = (b - a) / rate;
      const worst = Math.max(...clicks.map(({ when }) => {
        const past = when - at;
        const song = a + (repeats ? (past + 1e-7) % span : past) * rate;
        return Math.abs(song * 8 - Math.round(song * 8)) / 8 / rate;
      }));
      result.push({ name, count: clicks.length, worst, waited, at: player.time, late: at + ((loop.a ?? (seek || .5)) - a) / rate - sounds.t0 });
      player.pause();
    }
    player.destroy();
    return { result, errors };
  })()`);
  console.log(view, '통과 함께 박 오차', JSON.stringify(report.result.map(({ name, count, worst, waited }) => [name, count, worst.toFixed(6), waited])));
  assert.deepEqual(report.errors, []);
  for (const { name, count, worst } of report.result) assert.ok(count >= 4 && worst < 0.001, name);
}

async function watchMixedPlayback() {
  await run('sounds.length = 0');
  await run(watchBars);
  await scrubTo(0.5);
  await tap('#play-toggle');
  await until(`barsSeen.length >= 3`);
  assert.equal(await run(`document.querySelector('#video').paused`), true);
  await check('함께 재생');
}

// 함께 듣는 중에 음악과 메트로놈 크기를 따로 바꾼다. 재생은 끊기지 않는다.
async function mixing() {
  const volumes = async () => {
    await wait(120);
    return run(`[false, true].map((short) => sounds.findLast((sound) => sound.short === short).out.gain.value)`);
  };
  const values = () => run(`['#mix-music', '#mix-click'].map((id) => document.querySelector(id).valueAsNumber)`);
  const playing = async () => assert.deepEqual(await run(`[document.querySelector('#play-toggle').textContent, document.querySelector('#video').paused]`), ['멈추기', true]);
  // 막대를 잡아 left(0~1) 자리로 끈다.
  const slide = async (id, from, to, touch) => {
    await settled();
    const { left, top, width, height } = await run(`document.querySelector('${id}').getBoundingClientRect().toJSON()`);
    const spot = (value) => [left + 8 + (width - 16) * value, top + height / 2];
    await put(touch, 'Pressed', spot(from));
    for (const step of [0.5, 1]) await put(touch, 'Moved', spot(from + (to - from) * step));
    await put(touch, 'Released', spot(to));
  };
  near(await volumes(), [0.5, 0.5], 0.01);
  await tap('#loop-toggle'); // 끝까지 가서 멈추지 않게 되풀이해 듣는다.
  await tap('#sheet [data-bar="1"]');
  await tap('#sheet [data-bar="2"]');
  await tap('#play-toggle');
  await until(`document.querySelector('#play-toggle').textContent === '멈추기' && document.querySelector('#video').paused`);
  await wait(300);
  await tap('#click-toggle');
  await playing();
  await run(watchBars);
  await run(`(() => {
    window.starts = sounds.filter(({ short }) => !short).length;
    window.cut = () => sounds.filter(({ short, on }) => short && !on).length;
    window.cuts = cut();
  })()`);
  for (const [touch, to] of [[false, 0.3], [true, 0.6]]) {
    await slide('#mix-music', (await values())[0], to, touch);
    const [music, clicks] = await values();
    assert.ok(Math.abs(music - to) < 0.08 && clicks === 1, `${music} ${clicks}`);
    near(await volumes(), [music / (1 + music), 1 / (1 + music)], 0.01);
    await playing();
  }
  await slide('#mix-click', 1, 0, false);
  const quiet = (await values())[0];
  assert.equal((await values())[1], 0);
  near(await volumes(), [quiet, 0], 0.01);
  assert.equal(await run(`document.querySelector('#mix-click').ariaValueText`), '소리 없음');
  await check('함께 크기 바꿈');
  for (const touch of [false, true]) {
    await slide('#mix-click', (await values())[1], 0.4, touch);
    await wait(400);
    await tapTwice('#mix-click', touch);
    assert.deepEqual(await values(), [quiet, 1], '두 번 누르면 원래 크기');
  }
  // iPad Safari는 막대의 빈 곳을 누르면 손을 뗀 뒤에야 값을 옮긴다.
  await wait(400);
  await run(`(() => {
    const bar = document.querySelector('#mix-click');
    const r = bar.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, clientX: r.x + r.width * 0.4, clientY: r.y + r.height / 2 }; // 좌표가 없으면 창 바깥을 누른 것이 된다.
    for (let i = 0; i < 2; i++) {
      for (const type of ['pointerdown', 'pointerup']) bar.dispatchEvent(new PointerEvent(type, { ...at, isPrimary: true, pointerType: 'touch' }));
      if (bar.dispatchEvent(new MouseEvent('mousedown', at))) {
        bar.value = 0.4;
        for (const type of ['input', 'change']) bar.dispatchEvent(new Event(type, { bubbles: true }));
      }
      bar.dispatchEvent(new MouseEvent('click', { ...at, detail: i + 1 }));
    }
  })()`);
  assert.deepEqual(await values(), [quiet, 1], '값이 늦게 바뀌어도 두 번 누르면 원래 크기');
  assert.deepEqual(await run(`[sounds.filter(({ short }) => !short).length - starts, cut() - cuts]`), [0, 0], '소리를 다시 예약하지 않는다');
  // 첫 박 강조와 고른 소리는 재생하던 메트로놈이 이어서 낸다. 음악은 그대로고 맛보기가 겹치지 않는다.
  await run('sounds.length = 0');
  await run(`document.querySelector('#click-accent').scrollIntoView({ block: 'center' })`);
  for (const on of [false, true]) {
    await tap('#click-accent-row');
    assert.equal(await accented(), on);
    await wait(200);
    await playing();
  }
  await run(`document.querySelector('[data-sound="cowbell"]').scrollIntoView({ block: 'center' })`);
  await tap('[data-sound="cowbell"]');
  await wait(900);
  await playing();
  assert.deepEqual(await run(`[new Set(sounds.filter(({ short }) => short).map(({ out }) => out)).size, sounds.filter(({ short }) => !short).length]`), [1, 0]);
  assert.ok(await run('barsSeen.length') >= 2, '창을 열어 둔 채 계속 넘어간다');
  await run(`document.querySelector('[data-sound="woodblock"]').scrollIntoView({ block: 'center' })`);
  await tap('[data-sound="woodblock"]');
  // 듣는 방식을 바꾸면 멈춘다.
  await run(`document.querySelector('#click-body').scrollTop = 0`);
  await tap('#click-mode [data-mode="music"]');
  assert.equal(await text('#play-toggle'), '재생');
  assert.equal(await run(`document.querySelector('#click-mix').checkVisibility()`), false);
  await tap('#click-mode [data-mode="mixed"]');
  // 멈춰 있을 때 메트로놈 막대를 놓으면 그 크기로 한 번 들려준다.
  await run('sounds.length = 0');
  await slide('#mix-click', 1, 0.5, true);
  const [music, clicks] = await values();
  await until('sounds.some(({ on }) => on)', '크기를 들려준다');
  await wait(600);
  near(await run('sounds.filter(({ on }) => on).map(({ out }) => out.gain.value)'), [clicks / Math.max(1, music + clicks)], 0.01);
  // [메트로놈 최대]는 막대를 끝에 잠그고, 끄면 원래 값으로 돌아온다.
  const toggleMax = async () => {
    await run(`document.querySelector('#click-max').scrollIntoView({ block: 'center' })`);
    await tap('#click-max');
    await run(`document.querySelector('#click-body').scrollTop = 0`);
  };
  await toggleMax();
  assert.deepEqual(await run(`[document.querySelector('#mix-click').disabled, document.querySelector('#mix-click').valueAsNumber]`), [true, 1]);
  await check('메트로놈 최대와 함께');
  await toggleMax();
  assert.deepEqual(await values(), [music, clicks]);
  // [찢어지게 더 크게]는 기본이 꺼짐이고, 켜면 막대를 끝에 잠근다.
  assert.equal(await run(`document.querySelector('#click-boom').checked`), false);
  await run(`document.querySelector('#click-boom').scrollIntoView({ block: 'center' })`);
  await run('sounds.length = 0');
  await tap('#click-boom');
  assert.deepEqual(await run(`[document.querySelector('#mix-click').disabled, document.querySelector('#mix-click').valueAsNumber,
    JSON.parse(localStorage['drum-practice.click']).boom]`), [true, 1, true]);
  await until(`sounds.some(({ gain, out, on, short }) => on && short && gain === 16 && out.gain.value === 1)`, '부스트가 켜진 실제 클릭');
  await run('sounds.length = 0');
  await tap('#click-boom');
  await until(`sounds.some(({ gain, on, short }) => on && short && gain === 1)`, '부스트를 끈 실제 클릭');
  await run(`document.querySelector('#click-body').scrollTop = 0`);
  assert.deepEqual(await values(), [music, clicks]);
  await tap('#close-click');
  // 다시 열어도 기억하고, 망가진 값이면 원래 크기로 듣는다.
  const reopen = async (change) => {
    await run(`localStorage.setItem('drum-practice.click', JSON.stringify({ ...JSON.parse(localStorage.getItem('drum-practice.click')), ...${JSON.stringify(change)} }))`);
    await open();
    await run(spySounds);
    await openSong(clickSong);
    await practiceReady();
    await chooseClick('mixed');
    return values();
  };
  assert.deepEqual(await reopen({}), [music, clicks]);
  for (const broken of [{ music: 5, click: null }, { music: '0.5', click: -1 }]) assert.deepEqual(await reopen(broken), [1, 1]);
  assert.deepEqual(await reopen({ music: 1, click: 0 }), [1, 0], '저장된 0은 유효한 크기다');
  assert.deepEqual(await reopen({ click: 1 }), [1, 1]);
  // 음악만 듣는 중 [함께]를 고르면 멈추고, 다시 재생하면 둘 다 난다.
  await tap('#click-mode [data-mode="music"]');
  await tap('#close-click');
  await tap('#loop-toggle');
  await scrubTo(0.5);
  await tap('#play-toggle');
  await until(`!document.querySelector('#video').paused`);
  await tap('#click-toggle');
  assert.deepEqual(await run(`[document.querySelector('#play-toggle').textContent, document.querySelector('#video').paused]`), ['멈추기', false], '창을 열어도 음악이 이어진다');
  await tap('#click-mode [data-mode="mixed"]');
  assert.deepEqual(await run(`[document.querySelector('#play-toggle').textContent, document.querySelector('#video').paused]`), ['재생', true]);
  await tap('#close-click');
  await run('sounds.length = 0');
  await tap('#play-toggle');
  await until(`[false, true].every((kind) => sounds.some(({ short, on }) => on && short === kind))`, '음악과 메트로놈이 함께 남');
  await playing();
  near(await volumes(), [0.5, 0.5], 0.01);
  await tap('#play-toggle');
}

// 음악을 풀지 못하면 예전처럼 video로 반복하고, 함께 듣기는 고를 수 없다.
async function loopFallback() {
  const title = '디코딩 실패 시험 곡';
  await seedClickSong(title);
  await run(`localStorage.setItem('drum-practice.click', '{"lead":false}'); localStorage.removeItem('drum-practice.loop-options');`);
  await open();
  await run(`(() => {
    const proto = OfflineAudioContext.prototype;
    const decode = proto.decodeAudioData;
    proto.decodeAudioData = function (data, ...callbacks) {
      return data.byteLength === 44 + 7 * 8000 ? Promise.reject(new Error('시험')) : decode.call(this, data, ...callbacks);
    };
  })()`);
  await openSong(title);
  await practiceReady();
  await run(`window.nativeVideo = document.querySelector('#video')`);
  await tap('#click-toggle');
  await until(`document.querySelector('#click-mode [data-mode="mixed"]').disabled`);
  await run(`(() => {
    const volume = document.querySelector('#master-volume');
    volume.value = 40;
    for (const type of ['input', 'change']) volume.dispatchEvent(new Event(type));
  })()`);
  await tap('#close-click');
  await tap('#loop-toggle');
  await tap('#sheet [data-bar="1"]');
  await tap('#loop-toggle');
  await tap('#play-toggle');
  await until(`document.querySelector('#video') !== nativeVideo && !document.querySelector('#video').paused`);
  assert.equal(await text('#tip'), '2번 마디 반복 중');
  await run(`(() => { window.seeks = 0; document.querySelector('#video').addEventListener('seeking', () => seeks++); })()`);
  await until('seeks >= 2', 'video로 두 번 반복');
  assert.equal(await text('#play-toggle'), '멈추기');
  await tap('#click-toggle');
  await until(`document.querySelector('#click-mode [data-mode="mixed"]').disabled`);
  assert.equal(await text('#click-why'), '이 음악은 메트로놈과 함께 들을 수 없습니다.');
  assert.equal(await text('#play-toggle'), '멈추기', '창을 열어도 재생은 이어진다');
  await check('함께 못 고름');
  await run(`(() => {
    const volume = document.querySelector('#master-volume');
    volume.value = 100;
    for (const type of ['input', 'change']) volume.dispatchEvent(new Event(type));
  })()`);
  await until(`document.querySelector('#video') === nativeVideo && !nativeVideo.paused`);
  await tap('#close-click');
  await tap('#play-toggle');
  await tap('#loop-toggle');
  await tap('#back-to-songs');
}

async function weakMedley() {
  const first = '00 이어 연습 곡';
  const second = '약한 필인 곡';
  const { secondId, loops } = await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    let secondId = (await repo.list()).find((song) => song.title === '${second}')?.id;
    if (!secondId) {
      // PART=weakMedley also runs without the weakParts scenario.
      secondId = crypto.randomUUID();
      const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
      const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(4) };
      const bars = Array.from({ length: 4 }, (_, i) => ({
        id: crypto.randomUUID(), songId: secondId, pageId: page.id,
        x: .06 + i * .22, y: .45, w: .22, h: .11, start: 1.25 + i / 2, end: 1.75 + i / 2, joinsNext: i < 3,
      }));
      const song = { id: secondId, title: '${second}', pageIds: [page.id], mediaId: media.id,
        tempo: { bpm: 240, beats: 2 }, loop: { a: null, b: null, rate: 1, prepSec: 0, weak: [{ page: 0, x: .83, y: .5 }] } };
      await repo.addAll([{ song, assets: [page, media], bars }]);
    }
    const existing = await repo.load(secondId);
    const secondLoop = { ...existing.song.loop, view: 'page', a: 1.75, b: 2.75, rate: .8,
      weak: existing.song.loop.weak.slice(0, 1) };
    await repo.savePractice(secondId, existing.bars, secondLoop);
    const id = crypto.randomUUID();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(3) };
    const bars = Array.from({ length: 3 }, (_, i) => ({
      id: crypto.randomUUID(), songId: id, pageId: page.id,
      x: .06 + i * .22, y: .45, w: .22, h: .11, start: (1 + i * 2) / 4, end: (3 + i * 2) / 4, joinsNext: i < 2,
    }));
    const loop = { view: 'song', a: .75, b: 1.25, rate: 1, prepSec: 0, weak: [
      { page: 0, x: .17, y: .5 }, { page: 0, x: .61, y: .5 },
    ] };
    await repo.addAll([{ song: { id, title: '${first}', pageIds: [page.id], mediaId: media.id, loop }, assets: [page, media], bars }]);
    return { secondId, loops: [loop, secondLoop] };
  })()`);
  const current = (title, duration, rate, playing) => until(`(() => {
    const video = document.querySelector('#video');
    return !document.querySelector('#practice').hidden && !document.querySelector('#play-toggle').disabled &&
      document.querySelector('#practice-title').textContent === ${JSON.stringify(title)} &&
      Math.abs(video.duration - ${duration}) < .01 && video.playbackRate === ${rate} && document.querySelector('#play-toggle').textContent === '${playing ? '멈추기' : '재생'}';
  })()`, `${title} ${playing ? '재생' : '멈춤'}`);
  const cards = () => run(`[...document.querySelectorAll('.weak-card small')].map((card) => card.textContent)`);
  const key = JSON.stringify(`drum-song:${secondId}`);

  await open();
  assert.match((await text('#weak-all')).trim(), /^모두 이어서 치기/);
  assert.equal(await text('#weak-all small'), '곡 2개 · 3마디');
  assert.equal((await text('#weak-all > span:first-child')).trim(), '모두 이어서 치기');
  await check('여러 곡 약한 부분 목록 버튼');
  await tapWeakAll();
  await current(first, 3, 1, false);
  await assertSpeed('', '100%');
  await tap('#speed');
  await send('Input.insertText', { text: '87' });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter' });
  await assertSpeed('', '87%');
  // BPM을 모르는 곡은 10%씩, 끌면 1%씩
  await tap('#slower');
  await assertSpeed('', '80%');
  await dragNumber('#speed', [8, 24]);
  await assertSpeed('', '83%');
  await tap('#faster');
  await assertSpeed('', '90%');
  await tap('.speed:has(#speed) .original');
  await assertSpeed('', '100%');
  await tap('#speed');
  await send('Input.insertText', { text: '87' });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter' });
  await assertSpeed('', '87%');
  await tap('#speed');
  await send('Input.insertText', { text: '100' });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter' });
  await assertSpeed('', '100%');
  await run(`window.medleyVideo = document.querySelector('#video'); window.firstSource = medleyVideo.src;`);
  assert.equal(await run(`document.querySelector('#weak-only').hidden && document.querySelector('#open-fix').hidden`), true);
  assert.equal(await text('#tip'), '1번 마디 · 1/4번째 · 다음 3번 마디');
  assert.equal(await text('#loop-toggle'), '다음 곡');
  assert.deepEqual(await cards(), ['1번 마디', '3번 마디']);
  await tap('#play-toggle');
  await until(`document.querySelector('#tip').textContent === '1번 마디 · 4/4번째 · 다음 3번 마디'`);
  await until(`document.querySelector('#tip').textContent === '3번 마디 · 4/4번째 · 다음 ${second}'`);
  await current(second, 4, .8, true);
  assert.equal(await run(`medleyVideo === document.querySelector('#video') && medleyVideo.src !== firstSource`), true);
  await assertSpeed('', 192, 240);
  assert.deepEqual(await cards(), ['4번 마디']);
  await check('둘째 곡의 음원과 빠르기로 이어 재생');
  await current(first, 3, 1, true);
  // 메트로놈 창을 열어 두어도 다음 곡으로 이어진다.
  await tap('#click-toggle');
  await current(second, 4, .8, true);
  assert.equal(await dialogOpen('#click-dialog'), true);
  await check('이어 연습 중 메트로놈 창');
  await tap('#close-click');
  await current(first, 3, 1, true);
  await tap('#loop-toggle');
  await current(second, 4, .8, true);
  await check('다음 곡으로 이동해 계속 재생');
  await tap('#play-toggle');
  await tap('#back-to-songs');
  assert.deepEqual(await Promise.all([first, second].map(async (title) => (await stored(title)).song.loop)), loops);

  await tapWeakAll();
  await current(first, 3, 1, false);
  await tap('#loop-toggle');
  await current(second, 4, .8, false);
  await tap('#loop-toggle');
  await current(first, 3, 1, false);
  // 다음 곡의 열기를 막아 둔 채 목록으로 나간다.
  await run(`new Promise((ready) => {
    void navigator.locks.request(${key}, () => new Promise((release) => {
      window.releaseMedleySong = release;
      ready();
    }));
  })`);
  try {
    await tap('#play-toggle');
    await tap('#loop-toggle');
    await until(`navigator.locks.query().then(({ pending }) => pending.some(({ name }) => name === ${key}))`);
    await tap('#back-to-songs');
  } finally {
    await run(`window.releaseMedleySong()`);
  }
  await until(`navigator.locks.query().then(({ held, pending }) => ![...held, ...pending].some(({ name }) => name === ${key}))`);
  assert.equal(await run(`!document.querySelector('#drills').hidden && medleyVideo.paused && !medleyVideo.hasAttribute('src')`), true);
  await check('다음 곡을 불러오는 도중 목록으로 나감');
}

async function fourBarPaper(title, pageWidth) {
  await run(`localStorage.setItem('drum-practice.click', '{"lead":false}')`);
  await run(`(async () => {
    const { openRepo } = await import('./db.js');
    const { expand } = await import('./repeats.js');
    const { buildBars } = await import('./timing.js');
    const repo = await openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(6, ${pageWidth}, 600, [.05, .21, .37, .53, .69, .85], '') };
    const id = crypto.randomUUID();
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(60) };
    const lines = Array.from({ length: 6 }, (_, i) => ({ pageId: page.id, x: .06, y: .05 + i * .16, w: .88, h: .1, count: 4 }));
    const bars = buildBars(expand(lines).map((row, i) => ({ ...row, start: i * 8, end: 8 + i * 8 })), 60, id, () => crypto.randomUUID());
    const song = { id, title: ${JSON.stringify(title)}, pageIds: [page.id], mediaId: media.id,
      score: { lines }, loop: { a: null, b: null, rate: 1, prepSec: 0, view: 'page' } };
    await repo.addAll([{ song, assets: [page, media], bars }]);
  })()`);
  await open();
  await openSong(title);
  await until(`!document.querySelector('#play-toggle').disabled`);
}

// 네 마디 줄이 있어도 세로에서는 멈추면 원본 쪽, 재생하면 이어진 악보를 보여 준다.
async function portraitPaper() {
  await fourBarPaper('네 마디 줄', 600);
  const narrow = Math.min(width, height);
  const tall = Math.max(width, height);
  const fullPage = `(() => {
    const sheet = document.querySelector('#sheet');
    if (sheet.matches('.continuous')) return false;
    const page = sheet.querySelector('.page');
    const image = page.querySelector('img').getBoundingClientRect();
    const size = Math.min(sheet.clientWidth - 16, sheet.clientHeight - 16);
    return Math.abs(image.width - size) < 1 && Math.abs(image.height - size) < 1 &&
      getComputedStyle(page.querySelector('img')).position === 'static';
  })()`;
  const croppedPage = `document.querySelector('#sheet:not(.continuous) .page > img').style.position === 'absolute'`;
  const continuous = `document.querySelectorAll('.paper-stack .page').length === 1`;
  await resize(narrow, tall);
  await until(fullPage, '멈춘 세로에서는 원본 쪽 전체');
  await tap('#sheet [data-num="3"]');
  await until(`document.querySelector('#sheet .hit-bar.now')?.dataset.num === '3'`);
  near([await mediaTime()], [4], .02);

  await resize(tall, narrow);
  await until(croppedPage, '멈춘 가로에서는 여백을 자른 쪽');
  await resize(narrow, tall);
  await until(fullPage, '세로로 돌아오면 다시 원본 쪽 전체');
  await check('세로에서 멈춘 악보');

  await tap('#play-toggle');
  await until(continuous, '재생하는 세로에서도 줄을 자르지 않는다');
  const portraitScale = `(() => {
    const sheet = document.querySelector('#sheet');
    const page = sheet.querySelector('.paper-stack .page');
    const expected = Math.min(sheet.clientWidth, (sheet.clientHeight - 10) * .92 / .61);
    return Math.abs(page.getBoundingClientRect().width - expected) < 1;
  })()`;
  await until(portraitScale, '세로에서 네 줄 기준 배율');
  assert.equal(await run(`document.querySelectorAll('.paper-stack .hit-bar').length`), 24);
  await resize(tall, narrow);
  await until(`${continuous} && !document.querySelector('#video').paused`, '가로로 돌려도 재생이 이어진다');
  await resize(narrow, tall);
  await until(`${continuous} && ${portraitScale}`, '재생 중 세로로 돌아오면 네 줄 기준 배율');
  assert.equal(await text('#play-toggle'), '멈추기');
  await tap('#play-toggle');
  await until(fullPage, '재생을 멈추면 원본 쪽 전체');
  await resize(width, height);
  await tap('#back-to-songs');
}

// 가로에서도 폭에 막히는 넓은 악보는 두 마디씩 잘라 보여 준다.
async function splitPaper() {
  await resize(1180, 820);
  await fourBarPaper('넓은 네 마디 줄', 1800);
  const halves = `document.querySelectorAll('.paper-stack .page').length === 12`;
  const current = (num) => until(`document.querySelector('#sheet .hit-bar.now')?.dataset.num === '${num}'`);
  await until(halves, '멈춘 가로 화면에서 두 마디씩');
  const visibleBars = await run(`[...document.querySelectorAll('.paper-stack .page')].map((page) =>
    [...page.querySelectorAll('.hit-bar')].map(({ dataset }) => Number(dataset.num)))`);
  assert.deepEqual(visibleBars, Array.from({ length: 12 }, (_, i) => [2 * i + 1, 2 * i + 2]));
  assert.ok(await run(`(() => {
    const sheet = document.querySelector('#sheet');
    const strip = sheet.querySelector('.paper-stack .page:nth-child(2)');
    const page = strip.getBoundingClientRect();
    const image = strip.querySelector('img').getBoundingClientRect();
    return sheet.scrollHeight > sheet.clientHeight && sheet.scrollWidth === sheet.clientWidth &&
      image.left < page.left && image.width > page.width;
  })()`), '가로로 넘치지 않고 사진을 잘라 보여 준다');
  await tap('#sheet [data-num="3"]');
  await current(3);
  near([await mediaTime()], [4], .02);

  await tap('#play-toggle');
  await until(`${halves} && !document.querySelector('#video').paused`, '재생 중인 가로 화면에서도 두 마디씩');
  await resize(820, 1180);
  await until(`document.querySelectorAll('.paper-stack .page').length === 1 && !document.querySelector('#video').paused`, '세로로 돌리면 줄 전체');
  await resize(1180, 820);
  await until(halves, '가로로 돌아오면 다시 두 마디씩');
  await tap('#play-toggle');
  await until(`${halves} && document.querySelector('#video').paused`, '재생을 멈춰도 반 줄 보기 유지');
  await resize(width, height);
  await tap('#back-to-songs');
}

async function seedTwoPageSong(title) {
  await run(`(async () => {
    const { openRepo } = await import('./db.js');
    const { expand } = await import('./repeats.js');
    const { buildBars } = await import('./timing.js');
    const repo = await openRepo();
    const pages = await Promise.all([0, 1].map(async (page) => ({
      id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(4, 500, 1600, [.11, .30, .49, .68], page ? '' : 'Two pages'),
    })));
    const id = crypto.randomUUID();
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(60) };
    const lines = pages.flatMap(({ id: pageId }) => Array.from({ length: 4 }, (_, i) => ({
      pageId, x: .06, y: .05 + i * .19, w: .88, h: .14, count: 2,
    })));
    lines[0].marks = [{ kind: 'start', bar: 0 }];
    lines[5].marks = [{ kind: 'repeat', bar: 1 }];
    const bars = buildBars(expand(lines).map((row, i) => ({ ...row, start: 2 + i * 4, end: 6 + i * 4 })), 60, id, () => crypto.randomUUID());
    const song = { id, title: ${JSON.stringify(title)}, pageIds: pages.map(({ id }) => id), mediaId: media.id,
      score: { lines }, loop: { a: null, b: null, rate: 1, prepSec: 0, view: 'page' } };
    await repo.addAll([{ song, assets: [...pages, media], bars }]);
  })()`);
}

async function continuousPaper() {
  const title = '이어 보는 두 쪽';
  await seedTwoPageSong(title);
  await open();
  await openSong(title);
  await until(`!document.querySelector('#play-toggle').disabled`);
  const sheet = `document.querySelector('#sheet')`;
  const stack = `document.querySelector('.paper-stack')`;
  const scroll = () => run(`${sheet}.scrollTop`);
  const animations = () => run(`${stack}.getAnimations().length`); // 악보 움직임만. 테두리가 사라지는 것은 빼고 센다.
  const seen = () => run(`(() => {
    const s = ${sheet}.getBoundingClientRect();
    return [...${stack}.querySelectorAll('.hit-bar')].filter((n) => +n.dataset.num % 2 &&
      n.getBoundingClientRect().top >= s.top - 1 && n.getBoundingClientRect().bottom <= s.bottom + 1).map((n) => +n.dataset.num);
  })()`);
  const lineTop = (num) => run(`document.querySelector('#sheet [data-num="${num}"]').getBoundingClientRect().top - ${sheet}.getBoundingClientRect().top`);
  const current = (num) => until(`document.querySelector('#sheet .now')?.dataset.num === '${num}'`);
  const still = () => until(`${stack}.getAnimations().length === 0`);
  const sameImages = () => run(`(() => {
    const images = [...${stack}.querySelectorAll('img')];
    return images.length === 2 && images.every((img, i) => img === continuousImages[i]);
  })()`);
  await sheetPages();
  await tap('#play-toggle');
  await until(`document.querySelector('#practice').matches('.playing-full') && !document.querySelector('#video').paused`);
  assert.equal(await scroll(), 0, '처음 열면 맨 위부터 보인다');
  assert.equal(await animations(), 0);
  assert.deepEqual(await seen(), [1, 3, 5, 7]);
  assert.equal(await run(`(() => {
    const [a, b] = ${stack}.children;
    const r = (node) => node.getBoundingClientRect();
    return ${sheet}.scrollWidth === ${sheet}.clientWidth &&
      r(a).width === r(b).width && Math.abs(r(a).bottom - r(b).top) < .1 &&
      [...${stack}.querySelectorAll('.hit-bar')].every((bar) => {
        const cell = r(bar), page = r(bar.parentElement);
        return cell.top >= page.top - .1 && cell.bottom <= page.bottom + .1 &&
          cell.left >= page.left - .1 && cell.right <= page.right + .1;
      });
  })()`), true, '두 쪽은 같은 배율로 맞닿고 모든 마디가 쪽 안에 들어간다');
  await run(`(() => {
    const stack = ${stack};
    window.continuousImages = [...stack.querySelectorAll('img')];
    window.paperMotions = [];
    const animate = stack.animate.bind(stack);
    stack.animate = (...args) => {
      const motion = animate(...args);
      paperMotions.push(motion);
      if (paperMotions.length === 1) {
        motion.pause();
        motion.currentTime = 350;
      }
      return motion;
    };
  })()`);
  await at(6.1);
  await current(3);
  assert.equal(await scroll(), 0, '위 반의 둘째 줄이 시작돼도 그대로다');
  await at(8.1);
  await current(4);
  assert.equal(await scroll(), 0, '위 반의 다음 마디에서도 그대로다');
  await check('반 화면 올라가기 전');
  assert.equal(await run(`paperMotions.length`), 0);
  await at(9.2);
  await until('paperMotions.length === 1');
  assert.deepEqual(await run(`[document.querySelector('#sheet .now').dataset.num, document.querySelector('#video').currentTime > 9.45]`), ['4', true], '다음 줄 한 박 앞에서 떠난다');
  await current(5);
  assert.deepEqual(await run(`paperMotions.map(({ effect }) => {
    const { duration, easing } = effect.getTiming();
    return [Math.round(duration), easing];
  })`), [[1000, 'cubic-bezier(0.45, 0.05, 0.55, 0.95)']], '두 박 동안 움직인다');
  assert.equal(await animations(), 1);
  const halfway = await lineTop(5);
  assert.ok(halfway > 1 && halfway < await scroll(), '악보 전체가 이전 위치와 목표 사이에 있다');
  await check('반 화면 올라가는 중');
  await run(`paperMotions[0].play()`);
  await still();
  assert.ok(Math.abs(await lineTop(5) - 10) <= 1, '아래 반의 첫 줄이 맨 위에 온다');
  assert.deepEqual(await seen(), [5, 7, 9, 11]);
  await check('반 화면 올라간 뒤');
  const moved = await scroll();
  await at(14.1);
  await current(7);
  assert.equal(await scroll(), moved);
  assert.ok((await seen()).includes(9), '첫 쪽 마지막 줄을 칠 때 둘째 쪽 첫 줄이 온전히 보인다');
  await run(`${sheet}.scrollTop += 22`);
  const manual = await scroll();
  assert.ok(manual > moved);
  await at(16.1);
  await current(8);
  assert.equal(await scroll(), manual, '손으로 옮긴 자리는 같은 줄의 다음 마디에서도 유지된다');
  await run(`${sheet}.scrollTop = ${moved}`);
  await at(17.8);
  await current(9);
  await still();
  // 악보 끝에 닿으면 더 올라가지 않는다. 그때도 남은 줄은 모두 보인다.
  assert.ok(Math.abs(await lineTop(9) - 10) <= 1 || Math.abs(await scroll() - await run(`${sheet}.scrollHeight - ${sheet}.clientHeight`)) <= 1);
  assert.deepEqual((await seen()).slice(-4), [9, 11, 13, 15]);
  assert.equal(await run(`paperMotions.length`), 2);
  assert.equal(await sameImages(), true);
  await at(25.8);
  await current(1);
  await still();
  assert.ok(Math.abs(await lineTop(1) - 10) <= 1, '도돌이표에서 원래 첫 줄로 돌아간다');
  assert.equal(await run(`paperMotions.length`), 2, '붙여 둔 줄에서 돌아갈 때는 밀지 않고 겹쳐서 바꾼다');

  await at(29.8);
  await current(3);
  await at(33.9);
  await current(5);
  assert.equal(await animations(), 1);
  await tap('#play-toggle');
  assert.equal(await animations(), 0, '움직이는 중에 멈추면 바로 자리를 잡는다');
  assert.equal(await pageShown(), '1 / 2쪽');
  await current(5);
  await scrubTo(54);
  assert.equal(await pageShown(), '2 / 2쪽');
  assert.equal(await animations(), 0);
  await tap('#sheet-prev');
  await tap('#play-toggle');
  await current(15);
  assert.ok((await seen()).includes(15), '다른 쪽을 보다 재생해도 지금 줄이 보인다');
  assert.equal(await animations(), 0);
  await check('재생 중 이어진 악보');
  await tap('#play-toggle');
  assert.equal(await pageShown(), '2 / 2쪽', '멈추면 치던 마디가 있는 쪽이다');
  await scrubTo(2);
  await tap('#play-toggle');
  const first = await scroll();
  await tap('#sheet [data-num="2"]');
  assert.equal(await scroll(), first, '위 반에 보이는 마디를 누르면 그대로다');
  await tap('#sheet [data-num="5"]');
  assert.ok(Math.abs(await lineTop(5) - 10) <= 1);
  assert.equal(await animations(), 0);
  await tap('#play-toggle');

  await scrubTo(2);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  try {
    await tap('#play-toggle');
    await at(9.8);
    await current(5);
    assert.ok(Math.abs(await lineTop(5) - 10) <= 1);
    assert.equal(await animations(), 0, '동작 줄이기는 재생 중에도 바로 이동한다');
    await tap('#play-toggle');
  } finally {
    await send('Emulation.setEmulatedMedia', { features: [] });
  }
  await scrubTo(2);
  await tap('#loop-toggle');
  assert.equal(await run(`${sheet}.matches('.whole.pick:not(.continuous)')`), true);
  const picked = () => run(`[...document.querySelectorAll('#sheet .in')].map((n) => +n.dataset.num)`);
  const pickPlayAt = await positions('#play-toggle');
  await tap('#sheet [data-num="7"]');
  // 고르는 중에 마디를 끌면 쪽을 넘기지 않고 구간을 고른다. 쪽은 단추로 넘긴다.
  await tap('#sheet-next');
  assert.equal(await pageShown(), '2 / 2쪽');
  assert.deepEqual(await picked(), []);
  await tap('#sheet [data-num="10"]');
  assert.deepEqual(await picked(), [9, 10]);
  assert.deepEqual(await positions('#play-toggle'), pickPlayAt);
  assert.match(await text('#tip'), /7–10번 마디를 골랐습니다/);
  await check('반복 고르기 쪽');
  await tap('#sheet-prev');
  assert.deepEqual(await picked(), [7, 8], '넘겨도 고른 표시가 남는다');
  await tap('#sheet-next');
  await tap('#loop-toggle');
  assert.equal(await text('#tip'), '7–10번 마디 반복 중');
  assert.equal(await pageShown(), '1 / 2쪽', '고르기를 마치면 반복이 시작되는 쪽이다');
  await tap('#loop-toggle');
  await scrubTo(2);
  await tap('#loop-toggle');
  await tap('#sheet [data-num="1"]');
  await tap('#sheet [data-num="4"]');
  await tap('#play-toggle');
  const loopTop = await scroll();
  await scrubTo(9.7);
  await current(4);
  assert.equal(await scroll(), loopTop);
  await current(1);
  assert.equal(await scroll(), loopTop, '한 화면에 들어오는 반복 구간은 되돌아가도 그대로다');
  assert.equal(await animations(), 0);
  const pageWidth = await run(`${stack}.firstElementChild.getBoundingClientRect().width`);
  await run(`window.continuousImages = [...${stack}.querySelectorAll('img')]`);
  await resize(height, width);
  await until(`${stack}.firstElementChild.getBoundingClientRect().width !== ${pageWidth}`);
  assert.equal(await sameImages(), true, '재생 중 화면을 돌려도 같은 악보 이미지로 크기만 맞춘다');
  assert.equal(await animations(), 0);
  assert.equal(await text('#play-toggle'), '멈추기');
  await resize(width, height);
  await until(`${stack}.firstElementChild.getBoundingClientRect().width === ${pageWidth}`);
  await tap('#play-toggle');
  await tap('#back-to-songs');
}

async function jumpPreview() {
  const title = '도돌이표, 세뇨, 코다, 다 카포 미리 보기';
  await run(`(async () => {
    const { openRepo } = await import('./db.js');
    const { expand } = await import('./repeats.js');
    const { buildBars, splitBox, timeLines } = await import('./timing.js');
    const rows = [.05, .21, .37, .53, .69, .85];
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(6, 1800, 700, rows) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(125, false) };
    const id = crypto.randomUUID();
    const marks = [
      [[0, 'segno'], [0, 'start']], [[1, 'repeat'], [2, 'tocoda']], [[3, 'ds']], [],
      [[1, 'coda'], [3, 'dc']], [],
    ];
    const lines = rows.map((y, i) => {
      const line = { pageId: page.id, x: .06, y, w: .88, h: .09, count: 4 };
      return { ...line, cells: splitBox(line, 4), marks: marks[i].map(([bar, kind]) => ({ bar, kind })) };
    });
    const played = expand(lines);
    const tempo = { bpm: 120, beats: 4 };
    const bars = buildBars(timeLines(played, 1, tempo), 125, id, () => crypto.randomUUID());
    const song = { id, title: ${JSON.stringify(title)}, pageIds: [page.id], mediaId: media.id, tempo, score: { lines }, chart: { pages: [] },
      notes: { [page.id]: [{ color: '#d3261c', points: [[420, 36, 2], [450, 36, 2]] }] },
      loop: { a: null, b: null, rate: 1, prepSec: 0 } };
    await (await openRepo()).addAll([{ song, assets: [page, media], bars }]);
    window.scoreJumps = Object.fromEntries(['repeat', 'ds', 'coda', 'dc'].map((via) => {
      const i = played.findIndex((row) => row.via === via);
      const target = played.slice(0, i).reduce((sum, row) => sum + row.count, 0);
      return [via, [played[i - 1].nums.at(-1), played[i].nums[0], bars[target].start]];
    }));
  })()`);
  const jumps = await run('scoreJumps');
  assert.deepEqual(jumps, { repeat: [6, 1, 13], ds: [12, 1, 37], coda: [7, 18, 51], dc: [20, 1, 57] });
  await resize(1180, 820);
  await open();
  await openSong(title);
  await practiceReady();
  const preview = '#sheet .paper-preview';
  const current = (num) => until(`document.querySelector('#sheet .hit-bar.now')?.dataset.num === '${num}'`);
  const look = async (from, to, time) => {
    await at(time - 1.9);
    await current(from);
    await until(`document.querySelector('${preview} [data-num="${to}"]')`, `${from}번 아래에 ${to}번 마디 미리 보기`);
    assert.equal(await run(`Boolean(document.querySelector('${preview} > span'))`), false, '라벨 없이 이어 붙인다');
    assert.ok(await mediaTime() < time - 1.25, '두 박보다 앞서 미리 보기가 뜬다');
    await until(`(() => {
      const sheet = document.querySelector('#sheet').getBoundingClientRect();
      const now = document.querySelector('#sheet .hit-bar.now').getBoundingClientRect();
      const next = document.querySelector('${preview} [data-num="${to}"]')?.getBoundingClientRect();
      return next && now.top >= sheet.top - 1 && next.top >= now.bottom - 1 && next.bottom <= sheet.bottom + 1;
    })()`, '현재 마디 아래에 목적지 마디가 함께 보인다');
  };
  await tap('#play-toggle');
  await at(3.1);
  await current(2);
  assert.equal(await run(`Boolean(document.querySelector('${preview}'))`), false, '순서대로 읽는 줄');
  for (const kind of ['repeat', 'ds', 'coda', 'dc']) {
    const [from, to, time] = jumps[kind];
    await look(from, to, time);
    await current(to);
    assert.equal(await run(`document.querySelectorAll('#sheet .now').length`), 1);
    assert.equal(await run(`Boolean(document.querySelector('${preview}'))`), false, '점프 뒤 원래 줄에서 재생 위치를 표시한다');
  }

  await resize(390, 844);
  await at(jumps.ds[2] - 1.9);
  await current(jumps.ds[0]);
  await until(`document.querySelectorAll('#sheet .paper-stack > .page').length > 1`, '전화 세로에서 반 줄로 나뉜 경우');
  assert.equal(await run(`Boolean(document.querySelector('${preview}'))`), false, '세로에서는 반 줄이어도 미리 보기를 감춘다');

  // 가로에서 반 줄도 같은 사진과 필기 좌표를 쓰고, 누르면 다음 차례로 간다.
  await resize(1180, 820);
  await look(...jumps.ds);
  assert.equal(await run(`(() => {
    const page = document.querySelector('${preview} .page');
    const image = page.querySelector('img').getBoundingClientRect();
    const ink = page.querySelector('.ink path').getBoundingClientRect();
    return page.querySelectorAll('.hit-bar').length === 2 &&
      Math.abs((ink.left + ink.width / 2 - image.left) / image.width - .435) < .01 &&
      Math.abs((ink.top + ink.height / 2 - image.top) / image.height - 36 / 1000 * 1800 / 700) < .01;
  })()`), true, '반 줄 필기가 사진 위의 원래 자리에 있다');
  const [from, to, time] = jumps.ds;
  await look(from, to, time);
  await tap(`${preview} [data-num="${to + 1}"]`);
  await current(to + 1);
  near([await mediaTime()], [time + 2], .5);
  await look(...jumps.dc);
  await tap('#play-toggle');
  await until(`document.querySelector('#video').paused && !document.querySelector('${preview}')`, '멈추면 미리 보기가 사라진다');
  await resize(width, height);
  await tap('#back-to-songs');
}

// 재생하지 않을 때는 한 쪽씩 보고 넘긴다.
async function sheetPages() {
  const now = () => run(`document.querySelector('#sheet .now')?.dataset.num ?? null`);
  assert.equal(await pageShown(), '1 / 2쪽');
  assert.equal(await run(`getComputedStyle(document.querySelector('#sheet')).touchAction`), 'none');
  assert.deepEqual(await run(`['#sheet-prev', '#sheet-next'].map((id) => document.querySelector(id).disabled)`), [true, false]);
  const playAt = await positions('#play-toggle');
  await scrubTo(2.5);
  await check('쪽 단위 보기');
  await tap('#sheet-next');
  assert.equal(await pageShown(), '2 / 2쪽');
  assert.deepEqual(await run(`['#sheet-prev', '#sheet-next'].map((id) => document.querySelector(id).disabled)`), [false, true]);
  assert.deepEqual(await positions('#play-toggle'), playAt);
  near([await mediaTime()], [2.5]);
  assert.equal(await now(), null);
  await check('쪽 넘김');
  await run(`document.querySelector('#video').dispatchEvent(new Event('timeupdate'))`);
  await at(3);
  assert.equal(await pageShown(), '2 / 2쪽', '시간이 바뀌어도 넘긴 쪽을 지킨다');
  await resize(height, width);
  await wait(150);
  assert.equal(await pageShown(), '2 / 2쪽', '화면을 돌려도 넘긴 쪽을 지킨다');
  await resize(width, height);
  await wait(150);
  assert.equal(await pageShown(), '2 / 2쪽');

  await run(`(() => {
    window.sheetEvents = [];
    for (const type of ['pointerdown', 'pointercancel']) document.addEventListener(type, (e) => sheetEvents.push([type, e.pointerType]));
  })()`);
  for (const touch of [false, true]) {
    const time = await mediaTime();
    await dragSheet('#sheet [data-num="11"]', 90, 8, touch);
    assert.equal(await pageShown(), '1 / 2쪽', '오른쪽으로 밀면 앞쪽');
    await dragSheet('#sheet [data-num="4"]', 90, 8, touch);
    assert.equal(await pageShown(), '1 / 2쪽', '첫 쪽에서는 더 넘어가지 않는다');
    await dragSheet('#sheet [data-num="3"]', -20, 0, touch); // 같은 마디 안에서 떼어도
    await dragSheet('#sheet [data-num="3"]', -40, 0, touch);
    await dragSheet('#sheet [data-num="3"]', -60, 80, touch);
    assert.equal(await pageShown(), '1 / 2쪽', '짧거나 세로로 민 것은 넘기지 않는다');
    await dragSheet('#sheet [data-num="4"]', -90, 8, touch);
    assert.equal(await pageShown(), '2 / 2쪽', '왼쪽으로 밀면 다음 쪽');
    assert.equal(await mediaTime(), time, '밀 때 마디가 눌리지 않는다');
  }
  assert.deepEqual(await run(`[...new Set(sheetEvents.map(String))]`), ['pointerdown,mouse', 'pointerdown,touch']);
  await tap('#sheet [data-num="11"]');
  assert.equal(await now(), '11');
  assert.equal(await pageShown(), '2 / 2쪽', '마디를 눌러도 쪽은 그대로다');
  const [x, y] = await center('#sheet [data-num="13"]');
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until(`document.querySelector('#sheet .now')?.dataset.num === '13'`, '손가락으로 짧게 누르면 그 마디로 간다');
  // Safari처럼 누른 자리보다 몇 ms 앞으로 알려 줘도 누른 마디다.
  await run(`(async () => {
    const v = document.querySelector('#video');
    await new Promise((r) => { v.onseeked = r; v.currentTime -= .004; });
  })()`);
  assert.equal(await now(), '13');
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  assert.match(await text('#tuned-label'), /7번째 줄/);
  await tap('#step-back');
  await until(`!document.querySelector('#play-toggle').disabled`);
  assert.equal(await pageShown(), '1 / 2쪽');
}

async function practice() {
  // 시험하기 쉽게 첫 박을 정확히 3초로 둔다.
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const { id } = (await repo.list()).find((s) => s.title.includes('시험'));
    const { song, bars } = await repo.load(id);
    await repo.savePractice(id, bars.map((b, i) => ({ ...b, start: 3 + i, end: b.end && 21 })), song.loop);
  })()`);
  await open();
  await openSong('시험');
  await until(`!document.querySelector('#play-toggle').disabled`);
  const layout = () => run(`(() => {
    const sheet = document.querySelector('#sheet');
    const score = sheet.querySelector('.page img').getBoundingClientRect();
    const button = document.querySelector('#play-toggle').getBoundingClientRect();
    return {
      sheet: sheet.getBoundingClientRect().height, score: [score.width, score.height],
      button: [button.x, button.y, button.width, button.height],
      visible: ['#practice > .bar', '#scrub', '#tip'].map((selector) => document.querySelector(selector).checkVisibility()),
    };
  })()`);
  await assertCurrentBar();
  await assertSpeed('', 240, 240);
  const playAt = await positions('#play-toggle');
  await check('BPM 원래');
  await tap('#slower');
  await tap('#slower');
  await assertSpeed('', 220, 240);
  assert.deepEqual(await positions('#play-toggle'), playAt);
  await check('BPM 느리게');
  await tap('#faster');
  await tap('#faster');
  await directPracticeBpm();

  await run(`document.querySelector('#practice-title').focus(); document.querySelector('#play-toggle').click()`);
  await until(`document.querySelector('#practice').matches('.playing-full') && !document.querySelector('#video').paused`);
  assert.equal(await run(`document.activeElement.id`), 'play-toggle');
  // 돌려도 재생이 끊기지 않는다.
  await resize(height, width);
  await wait(150);
  await check('돌린 화면');
  assert.equal(await run(`document.querySelector('#video').paused`), false);
  await resize(width, height);
  await wait(150);
  await tap('#play-toggle');

  // 이어진 악보에서 현재 마디가 표시되고, 마디를 눌러도 재생은 이어진다.
  await at(9.2);
  const pageBefore = await layout();
  await run(`document.querySelector('#scrub').focus(); document.querySelector('#play-toggle').click()`);
  await until(`document.querySelector('#practice').matches('.playing-full') && !document.querySelector('#video').paused`);
  assert.equal(await run(`document.activeElement.id`), 'play-toggle');
  const pageFull = await layout();
  assert.ok(pageFull.sheet > pageBefore.sheet);
  assert.ok(pageFull.score.every((size, i) => size >= pageBefore.score[i]));
  near(pageFull.button, pageBefore.button, 2);
  assert.deepEqual(pageFull.visible, [false, false, false]);
  await assertCurrentBar(7, 6);
  await check('크게 보기 악보');
  assert.equal(await run(`document.querySelectorAll('#sheet .ln, #sheet .in').length`), 0);
  await tap('#sheet [data-bar="6"]');
  await until(`document.querySelector('#practice').matches('.playing-full') && !document.querySelector('#video').paused &&
    document.querySelector('#sheet .hit-bar.now[data-bar="6"]')`, '마디를 눌러 이동해도 크게 보기에서 재생');
  assert.deepEqual(await layout(), pageFull);
  await at(9.2);
  await until(`document.querySelector('#sheet .hit-bar.now[data-num="8"]')`);
  await assertCurrentBar(8, 7);
  await run(`window.practiceImages = [...document.querySelectorAll('#sheet .page img')]`);
  assert.equal(await run(`practiceImages.length`), 2);
  await at(16.8);
  await until(`document.querySelector('#sheet .hit-bar.now[data-num="15"]')`);
  assert.equal(await run(`[...document.querySelectorAll('#sheet .page img')].every((img, i) => img === practiceImages[i])`), true);
  await assertCurrentBar(15, 14);
  await tap('#play-toggle');
  assert.equal(await run(`document.querySelector('#practice').matches('.playing-full')`), false);
  await at(9.2);
  // 가로에서 멈춘 쪽이 다르면 잘라 낸 사진 크기는 다르다.
  assert.deepEqual({ ...await layout(), score: null }, { ...pageBefore, score: null }, '멈추면 악보 자리와 조작부가 돌아온다');
  await at(22);
  await assertCurrentBar();
  await run(`(() => { const s = document.querySelector('#scrub'); s.value = 4; s.dispatchEvent(new Event('input')); })()`);
  await tap('[data-bar="5"]');
  assert.ok(Math.abs(await run(`document.querySelector('#video').currentTime`) - 8) < 0.01, '마디를 누르면 그리로 간다');
  await open();
  await openSong('시험');
  await until(`!document.querySelector('#play-toggle').disabled`);
  assert.equal(await run(`document.querySelector('#sheet').matches('.whole')`), true);
  await at(9.2);
  await tap('#play-toggle');

  // 두 번째~세 번째 줄 반복: 두 줄 안이므로 악보가 고정된다.
  await tap('#loop-toggle');
  assert.equal(await run(`document.querySelector('#video').paused`), true);
  assert.equal(await run(`document.querySelector('#sheet').matches('.pick') && !document.querySelector('#practice').matches('.playing-full')`), true);
  await tap('[data-bar="6"]');
  await tap('[data-bar="7"]');
  assert.deepEqual(await run(`[...document.querySelectorAll('#sheet .hit-bar.in')].map((n) => n.dataset.num)`), ['7', '8']);
  assert.match(await text('#tip'), /7–8번 마디를 골랐습니다/);
  await check('마디 고르는 중');
  await run(`(() => { const s = document.querySelector('#scrub'); s.value = 4; s.dispatchEvent(new Event('input')); })()`);
  await until(`document.querySelector('[data-bar="5"]')`);
  await tap('[data-bar="5"]');
  for (let i = 0; i < 3; i++) await tap('#slower');
  await tap('#play-toggle');
  assert.match(await text('#tip'), /6–8번 마디 반복 중/);
  assert.equal(await run(`!document.querySelector('#tip').checkVisibility() && !document.querySelector('#sheet').matches('.pick')`), true);
  await assertSpeed('', 210, 240);
  await check('반복 재생');
  const { song } = await stored('<b>시험</b> 곡');
  await scrubTo(song.loop.b - 0.3);
  const loopScroll = await run(`document.querySelector('#sheet').scrollTop`);
  await until(`document.querySelector('#scrub').valueAsNumber < ${song.loop.a + 0.5}`, '반복 처음으로');
  assert.equal(await run(`document.querySelector('#sheet').scrollTop`), loopScroll);
  assert.equal(await run(`document.querySelector('#video').playbackRate`), 210 / 240);
  await tap('#play-toggle');

  await open();
  await openSong('시험');
  await until(`!document.querySelector('#play-toggle').disabled`);
  assert.match(await text('#tip'), /6–8번 마디 반복 중/, '반복은 다시 열어도 그대로');
  await tap('#loop-toggle');
  assert.equal(await text('#tip'), '마디를 꾹 눌러 약한 마디를 지정하세요.');

  // BPM 곡은 줄을 고쳐도 첫 박에서 다시 계산하고, 더 치지 않는다.
  const before = await stored('<b>시험</b> 곡');
  await tap('#open-fix');
  await check('고치기');
  await closeBackdrop('#fix-dialog');
  assert.equal(await run(`document.querySelector('#practice').checkVisibility()`), true);
  await tap('#open-fix');
  await tap('#fix-lines');
  assert.deepEqual(await countControlsVisible(), [false, false, false]);
  assert.equal(await text('#count-hint'), '줄을 누르면 마디 수를 고칩니다');
  assert.equal(await run(`document.querySelector('#count-hint').checkVisibility()`), true);
  const unpicked = await lineBar();
  await check('아래 바 고치기');
  await touchPaper(0.5, row(1));
  assert.equal(await text('#count-label'), '2번째 줄');
  assert.deepEqual(await countControlsVisible(), [true, true, true]);
  assert.match(await text('#step-help'), /점선을 끌면 마디 폭을 바꿉니다/);
  assert.equal(await run(`getComputedStyle(document.querySelector('#bar-count')).borderColor ===
    getComputedStyle(document.querySelector('.box.picked')).borderColor`), true);
  assert.equal(await text('#open-groups'), '칸 나누기');
  await lineBar();
  await check('아래 바 줄 고름');
  await wait(410);
  await touchPaper(0.5, row(1));
  assert.deepEqual(await lineBar(), unpicked);
  assert.deepEqual(await countControlsVisible(), [false, false, false]);
  await run(`document.querySelectorAll('.box button')[1].click()`);
  await tap('#step-back');
  assert.deepEqual((await stored('<b>시험</b> 곡')).bars, before.bars, '완료 전에는 원본 그대로');
  await tap('#toast button');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  near(startsOf(await stored('<b>시험</b> 곡')), Array.from({ length: 16 }, (_, i) => 3 + i));
  await tap('#open-fix');
  await tap('#fix-lines');
  await touchPaper(0.5, row(1));
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const after = await stored('<b>시험</b> 곡');
  near(startsOf(after), startsOf(after).map((_, i) => 3 + i));
  await run(`document.querySelector('[data-bar="7"]').scrollIntoView({ block: 'nearest' })`);
  await tap('[data-bar="7"]');
  await reviewPlayback({ index: 7, beats: 4, bpm: 217, checkLayout: true });

  // BPM을 바꾸다 나오면 그대로이고, 첫 박 다시 치기도 저장 전에는 원본을 건드리지 않는다.
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  await tap('#sync-slower');
  await tap('#sync-slower');
  await assertSpeed('sync-', 220, 240);
  const syncButtons = await positions('#sync-slower', '#sync-faster');
  await typeBpm(200);
  await assertSpeed('sync-', 183, 200);
  assert.deepEqual(await positions('#sync-slower', '#sync-faster'), syncButtons);
  await tap('#sync-rate .original');
  await assertSpeed('sync-', 200, 200);
  await typeBpm(125);
  await checkDial('sync-', 125);
  // 고치기에서는 두 번 누르면 고치기를 열었을 때의 값으로 간다.
  await tap('#beats-less');
  await run(`document.querySelector('#first-more').scrollIntoView({ block: 'nearest' })`);
  await tap('#first-more');
  await run(`document.querySelector('#bpm').scrollIntoView({ block: 'nearest' })`);
  const [openFirst, openCount] = [3, await run(`document.querySelector('#tuned-count').value`)];
  await tapTwice('#bpm', true);
  assert.equal(await run(`document.querySelector('#bpm').value`), '240');
  // 알림이 떠 있어도 고치는 버튼을 덮지 않는다.
  assert.deepEqual(await run(`(() => {
    const toast = document.querySelector('#toast').getBoundingClientRect();
    const body = document.querySelector('.body[data-step="sync"]').getBoundingClientRect();
    return [...document.querySelectorAll('#step button, #step input')].filter((node) => {
      const box = node.getBoundingClientRect();
      const inside = node.closest('.body') ? body : { top: 0, bottom: innerHeight };
      return node.checkVisibility() && Math.max(box.top, inside.top) < Math.min(box.bottom, inside.bottom, toast.bottom) &&
        Math.min(box.bottom, inside.bottom) > toast.top && box.left < toast.right && box.right > toast.left;
    }).map((node) => node.id);
  })()`), []);
  await check('맞추기 확인의 알림');
  await tapTwice('#beats', true);
  assert.equal(await text('#beats'), '4박');
  await hideToast();
  await tapTwice('#first', true);
  assert.equal(await firstValue(), openFirst);
  await typeCount('#tuned-count', 7);
  await tapTwice('#tuned-count', true);
  assert.equal(await run(`document.querySelector('#tuned-count').value`), openCount);
  await tap('#toast button');
  assert.equal(await run(`document.querySelector('#tuned-count').value`), '7');
  await tapTwice('#tuned-count');
  await hideToast();
  for (const selector of ['#bpm', '#beats', '#first', '#tuned-count']) await tapTwice(selector);
  assert.equal(await run(`document.querySelector('#toast').hidden`), true, '이미 원래 값이면 아무 일도 없다');
  await typeBpm(200);
  await tap('#first-more');
  await run(`document.querySelector('#sync-redo').scrollIntoView({ block: 'nearest' })`);
  await tap('#sync-redo');
  assert.equal(await run(`document.querySelector('#pad').checkVisibility()`), true);
  await tap('#step-back');
  assert.deepEqual(await stored('<b>시험</b> 곡'), after);
  await tap('#open-fix');
  await tap('#fix-lines');
  await run(`document.querySelectorAll('.box button')[3].click()`);
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  assert.deepEqual((await stored('<b>시험</b> 곡')).song.tempo, { bpm: 240, beats: 4 }, '취소한 BPM이 섞이지 않는다');
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  await typeBpm(200);
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const faster = startsOf(await stored('<b>시험</b> 곡'));
  near(faster, faster.map((_, i) => 3 + i * 1.2));
  await tap('#back-to-songs');
}

async function lineMoves() {
  const title = '상자를 옮길 곡';
  const first = [0.16, 0.12, 0.58, 0.14];
  const second = [0.1, 0.48, 0.65, 0.1];
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const pages = await Promise.all([0, 1].map(async () => ({ id: crypto.randomUUID(), mime: 'image/png', blob: await makePage() })));
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(45) };
    const lines = [${JSON.stringify(first)}, ${JSON.stringify(second)}].map(([x, y, w, h], i) =>
      ({ pageId: pages[0].id, x, y, w, h, count: i ? 4 : 12, start: null }));
    await repo.addAll([{ song: { id: crypto.randomUUID(), title: '${title}', pageIds: pages.map(({ id }) => id),
      mediaId: media.id, loop: { a: null, b: null, rate: 1, prepSec: 0 }, draft: { lines } }, assets: [...pages, media], bars: [] }]);
  })()`);
  await open();
  await openSong(title);
  await until(`document.querySelector('#paper').checkVisibility()`);
  const box = (i = 0) => run(`(() => {
    const { style } = document.querySelectorAll('#boxes .box')[${i}];
    return [style.left, style.top, style.width, style.height].map((value) => parseFloat(value) / 100);
  })()`);
  const picked = () => run(`document.querySelectorAll('#boxes .box.picked').length`);
  const counts = async () => (await stored(title)).song.draft.lines.map(({ count }) => count);
  const start = await paperAt(0.4, 0.19);
  const [x, y] = start.map(Math.round);
  await mouse('mousePressed', [x, y]);
  await mouse('mouseMoved', [x + 8, y]);
  await mouse('mouseReleased', [x + 8, y]);
  assert.equal(await picked(), 1);
  near(await box(), first, 0.001);

  const dest = await paperAt(0.46, 0.29);
  const moved = [0.22, 0.22, 0.58, 0.14];
  await mouse('mousePressed', await paperAt(0.4, 0.19));
  await mouse('mouseMoved', dest);
  near(await box(), moved, 0.004);
  assert.equal(await picked(), 1);
  assert.equal(await boxCount(), 2);
  await check('고른 줄 이동 미리보기');
  await mouse('mouseReleased', dest);
  assert.equal(await picked(), 0);
  assert.equal(await text('#toast span'), '1번째 줄을 옮겼습니다.');
  for (const [w, h] of [[820, 1180], [320, 700], [1180, 820]]) {
    await resize(w, h);
    await toastClear();
  }
  await resize(width, height);
  await check('줄 이동 뒤 되돌리기 위치');
  await tap('#toast button');
  near(await box(), first, 0.001);

  await put(true, 'Pressed', await paperAt(0.4, 0.19));
  await put(true, 'Moved', await paperAt(0.46, 0.37));
  assert.equal(await picked(), 1);
  await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  near(await box(), first, 0.001);
  assert.equal(await picked(), 0);

  await dragPaper(0.4, 0.19, 0.4, 0.55);
  near(await box(), first, 0.001);
  assert.equal(await text('#toast span'), '다른 줄과 겹쳐서 위치를 그대로 두었습니다.');
  await toastClear();
  await hideToast();

  await mouse('mousePressed', start);
  await mouse('mouseMoved', dest);
  await mouse('mouseReleased', start);
  near(await box(), first, 0.001);
  assert.equal(await picked(), 0);
  assert.equal(await run(`document.querySelector('#toast').hidden`), true);

  // 떼는 순간에만 8px을 넘어도 옮긴다. 바로 이어서 한 번 눌러도 크기 조절로 들어가지 않는다.
  const [left] = await paperAt(0, 0);
  const [right] = await paperAt(1, 1);
  await mouse('mousePressed', start);
  await mouse('mouseReleased', [start[0] + 9, start[1]]);
  await touchPaper(0.4, 0.19);
  assert.equal(await resizeState(), 0);
  assert.equal(await picked(), 1);
  near(await box(), [first[0] + 9 / (right - left), ...first.slice(1)], 0.003);
  await tap('#toast button');
  near(await box(), first, 0.001);
  await dragPaper(0.4, 0.19, 0.46, 0.29);
  assert.equal(await picked(), 0);
  await open();
  await openSong(title);
  await until(`document.querySelector('#paper').checkVisibility()`);
  near(await box(), moved, 0.004);
  assert.deepEqual(await counts(), [12, 4]);
  await check('옮긴 줄 저장 후 다시 열기');

  await pickResize(0.4, 0.29);
  await dragHandle('left', 0.04, 0);
  await tap('#toast button');
  await touchPaper(0.4, 0.77);
  await touchPaper(0.4, 0.77);
  near(await box(2), [second[0], 0.72, ...second.slice(2)], 0.004);
  assert.deepEqual(await counts(), [12, 4, 4]);
  await tap('#boxes .box[data-line="2"] button');

  await pickResize(0.4, 0.29);
  await dragHandle('left', 0.04, 0);
  await dragHandle('bottom', 0, 0.04);
  const [nextX, , nextW, nextH] = await box();
  await touchPaper(0.4, 0.77);
  await touchPaper(0.4, 0.77);
  near(await box(2), [nextX, 0.77 - nextH / 2, nextW, nextH], 0.004);
  assert.deepEqual(await counts(), [12, 4, 4]);
  await toastClear();
  await check('크기를 맞춘 뒤 다음 줄 표시');

  await tap('#boxes .box[data-line="2"] button');
  await pickResize(0.4, 0.29);
  const beforeMove = await box();
  await dragPaper(0.4, 0.29, 0.4, 0.53);
  assert.equal(await text('#toast span'), '다른 줄과 겹쳐서 위치를 그대로 두었습니다.');
  near(await box(), beforeMove, 0.004);
  assert.equal(await resizeState(), 4);
  await dragPaper(0.4, 0.29, 0.4, 0.66);
  assert.equal(await text('#step-title'), '2번째 줄 크기를 바꿉니다', `${await text('#toast span')} ${JSON.stringify([await box(0), await box(1)])}`);
  await tap('#toast button');
  assert.equal(await text('#step-title'), '1번째 줄 크기를 바꿉니다');
  near(await box(), beforeMove, 0.004);
  await dragPaper(0.4, 0.29, 0.4, 0.66);
  await dragHandle('right', 0.04, 0);
  near(await box(1), [beforeMove[0], beforeMove[1] + 0.37, beforeMove[2] + 0.04, beforeMove[3]], 0.004);
  assert.equal(await resizeState(), 4);
  await tap('#toast button');
  assert.equal(await text('#step-title'), '2번째 줄 크기를 바꿉니다');
  await tap('#step-exit');
}

async function barWidths() {
  const draft = '마디 폭을 조절하는 곡';
  const repeated = '큰 칸과 도돌이표가 있는 곡';
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const { splitBox } = await import('./timing.js');
    const make = async (title, ready) => {
      const id = crypto.randomUUID();
      const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage() };
      const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(40) };
      const line = { pageId: page.id, x: .1, y: .2, w: .8, h: .12, count: 4 };
      const song = { id, title, pageIds: [page.id], mediaId: media.id, loop: { a: null, b: null, rate: 1, prepSec: 0 } };
      if (!ready) return { song: { ...song, draft: { lines: [{ ...line, start: null }] } }, assets: [page, media], bars: [] };
      const cells = splitBox(line, 4);
      const marks = [{ bar: 0, kind: 'start' }, { bar: 3, kind: 'repeat' }];
      const bars = [...cells, ...cells].map((cell, i) => ({ ...cell, pageId: page.id, songId: id,
        id: crypto.randomUUID(), start: 2 + i * 2, end: i === 7 ? 18 : null, joinsNext: true }));
      return { song: { ...song, tempo: { bpm: 120, beats: 4 }, score: { lines: [{ ...line, cells, groups: [2, 2], marks }] } },
        assets: [page, media], bars };
    };
    await repo.addAll([await make('${draft}', false), await make('${repeated}', true)]);
  })()`);
  await open();
  await openSong(draft);
  const edges = () => run(`[...document.querySelectorAll('.box u')].map(({ style }) => parseFloat(style.left))`);
  const edgeAt = (index) => run(`(() => {
    const r = document.querySelectorAll('.box u')[${index}].getBoundingClientRect();
    return [r.left, r.top + r.height / 2];
  })()`);
  const pull = async (index, dx, dy, finish = true) => {
    const [x, y] = await edgeAt(index);
    await put(true, 'Pressed', [x, y]);
    await put(true, 'Moved', [x + dx, y + dy]);
    if (finish) await put(true, 'Released', [x + dx, y + dy]);
  };
  const uniform = [25, 50, 75];
  const pick = () => touchPaper(0.34, 0.26);
  const line = async () => (await stored(draft)).song.score?.lines[0];
  await pick();
  assert.equal(await run(`document.querySelectorAll('.box u.bar-edge').length`), 3);
  await pull(1, 18, 0, false);
  const preview = await edges();
  assert.ok(preview[1] > 50);
  near(preview, [25, preview[1], 75], 1e-6);
  await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  near(await edges(), uniform, 1e-6);
  await pull(1, 18, 0);
  assert.equal(await text('#toast span'), '마디 폭을 바꿨습니다.');
  near(await edges(), preview, 1e-6);
  near([await lineWidth()], [0.8], 1e-6);
  const savedCells = (await line()).cells;
  assert.deepEqual((await stored(draft)).song.draft.lines.map(({ start }) => start), [null]);

  await open();
  await openSong(draft);
  near(await edges(), preview, 1e-6);
  await pick();
  assert.equal(await text('#open-groups'), '똑같이 나누기');
  await resize(375, 812);
  const [barCount, equalize] = await positions('#bar-count', '#open-groups');
  assert.ok(equalize.left >= barCount.left && equalize.right <= barCount.right && barCount.right <= 375);
  await resize(width, height);
  await tap('#open-groups');
  assert.equal(await text('#open-groups'), '칸 나누기');
  assert.equal(await line(), undefined);
  near(await edges(), uniform, 1e-6);
  await tap('#toast button');
  assert.deepEqual((await line()).cells, savedCells);

  await typeCount('#count', 5);
  assert.equal(await line(), undefined);
  await typeCount('#count', 4);
  assert.deepEqual((await line()).cells, savedCells);
  await typeCount('#count', 5);
  await pull(1, 18, 0);
  const newEdges = await edges();
  await typeCount('#count', 4);
  near(await edges(), uniform, 1e-6);
  await typeCount('#count', 5);
  near(await edges(), newEdges, 1e-6);

  await pull(1, 0, 20);
  assert.equal(await text('#toast span'), '1번째 줄을 옮겼습니다.');
  near(await edges(), newEdges, 1e-4);
  await tap('#toast button');
  const point = await edgeAt(1);
  for (let i = 0; i < 2; i++) {
    await put(true, 'Pressed', point);
    await put(true, 'Released', point);
    if (!i) assert.equal(await run(`document.querySelectorAll('.box.picked').length`), 1);
  }
  assert.equal(await resizeState(), 4);
  await tap('#step-exit');

  await openSong(repeated);
  await until(`!document.querySelector('#open-fix').disabled`);
  await tap('#open-fix');
  await tap('#fix-lines');
  await pick();
  assert.equal(await run(`document.querySelectorAll('.box u.bar-edge.group-edge').length`), 1);
  assert.equal(await run(`document.querySelectorAll('.box u.bar-edge').length`), 1);
  const before = await stored(repeated);
  await pull(1, 18, 0);
  const [first, middle, last] = await edges();
  assert.ok(middle > 50);
  near([first, last], [middle / 2, (middle + 100) / 2], 1e-4);
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const after = await stored(repeated);
  const times = ({ bars }) => bars.map(({ id, start, end }) => [id, start, end]);
  assert.deepEqual(times(after), times(before));
  const widths = after.song.score.lines[0].cells.map(({ w }) => w);
  near(after.bars.map(({ w }) => w), [...widths, ...widths], 1e-8);
  const retimed = ({ song, bars }) => run(`(async () => {
    const { expand } = await import('./repeats.js');
    const { timeLines } = await import('./timing.js');
    return timeLines(expand(${JSON.stringify(song.score.lines)}), ${bars[0].start}, ${JSON.stringify(song.tempo)})
      .map(({ start, end }) => [start, end]);
  })()`);
  assert.deepEqual(await retimed(after), await retimed(before));
  await tap('#back-to-songs');
}

async function groupedLine() {
  const title = '칸마다 마디 수가 다른 곡';
  const starts = [2, 3.2, 4.1, 5.6, 6.3, 8, 9.1, 10];
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const pages = await Promise.all([0, 1].map(async () => ({ id: crypto.randomUUID(), mime: 'image/png', blob: await makePage() })));
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(40) };
    const id = crypto.randomUUID();
    const bars = ${JSON.stringify(starts)}.map((start, i) => ({ id: crypto.randomUUID(), songId: id, pageId: pages[0].id,
      x: .1 + i * .1, y: .23, w: .1, h: .15, start, end: i === 7 ? 12 : null, joinsNext: true }));
    await repo.addAll([{ song: { id, title: '${title}', pageIds: pages.map(({ id }) => id), mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 } }, assets: [...pages, media], bars }]);
  })()`);
  await open();
  await openSong(title);
  const fix = async (part) => {
    await until(`!document.querySelector('#open-fix').disabled`);
    await tap('#open-fix');
    await tap('#fix-' + part);
  };
  const choose = async (x) => {
    const point = await paperAt(x, 0.30);
    await mouse('mousePressed', point);
    await mouse('mouseReleased', point);
    await wait(60);
  };
  const counts = () => run(`[...document.querySelectorAll('.group-cell')].map((cell) => Number(cell.ariaLabel.match(/ (\\d+)마디/)[1]))`);
  const line = async () => (await stored(title)).song.score.lines[0];
  await fix('lines');
  await choose(0.3);
  await tap('#open-groups');
  assert.deepEqual(await counts(), [8]);
  await typeCount('#count', 1);
  await tap('#split-group');
  assert.deepEqual(await counts(), [1, 1]);
  await typeCount('#count', 63);
  assert.equal(await run(`document.querySelector('#count-more').disabled`), true);
  await typeCount('#count', 64);
  await choose(0.7);
  assert.deepEqual(await counts(), [63, 1]);
  assert.equal(await run(`document.querySelector('#split-group').disabled`), true);
  await dragPaper(0.2, 0.5, 0.8, 0.6);
  assert.equal(await boxCount(), 1);
  assert.equal(await run(`document.querySelector('#pager').hidden && document.querySelector('#open-marks').hidden`), true);
  await tap('#step-back');
  assert.equal(await text('#open-groups'), '칸 나누기');

  await tap('#open-groups');
  await tap('#split-group');
  await choose(0.7);
  await tap('#split-group');
  await typeCount('#count', 3);
  await choose(0.8);
  await typeCount('#count', 1);
  assert.equal(await text('#count-label'), '3번째 칸');
  assert.deepEqual(await counts(), [4, 3, 1]);
  const paperHeight = (await paperAt(0, 1))[1] - (await paperAt(0, 0))[1];
  await dragPaper(0.5, 0.38 + 22 / paperHeight, 0.43, 0.38 + 22 / paperHeight);
  for (const [w, h] of [[375, 812], [820, 1180], [1180, 820]]) {
    await resize(w, h);
    const [split, merge] = await positions('#split-group', '#merge-group');
    assert.equal(split.top, merge.top);
    assert.ok(split.left >= 0 && merge.right <= w);
    await check('칸 고치기 버튼과 손잡이');
  }
  await resize(width, height);
  await tap('#step-next');
  assert.equal(await text('#group-summary'), '8마디 · 3칸');
  assert.deepEqual(await countControlsVisible(), [false, false, false]);
  await toastClear();
  await tap('#open-groups');
  await choose(0.8);
  await tap('#merge-group');
  await tap('#merge-group');
  await tap('#step-next');
  assert.equal(await text('#open-groups'), '칸 나누기');
  await tap('#toast button');
  assert.equal(await text('#group-summary'), '8마디 · 3칸');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const saved = await stored(title);
  assert.deepEqual(startsOf(saved), starts);
  assert.deepEqual((await line()).groups, [4, 3, 1]);
  assert.equal((await line()).marks, undefined);
  near([saved.bars[4].x, saved.bars[7].x], [0.43, 0.7], 0.008);
  near(saved.bars.map(({ w }) => w), (await line()).cells.map(({ w }) => w), 1e-8);
  await open();
  await openSong(title);
  await until(`!document.querySelector('#play-toggle').disabled`);
  await scrubTo(starts[1] + 0.05);
  await until(`document.querySelector('.group-progress')?.textContent === '4마디 중 2'`);
  await tap('#play-toggle');
  await until(`document.querySelector('#sheet').matches('.continuous') && document.querySelector('.group-progress')?.textContent === '4마디 중 2'`);
  await tap('#play-toggle');
  await fix('sync');
  await ready();
  assert.equal(await run(`document.querySelector('#tuned-count').disabled`), true);
  await typeCount('#tuned-count', 7);
  assert.equal(await run(`document.querySelector('#tuned-count').value`), '8');
  await typeBpm(240);
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);

  await fix('marks');
  for (const [bar, kind] of [[2, 'start'], [6, 'repeat']]) {
    await tap(`[data-cell="0-${bar}"]`);
    await run(`document.querySelector('[data-kind="${kind}"]').scrollIntoView({ block: 'center' })`);
    await tap(`[data-kind="${kind}"]`);
    await tap('#close-mark');
  }
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  await fix('lines');
  await choose(0.3);
  await tap('#open-groups');
  await typeCount('#count', 2);
  await tap('#step-next');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  assert.deepEqual((await line()).marks, [{ bar: 1, kind: 'start' }, { bar: 4, kind: 'repeat' }]);
  const repeated = await stored(title);
  await scrubTo(repeated.bars[5].start + 0.05);
  await until(`document.querySelector('.group-progress')?.textContent === '2마디 중 2'`);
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
      await make('옛 곡', [1, 3.2, 5, 8, 10, 13, 15, 18, 20, 24], .12, { a: 3.2, b: 8, rate: .8, prepSec: 2, view: 'song' }),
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
  assert.equal(await run(`document.querySelector('#sheet').matches('.whole:not(.continuous)')`), true);
  await assertSpeed('', 77, 96);
  assert.deepEqual(await stored('옛 곡'), before, '열기만 하면 아무것도 바꾸지 않는다');
  await tap('#loop-toggle');
  await at(9.6); // 직접 정한 끝과 다음 마디 사이
  await assertCurrentBar();
  await scrubTo(16);
  await assertCurrentBar(7, 6);

  await check('옛 곡 연습');
  await tap('#open-fix');
  await tap('#fix-lines');
  await tap('#step-next');
  assert.deepEqual((await stored('옛 곡')).bars, before.bars);
  // 이미 손으로 맞춘 곡의 저장된 마디를, 시각과 ID를 유지한 채 옮긴다.
  await tap('#open-fix');
  await tap('#fix-lines');
  const boxes = await boxCount();
  const originalWidth = await lineWidth();
  await pickResize(0.45, 0.15);
  assert.equal(await text('#step-title'), '1번째 줄 크기를 바꿉니다');
  assert.equal(await run(`document.querySelectorAll('#boxes .box button:not(.resize-handle)').length`), 0);
  await check('줄 크기 손잡이');
  await typeCount('#count', 2);
  assert.equal(await resizeState(), 4);
  await touchPaper(0.45, 0.15);
  assert.equal(await resizeState(), 4);
  await check('줄 안을 누른 뒤');
  await dragHandle('right', -0.08, 0, async () => {
    near([await lineWidth()], [originalWidth - 0.08]);
    assert.equal(await boxCount(), boxes);
  });
  near([await lineWidth()], [originalWidth - 0.08]);
  assert.equal(await text('#toast span'), '줄 크기를 바꿨습니다.');
  await check('줄 크기를 바꾼 뒤');
  await touchPaper(0.25, 0.29);
  assert.equal(await resizeState(), 0);
  assert.deepEqual(await countControlsVisible(), [false, false, false]);
  assert.equal(await boxCount(), boxes);
  await check('악보 빈 곳에서 크기 바꾸기 종료');
  await tap('#toast button');
  near([await lineWidth()], [originalWidth]);
  await check('줄 크기 되돌리기');

  await pickResize(0.45, 0.15);
  await dragPaper(0.25, 0.29, 0.75, 0.32);
  assert.equal(await resizeState(), 0);
  assert.equal(await boxCount(), boxes);
  await check('크기 조절 밖에서 끌어도 새 줄 없음');

  await pickResize(0.45, 0.15);
  await dragHandle('bottom', 0, 0.35);
  assert.match(await text('#toast span'), /겹쳐서/);
  assert.equal(await resizeState(), 4);
  near([await lineWidth()], [originalWidth]);
  near([await run(`parseFloat(document.querySelector('#boxes .box').style.height) / 100`)], [0.125]);
  assert.equal(await boxCount(), boxes);
  await check('다른 줄과 겹친 크기 되돌림');
  await touchPaper(0.45, 0.45);
  assert.equal(await resizeState(), 0);
  assert.deepEqual(await countControlsVisible(), [false, false, false]);
  assert.equal(await boxCount(), boxes);
  await check('다른 줄을 눌러 크기 바꾸기 종료');

  await pickResize(0.45, 0.15);
  await pressAt([3, (await paperAt(0, 0.6))[1]]);
  assert.equal(await resizeState(), 0);
  assert.deepEqual(await countControlsVisible(), [false, false, false]);
  assert.equal(await boxCount(), boxes);
  await check('바탕에서 크기 바꾸기 종료');

  await pickResize(0.45, 0.15);
  await run(`document.querySelector('[data-edge="right"]').focus()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft' });
  near([await lineWidth()], [originalWidth - 0.01], 0.001);
  await check('방향키로 줄 크기 조절');
  await dragHandle('right', -0.07, 0);
  const resizedWidth = await lineWidth();
  near([resizedWidth], [originalWidth - 0.08]);
  assert.deepEqual((await stored('옛 곡')).bars, before.bars, '완료 전에는 저장된 마디가 그대로다');
  await check('크기를 바꾼 옛 곡 저장 전');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const resized = await stored('옛 곡');
  await check('크기를 바꾼 옛 곡 저장 후');
  near(resized.bars.slice(0, 2).flatMap(({ x, y, w, h }) => [x, y, w, h]), before.bars.slice(0, 2).flatMap(({ x, y, w, h }) => [
    0.06 + (x - 0.06) * resizedWidth / originalWidth, y, w * resizedWidth / originalWidth, h,
  ]), 0.001);
  // 끝이 없던 마지막 마디는 저장할 때 끝이 채워진다.
  const times = ({ bars }) => bars.map(({ id, start, end }, i) => [id, start, i < bars.length - 1 && end]);
  assert.deepEqual(times(resized), times(before));
  assert.deepEqual(resized.bars.slice(2, -1), before.bars.slice(2, -1));
  // 줄마다 손으로 맞춘 곡: 줄을 지워도 나머지 시각은 그대로, 첫 박을 옮기면 간격 그대로 함께 움직인다.
  await tap('#open-fix');
  await tap('#fix-lines');
  await run(`document.querySelectorAll('.box button')[1].click()`);
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const fewer = await stored('옛 곡');
  assert.deepEqual(startsOf(fewer), startsOf(before).filter((_, i) => i < 2 || i > 3));
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  assert.equal(await run(`document.querySelector('#step-next').disabled`), false);
  await assertSpeed('sync-', 96, 96);
  await check('손으로 맞춘 곡의 첫 박');
  await typeBpm(100);
  await tap('#step-back');
  assert.deepEqual(await stored('옛 곡'), fewer, 'BPM을 적다 나오면 그대로');
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  await setFirst(3.5);
  await run(`document.querySelector('#first').blur()`);
  await check('손으로 맞춘 곡에 첫 박 초 입력');
  await tap('#first-more');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const moved = await stored('옛 곡');
  near(startsOf(moved), startsOf(fewer).map((start) => start - fewer.bars[0].start + 3.55), 0.001);
  assert.equal(moved.song.tempo, undefined);
  // 빈 줄이 생기면 BPM만 물어보고 나머지를 채운다.
  await tap('#open-fix');
  await tap('#fix-lines');
  await touchPaper(0.5, 0.46);
  await tap('#step-next');
  await ready();
  assert.equal(await run(`document.querySelector('#sync-play').checkVisibility()`), false);
  await typeBpm(120);
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const filled = startsOf(await stored('옛 곡'));
  near(filled, filled.map((_, i) => 3.55 + i * 2));
  await tap('#back-to-songs');
  await openSong('두꺼운 줄');
  await until(`!document.querySelector('#play-toggle').disabled`);
  await check('두꺼운 줄');
  await tap('#back-to-songs');
  await openSong('마디 없는 곡');
  assert.match(await text('#step-title'), /1번째 줄/);
  await touchPaper(0.5, 0.3);
  await tap('#step-exit');
}

// 펜으로만 써지고, 곡마다 남는다.
async function penNotes() {
  await run(`localStorage.setItem('drum-practice.click', '{"lead":false}')`);
  const title = '필기하는 두 쪽';
  await seedTwoPageSong(title);
  await open();
  await openSong(title);
  await practiceReady();
  const notes = () => run(`(async () => {
    const { openRepo } = await import('./db.js');
    const repo = await openRepo();
    const { notes } = (await repo.list()).find(({ title }) => title === ${JSON.stringify(title)});
    return Object.values(notes ?? {}).flat();
  })()`);
  const saved = async (count) => {
    for (let i = 0; i < 40; i++) {
      if ((await notes()).length === count) return;
      await wait(50);
    }
    assert.equal((await notes()).length, count);
  };
  const shownInk = () => run(`document.querySelectorAll('#sheet .ink path').length`);
  const write = async (points, force = () => 0.5, pointerType = 'pen') => {
    const send1 = (type, [x, y], i) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1, pointerType, force: force(i / points.length) });
    await send1('mousePressed', points[0], 0);
    for (const [i, point] of points.entries()) await send1('mouseMoved', point, i);
    await send1('mouseReleased', points.at(-1), points.length);
    await wait(60);
  };
  // 사진(쪽 전체) 기준으로 필기할 위치를 짚는다.
  const at = (fx, fy) => run(`(() => { const r = document.querySelector('#sheet .page img').getBoundingClientRect(); return [r.x + r.width * ${fx}, r.y + r.height * ${fy}]; })()`);
  const row = async (from, to, y) => {
    const [a, b] = [await at(from, y), await at(to, y)];
    return Array.from({ length: 30 }, (_, i) => [a[0] + (b[0] - a[0]) * i / 29, a[1] + 4 * Math.sin(i)]);
  };
  const time = () => run(`document.querySelector('#scrub').value`);
  const hidden = () => run(`document.querySelector('#pen-tools').hidden`);

  // 손가락과 마우스로는 써지지 않는다.
  assert.equal(await hidden(), true);
  await write(await row(0.2, 0.3, 0.02), undefined, 'mouse');
  assert.deepEqual([await shownInk(), await hidden()], [0, true]);

  // 펜: 세게 누를수록 굵고, 마디를 누른 것으로 치지 않는다.
  const before = await time();
  await write(await row(0.1, 0.8, 0.12), (x) => 0.05 + 0.95 * x);
  await saved(1);
  const [{ color, points }] = await notes();
  assert.equal(color, '#d3261c');
  assert.ok(points.at(-1)[2] > 3 * points[0][2], `굵기 ${points[0][2]} → ${points.at(-1)[2]}`);
  assert.ok(Math.abs(points[0][0] - 100) < 2 && Math.abs(points.at(-1)[0] - 800) < 2, '쓴 자리에 남는다');
  assert.equal(await time(), before, '펜으로 마디 위에 써도 음악 위치는 그대로다');
  assert.equal(await hidden(), false);
  await check('필기');

  await tap('[data-ink="#1759c4"]');
  await write(await row(0.3, 0.5, 0.3));
  await saved(2);
  assert.equal((await notes())[1].color, '#1759c4');
  await tap('[data-ink=""]');
  await write([await at(0.4, 0.27), await at(0.4, 0.33)]);
  await saved(1);
  await tap('#pen-undo');
  await saved(2);
  assert.equal(await shownInk(), 2);

  // 재생 화면에도 같은 자리에 보이고, 재생하면서도 쓸 수 있다.
  await tap('#play-toggle');
  await until(`document.querySelector('.paper-stack')`);
  assert.equal(await shownInk(), 2);
  assert.ok(await run(`(() => {
    const ink = document.querySelector('.paper-stack .ink path').getBoundingClientRect();
    const image = document.querySelector('.paper-stack img').getBoundingClientRect();
    return Math.abs((ink.x - image.x) / image.width - 0.1) < 0.01 && Math.abs((ink.y + ink.height / 2 - image.y) / image.height - 0.12) < 0.01;
  })()`), '재생 화면의 필기 자리');
  await tap('[data-ink="#d3261c"]');
  await write(await row(0.2, 0.4, 0.2));
  await saved(3);
  await check('재생 중 필기');
  await tap('#play-toggle');

  // 반복할 마디를 고를 때는 펜도 손가락처럼 누른다.
  await wait(600);
  if (await text('#loop-toggle') === '반복 끄기') await tap('#loop-toggle');
  await tap('#loop-toggle');
  assert.equal(await text('#loop-toggle'), '선택 완료');
  const [x, y] = await center('#sheet .hit-bar');
  await write([[x, y]]);
  assert.equal(await run(`document.querySelectorAll('.hit-bar.in').length`), 1);
  // 펜으로도 끌어서 고른다.
  await wait(600);
  const [endX, endY] = await run(`(() => { const r = document.querySelectorAll('#sheet .hit-bar')[1].getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await write([[x, y], [(x + endX) / 2, (y + endY) / 2], [endX, endY]]);
  assert.equal(await run(`document.querySelectorAll('.hit-bar.in').length`), 2);
  await tap('#loop-toggle');
  await tap('#loop-toggle');
  await saved(3);

  // 닫았다 다시 열어도 남아 있고, 6초 뒤에는 도구가 사라진다.
  await until(`document.querySelector('#pen-tools').hidden`);
  await open();
  await openSong(title);
  await practiceReady();
  assert.equal(await shownInk(), 3);
  assert.equal(await hidden(), true);
  await tap('#back-to-songs');
}

// 재생을 누르면 같은 빠르기로 한 마디를 치고 들어간다. 다른 시험은 기다리지 않게 꺼 둔다.
async function leadBar() {
  if (!await stored(clickSong)) {
    await seedClickSong(clickSong);
    await run(`localStorage.setItem('drum-practice.click', '{"split":2,"lead":false}')`);
  }
  await run(`localStorage.setItem('drum-practice.click', JSON.stringify({ ...JSON.parse(localStorage.getItem('drum-practice.click')), lead: true }))`);
  await open();
  await run(spySounds);
  await openSong(clickSong);
  await practiceReady();
  if (await text('#loop-toggle') === '반복 끄기') await tap('#loop-toggle');
  await run(`(() => {
    window.beatsSeen = [];
    new MutationObserver(() => beatsSeen.push(document.querySelector('#lead').textContent)).observe(document.querySelector('#lead'), { childList: true });
  })()`);
  const clicks = () => run(`sounds.filter(({ short, on }) => short && on).map(({ when }) => when)`);
  const steady = (list, gap) => assert.ok(list.slice(1).every((when, i) => Math.abs(when - list[i] - gap) < 0.002), `${list}`);
  const reset = () => run(`sounds.length = beatsSeen.length = 0`);
  const playing = () => run(`document.querySelector('#play-toggle').textContent === '멈추기'`);
  const done = () => until(`beatsSeen.at(-1) === ''`, '한 마디를 다 셈');

  // 음악만: 마디 가운데에서 눌러도 그 마디 처음부터. 첫 번째는 늦는 만큼을 모르므로 두 번째부터 엄하게 본다.
  for (const allow of [0.12, 0.06]) {
    await scrubTo(2.5);
    await reset();
    await run(`(() => {
      const video = document.querySelector('#video');
      window.entered = null;
      (function look() {
        if (video.paused || video.currentTime < 2.1 || video.currentTime > 2.45) return requestAnimationFrame(look);
        const context = sounds.at(-1).context;
        entered = context.currentTime - (context.outputLatency || context.baseLatency || 0) - (video.currentTime - 2);
      })();
    })()`);
    await tap('#play-toggle');
    await until(`!document.querySelector('#lead').hidden`);
    if (allow > 0.1) await check('한 마디 세기');
    assert.ok(await playing());
    assert.equal(await run(`document.querySelector('#video').paused`), true, '세는 동안 음악은 기다린다');
    near([await heardTime()], [2], 0.001);
    await until('entered !== null');
    const beats = await clicks();
    assert.equal(beats.length, 4);
    steady(beats, 0.25);
    const off = await run('entered') - beats[0] - 1;
    console.log(`${view} 음악이 들어간 때의 차이 ${(off * 1000).toFixed(0)}ms`);
    assert.ok(Math.abs(off) < allow, `${off}`);
    await done();
    assert.deepEqual(await run('beatsSeen'), ['1', '2', '3', '4', '']);
    await tap('#play-toggle');
  }

  // 세는 중에 멈추면 바로 그치고 자리는 그대로다.
  await scrubTo(3);
  await reset();
  await tap('#play-toggle');
  await until(`!document.querySelector('#lead').hidden`);
  await tap('#play-toggle');
  assert.equal(await run(`document.querySelector('#lead').hidden`), true);
  const left = (await clicks()).length;
  await wait(1300);
  assert.ok(left < 4 && (await clicks()).length === left);
  assert.equal(await playing(), false);
  assert.equal(await run(`document.querySelector('#video').paused`), true);
  near([await heardTime()], [3], 0.001);

  // 세는 중에 빠르기를 바꾸면 새 빠르기로 다시 센다.
  await reset();
  await tap('#play-toggle');
  await until(`!document.querySelector('#lead').hidden`);
  await tap('#slower');
  await done();
  await until(`!document.querySelector('#video').paused`);
  steady((await clicks()).slice(-4), 60 / 230);
  await tap('#play-toggle');
  await tap('#faster');

  // 메트로놈만: 센 박과 연습하는 박이 끊기지 않는다.
  await chooseClick('click');
  await tap('#close-click');
  await scrubTo(2);
  await reset();
  await tap('#play-toggle');
  await until(`sounds.filter(({ short, on }) => short && on).length >= 9`);
  const all = await clicks();
  steady(all.slice(0, 5), 0.25);
  steady(all.slice(4), 0.125); // 연습은 고른 음표(8분)대로
  await done();
  await tap('#play-toggle');

  // 함께: 음악이 다섯째 박 자리에 정확히 들어간다. 전주에서도 박이 이어진다.
  await chooseClick('mixed');
  await until(`!document.querySelector('#click-mix').hidden`);
  await tap('#close-click');
  await scrubTo(0);
  await reset();
  await tap('#play-toggle');
  await until(`sounds.filter(({ short, on }) => short && on).length >= 6`);
  await done();
  const mixed = await clicks();
  steady(mixed.slice(0, 4), 0.25);
  near([await run(`sounds.find(({ short }) => !short).when`), mixed[4]], [mixed[0] + 1, mixed[0] + 1], 0.002);
  steady(mixed.slice(4), 0.125); // BPM을 아는 곡은 전주에서도 메트로놈이 이어진다.
  await tap('#play-toggle');

  // 반복: 처음에만 세고 바퀴가 돌 때는 세지 않는다.
  await chooseClick('music');
  await tap('#close-click');
  await scrubTo(1.5);
  await tap('#loop-toggle');
  await tap('#sheet [data-bar="1"]');
  await tap('#loop-toggle');
  await wait(500);
  await reset();
  await run(watchBars);
  await tap('#play-toggle');
  await done();
  await wait(2600);
  assert.equal((await clicks()).length, 4);
  assert.ok(await playing());
  // 첫 바퀴부터 틈 없는 반복으로, 다섯째 박 자리에 들어간다.
  near([await run(`sounds.find(({ loops }) => loops).when`)], [(await clicks())[0] + 1], 0.002);
  await tap('#play-toggle');
  await tap('#loop-toggle');

  const intro = 'Shine 전주 시험곡';
  await seedShineTiming(intro, [.298, 2.367, 4.436]);
  await open();
  await run(spySounds);
  await openSong(intro);
  await practiceReady();
  await chooseClick('click');
  await tap('#close-click');
  for (const entry of ['처음', '첫 마디', '첫 마디 반복']) {
    await scrubTo(0);
    if (entry === '첫 마디 반복') await tap('#loop-toggle');
    if (entry !== '처음') await tap('#sheet [data-bar="0"]');
    if (entry === '첫 마디 반복') await tap('#loop-toggle');
    await run('sounds.length = 0');
    await tap('#play-toggle');
    await until(`sounds.filter(({ short, on }) => short && on).length >= 5`, entry);
    steady((await clicks()).slice(0, 5), .51725);
    await tap('#play-toggle');
  }

  // 소리를 못 읽으면 세지 않고 바로 들어간다.
  await open();
  await run(`window.fetch = ((real) => (url, ...rest) => String(url).includes('sounds/') ? Promise.reject(new Error('끊김')) : real(url, ...rest))(fetch)`);
  await openSong(clickSong);
  await practiceReady();
  await tap('#play-toggle');
  await until(`!document.querySelector('#video').paused`);
  await tap('#play-toggle');
  await tap('#back-to-songs');
  await run(`localStorage.setItem('drum-practice.click', JSON.stringify({ ...JSON.parse(localStorage.getItem('drum-practice.click')), lead: false }))`);
}

async function libraryAndBackup() {
  // 앞 시나리오의 유무와 관계없이 기존 형식과 완성 곡을 함께 검사한다.
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    for (const [title, draft] of [['백업할 기호 곡', false], ['백업할 마디 없는 곡', true]]) {
      const id = crypto.randomUUID();
      const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
      const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(4) };
      const line = { pageId: page.id, x: .05, y: .2, w: .9, h: .1, count: 1, start: draft ? null : 1 };
      const bars = draft ? [] : [{ ...line, id: crypto.randomUUID(), songId: id, end: 2, joinsNext: true }];
      const timed = draft ? { draft: { lines: [line] } } : { tempo: { bpm: 180, beats: 3 },
        score: { lines: [{ ...line, marks: [{ bar: 0, kind: 'fine' }] }] } };
      await repo.addAll([{ song: { id, title, pageIds: [page.id], mediaId: media.id, ...timed,
        loop: { a: null, b: null, rate: 1, prepSec: 0 } }, assets: [page, media], bars }]);
    }
  })()`);
  await open();
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    window.backupOriginalIds = (await repo.list()).map(({ id }) => id);
  })()`);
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
  await run(`(() => {
    navigator.canShare = () => true;
    navigator.share = ({ files }) => new Promise((resolve) => { window.saved = files[0]; window.finishShare = resolve; });
  })()`);
  await tap('#share-backup');
  assert.equal(await run(`document.querySelector('#close-backup').disabled`), true);
  await pressAt(await backdrop());
  assert.equal(await dialogOpen('#backup-dialog'), true);
  await pullDown('#backup-dialog', 320);
  await settled();
  assert.deepEqual(await sheetNow('#backup-dialog'), still, '백업 중에는 되돌아온다');
  await run(`finishShare()`);
  await until(`!document.querySelector('#close-backup').disabled`);
  await closeBackdrop('#backup-dialog');
  await tap('#open-backup');
  await run(`pick('#restore-file', [new File([saved.slice(0, -1)], '잘린.drum')])`);
  await until(`/손상/.test(document.querySelector('#backup-state').textContent)`);
  assert.equal(await count(), total);
  await run(`pick('#restore-file', [saved])`);
  await until(`document.querySelectorAll('.song').length === ${total * 2}`);
  await tap('#close-backup');
  const restored = (title) => run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    return (await repo.list()).find((song) => song.title === ${JSON.stringify(title)} && !backupOriginalIds.includes(song.id));
  })()`);
  const marked = await restored('백업할 기호 곡');
  assert.deepEqual(marked.tempo, { bpm: 180, beats: 3 });
  assert.equal(marked.loop.view, undefined);
  assert.deepEqual(marked.score.lines[0].marks, [{ bar: 0, kind: 'fine' }]);
  const song = await restored('백업할 마디 없는 곡');
  assert.equal(song.draft.lines[0].pageId, song.pageIds[0]);

  // 되돌리지 않으면 악보와 음악까지 지운다.
  for (let i = 0; i < total * 2; i++) await remove();
  await run(`document.querySelector('#toast button').hidden = true`);
  await tap('#new-song');
  const remaining = `new Promise((done) => {
    const r = indexedDB.open('drum-practice', 1);
    r.onsuccess = () => {
      const tx = r.result.transaction(['songs', 'assets', 'bars']);
      const all = ['songs', 'assets', 'bars'].map((s) => tx.objectStore(s).count());
      tx.oncomplete = () => {
        r.result.close();
        done(all.map((q) => q.result));
      };
    };
  })`;
  await until(`${remaining}.then((counts) => counts.every((n) => n === 0))`, '곡과 악보와 음원 삭제 완료');
  assert.deepEqual(await run(remaining), [0, 0, 0]);
}

async function repeatBarTaps() {
  const title = '도돌이표와 코다 마디 고르기';
  await run(`(async () => {
    const { openRepo } = await import('./db.js');
    const { expand } = await import('./repeats.js');
    const { buildBars, splitBox, timeLines } = await import('./timing.js');
    localStorage.setItem('drum-practice.loop-options', '{"neighbors":false}');
    localStorage.setItem('drum-practice.click', '{"lead":false}');
    const repo = await openRepo();
    const rows = [.05, .21, .37, .53, .69, .85];
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(6, 1800, 600, rows) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(55) };
    const marks = [
      [[0, 'segno'], [0, 'start'], [3, 'end1'], [3, 'repeat']], [[0, 'end2'], [1, 'tocoda'], [3, 'ds']], [],
      [[0, 'coda'], [0, 'start'], [0, 'repeat'], [3, 'fine']], [], [],
    ];
    const id = crypto.randomUUID();
    const lines = rows.map((y, i) => {
      const line = { pageId: page.id, x: .06, y, w: .88, h: .1, count: 4 };
      return { ...line, cells: splitBox(line, 4), marks: marks[i].map(([bar, kind]) => ({ bar, kind })) };
    });
    const tempo = { bpm: 120, beats: 4 };
    const bars = buildBars(timeLines(expand(lines), 1, tempo), 55, id, () => crypto.randomUUID());
    const song = { id, title: '${title}', pageIds: [page.id], mediaId: media.id, tempo,
      notes: { [page.id]: [{ color: '#d3261c', points: [[420, 32, 2], [450, 34, 2]] }] },
      score: { lines }, loop: { a: null, b: null, rate: 1, prepSec: 0 } };
    await repo.addAll([{ song, assets: [page, media], bars }]);
  })()`);
  await open();
  await openSong(title);
  await practiceReady();
  const saved = await stored(title);
  const nums = [1, 2, 3, 4, 1, 2, 3, 5, 6, 7, 8, 1, 2, 3, 5, 6, 13, 13, 14, 15, 16];
  assert.equal(saved.bars.length, nums.length);
  const bar = (num) => `#sheet .hit-bar[data-num="${num}"]`;
  const current = (num) => until(`document.querySelector('#sheet .now')?.dataset.num === '${num}'`);
  const showBar = (num) => run(`document.querySelector('${bar(num)}').scrollIntoView({ block: 'nearest', inline: 'nearest' })`);
  // 돌아갈 줄 미리 보기가 아랫줄을 덮는 동안에는 치우고 인쇄된 줄을 누른다.
  const hit = async (num) => {
    const isPortrait = await run(`innerHeight > innerWidth`);
    if (isPortrait) assert.equal(await run(`document.querySelector('#sheet .paper-preview') === null`), true);
    else await run(`document.querySelector('#sheet .paper-preview')?.style.setProperty('display', 'none')`);
    await showBar(num);
    await tap(bar(num));
  };
  const playState = `document.querySelector('#practice').matches('.playing-full')`;
  const pass = (end, n) => `#loop-passes [data-end="${end}"] button:nth-of-type(${n})`;
  const pressed = (end) => run(`document.querySelector('#loop-passes [data-end="${end}"] button[aria-pressed="true"]')?.textContent`);
  const chips = () => run(`!document.querySelector('#loop-passes').hidden`);
  const first = (index) => saved.bars[index].start;
  const portrait = `document.querySelector('#sheet:not(.continuous) > .page img')?.style.position === ''`;
  const cropped = `document.querySelector('#sheet:not(.continuous) > .page img')?.style.position === 'absolute'`;
  const split = `document.querySelectorAll('#sheet .paper-stack .page').length === 12`;
  const full = `document.querySelectorAll('#sheet .paper-stack .page').length === 1`;
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  try {
    await resize(820, 1180);
    await until(portrait);
    await scrubTo(first(0));
    await showBar(2);
    const point = await center(bar(2));
    await mouse('mousePressed', point);
    await run("document.querySelector('#sheet').dispatchEvent(new Event('scroll'))");
    await mouse('mouseReleased', point);
    await current(2);

    // 실제로 그 자리를 눌러, 인쇄된 모든 마디가 맞는 재생 자리 또는 안내를 받는지 확인한다.
    for (const [w, h, playing, layout] of [
      [820, 1180, false, portrait], [1800, 360, false, cropped], [1180, 820, false, split],
      [820, 1180, true, full], [1180, 820, true, split],
    ]) {
      await resize(w, h);
      await scrubTo(first(0));
      if (playing) await tap('#play-toggle');
      await until(`${layout} && ${playState} === ${playing}`);
      for (let num = 1; num <= 24; num++) {
        const before = await mediaTime();
        await hit(num);
        if (nums.includes(num)) {
          await current(num);
          const time = await mediaTime();
          assert.ok(nums.some((printed, i) => printed === num && Math.abs(first(i) - time) < .6), `${num}번 마디, ${time}초`);
        } else {
          assert.equal(await text('#toast span'), `${num}번 마디는 재생 구간이 없습니다.`);
          assert.ok(Math.abs(await mediaTime() - before) < .6);
        }
      }
      if (playing) await tap('#play-toggle');
      await hideToast();
    }

    await resize(820, 1180);
    await until(portrait);
    await scrubTo(first(0));
    await tap('#play-toggle');
    await until(`${playState} && ${full} && !document.querySelector('#video').paused`);
    await at(first(16) + .1);
    await current(13);
    assert.equal(await text('#score-pass'), '13번 마디(시작 마디) · 1/2회째');
    const size = async () => (await positions('#sheet', '#sheet .page img')).map(({ width, height }) => [width, height]);
    const before = await size();
    await at(first(17) + .1);
    await until(`document.querySelector('#score-pass').textContent === '13번 마디(시작 마디) · 2/2회째'`);
    assert.deepEqual(await size(), before, '같은 마디에서 차례만 바뀌어도 표시하고 악보 크기는 유지한다');
    await at(first(18) + .1);
    await current(14);
    assert.equal(await run(`document.querySelector('#score-pass').hidden`), true, '코다의 한 마디 반복이 끝나면 회차를 숨긴다');
    await at(first(12) + .1);
    await current(2);
    assert.equal(await text('#score-pass'), '1번 마디(시작 마디) · 3/3회째', '앞 회차 중간으로 이동해도 시작 마디와 회차를 복원한다');
    await tap('#play-toggle');

    await scrubTo(first(0));
    await tap('#loop-toggle');
    await hit(4);
    assert.equal(await chips(), false, '한 번 치는 마디에는 차례 선택이 없다');
    await hit(9);
    assert.match(await text('#tip'), /4번 마디를 골랐습니다/);
    await hideToast();
    for (const input of ['touch', 'pen']) {
      const start = await center(bar(1));
      const end = await center(bar(3));
      if (input === 'touch') await dragSheet(bar(1), end[0] - start[0], end[1] - start[1], true);
      else {
        const pen = (type, [x, y]) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen' });
        await pen('mousePressed', start);
        await pen('mouseMoved', end);
        await pen('mouseReleased', end);
      }
      assert.equal(await chips(), true, `${input}으로 끈 양쪽 마디의 차례`);
      await tap(pass('anchor', 2));
      await tap(pass('edge', 2));
      assert.deepEqual([await pressed('anchor'), await pressed('edge')], ['2회째', '2회째']);
      assert.match(await text('#tip'), /1–3번 마디를 골랐습니다/);
    }
    await hit(1); // 고른 구간 안을 다시 누르면 한 마디부터 고른다.
    await hit(8);
    assert.equal(await pressed('anchor'), '2회째');
    await tap('#loop-toggle');
    await at(first(10) + .1);
    await hit(1);
    near([await mediaTime()], [first(4)]);
    assert.equal(await text('#loop-toggle'), '반복 끄기');
    await tap('#play-toggle');
    await until(playState);
    await scrubTo(first(10) + .1);
    await current(8);
    await hit(1);
    await current(1);
    assert.equal(await text('#loop-toggle'), '반복 끄기', '재생 중에도 반복 안의 2회째로 이동한다');
    assert.equal(await text('#score-pass'), '1번 마디(시작 마디) · 2/3회째');
    await hit(13);
    await current(13);
    assert.equal(await text('#loop-toggle'), '마디 반복');
    assert.equal(await text('#toast span'), '반복을 끄고 13번 마디로 이동했습니다.');
    if (await run(playState)) await tap('#play-toggle');
    await hideToast();

    await scrubTo(first(10));
    await tap('#loop-toggle');
    await hit(8);
    await hit(13);
    await tap(pass('edge', 2));
    assert.match(await text('#tip'), /8 → 1–3 → 5–6 → 13 → 13번 마디/);
    await tap('#loop-toggle');
    assert.equal(await text('#tip'), '8 → 1–3 → 5–6 → 13 → 13번 마디 반복 중');
    const after = await stored(title);
    assert.deepEqual([after.song.loop.a, after.song.loop.b], [first(10), first(18)]);
    assert.deepEqual(after.bars, saved.bars);
    assert.deepEqual(after.song.score, saved.song.score);
    assert.deepEqual(after.song.notes, saved.song.notes);
    await tap('#back-to-songs');
    await openSong(title);
    await practiceReady();
    assert.equal(await text('#tip'), '8 → 1–3 → 5–6 → 13 → 13번 마디 반복 중');
    await tap('#back-to-songs');
  } finally {
    await resize(width, height);
    await send('Emulation.setEmulatedMedia', { features: [] });
  }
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
  assert.deepEqual(await run(`[...document.querySelectorAll('#step .foot button')]
    .filter((node) => node.checkVisibility()).map((node) => node.id)`), ['step-next']);
  await check('기호 넣기 전');
  await mark('0-0', 'segno', 'start');
  await check('기호 고르기');
  const [marks] = await positions('#mark-dialog');
  assert.ok(marks.top >= 0 && marks.bottom <= height, '창이 화면 안에 있다');
  await closeBackdrop('#mark-dialog');
  assert.match(await text('#step-state'), /D\.S\./);
  assert.equal(await run(`document.querySelector('#step-next').disabled`), true);
  await mark('0-3', 'end1', 'repeat');
  await tap('#times-more');
  assert.equal(await text('#times'), '3번');
  await tapTwice('#times');
  assert.equal(await text('#times'), '2번');
  await tap('#times-more');
  await close();
  await mark('0-3');
  await tap('#times-more');
  await tapTwice('#times', true);
  assert.equal(await text('#times'), '3번', '창을 열었을 때의 값');
  await tap('#times-less');
  await close();
  await mark('1-0', 'end2'); await close();
  await mark('1-1', 'tocoda'); await close();
  await mark('1-3', 'dc', 'ds'); await close();
  await mark('2-0', 'coda'); await close();
  assert.equal(await text('#step-state'), '');
  assert.equal(await text('#step-help'), '연주 순서: 1줄 → 1줄(1–3마디) → 2줄 → 1줄(1–3마디) → 2줄(1–2마디) → 3줄');
  assert.deepEqual(await run(`[...document.querySelectorAll('#step .foot button')]
    .filter((node) => node.checkVisibility()).map((node) => node.id)`), ['mark-again', 'step-next']);
  await check('기호 넣은 뒤');
  await tap('#mark-again');
  assert.match(await text('#step-help'), /2줄 → 1줄 → 1줄\(1–3마디\) → 2줄\(1–2마디\)/);
  await tap('#mark-again');
  await tap('#step-next');
  await check('기호가 있는 줄 표시');
  assert.equal(await text('#open-marks'), '반복 기호 고치기');
  // 마디 수를 줄였다가 되돌리면 당겨진 기호도 제자리로 간다.
  const marksOf = async () => (await stored('기호 곡')).song.score.lines.map(({ count, marks }) => ({ count, marks }));
  const before = await marksOf();
  await touchPaper(0.5, 0.25);
  for (const again of [() => tapTwice('#count'), () => tap('#count-more')]) {
    await tap('#count-less');
    assert.deepEqual((await marksOf())[0].count, 3);
    assert.notDeepEqual((await marksOf())[0].marks, before[0].marks);
    await again();
    assert.deepEqual(await marksOf(), before);
  }
  await hideToast();
  await touchPaper(0.5, 0.25);
  await tap('#step-next');
  await ready();
  await tapMode();
  await at(2);
  await tap('#pad');
  assert.equal(await text('#sync-target'), '도돌이표로 돌아가서 1번째 줄(2회째) · 여기가 시작될 때 톡!');
  await check('도돌이표 줄 직접 치기');
  await run(`document.querySelector('#video').pause()`);
  await ready();
  await tapMode();
  await typeBpm(180);
  await tap('#beats-less');
  assert.equal(await text('#beats'), '3박');
  const names = [await text('#fill-from-value')];
  while (!await run(`document.querySelector('#fill-from-more').disabled`)) {
    await tap('#fill-from-more');
    names.push(await text('#fill-from-value'));
  }
  assert.deepEqual(names, ['1번째 줄부터', '1번째 줄(2회째)부터', '2번째 줄부터', '1번째 줄(3회째)부터', '2번째 줄(2회째)부터', '3번째 줄부터']);
  await tap('#fill-from-less');
  assert.equal(await run(`(() => { const e = document.querySelector('#sync-fill-from'); return e.scrollWidth <= e.clientWidth; })()`), true);
  await check('반복한 줄에서 치기 시작');
  await tapTwice('#fill-from-value');
  assert.equal(await text('#fill-from-value'), '1번째 줄부터');
  await tap('#sync-play');
  await at(2);
  await tap('#pad');
  await at(6.5);
  await until(`document.querySelector('#tuned-label').textContent.includes('도돌이표로 돌아가서')`);
  assert.equal(await run(`document.querySelector('#tuned-count').value`), '4', '반복에서 3마디를 연주해도 악보의 줄은 4마디다');
  await typeCount('#tuned-count', 8);
  assert.equal((await stored('기호 곡')).song.score.lines[0].count, 8);
  await at(1);
  await typeCount('#tuned-count', 4);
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
  await ready();
  assert.equal(await run(`document.querySelector('#first-row').checkVisibility()`), true, '첫 박은 남아 있다');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const saved = await stored('기호 곡');
  assert.equal(saved.bars.length, 20);
  assert.equal(saved.song.score.lines.length, 3);
  const x = (i) => Math.round(saved.bars[i].x * 1000);
  assert.deepEqual([x(4), x(11), x(14), x(16)], [x(0), x(0), x(7), x(0)]);
  near(startsOf(saved), Array.from({ length: 20 }, (_, i) => saved.bars[0].start + i));
  await until(`!document.querySelector('#play-toggle').disabled`);
  const nums = [1, 2, 3, 4, 1, 2, 3, 5, 6, 7, 8, 1, 2, 3, 5, 6, 9, 10, 11, 12];
  // 악보 보기에서는 지금 치는 차례에서 가까운 마디를 고른다.
  await check('기호 곡 악보 보기');
  for (const [i, { start }] of saved.bars.entries()) {
    await at(start + 0.1);
    await assertCurrentBar(nums[i], nums.indexOf(nums[i]));
  }
  await at(saved.bars[11].start + 0.1);
  await tap('#loop-toggle');
  // 이어진 악보에서는 고를 마디까지 넘긴 뒤 누른다.
  for (const num of [1, 8]) {
    await run(`document.querySelector('[data-num="${num}"]').scrollIntoView({ block: 'nearest' })`);
    await tap(`[data-num="${num}"]`);
  }
  assert.match(await text('#tip'), /8 → 1번 마디/);
  await tap('#loop-toggle');
  assert.equal(await text('#tip'), '8 → 1번 마디 반복 중');
  await tap('#loop-toggle');
  assert.deepEqual((await stored('기호 곡')).song.score, saved.song.score);
  await at(saved.bars[5].start + 0.1);
  await tap('#loop-toggle');
  await tap('[data-num="2"]');
  await at(0);
  await reviewPlayback({ index: 5, beats: 3, bpm: 197 });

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

  // 기호를 모두 빼면 첫 박에서 다시 계산한다.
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
  await until(`!document.querySelector('#practice').hidden`);
  const plain = await stored('기호 곡');
  assert.equal(plain.song.score, undefined);
  near(startsOf(plain), Array.from({ length: 12 }, (_, i) => saved.bars[0].start + i));
  await tap('#back-to-songs');
  assert.equal((await stored('<b>시험</b> 곡')).song.score, undefined);
}

// 영상 곡이면 영상이 보인다. 첫 박과 BPM을 담은 초안으로 이어서 맞춘다.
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
    const lines = [0, 1, 2, 3].map((i) => ({ pageId: page.id, x: .05, y: .15 + i * .2, w: .9, h: .1, count: 2, start: i ? null : 0.5 }));
    await repo.addAll([{ song: { id: crypto.randomUUID(), title: '영상 곡', pageIds: [page.id], mediaId: media.id, loop: { a: null, b: null, rate: 1, prepSec: 0 }, tempo: { bpm: 120, beats: 4 }, draft: { lines } }, assets: [page, media], bars: [] }]);
  })()`);
  await open();
  await openSong('영상 곡');
  await ready();
  assert.equal(await text('#step-title'), '들어 보고 어긋나면 고치세요');
  await tap('#step-back');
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
  await ready();
  const end = await run(`document.querySelector('#video').duration`);
  await typeBpm(480 / 4);
  assert.match(await text('#step-state'), /음악보다 깁니다/);
  // 휴대폰에서 영상까지 있으면 이 칸은 내려야 보인다.
  await run(`document.querySelector('#beats-less').scrollIntoView({ block: 'center' })`);
  for (let i = 0; i < 3; i++) await tap('#beats-less');
  // 들어 보다가 기기가 멈춰도 다시 들을 수 있다.
  await run(`document.querySelector('#sync-play').scrollIntoView({ block: 'nearest' })`);
  await tap('#sync-play');
  await until(`!document.querySelector('#video').paused`);
  await check('영상 첫 박 확인');
  await run(`document.querySelector('#video').pause()`);
  await until(`document.querySelector('#sync-play').textContent === '재생'`, '밖에서 멈춤');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const { bars } = await stored('영상 곡');
  assert.equal(bars.length, 8);
  near(bars.map(({ start }) => start), bars.map((_, i) => 0.5 + i / 2));
  assert.equal(await run(`document.querySelector('#video').checkVisibility()`), true);
  await check('영상 연습');
  await tap('#play-toggle');
  await until(`document.querySelector('#practice').matches('.playing-full') && !document.querySelector('#video').paused`);
  await check('영상 크게 보기');
  await at(end - 0.3);
  await until(`document.querySelector('#play-toggle').textContent === '재생'`, '곡이 끝나면 재생 버튼으로');
  assert.equal(await run(`!document.querySelector('#practice').matches('.playing-full') &&
    ['#practice > .bar', '#scrub', '#tip'].every((selector) => document.querySelector(selector).checkVisibility())`), true);
  await tap('#loop-toggle');
  await tap('[data-bar="7"]');
  await tap('#play-toggle');
  const { song: { loop } } = await stored('영상 곡');
  await at(end - 0.1);
  await until(`!document.querySelector('#video').paused && document.querySelector('#video').currentTime < ${loop.a + 0.3}`, '마지막 마디도 반복');
  await tap('#play-toggle');
  await run(`(() => {
    const video = document.querySelector('#video');
    video.play = () => Promise.reject(new DOMException('시험', 'NotAllowedError'));
    document.querySelector('#play-toggle').click();
    if (!document.querySelector('#practice').matches('.playing-full')) throw new Error('재생을 요청하면 크게 보기');
    delete video.play;
  })()`);
  await until(`!document.querySelector('#practice').matches('.playing-full') && document.querySelector('#play-toggle').textContent === '재생' &&
    document.querySelector('#toast span').textContent.includes('한 번 더')`, '재생이 실패하면 크게 보기 해제');
  await tap('#click-toggle');
  assert.deepEqual(await run(`[
    document.querySelector('#click-mode [data-mode=music]').ariaPressed,
    document.querySelector('#click-mode [data-mode=music]').disabled,
    document.querySelector('#click-mode [data-mode=mixed]').disabled,
    document.querySelector('#click-mode [data-mode=click]').disabled,
    document.querySelector('#click-toggle').ariaPressed
  ]`), ['true', false, true, false, 'false'], '영상 곡은 음악으로 열리고 함께 듣기만 비활성화된다');
  assert.equal(await text('#click-why'), '영상 곡은 메트로놈과 함께 들을 수 없습니다.');
  await tap('#close-click');
  await tap('#back-to-songs');
  assert.equal(await run(`document.querySelector('#video').checkVisibility()`), false);
}

async function drillVideo() {
  await open();
  await run(`localStorage.removeItem('drum-practice.youtube-connection')`);
  await run(spySounds);
  // 화면을 다시 열면 가짜 fetch도 다시 넣는다.
  const fake = () => run(`(() => {
    window.calls = [];
    window.reply = {};
    window.realFetch ??= fetch;
    const notes = (step, hand, on = ['snare']) => Array.from({ length: 48 / step }, (_, i) => ({ tick: i * step, dur: step, on, hand: typeof hand === 'function' ? hand(i) : hand, accent: false, flam: false, seen: i % 2 === 0 }));
    window.drills = [
      { title: '싱글 스트로크', bpm: 300, meter: '2/4', unsure: '', bars: [{ notes: notes(12, (i) => (i % 2 ? 'L' : 'R')) }] },
      { title: '양손 셋잇단', bpm: 70, meter: '2/4', unsure: '빠르기가 흐려요', bars: [{ notes: notes(8, (i) => (i % 3 ? 'L' : 'B')).map(({ seen, ...note }) => note) }] },
    ];
    window.fetch = async (url, options = {}) => {
      url = String(url);
      if (!url.includes('/drum/')) return realFetch(url, options);
      if (url.includes('/sync')) return new Response('{}', { status: 500 });
      calls.push({ url, method: options.method ?? 'GET', type: options.headers?.['Content-Type'], body: options.body });
      if (reply.offline) throw new TypeError('offline');
      if (url.endsWith('/drill/sound')) {
        if (reply.sound) return new Response('{}', { status: reply.sound });
        return new Response(options.body, { headers: { 'Content-Type': 'audio/mp4' } });
      }
      if (options.method === 'POST') return Response.json({ job: 'b'.repeat(32) }, { status: 202 });
      if (url.endsWith('/drill')) return Response.json({ ready: true, busy: reply.busy ?? null, max: reply.max ?? 1000 }, { status: reply.status ?? 200 });
      while (reply.hold) await new Promise((done) => setTimeout(done, 50));
      return Response.json(reply.state ?? { state: 'done', drill: { drills: reply.empty ? [] : drills } });
    };
  })()`);
  // drills는 다시 연 화면에도 있어야 해서 함께 넣는다.
  await fake();
  const jobKept = () => run(`JSON.parse(localStorage.getItem('drum-practice.drill-job'))`);
  const jobPath = `/drill/${'b'.repeat(32)}`;
  const count = () => run(`import('./db.js').then((db) => db.openRepo()).then((repo) => repo.list()).then((songs) => songs.length)`);
  const before = await count();
  const mimeOf = (id) => run(`(async () => {
    const { assets, song } = await (await (await import('./db.js')).openRepo()).load('${id}');
    const { mime, blob } = assets.find(({ id }) => id === song.mediaId);
    return [mime, blob.type, await blob.slice(0, 4).text()];
  })()`);
  const set = (value) => run(`window.reply = ${value}; calls.length = 0`);
  const said = (part) => until(`document.querySelector('#drill-state').textContent.includes(${JSON.stringify(part)})`, part);
  const tapIn = async (selector) => {
    await run(`document.querySelector('${selector}').scrollIntoView({ block: 'center' })`);
    await tap(selector);
  };
  const link = async (value = 'https://www.instagram.com/reel/abc') => {
    await run(`document.querySelector('#drill-link').value = '${value}'`);
    await tapIn('#drill-get');
  };
  const checkTop = async (name) => {
    await run(`document.querySelector('#drills').scrollTop = 0`);
    assert.equal(await run(`(({ scrollWidth, clientWidth }) => scrollWidth - clientWidth)(document.querySelector('#drills'))`), 0, name + ' 옆으로 넘침');
    if (await run(`!document.querySelector('#drill-review').hidden`)) {
      assert.equal(await run(`(() => {
        const score = document.querySelector('#drill-score');
        const play = document.querySelector('#drill-listen').getBoundingClientRect();
        return score.scrollWidth <= score.clientWidth && play.bottom <= document.querySelector('#drills').getBoundingClientRect().bottom;
      })()`), true, '악보를 옆으로 밀지 않아도 되고 재생 버튼이 첫 화면에 보인다');
    }
    await check(name);
  };
  const note = () => text('#drill-note');
  const heading = () => text('#drill-heading');
  const shown = (selector) => run(`document.querySelector('${selector}').checkVisibility()`);
  const choose = async (group, number) => {
    if (group !== 'video') await tapIn(`#side [data-side="${group}"]`);
    await tapIn(`#drill-${group}-items li:nth-child(${number}) button`);
  };
  const chooseAgain = () => tapIn('#drill-list-back');
  const closeDrill = () => tap('#open-songs');
  const fixScore = async () => {
    await tapIn('#drill-more > summary');
    assert.equal(await shown('#drill-edit'), false);
    await tapIn('#drill-correction > summary');
    assert.equal(await shown('#drill-edit'), true);
  };

  await tap('#open-drill');
  await checkTop('드릴 고르기');
  await link();
  assert.match(await text('#connection-state'), /맥의 AI/);
  await closeBackdrop('#connect-dialog');
  await run(`localStorage.setItem('drum-practice.youtube-connection', 'https://server.example/drum#test')`);

  await link('https://example.com/video');
  assert.match(await text('#drill-state'), /유튜브나 인스타그램/);
  await set(`{ offline: true }`);
  await link();
  await said('맥에 연결할 수 없습니다');
  await set(`{ status: 401 }`);
  await link();
  await until(`document.querySelector('#connect-dialog').open`);
  await closeBackdrop('#connect-dialog');
  await said('연결 코드가 맞지 않습니다');
  await set(`{ status: 404 }`);
  await link();
  await said('옛 버전');
  await set(`{ busy: 'score' }`);
  await link();
  await said('다른 일을');
  await set(`{ max: 3 }`);
  await run(`pick('#drill-file', [new File(['12345'], 'v.mp4', { type: 'video/mp4' })])`);
  await said('500MB');
  assert.equal(await run(`calls.some(({ method }) => method === 'POST')`), false, '거절될 파일은 올리지 않는다');
  for (const [reason, message] of [['quota', '한도가 찼습니다'], ['link', '영상을 받지 못했습니다'], ['private', '영상 파일 고르기'], ['long', '15분까지'], ['video', '영상 파일이 아닙니다']]) {
    await set(`{ state: { state: 'failed', reason: '${reason}' } }`);
    await link();
    await said(message);
  }
  await checkTop('드릴 실패');
  await set(`{ empty: true }`);
  await link();
  await said('연습을 찾지 못했습니다');

  // 취소한 일의 늦은 답은 버린다.
  await set(`{ hold: true }`);
  await link();
  await until(`!document.querySelector('#drill-busy').hidden`);
  await checkTop('드릴 읽는 중');
  await until(`localStorage.getItem('drum-practice.drill-job') !== 'null'`);
  await tapIn('#drill-cancel');
  await until(`calls.some(({ url, method }) => method === 'POST' && url.endsWith('/drill/${'b'.repeat(32)}/cancel'))`, '맥의 일도 취소');
  assert.equal(await run(`JSON.parse(localStorage.getItem('drum-practice.drill-job'))`), null);
  await run(`reply.hold = false`);
  await wait(3000);
  assert.equal(await run(`document.querySelector('#drill-pick').hidden`), false);

  // 읽는 중에 앱이 다시 켜지면 올리지 않고 이어 받는다.
  await set(`{ hold: true }`);
  await link();
  await until(`calls.some(({ url }) => url.endsWith('${jobPath}'))`, '맡긴 일을 묻기 시작');
  assert.deepEqual(await jobKept(), { job: 'b'.repeat(32), saved: [] });
  await open();
  await run(spySounds);
  await fake();
  await tap('#open-drill');
  await until(`!document.querySelector('#drill-review').hidden`, '이어 받기');
  assert.equal(await run(`calls.some(({ method }) => method === 'POST')`), false);
  // 저장한 순번을 남기고 다시 켜도 저장한 것은 저장한 채다.
  await run(`localStorage.setItem('drum-practice.drill-job', JSON.stringify({ job: '${'b'.repeat(32)}', saved: [0] }))`);
  await open();
  await run(spySounds);
  await fake();
  await tap('#open-drill');
  await until(`!document.querySelector('#drill-review').hidden`);
  assert.equal(await heading(), '양손 셋잇단');
  await chooseAgain();
  await tapIn('#drill-new');
  await tapIn('#drill-new');
  assert.equal(await jobKept(), null);
  // 끝난 실패는 남겨 두지 않는다.
  await set(`{ state: { state: 'failed', reason: 'error' } }`);
  await link();
  await said('AI가 영상을 읽지 못했습니다');
  assert.equal(await jobKept(), null);
  await run(`document.querySelector('#drills').scrollTop = 0`);

  // 창을 닫은 채로 끝나면 알리고, 다시 열면 확인할 수 있다.
  await set(`{ hold: true }`);
  await run(`pick('#drill-file', [new File(['v'], 'v.mp4', { type: 'video/mp4' })])`);
  await until(`calls.some(({ method }) => method === 'POST')`);
  assert.deepEqual(await run(`(({ url, type, body }) => [url, type, body instanceof Blob])(calls.find(({ method }) => method === 'POST'))`),
    ['https://server.example/drum/drill', 'application/octet-stream', true]);
  await closeDrill();
  assert.equal(await run(`document.querySelector('#drills').hidden && !document.querySelector('#drill-busy').hidden`), true);
  await run(`reply.hold = false`);
  await until(`document.querySelector('#toast span').textContent.includes('다 읽었습니다')`, '다 읽음 알림');
  await tap('#open-drill');
  assert.equal(await heading(), '싱글 스트로크');
  assert.equal(await shown('#drill-edit'), false);
  assert.equal(await shown('#drill-hand-key'), true);
  assert.match(await text('#drill-unsure'), /물음표/);
  assert.equal(await text('#drill-save'), '연습에 저장');
  await run('sounds.length = 0');
  await tapIn('#drill-listen');
  await until(`sounds.some(({ loops, on }) => loops && on)`, '저장하거나 고치기 전에 재생');
  assert.equal(await count(), before);
  await tapIn('#drill-listen');
  await checkTop('드릴 확인');
  assert.equal(await run(`['#drill-save', '#drill-listen'].every((selector) =>
    document.querySelector(selector).compareDocumentPosition(document.querySelector('#drill-edit')) & Node.DOCUMENT_POSITION_FOLLOWING)`), true);
  if (shots) await writeFile(path.join(shots, `${view}-드릴.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

  await fixScore();
  assert.match(await note(), /1마디 · 1번째 · 스네어 · R/);

  // 악보를 눌러 음표를 고른다.
  const second = await run(`(async () => {
    const { layoutDrill } = await import('./drill-score.js');
    const { readDrills } = await import('./drill.js');
    const canvas = document.querySelector('#drill-score canvas');
    const score = document.querySelector('#drill-score');
    score.scrollIntoView({ block: 'center' });
    score.scrollTop = 0;
    const width = document.querySelector('.drill-paper').clientWidth - 2;
    const scale = Math.max(6, Math.min(8, width / 95)) / 14;
    const layout = layoutDrill(readDrills({ drills }).drills[0], { width: Math.min(110 * 14, width / scale), compact: true });
    const box = canvas.getBoundingClientRect();
    return [box.left + layout.notes[1].x * box.width / layout.width, box.top + (layout.rows[0].top + 28) * box.height / layout.height];
  })()`);
  await pressAt(second);
  await until(`document.querySelector('#drill-note').textContent.includes('2번째')`);
  assert.match(await note(), /짐작/);
  await tapIn('#drill-hands [data-hand="B"]');
  assert.match(await note(), /2번째 · 스네어 · 양손$/);
  await tapIn('#drill-drums [data-drum="kick"]');
  await tapIn('#drill-accent');
  await tapIn('#drill-flam');
  assert.match(await note(), /스네어\+킥/);
  await tapIn('#drill-undo');
  assert.equal(await run(`document.querySelector('#drill-flam').ariaPressed`), 'false');
  assert.equal(await run(`document.querySelector('#drill-accent').ariaPressed`), 'true');
  await tapIn('#drill-remove');
  assert.match(await note(), /빈 자리/);
  await tapIn('#drill-splits [data-split="4"]');
  assert.match(await note(), /3번째/);
  await tapIn('#drill-next-note');
  assert.match(await note(), /4번째/);
  await tapIn('#drill-previous-note');
  assert.match(await note(), /3번째/);
  await tapIn('#drill-drop-bar');
  await tapIn('#drill-undo');
  assert.equal(await text('#drill-faster'), '빠르게');
  assert.equal(await text('#drill-slower'), '느리게');
  assert.equal(await run(`document.querySelector('#drill-faster').disabled`), true, '300이 가장 빠르다');
  await tapIn('#drill-slower');
  assert.equal(await run(`document.querySelector('#drill-bpm').value`), '290');
  await tapIn('#drill-faster');
  assert.equal(await run(`document.querySelector('#drill-bpm').value`), '300');
  await tapIn('#drill-slower');
  await checkTop('드릴 고치기');

  await run('sounds.length = 0');
  assert.equal(await text('#drill-listen'), '재생');
  await tapIn('#drill-listen');
  await until(`sounds.some(({ loops, on }) => loops && on)`, '드릴 재생');
  assert.equal(await text('#drill-listen'), '멈추기');
  await chooseAgain();
  assert.equal(await run(`sounds.some(({ loops, stopped }) => loops && stopped === undefined)`), false, '목록으로 가면 멈춘다');
  await choose('video', 2);
  assert.equal(await heading(), '양손 셋잇단');
  assert.equal(await shown('#drill-edit'), false);
  assert.match(await text('#drill-unsure'), /흐려요/);
  assert.doesNotMatch(await text('#drill-unsure'), /물음표/);
  await checkTop('둘째 드릴');
  await chooseAgain();
  await choose('video', 1);

  // 닫았다 열어도 고친 것이 남고, 저장 전에는 아무것도 저장하지 않는다.
  await run(`document.querySelector('#drills').scrollTop = 0`);
  await closeDrill();
  await tap('#open-drill');
  assert.equal(await run(`document.querySelector('#drill-bpm').value`), '290');
  assert.equal(await count(), before);
  await fixScore();
  await run(`(() => { const n = document.querySelector('#drill-title'); n.value = '내 손풀기'; n.dispatchEvent(new Event('input')); })()`);
  await tapIn('#drill-save');
  await said('저장했습니다');
  assert.equal(await count(), before + 1);
  assert.equal(await heading(), '내 손풀기', '저장 후에도 같은 연습에 머문다');
  assert.equal(await run(`document.querySelector('#drill-save').disabled`), true);
  await checkTop('저장한 드릴');
  await chooseAgain();
  await tapIn('#drill-new');
  assert.match(await text('#drill-new'), /한 번 더/);

  // 저장한 곡은 드릴 전체를 되풀이하는 상태로 열리고, 빨라지기와 기록이 된다.
  await run(`document.querySelector('#drills').scrollTop = 0`);
  await closeDrill();
  const saved = await stored('내 손풀기');
  assert.deepEqual((await mimeOf(saved.song.id)).slice(0, 2), ['audio/mp4', 'audio/mp4']);
  assert.equal(saved.bars.length, 4);
  assert.equal(saved.song.loop.a, saved.bars[0].start);
  assert.equal(saved.song.tempo.bpm, 290);
  const options = await run(`localStorage.getItem('drum-practice.loop-options')`);
  await run(`localStorage.setItem('drum-practice.loop-options', '{"ramp":{"on":true,"every":1,"step":15,"start":70}}')`);
  await open();
  await fake();
  await run(spySounds);
  await openExercise('내 손풀기');
  await practiceReady();
  assert.equal(await text('#loop-toggle'), '반복 끄기');
  await check('드릴 연습');
  if (shots) await writeFile(path.join(shots, `${view}-드릴연습.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await tap('#play-toggle');
  await until(`document.querySelector('#speed').value === String(Math.round(290 * 0.85))`, '빨라짐');
  await until(`sounds.find(({ loops, on }) => loops && on) && sounds.some(({ short, on, when, context, out }) =>
    short && on && out.gain.value > 0 && when >= sounds.find(({ loops, on }) => loops && on).when && context.currentTime > when)`,
  '저장한 드릴은 반주가 재생되는 동안에도 메트로놈이 난다');
  const record = () => run(`JSON.parse(localStorage.getItem('drum-practice.best') ?? '{}')['${saved.song.id}']?.loop ?? 0`);
  for (let i = 0; i < 100 && await record() < 100; i++) await wait(150);
  assert.equal(await record(), 100, '연습 기록');
  await tap('#play-toggle');
  await tap('#back-to-songs');

  // 읽는 도중 두 종류의 연습을 고를 수 있고, 결과가 와도 보고 있던 연습이 그대로다.
  await fake();
  await tap('#open-drill');
  await until(`!document.querySelector('#drill-review').hidden`);
  await chooseAgain();
  await tapIn('#drill-new');
  await tapIn('#drill-new');
  await set(`{ hold: true }`);
  await link();
  await until(`calls.some(({ url }) => url.endsWith('${jobPath}'))`);
  const video = await jobKept();
  assert.deepEqual(video, { job: 'b'.repeat(32), saved: [] });
  await until(`!document.querySelector('#drill-pick').hidden`);
  await checkTop('바로 치는 연습 고르기');
  if (shots) await writeFile(path.join(shots, `${view}-드릴고르기.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  assert.deepEqual(await run(`['pad', 'kit'].map((group) => [...document.querySelectorAll('#drill-' + group + '-items li > button:first-child')].map(
    (button) => Boolean(button.querySelector('b').textContent && button.querySelector('small').textContent)))`), [Array(6).fill(true), Array(3).fill(true)]);
  await choose('kit', 3);
  assert.equal(await heading(), '짧게 몰아치고 처음으로');
  assert.equal(await shown('#drill-hand-key'), false);
  assert.equal(await shown('#drill-unsure'), false);
  await chooseAgain();
  assert.equal(await shown('#drill-busy'), true);
  await choose('pad', 6);
  assert.equal(await heading(), '같은 박에 더 자주 치기');
  assert.equal(await shown('#drill-hand-key'), true);
  assert.equal(await shown('#drill-unsure'), false);
  assert.equal(await shown('#drill-edit'), false);
  await checkTop('패드 연습');
  if (shots) await writeFile(path.join(shots, `${view}-패드.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  const had = await count();
  await run(`reply.sound = 502`);
  await tapIn('#drill-save');
  await said('저장했습니다');
  assert.equal(await count(), had + 1);
  assert.equal(await heading(), '같은 박에 더 자주 치기', '패드 연습은 저장한 곳에 머문다');
  assert.equal(await run(`document.querySelector('#drill-save').disabled`), true);
  assert.deepEqual(await jobKept(), video, '영상 일은 그대로');
  await run(`reply.hold = false`);
  await until(`document.querySelector('#drill-reading').checkVisibility()`);
  assert.equal(await heading(), '같은 박에 더 자주 치기');
  assert.equal(await run(`calls.filter(({ method, url }) => method === 'POST' && url.endsWith('/drill')).length`), 1);
  assert.equal(await run(`calls.some(({ url }) => url.endsWith('/cancel'))`), false);
  const pad = '패드 · 리듬 쪼개기 4·8·16·4';
  const offline = await stored(pad);
  assert.deepEqual(await mimeOf(offline.song.id), ['audio/wav', 'audio/wav', 'RIFF']);
  await tapIn('#drill-reading');
  assert.equal(await heading(), '싱글 스트로크', '영상 결과도 바로 치는 화면에서 연다');
  await closeDrill();
  await openExercise(pad);
  await practiceReady();
  assert.equal(await text('#practice-title'), pad);
  await tap('#sheet [data-num="2"]');
  near([await mediaTime()], [offline.bars[1].start], .02);
  // 반복 구간은 소리 엔진이 내고 video는 멈춰 두므로, 시각이 앞으로 가는지로 본다.
  await tap('#play-toggle');
  const startedAt = await run(`Number(document.querySelector('#scrub').value)`);
  await until(`document.querySelector('#play-toggle').textContent === '멈추기' && Number(document.querySelector('#scrub').value) > ${startedAt} + 0.5`);
  await tap('#play-toggle');
  await tap('#back-to-songs');
  await tap('#open-drill');
  assert.equal(await heading(), '싱글 스트로크');
  await chooseAgain();
  await tapIn('#drill-new');
  await tapIn('#drill-new');
  await run(`localStorage.removeItem('drum-practice.youtube-connection')`);
  await choose('kit', 3);
  const requests = await run(`calls.length`);
  await tapIn('#drill-save');
  await said('저장했습니다');
  assert.equal(await run(`calls.length`), requests, '연결 정보 없이 소리를 요청하지 않는다');
  assert.deepEqual(await mimeOf((await stored('세트 · 필인 뒤 1박으로 돌아오기')).song.id), ['audio/wav', 'audio/wav', 'RIFF']);
  assert.equal(await heading(), '짧게 몰아치고 처음으로');
  await closeDrill();
  await tap('#open-drill');
  assert.equal(await shown('#drill-pick'), true, '기본 연습에서는 탭으로 돌아오면 목록을 본다');
  await tap('#open-songs');
  await run(`window.fetch = realFetch`);
  await run(`localStorage.removeItem('drum-practice.youtube-connection')`);
  await run(`((value) => (value === null ? localStorage.removeItem('drum-practice.loop-options') : localStorage.setItem('drum-practice.loop-options', value)))(${JSON.stringify(options)})`);
}

async function chartSong() {
  const title = '채보 브라우저 시험';
  const photoJob = 'd'.repeat(32);
  // 한 줄에 4마디, 한 쪽에 최대 8줄이 들어가도 두 쪽을 만든다.
  const starts = Array.from({ length: 36 }, (_, i) => i * 2 + (i % 2 ? .14 : 0));
  const bars = starts.map((start) => ({
    start, beats: [0, .5, 1, 1.5, 2].map((beat) => start + beat),
    notes: [{ tick: 0, dur: 24, on: ['kick'], seen: false }, { tick: 24, dur: 72, on: ['snare'], seen: true }],
  }));
  const photoBar = { notes: bars[0].notes.map((note) => ({ ...note, seen: true })) };
  const photoBars = [photoBar, photoBar, photoBar, photoBar, { notes: [{ tick: 0, dur: 96, on: [] }] }];
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => {
      const connection = 'drum-practice.youtube-connection';
      localStorage.setItem(connection, 'https://chart-test.example/drum#test');
      window.chartRealFetch = window.fetch;
      window.fetch = async (url, options = {}) => {
        const endpoint = String(url);
        if (!endpoint.startsWith('https://chart-test.example/')) return chartRealFetch(url, options);
        if (endpoint.endsWith('/chartfix')) return options.method === 'POST' ?
          Response.json({ job: '${photoJob}' }, { status: 202 }) : Response.json({ ready: true });
        if (endpoint.endsWith('/${photoJob}')) return Response.json({ state: 'done', chartfix: {
          meter: '4/4', bars: ${JSON.stringify(photoBars)},
        } });
        return new Response(null, { status: 503 });
      };
    })();
  ` });
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const shown = (selector) => run(`document.querySelector('${selector}').checkVisibility()`);
  try {
    await open();
    assert.equal(await run(`document.querySelector('#chart-create') === null`), true, '노래만 올리는 메뉴가 없다');
    await run(`(async () => {
      const { chartBundle, layoutChart, readChart, renderChartPages } = await import('./chart.js');
      const repo = await (await import('./db.js')).openRepo();
      const newId = () => crypto.randomUUID();
      const chart = readChart({ meter: '4/4', bpm: 120, bars: ${JSON.stringify(bars)} });
      chart.title = '${title}';
      chart.pages = layoutChart(chart);
      const pages = await renderChartPages(chart, newId);
      const media = { id: newId(), mime: 'audio/wav', blob: makeSound(74).slice(0, undefined, 'audio/wav') };
      await repo.addAll([chartBundle({ id: newId(), chart, title: chart.title, pages, media, duration: 74, newId })]);
    })()`);
    await open();
    await until(`[...document.querySelectorAll('.song')].some((button) => button.textContent.includes('${title}'))`);
    const saved = await stored(title);
    assert.deepEqual(saved.bars.map(({ start }) => start), starts);
    assert.equal(saved.song.pageIds.length, 2);
    const secondPage = saved.song.chart.pages[1].first;
    assert.equal(saved.song.tempo, undefined);
    await openSong(title);
    await practiceReady();
    // 전화에서 반 줄 보기가 켜지면 쪽 넘기기는 세로 태블릿 크기에서 확인한다.
    const split = await pageShown() === null;
    if (split) await resize(820, 1180);
    try {
      await until(`document.querySelector('#sheet-pager').checkVisibility()`);
      await tap('#sheet-next');
      assert.equal(await pageShown(), '2 / 2쪽');
      await tap('#sheet-prev');
      assert.equal(await pageShown(), '1 / 2쪽');
    } finally {
      if (split) await resize(width, height);
    }
    await click('#sheet [data-num="5"]');
    near([await mediaTime()], [starts[4]], .03);
    if (await text('#loop-toggle') === '반복 끄기') await click('#loop-toggle');
    await click('#loop-toggle');
    if (await run("document.querySelector('#loop-neighbors').checked")) await click('#loop-neighbors');
    await click('#sheet [data-num="5"]');
    await click('#loop-toggle');
    await click('#slower');
    await until(`(async () => {
      const repo = await (await import('./db.js')).openRepo();
      return (await repo.load('${saved.song.id}')).song.loop.rate < 1;
    })()`);
    const looping = await stored(title);
    near([looping.song.loop.a, looping.song.loop.b], [starts[4], starts[5]], .03);
    await click('#open-fix');
    assert.equal(await shown('#fix-chart-photo'), true);
    assert.equal(await shown('#fix-chart'), true);
    assert.equal(await run(`(() => {
      let picked = false;
      document.querySelector('#chart-photo').addEventListener('click', (event) => {
        event.preventDefault();
        picked = true;
      }, { once: true });
      document.querySelector('#fix-chart-photo').click();
      return picked;
    })()`), true);
    await run(`makePage(1).then((image) => pick('#chart-photo', [new File([image], '사진.png', { type: 'image/png' })]))`);
    await until(`document.querySelector('#chart-photo-undo').checkVisibility()`);
    assert.equal(await text('#chart-edit-state'),
      '1~36마디를 사진대로 바꿨어요. 위치가 확실하지 않은 사진 마디 1개는 건너뛰었어요. 그 줄만 다시 찍어 올려 주세요.');
    await click('#chart-photo-undo');
    await click('#chart-next');
    assert.equal(await text('#chart-page'), '2 / 2쪽');
    await until(`document.querySelector('#drill-note').textContent.startsWith('${secondPage + 1}마디')`);
    await click('#drill-drums [data-drum="rim"]');
    // 손으로 고치기 화면에서도 펜슬 ○로 음표가 들어간다(2쪽 첫 마디 3박, 스네어).
    const circle = await run(`(async () => {
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      const { layoutDrill, HEADS, LEADIN, S, TAIL } = await import('./drill-score.js');
      const chart = ${JSON.stringify(saved.song.chart)};
      const { first, count, dense } = chart.pages[1];
      const layout = layoutDrill({ ...chart, bars: chart.bars.slice(first, first + count) }, { dense, chart: true });
      const row = layout.rows[0];
      const { left, right } = row.bars[0];
      const canvas = document.querySelector('#drill-score canvas');
      canvas.scrollIntoView({ block: 'start' });
      const box = canvas.getBoundingClientRect();
      // 전화의 축소된 악보에서도 7px 탭 범위를 벗어나는 획을 그린다.
      const radius = Math.max(S, 5 * layout.width / box.width);
      return Array.from({ length: 13 }, (_, i) => [
        box.left + (left + LEADIN + 48 * (right - left - LEADIN - TAIL) / 96 + radius * Math.cos(i / 12 * 2 * Math.PI)) * box.width / layout.width,
        box.top + (row.top + HEADS.snare * S + radius * Math.sin(i / 12 * 2 * Math.PI)) * box.height / layout.height]);
    })()`);
    const pen = (type, [x, y]) => send('Input.dispatchMouseEvent', {
      type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force: .5,
    });
    await pen('mousePressed', circle[0]);
    for (const point of circle.slice(1)) await pen('mouseMoved', point);
    await pen('mouseReleased', circle.at(-1));
    await until(`document.querySelector('#chart-edit-state').textContent.includes('스네어 넣었어요')`);
    await click('#drill-save');
    await practiceReady();
    const edited = await stored(title);
    assert.equal(edited.song.chart.bars[secondPage].notes[0].on.includes('rim'), true);
    assert.deepEqual(edited.song.chart.bars[secondPage].notes.find(({ tick }) => tick === 48)?.on, ['snare']);
    assert.deepEqual(edited.bars.map(({ start }) => start), starts);
    assert.notDeepEqual(edited.song.pageIds, saved.song.pageIds);
    assert.equal(edited.song.mediaId, saved.song.mediaId);

    // Use the other tab's snapshot after the new chart has already been saved.
    const ink = [{ color: '#d3261c', points: [[100, 100, 2]] }];
    await run(`(async () => {
      const repo = await (await import('./db.js')).openRepo();
      const { song, bars } = ${JSON.stringify(looping)};
      const id = song.pageIds[1];
      await repo.saveNotes(song.id, { [id]: ${JSON.stringify(ink)} }, { id, previousIds: song.pageIds });
      await repo.saveChartLoop(song.id, { rate: .75 }, bars, song.pageIds);
    })()`);
    const otherTab = await stored(title);
    assert.deepEqual(otherTab.song.notes[edited.song.pageIds[1]], ink);
    assert.equal(otherTab.song.loop.rate, .75);
    assert.deepEqual(otherTab.bars, edited.bars);

    await click('#back-to-songs');
    await openSong(title);
    await practiceReady();
    const time = starts[secondPage] + .25;
    await scrubTo(time);
    await click('#open-fix');
    await click('#fix-chart');
    assert.equal(await text('#chart-page'), '2 / 2쪽');
    assert.equal(await shown('#drill-drums'), true);
    await click('#drill-list-back');
    await practiceReady();
    near([await mediaTime()], [time], .03);
    if (await pageShown() !== null) assert.equal(await pageShown(), '2 / 2쪽');
    await click('#back-to-songs');
  } finally {
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await run(`localStorage.removeItem('drum-practice.youtube-connection');
      if (window.chartRealFetch) window.fetch = chartRealFetch;`);
  }
}

// 연습 탭: 저장한 연습 가려 보이기, 별, 끌어 지우기와 되돌리기, 이어 치기, 기록
async function practiceList() {
  await run(`localStorage.clear(); localStorage['drum-practice.click'] = '{"lead":false}'`);
  await open();
  await run(`(async () => {
    const [{ openRepo }, { drillBundle, readDrills, LEAD }, { layoutDrill }, { PRESETS }, { renderDrill, wavOf }] = await Promise.all(
      ['./db.js', './drill.js', './drill-score.js', './drill-presets.js', './drill-sound.js'].map((name) => import(name)));
    const repo = await openRepo();
    for (const { id } of await repo.list()) await repo.deleteSong(id);
    const bundles = [];
    for (const [side, title] of [['pad', '패드 · 옛 저장'], ['kit', '연습']]) {
      const [drill] = readDrills(PRESETS[side]).drills;
      const layout = layoutDrill(drill);
      const page = document.createElement('canvas');
      Object.assign(page, { width: layout.width, height: layout.height });
      const blob = await new Promise((done) => page.toBlob(done, 'image/png'));
      const pcm = renderDrill(drill);
      const made = drillBundle({ drill, layout, duration: pcm.length / 44100, newId: () => crypto.randomUUID(),
        page: { id: crypto.randomUUID(), mime: 'image/png', blob }, media: { id: crypto.randomUUID(), mime: 'audio/wav', blob: new Blob([wavOf(pcm)], { type: 'audio/wav' }) } });
      made.song.title = title;
      delete made.song.exercise; // 표시가 없던 때에 저장한 것
      bundles.push(made);
    }
    await repo.addAll(bundles);
  })()`);
  await open();
  const names = (list) => run(`[...document.querySelectorAll('${list} li b')].map((node) => node.textContent)`);
  assert.equal(await run(`document.querySelectorAll('#song-list li').length`), 0, '내 곡에는 곡만');
  await tap('#open-drill');
  await tap('#side [data-side="pad"]');
  assert.deepEqual(await names('#mine-items'), ['패드 · 옛 저장']);
  assert.equal(await run(`document.querySelector('#drill-kit-items').checkVisibility()`), false);
  await tap('#side [data-side="kit"]');
  assert.deepEqual(await names('#mine-items'), ['연습']);
  const count = () => run(`document.querySelectorAll('#drill-kit-items li').length`);
  const all = await count();
  await run(`document.querySelector('#drill-kit-items .star').click()`);
  assert.equal((await names('#mine-items')).length, 2);
  // 손가락으로 끌어도 지우기가 나온다.
  {
    const [x, y] = await center('#drill-kit-items li:last-child');
    await put(true, 'Pressed', [x, y]);
    for (const dx of [20, 60, 120]) await put(true, 'Moved', [x - dx, y]);
    await put(true, 'Released', [x - 120, y]);
    await until(`document.querySelector('#drill-kit-items li:last-child .swipe-delete').checkVisibility()`);
    assert.equal(await run(`document.querySelector('#drill-review').hidden`), true);
    await run(`document.querySelector('#drill-kit-items li:last-child').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  }
  // 왼쪽으로 끌면 지우기가 나오고, 누르면 바로 되돌릴 수 있다.
  assert.equal(await run(`document.querySelector('.swipe-delete:not([hidden])')`), null);
  const [x, y] = await center('#drill-kit-items li:first-child');
  await mouse('mousePressed', [x, y]);
  await mouse('mouseMoved', [x - 120, y]);
  await mouse('mouseReleased', [x - 120, y]);
  assert.equal(await run(`document.querySelector('#drill-kit-items .swipe-delete').checkVisibility()`), true);
  assert.equal(await run(`document.querySelector('#drill-review').hidden`), true, '끌어도 연습은 열리지 않는다');
  await check('연습 끌어 지우기');
  await tap('#drill-kit-items li:first-child .swipe-delete');
  assert.equal(await count(), all - 1);
  await tap('#toast button');
  assert.equal(await count(), all);
  // 마우스는 오른쪽 누르기
  await run(`document.querySelector('#drill-kit-items li').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
  await tap('#drill-kit-items li:first-child .swipe-delete');
  await tap('#drill-restore');
  assert.equal(await count(), all);
  // 저장한 연습 지우기. 다시 열어도 되살아나지 않는다.
  await run(`document.querySelector('#mine-items li').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
  await tap('#mine-items li:first-child .swipe-delete');
  assert.deepEqual(await names('#mine-items'), []);
  await open();
  assert.equal(await stored('연습').catch(() => null), null, '되돌릴 시간 안에 닫아도 지워진다');
  await tap('#open-drill');
  await tap('#side [data-side="pad"]');
  // 저장한 연습 열고 치면 기록이 남고, 뒤로 가면 연습 탭이다.
  await tap('#mine-items li:first-child button');
  await until(`!document.querySelector('#practice').hidden && !document.querySelector('#play-toggle').disabled`);
  await tap('#play-toggle');
  await wait(2500);
  await tap('#play-toggle');
  await tap('#back-to-songs');
  await until(`!document.querySelector('#drills').hidden`);
  await tap('#open-records');
  assert.match(await text('#log-list'), /패드 · 옛 저장전곡 · \d+ BPM · 1분 미만/);
  await check('기록');
  await tap('#open-drill');
  await check('연습 탭 패드');
  assert.equal(await text('#chain-open'), '연습 시작');
  await tap('#chain-open');
  assert.equal(await text('#chain-heading'), '연습 시작');
  assert.equal(await text('#chain-start'), '전체 시작');
  await run(`document.querySelectorAll('#chain-items button')[1].click()`);
  await run(`document.querySelectorAll('#chain-items button')[0].click()`);
  assert.deepEqual(await run(`[...document.querySelectorAll('#chain-items .order')].slice(0, 2).map((node) => node.textContent)`), ['2', '1']);
  assert.equal(await text('#chain-start'), '2개 시작');
  await check('연습 시작');
  const countStarted = `!document.querySelector('#chain-count').hidden && document.querySelector('#chain-count').textContent === '4'`;
  await tap('#chain-start');
  await until(countStarted, '한 마디 세기 시작');
  assert.equal(await text('#chain-now'), '');
  await tap('#chain-stop');
  assert.equal(await run(`document.querySelector('#chain-count').hidden`), true);
  await tap('#chain-start');
  await until(countStarted, '다시 시작하면 새로 한 마디를 센다');
  assert.equal(await run(`document.querySelector('#chain-paper').childElementCount`), 1);
  await until(`/^1\\/2 · /.test(document.querySelector('#chain-now').textContent)`);
  assert.equal(await run(`document.querySelector('#chain-count').hidden && !document.querySelector('#chain-count').checkVisibility()`), true);
  await check('이어 치는 중');
  await tap('#chain-stop');
  await tap('#close-chain');
  await tap('#side [data-side="kit"]');
  await tap('#chain-open');
  assert.ok(await run(`document.querySelector('#chain-start').disabled && !document.querySelector('#chain-empty').hidden`));
  assert.match(await text('#chain-empty'), /기본 연습을 고르거나.*별을 눌러 지정/);
  assert.equal(await run(`document.querySelector('#chain-play').hidden`), true);
  await tap('#close-chain');
  // 약한 부분: 곡과 마디가 보이고, 눌러 그 부분을 치고, 지우면 그 구간만 빠진다.
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(20) };
    const id = crypto.randomUUID();
    const bars = Array.from({ length: 4 }, (_, i) => ({ id: crypto.randomUUID(), songId: id, pageId: page.id, start: 1 + i * 2, end: null, joinsNext: false, x: .1 + i * .2, y: .2, w: .2, h: .2 }));
    await repo.addAll([{ song: { id, title: '약한 곡', pageIds: [page.id], mediaId: media.id, loop: { a: null, b: null, rate: 1, prepSec: 0, weak: [{ page: 0, x: .2, y: .3 }, { page: 0, x: .6, y: .3 }] } }, assets: [page, media], bars }]);
  })()`);
  await open();
  await tap('#open-drill');
  await tap('#side [data-side="kit"]');
  const weakRows = () => run(`[...document.querySelectorAll('#weak-items li > button:first-child')].map((node) => node.textContent)`);
  await until(`document.querySelectorAll('#weak-items li').length === 2`);
  assert.deepEqual(await weakRows(), ['약한 곡1번 마디', '약한 곡3번 마디']);
  await check('약한 부분 목록');
  const points = async () => (await stored('약한 곡')).song.loop.weak;
  await run(`document.querySelector('#weak-items li').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
  await tap('#weak-items li:first-child .swipe-delete');
  await until(`document.querySelectorAll('#weak-items li').length === 1`);
  assert.deepEqual(await points(), [{ page: 0, x: .6, y: .3 }]);
  await tap('#toast button');
  await until(`document.querySelectorAll('#weak-items li').length === 2`);
  assert.equal((await points()).length, 2);
  await tap('#weak-items li:nth-child(2) > button');
  await until(`!document.querySelector('#practice').hidden && /3번 마디/.test(document.querySelector('#tip').textContent)`);
  await tap('#back-to-songs');
  await until(`!document.querySelector('#drills').hidden`);

  const before = await stored('약한 곡');
  const previousLog = await run(`JSON.parse(localStorage['drum-practice.log'])`);
  await run(`document.querySelector('#drill-kit-items .star').click()`);
  const [designated] = await names('#mine-items');
  await tap('#chain-open');
  await until(`!document.querySelector('#chain-start').disabled`);
  assert.deepEqual(await names('#chain-weak'), ['약한 곡'], '떨어진 약한 구간이 한 곡으로 묶인다');
  assert.deepEqual(await run(`[...document.querySelectorAll('#chain-items h3')].map((heading) => heading.textContent)`),
    ['지정한 연습', '약한 부분 연습', '기본 연습']);
  await run(`document.querySelector('#chain-weak button').click(); document.querySelector('#chain-mine button').click()`);
  assert.equal(await text('#chain-weak .order'), '1');
  assert.equal(await text('#chain-mine .order'), '2');
  await run(`document.querySelector('#chain-weak button').click(); document.querySelector('#chain-mine button').click()`);
  assert.equal(await text('#chain-start'), '전체 시작');
  await run(`document.querySelector('#chain-speed-mode [data-bpm=fixed]').click();
    const bpm = document.querySelector('#chain-bpm');
    bpm.value = '240'; bpm.dispatchEvent(new Event('change', { bubbles: true }));`);
  await tap('#chain-sound');
  await tap('#click-mode [data-mode=click]');
  await run(`document.querySelector('#close-click').click()`);
  await until(`!document.querySelector('#click-dialog').open`);
  await tap('#chain-start');
  await until(`document.querySelector('#chain-count-info').textContent === ${JSON.stringify(`1/2 · ${designated} · 1/4번째 · 240 BPM`)}`);
  for (const bar of [1, 3]) {
    const next = bar === 1 ? '다음 · 2/2 · 약한 곡 · 3번 마디 · 240 BPM' : '마지막 연습';
    await until(`document.querySelector('#chain-now').textContent === '2/2 · 약한 곡 · ${bar}번 마디 · 240 BPM' &&
      document.querySelector('#chain-next').textContent === ${JSON.stringify(next)} &&
      document.querySelector('#chain-paper .chain-bar')`, '약한 부분', 40000);
    const [crop, image] = await positions('#chain-paper > .crop', '#chain-paper > .crop img');
    assert.ok(Math.abs(crop.width / image.width - .8) < .02 && crop.height < image.height, '마디가 속한 악보 줄 전체를 보여 준다');
    const [mark] = await positions('#chain-paper .chain-bar');
    assert.ok(Math.abs(mark.width / crop.width - .25) < .02 && Math.abs((mark.left - crop.left) / crop.width - (bar - 1) / 4) < .02,
      '지금 칠 마디만 표시한다');
  }
  await until(`document.querySelector('#chain-status').textContent === '연습을 마쳤습니다.'`);
  const recorded = await run(`JSON.parse(localStorage['drum-practice.log'])`);
  assert.deepEqual(recorded.slice(0, previousLog.length), previousLog);
  assert.deepEqual(recorded.slice(previousLog.length).filter(({ count }) => count).map(({ name, bars, bpm, weak }) => [name, bars, bpm, weak]),
    [[designated, undefined, 240, undefined], ['약한 곡', '1번 마디', 240, true], ['약한 곡', '3번 마디', 240, true]]);
  assert.deepEqual(await stored('약한 곡'), before);
  await tap('#close-chain');
}

async function requiredPracticeClicks() {
  const title = '0000-B 메트로놈 필수 확인 곡';
  const ownTitle = '0000-A 메트로놈 필수 확인 일반 곡';
  const nextTitle = '0000-C 메트로놈 필수 확인 다음 곡';
  const videoTitle = '메트로놈 필수 영상 연습';
  const brokenTitle = '메트로놈 필수 깨진 연습';
  const delayedTitle = '메트로놈 필수 풀기 실패 연습';
  const keys = ['drum-practice.click', 'drum-practice.chain-settings', 'drum-practice.master-volume'];
  const settings = [{ music: 1, click: 0, rest: true, restOn: 1, restOff: 1, lead: false }, { mode: 'music', fixed: false, bpm: 100 }, 100];
  const previous = await run(`${JSON.stringify(keys)}.map((key) => localStorage.getItem(key))`);
  const ids = await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const audio = context.createMediaStreamDestination();
    oscillator.connect(audio);
    const canvas = Object.assign(document.createElement('canvas'), { width: 32, height: 32 });
    const stream = canvas.captureStream(10);
    stream.addTrack(audio.stream.getAudioTracks()[0]);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/mp4' });
    const chunks = [];
    recorder.ondataavailable = ({ data }) => chunks.push(data);
    const recorded = new Promise((resolve) => { recorder.onstop = resolve; });
    await context.resume();
    oscillator.start();
    recorder.start();
    const timer = setInterval(() => canvas.getContext('2d').fillRect(0, 0, 32, 32), 100);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    recorder.stop();
    await recorded;
    clearInterval(timer);
    for (const track of stream.getTracks()) track.stop();
    await context.close();
    const video = new Blob(chunks, { type: 'video/mp4' });
    const bundles = await Promise.all(${JSON.stringify([title, videoTitle, brokenTitle, delayedTitle, ownTitle, nextTitle])}.map(async (title, index) => {
      const id = crypto.randomUUID();
      const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
      const media = { id: crypto.randomUUID(), mime: index === 1 ? video.type : 'audio/wav',
        blob: index === 1 ? video : index === 2 ? new Blob(['깨진 음원']) : makeSound(index === 3 ? 3 : 4) };
      const bars = [0, 1].map((start) => ({ id: crypto.randomUUID(), songId: id, pageId: page.id,
        start, end: start + 1, joinsNext: true, x: .1 + start * .4, y: .2, w: .4, h: .2 }));
      const weak = index === 0 || index >= 4 ? [{ page: 0, x: .3, y: .3 }] : [];
      const song = { id, title, star: Boolean(weak.length), pageIds: [page.id], mediaId: media.id,
        tempo: { bpm: 240, beats: 4 }, loop: { a: null, b: null, rate: 1, prepSec: 0, weak } };
      if (index < 4) song.exercise = index === 2 ? 'kit' : 'pad';
      return { song, assets: [page, media], bars };
    }));
    await repo.addAll(bundles);
    ${JSON.stringify(keys)}.forEach((key, i) => localStorage.setItem(key, JSON.stringify(${JSON.stringify(settings)}[i])));
    return bundles.map(({ song }) => song.id);
  })()`);
  const storedSettings = () => run(`${JSON.stringify(keys)}.map((key) => JSON.parse(localStorage.getItem(key)))`);
  const shortClicks = 'sounds.filter(({ short, on }) => short && on)';
  const closeChainSound = async () => {
    await run(`document.querySelector('#close-click').click()`);
    await until(`!document.querySelector('#click-dialog').open`);
  };
  try {
    await open();
    await run(spySounds);
    await tap('#open-drill');
    await tap('#side [data-side="pad"]');
    await tap('#drill-pad-items li:first-child button');
    await tap('#drill-listen');
    await until(`sounds.some(({ loops, on }) => loops && on) && ${shortClicks}.some(({ out, context, when }) =>
      out.gain.value > 0 && context.currentTime > when)`, '드릴 반주와 크기 0에서 실제 클릭');
    await tap('#open-click');
    assert.equal(await text('#drill-listen'), '재생', '설정을 열면 드릴과 클릭을 함께 멈춘다');
    await tap('#close-click');
    await until(`!document.querySelector('#click-dialog').open && !document.querySelector('#drills').inert`);
    await tap('#drill-list-back');

    await tap('#chain-open');
    assert.equal(await text('#chain-start'), '전체 시작');
    assert.equal(await text('#chain-sound'), '소리 설정 · 함께');
    await tap('#chain-sound');
    assert.deepEqual(await run(`[
      document.querySelector('#click-mode [data-mode=music]').disabled,
      document.querySelector('#click-mode [data-mode=mixed]').ariaPressed,
      document.querySelector('#mix-click').valueAsNumber,
      document.querySelector('#chain-click-why').checkVisibility(),
      document.querySelector('#click-rest').checkVisibility(),
      document.querySelector('#click-rest').checked,
      document.querySelector('#click-rest-counts').checkVisibility(),
      document.querySelector('#click-rest-on').valueAsNumber,
      document.querySelector('#click-rest-off').valueAsNumber
    ]`), [true, 'true', 0, true, true, true, true, 1, 1]);
    assert.equal(await text('#chain-click-why'), '연습 시작에는 메트로놈이 항상 함께 납니다. 크기를 0으로 두면 기본 크기로 들립니다.');
    await closeChainSound();
    await run(`for (const name of ${JSON.stringify([title, videoTitle])}) {
      [...document.querySelectorAll('#chain-mine button')].find((button) => button.querySelector('b').textContent === name).click();
    }`);
    assert.equal(await text('#chain-start'), '2개 시작');
    for (const rest of [true, false]) {
      if (!rest) {
        await tap('#chain-sound');
        await run(`document.querySelector('#click-rest').click()`);
        assert.equal(await run(`document.querySelector('#click-rest-counts').hidden`), true);
        await closeChainSound();
      }
      const saved = await storedSettings();
      assert.equal(saved[0].rest, rest);
      await run('sounds.length = 0');
      await tap('#chain-start');
      await until(`!document.querySelector('#chain-play').hidden`);
      assert.equal(await run(`document.querySelector('#chain-sound').click(); document.querySelector('#click-dialog').open`), false);
      await until(`document.querySelector('#chain-status').textContent.includes('연습을 마쳤습니다.')`);
      assert.equal(await text('#chain-status'), '연습을 마쳤습니다.');
      const ticks = await run(`${shortClicks}.map(({ when, out }) => ({ when, gain: out.gain.value }))
        .sort((a, b) => a.when - b.when)`);
      const expected = Array.from({ length: 20 }, (_, beat) => beat / 4)
        .filter((time) => !rest || time < 2 || (time >= 3 && time < 4));
      near(ticks.map(({ when }) => when - ticks[0].when), expected);
      near(ticks.map(({ gain }) => gain), Array(expected.length).fill(0.5), 0.01);
      const backing = await run(`sounds.filter(({ short, on }) => !short && on).map(({ when }) => when).sort((a, b) => a - b)`);
      near(backing.map((when) => when - ticks[0].when), [1, 3]);
      assert.deepEqual(await storedSettings(), saved, '실행 중에만 모드와 크기를 보정한다');
    }
    await tap('#chain-sound');
    await run(`document.querySelector('#click-rest').click()`);
    const restored = await storedSettings();
    await closeChainSound();
    await tap('#close-chain');

    const soundingClicks = `${shortClicks}.filter(({ out, context, when }) => out.gain.value > 0 && context.currentTime > when)`;
    const played = "document.querySelector('#play-toggle').textContent === '멈추기'";
    const mode = (name) => run(`document.querySelector('#click-mode [data-mode=${name}]').ariaPressed`);
    const requireMusicDisabled = async () => {
      assert.deepEqual(await run(`[
        document.querySelector('#click-mode [data-mode=music]').disabled,
        document.querySelector('#click-mode [data-mode=music]').getAttribute('aria-describedby'),
        document.querySelector('#exercise-click-why').checkVisibility(),
        document.querySelector('#chain-click-why').hidden
      ]`), [true, 'exercise-click-why', true, true]);
      assert.doesNotMatch(await text('#exercise-click-why'), /연습 시작/);
      await run(`document.querySelector('#click-mode [data-mode=music]').click()`);
      assert.equal(await mode('music'), 'false');
    };
    const clickOnly = async (name, releaseDecode = false) => {
      await openExercise(name);
      await practiceReady();
      await run('sounds.length = 0');
      await tap('#play-toggle');
      if (releaseDecode) {
        assert.equal(await run(played), true, '음악을 푸는 중에 재생을 누른다');
        assert.equal(await run('sounds.length'), 0);
        await run(`failPracticeDecode(new Error('시험용 음원 풀기 실패'))`);
      }
      await until(`${played} && ${soundingClicks}.some(({ out }) => out.gain.value === 1)`, name + ' 메트로놈만 실제 재생');
      assert.equal(await run(`document.querySelector('#video').paused && sounds.every(({ short, on }) => short || !on)`), true);
      await tap('#play-toggle');
      await tap('#click-toggle');
      await requireMusicDisabled();
      assert.equal(await mode('click'), 'true');
      assert.equal(await run(`document.querySelector('#click-mode [data-mode=mixed]').disabled`), true);
      assert.match(await text('#click-why'), /함께 들을 수 없습니다/);
      await tap('#close-click');
      await tap('#back-to-songs');
      assert.deepEqual(await storedSettings(), restored);
    };

    await openExercise(title);
    await practiceReady();
    await run('sounds.length = 0');
    await tap('#play-toggle');
    await until(`sounds.some(({ short, on }) => !short && on) && ${soundingClicks}.some(({ out }) => out.gain.value === 0.5)`,
      '연습 탭의 저장 연습은 창을 열지 않아도 반주와 기본 크기의 클릭이 난다');
    await tap('#play-toggle');
    await tap('#click-toggle');
    await requireMusicDisabled();
    assert.equal(await mode('mixed'), 'true');
    assert.deepEqual(await run(`[document.querySelector('#mix-click').valueAsNumber, document.querySelector('#mix-click').ariaValueText]`),
      [0, '0, 기본 크기로 재생']);
    await tap('#click-mode [data-mode=click]');
    assert.equal(await mode('click'), 'true');
    await tap('#close-click');
    await tap('#back-to-songs');
    await openExercise(title);
    await practiceReady();
    await tap('#click-toggle');
    assert.equal(await mode('mixed'), 'true', '다시 열면 저장 연습 기본 모드로 돌아온다');
    await tap('#close-click');
    await tap('#back-to-songs');

    await clickOnly(videoTitle);
    await clickOnly(brokenTitle);
    await run(`(() => {
      const decode = OfflineAudioContext.prototype.decodeAudioData;
      OfflineAudioContext.prototype.decodeAudioData = function (data, ...rest) {
        if (data.byteLength !== 24044) return decode.call(this, data, ...rest);
        return new Promise((resolve, reject) => { window.failPracticeDecode = reject; });
      };
    })()`);
    await clickOnly(delayedTitle, true);

    await tapWeakAll();
    await until(`document.querySelector('#practice-title').textContent === ${JSON.stringify(ownTitle)}`);
    await practiceReady();
    await tap('#click-toggle');
    assert.equal(await mode('music'), 'true');
    await run(`document.querySelector('#close-click').click()`);
    await until(`!document.querySelector('#click-dialog').open`);
    await tap('#loop-toggle');
    await until(`document.querySelector('#practice-title').textContent === ${JSON.stringify(title)}`);
    await practiceReady();
    await tap('#click-toggle');
    await requireMusicDisabled();
    assert.equal(await mode('mixed'), 'true');
    await tap('#click-mode [data-mode=click]');
    await tap('#close-click');
    await tap('#loop-toggle');
    await until(`document.querySelector('#practice-title').textContent === ${JSON.stringify(nextTitle)}`);
    await practiceReady();
    await tap('#click-toggle');
    assert.equal(await mode('music'), 'true', '이어 연습에서 일반 곡으로 돌아오면 저장 연습 모드가 새지 않는다');
    assert.equal(await run(`document.querySelector('#click-mode [data-mode=music]').disabled`), false);
    await tap('#close-click');
    await tap('#back-to-songs');
    await tap('#open-songs');
    await openSong(ownTitle);
    await practiceReady();
    await run('sounds.length = 0');
    await tap('#play-toggle');
    await until(`!document.querySelector('#video').paused && document.querySelector('#video').currentTime > 0.25`);
    assert.equal(await run(`${shortClicks}.length`), 0, '내 곡은 연습에서 돌아온 뒤에도 음악만 난다');
    await tap('#play-toggle');
    await tap('#click-toggle');
    assert.deepEqual(await run(`[
      document.querySelector('#click-mode [data-mode=music]').ariaPressed,
      document.querySelector('#click-mode [data-mode=music]').disabled,
      document.querySelector('#exercise-click-why').hidden,
      document.querySelector('#mix-click').valueAsNumber
    ]`), ['true', false, true, 0]);
    assert.deepEqual(await storedSettings(), restored);
    await tap('#close-click');
    await tap('#back-to-songs');
  } finally {
    await run(`(async () => {
      const repo = await (await import('./db.js')).openRepo();
      for (const id of ${JSON.stringify(ids)}) await repo.deleteSong(id);
      ${JSON.stringify(keys)}.forEach((key, i) => {
        const value = ${JSON.stringify(previous)}[i];
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      });
    })()`);
    await open();
  }
}

async function chainSettings() {
  await run(`localStorage.clear()`);
  await open();
  const title = '이어 치기 시험용 연습';
  const preset = '한 번씩, 두 번씩';
  const [broken, second, third, draft] = ['깨진 이어 치기 연습', '두 번째 음원 연습', '세 번째 음원 연습', '맞추기 전 연습'];
  let extra = [];
  const id = await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const id = crypto.randomUUID();
    const pages = await Promise.all([1, 2].map(async (n) => ({ id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(n) })));
    const media = { id: crypto.randomUUID(), mime: 'audio/wav', blob: makeSound(5) };
    const bars = pages.map(({ id: pageId }, i) => ({ id: crypto.randomUUID(), songId: id, pageId,
      start: i * 2, end: (i + 1) * 2, joinsNext: true, x: .1, y: .2, w: .8, h: .2 }));
    await repo.addAll([{ song: { id, title: ${JSON.stringify(title)}, exercise: 'pad', pageIds: pages.map(({ id }) => id),
      mediaId: media.id, tempo: { bpm: 120, beats: 4 }, loop: { a: null, b: null, rate: 1, prepSec: 0 } }, assets: [...pages, media], bars }]);
    return id;
  })()`);
  const press = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const set = (selector, value) => run(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const picker = async () => {
    await tap('#open-drill');
    await tap('#side [data-side="pad"]');
    await tap('#chain-open');
  };
  const closeSound = async () => {
    await press('#close-click');
    await until(`!document.querySelector('#click-dialog').open`);
  };
  const pickChoice = (name) => run(`[...document.querySelectorAll('#chain-items button')].find((button) => button.querySelector('b').textContent === ${JSON.stringify(name)}).click()`);
  const watchChainAudio = () => run(`(() => {
    const start = AudioBufferSourceNode.prototype.start;
    window.chainStarts = [];
    window.restoreChainAudio = () => { AudioBufferSourceNode.prototype.start = start; };
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.chainClock = this.context;
      window.chainStarts.push({ args, length: this.buffer.duration, rate: this.playbackRate.value });
      return start.apply(this, args);
    };
  })()`);
  const views = [[320, 568], [844, 390], [820, 1180], [1180, 820]];
  const checkLayout = async (playing) => {
    await settled();
    for (const [w, h] of views) {
      await resize(w, h);
      const [dialog, close, action, paper] = await positions('#chain-dialog', '#close-chain', playing ? '#chain-stop' : '#chain-start', playing ? '#chain-paper' : '#chain-pick-body');
      assert.ok(dialog.width >= w * .95 && dialog.height >= h * .95, `거의 전체 화면 ${w}×${h}`);
      for (const box of [close, action]) {
        assert.ok(box.width >= 44 && box.height >= 44);
        assert.ok(box.left >= 0 && box.right <= w && box.top >= 0 && box.bottom <= h);
      }
      assert.ok(await run(`['#chain-dialog', '${playing ? '#chain-paper' : '#chain-pick-body'}'].every((id) => {
        const node = document.querySelector(id); return node.scrollWidth <= node.clientWidth;
      })`));
      if (playing) {
        const [next] = await positions('#chain-next');
        // 흰 악보 칸은 지금 악보와 바로 아래 다음 악보를 합친 것이다.
        assert.ok(paper.height > h * .3 && paper.height + next.height > h * .46, `악보가 남는 높이를 쓴다 ${w}x${h} ${paper.height}`);
        const info = await positions('#chain-info');
        assert.ok(info[0].height > 0 && info[0].bottom <= paper.top);
      } else {
        const [controls, items] = await positions('#chain-controls', '#chain-items');
        assert.equal(controls.left, items.left);
        assert.equal(controls.width, items.width);
        if (w === 844) {
          const [sound, speed, row] = await positions('#chain-sound', '#chain-speed-mode', '#chain-items li');
          assert.ok(sound.right <= speed.left && row.bottom <= paper.bottom, '전화 가로에서 설정을 한 줄에 두고 첫 연습을 온전히 보인다');
        }
      }
    }
  };
  try {
    await open();
    await picker();
    await checkLayout(false);
    assert.equal(await run(`document.querySelector('#chain-speed-mode [data-bpm=saved]').ariaPressed`), 'true');
    assert.equal(await text('#chain-hint'), '고르지 않으면 지정한 연습을 모두 칩니다.');
    assert.equal(await text('#chain-start'), '전체 시작');
    const designated = await run(`(() => {
      const list = document.querySelector('#chain-mine');
      return '1/' + list.children.length + ' · ' + list.querySelector('b').textContent + ' · ' + list.querySelector('small').textContent;
    })()`);
    await tap('#chain-start');
    await until(`!document.querySelector('#chain-count-info').hidden`);
    assert.equal(await text('#chain-count-info'), designated, '패드에서 지정한 연습을 저장한 BPM으로 친다');
    await tap('#chain-stop');
    await press('#chain-speed-mode [data-bpm=fixed]');
    await set('#chain-bpm', 5);
    assert.equal(await run(`document.querySelector('#chain-bpm').valueAsNumber`), 30);
    await set('#chain-bpm', 350);
    assert.equal(await run(`document.querySelector('#chain-bpm').valueAsNumber`), 300);
    await set('#chain-bpm', 230);
    await press('#chain-faster');
    await press('#chain-sound');
    await press('#click-mode [data-mode=mixed]');
    await set('#mix-click', .65);
    await press('#click-mode [data-mode=click]');
    await press('#click-sounds [data-sound=cowbell]');
    await press('#click-accent');
    await closeSound();
    await open();
    await picker();
    assert.equal(await text('#chain-sound'), '소리 설정 · 메트로놈');
    assert.equal(await run(`document.querySelector('#chain-speed-mode [data-bpm=fixed]').ariaPressed`), 'true');
    assert.equal(await run(`document.querySelector('#chain-bpm').valueAsNumber`), 240);
    await press('#chain-sound');
    assert.equal(await run(`document.querySelector('#click-mode [data-mode=click]').ariaPressed`), 'true');
    assert.equal(await run(`document.querySelector('#click-sounds [data-sound=cowbell]').ariaPressed`), 'true');
    assert.equal(await run(`document.querySelector('#click-accent').checked`), false);
    assert.equal(await run(`document.querySelector('#mix-click').valueAsNumber`), .65);
    await closeSound();
    await watchChainAudio();
    await pickChoice(title);
    await pickChoice(preset);
    await tap('#chain-start');
    await until(`document.querySelector('#chain-paper img') &&
      document.querySelector('#chain-next').textContent === ${JSON.stringify(`다음 · 2/2 · ${preset} · 240 BPM`)}`);
    assert.equal(await run(`Boolean(document.querySelector('#chain-peek canvas'))`), true);
    const first = await run(`document.querySelector('#chain-paper img').src`);
    await until(`document.querySelector('#chain-paper img') && document.querySelector('#chain-paper img').src !== ${JSON.stringify(first)}`);
    const elapsed = () => run(`chainClock.currentTime - (chainClock.outputLatency || chainClock.baseLatency) - chainStarts[0].args[0]`);
    near([await elapsed()], [1.75], .13, '같은 연습의 다음 쪽을 한 박 먼저 표시한다');
    await until(`document.querySelector('#chain-paper canvas') &&
      document.querySelector('#chain-now').textContent === ${JSON.stringify(`다음 · 2/2 · ${preset} · 1/4번째 · 240 BPM`)} &&
      document.querySelector('#chain-next').textContent === ${JSON.stringify(`다음 · 2/2 · ${preset} · 240 BPM`)}`);
    near([await elapsed()], [2.75], .13, '다음 연습의 악보와 이름을 한 박 먼저 표시한다');
    await until(`document.querySelector('#chain-now').textContent === ${JSON.stringify(`2/2 · ${preset} · 1/4번째 · 240 BPM`)} &&
      document.querySelector('#chain-next').textContent === '마지막 연습'`);
    await checkLayout(true);
    for (const repeat of [2, 3, 4]) {
      const label = `2/2 · ${preset} · ${repeat}/4번째 · 240 BPM`;
      await until(`document.querySelector('#chain-now').textContent === ${JSON.stringify(label)} &&
        !document.querySelector('#chain-peek').childElementCount`);
    }
    await until(`!document.querySelector('#chain-pick').hidden`, '네 번 치고 끝난다', 40000);
    const starts = await run(`chainStarts`);
    assert.equal(starts.length, 76, '카운트인, 곡, 네 번 치는 드릴을 모두 메트로놈으로 친다');
    assert.ok(starts.every(({ args }) => args.length === 1), '메트로놈만 고르면 저장한 음원과 드릴 음원을 시작하지 않는다');
    assert.ok(Math.abs(starts[1].args[0] - starts[0].args[0] - .25) < .002);
    const log = await run(`JSON.parse(localStorage['drum-practice.log']).filter(({ count }) => count)`);
    assert.deepEqual(log.map(({ name, bpm, count }) => [name, bpm, count]), [[title, 240, 1], [preset, 240, 4]]);
    near(log.map(({ sec }) => sec), [2, 16], 0.02);

    await press('#chain-sound');
    await press('#click-mode [data-mode=mixed]');
    await closeSound();
    await run(`chainStarts.length = 0`);
    await tap('#chain-start');
    await until(`chainStarts.filter(({ args }) => args.length === 3).length === 5`, '저장 음원과 네 번 치는 드릴', 40000);
    const backing = await run(`chainStarts.filter(({ args }) => args.length === 3).sort((a, b) => a.args[0] - b.args[0])`);
    assert.ok(Math.abs(backing[0].length - 2) < .02 && backing[0].rate === 1, '저장한 음원은 음높이 유지 엔진으로 2배 빠르게 재생한다');
    assert.ok(Math.abs(backing[1].length - 5.25) < .001 && backing[1].rate === 1, '4마디 드릴은 240 BPM으로 다시 만든다');
    await tap('#chain-stop');
    await tap('#close-chain');
    assert.equal((await stored(title)).song.tempo.bpm, 120);

    extra = await run(`(async () => {
      const repo = await (await import('./db.js')).openRepo();
      const bundles = [];
      for (const [i, title] of ${JSON.stringify([broken, second, third, draft])}.entries()) {
        const id = crypto.randomUUID();
        const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
        const media = { id: crypto.randomUUID(), mime: 'audio/wav', blob: i ? makeSound(5 + i) : new Blob(['bad']) };
        const bars = i === 3 ? [] : [{ id: crypto.randomUUID(), songId: id, pageId: page.id,
          start: 0, end: 2, joinsNext: true, x: .1, y: .2, w: .8, h: .2 }];
        bundles.push({ song: { id, title, exercise: 'pad', pageIds: [page.id], mediaId: media.id,
          tempo: { bpm: 120, beats: 4 }, loop: { a: null, b: null, rate: 1, prepSec: 0 } }, assets: [page, media], bars });
      }
      await repo.addAll(bundles);
      return bundles.map(({ song }) => song.id);
    })()`);
    await open();
    await picker();
    await watchChainAudio();
    assert.equal(await run(`document.querySelector('#chain-items').textContent.includes(${JSON.stringify(draft)})`), false);
    await run(`(() => {
      const proto = OfflineAudioContext.prototype;
      const decode = proto.decodeAudioData;
      window.chainDecodes = [];
      window.restoreChainDecode = () => { proto.decodeAudioData = decode; };
      proto.decodeAudioData = function (data, ...args) {
        if ([3, 40044, 48044, 56044].includes(data.byteLength)) chainDecodes.push(data.byteLength);
        return decode.call(this, data, ...args);
      };
    })()`);
    for (const name of [title, broken, second, third]) await pickChoice(name);
    await tap('#chain-start');
    await until(`chainDecodes.length >= 2 && document.querySelector('#chain-status').textContent.includes(${JSON.stringify(broken)})`);
    assert.deepEqual(await run('chainDecodes'), [40044, 3], '지금 항목과 다음에 칠 항목까지만 음원을 푼다');
    await until(`document.querySelector('#chain-next-text').textContent === ${JSON.stringify(`다음 · 2/4 · ${broken} · 240 BPM`)}`,
      '반주를 읽지 못한 연습도 순서와 전체 개수에 남는다');
    await until(`chainDecodes.includes(48044)`, '첫 항목이 끝난 뒤 세 번째 음원을 푼다');
    await until(`chainDecodes.includes(56044)`, '두 번째 항목이 끝난 뒤 네 번째 음원을 푼다');
    await until(`document.querySelector('#chain-status').textContent.includes('연습을 마쳤습니다.')`);
    assert.match(await text('#chain-status'), new RegExp(broken + '.*메트로놈'));
    const names = await run(`JSON.parse(localStorage['drum-practice.log']).filter(({ count }) => count).map(({ name }) => name)`);
    assert.deepEqual(names.slice(-3), [broken, second, third], '반주가 깨진 연습과 그 뒤의 항목들도 기록한다');
    for (const name of [title, second, third]) await pickChoice(name);
    assert.deepEqual(await run(`[...document.querySelectorAll('#chain-items button[aria-pressed=true] b')].map(({ textContent }) => textContent)`), [broken]);
    await run('chainStarts.length = 0');
    await tap('#chain-start');
    await until(`document.querySelector('#chain-status').textContent.includes('연습을 마쳤습니다.')`);
    assert.match(await text('#chain-status'), new RegExp(broken + '.*메트로놈'));
    assert.deepEqual(await run(`chainStarts.map(({ args }) => args.length)`), Array(8).fill(1), '깨진 음원 하나만 골라도 카운트와 본 연습 모두 클릭이 난다');
    await tap('#close-chain');

    const weakTitle = '여러 줄 약한 부분';
    extra.push(await run(`(async () => {
      const repo = await (await import('./db.js')).openRepo();
      const id = crypto.randomUUID();
      const ys = [.05, .23, .41, .59, .77];
      const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(5, 500, 1400, ys) };
      const media = { id: crypto.randomUUID(), mime: 'audio/wav', blob: makeSound(11) };
      const bars = ys.map((y, i) => ({ id: crypto.randomUUID(), songId: id, pageId: page.id,
        start: i * 2, end: (i + 1) * 2, joinsNext: true, x: .1, y, w: .8, h: i === 2 ? .06 : .14 }));
      const weak = [0, 1, 2, 4].map((i) => ({ page: 0, x: .5, y: ys[i] + .03 }));
      await repo.addAll([{ song: { id, title: ${JSON.stringify(weakTitle)}, pageIds: [page.id], mediaId: media.id,
        tempo: { bpm: 120, beats: 4 }, loop: { a: null, b: null, rate: 1, prepSec: 0, weak } }, assets: [page, media], bars }]);
      return id;
    })()`));
    await resize(844, 390);
    await open();
    await tap('#open-drill');
    await tap('#side [data-side="kit"]');
    await tap('#chain-open');
    await press('#chain-sound');
    await press('#click-mode [data-mode=click]');
    await closeSound();
    await pickChoice(weakTitle);
    await tap('#chain-start');
    const rowOffsets = `[...document.querySelectorAll('#chain-paper > .crop img')].map(({ style }) =>
      Math.round(-100 * parseFloat(style.top) / parseFloat(style.height)))`;
    // 첫 구간의 세 줄에서 현재 줄이 바뀔 때마다 남은 줄만 위에서부터 그린다.
    for (const rows of [[5, 23, 41], [23, 41], [41], [77]]) {
      await until(`(${rowOffsets})[0] === ${rows[0]} && document.querySelector('#chain-paper > .crop:first-child > .chain-bar')`);
      assert.deepEqual(await run(rowOffsets), rows);
      assert.equal(await run(`document.querySelectorAll('#chain-paper .chain-bar').length`), 1);
      const [paper, first, next] = await positions('#chain-paper', '#chain-paper > .crop:first-child',
        ...(rows.length > 1 ? ['#chain-paper > .crop:nth-child(2)'] : []));
      if (next) {
        near([first.top, next.top], [paper.top, first.bottom], .2, '현재 줄과 다음 줄이 위에서부터 이어진다');
        assert.ok(next.bottom <= paper.bottom + .2, '가로 화면에 두 줄이 모두 들어간다');
      } else {
        near([first.top - paper.top], [paper.bottom - first.bottom], .2, '한 줄은 가운데에 둔다');
      }
    }
    await until(`!document.querySelector('#chain-pick').hidden`);
    await tap('#close-chain');

    const pickup = [0, 1.36, 3.429, 5.498];
    const ranges = [
      { name: '못갖춘마디만', weak: [0], from: 0, end: 1.36, clicks: [.3255, .84275] },
      { name: '첫 두 마디', weak: [0, 1], from: 0, end: 3.429, clicks: [.3255, .84275, 1.36, 1.87725, 2.3945, 2.91175] },
      { name: '둘째 마디만', weak: [1], from: 1.36, end: 3.429, clicks: [0, .51725, 1.0345, 1.55175] },
    ];
    for (const { name, weak } of ranges) extra.push(await seedShineTiming(name, pickup, weak));
    await open();
    await tap('#open-drill');
    await tap('#side [data-side="kit"]');
    await tap('#chain-open');
    await watchChainAudio();
    for (const mode of ['mixed', 'click']) {
      await press('#chain-sound');
      await press(`#click-mode [data-mode=${mode}]`);
      await closeSound();
      for (const speed of ['saved', 'fixed']) {
        await press(`#chain-speed-mode [data-bpm=${speed}]`);
        const bpm = speed === 'saved' ? 116 : 87;
        if (speed === 'fixed') await set('#chain-bpm', bpm);
        for (const range of ranges) {
          await pickChoice(range.name);
          await run('chainStarts.length = 0');
          await press('#chain-start');
          await until(`document.querySelector('#chain-status').textContent.includes('연습을 마쳤습니다.')`,
            range.name, speed === 'fixed' && range.weak.length === 2 ? 12000 : undefined);
          const starts = await run('chainStarts.map(({ args }) => args)');
          const beat = mode === 'click' ? 60 / bpm : .51725 * 116 / bpm;
          const count = [0, beat, 2 * beat, 3 * beat];
          const main = mode === 'mixed' ? range.clicks.map((time) => ((range.from === 0 ? 1.7435 : 2.069) + time) * 116 / bpm)
            : Array.from({ length: 4 * range.weak.length }, (_, i) => (4 + i) * beat);
          const ticks = starts.filter((args) => args.length === 1).map(([at]) => at).sort((a, b) => a - b);
          near(ticks.map((at) => at - ticks[0]), [...count, ...main], .002);
          const audio = starts.filter((args) => args.length === 3);
          assert.equal(audio.length > 0, mode !== 'click');
          if (mode !== 'click' && speed === 'saved') {
            assert.equal(audio.length, 1);
            const [[at, from, duration]] = audio;
            near([at - ticks[0], from, from + duration], [range.from === 0 ? 1.7435 : 2.069, range.from, range.end], .002);
          }
          await pickChoice(range.name);
        }
      }
    }
    await tap('#close-chain');
  } finally {
    await resize(width, height);
    await run(`(async () => {
      window.restoreChainAudio?.();
      window.restoreChainDecode?.();
      const repo = await (await import('./db.js')).openRepo();
      for (const id of ${JSON.stringify([id, ...extra])}) await repo.deleteSong(id);
      localStorage.removeItem('drum-practice.chain-settings');
    })()`);
  }
}

// 검색해서 새 곡 만들기, 음원 바꾸기(실패·취소는 그대로, 성공하면 악보·필기·약한 부분이 남는다)
async function searchAndReplace() {
  await run(`localStorage.clear(); localStorage['drum-practice.click'] = '{"lead":false}';
    localStorage['drum-practice.youtube-connection'] = 'https://mac.invalid/drum#key'`);
  const fake = () => run(`(() => {
    window.realFetch ??= window.fetch;
    window.musicFails = false;
    window.fetch = async (url, init) => {
      if (String(url).endsWith('/drum/search')) return new Response(JSON.stringify({ results: [{ url: 'https://youtu.be/abcdefghijk', title: '<b>찾은</b> 노래', channel: '채널', duration: 75, thumbnail: null }] }));
      if (String(url).endsWith('/drum/mp3')) return window.musicFails ? new Response('', { status: 502 })
        : new Response(makeSound(20), { headers: { 'Content-Type': 'audio/mpeg', 'X-Title': 'new' } });
      if (String(url).startsWith('https://mac.invalid')) return new Response('', { status: 500 });
      return realFetch(url, init);
    };
  })()`);
  await open();
  await fake();
  // 옛 모양의 곡: 악보 표시도 BPM도 없이 마디만 있고, 약한 부분과 필기가 있다.
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    for (const { id } of await repo.list()) await repo.deleteSong(id);
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(20) };
    const id = crypto.randomUUID();
    const bars = Array.from({ length: 4 }, (_, i) => ({ id: crypto.randomUUID(), songId: id, pageId: page.id, start: 1 + i * 2, end: null, joinsNext: false, x: .1 + i * .2, y: .2, w: .2, h: .2 }));
    await repo.addAll([{ song: { id, title: '바꿀 곡', pageIds: [page.id], mediaId: media.id, loop: { a: 1, b: 3, rate: 1, prepSec: 0, weak: [{ page: 0, x: .2, y: .3 }] }, notes: { [page.id]: [{ color: '#1759c4', points: [[10, 10, 3], [40, 40, 3]] }] } }, assets: [page, media], bars }]);
  })()`).catch((error) => { throw error; });
  await open();
  await fake();
  const before = await stored('바꿀 곡');
  await openSong('바꿀 곡');
  await until(`!document.querySelector('#open-fix').disabled`);
  const openAudio = async () => {
    await tap('#open-fix');
    await tap('#fix-audio');
  };
  const search = async (host) => {
    await run(`(() => { const box = document.querySelector('${host}'); box.querySelector('input').value = '노래'; box.querySelector('button').click(); })()`);
    await until(`document.querySelector('${host} li b')?.textContent === '<b>찾은</b> 노래'`);
  };
  // 받지 못하면 아무것도 바뀌지 않는다.
  await openAudio();
  await search('#audio-search');
  assert.match(await text('#audio-search li small'), /채널 · 1:15/);
  await check('음원 바꾸기 검색');
  await run('window.musicFails = true');
  await run(`document.querySelector('#audio-search li button').click()`);
  await until(`document.querySelector('#audio-state').classList.contains('error')`);
  assert.deepEqual(await stored('바꿀 곡'), before);
  // 받고 나서 맞추다 그만두어도 그대로다.
  await run('window.musicFails = false');
  await run(`document.querySelector('#audio-search li button').click()`);
  await until(`document.querySelector('#step') && !document.querySelector('#step').hidden && document.querySelector('#step').dataset.step !== 'music'`);
  await wait(300);
  await check('음원 바꾸고 다시 맞추기');
  await tap('#step-back');
  await until(`!document.querySelector('#practice').hidden`);
  assert.deepEqual(await stored('바꿀 곡'), before);
  // 끝까지 맞추면 음원만 바뀐다.
  await until(`!document.querySelector('#open-fix').disabled`);
  await openAudio();
  await run(`pick('#audio-file', [new File([makeSound(20)], 'new.mp3', { type: 'audio/mpeg' })])`);
  await until(`!document.querySelector('#step').hidden`);
  await until(`document.querySelector('#video').duration > 0 && document.querySelector('#sync-ready').checkVisibility()`);
  await typeBpm(120);
  await tap('#sync-play');
  await until(`!document.querySelector('#video').paused && document.querySelector('#video').currentTime > .3`);
  await tap('#pad');
  await until(`document.querySelector('#first').checkVisibility()`);
  await setFirst(2);
  await run(`document.querySelector('#first').blur()`);
  await until(`!document.querySelector('#step-next').disabled`);
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const after = await stored('바꿀 곡');
  assert.notEqual(after.song.mediaId, before.song.mediaId);
  assert.equal(after.bars.length, 4);
  near(after.bars.map(({ start }) => start), [2, 4, 6, 8]);
  assert.deepEqual(Object.values(after.song.notes), Object.values(before.song.notes), '필기는 그대로다');
  assert.deepEqual(after.song.loop.weak, before.song.loop.weak);
  assert.equal(after.song.title, '바꿀 곡');
  await tap('#back-to-songs');
  // 새 곡 첫 단계에서 검색한 노래를 누르면 음원을 받고 악보 사진으로 이어진다.
  assert.equal(await run(`document.querySelector('#home .search')`), null, '내 곡에는 곡만');
  await tap('#new-song');
  await search('#page-search-box');
  await check('노래 찾기');
  await run(`document.querySelector('#page-search-box li button').click()`);
  await until(`document.querySelector('#take-page').checkVisibility() && !document.querySelector('#page-search').checkVisibility()`);
}

const sheetConnection = 'drum-practice.youtube-connection';
const mockPrinted = ({ meterChanged = false, checks = false, compare = false } = {}) => run(`(() => {
    localStorage.setItem('${sheetConnection}', 'https://sheet-test.example/drum#test');
    window.sheetFetch ??= fetch;
    window.sheetRequests = [];
    window.sheetCancels = [];
    window.sheetFailOnce = false;
    const measure = (left, right, bars, marks = [], symbol = '') => ({ left, right, bars, marks, symbol });
    const lines = [
      { page: 1, top: .22, bottom: .30, unsure: '', measures: [
        measure(.12, .52, 1, ['start']), measure(.52, .92, 1, ['repeat']),
      ] },
      { page: 1, top: .52, bottom: .60, unsure: '', measures: [
        measure(.12, .52, 2, [], 'rest'), measure(.52, .92, 1),
      ] },
    ];
    const notes = (on, dur = 96) => [{ tick: 0, dur, on, seen: true }];
    window.fetch = async (url, options = {}) => {
      const link = String(url);
      if (!link.startsWith('https://sheet-test.example/')) return sheetFetch(url, options);
      if (link.endsWith('/cancel')) {
        sheetCancels.push(link.split('/').at(-2));
        return Response.json({});
      }
      if (link.endsWith('/drum/search')) return Response.json({ results: [{ url: 'https://youtu.be/abcdefghijk', title: '찾은 노래', channel: '채널', duration: 35, thumbnail: null }] });
      if (link.endsWith('/drum/mp3')) return new Response(makeSound(35), { headers: { 'Content-Type': 'audio/mpeg', 'X-Title': 'found' } });
      if (link.endsWith('/score') || link.endsWith('/sheetnotes')) {
        if (options.method !== 'POST') return Response.json({ ready: true });
        sheetRequests.push([link.split('/').at(-1), JSON.parse(options.body)]);
        if (sheetFailOnce) {
          sheetFailOnce = false;
          return new Response(null, { status: 503 });
        }
        return Response.json({ job: link.endsWith('/score') ? 'structure' : 'notes' }, { status: 202 });
      }
      if (link.endsWith('/structure')) return Response.json({ state: 'done', score: {
        meter: '4/4', meterChanged: ${meterChanged}, bpm: 120, beats: 4, lines,
      } });
      if (link.endsWith('/notes')) return Response.json({ state: 'done', sheetnotes: { meter: '4/4', lines: [
        { number: 1, bars: [{ number: 1, notes: notes(${compare} ? ['kick', 'ride'] : ['kick']).map((note) => ({ ...note, seen: !${checks} })) }, { number: 2, notes: ${compare} ? notes(['snare', 'tom1']) : notes(['snare'], 72) }] },
        { number: 2, bars: [{ number: 1, notes: notes([]) }, { number: 2, notes: notes(['hihat']).map((note) => ({ ...note, seen: !(${checks} || ${compare}) })) }] },
      ] } });
      return new Response(null, { status: 503 });
    };
  })()`);

const compareClick = (id) => run(`document.querySelector(${JSON.stringify(id)}).click()`);
const compareVisible = (id) => `document.querySelector('${id}').checkVisibility()`;
async function compareSong(title, short = false, checks = false) {
  await open();
  await run(`(async () => {
    localStorage.removeItem('${sheetConnection}');
    const repo = await (await import('./db.js')).openRepo();
    const { sheetBundle, sheetScore } = await import('./chart.js');
    const { expand } = await import('./repeats.js');
    const { buildBars, timeLines } = await import('./timing.js');
    const asset = (mime, blob) => ({ id: crypto.randomUUID(), mime, blob });
    const photo = asset('image/png', await makePage(3));
    const page = asset('image/png', await makePage(3));
    const media = asset('audio/mpeg', makeSound(35));
    const note = (on, extra) => ({ tick: 0, dur: 96, on: [on], hand: '', accent: false, flam: false, seen: true, ...extra });
    const bar = (src, notes, signs = [], span = 1, symbol = '') => ({ src, span, symbol, notes, signs });
    const rows = [
      { crop: { x: .12, y: .22, w: .8, h: .08 }, bars: [
        bar(0, [note('kick', { hand: 'R', accent: true })], [{ kind: 'start' }]),
        bar(1, [note('snare', { hand: 'L', tie: true })], [{ kind: 'repeat' }]),
      ] },
      { crop: { x: .12, y: .52, w: .8, h: .08 }, bars: [
        bar(0, [], [], 2, 'rest'), bar(1, [note('hihat')]),
      ] },
    ];
    if (${short}) {
      rows[0].bars.push(bar(2, [note('hihat')]), bar(3, [note('ride')]));
      rows.push({ crop: { x: .12, y: .74, w: .12, h: .13 }, bars: [bar(0, [note('tom1')])] });
    }
    if (${checks}) for (const bar of rows.flatMap(({ bars }) => bars).filter(({ symbol }) => !symbol)) {
      bar.notes[0].seen = false;
    }
    const printed = { meter: '4/4', bpm: 120, beats: 4, pages: [rows], sourceIds: [photo.id] };
    const id = crypto.randomUUID();
    const title = ${JSON.stringify(title)};
    const pageIds = [page.id];
    const score = sheetScore(printed, title, pageIds);
    const tempo = { bpm: 120, beats: 4 };
    const lines = timeLines(expand(score.lines), 1, tempo);
    const draft = { lines: lines.map(({ pageId, x, y, w, h, count, start }, i) => ({
      pageId, x, y, w, h, count, start, ...i === 1 && { nudge: .12 },
    })) };
    const loop = { a: 1, b: 5, rate: .8, prepSec: 1, weak: [{ page: 0, x: .2, y: .3 }] };
    const notes = { [page.id]: [{ color: '#d3261c', points: [[100, 100, 2], [130, 100, 2]] }] };
    const song = { id, title, pageIds, mediaId: media.id, printed, score, tempo, draft, loop, notes };
    const bundle = sheetBundle({ song, pages: [page], sources: [photo], media });
    bundle.bars = buildBars(lines, 35, id, () => crypto.randomUUID());
    await repo.addAll([bundle]);
  })()`);
  await open();
  await openSong(title);
  await practiceReady();
}

async function beginCompare() {
  await compareClick('#open-fix');
  assert.equal(await run(compareVisible('#fix-chart')), true);
  assert.equal(await run(compareVisible('#fix-chart-photo')), false);
  assert.equal(await text('#fix-chart'), '음표 고치기');
  assert.equal(await run("document.querySelector('#fix-compare') === null"), true);
  await compareClick('#fix-chart');
  await until(compareVisible('#compare-zoom'));
}

async function B() {
  const title = '음표 편집 공통 화면';
  await compareSong(title, true, true);
  const before = await stored(title);
  const original = '#sheet-reference canvas';
  const drawn = '#drill-score canvas';
  const click = compareClick;
  for (const [w, h] of [[820, 1180], [390, 844], [1180, 820]]) {
    await resize(w, h);
    await beginCompare();
    await until(compareVisible('#compare-enlarge'));
    const [photo, score, tools, save] = await positions(original, drawn, '#drill-more', '#drill-save');
    assert.equal(photo.width, score.width);
    assert.ok(photo.top >= 0 && photo.bottom <= score.top && score.bottom <= h);
    assert.ok(tools.height >= 44 && save.bottom <= h);
    if (w === 820) {
      const [kit, groups] = await positions('#drill-drums', '#drill-note-tools');
      assert.ok(kit.bottom <= tools.bottom && groups.bottom <= tools.bottom);
    }
    assert.equal(await run("document.querySelector('#sheet-warnings').open"), false);
    await click('#sheet-warning-count');
    assert.deepEqual(await positions(original, drawn), [photo, score]);
    await click('#sheet-select');
    const sizes = await run(`[...document.querySelectorAll('#sheet-warning-list li')].map((item) =>
      [...item.children].map((node) => node.getBoundingClientRect().width))`);
    assert.ok(sizes.length > 3 && sizes.every(([handle, button]) => handle === 44 && button === sizes[0][1]));
    assert.equal(await run(`(() => {
      const list = document.querySelector('#sheet-warning-list');
      return list.scrollHeight > list.clientHeight;
    })()`), true);
    await click('#sheet-select');
    await click('#sheet-warning-count');
    await click('#drill-list-back');
    await practiceReady();
  }

  await resize(820, 1180);
  await beginCompare();
  const drums = await run(`[...document.querySelectorAll('#drill-drums button')].map((button) => {
    const { width, height } = button.getBoundingClientRect();
    return { id: button.dataset.drum, label: button.innerText.trim(), large: width >= 44 && height >= 44,
      icon: Boolean(button.querySelector('svg')) };
  })`);
  assert.equal(drums.length, 12);
  assert.ok(drums.every(({ label, large, icon }) => label && large && icon));
  const choices = ['hihat_half', 'hihat_pedal', 'rim'];
  // 손 하이햇은 하나만 남는다.
  await tap('#drill-drums [data-drum="hihat_open"]');
  for (const drum of choices) await tap(`#drill-drums [data-drum="${drum}"]`);
  assert.deepEqual(await run(`[...document.querySelectorAll('#drill-drums [aria-pressed="true"]')].map(({ dataset }) => dataset.drum).sort()`),
    ['kick', ...choices].sort());
  await click('#drill-undo');
  assert.equal(await run(`document.querySelector('#drill-drums [data-drum="rim"]').ariaPressed`), 'false');
  await run('window.confirm = () => true');
  await click('#drill-list-back');
  await practiceReady();
  assert.deepEqual(await stored(title), before);
  await tap('#back-to-songs');
  await resize(width, height);
}

// 별표한 곡은 위로 올라오고 다시 열어도 남는다.
async function songStar() {
  await compareSong('별표 가', true);
  await tap('#back-to-songs');
  await compareSong('별표 나', true);
  await tap('#back-to-songs');
  const names = () => run(`[...document.querySelectorAll('#song-list .song-name b')].map((b) => b.textContent).filter((t) => t.startsWith('별표'))`);
  assert.deepEqual(await names(), ['별표 가', '별표 나']);
  await tap('#song-list .star[aria-label="별표 나 별표"]');
  await until(`document.querySelector('#song-list .star[aria-label="별표 나 별표"]').ariaPressed === 'true'`);
  assert.equal(await run(`document.querySelector('#song-list .song-name b').textContent`), '별표 나');
  assert.equal((await stored('별표 나')).song.star, true);
  const [box] = await positions('#song-list .star');
  assert.ok(box.right - box.left >= 44 && box.bottom - box.top >= 44);
  await check('곡 별표');
  await send('Page.reload');
  await until(`document.querySelector('#song-list .star[aria-pressed="true"]')`);
  assert.equal(await run(`document.querySelector('#song-list .song-name b').textContent`), '별표 나');
  await tap('#song-list .star[aria-pressed="true"]');
  await until(`!document.querySelector('#song-list .star[aria-pressed="true"]')`);
  assert.equal('star' in (await stored('별표 나')).song, false);
}

async function B2() {
  const title = '전화에서 드럼과 마디 선택';
  await resize(390, 844);
  await compareSong(title, true, true);
  const before = await stored(title);
  await beginCompare();
  await until(compareVisible('#compare-enlarge'));

  const stable = ['.drill-paper', '#drill-more', '#drill-drums', '#drill-save'];
  const layout = await positions(...stable);
  await tap('#sheet-warning-count');
  assert.deepEqual(await positions(...stable), layout);
  const [shown, list] = await positions('#drill-score', '#sheet-warning-list');
  assert.ok(list.top >= shown.bottom - 1, '확인할 곳 목록은 악보를 가리지 않는다');
  await tap('#sheet-warning-count');
  await tap('#sheet-select');
  assert.equal(await text('#sheet-select'), '선택 끝내기');
  const [kit, save] = await positions('#drill-drums', '#drill-save');
  assert.ok(kit.top >= 0 && kit.bottom <= save.top && save.bottom <= 844);

  const pieces = await run(`Object.fromEntries([...document.querySelectorAll('#drill-drums button')].map((button) => {
    const { left, top, right, bottom, width, height } = button.getBoundingClientRect();
    const svg = button.querySelector('svg');
    return [button.dataset.drum, { left, top, right, bottom, width, height,
      artWidth: svg.getBoundingClientRect().width,
      legible: button.scrollWidth <= button.clientWidth && parseFloat(getComputedStyle(button).fontSize) >= 13,
      reachable: button.contains(document.elementFromPoint(left + width / 2, top + height / 2)) }];
  }))`);
  const buttons = Object.values(pieces);
  assert.equal(buttons.length, 12);
  for (const [i, a] of buttons.entries()) {
    assert.ok(a.width >= 44 && a.height >= 44 && a.legible && a.reachable);
    assert.ok(buttons.slice(i + 1).every((b) =>
      a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
  }
  const { crash, ride, tom1, tom2, hihat, hihat_open, hihat_pedal, snare, rim, kick, floor } = pieces;
  assert.ok(crash.left < tom1.left && tom1.left < tom2.left && tom2.left < ride.left && ride.artWidth > crash.artWidth);
  assert.ok(hihat.left === hihat_open.left && hihat_open.left === hihat_pedal.left && hihat.bottom < hihat_open.top &&
    hihat_open.bottom < hihat_pedal.top && hihat.left < snare.left && snare.left === rim.left &&
    snare.left < kick.left && kick.left < floor.left && kick.top > tom2.bottom);
  await tap('#drill-drums [data-drum="hihat_open"]');
  assert.equal(await run(`(() => {
    const button = document.querySelector('#drill-drums [data-drum="hihat_open"]');
    return button.ariaPressed === 'true' &&
      getComputedStyle(button).borderTopWidth === '2px' && getComputedStyle(button, '::after').content !== 'none' &&
      getComputedStyle(button.querySelector('.playing-surface')).fillOpacity === '0.36';
  })()`), true);
  await tap('#drill-undo');

  const row = (n) => `#sheet-warning-list li:nth-child(${n}) button`;
  const pressed = () => run(`[...document.querySelectorAll('#sheet-warning-list button')].slice(0, 3).map((button) => button.ariaPressed)`);
  const touchRow = async (n) => {
    const point = await center(row(n));
    await put(true, 'Pressed', point);
    await put(true, 'Released', point);
    await wait(60);
  };
  await tap('#sheet-warning-count');
  await touchRow(1);
  await tap(row(3));
  assert.deepEqual(await pressed(), ['true', 'false', 'true']);
  await touchRow(1);
  assert.deepEqual(await pressed(), ['false', 'false', 'true']);
  assert.equal(await text('#sheet-selected-count'), '1마디');
  const start = await center('#sheet-warning-list li:nth-child(1) .selection-handle');
  const end = await center('#sheet-warning-list li:nth-child(2) .selection-handle');
  await put(true, 'Pressed', start);
  await put(true, 'Moved', end);
  await put(true, 'Released', end);
  assert.deepEqual(await pressed(), ['true', 'true', 'true']);
  assert.equal(await text('#sheet-selected-count'), '3마디');

  await tap('#sheet-warning-count');
  await tap('#sheet-select');
  await tap('#chart-next');
  await until(compareVisible('#compare-enlarge'));
  assert.deepEqual(await positions('.drill-paper'), [layout[0]]);
  await tap('#sheet-select');
  const [score] = await positions('#drill-score canvas');
  const rest = [score.left + score.width * .25, score.top + score.height * .5];
  await mouse('mousePressed', rest);
  await mouse('mouseReleased', rest);
  assert.equal(await text('#sheet-selected-count'), '2마디');
  assert.match(await text('#sheet-select-help'), /확인할 곳이 없어요/);
  assert.equal(await run("document.querySelector('#sheet-confirm-selection').disabled"), true);
  await tap('#sheet-select');

  await tap('#chart-next');
  await until(compareVisible('#compare-enlarge'));
  const [photo, drawn] = await positions('#sheet-reference canvas', '#drill-score canvas');
  assert.match(await text('#chart-page'), /3\/3줄 · 8마디/);
  assert.equal(photo.width, drawn.width);
  assert.ok(photo.height > 844 * .14 && photo.height <= 844 * .17);
  assert.ok(await run(`(() => { const p = document.querySelector('.drill-paper'); return p.scrollHeight <= p.clientHeight + 1; })()`), '한 마디 줄에서도 앱 악보가 잘리지 않는다');
  await tap('#compare-more');
  const [larger, largerDrawn] = await positions('#sheet-reference canvas', '#drill-score canvas');
  assert.ok(larger.width > photo.width && larger.height > photo.height * 1.2);
  assert.equal(larger.width, largerDrawn.width);
  assert.deepEqual(await positions('.drill-paper'), [layout[0]]);
  await tap('#compare-less');
  assert.equal((await positions('#sheet-reference canvas'))[0].width, photo.width);

  await tap('#drill-list-back');
  await practiceReady();
  assert.deepEqual(await stored(title), before);
  await tap('#back-to-songs');
  await resize(width, height);
}

async function compare() {
  const title = '원본 줄 대조 시험';
  await compareSong(title, true);
  const before = await stored(title);
  await beginCompare();
  const original = '#sheet-reference canvas';
  const drawn = '#drill-score canvas';
  await until(compareVisible('#compare-enlarge'));
  assert.match(await text('#chart-page'), /1\/3줄 · 1–4마디/);
  let [photo, score] = await positions(original, drawn);
  assert.equal(photo.width, score.width);
  assert.ok(photo.bottom <= score.top);
  if (width <= 600 && height > width) {
    assert.equal(photo.width, 2 * await run("document.querySelector('.drill-paper').clientWidth"));
  }
  // 2배 원본은 가운데가 잘려 있으니 보이는 곳을 누른다.
  const spot = await run(`(() => { const r = document.querySelector('#compare-enlarge').getBoundingClientRect(); return [r.x + 40, r.y + r.height / 2]; })()`);
  assert.equal(await run(`document.elementFromPoint(${spot}).id`), 'compare-enlarge');
  await mouse('mousePressed', spot);
  await mouse('mouseReleased', spot);
  await until(compareVisible('#compare-full-page'));
  assert.match(await text('#compare-original-title'), /1쪽 · 1번째 줄/);
  assert.equal(await run(`document.querySelector('#compare-full-page span').style.top`), '22%');
  await compareBackdropClick();
  await until("!document.querySelector('#compare-original').open");
  await tap('#compare-more');
  await run(`document.querySelector('.drill-paper').scrollLeft = 60`);
  [photo, score] = await positions(original, drawn);
  assert.equal(photo.left, score.left);
  assert.equal(photo.width, score.width);
  assert.ok(await run(`document.querySelector('.drill-paper').scrollLeft > 0`));
  await tap('#chart-next');
  assert.match(await text('#chart-page'), /2\/3줄 · 5–7마디/);
  await tap('#chart-next');
  await until(compareVisible('#compare-enlarge'));
  assert.match(await text('#chart-page'), /3\/3줄 · 8마디/);
  [photo, score] = await positions(original, drawn);
  assert.ok(photo.height <= height * .27 * 2.5);
  assert.equal(photo.width, score.width);
  const fixed = await positions(original, drawn);
  await tap('#drill-drums [data-drum="ride"]');
  assert.deepEqual(await positions(original, drawn), fixed);
  await tap('#drill-undo');
  await tap('#chart-prev');
  assert.match(await text('#chart-page'), /2\/3줄/);
  await compareClick('#drill-list-back');
  await practiceReady();
  assert.deepEqual(await stored(title), before);

  await run(`new Promise((resolve, reject) => {
    const request = indexedDB.open('drum-practice', 1);
    request.onsuccess = () => {
      const tx = request.result.transaction('assets', 'readwrite');
      tx.objectStore('assets').delete(${JSON.stringify(before.song.printed.sourceIds[0])});
      tx.oncomplete = resolve;
      tx.onerror = reject;
    };
  })`);
  await open();
  await openSong(title);
  await practiceReady();
  await beginCompare();
  await until(compareVisible('#sheet-reference-state'));
  assert.match(await text('#sheet-reference-state'), /원본 사진이 없습니다.*새 사진으로 비교/);
  await tap('#drill-drums [data-drum="ride"]');
  await tap('#drill-save');
  await practiceReady();
  const after = await stored(title);
  assert.deepEqual(after.song.printed.sourceIds, before.song.printed.sourceIds);
  assert.ok(after.song.printed.pages[0][0].bars[0].notes[0].on.includes('ride'));
}

async function pencil() {
  const title = '펜슬 음표 편집';
  await compareSong(title, true);
  const before = await stored(title);
  await beginCompare();
  // 안내 글이 생기면 악보가 다시 그려지므로, 두 화면 프레임 뒤에 자리를 잰다.
  const at = (bar, tick, y, offsets = [[0, 0]]) => run(`(async () => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    const { layoutDrill, LEADIN, S, TAIL } = await import('./drill-score.js');
    const bars = ${JSON.stringify(before.song.printed.pages[0][0].bars)};
    const layout = layoutDrill({ meter: '4/4', bars }, { chart: true, comparison: true, printed: [bars.length] });
    const row = layout.rows[0];
    const { left, right } = row.bars[${bar}];
    const x = left + LEADIN + ${tick} * (right - left - LEADIN - TAIL) / 96;
    const canvas = document.querySelector('#drill-score canvas');
    const box = canvas.getBoundingClientRect();
    return ${JSON.stringify(offsets)}.map(([dx, dy]) => [box.left + (x + dx * S) * box.width / layout.width,
      box.top + (row.top + (${y} + dy) * S) * box.height / layout.height]);
  })()`);
  const write = async (points) => {
    const pen = (type, [x, y]) => send('Input.dispatchMouseEvent', {
      type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force: .5,
    });
    await pen('mousePressed', points[0]);
    for (const point of points.slice(1)) await pen('mouseMoved', point);
    await pen('mouseReleased', points.at(-1));
  };
  const selected = () => text('#drill-note');
  const drums = () => run(`[...document.querySelectorAll('#drill-drums [aria-pressed="true"]')].map(({ dataset }) => dataset.drum)`);
  const clickNote = async (bar, tick, touch = false) => {
    const [point] = await at(bar, tick, 2);
    await put(touch, 'Pressed', point);
    await put(touch, 'Released', point);
  };
  const slash = () => at(0, 0, -.6, [[1, -1], [.1, .1], [-1, 1], [-.9, .8]]).then(write);
  const circle = () => at(0, 24, 1.5, [[1, 0], [.6, .6], [0, .8], [-.8, .4], [-1.1, -.2], [-.5, -.8], [.3, -.7], [.95, -.15]]).then(write);
  const rubHat = () => at(0, 0, -.6, [[-1, -.5], [1, -.3], [-1, -.1], [1, .1], [-1, .3], [1, .5]]).then(write);

  await clickNote(1, 0);
  assert.match(await selected(), /2마디.*스네어/);
  await clickNote(0, 0, true);
  await until(`document.querySelector('#drill-note').textContent.includes('1마디')`);
  await write(await at(1, 0, 2));
  assert.match(await selected(), /2마디.*스네어/);

  await slash();
  assert.match(await selected(), /1마디 · 1번째/, '사선은 긋는 즉시 들어간다');
  assert.deepEqual(await drums(), ['hihat', 'kick']);
  await circle();
  assert.match(await selected(), /1마디 · 2번째 · 스네어/);
  await check('펜슬-넣은뒤');
  await rubHat();
  assert.match(await selected(), /1마디 · 2번째 · 스네어/, '문지른 뒤 클릭이 선택을 바꾸지 않는다');
  await clickNote(0, 0);
  assert.deepEqual(await drums(), ['kick']);
  await compareClick('#drill-undo');
  await clickNote(0, 0);
  assert.deepEqual(await drums(), ['hihat', 'kick']);
  // 이미 하이햇이 있으면 긴 사선은 음표를 바꾸지 않는다. 가로줄은 라이드, a는 크래시.
  await at(0, 0, -.6, [[2.2, -2], [1.1, -1], [0, 0], [-1.1, 1], [-2.2, 2]]).then(write);
  assert.deepEqual(await drums(), ['hihat', 'kick']);
  await at(0, 0, -.6, [[-1, 0], [0, 0], [1, 0]]).then(write);
  assert.equal((await drums()).includes('ride'), true);
  await compareClick('#drill-undo');
  await at(0, 0, -.6, [...Array.from({ length: 30 }, (_, i) => {
    const a = -.7 - i / 29 * 1.9 * Math.PI;
    return [Math.cos(a), Math.sin(a)];
  }), [.95, -.9], [1, -.3], [1, .4], [1, 1.1]]).then(write);
  assert.equal((await drums()).includes('crash'), true);
  await compareClick('#drill-undo');
  await clickNote(0, 0);
  assert.deepEqual(await drums(), ['hihat', 'kick']);
  await compareClick('#drill-undo');
  await compareClick('#drill-next-note');
  assert.match(await selected(), /2마디 · 1번째 · 스네어/);
  await circle();

  await compareClick('#drill-save');
  await practiceReady();
  const after = await stored(title);
  const notes = after.song.printed.pages[0][0].bars[0].notes;
  assert.deepEqual(notes.map(({ tick, on }) => [tick, on]), [[0, ['kick', 'hihat']], [24, ['snare']]]);
  assert.equal(notes[0].dur, 96);
  assert.deepEqual(Object.values(after.song.notes), Object.values(before.song.notes));
  await beginCompare();
  await clickNote(0, 24);
  assert.match(await selected(), /1마디 · 2번째 · 스네어/);
  await compareClick('#drill-list-back');
  await practiceReady();
}

async function pencilPie() {
  const title = '펜슬 원형 메뉴';
  const pen = (type, [x, y]) => send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1,
    clickCount: 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : .5,
  });
  const key = async (key, windowsVirtualKeyCode) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, windowsVirtualKeyCode });
  };
  const openMenu = compareVisible('#pie-menu');
  const hold = async (point, count, label) => {
    await pen('mousePressed', point);
    await until(compareVisible('#pie-hold'));
    await until(openMenu);
    assert.equal(await run("document.querySelectorAll('#pie-menu [data-n]').length"), count);
    assert.match(await run("document.querySelector('#pie-menu').getAttribute('aria-label')"), label);
  };
  const stay = async (point) => {
    await pen('mouseReleased', point);
    await until(compareVisible('#pie-shut'));
  };
  const choose = async (n) => {
    const cell = await run(`(() => {
      const ring = document.querySelector('.pie-ring');
      const angle = 2 * Math.PI * ${n} / ring.querySelectorAll('[data-n]').length - Math.PI / 2;
      const p = new DOMPoint(98 * Math.cos(angle), 98 * Math.sin(angle)).matrixTransform(ring.getScreenCTM());
      return [p.x, p.y];
    })()`);
    await pen('mousePressed', cell);
    await pen('mouseReleased', cell);
    await until(`!(${openMenu})`);
  };
  const at = (bars, bar, tick, y, options) => run(`(async () => {
    const { layoutDrill, LEADIN, S, TAIL } = await import('./drill-score.js');
    const bars = ${JSON.stringify(bars)}, options = ${JSON.stringify(options)};
    const layout = layoutDrill({ meter: '4/4', bars }, {
      chart: true, ...options, ...options.comparison && { compact: true, printed: [bars.length] },
      ...options.comparison && bars.length <= 2 && { width: 56 * S * bars.length },
    });
    const rowIndex = Math.floor(${bar} / layout.per);
    const row = layout.rows[rowIndex];
    const { left, right } = row.bars[${bar} - (row.first ?? rowIndex * layout.per)];
    const canvas = document.querySelector('#drill-score canvas');
    const scroll = canvas.closest(options.comparison ? '.drill-paper' : '#drill-score');
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    const point = () => {
      const box = canvas.getBoundingClientRect();
      return [box.left + (left + LEADIN + ${tick} * (right - left - LEADIN - TAIL) / 96) * box.width / layout.width,
        box.top + (row.top + ${y} * S) * box.height / layout.height];
    };
    const box = scroll.getBoundingClientRect(), [x, y] = point();
    if (x < box.left + 6 || x > box.right - 6) scroll.scrollLeft += x - (box.left + box.width / 2);
    if (y < box.top + 6 || y > box.bottom - 6) scroll.scrollTop += y - (box.top + box.height / 2);
    await new Promise(requestAnimationFrame);
    const p = point();
    if (document.elementFromPoint(...p) !== canvas) throw new Error('펜슬로 누를 악보가 보이지 않아요: ' + p.join(', '));
    return p;
  })()`);
  const bounds = async () => {
    await run("Promise.all(document.querySelector('#pie-menu').getAnimations().map(({ finished }) => finished))");
    const [ring, tip, shut] = await positions('#pie-menu', '#pie-tip', '#pie-shut');
    for (const box of [ring, tip]) assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height, JSON.stringify(box));
    assert.ok(shut.width >= 44 && shut.height >= 44);
  };

  await compareSong(title, true);
  const before = await stored(title);
  const rows = before.song.printed.pages[0];
  const sheetPoint = (line, bar, tick, y) => at(rows[line].bars, bar, tick, y, { comparison: true });
  await beginCompare();

  const note = await sheetPoint(0, 1, 0, 1.5);
  await hold(note, 8, /2마디.*음표/);
  const up = [note[0], note[1] - 55];
  await pen('mouseMoved', up);
  await pen('mouseReleased', up);
  await until(`!(${openMenu})`);
  assert.equal(await run("document.querySelector('#drill-accent').getAttribute('aria-pressed')"), 'true');
  await compareClick('#drill-undo');
  await compareClick('#drill-next-note');
  assert.equal(await run("document.querySelector('#drill-accent').getAttribute('aria-pressed')"), 'false');

  await hold(note, 8, /2마디.*음표/);
  await stay(note);
  await choose(7);
  assert.match(await text('#drill-note'), /2마디 · 1번째 · .*하프오픈/);
  assert.doesNotMatch(await text('#drill-note'), /[+]하이햇|열린 하이햇/);
  await compareClick('#drill-undo');

  // 7px이 안 되는 짧은 사선도 하이햇이다.
  const [sx, sy] = await sheetPoint(0, 0, 48, -0.4);
  const [, high] = await sheetPoint(0, 0, 48, -1);
  const rise = sy - high;
  assert.ok(rise * Math.hypot(1, 0.6) < 7, `시험 획이 7px보다 길어요: ${rise}`);
  await pen('mousePressed', [sx, sy]);
  await pen('mouseMoved', [sx + rise * 0.3, sy - rise / 2]);
  await pen('mouseReleased', [sx + rise * 0.6, sy - rise]);
  await until("!document.querySelector('#drill-save').disabled");
  assert.match(await text('#drill-note'), /1마디 · .*하이햇/);
  await compareClick('#drill-undo');

  const empty = await sheetPoint(0, 0, 48, 2);
  await hold(empty, 8, /1마디 빈 곳/);
  await stay(empty);
  await bounds();
  await choose(2);
  assert.match(await text('#drill-note'), /1마디 · 2번째 · 스네어/);
  await compareClick('#drill-undo');

  const edge = await sheetPoint(0, 0, 0, -4);
  await hold(edge, 5, /1마디 메뉴/);
  await pen('mouseMoved', [edge[0] + 58, edge[1]]);
  await pen('mouseMoved', edge);
  await pen('mouseReleased', edge);
  await until(`!(${openMenu})`);
  assert.equal(await run("document.querySelector('#drill-save').disabled"), true, '가운데로 돌아오면 복사하지 않는다');

  await hold(edge, 5, /1마디 메뉴/);
  await stay(edge);
  await bounds();
  const close = await center('#pie-shut');
  await pen('mousePressed', close);
  await pen('mouseReleased', close);
  await until(`!(${openMenu})`);

  const second = await sheetPoint(0, 1, 0, -4);
  await hold(second, 5, /2마디 메뉴/);
  await stay(second);
  await choose(3);
  assert.match(await text('#drill-note'), /2마디 · 빈 자리/);
  // 빈 마디의 뮤트는 가운데에서 넣어도 하나뿐이고 버튼으로 바로 뺀다.
  const hollow = await sheetPoint(0, 1, 48, 2);
  await hold(hollow, 8, /2마디 빈 곳/);
  await stay(hollow);
  await choose(4);
  assert.equal(await run("document.querySelector('#drill-mute').getAttribute('aria-pressed')"), 'true');
  await compareClick('#drill-mute');
  assert.equal(await run("document.querySelector('#drill-mute').getAttribute('aria-pressed')"), 'false');
  await compareClick('#drill-undo');
  await compareClick('#drill-undo');
  await compareClick('#drill-undo');

  if (shots) {
    const bar = await sheetPoint(0, 0, 0, -4);
    await hold(bar, 5, /1마디 메뉴/);
    await stay(bar);
    await writeFile(path.join(shots, `${view}-마디 메뉴.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    await key('Escape', 27);
  }

  const last = await sheetPoint(0, 3, 0, -4);
  await hold(last, 5, /4마디 메뉴/);
  await stay(last);
  assert.match(await run("document.querySelector('#pie-menu [data-n=\"1\"][aria-disabled=true]').getAttribute('aria-label')"), /다음 줄/);
  await key('Escape', 27);
  await until(`!(${openMenu})`);

  await compareClick('#chart-next');
  const rest = await sheetPoint(1, 0, 0, 2);
  await hold(rest, 5, /5마디 메뉴/);
  await stay(rest);
  assert.equal(await run("document.querySelector('#pie-menu [data-n=\"1\"]').getAttribute('aria-disabled')"), 'true');
  await key('Escape', 27);
  await compareClick('#chart-next');
  const newLine = await sheetPoint(2, 0, 0, 0.5);
  await hold(newLine, 8, /8마디.*음표/);
  await stay(newLine);
  assert.equal(await run("document.querySelector('#pie-menu [data-n=\"6\"]').hasAttribute('aria-disabled')"), false);
  await key('Escape', 27);
  const firstOnLine = await sheetPoint(2, 0, 0, -4);
  await hold(firstOnLine, 5, /8마디 메뉴/);
  await stay(firstOnLine);
  await choose(4);
  assert.match(await text('#drill-note'), /8마디.*하이햇/);
  await compareClick('#drill-undo');
  await compareClick('#chart-prev');
  await compareClick('#chart-prev');

  const pressed = (id) => run(`document.querySelector('${id}').getAttribute('aria-pressed')`);
  const muteNote = await sheetPoint(0, 1, 0, 1.5);
  await hold(muteNote, 8, /2마디.*음표/);
  await stay(muteNote);
  await choose(4);
  assert.equal(await pressed('#drill-mute'), 'true');
  await compareClick('#drill-mute');
  assert.equal(await pressed('#drill-mute'), 'false');
  await compareClick('#drill-undo');
  await compareClick('#drill-undo');
  assert.equal(await run("document.querySelector('#drill-save').disabled"), true, '되돌리면 저장할 것이 없다');
  const breakBar = await sheetPoint(0, 0, 0, -4);
  await hold(breakBar, 5, /1마디 메뉴/);
  await stay(breakBar);
  await choose(2);
  assert.equal(await pressed('#drill-break'), 'true');
  await compareClick('#drill-break');
  assert.equal(await pressed('#drill-break'), 'false');
  await compareClick('#drill-undo');
  await compareClick('#drill-undo');

  const repeat = await sheetPoint(0, 1, 0, -4);
  await hold(repeat, 5, /2마디 메뉴/);
  await stay(repeat);
  await choose(0);
  await until("document.querySelector('#chart-edit-state').textContent.includes('바로 저장')");
  const marked = (await stored(title)).song.loop.weak;
  assert.ok(marked.length > before.song.loop.weak.length, '음표 저장 전에 약한 마디가 저장된다');

  const repeatNote = await sheetPoint(0, 1, 0, 1.5);
  await hold(repeatNote, 8, /2마디.*음표/);
  await stay(repeatNote);
  await key('ArrowRight', 39);
  await key('ArrowRight', 39);
  await key(' ', 32);
  await until(`!(${openMenu})`);
  assert.equal(await run("document.querySelector('#drill-flam').getAttribute('aria-pressed')"), 'true');
  await compareClick('#drill-mute');
  await compareClick('#drill-break');
  if (shots) await writeFile(path.join(shots, `${view}-뮤트 브레이크.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  const cueMenu = await sheetPoint(0, 1, 0, 1.5);
  await hold(cueMenu, 8, /2마디.*음표/);
  await stay(cueMenu);
  if (shots) await writeFile(path.join(shots, `${view}-뮤트 메뉴.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await key('Escape', 27);
  await compareClick('#drill-save');
  await practiceReady();
  await until("document.querySelector('#sheet [data-num=\"2\"].is-weak')", '연습 화면의 2마디에 약한 표시');
  const after = await stored(title);
  assert.deepEqual(after.song.loop.weak, marked);
  assert.equal(after.song.printed.pages[0][0].bars[1].notes[0].flam, true);
  assert.deepEqual(after.song.printed.pages[0][0].bars[1].marks.filter(({ added }) => added).map(({ text }) => text).sort(), ['Break', 'M']);
  assert.deepEqual(after.song.score.lines.map(({ x, y, w, h, cells }) => [x, y, w, h, cells]),
    before.song.score.lines.map(({ x, y, w, h, cells }) => [x, y, w, h, cells]), '표시를 넣어도 줄 상자는 그대로다');
  assert.deepEqual(Object.values(after.song.notes), Object.values(before.song.notes), '필기는 그대로다');
  await beginCompare();
  const reopened = await sheetPoint(0, 1, 0, -4);
  await hold(reopened, 5, /2마디 메뉴/);
  await stay(reopened);
  assert.equal(await run("document.querySelector('#pie-menu [data-n=\"0\"]').getAttribute('aria-checked')"), 'true');
  await choose(0);
  await until("document.querySelector('#chart-edit-state').textContent.includes('해제하고 바로 저장')");
  assert.deepEqual((await stored(title)).song.loop.weak, before.song.loop.weak, '해제한 것이 저장된다');

  // 약한 마디만 치기의 마지막 조각을 보다가 고치기로 들어와 구간을 줄여도 저장된다.
  const lastBar = async () => {
    await compareClick('#chart-next');
    await compareClick('#chart-next');
    const point = await sheetPoint(2, 0, 0, -4);
    await hold(point, 5, /8마디 메뉴/);
    await stay(point);
    await choose(0);
    await until("document.querySelector('#chart-edit-state').textContent.includes('바로 저장')");
  };
  // 묶음 쉼표(5~6마디)도 표시하고 해제할 수 있다.
  await compareClick('#chart-next');
  for (const word of ['지정', '해제']) {
    const rest = await sheetPoint(1, 0, 0, -4);
    await hold(rest, 5, /5마디 메뉴/);
    await stay(rest);
    await choose(0);
    await until(`document.querySelector('#chart-edit-state').textContent.includes('${word}하고 바로 저장')`);
  }
  assert.deepEqual((await stored(title)).song.loop.weak, before.song.loop.weak);
  await compareClick('#chart-prev');
  const first = await sheetPoint(0, 1, 0, -4);
  await hold(first, 5, /2마디 메뉴/);
  await stay(first);
  await choose(0);
  await until("document.querySelector('#chart-edit-state').textContent.includes('지정하고 바로 저장')");
  const kept = (await stored(title)).song.loop.weak;
  await lastBar();
  assert.equal((await stored(title)).song.loop.weak.length, kept.length + 1);
  await compareClick('#drill-list-back');
  await practiceReady();
  await tap('#weak-only');
  await tap('.weak-card:last-child');
  assert.equal(await run("document.querySelectorAll('.weak-card').length"), 2);
  await beginCompare();
  await lastBar();
  assert.deepEqual((await stored(title)).song.loop.weak, kept, '조각이 줄어도 해제가 저장된다');

  for (const dense of [false, true]) {
    const chartTitle = `펜슬 채보 ${dense ? '빽빽한 쪽' : '보통 쪽'}`;
    const bars = await run(`(async () => {
      const { chartBundle, readChart, renderChartPages } = await import('./chart.js');
      const repo = await (await import('./db.js')).openRepo();
      const newId = () => crypto.randomUUID();
      const chart = readChart({ meter: '4/4', bpm: 120, bars: Array.from({ length: 4 }, (_, i) => ({
        start: i * 2, beats: [0, .5, 1, 1.5, 2].map((beat) => i * 2 + beat),
        notes: [{ tick: 0, dur: 96, on: ['kick'], seen: true }],
      })) });
      chart.title = ${JSON.stringify(chartTitle)};
      chart.pages = [{ first: 0, count: 4, per: 4, dense: ${dense} }];
      const pages = await renderChartPages(chart, newId);
      const media = { id: newId(), mime: 'audio/wav', blob: makeSound(10).slice(0, undefined, 'audio/wav') };
      await repo.addAll([chartBundle({ id: newId(), chart, title: chart.title, pages, media, duration: 10, newId })]);
      return chart.bars;
    })()`);
    await open();
    await openSong(chartTitle);
    await practiceReady();
    await compareClick('#open-fix');
    await compareClick('#fix-chart');
    await until(compareVisible('#drill-score canvas'));
    for (const [tick, y, count, label] of [[0, 3.5, 8, /음표/], [48, 2, 8, /빈 곳/], [0, -4, 5, /1마디 메뉴/]]) {
      const point = await at(bars, 0, tick, y, { dense });
      await hold(point, count, label);
      await stay(point);
      if (tick === 0 && y === 3.5) {
        assert.match(await run("document.querySelector('#pie-menu [data-n=\"6\"][aria-disabled=true]').getAttribute('aria-label')"), /사진 악보/);
        assert.match(await run("document.querySelector('#pie-menu [data-n=\"4\"][aria-disabled=true]').getAttribute('aria-label')"), /뮤트 표시/);
      }
      await key('Escape', 27);
    }
    // 실제 누름 도중 화면을 바꾸면 예약된 메뉴가 뜨지 않는다.
    const point = await at(bars, 0, 0, 3.5, { dense });
    await pen('mousePressed', point);
    await compareClick('#drill-list-back');
    await pen('mouseReleased', point);
    await practiceReady();
    await wait(450);
    assert.equal(await run(openMenu), false);
    assert.equal(await run(compareVisible('#pie-hold')), false);
  }
}

async function compareBackdropClick() {
  await settled();
  await mouse('mousePressed', [1, 1]);
  await mouse('mouseReleased', [1, 1]);
}

async function compareRead() {
  const title = 'AI 판독 대조 시험';
  await compareSong(title);
  const before = await stored(title);
  await mockPrinted({ compare: true });
  await beginCompare();
  await compareClick('#compare-read-tools summary');
  assert.deepEqual(await run('sheetRequests'), []);
  const dialogOpen = "document.querySelector('#compare-read-dialog').open";
  await compareClick('#compare-read-stored');
  await until(`sheetRequests.some(([kind]) => kind === 'score')`);
  await compareBackdropClick();
  assert.equal(await run(dialogOpen), true);
  assert.deepEqual(await run('sheetCancels'), []);
  await compareClick('#compare-read-close');
  await until(`sheetCancels.includes('structure')`);
  assert.deepEqual(await stored(title), before);
  assert.equal(await run(`document.querySelector('#drill-save').disabled`), true);

  const results = '#compare-read-results > li';
  const first = `${results}:first-child`;
  const second = `${results}:last-child`;
  const readResults = async (stored = true) => {
    await until(`document.querySelectorAll('${results}').length === 2`);
    assert.deepEqual(await run(`[...document.querySelectorAll('${results} h3')].map((h) => h.textContent)`),
      ['1마디 · 이 줄 1번째', '2마디 · 이 줄 2번째']);
    assert.equal(await run(`document.querySelectorAll('${results} figure img').length`), 4);
    assert.match(await text(`${first} ul`), /1번째: 킥.*→ 킥\+라이드/);
    assert.match(await text('#compare-read-state'), /1개를 건너뛰었습니다/);
    if (stored) assert.match(await text('#compare-read-state'), /1쪽 2번째 줄/);
  };
  await run('sheetFailOnce = true');
  await compareClick('#compare-read-stored');
  await until(compareVisible('#compare-read-retry'));
  await compareClick('#compare-read-retry');
  await readResults();
  await run(`window.compareClosePrompts = [];
    window.confirm = (message) => { compareClosePrompts.push(message); return false; }`);
  await compareBackdropClick();
  assert.equal(await run(dialogOpen), true);
  assert.deepEqual(await run('compareClosePrompts'), []);
  await compareClick('#compare-read-close');
  assert.equal(await run(dialogOpen), true);
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  }
  assert.equal(await run(dialogOpen), true);
  assert.equal(await run('compareClosePrompts.length'), 2);
  assert.match(await run('compareClosePrompts[0]'), /고르지 않은 마디/);

  await compareClick(`${first} button:last-child`);
  await compareClick(`${second} button:last-child`);
  assert.equal(await text(`${first} button`), '되돌리기');
  assert.equal(await text(`${second} button`), '되돌리기');
  await compareClick(`${first} button`);
  assert.match(await text('#drill-note'), /킥/);
  assert.equal(await run(`document.querySelector('#drill-save').disabled`), false);
  await compareClick(`${second} button`);
  assert.match(await text('#drill-note'), /스네어/);
  assert.equal(await run(`document.querySelector('#drill-save').disabled`), true);
  await compareClick(`${second} button:first-child`);
  await compareClick(`${first} button:last-child`);
  await compareClick('#compare-read-close');
  await until(`!${dialogOpen}`);
  await compareClick('#drill-undo');
  assert.equal(await run(`document.querySelector('#drill-save').disabled`), true);
  assert.deepEqual(await stored(title), before);

  assert.deepEqual(await run(`[document.querySelector('#compare-read-file').accept, document.querySelector('#compare-read-file').multiple]`),
    ['image/*', true]);
  await run(`makePage(2).then((image) => pick('#compare-read-file', [new File([image], '비교.png', { type: 'image/png' })]))`);
  await readResults(false);
  await compareClick(`${results}:last-child button:first-child`);
  await compareClick(`${results}:first-child button:last-child`);
  await compareClick('#compare-read-close');
  assert.deepEqual(await stored(title), before);
  await tap('#drill-save');
  await practiceReady();
  await open();
  await openSong(title);
  await practiceReady();
  const after = await stored(title);
  const expected = structuredClone(before);
  const [pageId] = after.song.pageIds;
  expected.song.notes = { [pageId]: before.song.notes[before.song.pageIds[0]] };
  expected.song.pageIds = [pageId];
  for (const row of [...expected.song.draft.lines, ...expected.song.score.lines, ...expected.bars]) row.pageId = pageId;
  expected.song.printed.pages[0][0].bars[0].notes = [{ ...before.song.printed.pages[0][0].bars[0].notes[0], on: ['kick', 'ride'], hand: '', accent: false }];
  assert.deepEqual(after, expected);
  await beginCompare();
  assert.match(await text('#drill-note'), /라이드/);
  await tap('#drill-drums [data-drum="snare"]');
  await run(`window.confirm = () => true`);
  await compareClick('#drill-list-back');
  await practiceReady();
  assert.deepEqual(await stored(title), after);
  await tap('#back-to-songs');
}

async function printedSong() {
  const title = '사진 악보 다시 그리기';
  const oldTitle = '예전 사진 악보';
  const oldId = 'old-photo-fixture';
  const ink = [{ color: '#d3261c', points: [[100, 100, 2], [130, 100, 2]] }];
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const visible = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).checkVisibility()`);
  const addPhotoAndMusic = async (name, scan = false) => {
    await tap('#new-song');
    await run(`makePage(3).then((blob) => pick('${scan ? '#capture-page' : '#pages'}', [new File([blob], '사진.png', { type: 'image/png' })]))`);
    if (scan) {
      await until(`document.querySelector('#scan-preview').checkVisibility()`);
      await tap('#scan-preview');
      await tap('#scan-use');
    }
    await until(`document.querySelectorAll('#page-list li').length === 1`);
    await tap('#step-next');
    await run(`pick('#media', [new File([makeSound(35)], ${JSON.stringify(name + '.mp3')}, { type: 'audio/mpeg' })])`);
    await until(`!document.querySelector('#title-field').hidden`);
    await tap('#step-next');
  };

  await open();
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: 'legacy-photo', mime: 'image/png', blob: await makePage(1) };
    const media = { id: 'legacy-audio', mime: 'audio/mpeg', blob: makeSound(8) };
    const song = { id: '${oldId}', title: '${oldTitle}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, notes: { [page.id]: ${JSON.stringify(ink)} } };
    const bars = [{ id: 'legacy-bar', songId: song.id, pageId: page.id, start: 0.1, end: null,
      x: .1, y: .2, w: .8, h: .1, joinsNext: true }];
    await repo.addAll([{ song, assets: [page, media], bars }]);
  })()`);
  const old = await stored(oldTitle);
  await mockPrinted();
  await addPhotoAndMusic(title, true);
  await until(`document.querySelector('#sheet-reference canvas').width > 0 && document.querySelector('#sheet-reference').checkVisibility()`);
  assert.equal(await stored(title), null, '확인하기 전에는 곡을 저장하지 않는다');
  assert.equal(await text('#chart-page'), '1/2줄 · 1–2마디');
  assert.match(await text('#sheet-warning-count'), /1개/);
  await click('#sheet-warning-count');
  assert.match(await text('#sheet-warning-list'), /2마디.*박자/);
  const requests = await run(`sheetRequests.map(([kind, body]) => [kind, body.lines?.map((line) => [line.slots, line.image.startsWith('/9j/')]) ?? body.pages.length])`);
  assert.deepEqual(requests, [['score', 1], ['sheetnotes', [
    [[[1, ''], [1, '']], true], [[[2, 'rest'], [1, '']], true],
  ]]]);
  await click('#chart-next');
  assert.equal(await text('#chart-page'), '2/2줄 · 3–5마디');
  await click('#chart-prev');
  await click('#drill-drums [data-drum="hihat"]');
  await run(`(() => {
    const select = document.querySelector('#sheet-duration-value');
    select.value = '48';
    select.dispatchEvent(new Event('change'));
  })()`);
  await run(`window.confirm = (text) => { window.sheetConfirm = text; return false; };`);
  await click('#drill-save');
  assert.match(await run('sheetConfirm'), /확인할 곳 1개/);
  assert.equal(await stored(title), null);
  await run(`window.confirm = () => true;`);
  await click('#drill-save');
  await ready();
  const draft = await stored(title);
  assert.deepEqual(draft.song.score.lines.map(({ count }) => count), [2, 3]);
  assert.deepEqual(draft.song.printed.pages[0][0].bars[0].notes[0].on, ['kick', 'hihat']);
  assert.equal(draft.song.printed.pages[0][0].bars[0].notes[0].dur, 48);
  assert.match(draft.song.printed.pages[0][0].bars[1].issue, /박자/);
  assert.ok(!draft.song.pageIds.includes(draft.song.printed.sourceIds[0]));
  assert.deepEqual(await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    return (await repo.load('${draft.song.id}')).assets.map(({ mime }) => mime);
  })()`), ['image/png', 'audio/mpeg', 'image/jpeg']);
  await tap('#sync-play');
  await at(1);
  await tap('#pad');
  await tap('#step-next');
  await practiceReady();
  const first = await stored(title);
  assert.equal(first.bars.length, 7);
  assert.equal(first.bars[0].x, first.bars[2].x);
  const best = { [oldId]: { whole: 65 }, [first.song.id]: { loop: 80 } };
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const song = ${JSON.stringify(first.song)};
    await repo.saveNotes(song.id, { [song.pageIds[0]]: ${JSON.stringify(ink)} });
    localStorage.setItem('drum-practice.best', ${JSON.stringify(JSON.stringify(best))});
    const bars = ${JSON.stringify(first.bars)};
    const [{ x, y, w, h }] = bars;
    await repo.saveChartLoop(song.id, { weak: [{ page: 0, x: x + w / 2, y: y + h / 2 }] }, bars, song.pageIds);
    await repo.saveBarMemo(song.id, bars[0], song.pageIds, '간격 확인');
    localStorage.removeItem('${sheetConnection}');
  })()`);
  await open();
  await openSong(title);
  await practiceReady();
  assert.equal(await text('#practice-best'), '반복 80%');
  assert.equal(await text('#sheet [data-num="1"] .bar-memo'), '간격 확인');
  await click('#open-fix');
  await click('#fix-chart');
  await until(`document.querySelector('#sheet-reference canvas').width > 0 && document.querySelector('#sheet-reference').checkVisibility()`);
  await click('#sheet-warning-count');
  await click('#sheet-warning-list button');
  assert.match(await text('#drill-note'), /^2마디/);
  await click('#sheet-confirm-bar');
  assert.equal(await visible('#sheet-warnings'), false);
  await click('#drill-save');
  await practiceReady();
  const next = await stored(title);
  assert.equal(next.song.id, first.song.id);
  assert.notDeepEqual(next.song.pageIds, first.song.pageIds);
  assert.deepEqual(next.song.printed.sourceIds, first.song.printed.sourceIds);
  assert.deepEqual(next.song.notes, { [next.song.pageIds[0]]: ink });
  assert.deepEqual(next.bars, first.bars.map((bar) => ({ ...bar, pageId: next.song.pageIds[0] })));
  assert.deepEqual(await stored(oldTitle), old);
  assert.deepEqual(await run(`JSON.parse(localStorage.getItem('drum-practice.best'))`), best);

  // 붙임줄은 손으로 넣고 빼며, 다시 열어도 남는다.
  // 곡의 첫 음은 이을 앞 음이 없으므로 둘째 음에 붙인다.
  const tied = async () => (await stored(title)).song.printed.pages[0][0].bars.flatMap(({ notes }) => notes)[1].tie;
  for (const [pressed, saved] of [['false', true], ['true', undefined]]) {
    await click('#open-fix');
    await click('#fix-chart');
    await until(`document.querySelector('#sheet-reference canvas').width > 0 && document.querySelector('#sheet-reference').checkVisibility()`);
    assert.equal(await run(`document.querySelector('#sheet-tie').disabled`), true);
    do await click('#drill-next-note'); // 화살표는 빈 자리도 지난다.
    while (await run(`document.querySelector('#sheet-tie').disabled`));
    assert.equal(await run(`document.querySelector('#sheet-tie').ariaPressed`), pressed);
    await click('#sheet-tie');
    await click('#drill-save');
    await practiceReady();
    assert.equal(await tied(), saved);
  }

  // 다시 그린 곡의 음원을 바꿔도 그린 악보와 원본 사진, 필기, 약한 부분은 그대로다.
  const assetIds = (id) => run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    return (await repo.load('${id}')).assets.map(({ id }) => id);
  })()`);
  const kept = await stored(title);
  const oldAssets = await assetIds(kept.song.id);
  await click('#open-fix');
  assert.equal(await visible('#fix-audio'), true);
  await click('#fix-audio');
  await run(`pick('#audio-file', [new File([makeSound(35)], 'new.mp3', { type: 'audio/mpeg' })])`);
  await until(`!document.querySelector('#step').hidden && document.querySelector('#video').duration > 0 && document.querySelector('#sync-ready').checkVisibility()`);
  await tap('#sync-play');
  await at(2);
  await tap('#pad');
  await until(`!document.querySelector('#step-next').disabled`);
  await tap('#step-next');
  await practiceReady();
  const swapped = await stored(title);
  assert.notEqual(swapped.song.mediaId, kept.song.mediaId);
  assert.deepEqual(await assetIds(kept.song.id), oldAssets.map((id) => id === kept.song.mediaId ? swapped.song.mediaId : id));
  for (const key of ['printed', 'score', 'pageIds', 'notes', 'title']) assert.deepEqual(swapped.song[key], kept.song[key], key);
  assert.equal(kept.song.loop.weak.length, 1);
  assert.deepEqual(swapped.song.loop.weak, kept.song.loop.weak);
  const rects = ({ bars }) => bars.map(({ pageId, x, y, w, h }) => ({ pageId, x, y, w, h }));
  assert.deepEqual(rects(swapped), rects(kept));
  assert.notDeepEqual(swapped.bars.map(({ start }) => start), kept.bars.map(({ start }) => start));
  // 그 뒤에 음표를 고쳐 저장해도 새 음원과 시각이 남는다.
  await click('#open-fix');
  await click('#fix-chart');
  await until(`document.querySelector('#sheet-reference canvas').width > 0 && document.querySelector('#sheet-reference').checkVisibility()`);
  await click('#drill-drums [data-drum="snare"]');
  await click('#drill-save');
  await practiceReady();
  const edited = await stored(title);
  assert.equal(edited.song.mediaId, swapped.song.mediaId);
  assert.deepEqual(edited.bars.map(({ start }) => start), swapped.bars.map(({ start }) => start));
  assert.notDeepEqual(edited.song.printed.pages, swapped.song.printed.pages);

  // 연습 탭에서 약한 부분을 지워도 그린 악보는 그대로다.
  await click('#back-to-songs');
  await tap('#open-drill');
  await tap('#side [data-side="kit"]');
  // 앞 시험의 곡에도 약한 부분이 있으니 이 곡의 줄을 골라낸다.
  const row = `[...document.querySelectorAll('#weak-items li')].find((li) => li.querySelector('button').textContent.startsWith(${JSON.stringify(title)}))`;
  await until(row);
  await run(`${row}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
  await run(`${row}.querySelector('.swipe-delete').click()`);
  await until(`!${row}`);
  await until(`(async () => !(await (await (await import('./db.js')).openRepo()).load('${edited.song.id}')).song.loop.weak?.length)()`);
  assert.deepEqual((await stored(title)).song.printed, edited.song.printed);

  // 검색한 노래로 시작해도 음원과 곡 이름을 지닌 채 사진 악보를 그린다.
  await open();
  await mockPrinted();
  await tap('#new-song');
  await run(`(() => { const box = document.querySelector('#page-search-box'); box.querySelector('input').value = '노래'; box.querySelector('button').click(); })()`);
  await until(`document.querySelector('#page-search-box li button')`);
  await click('#page-search-box li button');
  await until(`document.querySelector('#take-page').checkVisibility() && !document.querySelector('#page-search').checkVisibility()`);
  await run(`makePage(3).then((blob) => pick('#pages', [new File([blob], '사진.png', { type: 'image/png' })]))`);
  await until(`document.querySelectorAll('#page-list li').length === 1`);
  await tap('#step-next');
  await until(`!document.querySelector('#title-field').hidden`);
  assert.ok(await run(`document.querySelector('#title').value`));
  await tap('#step-next');
  await until(`document.querySelector('#sheet-reference canvas').width > 0 && document.querySelector('#sheet-reference').checkVisibility()`);
  const searched = await run(`document.querySelector('#title').value`);
  await run(`window.confirm = () => true;`);
  await click('#drill-save');
  await ready();
  const made = await stored(searched);
  assert.ok(made.song.printed);
  assert.deepEqual(await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const { song, assets } = await repo.load('${made.song.id}');
    const { blob } = assets.find(({ id }) => id === song.mediaId);
    return [blob.type, blob.size === makeSound(35).size];
  })()`), ['audio/mpeg', true]);
  await click('#step-exit');

  await mockPrinted({ meterChanged: true });
  await addPhotoAndMusic('박자 바뀌는 곡');
  await until(`document.querySelector('#sheet-fallback').checkVisibility()`);
  assert.match(await text('#step-state'), /박자가 바뀌/);
  assert.deepEqual(await run(`sheetRequests.map(([kind]) => kind)`), ['score']);
  await run(`window.confirm = (message) => { window.fallbackPrompt = message; return false; };`);
  await tap('#sheet-fallback');
  assert.equal(await run('fallbackPrompt'), '다시 그리지 않고 원본 사진으로 저장할까요?');
  assert.equal(await stored('박자 바뀌는 곡'), null);
  assert.equal(await run(`document.querySelector('#title').value`), '박자 바뀌는 곡');
  await run(`window.confirm = () => true;
    const fallback = document.querySelector('#sheet-fallback');
    fallback.click(); fallback.click();`);
  await until(`document.querySelector('#paper').checkVisibility()`);
  assert.equal((await stored('박자 바뀌는 곡')).song.printed, undefined);
  await click('#step-exit');
  await run(`localStorage.removeItem('${sheetConnection}'); window.fetch = sheetFetch;`);
}

async function photoRedraw() {
  const title = '저장한 사진 다시 그리기';
  const inkTitle = '필기 있는 사진 다시 그리기';
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const visible = (selector) => `document.querySelector(${JSON.stringify(selector)}).checkVisibility()`;
  const review = async () => {
    await until(visible('#compare-enlarge'));
    assert.equal(await run(visible('#compare-zoom')), true);
  };
  const begin = async () => {
    await click('#open-fix');
    await click('#fix-redraw');
  };
  await open();
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const { expand } = await import('./repeats.js');
    for (const [title, ink] of [[${JSON.stringify(title)}, false], [${JSON.stringify(inkTitle)}, true]]) {
      const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(2) };
      const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(35) };
      const id = crypto.randomUUID();
      const box = { pageId: page.id, x: .085, w: .835, h: .156 };
      const lines = [
        { ...box, y: .192, count: 2, marks: [{ bar: 0, kind: 'start' }, { bar: 1, kind: 'repeat' }] },
        { ...box, y: .492, count: 3,
          cells: [[.085, .2175], [.3025, .2175], [.52, .4]].map(([x, w]) => ({ x, w, y: .492, h: .156 })) },
      ];
      const bars = expand(lines).flatMap(({ cells }) => cells).map((cell, i) => ({ ...cell,
        id: crypto.randomUUID(), songId: id, pageId: page.id, start: 1 + i * 2, end: i === 6 ? 15 : null, joinsNext: true,
      }));
      const notes = { [page.id]: [{ color: '#d3261c', points: [[100, 100, 2], [130, 100, 2]] }] };
      const { x, y, w, h } = bars[0];
      const point = { page: 0, x: x + w / 2, y: y + h / 2 };
      await repo.addAll([{ song: { id, title, pageIds: [page.id], mediaId: media.id, tempo: { bpm: 120, beats: 4 },
        score: { lines }, loop: { a: 1, b: 5, rate: 1, prepSec: 0, weak: [point] },
        barMemos: [{ ...point, text: '다시 그려도 첫 마디' }], ...ink && { notes } }, assets: [page, media], bars }]);
    }
  })()`);
  await resize(820, 1180);
  await open();
  await mockPrinted({ checks: true });
  await run(`window.confirm = () => true;`);
  await openSong(title);
  await practiceReady();
  const original = await stored(title);
  await begin();
  await until(visible('#redraw-dialog'));
  await click('#redraw-cancel');
  assert.deepEqual(await stored(title), original);

  await begin();
  await review();
  assert.match(await text('#sheet-warning-count'), /3개/);
  await click('#sheet-warning-count');
  await click('#sheet-warning-list button');
  await click('#sheet-confirm-bar');
  assert.match(await text('#drill-note'), /^2마디/);
  await click('#sheet-undo-confirmation');
  assert.match(await text('#sheet-warning-count'), /3개/);
  await click('#sheet-select');
  await click('#sheet-warning-count');

  // 악보를 가로로 끌어 두 마디를 잡고, 목록에서 줄을 넘어 세 마디를 잡는다.
  const ends = await run(`(() => {
    const box = document.querySelector('#drill-score canvas').getBoundingClientRect();
    return [.23, .70].map((x) => [box.x + box.width * x, box.y + box.height * .5]);
  })()`);
  await mouse('mousePressed', ends[0]);
  await mouse('mouseMoved', ends[1]);
  await mouse('mouseReleased', ends[1]);
  assert.equal(await text('#sheet-selected-count'), '2마디');
  await run(`document.querySelector('#sheet-warnings').open = true`);
  const from = await center('#sheet-warning-list li:first-child .selection-handle');
  const to = await center('#sheet-warning-list li:last-child .selection-handle');
  const finger = (type, point) => send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point[0], y: point[1] }] : [] });
  await finger('touchStart', from);
  await finger('touchMove', to);
  await finger('touchEnd');
  assert.equal(await text('#sheet-selected-count'), '3마디');
  assert.equal(await run(`document.querySelectorAll('#sheet-warning-list [aria-pressed="true"]').length`), 3);
  await click('#sheet-confirm-selection');
  assert.equal(await run(visible('#sheet-warnings')), false);
  assert.match(await text('#chart-edit-state'), /모두 확인/);
  await click('#sheet-undo-confirmation');
  assert.match(await text('#sheet-warning-count'), /3개/);

  // 곡 메타데이터가 같아도 새 마디 시각이 생겼으면 이전 작업은 커밋할 수 없다.
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const bundle = await repo.load(${JSON.stringify(original.song.id)});
    bundle.bars[1].start += .02;
    await repo.saveSong(bundle);
  })()`);
  const concurrent = await stored(title);
  await click('#drill-save');
  await until(`document.querySelector('#chart-edit-state').textContent.includes('마디 시각이 바뀌었습니다')`);
  assert.deepEqual(await stored(title), concurrent);
  await click('#drill-list-back');
  await practiceReady();

  const best = { [original.song.id]: { whole: 65 } };
  await click('#back-to-songs');
  await run(`localStorage.setItem('drum-practice.best', ${JSON.stringify(JSON.stringify(best))});`);
  await open();
  await mockPrinted();
  await run(`window.confirm = () => true;`);
  await openSong(title);
  await practiceReady();
  await begin();
  await review();
  await click('#drill-save');
  await until(`document.querySelector('#toast span').textContent.includes('다시 그려 저장')`);
  const saved = await stored(title);
  assert.equal(saved.song.id, original.song.id);
  assert.equal(saved.song.mediaId, original.song.mediaId);
  assert.deepEqual(saved.song.printed.sourceIds, original.song.pageIds);
  assert.deepEqual(saved.song.tempo, original.song.tempo);
  const { x, y, w, h } = saved.bars[0];
  const point = { page: 0, x: x + w / 2, y: y + h / 2 };
  assert.deepEqual(saved.song.loop, { ...original.song.loop, weak: [point] });
  assert.deepEqual(saved.song.barMemos, [{ ...point, text: '다시 그려도 첫 마디' }]);
  const timing = (entry) => entry.bars.map(({ id, start, end }) => [id, start, end]);
  assert.deepEqual(timing(saved), timing(concurrent));
  assert.deepEqual(await run(`JSON.parse(localStorage.getItem('drum-practice.best'))`), best);

  await click('#back-to-songs');
  await openSong(inkTitle);
  await practiceReady();
  const annotated = await stored(inkTitle);
  await begin();
  await review();
  await click('#drill-save');
  await until(`document.querySelector('#toast span').textContent.includes('(새 악보)')`);
  const copy = await stored(inkTitle + ' (새 악보)');
  assert.ok(copy?.song.printed);
  assert.notEqual(copy.song.id, annotated.song.id);
  assert.deepEqual(await stored(inkTitle), annotated);
  await click('#back-to-songs');
  await run(`localStorage.removeItem('${sheetConnection}'); window.fetch = sheetFetch;`);
  await resize(width, height);
}

async function v71cFirstBeat() {
  const title = '첫 소리에서 시작하는 새 곡';
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const visible = (selector) => `document.querySelector(${JSON.stringify(selector)}).checkVisibility()`;
  const soundHelper = `
    window.firstSoundFile = async (start, name) => {
      const data = new Uint8Array(await makeSound(36, false).arrayBuffer());
      for (let i = 0; i < data.length - 44; i++) {
        const sec = i / 8000;
        const level = start === null || sec < start ? .004 : sec < start + 3 ? .09 : .4;
        data[i + 44] = 128 + 126 * level * Math.sin(i * .62);
      }
      return new File([data], name + '.mp3', { type: 'audio/mpeg' });
    };`;
  const first = async (name) => (await stored(name)).bars[0].start;
  await open();
  await run(soundHelper);
  await mockPrinted();
  await click('#new-song');
  await run(`makePage(2).then((blob) => pick('#pages', [new File([blob], '사진.png', { type: 'image/png' })]))`);
  await until(`document.querySelectorAll('#page-list li').length === 1`);
  await click('#step-next');
  await run(`firstSoundFile(10, ${JSON.stringify(title)}).then((file) => pick('#media', [file]))`);
  await until(visible('#title-field'));
  await click('#step-next');
  await until(visible('#sheet-reference'));
  await run(`window.confirm = () => true;`);
  await click('#drill-save');
  await practiceReady();
  near([await first(title)], [10], .03);
  assert.match(await text('#toast span'), /첫 박 10\.0[01]초/);
  assert.equal(await text('#toast button'), '첫 박 고치기');
  await click('#toast button');
  await ready();
  near([await firstValue()], [10], .03);
  await setFirst(9);
  assert.equal(await run(`document.activeElement.id`), 'first');
  // 입력칸에 초점이 남은 채 저장 버튼을 눌러도 손으로 적은 값을 저장한다.
  await click('#step-next');
  await practiceReady();
  const corrected = await stored(title);
  assert.equal(corrected.bars[0].start, 9);
  assert.equal(corrected.song.draft, undefined);
  assert.deepEqual(corrected.song.tempo, { bpm: 120, beats: 4 });
  await click('#back-to-songs');
  await openSong(title);
  await practiceReady();
  assert.deepEqual(await stored(title), corrected);
  const { bars } = corrected;
  for (const [i, pass] of [[0, '1/2'], [1, '1/2'], [3, '2/2'], [2, '2/2'], [1, '1/2']]) {
    await scrubTo(bars[i].start + .1);
    await until(`document.querySelector('#score-pass').textContent === '1번 마디(시작 마디) · ${pass}회째'`);
  }
  await click('#back-to-songs');

  const fixtures = ['나중에 음원 넣는 곡', '첫 박이 비어 있는 곡', '기존 첫 박이 0초인 곡', 'BPM 없는 곡', '첫 소리가 없는 곡'];
  const previousLog = await run(`localStorage.getItem('drum-practice.log')`);
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    for (const [i, title] of ${JSON.stringify(fixtures)}.entries()) {
      const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(2) };
      const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: await firstSoundFile(i === 4 ? null : 2, title) };
      const lines = [.2, .5].map((y, row) => ({ pageId: page.id, x: .1, y, w: .8, h: .1, count: 2,
        start: i === 2 ? row * 4 : null }));
      const song = { id: crypto.randomUUID(), title, pageIds: [page.id], mediaId: i === 0 ? null : media.id,
        ...(i === 3 ? {} : { tempo: { bpm: 120, beats: 4 } }),
        draft: { lines }, notes: { [page.id]: [{ color: '#d3261c', points: [[20, 30, 2], [22, 31, 2]] }] },
        loop: { a: null, b: null, rate: .75, prepSec: 0 } };
      await repo.addAll([{ song, bars: [], assets: i === 0 ? [page] : [page, media] }]);
      if (i === 0) localStorage.setItem('drum-practice.log', JSON.stringify([
        { id: song.id, day: '2026-01-01', name: title, sec: 30, count: 1, rate: 75 },
      ]));
    }
  })()`);
  await open();
  await run(soundHelper);
  const [attach, blank, already, noBpm, silent] = fixtures;
  const before = await stored(attach);
  const log = await run(`localStorage.getItem('drum-practice.log')`);
  await openSong(attach);
  await click('#add-audio');
  await run(`firstSoundFile(2, '나중에 넣은 음원').then((file) => pick('#audio-file', [file]))`);
  await until(`!document.querySelector('#add-audio').checkVisibility() && ${visible('#practice')}`);
  await practiceReady();
  near([await first(attach)], [2], .03);
  const attached = await stored(attach);
  assert.deepEqual(attached.song.notes, before.song.notes);
  assert.deepEqual(attached.song.loop, before.song.loop);
  assert.equal(await run(`localStorage.getItem('drum-practice.log')`), log);
  await click('#back-to-songs');

  await openSong(blank);
  await practiceReady();
  near([await first(blank)], [2], .03);
  const blankTempo = (await stored(blank)).song.tempo;
  await click('#toast button');
  await ready();
  await setFirst(1);
  await run(`document.querySelector('#first').blur()`);
  await click('#step-next');
  await practiceReady();
  const savedCorrection = await stored(blank);
  assert.equal(savedCorrection.bars[0].start, 1);
  assert.equal(savedCorrection.song.draft, undefined);
  assert.deepEqual(savedCorrection.song.tempo, blankTempo);
  await click('#back-to-songs');
  await openSong(blank);
  await practiceReady();
  assert.deepEqual(await stored(blank), savedCorrection);
  await click('#back-to-songs');
  const fixed = await stored(already);
  await openSong(already);
  await ready();
  await waveReady();
  assert.equal(await firstValue(), 0);
  assert.deepEqual(await stored(already), fixed);
  await click('#step-exit');

  await openSong(noBpm);
  await click('#step-next'); // 작성 중인 곡은 전처럼 줄 표시에서 열리고, 맞추기에 들어가면 첫 박을 잡는다.
  await until(visible('#first'));
  near([await firstValue()], [2], .03);
  const withFirst = await stored(noBpm);
  near([withFirst.song.draft.lines[0].start], [2], .03);
  assert.equal(withFirst.song.draft.lines[1].start, null);
  assert.equal(withFirst.song.tempo, undefined);
  await setFirst(1);
  await run(`document.querySelector('#first').blur()`);
  // 저장한 곡의 고치기는 [다음]으로 끝낼 때 저장한다. 그 전에는 화면에만 반영하고 저장본은 그대로다.
  near([await firstValue()], [1], .001);
  assert.deepEqual(await stored(noBpm), withFirst);
  await click('#step-exit');

  const untouched = await stored(silent);
  await openSong(silent);
  await until(`document.querySelector('#ai-first span').textContent.includes('첫 소리를 찾지 못했습니다')`);
  assert.deepEqual(await stored(silent), untouched);
  await click('#step-exit');
  await run(`localStorage.removeItem('${sheetConnection}');
    const previous = ${JSON.stringify(previousLog)};
    if (previous === null) localStorage.removeItem('drum-practice.log');
    else localStorage.setItem('drum-practice.log', previous);`);
}

async function v71cTimingEdits() {
  const title = '자동 첫 박 뒤 폭과 파형을 고치는 곡';
  await run(`(async () => {
    const { openRepo } = await import('./db.js');
    const repo = await openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(2) };
    const data = new Uint8Array(await makeSound(60, true, 144).arrayBuffer());
    for (let i = 2 * 8000; i < data.length - 44; i++) data[i + 44] += Math.floor(5 * Math.sin(i * .62));
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: new Blob([data], { type: 'audio/mpeg' }) };
    const lines = [.2, .5].map((y) => ({ pageId: page.id, x: .1, y, w: .8, h: .12, count: 4 }));
    const marks = [{ bar: 0, kind: 'start' }, { bar: 3, kind: 'repeat' }];
    const score = { lines: [{ ...lines[0], marks }, lines[1]] };
    const draft = { lines: [lines[0], ...lines].map((line) => ({ ...line, start: null })) };
    const song = { id: crypto.randomUUID(), title: ${JSON.stringify(title)}, pageIds: [page.id], mediaId: media.id,
      tempo: { bpm: 127, beats: 4 }, score, draft, loop: { a: null, b: null, rate: 1, prepSec: 0 } };
    await repo.addAll([{ song, assets: [page, media], bars: [] }]);
  })()`);
  await open();
  await openSong(title);
  await practiceReady();
  assert.match(await text('#toast span'), /악보는 127 BPM, 음원은 144 BPM/);
  const saved = await stored(title);
  near([saved.bars[0].start], [2], .03);
  assert.equal(saved.song.tempo.bpm, 127);

  for (const [i, pass] of [[0, '1/2'], [3, '1/2'], [4, '2/2'], [7, '2/2']]) {
    await scrubTo(saved.bars[i].start + .1);
    await until(`document.querySelector('#score-pass').textContent === '1번 마디(시작 마디) · ${pass}회째'`);
  }
  await scrubTo(saved.bars[8].start + .1);
  await until(`document.querySelector('#score-pass').hidden`);

  await tap('#open-fix');
  await tap('#fix-lines');
  await touchPaper(.34, .26);
  assert.equal(await run(`document.querySelectorAll('.box u.bar-edge').length`), 3);
  const [x, y] = await run(`(() => {
    const edge = document.querySelectorAll('.box u.bar-edge')[1].getBoundingClientRect();
    return [edge.left, edge.top + edge.height / 2];
  })()`);
  await put(true, 'Pressed', [x, y]);
  await put(true, 'Moved', [x + 18, y]);
  await put(true, 'Released', [x + 18, y]);
  await tap('#step-next');
  await practiceReady();
  const resized = await stored(title);
  assert.ok(resized.song.score.lines[0].cells[1].w > .2);
  assert.deepEqual(resized.bars.map(({ start }) => start), saved.bars.map(({ start }) => start));

  await scrubTo(saved.bars[0].start + .1);
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  await waveReady();
  await until(`document.querySelector('#bpm-check').checkVisibility()`);
  assert.equal(await text('#bpm-check span'), '음원 원템포 144 BPM');
  const firstPoint = '#sync-wave [role="slider"]:not([hidden])';
  await waveDrag(await center(firstPoint), .5);
  assert.equal(await waveToast(), '모든 줄을 함께 옮겼습니다.');
  await tap('#step-next');
  await practiceReady();
  const shifted = await stored(title);
  near(shifted.bars.map(({ start }) => start), saved.bars.map(({ start }) => start + .5), .05);
  assert.deepEqual(shifted.song.score, resized.song.score);
  await tap('#back-to-songs');
}

async function beginPhotoOnly(title) {
  await tap('#new-song');
  await run(`makePage(3).then((blob) => pick('#pages', [new File([blob], '사진.png', { type: 'image/png' })]))`);
  await until(`document.querySelectorAll('#page-list li').length === 1`);
  await tap('#step-next');
  await run(`document.querySelector('#audio-later').scrollIntoView({ block: 'nearest' })`);
  await tap('#audio-later');
  await run(`(() => {
    const input = document.querySelector('#title');
    input.value = ${JSON.stringify(title)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur();
  })()`);
}

async function marks() {
  const title = '인쇄 표시 시험';
  await open();
  await run(`(() => {
    localStorage.setItem('drum-practice.youtube-connection', 'https://marks-test.example/drum#test');
    window.originalMarksFetch = fetch;
    const rows = [.2, .5].map((top) => ({ page: 1, top, bottom: top + .08,
      measures: [{ left: .1, right: .5, bars: 1 }, { left: .5, right: .9, bars: 1 }] }));
    const note = (tick, dur, on) => ({ tick, dur, on, seen: true });
    const open = { kind: 'open', tick: 0, below: false };
    const half = { kind: 'half', tick: 24, below: false };
    const close = { kind: 'closed', tick: 48, below: false };
    const crescendo = { kind: 'crescendo', tick: 24, endBar: 2, endTick: 96, below: true, fromPrevious: false, toNext: true };
    const label = (text) => ({ kind: 'text', tick: 0, below: false, text });
    const filled = (number, marks = []) => ({ number, notes: [note(0, 96, ['kick'])], marks });
    window.fetch = async (url, options = {}) => {
      const path = String(url);
      if (!path.startsWith('https://marks-test.example/')) return originalMarksFetch(url, options);
      if (path.endsWith('/score') || path.endsWith('/sheetnotes')) return options.method === 'POST'
        ? Response.json({ job: path.endsWith('/score') ? 'structure' : 'notes' }, { status: 202 })
        : Response.json({ ready: true });
      if (path.endsWith('/structure')) return Response.json({ state: 'done', score: { meter: '4/4', bpm: 120, lines: rows } });
      if (path.endsWith('/notes')) return Response.json({ state: 'done', sheetnotes: { meter: '4/4', lines: [
        { number: 1, bars: [{ number: 1, notes: [note(0, 24, ['hihat_open']), note(24, 24, ['hihat']), note(48, 48, [])],
          marks: [open, half, close, label('<HH open>'), crescendo] }, filled(2)] },
        { number: 2, bars: [filled(1, [
          { ...crescendo, tick: 0, endBar: 1, endTick: 48, fromPrevious: true, toNext: false },
          label('«Half Time Feel»'), { kind: 'dynamic', tick: 48, below: true, text: 'mf' },
        ]), filled(2, [label('Break')])] },
      ] } });
      return Response.json({ songs: {}, files: {} });
    };
    window.writtenMarks = [];
    window.originalMarkText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      writtenMarks.push(text);
      return originalMarkText.call(this, text, ...args);
    };
  })()`);
  await beginPhotoOnly(title);
  await tap('#step-next');
  await until(`document.querySelector('#sheet-reference').checkVisibility()`);
  assert.equal(await run(`document.querySelector('#sheet-warnings').hidden`), true);
  assert.ok(await run(`writtenMarks.includes('<HH open>')`));
  await run(`document.querySelector('#chart-next').click()`);
  await until(`writtenMarks.includes('«Half Time Feel»') && writtenMarks.includes('mf') && writtenMarks.includes('Break')`);
  await run(`writtenMarks.length = 0; document.querySelector('#drill-save').click()`);
  await until(`document.querySelector('#practice').checkVisibility()`);
  assert.ok(await run(`writtenMarks.includes('<HH open>') && writtenMarks.includes('Break')`));
  const before = await stored(title);
  assert.equal(before.song.mediaId, null);
  const [first, second] = before.song.printed.pages[0];
  assert.deepEqual(first.bars[0].marks.map(({ kind }) => kind), ['open', 'half', 'closed', 'text', 'crescendo']);
  assert.equal(first.bars[0].marks.at(-1).toNext, true);
  assert.equal(second.bars[0].marks[0].fromPrevious, true);
  await tap('#back-to-songs');
  await openSong(title);
  await until(`document.querySelector('#sheet img')?.complete`);
  assert.deepEqual(await stored(title), before);
  await tap('#back-to-songs');
  await run(`localStorage.removeItem('drum-practice.youtube-connection');
    window.fetch = originalMarksFetch; CanvasRenderingContext2D.prototype.fillText = originalMarkText;`);
}

async function noAudio() {
  const title = '음원 없는 곡 시험';
  await open();
  await beginPhotoOnly(title);
  await run(`window.confirm = () => true;`);
  await run(`document.querySelector('#sheet-fallback').scrollIntoView({ block: 'nearest' })`);
  await tap('#sheet-fallback');
  await until(`document.querySelector('#practice').checkVisibility()`);
  assert.equal(await run(`document.querySelector('#play-toggle').disabled`), true);
  assert.equal(await run(`document.querySelector('#add-audio').checkVisibility()`), true);
  const [x, y] = await run(`(() => {
    const r = document.querySelector('#sheet .page img').getBoundingClientRect();
    return [r.x + r.width * .2, r.y + r.height * .2];
  })()`);
  for (const [type, dx] of [['mousePressed', 0], ['mouseMoved', 15], ['mouseReleased', 15]]) {
    await send('Input.dispatchMouseEvent', { type, x: x + dx, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen', force: .5 });
  }
  await until(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const song = (await repo.list()).find(({ title }) => title === '${title}');
    return song.notes?.[song.pageIds[0]]?.length === 1;
  })()`);
  const before = await stored(title);
  assert.equal(before.song.mediaId, null);
  const imported = title + ' 사본';
  await tap('#back-to-songs');
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const { pack } = await import('./backup.js');
    const bundle = await repo.load('${before.song.id}');
    bundle.song.title = '${imported}';
    window.noAudioBackup = new File([pack([bundle])], '무음원.drum');
    window.previousAudioLog = localStorage.getItem('drum-practice.log');
    localStorage.setItem('drum-practice.log', JSON.stringify([
      { id: '${before.song.id}', day: '2026-01-01', name: '${title}', sec: 120, count: 1, rate: 80 },
    ]));
  })()`);
  await tap('#open-backup');
  await run(`pick('#restore-file', [noAudioBackup])`);
  await until(`[...document.querySelectorAll('#song-list .song b')].some((node) => node.textContent === '${imported}')`);
  await tap('#close-backup');
  await openSong(imported);
  assert.equal(await run(`document.querySelectorAll('#sheet .ink path').length`), 1);
  assert.equal((await stored(imported)).song.mediaId, null);
  await tap('#back-to-songs');
  await run(`[...document.querySelectorAll('#song-list li')].find((row) => row.querySelector('b').textContent === '${title}')
    .querySelector('button:nth-child(3)').click()`);
  await until(`document.querySelector('#audio-dialog').open`);
  await tap('#close-audio');
  await tap('#add-audio');
  const log = await run(`localStorage.getItem('drum-practice.log')`);
  await run(`pick('#audio-file', [new File([makeSound(20)], '시험.mp3', { type: 'audio/mpeg' })])`);
  await until(`document.querySelector('#paper').checkVisibility()`);
  const { song, bars } = await stored(title);
  assert.ok(song.mediaId);
  assert.deepEqual({ ...song, mediaId: null }, before.song);
  assert.deepEqual(bars, before.bars);
  assert.equal(await run(`localStorage.getItem('drum-practice.log')`), log);
  await tap('#step-exit');
  await run(`previousAudioLog === null ? localStorage.removeItem('drum-practice.log')
    : localStorage.setItem('drum-practice.log', previousAudioLog)`);
}

async function seedGrid(title, starts) {
  await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const page = { id: crypto.randomUUID(), mime: 'image/png', blob: await makePage(1) };
    const media = { id: crypto.randomUUID(), mime: 'audio/mpeg', blob: makeSound(40) };
    const lines = ${JSON.stringify(starts)}.map((start, i) => ({ pageId: page.id, x: .05, y: .1 + i * .2, w: .9, h: .1, count: 4, start }));
    const song = { id: crypto.randomUUID(), title: '${title}', pageIds: [page.id], mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 }, tempo: { bpm: 120, beats: 4 }, draft: { lines } };
    await repo.addAll([{ song, assets: [page, media], bars: [] }]);
  })()`);
  await open();
  await openSong(title);
  await ready();
  await waveReady();
}

async function negativeFirst() {
  const title = '첫 박이 0초보다 앞인 곡';
  await seedGrid(title, [0, 8, 16]);
  const draft = async () => (await stored(title)).song.draft.lines.map(({ start }) => start);
  const first = () => run(`document.querySelector('#first').value`);
  await at(0.02);
  const from = await center(wavePoint(1));
  const to = [from[0] - 0.5 * await run(`document.querySelector('#sync-wave').clientWidth`) / 12, from[1]];
  await mouse('mousePressed', from);
  await mouse('mouseMoved', to);
  await mouse('mouseReleased', to);
  await wait(60);
  assert.equal(await startAt(1) < -0.4, true, '첫 막대를 0초 앞으로 끈다');
  near(await draft(), [0, 7.5, 15.5], 0.05);
  const dragged = Number(await first());
  await tap('#first-less');
  near([Number(await first())], [dragged - 0.05], 0.011);
  assert.equal(await run(`document.querySelector('#first').getAttribute('inputmode') || ''`), '', '빼기 글쇠가 있는 글자판');
  await run(`(() => { const input = document.querySelector('#first'); input.focus(); input.value = '-1'; input.blur(); })()`);
  assert.equal(await first(), '-1.00');
  near(await draft(), [0, 7, 15], 0.001);
  // 0초 앞 반 마디는 이미 지나갔으므로 빨간 막대는 첫 마디(줄의 1/4) 한가운데에서 시작한다.
  await at(0);
  await until(`Math.abs(parseFloat(document.querySelector('#tuned-line .head').style.left) - 12.5) < 1`);
  await check('첫 박 마이너스');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  near((await stored(title)).bars.map(({ start }) => start).sort((a, b) => a - b).slice(0, 3), [0, 1, 3], 0.002);
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  assert.equal(await first(), '-1.00');
  await tap('#step-back');
  await tap('#back-to-songs');
}

async function holdBar() {
  const title = '막대 하나만 옮기는 곡';
  await seedGrid(title, [2, 10, 18]);
  const draft = async () => (await stored(title)).song.draft.lines.map(({ start }) => start);
  const hold = async (no, seconds) => {
    const from = await center(wavePoint(no));
    const width = await run(`document.querySelector('#sync-wave').clientWidth`);
    const to = [from[0] + seconds * width / 12, from[1]];
    await mouse('mousePressed', from);
    await wait(500);
    assert.equal(await run(`document.querySelector('${wavePoint(no)}').classList.contains('held')`), true);
    await mouse('mouseMoved', to);
    await check('막대 꾹 누르기');
    await mouse('mouseReleased', to);
    await wait(60);
    assert.equal(await run(`document.querySelector('#sync-wave .held') === null`), true);
  };
  await at(10.02);
  await hold(2, 1);
  near(await draft(), [2, 11, 18], 0.05);
  assert.equal(await waveToast(), '2번째 줄만 옮겼습니다.');
  const one = await draft();
  await tap('#first-more');
  near(await draft(), one.map((start) => start + 0.05), 0.002);
  await tap('#step-exit');
  await openSong(title);
  await ready();
  await waveReady();
  near(await draft(), one.map((start) => start + 0.05), 0.002);
  await at(2.07);
  await hold(1, 0.5);
  near(await draft(), [one[0] + 0.55, one[1] + 0.05, one[2] + 0.05], 0.05);
  // 첫 박 칸을 두 번 눌러 되돌려도 다른 줄은 밀리지 않는다.
  const reset = await draft();
  await tapTwice('#first');
  near((await draft()).slice(1), reset.slice(1), 0.002);
  const held = await draft();
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  await tap('#open-fix');
  await tap('#fix-sync');
  await ready();
  await waveReady();
  await tap('#first-less');
  await tap('#step-next');
  await until(`!document.querySelector('#practice').hidden`);
  const starts = (await stored(title)).bars.map(({ start }) => start).sort((a, b) => a - b);
  near([starts[0], starts[4], starts[8]], held.map((start) => start - 0.05), 0.002);
  await tap('#back-to-songs');
}

async function scoreDrawingA() {
  const title = '저장 악보 다시 그리기 시험';
  await open();
  const lettering = await run(`(async () => {
    const { sheetPage } = await import('./chart.js');
    const { drawDrill, S } = await import('./drill-score.js');
    const section = '[절A] <HH half-open>';
    const rest = { span: 8, symbol: 'rest', signs: [], notes: [],
      marks: [{ kind: 'text', tick: 0, text: section, below: false }] };
    const hit = { span: 1, signs: [], notes: [{ tick: 0, dur: 96, on: ['kick'], hand: 'R', seen: true }] };
    const name = '시험 악보';
    const { drill, layout } = sheetPage({ meter: '4/4', bpm: 120, pages: [[{ bars: [rest, hit] }]] }, name, 0);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(layout.width);
    canvas.height = Math.ceil(layout.height);
    const context = canvas.getContext('2d');
    const metrics = {};
    const original = context.fillText;
    context.fillText = function (text, x, y, ...args) {
      const { actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent } = this.measureText(text);
      metrics[text] = { ratio: (ascent + descent) / (4 * S), top: y - ascent };
      return original.call(this, text, x, y, ...args);
    };
    drawDrill(context, drill, layout);
    return {
      section: metrics[section].ratio,
      hand: metrics.R.ratio,
      count: metrics[8].ratio,
      titleTop: metrics[name].top,
      bpmTop: metrics['=120'].top,
      cropTop: Math.max(0, (layout.rows[0].y - .02) * layout.height),
    };
  })()`);
  assert.ok(lettering.section >= .33);
  assert.ok(lettering.hand >= .25);
  assert.ok(lettering.count >= .45);
  assert.ok(lettering.titleTop >= lettering.cropTop);
  assert.ok(lettering.bpmTop >= lettering.cropTop);
  const size = await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const { sheetPage, sheetScore } = await import('./chart.js');
    const row = (tie) => ({ crop: { x: .1, y: tie ? .5 : .2, w: .8, h: .1 }, bars: [{
      src: 0, span: 1, symbol: '', signs: [], notes: [{
        tick: 0, dur: 96, on: ['crash', 'kick'], hand: '', accent: false, flam: false, seen: true, ...(tie && { tie }),
      }],
    }] });
    const id = crypto.randomUUID();
    const pageId = crypto.randomUUID();
    const photoId = crypto.randomUUID();
    const title = ${JSON.stringify(title)};
    const printed = { sourceIds: [photoId], pages: [[row(false), row(true)]], meter: '4/4', bpm: null, beats: 4 };
    const { layout } = sheetPage(printed, title, 0);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(layout.width);
    canvas.height = Math.ceil(layout.height);
    const blank = await new Promise((resolve) => canvas.toBlob(resolve));
    const photo = await makePage(2);
    const pageIds = [pageId];
    const loop = { a: null, b: null, rate: 1, prepSec: 0 };
    const notes = { [pageId]: [{ color: '#d3261c', points: [[100, 100, 2], [130, 100, 2]] }] };
    const song = { id, title, pageIds, mediaId: null, printed, score: sheetScore(printed, title, pageIds), loop, notes };
    await repo.addAll([{ song, bars: [], assets: [
      { id: pageId, mime: 'image/png', blob: blank },
      { id: photoId, mime: 'image/png', blob: photo },
    ] }]);
    return [canvas.width, canvas.height, blank.size];
  })()`);
  await open();
  const before = await stored(title);
  await openSong(title);
  const paper = "document.querySelector('#sheet .page img')";
  await until(`${paper}?.naturalWidth > 0`);
  assert.deepEqual(await run(`[${paper}.naturalWidth, ${paper}.naturalHeight]`), size.slice(0, 2));
  assert.notEqual(await run(`fetch(${paper}.src).then(r => r.blob()).then(blob => blob.size)`), size[2]);
  await run(`window.scoreTies = 0;
    window.normalScoreCurve = CanvasRenderingContext2D.prototype.quadraticCurveTo;
    CanvasRenderingContext2D.prototype.quadraticCurveTo = function (...args) {
      if (this.canvas.matches('#drill-score canvas') && Math.abs(this.lineWidth - 3.08) < .01) window.scoreTies++;
      return normalScoreCurve.apply(this, args);
    };`);
  try {
    await compareClick('#open-fix');
    await compareClick('#fix-chart');
    await until('window.scoreTies >= 2');
    await run('window.scoreTies = 0');
    await compareClick('#chart-next');
    await until('window.scoreTies >= 2');
  } finally {
    await run('CanvasRenderingContext2D.prototype.quadraticCurveTo = window.normalScoreCurve');
  }
  assert.deepEqual(await stored(title), before);
  assert.equal(await run(`(async () => {
    const repo = await (await import('./db.js')).openRepo();
    const { assets } = await repo.load(${JSON.stringify(before.song.id)});
    return assets.find(({ id }) => id === ${JSON.stringify(before.song.pageIds[0])}).blob.size;
  })()`), size[2]);
}

let failed;
try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage['drum-practice.click'] ??= '{"lead":false}'; } catch {}` });
  await resize(width, height);
  await open();
  await touchSettings();
  for (const part of [bottomNavigation, newSong, practice, portraitPaper, splitPaper, continuousPaper, jumpPreview, oldSongs, lineMoves, barWidths, groupedLine, wavePlace, pickupBar, negativeFirst, holdBar, bpmCheck, repeatSigns, repeatBarTaps, videoSong, syncPlaces, playbackCopy, bpmEntryLine, manualSync, beatAndWaveform, waveDecodeFailure, barMenu, weakParts, weakDrag, weakMedley, homeMetronome, pressStart, dragLoop, practiceTools, rampLoop, soundStuck, sheets, masterVolume, metronomePractice, seamlessLoop, loopFallback, leadBar, penNotes, libraryAndBackup, aiFill, drillVideo, chartSong, practiceList, requiredPracticeClicks, chainSettings, searchAndReplace, printedSong, compare, pencil, pencilPie, compareRead, marks, noAudio, photoRedraw, v71cFirstBeat, v71cTimingEdits, B, B2, songStar].filter(({ name }) => !process.env.PART || process.env.PART.split(',').includes(name))) {
    await part();
    console.log(`${view} ${part.name} 통과`);
  }
  if (!process.env.PART || process.env.PART.split(',').includes('scoreDrawingA')) {
    await scoreDrawingA();
    console.log(`${view} scoreDrawingA 통과`);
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
