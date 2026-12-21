import { pack, rekey, unpack } from './backup.js';
import { openRepo } from './db.js';
import { createPlayer } from './player.js';
import { editScan } from './scan-ui.js';
import { cellsOf, expand, hasMarks, orderText, problemOf } from './repeats.js';
import { boxFrom, fitRows, insertLine, lineAt, overlaps, pointAt } from './score.js';
import { syncSongs, SyncError } from './sync.js';
import { barsForRange, buildBars, endSec, lateBy, linesOf, shiftLines, timeLines } from './timing.js';
import { downloadBackingTrack, isYouTubeLink, parseConnectionCode } from './youtube.js';

const $ = (selector) => document.querySelector(selector);
const on = (selector, type, listener) => $(selector).addEventListener(type, listener);
const video = $('#video');
const quotaMessage = '이 기기의 저장 공간이 부족합니다.';
const saveFailed = (error) => error.name === 'QuotaExceededError' ? quotaMessage : '저장하지 못했습니다. 다시 시도해 주세요.';
const STEPS = ['pages', 'music', 'lines', 'sync'];
const NO_LOOP = { a: null, b: null, rate: 1, prepSec: 0 };

let repo;
let songs = []; // { song, ready }
let cur; // 지금 열어 둔 곡
let step;
let player;
let mounted;

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function showStatus(node, message = '', tone = '') {
  node.className = tone;
  node.textContent = message;
}
const say = (message, tone) => showStatus($('#step-state'), message, tone);

/* 알림: 되돌릴 수 있는 동안에는 실제로 지우지 않는다. */
let settle = null;
let toastTimer;
function settleToast() {
  clearTimeout(toastTimer);
  $('#toast').hidden = true;
  const commit = settle;
  settle = null;
  return commit?.();
}
function toast(message, undo, commit) {
  void settleToast();
  const button = $('#toast button');
  $('#toast span').textContent = message;
  button.hidden = !undo;
  button.onclick = () => {
    settle = null;
    settleToast();
    undo();
  };
  settle = commit;
  $('#toast').hidden = false;
  toastTimer = setTimeout(settleToast, undo ? 8000 : 4000);
}

/* ---------- 곡 목록 ---------- */
function showScreen(id) {
  for (const name of ['home', 'step', 'practice']) $(`#${name}`).hidden = name !== id;
  video.hidden = !cur?.media?.mime.startsWith('video/') || !(id === 'practice' || (id === 'step' && step === 'sync'));
}

function renderSongs() {
  const list = $('#song-list');
  songs.sort((a, b) => a.song.title.localeCompare(b.song.title, 'ko'));
  list.replaceChildren(...songs.map((item) => {
    const { song, ready } = item;
    const open = element('button', { type: 'button', className: 'song' },
      element('b', { textContent: song.title }),
      element('span', { className: ready ? '' : 'todo', textContent: ready ? '연습하기 ›' : '이어서 만들기 ›' }));
    const remove = element('button', { type: 'button', className: 'plain', textContent: '지우기', ariaLabel: `${song.title} 지우기` });
    open.addEventListener('click', () => openSong(item, open));
    remove.addEventListener('click', () => removeSong(item));
    return element('li', {}, open, remove);
  }));
  list.hidden = !songs.length;
  showStatus($('#library-state'), songs.length ? '' : '아직 곡이 없습니다. 악보 사진과 유튜브 링크만 있으면 됩니다.');
}

function removeSong(item) {
  const { id } = item.song;
  songs.splice(songs.indexOf(item), 1);
  deleting = id;
  renderSongs();
  const restore = () => {
    if (deleting === id) deleting = null;
    if (!songs.some(({ song }) => song.id === id)) songs.push(item);
    renderSongs();
  };
  toast(`‘${item.song.title}’ 곡을 지웠습니다.`, restore, async () => {
    if (deleting === id) deleting = null;
    syncState.removed.push(id);
    saveSyncState();
    try {
      await repo.deleteSong(id);
      scheduleSync();
    } catch {
      syncState.removed = syncState.removed.filter((removed) => removed !== id);
      saveSyncState();
      restore();
      toast('곡을 지우지 못했습니다. 다시 시도해 주세요.');
    }
  });
}

function goHome() {
  abortYoutube();
  player?.destroy();
  player = mounted = null;
  const closed = cur;
  cur = step = null;
  picking = null;
  renderSongs();
  showScreen('home');
  $('#home h1').focus();
  if (songsStale) void loadSongs();
  scheduleSync();
  return closed;
}

/* ---------- 기기끼리 맞추기 ---------- */
const syncStorageKey = 'drum-practice.sync';
let syncState = { base: {}, sent: {}, removed: [] };
let deleting = null; // 되돌릴 수 있는 동안 목록에서만 뺀 곡
let songsStale = false;
let syncing = false;
let syncTimer;

function readSyncState() {
  try {
    syncState = { base: {}, sent: {}, removed: [], ...JSON.parse(localStorage.getItem(syncStorageKey)) };
  } catch { /* 기록이 없으면 처음부터 맞춘다. 곡은 합쳐질 뿐 지워지지 않는다. */ }
}

function saveSyncState() {
  try {
    localStorage.setItem(syncStorageKey, JSON.stringify(syncState));
  } catch { /* 다음에 열 때 다시 견준다. */ }
}

// 열어 둔 곡은 다른 기기에서 바뀌어도 닫을 때까지 바꾸지 않는다.
function hold(id) {
  let release;
  const ready = new Promise((resolve, reject) => {
    navigator.locks.request(`drum-song:${id}`, { mode: 'shared' }, () => {
      resolve();
      return new Promise((done) => { release = done; });
    }).catch(reject);
  });
  return { ready, release: () => ready.then(() => release()) };
}

async function loadSongs() {
  songsStale = true;
  const list = await repo.list();
  const counts = await repo.countBars(list.map(({ id }) => id));
  if (cur) return;
  songsStale = false;
  const next = list.map((song, index) => ({ song, ready: counts[index] > 0 }))
    .filter(({ song: { id } }) => id !== deleting && !syncState.removed.includes(id));
  songs = next;
  renderSongs();
}

function showSync(message, tone = '') {
  const node = $('#sync-state');
  if (node.textContent !== message) showStatus(node, message, tone);
}

function scheduleSync() {
  if (!savedConnection()) return showSync('지금은 이 기기에만 저장됩니다. [기기 연결]을 하면 다른 기기에서도 보입니다.');
  if (!syncing) showSync('곡을 맞추는 중입니다…');
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 1000);
}

async function syncNow() {
  const connection = savedConnection();
  // 연주 중에는 소리가 끊기지 않게 기다린다. 멈춘 뒤 다음 차례에 맞춘다.
  if (!connection || player?.playing) return;
  if (syncing) return scheduleSync();
  syncing = true;
  try {
    await navigator.locks.request('drum-sync', { ifAvailable: true }, async (free) => {
      if (!free) return;
      readSyncState();
      let result;
      for (let round = 0; round < 4 && (!result || result.again); round++) {
        result = await syncSongs({
          repo, connection, state: syncState, saveState: saveSyncState,
          skip: (id) => id === deleting,
          lock: (id, work) => navigator.locks.request(`drum-song:${id}`, { ifAvailable: true }, (idle) => idle && work()),
        });
        if (result.changed) await loadSongs();
      }
      if (result.failure) {
        showSync(result.failure.name === 'QuotaExceededError' ? quotaMessage : '맞추지 못한 곡이 있습니다. 잠시 뒤 다시 시도합니다.', 'error');
      } else showSync('✓ 연결한 기기에서 모두 같은 곡이 보입니다.', 'good');
    });
  } catch (error) {
    if (error.changed) await loadSongs();
    showSync(error instanceof SyncError ? error.message : '곡을 맞추지 못했습니다. 잠시 뒤 다시 시도합니다.', 'warning');
  } finally {
    syncing = false;
  }
}

const connectDialog = $('#connect-dialog');
function openConnect(message = '') {
  showStatus($('#connection-state'), message || (savedConnection() ? '이 기기는 연결되어 있습니다.' : ''), message ? 'warning' : '');
  connectDialog.showModal();
}
on('#open-connect', 'click', () => openConnect());
on('#close-connect', 'click', () => connectDialog.close());

async function readPage({ id, mime, blob }) {
  const image = new Image();
  image.src = URL.createObjectURL(blob.slice(0, blob.size, mime));
  try {
    await image.decode();
  } catch {
    URL.revokeObjectURL(image.src);
    throw new Error('사진을 열 수 없습니다. PNG 또는 JPG 사진을 골라 주세요.');
  }
  return { id, mime, blob, image, ratio: image.naturalWidth / image.naturalHeight };
}

let opening = false;
async function openSong(item, button) {
  if (opening) return;
  opening = button.disabled = true;
  void settleToast();
  showStatus($('#library-state'), '악보를 불러오는 중입니다.');
  const held = hold(item.song.id);
  try {
    await held.ready;
    const { song, assets, bars } = await repo.load(item.song.id);
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    const pages = await Promise.all(song.pageIds.map((id) => readPage(byId.get(id))));
    cur = {
      id: song.id, song, title: song.title, pages, media: byId.get(song.mediaId), bars, loop: song.loop,
      written: [], lines: [], again: Boolean(song.score?.again), tempo: song.tempo ?? null, first: null, saved: true, dirty: false, edit: false, link: '', held,
    };
    if (!bars.length) {
      const starts = song.draft?.lines ?? [];
      cur.written = asWritten(song.score?.lines ?? starts);
      const rows = perform(cur);
      cur.lines = rows.length === starts.length ? rows.map((row, i) => ({ ...row, start: starts[i].start })) : rows;
      cur.first = starts[0]?.start ?? null;
      retime(cur);
    }
    showStatus($('#library-state'));
    mountMedia();
    if (bars.length) showPractice();
    else {
      showStep(!problemOf(cur.written) && cur.lines.length && (cur.first !== null || cur.tempo) ? 'sync' : 'lines');
    }
  } catch {
    cur = null;
    void held.release();
    showStatus($('#library-state'), '곡을 열 수 없습니다. 다시 시도해 주세요.', 'error');
  } finally {
    opening = button.disabled = false;
  }
}

/* ---------- 음악 ---------- */
const durationKnown = () => Boolean(mounted) && Number.isFinite(video.duration) && video.duration > 0 && !video.error;

function mountMedia() {
  if (mounted === cur.media) return;
  player ??= createPlayer(video, {
    onTime() {
      if (cur && !$('#practice').hidden) updateTime();
      else if (cur && step === 'sync') updateTuned();
    },
    onCount() {},
    onError(message) {
      toast(message);
      refresh();
    },
    onStop() {
      if (step === 'sync' && video.ended && cur.first === null) toast('음악이 끝났습니다. 다시 틀고 첫 박에 한 번 쳐 주세요.');
      refresh();
    },
  });
  mounted = cur.media;
  player.load(mounted.blob.slice(0, mounted.blob.size, mounted.mime));
}

function refresh() {
  if (!cur) return;
  if (!$('#practice').hidden) {
    if (!cur.lines.length || cur.lines[0].end === null) layoutPractice();
    updateControls();
    updateTime();
  } else if (step === 'sync') renderSync();
}
for (const type of ['play', 'pause', 'durationchange']) video.addEventListener(type, refresh);

/* ---------- 만들기 단계 공통 ---------- */
function showStep(name) {
  void settleToast();
  step = name;
  showScreen('step');
  const index = STEPS.indexOf(name);
  for (const node of document.querySelectorAll('#step [data-step]')) node.hidden = node.dataset.step !== name;
  for (const [i, item] of [...$('#steps').children].entries()) {
    item.className = i < index ? 'done' : i === index ? 'on' : '';
    item.ariaCurrent = i === index ? 'step' : null;
    item.firstElementChild.textContent = i < index ? '✓' : i + 1;
  }
  $('#steps').classList.toggle('unseen', cur.edit);
  $('#step-exit').classList.toggle('unseen', cur.edit || index === 0);
  $('#step-back').textContent = cur.edit ? '‹ 연습으로' : index === 0 ? '‹ 곡 목록' : '‹ 이전';
  say();
  ({ pages: renderPages, music: renderMusic, lines: enterLines, sync: enterSync })[name]();
  $('#step-title').focus();
}

function describe(title, help) {
  if ($('#step-title').textContent !== title) $('#step-title').textContent = title;
  $('#step-help').textContent = help;
}

function nextButton(label, enabled = true) {
  const button = $('#step-next');
  button.hidden = !label;
  button.textContent = label;
  button.disabled = !enabled;
}

function leave() {
  const from = step;
  const closed = goHome();
  if (closed.saved && !closed.dirty) toast('여기까지 저장했습니다. 곡을 누르면 이어집니다.');
  if ((closed.saved && !closed.dirty) || !closed.pages.length) void closed.held.release();
  else {
    toast(closed.saved ? '바꾼 내용은 저장하지 않았습니다.' : '저장하지 않은 곡을 닫았습니다.', () => {
      cur = closed;
      showStep(from);
    }, () => closed.held.release());
  }
}

on('#step-exit', 'click', leave);
on('#step-back', 'click', () => {
  if (step === 'lines' && marking && !cur.edit) return finishLines();
  if (cur.edit) return cancelEdit();
  player?.pause();
  const index = STEPS.indexOf(step);
  if (step === 'music') abortYoutube();
  if (index === 0) leave();
  else showStep(STEPS[index - 1]);
});
on('#step-next', 'click', () => ({
  pages: () => showStep('music'), music: saveSong, lines: finishLines, sync: finishSync,
})[step]());

on('#new-song', 'click', () => {
  void settleToast();
  const id = crypto.randomUUID();
  cur = {
    id, held: hold(id), title: '', pages: [], media: null, bars: [], loop: { ...NO_LOOP },
    written: [], lines: [], again: false, tempo: null, first: null, saved: false, dirty: true, edit: false, link: '',
  };
  showStep('pages');
});

/* ---------- 1 악보 ---------- */
const imageTypes = ['image/png', 'image/jpeg'];
const mediaTypes = ['audio/mpeg', 'audio/mp4', 'video/mp4'];
const extensionTypes = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', mp3: 'audio/mpeg', mp4: 'video/mp4',
};

function fileType(file, allowed) {
  const mime = ['audio/mp3', 'audio/x-mp3'].includes(file.type) ? 'audio/mpeg' : file.type;
  if (allowed.includes(mime)) return mime;
  const extension = file.name.split('.').at(-1).toLowerCase();
  if (!mime || mime === 'application/octet-stream') {
    const type = extensionTypes[extension];
    if (allowed.includes(type)) return type;
  }
  return '';
}

function makeAsset(file, mime) {
  const blob = file.type === mime ? file : file.slice(0, file.size, mime);
  return { id: crypto.randomUUID(), mime, blob };
}

function renderPages() {
  const { pages } = cur;
  const any = pages.length > 0;
  describe(any ? '악보가 잘 나왔나요?' : '악보를 찍어 주세요',
    any ? '여러 장이면 연주하는 순서대로 더 넣으세요.' : '종이 악보를 카메라로 찍거나, 저장해 둔 사진을 고르세요.');
  $('#first-page').hidden = any;
  $('#more-page').hidden = $('#more-pick').hidden = !any;
  $('#page-list').replaceChildren(...pages.map((page, index) => {
    const button = (label, name, listener) => {
      const node = element('button', { type: 'button', textContent: label, ariaLabel: `${index + 1}번째 악보 ${name}` });
      node.addEventListener('click', listener);
      return node;
    };
    const actions = element('div', {}, button('모서리 맞추기', '모서리 맞추기', () => scanPage(page.blob, index)));
    if (index) {
      actions.append(button('앞으로', '앞 순서로 옮기기', () => {
        pages.splice(index - 1, 0, ...pages.splice(index, 1));
        changePages();
      }));
    }
    actions.append(button('지우기', '지우기', () => {
      const old = linesState(cur);
      pages.splice(index, 1);
      setWritten(cur, cur.written.filter(({ pageId }) => pageId !== page.id));
      changePages();
      toast(`${index + 1}번째 악보를 지웠습니다.`, () => {
        pages.splice(index, 0, page);
        if (!cur) return;
        Object.assign(cur, old);
        changePages();
      });
    }));
    return element('li', {}, element('img', { src: page.image.src, alt: `${index + 1}번째 악보` }), actions);
  }));
  nextButton(any ? '다음' : '');
}

function changePages() {
  const order = cur.pages.map(({ id }) => id);
  setWritten(cur, cur.written.toSorted((a, b) => order.indexOf(a.pageId) - order.indexOf(b.pageId)));
  cur.dirty = true;
  if (step === 'pages') renderPages();
}

async function addPages(files, index) {
  const song = cur;
  try {
    const added = await Promise.all(files.map((file) => readPage(makeAsset(file, fileType(file, imageTypes)))));
    if (index === undefined) song.pages.push(...added);
    else {
      const [old] = song.pages.splice(index, 1, ...added);
      // 모양이 바뀐 악보에는 표시해 둔 줄이 맞지 않는다.
      setWritten(song, song.written.filter(({ pageId }) => pageId !== old.id));
    }
    if (cur === song) changePages();
  } catch (error) {
    if (cur === song) say(error.message, 'error');
  }
}

async function scanPage(file, index) {
  say();
  try {
    const named = file instanceof File ? file : new File([file], '악보.jpg', { type: file.type });
    const result = await editScan(named, { root: $('#scan-dialog'), allowRetake: index === undefined });
    if (result.action === 'use') await addPages([result.file], index);
    else if (result.action === 'error') say(result.message, 'error');
  } catch {
    say('사진을 열 수 없습니다. 다시 시도해 주세요.', 'error');
  }
}

for (const id of ['#take-page', '#more-page']) on(id, 'click', () => $('#capture-page').click());
for (const id of ['#pick-pages', '#more-pick']) on(id, 'click', () => $('#pages').click());
on('#pages', 'change', () => {
  const files = [...$('#pages').files];
  $('#pages').value = '';
  if (files.some((file) => !file.size || !fileType(file, imageTypes))) {
    say('악보는 PNG 또는 JPG 사진을 골라 주세요.', 'error');
    return;
  }
  say();
  return addPages(files);
});
on('#capture-page', 'change', () => {
  const file = $('#capture-page').files[0];
  $('#capture-page').value = '';
  if (file) return scanPage(file);
});

/* ---------- 2 음악 ---------- */
const connectionStorageKey = 'drum-practice.youtube-connection';
const youtubeState = $('#youtube-state');
let youtubeRequest;

function savedConnection() {
  try {
    return parseConnectionCode(localStorage.getItem(connectionStorageKey) ?? '');
  } catch {
    return null;
  }
}

function renderMusic() {
  const { media } = cur;
  describe(media ? '곡 이름을 확인해 주세요' : '어떤 음악에 맞춰 칠까요?',
    media ? '곡 목록에 이 이름으로 저장됩니다.' : '유튜브에서 [공유] → [링크 복사]를 누른 뒤 여기에 붙여 넣으세요.');
  $('#youtube-link').value = cur.link;
  $('#title-field').hidden = !media;
  $('#title').value = cur.title;
  $('#pick-media').textContent = media ? '다른 음악 파일로 바꾸기' : '내 음악 파일에서 고르기';
  showStatus(youtubeState, media ? '✓ 음악을 가져왔습니다.' : '', media ? 'good' : '');
  setYoutubeBusy(false);
}

function setYoutubeBusy(busy) {
  for (const id of ['#get-youtube', '#youtube-link', '#pick-media']) $(id).disabled = busy;
  $('#cancel-youtube').hidden = !busy;
  $('#get-youtube').hidden = busy;
  nextButton('곡 저장하고 다음', !busy && Boolean(cur?.media));
}

function abortYoutube() {
  const request = youtubeRequest;
  youtubeRequest = null;
  request?.abort();
}

function setMedia(file, title) {
  cur.media = makeAsset(file, fileType(file, mediaTypes));
  cur.lines = cur.lines.map((line) => ({ ...line, start: null }));
  cur.first = null;
  cur.title ||= title;
  cur.dirty = true;
  renderMusic();
}

on('#youtube-link', 'input', () => { cur.link = $('#youtube-link').value; });
on('#title', 'input', () => {
  cur.title = $('#title').value;
  cur.dirty = true;
});
on('#save-connection', 'click', () => {
  const input = $('#connection-code');
  const connectionState = $('#connection-state');
  if (!parseConnectionCode(input.value.trim())) {
    showStatus(connectionState, '연결 코드가 아닙니다. 파일에 적힌 글자를 처음부터 끝까지 붙여 넣어 주세요.', 'error');
    return;
  }
  try {
    localStorage.setItem(connectionStorageKey, input.value.trim());
  } catch {
    showStatus(connectionState, '이 기기에 연결 코드를 저장할 수 없습니다.', 'error');
    return;
  }
  input.value = '';
  connectDialog.close();
  if (step === 'music') showStatus(youtubeState, '연결했습니다. [가져오기]를 눌러 주세요.', 'good');
  scheduleSync();
});
on('#get-youtube', 'click', async () => {
  if (youtubeRequest) return;
  const connection = savedConnection();
  const link = $('#youtube-link').value.trim();
  if (!isYouTubeLink(link)) {
    showStatus(youtubeState, '유튜브 영상의 공유 링크를 넣어 주세요.', 'error');
    $('#youtube-link').focus();
    return;
  }
  if (!connection) {
    openConnect('유튜브 음악은 맥이 받아 줍니다. 처음 한 번만 연결해 주세요.');
    return;
  }

  const request = new AbortController();
  youtubeRequest = request;
  setYoutubeBusy(true);
  showStatus(youtubeState, '음악을 가져오는 중입니다…');
  try {
    const { file, title } = await downloadBackingTrack(connection, link, request.signal);
    if (youtubeRequest !== request) return;
    youtubeRequest = null;
    setMedia(file, title || '유튜브에서 가져온 곡');
  } catch (error) {
    if (youtubeRequest !== request) return;
    youtubeRequest = null;
    setYoutubeBusy(false);
    showStatus(youtubeState, error.message, 'error');
    if (error.status === 401) openConnect(error.message);
  }
});
on('#cancel-youtube', 'click', () => {
  abortYoutube();
  renderMusic();
  $('#get-youtube').focus();
});
for (const [input, button] of [['#youtube-link', '#get-youtube'], ['#connection-code', '#save-connection']]) {
  on(input, 'keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    $(button).click();
  });
}
on('#pick-media', 'click', () => $('#media').click());
on('#media', 'change', () => {
  const file = $('#media').files[0];
  $('#media').value = '';
  if (!file) return;
  if (!file.size || !fileType(file, mediaTypes)) {
    showStatus(youtubeState, '음악은 MP3 또는 MP4 파일을 골라 주세요.', 'error');
    return;
  }
  setMedia(file, file.name.replace(/\.[^.]+$/, ''));
});

/* 악보에 적힌 줄(written)과, 반복 기호대로 펼친 연주 순서(lines) */
let lastLineId = 0;
const asWritten = (lines) => lines.map(({ pageId, x, y, w, h, count, cells, marks }) => ({
  pageId, x, y, w, h, count, ...cells && { cells }, ...marks && { marks }, id: ++lastLineId,
}));
const perform = (song) => expand(song.written, song.again).map((row) => ({ ...row, start: null }));
const linesState = ({ written, lines, again, tempo, first }) => ({ written, lines, again, tempo, first });

function scoreOf({ written, again }) {
  if (!hasMarks(written)) return null;
  return { lines: written.map(({ id, ...line }) => line), ...again && { again } };
}

// 줄을 고치면 이미 맞춘 시작은 그 줄을 따라간다. 연주 순서가 바뀌면 달라진 곳부터 다시 맞춘다.
function setWritten(song, written, options) {
  moveStarts(song, written, options);
  if (!song.tempo) song.first = song.lines[0]?.start ?? null;
  retime(song);
}

function moveStarts(song, written, { again = song.again, reorder = false } = {}) {
  const old = reorder ? beforeMarks.lines : song.lines;
  Object.assign(song, { written, again });
  const rows = perform(song);
  const same = (a, b) => a?.id === b?.id && a?.played.join() === b?.played.join();
  const keep = (row, { start, end, bars }) => ({ ...row, start, ...end !== undefined && { end }, ...bars && { bars } });
  if (reorder) {
    let n = 0;
    while (n < rows.length && same(rows[n], old[n])) n++;
    song.lines = rows.map((row, i) => (i < n ? keep(row, old[i]) : row));
    if (n && n < Math.max(rows.length, old.length)) delete song.lines[n - 1].end;
    return;
  }
  const left = [...old];
  let last = -1;
  song.lines = rows.map((row) => {
    const at = left.findIndex(({ id, played }) => id === row.id && played[0] === row.played[0]);
    const found = at < 0 ? null : left.splice(at, 1)[0];
    if (!found || found.start === null || found.start <= last) return row;
    last = found.start;
    return keep(row, same(found, row) ? found : { ...found, bars: undefined });
  });
}

// 저장된 마디로 줄을 만든다. 기호가 없던 곡은 악보에 적힌 줄이 곧 연주 순서다.
function layoutLines(song) {
  const known = durationKnown();
  const read = (counts) => linesOf(song.bars, known ? video.duration : Infinity, counts);
  const { score } = song.song;
  song.again = Boolean(score?.again);
  song.tempo = song.song.tempo ?? null;
  if (score) song.written = asWritten(score.lines);
  let rows = score ? perform(song) : [];
  if (!score || rows.reduce((sum, { count }) => sum + count, 0) !== song.bars.length) {
    song.written = asWritten(read().map(({ bars, ...line }) => ({ ...line, cells: bars.map(({ x, y, w, h }) => ({ x, y, w, h })) })));
    rows = perform(song);
  }
  const timed = read(rows.map(({ count }) => count));
  song.lines = rows.map((row, i) => ({ ...row, start: timed[i].start, end: known ? timed[i].end : null, first: timed[i].first, bars: timed[i].bars }));
  song.first = song.lines[0]?.start ?? null;
}

const draftOf = (lines) => ({
  lines: lines.map(({ pageId, x, y, w, h, count, start }) => ({ pageId, x, y, w, h, count, start })),
});

async function saveSong() {
  const title = cur.title.trim();
  if (!title) {
    say('곡 이름을 적어 주세요.', 'error');
    $('#title').focus();
    return;
  }
  if (!cur.dirty) return showStep('lines');
  nextButton('저장하는 중입니다…', false);
  const song = cur;
  const { score: _, tempo: __, ...before } = song.song ?? {};
  const score = scoreOf(song);
  const record = {
    ...before, ...score && { score }, ...song.tempo && { tempo: song.tempo }, id: song.id, title, pageIds: song.pages.map(({ id }) => id), mediaId: song.media.id,
    loop: song.loop, draft: draftOf(song.lines),
  };
  try {
    const assets = [...song.pages, song.media].map(({ id, mime, blob }) => ({ id, mime, blob }));
    await repo.saveSong({ song: record, assets, bars: [] });
    Object.assign(song, { song: record, title, saved: true, dirty: false });
    const item = songs.find(({ song: { id } }) => id === song.id);
    scheduleSync();
    if (item) item.song = record;
    else songs.push({ song: record, ready: false });
    if (cur === song) showStep('lines');
    else renderSongs();
  } catch (error) {
    if (cur !== song) return;
    nextButton('곡 저장하고 다음');
    say(saveFailed(error), 'error');
  }
}

async function saveDraft() {
  if (cur.edit) return;
  try {
    await repo.savePractice(cur.id, [], cur.loop, draftOf(cur.lines), { score: scoreOf(cur), tempo: cur.tempo });
    scheduleSync();
  } catch (error) {
    say(saveFailed(error), 'error');
  }
}

/* ---------- 3 줄 표시 ---------- */
let pageIndex = 0;
let pickedLine = null;
let lastBox;
let perLine = 4;
let marking = false; // 반복 기호를 넣는 중
let beforeMarks = null; // 기호를 잘못 넣었다 빼면 맞춰 둔 시작을 되살린다
let markAt = null; // 기호를 고르는 마디 {line, bar}

function enterLines() {
  mountMedia();
  pageIndex = 0;
  pickedLine = null;
  marking = false;
  lastBox = cur.written.at(-1) ?? { x: 0.05, w: 0.9, h: 0.08 };
  perLine = cur.written.at(-1)?.count ?? 4;
  renderLines();
}

function place(node, { x, y, w, h }) {
  Object.assign(node.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` });
  return node;
}

function renderLines() {
  const { written: lines, pages } = cur;
  const page = pages[pageIndex];
  const last = pageIndex === pages.length - 1;
  const picked = lines[pickedLine];
  describe(picked ? `${pickedLine + 1}번째 줄을 골랐습니다` : cur.edit ? '틀린 줄을 고쳐 주세요' : lines.length ? '다음 줄도 톡 치세요' : '첫 번째 줄을 손가락으로 감싸 주세요',
    picked ? '아래에서 이 줄의 마디 수만 바꿀 수 있습니다. ✕를 누르면 지워집니다.'
      : cur.edit ? '잘못 표시한 줄은 ✕로 지우고, 빠진 줄은 톡 쳐서 넣으세요.'
        : lines.length ? `잘못 표시한 줄은 ✕로 지웁니다.${last ? ' 도돌이표·세뇨·달세뇨·코다는 아래 버튼으로 넣습니다.' : ''}`
          : '악보 한 줄이 프레이즈 하나입니다. 줄의 왼쪽 위에서 오른쪽 아래로 쭉 그으세요.');
  if (marking) describe('기호가 있는 마디를 누르세요', `연주 순서: ${orderText(cur.lines, lines)}`);
  const problem = problemOf(lines);
  say(problem, 'error');
  const paper = $('#paper');
  paper.style.setProperty('--ratio', page.ratio);
  if ($('#paper-image').src !== page.image.src) $('#paper-image').src = page.image.src;
  $('#paper-image').alt = `${pageIndex + 1}번째 악보`;
  $('#boxes').replaceChildren(...lines.flatMap((line, index) => {
    if (line.pageId !== page.id) return [];
    const remove = element('button', { type: 'button', ariaLabel: `${index + 1}번째 줄 지우기` });
    remove.addEventListener('pointerdown', (event) => event.stopPropagation());
    remove.addEventListener('click', () => removeLine(index));
    const cells = cellsOf(line);
    const edges = cells.map((cell) => (cell.x - line.x) / line.w);
    return [place(element('div', { className: index === pickedLine ? 'box picked' : 'box' },
      ...edges.slice(1).map((left) => {
        const edge = element('u');
        edge.style.left = `${left * 100}%`;
        return edge;
      }), element('b', { textContent: index + 1 }), ...marking ? [] : [remove]), line),
    ...cells.flatMap((cell, bar) => markNodes(line, index, cell, bar))];
  }));
  $('#bar-count').hidden = marking;
  $('#open-marks').hidden = marking || !lines.length;
  $('#open-marks').textContent = hasMarks(lines) ? '달세뇨·코다 고치기' : '달세뇨·코다 넣기';
  const kinds = new Set(lines.flatMap(({ marks }) => marks?.map(({ kind }) => kind) ?? []));
  $('#mark-again').hidden = !marking || !kinds.has('repeat') || !(kinds.has('ds') || kinds.has('dc'));
  $('#mark-again').textContent = `돌아간 뒤 도돌이표: ${cur.again ? '다시 반복' : '한 번만'}`;
  $('#pager').hidden = pages.length < 2;
  $('#page-number').textContent = `${pageIndex + 1} / ${pages.length}쪽`;
  $('#page-prev').disabled = pageIndex === 0;
  $('#page-next').disabled = last;
  const count = picked?.count ?? perLine;
  $('#count').textContent = `${picked ? `${pickedLine + 1}번째 줄` : '한 줄'} ${count}마디`;
  $('#count-less').disabled = count <= 1;
  $('#count-more').disabled = count >= 16;
  if (marking) return nextButton(cur.edit ? '완료' : '기호 다 넣음', !problem);
  nextButton(!last && !cur.edit ? '다음 쪽 표시하기' : cur.edit ? '완료' : lines.length ? `${lines.length}줄 표시 완료` : '다음',
    lines.length > 0 && (!problem || (!last && !cur.edit)));
}

function changeLines(lines, options) {
  setWritten(cur, lines, options);
  cur.changed = true;
  renderLines();
  void saveDraft();
}

function removeLine(index) {
  const song = cur;
  const old = linesState(cur);
  pickedLine = null;
  changeLines(old.written.toSpliced(index, 1));
  toast(`${index + 1}번째 줄을 지웠습니다.`, () => {
    if (cur !== song || step !== 'lines') return;
    Object.assign(cur, old);
    renderLines();
    void saveDraft();
  });
}

function changeCount(by) {
  const count = (cur.written[pickedLine]?.count ?? perLine) + by;
  // 줄을 고르지 않았으면 같은 마디 수로 표시한 줄을 함께 바꾼다.
  const lines = cur.written.map((line, index) => {
    if (pickedLine === null ? line.count !== perLine : index !== pickedLine) return line;
    const { cells, ...rest } = line;
    return { ...rest, count, ...rest.marks && { marks: rest.marks.map((mark) => ({ ...mark, bar: Math.min(mark.bar, count - 1) })) } };
  });
  if (pickedLine === null) perLine = count;
  changeLines(lines);
}

function addLine(box) {
  const line = { pageId: cur.pages[pageIndex].id, ...box, count: perLine, id: ++lastLineId };
  if (overlaps(cur.written, line)) return toast('이미 표시한 줄입니다. 다시 그리려면 ✕로 먼저 지우세요.');
  lastBox = box;
  pickedLine = null;
  changeLines(insertLine(cur.written, line, cur.pages.map(({ id }) => id)));
}

on('#count-less', 'click', () => changeCount(-1));
on('#count-more', 'click', () => changeCount(1));
for (const [id, by] of [['#page-prev', -1], ['#page-next', 1]]) {
  on(id, 'click', () => {
    pageIndex += by;
    pickedLine = null;
    renderLines();
  });
}

let drag;
const paper = $('#paper');
const clampPoint = (event) => {
  const rect = paper.getBoundingClientRect();
  const clamp = (value, start, size) => Math.min(start + size, Math.max(start, value));
  return pointAt(clamp(event.clientX, rect.left, rect.width), clamp(event.clientY, rect.top, rect.height), rect);
};
function endDrag() {
  drag?.ghost.remove();
  drag = null;
}
paper.addEventListener('pointerdown', (event) => {
  if (marking || drag || !event.isPrimary || event.button !== 0) return;
  const start = clampPoint(event);
  if (!start) return;
  drag = { id: event.pointerId, start, ghost: element('div', { className: 'box ghost' }) };
  paper.setPointerCapture(event.pointerId);
  $('#boxes').append(place(drag.ghost, boxFrom(start, start)));
});
paper.addEventListener('pointermove', (event) => {
  if (drag?.id === event.pointerId) place(drag.ghost, boxFrom(drag.start, clampPoint(event)));
});
paper.addEventListener('pointerup', (event) => {
  if (drag?.id !== event.pointerId) return;
  const point = clampPoint(event);
  const box = boxFrom(drag.start, point);
  endDrag();
  if (box.w >= 0.1 && box.h >= 0.015) return addLine(box);
  const hit = lineAt(cur.written, cur.pages[pageIndex].id, point);
  if (hit >= 0) {
    pickedLine = pickedLine === hit ? null : hit;
    return renderLines();
  }
  const { x, w, h } = lastBox;
  addLine({ x, w, h, y: Math.max(0, Math.min(1 - h, point.y - h / 2)) });
});
paper.addEventListener('pointercancel', endDrag);
paper.addEventListener('lostpointercapture', endDrag);

/* 반복 기호 */
const bracket = (n) => `<span class="ending">${n}.</span>`;
const icon = (body) => `<svg viewBox="0 0 32 32" aria-hidden="true">${body}</svg>`;
const codaIcon = icon('<ellipse cx="16" cy="16" rx="7" ry="9"/><path d="M16 2v28M4 16h24"/>');
const MARKS = {
  start: ['도돌이표 시작', '여기서부터 반복해요', icon('<path d="M9 4v24" stroke-width="5"/><path d="M16 4v24"/><circle cx="23" cy="12" r="1.5"/><circle cx="23" cy="20" r="1.5"/>')],
  end1: ['1번 괄호', '첫 번째에만 쳐요', bracket(1)],
  end2: ['2번 괄호', '두 번째에는 여기로 와요', bracket(2)],
  end3: ['3번 괄호', '세 번째에는 여기로 와요', bracket(3)],
  segno: ['세뇨', 'D.S.에서 여기로 돌아와요', icon('<path d="M22 9c-1-4-11-5-11 1 0 7 11 5 11 12 0 6-10 5-12 1"/><path d="M26 4 6 28"/><circle cx="7" cy="15" r="1.5"/><circle cx="25" cy="17" r="1.5"/>')],
  coda: ['코다', 'To Coda에서 여기로 건너뛰어요', codaIcon],
  repeat: ['도돌이표 끝', '시작한 곳으로 돌아가요', icon('<path d="M23 4v24" stroke-width="5"/><path d="M16 4v24"/><circle cx="9" cy="12" r="1.5"/><circle cx="9" cy="20" r="1.5"/>')],
  ds: ['D.S. (달세뇨)', '세뇨로 돌아가요. al Coda, al Fine도 이것', '<span>D.S.</span>'],
  dc: ['D.C. (다카포)', '맨 처음으로 돌아가요. al Coda, al Fine도 이것', '<span>D.C.</span>'],
  tocoda: ['To Coda', '돌아온 뒤 여기까지 치고 코다로 가요', `<span>To</span>${codaIcon}`],
  fine: ['Fine (피네)', '돌아온 뒤 여기서 끝나요', '<span>Fine</span>'],
};
const FRONT = ['start', 'end1', 'end2', 'end3', 'segno', 'coda'];
// 한 마디에 함께 있을 수 없는 기호
const RIVALS = [['end1', 'end2', 'end3'], ['ds', 'dc']];
const markIcon = (kind) => element('span', { className: 'mark-icon', innerHTML: MARKS[kind][2] });
const marksAt = (line, bar) => (line.marks ?? []).filter((mark) => mark.bar === bar);

function markNodes(line, index, cell, bar) {
  const marks = marksAt(line, bar);
  const nodes = [true, false].flatMap((front) => {
    const some = marks.filter(({ kind }) => FRONT.includes(kind) === front);
    if (!some.length) return [];
    const node = element('div', { className: front ? 'marks' : 'marks back' }, ...some.map(({ kind, times }) => {
      const item = markIcon(kind);
      if (times > 2) item.append(`×${times}`);
      return item;
    }));
    return [place(node, cell)];
  });
  if (!marking) return nodes;
  const hit = element('button', {
    type: 'button', className: 'cell', ariaLabel: [`${index + 1}번째 줄 ${bar + 1}마디`, ...marks.map(({ kind }) => MARKS[kind][0])].join(', '),
  });
  hit.dataset.cell = `${index}-${bar}`;
  Object.assign(hit.style, { left: `${cell.x * 100}%`, top: `${(cell.y + cell.h / 2) * 100}%`, width: `${cell.w * 100}%`, height: `max(44px, ${cell.h * 100}%)` });
  hit.addEventListener('click', () => openMark(index, bar));
  return [hit, ...nodes];
}

function openMark(line, bar) {
  markAt = { line, bar };
  $('#mark-heading').textContent = `${line + 1}번째 줄 ${bar + 1}마디에 있는 기호`;
  renderMark();
  $('#mark-dialog').showModal();
}

function renderMark() {
  const marks = marksAt(cur.written[markAt.line], markAt.bar);
  for (const [id, front] of [['#marks-front', true], ['#marks-back', false]]) {
    const focused = document.activeElement?.dataset.kind;
    $(id).replaceChildren(...Object.keys(MARKS).filter((kind) => FRONT.includes(kind) === front).map((kind) => {
      const button = element('button', { type: 'button', ariaPressed: String(marks.some((mark) => mark.kind === kind)) },
        markIcon(kind), element('span', {}, element('b', { textContent: MARKS[kind][0] }), element('small', { textContent: MARKS[kind][1] })));
      button.dataset.kind = kind;
      button.addEventListener('click', () => toggleMark(kind));
      return button;
    }));
    if (focused) $(`${id} [data-kind="${focused}"]`)?.focus();
  }
  const repeat = marks.find(({ kind }) => kind === 'repeat');
  $('#mark-times').hidden = !repeat;
  $('#times').textContent = `모두 ${repeat?.times ?? 2}번 연주`;
  $('#times-less').disabled = (repeat?.times ?? 2) <= 2;
  $('#times-more').disabled = (repeat?.times ?? 2) >= 8;
}

function changeMarks(change) {
  const line = cur.written[markAt.line];
  const { marks: _, ...rest } = line;
  const marks = change(line.marks ?? []);
  changeLines(cur.written.with(markAt.line, { ...rest, ...marks.length && { marks } }), { reorder: true });
  renderMark();
}

function toggleMark(kind) {
  const { bar } = markAt;
  const rivals = RIVALS.find((group) => group.includes(kind)) ?? [kind];
  changeMarks((marks) => {
    const others = marks.filter((mark) => mark.bar !== bar || !rivals.includes(mark.kind));
    return marks.some((mark) => mark.bar === bar && mark.kind === kind) ? others : [...others, { bar, kind }];
  });
}

for (const [id, by] of [['#times-less', -1], ['#times-more', 1]]) {
  on(id, 'click', () => changeMarks((marks) => marks.map((mark) => (
    mark.bar === markAt.bar && mark.kind === 'repeat' ? { ...mark, times: (mark.times ?? 2) + by } : mark))));
}
on('#close-mark', 'click', () => $('#mark-dialog').close());
on('#open-marks', 'click', () => {
  marking = true;
  beforeMarks = linesState(cur);
  pickedLine = null;
  void settleToast();
  renderLines();
});
on('#mark-again', 'click', () => changeLines(cur.written, { again: !cur.again, reorder: true }));

// 어떻게 이 줄로 왔는지 알려 주는 말
const VIA = {
  repeat: '도돌이표로 돌아가서', ds: '세뇨로 돌아가서', dc: '처음으로 돌아가서', coda: '코다로 건너뛰어서', ending: '앞 괄호는 건너뛰고',
};

function finishLines() {
  if (marking && !cur.edit) {
    marking = false;
    return renderLines();
  }
  if (!cur.edit && pageIndex < cur.pages.length - 1) {
    pageIndex++;
    pickedLine = null;
    return renderLines();
  }
  if (cur.edit && !cur.changed) return showPractice();
  if (cur.edit && timed()) {
    return complete().then((saved) => { if (saved) showPractice(); });
  }
  showStep('sync');
}

/* ---------- 4 첫 박 맞추기 ---------- */
let beats = 4;
let tuned = []; // 들어 보기에 쓰는, 지금 설정대로 계산한 마디

const timed = () => cur.lines.length > 0 && cur.lines.every(({ start }) => start !== null);

// BPM을 적은 곡은 첫 박에서 모든 줄을 계산한다.
function retime(song) {
  if (song.tempo && song.first !== null) song.lines = timeLines(song.lines, song.first, song.tempo);
}

function enterSync() {
  mountMedia();
  player.setLoop(NO_LOOP);
  beats = cur.tempo?.beats ?? 4;
  $('#bpm').value = cur.tempo?.bpm ?? '';
  renderSync();
}

function crop(line, room) {
  const page = cur.pages.find(({ id }) => id === line.pageId);
  const node = element('div', { className: 'crop' });
  node.style.setProperty('--ratio', (line.w * page.ratio) / line.h);
  if (room) node.style.setProperty('--room', room);
  const image = element('img', { src: page.image.src, alt: '', decoding: 'sync', draggable: false });
  Object.assign(image.style, {
    width: `${100 / line.w}%`, height: `${100 / line.h}%`,
    left: `${(-line.x / line.w) * 100}%`, top: `${(-line.y / line.h) * 100}%`,
  });
  node.append(image);
  return node;
}

function renderSync() {
  const { lines, tempo, first } = cur;
  const ready = durationKnown();
  const done = first !== null && timed();
  const tapping = first === null && player.playing;
  // 줄마다 손으로 맞춘 옛 곡은 BPM 없이도 그대로 쓴다.
  const missing = !tempo && ($('#bpm').value !== '' || $('#bpm').validity.badInput || Boolean(cur.song?.tempo) || !done);
  const late = done && ready ? lateBy(lines, video.duration) : -1;
  if (tapping) describe('첫 박에 한 번만 치세요', '앞부분 반주는 그냥 듣다가, 악보 첫 줄이 시작될 때 치면 됩니다.');
  else if (done) describe('들어 보고 첫 박을 맞추세요', '빨간 막대가 어긋나면 첫 박만 옮기세요. 나머지 줄도 함께 움직입니다.');
  else describe('BPM을 적으세요', first === null ? '그다음 음악을 틀고 첫 박에 한 번만 치면, 나머지 줄은 자동으로 맞춰집니다.' : '나머지 줄은 자동으로 맞춰집니다.');
  const typing = document.activeElement === $('#bpm') && !($('#bpm').valueAsNumber > 300);
  say(missing && !typing && ($('#bpm').value !== '' || $('#bpm').validity.badInput) ? 'BPM은 30에서 300 사이로 적어 주세요.'
    : late >= 0 ? '악보가 음악보다 깁니다. BPM, 한 마디 박 수, 마디 수, 도돌이표를 확인해 주세요.' : '', 'error');

  $('#sync-ready').hidden = tapping;
  $('#sync-tap').hidden = !tapping;
  $('#beats').textContent = `${beats}박`;
  $('#beats-less').disabled = beats <= 1;
  $('#beats-more').disabled = beats >= 16;
  $('#first-row').hidden = $('#sync-first').hidden = !done;
  $('#sync-play').hidden = first !== null && !done;
  $('#sync-play').textContent = !done ? '음악 틀기' : player.playing ? '멈추기' : '들어 보기';
  $('#sync-play').classList.toggle('go', !done);
  $('#sync-play').disabled = !ready || missing;
  $('#sync-redo').hidden = !done || !tempo;
  nextButton(done ? '연습하기' : '', ready && !missing && late < 0);
  if (tapping) $('#sync-next').replaceChildren(crop(lines[0]));
  if (!done) return;
  $('#first').textContent = `${first.toFixed(2)}초`;
  $('#first-less').disabled = first <= 0;
  tuned = ready ? buildBars(lines, video.duration, cur.id, () => '') : [];
  $('#sync-first').replaceChildren();
  updateTuned();
}

// 들어 보는 동안 지금 줄 위로 막대가 지나간다.
function updateTuned() {
  if ($('#sync-first').hidden || !tuned.length) return;
  const { index, x } = headAt(tuned, video.currentTime);
  let row = 0;
  for (let left = index; left >= cur.lines[row].count; row++) left -= cur.lines[row].count;
  const line = cur.lines[row];
  const box = $('#sync-first');
  if (!box.firstChild || box.dataset.row !== String(row)) {
    box.dataset.row = row;
    box.replaceChildren(element('p', { textContent: `${line.via ? `${VIA[line.via]} ` : ''}${line.no}번째 줄` }),
      element('div', { className: 'ln' }, crop(line, '20vh'), element('i', { className: 'head' })));
  }
  const head = box.querySelector('.head');
  head.hidden = x === null;
  if (x !== null) head.style.left = `${((x - line.x) / line.w) * 100}%`;
}

function playSync() {
  if (player.playing) player.pause();
  else {
    void settleToast();
    player.seek(cur.first === null ? 0 : Math.max(0, cur.first - 2));
    void player.play();
  }
  renderSync();
}

function tapFirst() {
  if (cur.first !== null || !player.playing) return;
  cur.first = video.currentTime;
  tune();
  void saveDraft();
}

function tune() {
  cur.changed = true;
  retime(cur);
  renderSync();
}

function changeTempo() {
  const bpm = $('#bpm').valueAsNumber;
  cur.tempo = bpm >= 30 && bpm <= 300 ? { bpm, beats } : null;
  tune();
}

function moveFirst(by) {
  const first = Math.max(0, Math.round((cur.first + by) * 1000) / 1000);
  if (!cur.tempo) cur.lines = shiftLines(cur.lines, first - cur.first);
  cur.first = first;
  tune();
  void saveDraft();
}

async function complete() {
  const song = cur;
  void settleToast();
  player.pause();
  if (!durationKnown()) {
    say('음악을 아직 불러오지 못했습니다. 잠시 후 다시 눌러 주세요.', 'error');
    return false;
  }
  if (lateBy(song.lines, video.duration) >= 0) {
    say('악보가 음악보다 깁니다. 마디 수와 도돌이표를 확인해 주세요. BPM은 고치기의 [첫 박·BPM]에 있습니다.', 'error');
    return false;
  }
  const bars = buildBars(song.lines, video.duration, song.id, () => crypto.randomUUID());
  const loop = { ...song.loop, a: null, b: null, prepSec: 0 };
  let saved = false;
  try {
    const score = scoreOf(song);
    const { tempo } = song;
    await repo.savePractice(song.id, bars, loop, null, { score, tempo });
    scheduleSync();
    const { score: _, tempo: __, draft, ...before } = song.song;
    Object.assign(song, { song: { ...before, ...score && { score }, ...tempo && { tempo } }, bars, loop, edit: true, changed: false });
    songs.find((item) => item.song.id === song.id).ready = true;
    if (cur === song) layoutLines(song);
    saved = true;
  } catch (error) {
    if (cur === song) say(saveFailed(error), 'error');
  }
  return saved && cur === song;
}

async function finishSync() {
  if ((cur.bars.length && !cur.changed) || await complete()) showPractice();
}

on('#sync-play', 'click', playSync);
on('#pad', 'pointerdown', (event) => {
  event.preventDefault();
  if (event.isPrimary) tapFirst();
});
on('#pad', 'click', (event) => { if (event.detail === 0) tapFirst(); });
on('#bpm', 'input', changeTempo);
on('#bpm', 'blur', () => {
  if (step !== 'sync') return;
  renderSync();
  void saveDraft();
});
on('#bpm', 'keydown', (event) => { if (event.key === 'Enter') $('#bpm').blur(); });
for (const [id, by] of [['#beats-less', -1], ['#beats-more', 1]]) {
  on(id, 'click', () => {
    beats += by;
    changeTempo();
    void saveDraft();
  });
}
for (const [id, by] of [['#first-less', -0.05], ['#first-more', 0.05]]) on(id, 'click', () => moveFirst(by));
on('#sync-redo', 'click', () => {
  player.pause();
  cur.first = null;
  cur.changed = true;
  cur.lines = cur.lines.map(({ bars, end, ...line }) => ({ ...line, start: null }));
  void saveDraft();
  playSync();
});

/* ---------- 고치기 ---------- */
function startEdit(fix) {
  $('#fix-dialog').close();
  player.pause();
  picking = null;
  cur.edit = true;
  cur.changed = false;
  layoutLines(cur);
  if (fix === 'sync') return showStep('sync');
  showStep('lines');
  if (fix === 'marks') $('#open-marks').click();
}

function cancelEdit() {
  const { changed } = cur;
  const old = linesState(cur);
  const song = cur;
  const from = step;
  player.pause();
  showPractice();
  if (!changed) return;
  toast('고치던 것은 저장하지 않았습니다.', () => {
    if (cur !== song) return;
    player.pause();
    Object.assign(cur, old, { changed, edit: true });
    showStep(from);
  });
}

on('#open-fix', 'click', () => {
  player.pause();
  $('#fix-dialog').showModal();
});
on('#close-fix', 'click', () => $('#fix-dialog').close());
on('#fix-lines', 'click', () => startEdit('lines'));
on('#fix-marks', 'click', () => startEdit('marks'));
on('#fix-sync', 'click', () => startEdit('sync'));

/* ---------- 연습 ---------- */
let picking = null; // 반복할 마디를 고르는 중이면 {first, last}
let shown = null;
const sheet = $('#sheet');

const hasLoop = () => {
  const { a, b } = cur.loop;
  return a !== null && b !== null && a < b;
};
const loopRange = () => picking ? (picking.first === null ? null : picking)
  : hasLoop() ? barsForRange(cur.bars, cur.loop.a, cur.loop.b, video.duration) : null;

function showPractice() {
  void settleToast();
  step = null;
  cur.edit = false;
  picking = null;
  $('#practice-title').textContent = cur.title;
  showScreen('practice');
  player.setLoop({ ...cur.loop, prepSec: 0 });
  player.seek(hasLoop() ? cur.loop.a : 0);
  layoutPractice();
  updateControls();
  updateTime();
  $('#practice-title').focus();
}

function layoutPractice() {
  layoutLines(cur);
  shown = null;
}

const lineOfBar = (index) => cur.lines.findLastIndex(({ first }) => first <= index);
const barAt = (time) => cur.bars.findLastIndex(({ start }) => start <= time + 1e-6);

// 지금 치는 마디와 막대의 가로 자리. 치는 마디가 없으면 x는 null이다.
function headAt(bars, time) {
  const index = Math.max(0, bars.findLastIndex(({ start }) => start <= time + 1e-6));
  const bar = bars[index];
  const end = durationKnown() ? endSec(bars, index, video.duration) : 0;
  const active = time >= bar.start - 1e-6 && time < end;
  return { index, x: active ? bar.x + (bar.w * (time - bar.start)) / (end - bar.start) : null };
}

const onPaper = () => cur.loop.view === 'page';

// 노래방 보기에서 맨 위에 둘 줄, 악보 보기에서 펼칠 쪽
function topOf(index) {
  if (onPaper()) return cur.pages.findIndex(({ id }) => id === cur.bars[index].pageId);
  if (hasLoop() && !picking) {
    // 두 줄 안에서 반복하면 처음으로 돌아가도 악보가 움직이지 않는다.
    const first = Math.max(0, lineOfBar(barAt(cur.loop.a)));
    if (lineOfBar(barAt(cur.loop.b - 1e-3)) - first <= 1) return first;
  }
  return lineOfBar(index);
}

function hitBar(bar, box, num, index) {
  const hit = element('button', { type: 'button', className: 'hit-bar', ariaLabel: `${num}번 마디` });
  Object.assign(hit.dataset, { bar: index, num });
  Object.assign(hit.style, {
    left: `${((bar.x - box.x) / box.w) * 100}%`, width: `${(bar.w / box.w) * 100}%`,
    top: `${((bar.y - box.y) / box.h) * 100}%`, height: `${(bar.h / box.h) * 100}%`,
  });
  return hit;
}

const barNumbers = () => cur.lines.flatMap(({ nums }) => nums);

function drawSheet(first) {
  const moved = shown !== null && first === shown + 1 && player.playing;
  shown = first;
  const { lines, bars, pages } = cur;
  const style = getComputedStyle(sheet);
  const width = sheet.clientWidth - parseFloat(style.paddingLeft) * 2;
  const height = sheet.clientHeight - parseFloat(style.paddingTop) * 2;
  sheet.classList.toggle('whole', onPaper());
  if (onPaper()) {
    const page = pages[first];
    const box = element('div', { className: 'page' }, element('img', { src: page.image.src, alt: '', decoding: 'sync', draggable: false }));
    box.style.width = `${Math.min(width, height * page.ratio)}px`;
    box.style.aspectRatio = page.ratio;
    // 여러 번 치는 마디도 악보에는 한 번만 있다.
    const nums = barNumbers();
    for (const [i, bar] of bars.entries()) {
      if (bar.pageId === page.id && nums.indexOf(nums[i]) === i) box.append(hitBar(bar, { x: 0, y: 0, w: 1, h: 1 }, nums[i], i));
    }
    box.append(element('i', { className: 'head', hidden: true }));
    sheet.replaceChildren(box);
    return markLoop();
  }
  const widest = Math.max(...lines.map(({ w }) => w));
  // 악보마다 줄 길이가 달라도 음표 크기는 같게 보이도록 폭을 맞춘다.
  const { count, scale } = fitRows(lines.map((line) => line.h / widest / pages.find(({ id }) => id === line.pageId).ratio), width, height);
  sheet.style.gridTemplateRows = `repeat(${count}, minmax(0, 1fr))`;
  sheet.replaceChildren(...lines.slice(first, first + count).map((line, i) => {
    const box = element('div', { className: i > 1 ? 'ln later' : 'ln' }, crop(line),
      ...line.bars.map((bar, k) => hitBar({ ...bar, y: line.y, h: line.h }, line, line.nums[k], line.first + k)));
    box.style.width = `${(line.w / widest) * scale}px`;
    box.dataset.line = first + i;
    if (line.via && line.via !== 'ending') box.append(element('span', { className: 'via', textContent: `↪ ${VIA[line.via]}` }));
    box.append(element('i', { className: 'head', hidden: true }));
    return box;
  }));
  if (moved && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const node of sheet.children) {
      node.animate([{ transform: `translateY(${height / count}px)` }, { transform: 'none' }], { duration: 280, easing: 'ease-out' });
    }
  }
  markLoop();
}

function markLoop() {
  const range = loopRange();
  const inside = new Set(range ? barNumbers().slice(range.first, range.last + 1) : []);
  sheet.classList.toggle('pick', Boolean(picking));
  for (const hit of sheet.querySelectorAll('.hit-bar')) {
    const index = Number(hit.dataset.bar);
    // 악보 보기는 고를 때만 칠하고, 연습할 때는 악보와 막대만 보인다.
    hit.classList.toggle('in', onPaper() ? Boolean(picking) && inside.has(Number(hit.dataset.num))
      : Boolean(range) && index >= range.first && index <= range.last);
  }
}

function updateTime() {
  const time = video.currentTime;
  const { bars, lines } = cur;
  const { index, x } = headAt(bars, time);
  const top = topOf(index);
  if (top !== shown) drawSheet(top);
  $('#scrub').value = time;
  if (onPaper()) {
    const head = sheet.querySelector('.head');
    head.hidden = x === null;
    const { y, h } = bars[index];
    Object.assign(head.style, { left: `${x * 100}%`, top: `${y * 100}%`, height: `${h * 100}%` });
    return;
  }
  const now = x === null ? -1 : lineOfBar(index);
  for (const node of sheet.querySelectorAll('[data-line]')) {
    const active = Number(node.dataset.line) === now;
    node.classList.toggle('now', active);
    node.lastElementChild.hidden = !active;
    if (active) node.lastElementChild.style.left = `${((x - lines[now].x) / lines[now].w) * 100}%`;
  }
}

function updateControls() {
  const ready = durationKnown();
  const { rate } = cur.loop;
  $('#scrub').max = ready ? video.duration : 0;
  $('#scrub').disabled = $('#play-toggle').disabled = $('#loop-toggle').disabled = $('#open-fix').disabled = !ready;
  $('#play-toggle').textContent = player.playing ? '멈추기' : '재생';
  $('#speed').textContent = `빠르기 ${Math.round(rate * 100)}%`;
  $('#slower').disabled = rate <= 0.5;
  $('#faster').disabled = rate >= 1;
  const loop = $('#loop-toggle');
  loop.textContent = picking ? '선택 완료' : hasLoop() ? '반복 끄기' : '마디 반복';
  loop.classList.toggle('sel', Boolean(picking) || hasLoop());
  const range = ready ? loopRange() : null;
  for (const [id, on] of [['#view-song', !onPaper()], ['#view-page', onPaper()]]) $(id).ariaPressed = on;
  const nums = range ? barNumbers().slice(range.first, range.last + 1) : [];
  const joined = nums.every((num, i) => !i || num === nums[i - 1] + 1);
  const name = range && (nums.length === 1 ? `${nums[0]}번 마디` : joined ? `${nums[0]}–${nums.at(-1)}번 마디` : `${nums[0]}번에서 ${nums.at(-1)}번 마디까지`);
  $('#tip').textContent = picking
    ? name ? `${name}를 골랐습니다. 더 넓히려면 다른 마디를 누르세요.` : '반복할 마디를 악보에서 누르세요.'
    : name ? `${name} 반복 중` : hasLoop() ? `${cur.loop.a.toFixed(1)}–${cur.loop.b.toFixed(1)}초 반복 중` : '';
}

async function setLoop(changes) {
  const song = cur;
  song.loop = { ...song.loop, prepSec: 0, ...changes };
  player.setLoop(song.loop);
  shown = null;
  updateControls();
  updateTime();
  try {
    await repo.savePractice(song.id, song.bars, song.loop);
    scheduleSync();
  } catch (error) {
    toast(saveFailed(error));
  }
}

function seek(time) {
  if (hasLoop() && (time < cur.loop.a || time >= cur.loop.b)) void setLoop({ a: null, b: null });
  player.seek(time);
}

function finishPicking() {
  const { first, last } = picking;
  picking = null;
  if (first === null) {
    updateControls();
    markLoop();
    return;
  }
  const a = cur.bars[first].start;
  void setLoop({ a, b: endSec(cur.bars, last, video.duration) });
  player.seek(a);
}

on('#back-to-songs', 'click', () => goHome().held.release());
on('#play-toggle', 'click', () => {
  if (player.playing) player.pause();
  else {
    if (picking) finishPicking();
    void player.play();
  }
  updateControls();
});
on('#scrub', 'input', () => seek($('#scrub').valueAsNumber));
for (const [id, by] of [['#slower', -1], ['#faster', 1]]) {
  on(id, 'click', () => setLoop({ rate: Math.min(1, Math.max(0.5, Math.round(cur.loop.rate * 10 + by) / 10)) }));
}
for (const [id, view] of [['#view-song', 'song'], ['#view-page', 'page']]) {
  on(id, 'click', () => { if (onPaper() !== (view === 'page')) void setLoop({ view }); });
}
on('#loop-toggle', 'click', () => {
  if (picking) return finishPicking();
  if (hasLoop()) return setLoop({ a: null, b: null });
  player.pause();
  picking = { first: null, last: null };
  updateControls();
  markLoop();
});
// 도돌이표로 여러 번 치는 마디는 지금(또는 먼저 고른 마디)에서 가장 가까운 차례를 고른다.
function nearestBar(num) {
  const from = picking?.first ?? Math.max(0, barAt(video.currentTime));
  return barNumbers().reduce((best, other, i) => (other === num && (best < 0 || Math.abs(i - from) < Math.abs(best - from)) ? i : best), -1);
}
sheet.addEventListener('click', (event) => {
  const hit = event.target.closest('.hit-bar');
  if (!hit) return;
  const index = onPaper() ? nearestBar(Number(hit.dataset.num)) : Number(hit.dataset.bar);
  if (!picking) return seek(cur.bars[index].start);
  const { first, last } = picking;
  picking = first === null || (index >= first && index <= last) ? { first: index, last: index }
    : { first: Math.min(first, index), last: Math.max(last, index) };
  updateControls();
  markLoop();
});
if (globalThis.ResizeObserver) {
  new ResizeObserver(() => {
    if (!cur || $('#practice').hidden) return;
    shown = null;
    updateTime();
  }).observe(sheet);
}

/* ---------- 백업·복원 ---------- */
const backupDialog = $('#backup-dialog');
const backupState = $('#backup-state');
let backupFile;

function setBackupBusy(busy) {
  $('#backup-fields').disabled = $('#close-backup').disabled = busy;
}

on('#open-backup', 'click', async () => {
  await settleToast();
  showStatus(backupState);
  backupDialog.showModal();
});
on('#close-backup', 'click', () => backupDialog.close());
backupDialog.addEventListener('cancel', (event) => {
  if ($('#close-backup').disabled) event.preventDefault();
});
on('#pick-restore', 'click', () => $('#restore-file').click());

on('#prepare-backup', 'click', async () => {
  setBackupBusy(true);
  $('#share-backup').hidden = true;
  backupFile = null;
  showStatus(backupState, '백업을 만드는 중입니다.');
  try {
    const bundles = [];
    for (const { id } of await repo.list()) bundles.push(await repo.load(id));
    const blob = pack(bundles);
    backupFile = new File([blob], '드럼-연습-백업.drum', { type: blob.type });
    $('#share-backup').hidden = false;
    showStatus(backupState, `곡 ${bundles.length}개를 담았습니다. [백업 파일 저장하기]를 눌러 주세요.`);
  } catch {
    showStatus(backupState, '백업을 만들지 못했습니다. 다시 시도해 주세요.', 'error');
  } finally {
    setBackupBusy(false);
  }
});

on('#share-backup', 'click', async () => {
  if (!backupFile) return;
  setBackupBusy(true);
  try {
    const data = { files: [backupFile] };
    try {
      if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
        await navigator.share(data);
        showStatus(backupState, '백업 파일을 내보냈습니다.', 'good');
        return;
      }
    } catch (error) {
      if (error.name === 'AbortError') return;
    }

    const url = URL.createObjectURL(backupFile);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    const link = element('a', { href: url, download: backupFile.name, hidden: true });
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
    showStatus(backupState, '백업 파일 내려받기를 시작했습니다.');
  } catch {
    showStatus(backupState, '백업 파일을 저장하지 못했습니다. 다시 시도해 주세요.', 'error');
  } finally {
    setBackupBusy(false);
  }
});

on('#restore-file', 'change', async () => {
  const file = $('#restore-file').files[0];
  $('#restore-file').value = '';
  if (!file) return;

  setBackupBusy(true);
  showStatus(backupState, '백업 파일을 확인하는 중입니다.');
  let bundles;
  try {
    bundles = rekey(await unpack(file), () => crypto.randomUUID());
    await repo.addAll(bundles);
    await loadSongs();
    scheduleSync();
    showStatus(backupState, `곡 ${bundles.length}개를 내 곡에 추가했습니다.`, 'good');
  } catch (error) {
    const message = !bundles ? '백업 파일이 손상되었거나 지원하지 않는 형식입니다.'
      : error.name === 'QuotaExceededError' ? quotaMessage : '백업을 되살리지 못했습니다. 다시 시도해 주세요.';
    showStatus(backupState, message, 'error');
  } finally {
    setBackupBusy(false);
  }
});

/* ---------- 시작 ---------- */
const worker = globalThis.navigator?.serviceWorker;
let outdated = false;
// 새 버전이 준비되면 곡을 열어 두지 않았을 때 바로 바꾼다.
function applyUpdate() {
  if (outdated && !cur && !opening && !settle && !syncing && !document.querySelector('dialog[open]')) location.reload();
}
if (worker?.controller) {
  worker.addEventListener('controllerchange', () => {
    outdated = true;
    applyUpdate();
  });
}
worker?.register('./sw.js').catch(() => {
  showStatus($('#offline-state'), '오프라인 준비를 시작하지 못했습니다. 인터넷에 연결한 뒤 앱을 다시 열어 주세요.', 'warning');
});

if (globalThis.matchMedia?.('(display-mode: standalone)').matches || globalThis.navigator?.standalone) {
  $('#install-hint').hidden = true;
  Promise.resolve()
    .then(() => navigator.storage?.persist?.())
    .catch(() => false)
    .then((persistent) => {
      if (!persistent && !savedConnection()) showStatus($('#storage-state'), '이 기기가 곡을 지울 수도 있습니다. 가끔 백업을 만들어 두세요.', 'warning');
    });
}

try {
  repo = await openRepo();
  readSyncState();
  await loadSongs();
  $('#new-song').disabled = $('#open-backup').disabled = $('#open-connect').disabled = false;
  scheduleSync();
  addEventListener('online', scheduleSync);
  document.addEventListener('visibilitychange', () => { 
    if (document.hidden) return;
    scheduleSync();
    applyUpdate();
    // 홈 화면 앱은 닫지 않고 되살아나는 일이 많아 새 버전을 직접 묻는다.
    void worker?.getRegistration().then((registration) => registration?.update()).catch(() => {});
  });
  setInterval(() => {
    if (document.hidden) return;
    applyUpdate();
    void syncNow();
  }, 30_000);
} catch (error) {
  showStatus($('#library-state'), error.name === 'QuotaExceededError'
    ? quotaMessage : '이 기기에서 곡 저장소를 열 수 없습니다.', 'error');
}
