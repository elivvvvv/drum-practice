import { cancelDrill, cancelJob, drillSound, linesFromScore, runJob } from './autofill.js';
import { pack, rekey, unpack } from './backup.js';
import { follow, steadyBpm } from './beat.js';
import { applyChartFix, chartInkHistory, comparePrintedSheets, finishPrintedSheet, printedSheet, readSheetBatch, reflowChart, renderChartPages, renderSheetPages, replaceChartPages, replaceSheetPages, samePrintedNote, sheetBatches, sheetBundle, sheetIssues, sheetPageImages, sheetScore, undoChartFix, usePrintedReading } from './chart.js';
import { MissingSourceError, openRepo } from './db.js';
import { barTicks, beatsOf, beatTicks, confirmBars, cuesIn, drillBundle, dropBar, HATS, LEAD, readDrills, removeNote, replaceBarNotes, reviewBars, setNote, splitBeat, toggleCue, undoDrillEdit } from './drill.js';
import { drawDrill, layoutDrill, noteAt, pieces, PRINTED_DURATIONS, printedTies, scoreBarAt, S } from './drill-score.js';
import { classifyStroke, pencilInstrument, pencilPosition, rubbedHeads } from './pencil.js';
import { pencilMenu } from './pie.js';
import { RATE, renderDrill, wavOf } from './drill-sound.js';
import { PRESETS } from './drill-presets.js';
import { addLog, dayKey, exerciseSide, logDays, logLine, passName, swipeRow } from './exercises.js';
import { INK_WIDTH, inkPath, inkPoint, touchesInk } from './ink.js';
import { createLooper } from './loop.js';
import { CLICKS, createMetronome, preload, setBoom } from './metronome.js';
import { audio, audioOutput, awake as soundAwake, heardAt, leadOf, setMasterVolume, wake } from './sound.js';
import { clickTimes, createPlayer, mixVolumes } from './player.js';
import { seekable } from './mp3.js';
import { cropStaff, editScan, lineCrop, scorePageCanvas, staffJpegs } from './scan-ui.js';
import { barRuns, cellsOf, expand, groupsOf, hasMarks, orderText, playedGroups, printedBars, problemOf, redrawRows, repeatPasses } from './repeats.js';
import { boxFrom, defaultLineCount, insertLine, lineAt, MIN_LINE_HEIGHT, MIN_LINE_WIDTH, moveBox, moveLines, overlaps, paperLayout, splitFits, splitLines, paperScroll, pointAt, resizeBox, resizeLines } from './score.js';
import { syncSongs, SyncError } from './sync.js';
import { barForPoint, barPoint, barsForRange, buildBars, countIn, draftOf, endSec, fillBefore, fillStarts, firstFromTap, firstOf, lateBy, linesOf, lowestFirst, lowestNext, measuredBpm, medianBpm, nextUntimedLine, originalBpm, pageForTime, rateForSpeed, requiredCountIn, saveDetectedFirst, shiftLines, splitBox, stepTen, timeLines, validFirst, weakBars, weakSections } from './timing.js';
import { ANALYSIS_FPS, analyzeAudio, createWaveform } from './waveform.js';
import { downloadBackingTrack, isDrillLink, isYouTubeLink, parseConnectionCode, searchYoutube } from './youtube.js';

const $ = (selector) => document.querySelector(selector);
const on = (selector, type, listener) => $(selector).addEventListener(type, listener);
let video = $('#video');
const quotaMessage = '이 기기의 저장 공간이 부족합니다.';
const saveFailed = (error) => error.name === 'QuotaExceededError' ? quotaMessage : '저장하지 못했습니다. 다시 시도해 주세요.';
const STEPS = ['pages', 'music', 'lines', 'sync'];
const NO_LOOP = { a: null, b: null, rate: 1, prepSec: 0 };

document.addEventListener('gesturestart', (event) => event.preventDefault(), { passive: false });

// 닫아도 되는지 창에 묻는다. 백업 중에는 막힌다.
const mayClose = (dialog) => dialog.dispatchEvent(new Event('cancel', { cancelable: true }));

/* 아래에서 올라오는 창: 머리줄을 끌어내리거나 ✕, 바깥, Esc로 닫는다. */
const LEAVE = 200; // style.css의 .ask.leaving과 같은 시간(ms)
function bindAsk(dialog, backdrop) {
  const head = dialog.querySelector('.ask-head');
  let pull = null; // 끌고 있는 손가락
  let leaving = null; // 내려가는 중이면 닫을 타이머
  const offset = () => new DOMMatrix(getComputedStyle(dialog).transform).m42;
  const move = (y, dim = 1) => {
    dialog.style.transform = y ? `translateY(${y}px)` : '';
    dialog.style.setProperty('--dim', dim);
    backdrop?.style.setProperty('--dim', dim);
  };
  const release = () => {
    pull = null;
    dialog.classList.remove('held');
  };
  const back = () => {
    release();
    move(0);
  };
  const dismiss = () => {
    if (leaving) return;
    if (!mayClose(dialog)) return back();
    if (reducedMotion?.matches) return dialog.close();
    release();
    dialog.classList.add('leaving');
    move(offset() + innerHeight - dialog.getBoundingClientRect().top, 0);
    leaving = setTimeout(() => dialog.close(), LEAVE);
  };
  dialog.addEventListener('close', () => {
    clearTimeout(leaving);
    leaving = null;
    dialog.classList.remove('leaving');
    back();
  });
  // Esc. 파일 고르기를 취소한 cancel도 여기까지 올라오므로 창의 것만 받는다.
  dialog.addEventListener('cancel', (event) => {
    if (!event.isTrusted || event.target !== dialog) return;
    event.preventDefault();
    dismiss();
  });
  head.querySelector('button').addEventListener('click', dismiss);
  if (backdrop) {
    backdrop.addEventListener('click', dismiss);
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !dialog.open || document.querySelector('dialog:modal')) return;
      event.preventDefault();
      dismiss();
    });
  }
  head.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button || leaving || event.target.closest('button, label')) return;
    const y = offset(); // 움직이는 중에 잡으면 그 자리에서 잇는다.
    const room = innerHeight - dialog.getBoundingClientRect().top + y;
    pull = { id: event.pointerId, from: event.clientY - y, y, room, seen: [event] };
    dialog.classList.add('held');
    move(y);
    head.setPointerCapture(event.pointerId);
  });
  head.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pull?.id) return;
    const y = event.clientY - pull.from;
    pull.y = y > 0 ? y : Math.max(-12, y / 6);
    pull.seen = [...pull.seen.filter(({ timeStamp }) => event.timeStamp - timeStamp < 100), event];
    move(pull.y, 1 - Math.max(0, y) / pull.room);
  });
  head.addEventListener('pointerup', (event) => {
    if (event.pointerId !== pull?.id) return;
    // 떼기 앞 0.1초의 빠르기로 0.2초 더 갔을 자리를 본다. 멈췄다 떼면 지금 자리다.
    const { clientY, timeStamp } = pull.seen.find(({ timeStamp }) => event.timeStamp - timeStamp < 100) ?? event;
    const speed = (event.clientY - clientY) / Math.max(1, event.timeStamp - timeStamp);
    if (pull.y > 8 && pull.y + speed * 200 > Math.min(160, dialog.offsetHeight / 3)) dismiss();
    else back();
  });
  head.addEventListener('pointercancel', (event) => { if (event.pointerId === pull?.id) back(); });
  return dismiss;
}

for (const dialog of document.querySelectorAll('dialog')) {
  if (dialog.id === 'compare-read-dialog') continue;
  const backdrop = dialog.id === 'click-dialog' ? $('#click-backdrop') : null;
  const dismiss = dialog.matches('.ask') ? bindAsk(dialog, backdrop) : () => { if (mayClose(dialog)) dialog.close(); };
  const outside = ({ clientX, clientY }) => {
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return clientX < left || clientX >= right || clientY < top || clientY >= bottom;
  };
  let startedOutside = false;
  dialog.addEventListener('pointerdown', (event) => {
    if (event.isPrimary) startedOutside = event.button === 0 && outside(event);
  }, true);
  dialog.addEventListener('pointercancel', (event) => {
    if (event.isPrimary) startedOutside = false;
  });
  dialog.addEventListener('click', (event) => {
    const close = startedOutside && event.detail > 0 && outside(event);
    startedOutside = false;
    if (!close || !dialog.open) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  });
}

let repo;
let songs = []; // { song, ready }
let cur; // 지금 열어 둔 곡
let step;
let player;
let mounted;
let medley = null;
let medleyLoad = null; // 마지막으로 요청한 곡 열기
let medleyResume = false; // 악보와 음원 길이를 기다리는 동안의 재생 의도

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

function readLocal(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch { /* 처음이면 기본값을 쓴다. */ }
}

function saveLocal(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* 이번에만 쓴다. */ }
}

const masterKey = 'drum-practice.master-volume';
const master = $('#master-volume');
function applyMaster() {
  const value = master.valueAsNumber;
  setMasterVolume(value / 100);
  master.ariaValueText = value ? `${value}%` : '소리 없음';
}
const savedMaster = readLocal(masterKey);
if (Number.isInteger(savedMaster) && savedMaster >= 0 && savedMaster <= 100) master.value = savedMaster;
applyMaster();
master.addEventListener('input', applyMaster);
master.addEventListener('change', () => {
  saveLocal(masterKey, master.valueAsNumber);
  player?.updateOutput();
  refresh();
});

const bestKey = 'drum-practice.best';
const best = Object.create(null);
const savedBest = readLocal(bestKey);
if (savedBest && typeof savedBest === 'object' && !Array.isArray(savedBest)) {
  for (const [id, entry] of Object.entries(savedBest)) {
    const { whole, loop } = entry ?? {};
    if (Number.isInteger(whole) && whole > 0 || Number.isInteger(loop) && loop > 0) {
      best[id] = { whole: Number.isInteger(whole) && whole > 0 ? whole : undefined, loop: Number.isInteger(loop) && loop > 0 ? loop : undefined };
    }
  }
}

function bestText(id) {
  const { whole, loop } = best[id] ?? {};
  return [whole && `전곡 ${whole}%`, loop && `반복 ${loop}%`].filter(Boolean).join(' · ');
}

function forgetBest(id) {
  if (!Object.hasOwn(best, id)) return;
  delete best[id];
  saveLocal(bestKey, best);
}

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
function toast(message, undo, commit, label = '되돌리기', duration = undo ? 8000 : 4000) {
  void settleToast();
  const button = $('#toast button');
  $('#toast span').textContent = message;
  button.hidden = !undo;
  button.textContent = label;
  button.onclick = () => {
    settle = null;
    settleToast();
    undo();
  };
  settle = commit;
  $('#toast').hidden = false;
  toastTimer = setTimeout(settleToast, duration);
}

/* ---------- 곡 목록 ---------- */
const hubTabs = ['home', 'drills', 'records'];
let hubTab = 'home';
let clickHistoryBack = false;

function markTab(id) {
  for (const button of document.querySelectorAll('#bottom-nav button')) {
    if (button.dataset.tab === id) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}

function showScreen(id) {
  if (id !== 'practice') closeBarMenu();
  fillJob = null;
  speedEdit = grip = null;
  waveform?.hide();
  const wasDrills = !$('#drills').hidden;
  for (const name of [...hubTabs, 'step', 'practice']) $(`#${name}`).hidden = name !== id;
  $('#bottom-nav').hidden = !hubTabs.includes(id);
  if (wasDrills && id !== 'drills') {
    stopPreview();
    leavePreset();
  }
  if (id !== 'practice') $('#practice').classList.remove('playing-full');
  video.hidden = !cur?.media?.mime.startsWith('video/') || !(id === 'practice' || (id === 'step' && step === 'sync'));
}

function showHub(id) {
  hubTab = id;
  showScreen(id);
  markTab(id);
  if (id === 'drills') {
    discardAsked = false;
    paintDrill();
    resumeDrill();
  }
  $(`#${id} h1`).focus({ preventScroll: true });
}

function selectHub(id) {
  if (opening || cur || medley || document.querySelector('dialog:modal')) return;
  if (clickDialog.open) {
    if (hubTab !== id) history.replaceState({ drumTab: id }, '');
    closeHubClick();
    if (hubTab !== id) showHub(id);
    return;
  }
  if (hubTab === id) return;
  history.pushState({ drumTab: id }, '');
  showHub(id);
}

on('#open-songs', 'click', () => selectHub('home'));
on('#open-drill', 'click', () => selectHub('drills'));
on('#open-records', 'click', () => {
  renderRecords();
  selectHub('records');
});
globalThis.addEventListener?.('popstate', ({ state }) => {
  const closingClick = clickHistoryBack;
  clickHistoryBack = false;
  if (opening || (medley && !cur)) return;
  if (cur) {
    if (!document.querySelector('dialog[open]')) {
      $(chartEdit ? '#drill-list-back' : $('#practice').hidden ? '#step-back' : '#back-to-songs').click();
    }
    return;
  }
  const id = state?.drumTab;
  // 닫으면서 요청한 뒤로 가기가 도착하기 전에 다시 열었으면 열린 창을 유지한다.
  if (closingClick && clickDialog.open && id !== 'metronome') {
    history.pushState({ drumTab: 'metronome', under: hubTab }, '');
    return;
  }
  const tab = id === 'metronome' ? state.under : id;
  const next = hubTabs.includes(tab) ? tab : 'home';
  if (clickDialog.open && id !== 'metronome') closeHubClick();
  if (hubTab !== next) showHub(next);
  else markTab(next);
  if (id === 'metronome' && !document.querySelector('dialog[open]')) {
    openClick();
    markTab(id);
  }
});

const exerciseKey = 'drum-practice.exercises';
// starred·hidden은 기본 연습의 이름표, names는 지운 뒤에도 기록에 보일 연습 이름이다.
const exercises = { starred: [], hidden: [], names: {}, side: 'pad', basic: true, ...readLocal(exerciseKey) };
const saveExercises = () => saveLocal(exerciseKey, exercises);

const logKey = 'drum-practice.log';
const logRead = () => {
  const log = readLocal(logKey);
  return Array.isArray(log) ? log : [];
};
const note = (entry, sec, count) => saveLocal(logKey, addLog(logRead(), { day: dayKey(), ...entry }, sec, count));

function renderRecords() {
  const names = new Map([...Object.entries(exercises.names), ...songs.map(({ song }) => [song.id, song.title])]);
  const rows = [...names].flatMap(([id, title]) => {
    const record = bestText(id);
    return record ? [element('li', { className: 'home-row' },
      element('strong', { textContent: title }), element('span', { textContent: record }))] : [];
  });
  $('#record-list').replaceChildren(...rows);
  $('#record-card').hidden = !rows.length;
  const days = logDays(logRead());
  const year = String(new Date().getFullYear());
  $('#log-list').replaceChildren(...days.slice(0, 30).map(([day, items]) => element('section', { className: 'home-card' },
    element('h2', { textContent: `${day.slice(0, 4) === year ? '' : `${day.slice(0, 4)}년 `}${Number(day.slice(5, 7))}월 ${Number(day.slice(8))}일` }),
    element('ul', {}, ...items.map((item) => element('li', {},
      element('b', { textContent: item.name }), element('span', { textContent: logLine(item) })))))));
  $('#records-empty').hidden = Boolean(rows.length || days.length);
}

function renderSongs() {
  const list = $('#song-list');
  // 별표한 곡이 위, 그 안에서는 이름순.
  songs.sort((a, b) => Boolean(b.song.star) - Boolean(a.song.star) || a.song.title.localeCompare(b.song.title, 'ko'));
  for (const { song } of songs) if (exerciseSide(song)) exercises.names[song.id] = song.title;
  saveExercises();
  const own = songs.filter(({ song }) => !exerciseSide(song));
  list.replaceChildren(...own.map((item) => {
    const { song, ready } = item;
    const title = element('div', { className: 'song-name' }, element('b', { textContent: song.title }));
    const record = bestText(song.id);
    if (record) title.append(element('small', { className: 'best', textContent: record }));
    const open = element('button', { type: 'button', className: 'song' },
      title,
      element('span', { className: ready || !song.mediaId ? '' : 'todo', textContent: !song.mediaId ? '악보 보기 ›' : ready ? '연습하기 ›' : '이어서 만들기 ›' }));
    const remove = element('button', { type: 'button', className: 'plain', textContent: '지우기', ariaLabel: `${song.title} 지우기` });
    open.addEventListener('click', () => openSong(item, open));
    remove.addEventListener('click', () => removeSong(item));
    const add = element('button', { type: 'button', className: 'plain', textContent: '음원 넣기' });
    add.addEventListener('click', () => openSong(item, add, true));
    // 연습 목록의 별과 같은 글자를 쓴다.
    const star = element('button', { type: 'button', className: 'plain star', textContent: song.star ? '★' : '☆', ariaPressed: String(Boolean(song.star)), ariaLabel: `${song.title} 별표` });
    star.dataset.id = song.id;
    star.addEventListener('click', () => toggleStar(item));
    return element('li', {}, star, open, ...song.mediaId ? [] : [add], remove);
  }));
  list.hidden = !own.length;
  renderWeakAll();
  renderRecords();
  if (!$('#drills').hidden) renderPracticeLists();
  showStatus($('#library-state'), own.length ? '' : '아직 곡이 없습니다. 악보 사진과 유튜브 링크만 있으면 됩니다.');
}

async function toggleStar(item) {
  const { id } = item.song;
  try {
    item.song = await repo.setStar(id, !item.song.star);
  } catch (error) {
    return showStatus($('#library-state'), error.message, 'error');
  }
  renderSongs();
  // 줄이 옮겨 가도 누른 별을 따라간다.
  $(`#song-list .star[data-id="${id}"]`)?.focus();
  scheduleSync();
}

const weakSongs = () => songs.filter(({ song, ready }) => ready && song.mediaId && song.loop.weak?.length);

function renderWeakAll() {
  const items = weakSongs();
  const button = $('#weak-all');
  button.hidden = !items.length;
  const count = items.reduce((sum, { song }) => sum + song.loop.weak.length, 0);
  button.querySelector('small').textContent = `곡 ${items.length}개 · ${count}마디`;
}

// 되돌릴 수 있는 동안 앱이 꺼져도 지운 것이 되살아나지 않게 남긴다. 다음에 열 때 마저 지운다.
const pendingKey = 'drum-practice.pending-delete';
const pendingDeletes = () => {
  const ids = readLocal(pendingKey);
  return Array.isArray(ids) ? ids : [];
};
const setPending = (id, on) => saveLocal(pendingKey, [...pendingDeletes().filter((item) => item !== id), ...on ? [id] : []]);

async function finishPendingDeletes() {
  for (const id of pendingDeletes()) {
    if (!syncState.removed.includes(id)) syncState.removed.push(id);
    saveSyncState();
    await repo.deleteSong(id);
    setPending(id, false);
  }
}

function removeSong(item) {
  const { id } = item.song;
  const exercise = exerciseSide(item.song);
  songs.splice(songs.indexOf(item), 1);
  deleting = id;
  setPending(id, true);
  renderSongs();
  const restore = () => {
    setPending(id, false);
    if (deleting === id) deleting = null;
    if (!songs.some(({ song }) => song.id === id)) songs.push(item);
    renderSongs();
  };
  toast(`‘${item.song.title}’ ${exercise ? '연습을' : '곡을'} 지웠습니다.`, restore, async () => {
    if (deleting === id) deleting = null;
    syncState.removed.push(id);
    saveSyncState();
    try {
      await repo.deleteSong(id);
      setPending(id, false);
      // 연습을 지워도 기록은 남긴다. 같은 기본 연습은 다시 저장할 수 있다.
      if (exercise) for (const work of Object.values(presetWorks)) work.saved.clear();
      else forgetBest(id);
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
  clickDialog.close();
  medley = medleyLoad = null;
  medleyResume = false;
  abortMusic();
  abortSheetRead();
  abortAi();
  player?.destroy();
  clearDisplay();
  player = mounted = null;
  clickMode = 'music';
  practiceSoundSong = practiceSoundMedia = null;
  mixWhy = '';
  keepAwake();
  const closed = cur;
  cur = step = null;
  syncStart = null;
  picking = null;
  weakOnly = choosing = false;
  weakReturn = null;
  menuLoop = null;
  weakAt = weakRound = sheetPage = 0;
  weakPicked = weakParts = [];
  const back = hubTab === 'drills' ? 'drills' : 'home';
  renderSongs();
  if (hubTab !== back) history.replaceState({ drumTab: back }, '');
  showHub(back);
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
  return { ready, release: () => ready.then(() => release(), () => {}) };
}

async function loadSongs() {
  songsStale = true;
  const list = await repo.list();
  const counts = await repo.countBars(list.map(({ id }) => id));
  if (cur || medley) return;
  const ids = new Set(list.map(({ id }) => id));
  for (const id of Object.keys(best)) if (!ids.has(id) && !Object.hasOwn(exercises.names, id)) forgetBest(id);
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
  if (!connection || player?.playing || medleyResume || clicker?.running || chain) return;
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
        const { failure } = result;
        const message = failure instanceof MissingSourceError ? failure.message : failure.name === 'QuotaExceededError'
          ? quotaMessage : '맞추지 못한 곡이 있습니다. 잠시 뒤 다시 시도합니다.';
        showSync(message, 'error');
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
// 숫자 폭만큼만 차지해 단위가 바로 붙는다.
function fitNum(input) {
  input.style.setProperty('--digits', `${Math.max(1, input.value.length)}ch`);
}

function setNum(input, value) {
  input.value = value;
  fitNum(input);
}

/* 숫자 만지기: 두 번 누르면 원래 값, 끌면 1씩, 버튼은 10단위 */
let grip = null; // 끌거나 꾹 누르는 손. 화면이나 곡이 바뀌면 버린다.
let tapped = null; // 방금 짧게 누른 숫자 { pad, at }
const resetMessage = '처음 값으로 바꿨습니다.';
document.addEventListener('pointerdown', (event) => {
  if (!tapped?.pad.contains(event.target)) tapped = null;
  if (barHold && event.pointerId !== barHold.id) cancelBarHold(true);
  if (event.isPrimary && !event.button && (heldPointer?.released || heldPointer?.id === event.pointerId)) heldPointer = null;
}, true);
// iPad는 막대의 빈 곳을 누르면 손을 뗀 뒤에 input을 낸다.
document.addEventListener('input', ({ target }) => { if (target.type !== 'range') tapped = null; }, true);

function endTyping(pad) {
  if (!pad.contains(document.activeElement)) return;
  document.activeElement.blur();
  getSelection().removeAllRanges(); // 골라진 글자가 남으면 Chrome이 입력칸에 초점을 되돌린다.
}

// iPad는 첫 누름에 글자판이 떠서 dblclick이나 click 수로는 두 번 누른 것을 알 수 없다.
const againMs = 350;
function bindReset(pad, reset, pick = () => {}) {
  const slider = pad.type === 'range';
  const input = slider ? null : pad.tagName === 'INPUT' ? pad : pad.querySelector('input');
  const keys = input?.inputMode;
  let waiting;
  // 글자판이 아래쪽 숫자를 덮어 두 번째 누름을 가로채지 않게, 한 번만 누른 것이 확실해지면 띄운다.
  const showKeys = () => {
    clearTimeout(waiting);
    if (input) input.inputMode = keys;
  };
  let down = null;
  let again = false;
  pad.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary) return;
    again = Boolean(tapped) && !event.button && event.timeStamp - tapped.at < againMs;
    tapped = null;
    down = again || event.button ? null : event;
    if (!again) return;
    event.stopImmediatePropagation(); // 끌기로 이어지지 않게 한다.
    const picked = pick(); // 적던 것을 끝내면 고르던 줄이 바뀔 수 있다.
    endTyping(pad);
    showKeys();
    reset(picked);
  });
  pad.addEventListener('pointermove', ({ clientX, clientY }) => {
    if (down && Math.hypot(clientX - down.clientX, clientY - down.clientY) >= 8) down = null;
  });
  pad.addEventListener('pointerup', ({ timeStamp, pointerType }) => {
    if (down) tapped = { pad, at: timeStamp };
    // 다른 숫자를 적던 중이면 글자판을 그대로 둔다.
    if (down && input && pointerType === 'touch' && !document.activeElement.matches('input')) {
      input.inputMode = 'none';
      clearTimeout(waiting);
      waiting = setTimeout(showKeys, againMs);
    }
    down = null;
  });
  // 되돌린 손가락이 글자판을 다시 띄우지 않게 한다.
  // 막대는 손을 대자마자 그 자리로 가므로 touchstart부터 막는다.
  for (const type of [...slider ? ['touchstart'] : [], 'touchend', 'mousedown', 'click']) {
    pad.addEventListener(type, (event) => { if (again) event.preventDefault(); }, { passive: false });
  }
}

function letGo(done) {
  const { rate } = grip;
  grip = null;
  done(rate);
}

// 숫자를 좌우로 끌면 8px에 1씩. 짧게 누르면 직접 적는다.
function bindDrag(pad, { get, set, done }) {
  let drag = null;
  pad.addEventListener('pointerdown', ({ button, isPrimary, clientX, pointerId }) => {
    if (!isPrimary) return;
    drag = grip = button || pad.contains(document.activeElement) ? null : { x: clientX, from: get(), id: pointerId, moved: false };
    if (drag) pad.setPointerCapture(pointerId); // 마우스를 빨리 끌면 첫 움직임부터 칸 밖이다.
  });
  pad.addEventListener('pointermove', ({ clientX, pointerId }) => {
    if (!drag || grip !== drag || pointerId !== drag.id) return;
    const steps = Math.trunc((clientX - drag.x) / 8);
    if (!drag.moved) {
      if (!steps) return;
      drag.moved = true;
      endTyping(pad);
    }
    set(drag.from + steps);
  });
  for (const type of ['pointerup', 'pointercancel']) {
    pad.addEventListener(type, () => { if (drag && grip === drag) letGo(done); });
  }
  // 끌고 나서 글자판이 뜨지 않게 한다. iPad는 click보다 먼저 오는 mousedown에서 초점을 준다.
  for (const type of ['touchend', 'mousedown', 'click']) {
    pad.addEventListener(type, (event) => { if (drag?.moved) event.preventDefault(); }, { passive: false });
  }
}

// 꾹 누르면 뗄 때까지 되풀이한다. step은 더 바뀔 것이 없으면 false를 준다.
function bindHold(button, pad, step, done) {
  let hold = null;
  let held = false;
  button.addEventListener('pointerdown', (event) => {
    held = false;
    if (event.button || !event.isPrimary) return;
    endTyping(pad); // Safari는 버튼을 눌러도 적던 숫자를 끝내지 않는다.
    if (button.disabled) return; // 적던 값이 끝값이면 버튼이 꺼지고, 손을 뗀 것도 오지 않는다.
    const mine = hold = grip = {};
    const repeat = () => {
      if (grip !== mine) return;
      held = true;
      if (step()) setTimeout(repeat, 150);
    };
    setTimeout(repeat, 400);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    button.addEventListener(type, () => { if (hold && grip === hold) letGo(done); });
  }
  button.addEventListener('contextmenu', (event) => event.preventDefault());
  button.addEventListener('click', ({ detail }) => {
    if (detail && held) return; // 꾹 누른 뒤 뗀 것
    grip = {};
    step();
    letGo(done);
  });
}

// −10, 숫자, +10 한 벌. limits는 [가장 느리게, 버튼이 한 번 멈춰 서는 곳, 가장 빠르게]
function bindDial(prefix, pad, { get, limits, show, done = () => {}, reset }) {
  const move = (value) => {
    if (value === get()) return false;
    show(value);
    return true;
  };
  if (reset) bindReset(pad, reset);
  bindDrag(pad, {
    get, done,
    set(value) {
      const [min, , max] = limits();
      move(Math.min(max, Math.max(min, value)));
    },
  });
  for (const [name, by] of [['slower', -1], ['faster', 1]]) {
    bindHold($(`#${prefix}${name}`), pad, () => {
      const [min, stop, max] = limits();
      grip.top ??= get() < stop ? stop : max; // 꾹 누르는 동안에는 처음 정한 곳을 넘지 않는다.
      return move(stepTen(get(), by, min, grip.top));
    }, done);
  }
}

// 버튼 없는 숫자. 끌 때의 단위와 직접 적을 때의 범위는 따로 정한다.
function bindNumber(id, { get, set, min, max, step = 1, first }) {
  const input = $(id);
  const pad = $(`.num-unit:has(${id})`);
  const apply = (value) => {
    const next = Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : get();
    if (next !== get()) set(next);
    setNum(input, next);
  };
  bindReset(pad, () => apply(first));
  bindDrag(pad, { get: () => get() / step, set: (value) => apply(value * step), done() {} });
  input.addEventListener('input', () => fitNum(input));
  input.addEventListener('change', () => apply(input.valueAsNumber));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) input.blur();
  });
}

// 배속은 바꿀 때마다 저장하고 음악을 다시 늘이므로, 누르는 동안에는 숫자만 바꾸고 손을 떼면 한 번 적용한다.
function bindRate(prefix, pad, { rate, bpm, max, apply }) {
  const shown = (value = rate()) => Math.round(value * (bpm() ?? 100));
  bindDial(prefix, pad, {
    get: () => shown(grip?.rate),
    limits: () => [shown(0.25), shown(1), shown(max)],
    show(value) {
      grip.rate = rateForSpeed(value, bpm());
      renderRate(prefix, rate(), bpm());
    },
    done(next) { if (next !== undefined && shown(next) !== shown()) apply(next); },
  });
  // 오른쪽 "원본 120"을 누르면 원래 빠르기로 간다.
  const original = $(`.speed:has(#${prefix}speed) .original`);
  // 적던 값은 버린다. 누르면서 입력칸을 벗어날 때 적용되지 않게 먼저 지운다.
  original.addEventListener('pointerdown', () => { speedEdit = null; });
  original.addEventListener('click', () => {
    // iPad는 버튼을 눌러도 적던 칸에 초점이 남는다.
    if (document.activeElement.matches('input')) document.activeElement.blur();
    if (rate() !== 1) apply(1);
    renderRate(prefix, rate(), bpm());
  });
}

function openConnect(message = '', tone = '') {
  showStatus($('#connection-state'), message || (savedConnection() ? '이 기기는 연결되어 있습니다.' : ''), tone);
  if (!connectDialog.open) return connectDialog.showModal();
  // 닫히는 중이면 다 닫힌 뒤에 다시 연다.
  connectDialog.addEventListener('close', () => connectDialog.showModal(), { once: true });
  connectDialog.close();
}
on('#open-connect', 'click', () => openConnect());

async function readPage({ id, mime, blob, displayBlob }) {
  const image = new Image();
  image.src = URL.createObjectURL(displayBlob ?? blob.slice(0, blob.size, mime));
  try {
    await image.decode();
  } catch {
    URL.revokeObjectURL(image.src);
    throw new Error('사진을 열 수 없습니다. PNG 또는 JPG 사진을 골라 주세요.');
  }
  return { id, mime, blob, image, ratio: image.naturalWidth / image.naturalHeight };
}

let opening = false;
function closeLoadedSong({ pages, held }) {
  for (const { image } of pages) URL.revokeObjectURL(image.src);
  return held.release();
}

async function loadSong(id) {
  const held = hold(id);
  const pages = [];
  try {
    await held.ready;
    const { song, assets, bars } = await repo.load(id);
    const byId = new Map(assets.filter(Boolean).map((asset) => [asset.id, asset]));
    const media = song.mediaId == null ? null : byId.get(song.mediaId);
    const decoded = await Promise.allSettled((await sheetPageImages(song, byId)).map(readPage));
    for (const page of decoded) if (page.status === 'fulfilled') pages.push(page.value);
    if ((song.mediaId != null && !media) || pages.length !== song.pageIds.length) throw new Error('곡 파일을 열 수 없습니다.');
    if (media) await preparePlayback(media);
    return {
      id, song, title: song.title, pages, media, bars, loop: song.loop,
      written: [], lines: [], again: Boolean(song.score?.again), tempo: song.tempo ?? null, first: null, saved: true, dirty: false, edit: false, link: '', held,
    };
  } catch (error) {
    void closeLoadedSong({ pages, held });
    throw error;
  }
}

async function openSong(item, button, addAudio = false) {
  if (opening || medley) return;
  opening = button.disabled = true;
  void settleToast();
  showStatus($('#library-state'), '악보를 불러오는 중입니다.');
  try {
    cur = await loadSong(item.song.id);
    const { song, bars } = cur;
    if (!bars.length) {
      const starts = song.draft?.lines ?? [];
      cur.written = asWritten(song.score?.lines ?? starts);
      const rows = perform(cur);
      cur.lines = rows.length === starts.length ? rows.map((row, i) => ({ ...row, start: starts[i].start, ...starts[i].nudge && { nudge: starts[i].nudge } })) : rows;
      cur.first = firstOf(starts, cur.tempo);
      cur.manual = !cur.tempo && cur.lines.some(({ start }) => start !== null);
      retime(cur);
      cur.origin = { first: cur.first, tempo: cur.tempo };
    }
    showStatus($('#library-state'));
    mountMedia();
    if (!cur.media || bars.length) {
      showPractice();
      if (addAudio && !cur.media) openAudio();
    } else {
      showStep(song.printed || (!problemOf(cur.written) && cur.lines.length && (cur.first !== null || cur.tempo || cur.manual)) ? 'sync' : 'lines');
    }
  } catch {
    if (cur) void closeLoadedSong(cur);
    cur = null;
    const message = '곡을 열 수 없습니다. 다시 시도해 주세요.';
    if (hubTab === 'drills') toast(message);
    showStatus($('#library-state'), message, 'error');
  } finally {
    opening = button.disabled = false;
  }
}

/* ---------- 음악 ---------- */
const durationKnown = () => Boolean(mounted) && Number.isFinite(video.duration) && video.duration > 0 &&
  !video.error && (!medley || (video.currentSrc === video.src && video.readyState > 0));

// 재생에만 쓰는 음악. 저장·동기화·분석에 섞이지 않게 원본과 따로 둔다.
const playbacks = new WeakMap();
async function preparePlayback(media) {
  const { blob, mime } = media;
  const original = blob.slice(0, blob.size, mime);
  const playback = await seekable(blob, Boolean(video.canPlayType('video/quicktime')));
  playbacks.set(media, playback === blob ? [original] : [playback, original]);
}

function mountMedia() {
  if (!cur.media || mounted === cur.media) return;
  player ??= createPlayer(video, {
    createLooper, createMetronome,
    onMediaChange(next, previous) {
      for (const type of mediaRefresh) {
        previous.removeEventListener(type, refresh);
        next.addEventListener(type, refresh);
      }
      video = next;
    },
    onTime() {
      if (medleyLoad) return;
      if (cur && !$('#practice').hidden) updateTime();
      else if (inSync()) {
        updateTuned();
        waveform?.paint();
      }
    },
    onCount(count) {
      if (medleyLoad || !cur || practice.hidden) return;
      if (count) note(practiceEntry(), 0, 1);
      if (count && practiceRange) {
        saveBest('loop', lapRate);
        lapRate = currentRate();
      }
      if (!weakView()) return;
      weakRound = medley ? count % 4 : count;
      if (count === 4 && medley?.ids.length > 1 && weakAt === weakParts.length - 1) void nextMedley();
      else if (count === 4 && weakParts.length > 1) moveWeak((weakAt + 1) % weakParts.length);
      else updateControls();
    },
    onLead(beat) {
      if (player.playing) delayCue(leadTimers, showLead, beat);
      else clearLead();
    },
    // 반복할수록 빨라지기: 바퀴를 센 바로 뒤에 새 빠르기를 알린다.
    onRate(rate) {
      if (!cur || practice.hidden) return;
      rampRate = rate;
      if (lapRate !== null) lapRate = rate;
      rampDone = rate >= 1;
      updateControls();
    },
    onStart: startRecord,
    onSeek() {
      displayHistory.length = 0;
      wholeRate = lapRate = null;
    },
    onEnd() {
      if (cur && !practice.hidden && !medley && !practiceRange) saveBest('whole', wholeRate);
      if (cur && !practice.hidden && !medley && !practiceRange) note(practiceEntry(), 0, 1);
      wholeRate = null;
    },
    onMixFallback() {
      exerciseMode = 'click';
      mixWhy = musicMixHelp;
      if (practice.hidden) return;
      if (!player.playing && weakView() && !medleyLoad) {
        const loop = playerLoop();
        setPracticeLoop(loop);
        if (player.time < loop.a || player.time >= loop.b) player.seek(loop.a);
        resumeMedley();
      }
      if (clickDialog.open) renderClick();
      refresh();
    },
    onError(message) {
      wholeRate = lapRate = null;
      if (medleyLoad) return;
      if (medley && video.error) return skipMedleySong();
      medleyResume = false;
      toast(message);
      refresh();
    },
    onStop() {
      if (inSync() && video.ended) {
        if (syncDone()) player.seek(syncStartTime());
        else toast(cur.manual ? '음악이 끝났습니다. 다시 재생하고 나머지 줄을 쳐 주세요.' : '음악이 끝났습니다. 다시 재생하고 첫 박에 한 번 쳐 주세요.');
      }
      refresh();
    },
  });
  clearDisplay();
  mounted = cur.media;
  const [playback, original] = playbacks.get(mounted);
  player.load(playback, original, mounted.mime.startsWith('video/') ? null : original ?? playback);
}

function refresh(event) {
  if (!cur?.media) return;
  if (!$('#practice').hidden) {
    if (!cur.lines.length || cur.lines[0].end === null) layoutPractice();
    if (!medleyLoad && ['durationchange', 'loadedmetadata'].includes(event?.type) && durationKnown() && weakView()) {
      if (medley && weakParts.some(({ first, last }) => {
        const end = endSec(cur.bars, last, video.duration);
        return end <= cur.bars[first].start || end > video.duration;
      })) return skipMedleySong();
      const loop = playerLoop();
      setPracticeLoop(loop);
      if (!player.playing && (player.time < loop.a || player.time >= loop.b)) player.seek(loop.a);
      resumeMedley();
    }
    updateControls();
    updateTime();
  } else if (step === 'sync') {
    renderSync();
  }
}
const mediaRefresh = ['play', 'pause', 'durationchange', 'loadedmetadata'];
for (const type of mediaRefresh) video.addEventListener(type, refresh);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (barMenu.open && !$('#bar-memo-form').hidden) cancelBarHold(true);
    else closeBarMenu();
  }
  if (document.hidden && medleyResume) {
    medleyResume = false;
    refresh();
  }
});

/* ---------- 만들기 단계 공통 ---------- */
function showStep(name) {
  void settleToast();
  if (name !== 'lines') abortAi();
  step = name;
  $('#step').dataset.step = name;
  if (name !== 'sync') $('#step').classList.remove('sync-review');
  showScreen('step');
  const index = STEPS.indexOf(name);
  for (const node of document.querySelectorAll('#step [data-step]')) node.hidden = node.dataset.step !== name;
  for (const [i, item] of [...$('#steps').children].entries()) {
    item.className = i < index ? 'done' : i === index ? 'on' : '';
    item.ariaCurrent = i === index ? 'step' : null;
    item.firstElementChild.textContent = i < index ? '✓' : i + 1;
  }
  $('#steps').classList.toggle('unseen', cur.edit);
  $('#step-redraw').hidden = !canRedraw(cur) || cur.freshTiming || cur.edit || name !== 'lines';
  $('#step-exit').classList.toggle('unseen', cur.edit || index === 0);
  $('#step-back').textContent = cur.edit ? '‹ 연습으로' : index === 0 ? '‹ 곡 목록'
    : name === 'sync' && cur.song?.printed ? '‹ 악보 확인' : '‹ 이전';
  say();
  ({ pages: renderPages, music: renderMusic, lines: enterLines, sync: enterSync })[name]();
  $('#step-title').focus();
}

function describe(title, help) {
  if ($('#step-title').textContent !== title) $('#step-title').textContent = title;
  $('#step-help').textContent = help;
}

// why는 화면에 다른 설명이 없을 때 버튼이 꺼진 까닭이다.
function nextButton(label, enabled = true, why = '') {
  const button = $('#step-next');
  $('#step-why').hidden = !why;
  $('#step-why').textContent = why;
  button.hidden = !label;
  button.textContent = label;
  button.disabled = !enabled;
}

function leave() {
  const from = step;
  const closed = goHome();
  if (closed.replaced) toast('음원은 바꾸지 않았습니다.');
  else if (closed.saved && !closed.dirty) toast('여기까지 저장했습니다. 곡을 누르면 이어집니다.');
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
  if (step === 'lines' && groupEdit) return endGroupEdit();
  if (step === 'lines' && marking && !cur.edit) return finishLines();
  if (cur.edit) return cancelEdit();
  player?.pause();
  const index = STEPS.indexOf(step);
  if (step === 'sync' && cur.song?.printed) return void openSavedSheet(true);
  if (step === 'music') {
    abortMusic();
    abortSheetRead();
  }
  if (index === 0) leave();
  else showStep(STEPS[index - 1]);
});
on('#step-next', 'click', () => ({
  pages: () => showStep('music'), music: () => cur.saved ? saveSong() : readNewSheet(), lines: finishLines, sync: finishSync,
})[step]());

function newSong() {
  void settleToast();
  const id = crypto.randomUUID();
  cur = {
    id, held: hold(id), title: '', pages: [], media: null, bars: [], loop: { ...NO_LOOP },
    written: [], lines: [], again: false, tempo: null, first: null, freshTiming: true, saved: false, dirty: true, edit: false, link: '',
  };
}
// 노래를 먼저 골라 음원으로 받고, 이어서 악보 사진을 넣는다.
async function pickSongFirst(url) {
  const connection = savedConnection();
  if (musicRequest) return;
  const song = cur;
  song.link = url;
  showStep('music');
  if (await takeMusic((signal) => downloadBackingTrack(connection, url, signal)) && cur === song && step === 'music') showStep('pages');
}
on('#new-song', 'click', () => {
  if (opening || medley) return;
  newSong();
  searchBox($('#page-search-box'), pickSongFirst);
  showStep('pages');
});

/* ---------- 1 악보 ---------- */
const imageTypes = ['image/png', 'image/jpeg'];
const mediaTypes = ['audio/mpeg', 'audio/mp4', 'video/mp4'];
const sameTypes = { 'audio/mp3': 'audio/mpeg', 'audio/x-mp3': 'audio/mpeg', 'audio/x-m4a': 'audio/mp4', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav' };
const extensionTypes = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4', wav: 'audio/wav',
};

function fileType(file, allowed) {
  const mime = sameTypes[file.type] ?? file.type;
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
    any ? '기울어진 사진은 모서리를 맞추고, 여러 장이면 순서대로 넣으세요.' : '종이 악보를 카메라로 찍거나, 저장해 둔 사진을 고르세요.');
  $('#first-page').hidden = any;
  $('#page-search').hidden = Boolean(cur.media);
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
  cur.printedRead = null;
  if (step === 'pages') renderPages();
}

async function addPages(files, index, readingFile) {
  const song = cur;
  try {
    const added = await Promise.all(files.map((file) => readPage(makeAsset(file, fileType(file, imageTypes)))));
    if (readingFile) added[0].readingFile = readingFile;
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
    if (result.action === 'use') await addPages([result.file], index, result.readingFile);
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
let musicRequest;
let sheetRead;

function savedConnection() {
  try {
    return parseConnectionCode(localStorage.getItem(connectionStorageKey) ?? '');
  } catch {
    return null;
  }
}

function renderMusic() {
  const { media } = cur;
  if (media) describe('곡 이름을 확인해 주세요', '곡 목록에 이 이름으로 저장됩니다.');
  else if (cur.audioLater) describe('곡 이름을 적어 주세요', '악보를 먼저 읽고 음원은 나중에 넣을 수 있습니다.');
  else describe('어떤 음악에 맞춰 칠까요?', '유튜브에서 [공유] → [링크 복사]를 누른 뒤 여기에 붙여 넣으세요.');
  $('#youtube-link').value = cur.link;
  $('#title-field').hidden = !media && !cur.audioLater;
  $('#title').value = cur.title;
  $('#pick-media').textContent = media ? '다른 음악 파일로 바꾸기' : '내 음악 파일에서 고르기';
  showStatus(youtubeState, media ? '✓ 음악을 가져왔습니다.' : '', media ? 'good' : '');
  setMusicBusy(false);
}

function setMusicBusy(busy) {
  const reading = sheetRead?.song === cur;
  for (const id of ['#get-youtube', '#youtube-link', '#pick-media', '#title']) $(id).disabled = busy || reading;
  $('#cancel-youtube').hidden = !busy;
  $('#get-youtube').hidden = busy;
  $('#sheet-stop').hidden = !reading;
  const canRead = Boolean(cur?.pages.length && (cur.media || cur.audioLater));
  $('#audio-later').hidden = Boolean(busy || reading || cur?.media || cur?.audioLater || !cur?.pages.length);
  $('#sheet-fallback').hidden = busy || reading || !canRead || cur.saved;
  nextButton(cur?.saved ? '곡 저장하고 다음' : reading ? '악보 읽는 중…' : '악보 읽기',
    !busy && !reading && canRead, busy || canRead ? '' : '음악을 고르거나 나중에 넣을 수 있습니다');
}

function abortMusic() {
  const request = musicRequest;
  musicRequest = null;
  request?.abort();
}

function abortSheetRead() {
  const request = sheetRead;
  sheetRead = null;
  if (!request) return;
  cancelPhotoRead(request);
  if (request.redraw) $('#redraw-dialog').close();
}

function cancelPhotoRead(request) {
  request.controller.abort();
  if (photoReads.delete(request)) keepAwake();
  if (request.job) void cancelJob(request.connection, request.kind, request.job).catch(() => {});
}

on('#audio-later', 'click', () => {
  cur.audioLater = true;
  renderMusic();
  $('#title').focus();
});

on('#sheet-stop', 'click', () => {
  abortSheetRead();
  setMusicBusy(false);
  say('악보 읽기를 취소했습니다.');
});
on('#sheet-fallback', 'click', () => {
  if (!sheetRead && !musicRequest && !cur.saved && !$('#sheet-fallback').disabled &&
      confirm('다시 그리지 않고 원본 사진으로 저장할까요?')) void saveSong();
});

async function readNewSheet() {
  if (sheetRead || musicRequest || !cur.pages.length) return;
  const song = cur;
  if (!song.title.trim()) {
    say('곡 이름을 적어 주세요.', 'error');
    return $('#title').focus();
  }
  if (song.printedRead) return openSheetReview(song.printedRead, song.pages);
  const connection = savedConnection();
  if (!connection) return openConnect('악보는 맥의 AI가 읽습니다. 처음 한 번만 연결해 주세요.');
  const request = sheetRead = { controller: new AbortController(), song, connection };
  setMusicBusy(false);
  if (song.media) analyze(song.media);
  try {
    const { printed } = await readPhotoSheet(song.pages, request, say);
    song.printedRead = printed;
    openSheetReview(printed, song.pages);
  } catch (error) {
    if (sheetRead === request) say(error.message, 'error');
  } finally {
    if (sheetRead === request) {
      sheetRead = null;
      setMusicBusy(false);
    }
  }
}

const photoReads = new Set();
const KEEP_SCREEN_ON = '몇 분 걸릴 수 있으니 화면을 켜 두세요.';

async function readPhotoSheet(pages, request, status) {
  const { connection, controller: { signal } } = request;
  const read = async (kind, body) => {
    request.kind = kind;
    const result = await runJob(connection, kind, body, signal, {
      photo: true, onJob: (job) => {
        request.job = job;
        if (signal.aborted) void cancelJob(connection, kind, job).catch(() => {});
      },
    });
    request.job = null;
    return result;
  };
  const readingImages = new Map();
  photoReads.add(request);
  try {
    keepAwake();
    status(`악보의 줄과 마디를 읽는 중입니다… ${KEEP_SCREEN_ON}`, 'busy');
    if (pages.length > 12) throw new Error('악보는 12쪽까지 새로 그릴 수 있습니다.');
    for (const { id, image, readingFile } of pages) {
      if (readingFile) {
        const raw = await readPage(makeAsset(readingFile, 'image/jpeg'));
        readingImages.set(id, raw.image);
      }
      signal.throwIfAborted();
    }
    const { score } = await read('score', {
      pages: pages.map(({ id, image }) => pageJpeg(readingImages.get(id) ?? image)),
    });
    const structure = printedSheet(score, pages);
    const batches = sheetBatches(structure.rows);
    const rows = [];
    let { meter } = structure;
    for (const [index, batch] of batches.entries()) {
      signal.throwIfAborted();
      status(`음표를 읽는 중입니다… ${index + 1} / ${batches.length}. ${KEEP_SCREEN_ON}`, 'busy');
      const lines = pages.flatMap(({ id, image }) => {
        const onPage = batch.filter(({ pageId }) => pageId === id);
        return onPage.length ? staffJpegs(readingImages.get(id) ?? image, onPage) : [];
      });
      const { sheetnotes } = await read('sheetnotes', { meter, lines });
      const batchResult = readSheetBatch(batch, sheetnotes, meter);
      meter = batchResult.meter;
      rows.push(...batchResult.rows);
    }
    signal.throwIfAborted();
    return { score, printed: finishPrintedSheet(structure, meter, rows, pages.map(({ id }) => id)) };
  } finally {
    if (photoReads.delete(request)) keepAwake();
    for (const image of readingImages.values()) URL.revokeObjectURL(image.src);
  }
}

async function takeMusic(load) {
  const request = new AbortController();
  musicRequest = request;
  setMusicBusy(true);
  showStatus(youtubeState, '음악을 가져오는 중입니다…', 'busy');
  try {
    const { file, title } = await load(request.signal);
    const media = makeAsset(file, fileType(file, mediaTypes));
    await preparePlayback(media);
    if (musicRequest !== request) return;
    musicRequest = null;
    setMedia(media, title);
    return true;
  } catch (error) {
    if (musicRequest !== request) return;
    musicRequest = null;
    setMusicBusy(false);
    showStatus(youtubeState, error.message, 'error');
    if (error.status === 401) openConnect(error.message, 'warning');
  }
}

function setMedia(media, title) {
  cur.media = media;
  cur.lines = cur.lines.map((line) => ({ ...line, start: null }));
  cur.first = cur.hand = null;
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
on('#get-youtube', 'click', () => {
  if (musicRequest) return;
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
  void takeMusic(async (signal) => {
    const { file, title } = await downloadBackingTrack(connection, link, signal);
    return { file, title: title || '유튜브에서 가져온 곡' };
  });
});
on('#cancel-youtube', 'click', () => {
  abortMusic();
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
    showStatus(youtubeState, '음악은 MP3, M4A, MP4 파일을 골라 주세요.', 'error');
    return;
  }
  void takeMusic(() => ({ file, title: file.name.replace(/\.[^.]+$/, '') }));
});

/* ---------- 유튜브 검색 ---------- */
const length = (sec) => Number.isFinite(sec) ? `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}` : '';

function searchBox(host, pick) {
  const input = element('input', { type: 'text', placeholder: '노래 제목이나 가수', ariaLabel: '유튜브에서 찾기', autocomplete: 'off', enterKeyHint: 'search' });
  const button = element('button', { type: 'button', textContent: '찾기' });
  const state = element('p', { role: 'status' });
  const list = element('ul', { className: 'drill-list search-results' });
  let request;
  const search = async () => {
    const query = input.value.trim();
    if (!query) return input.focus();
    const connection = savedConnection();
    if (!connection) return openConnect('검색은 맥이 해 줍니다. 처음 한 번만 연결해 주세요.');
    request?.abort();
    const mine = request = new AbortController();
    list.replaceChildren();
    showStatus(state, '찾는 중입니다…', 'busy');
    try {
      const results = await searchYoutube(connection, query, mine.signal);
      if (request !== mine) return;
      showStatus(state, results.length ? '' : '찾은 노래가 없습니다. 다른 말로 찾아 보세요.');
      list.replaceChildren(...results.map(({ url, title, channel, duration, thumbnail }) => {
        const row = element('button', { type: 'button' },
          ...thumbnail ? [element('img', { src: thumbnail, alt: '' })] : [],
          element('span', {}, element('b', { textContent: title }),
            element('small', { textContent: [channel, length(duration)].filter(Boolean).join(' · ') })));
        row.addEventListener('click', () => pick(url));
        return element('li', {}, row);
      }));
    } catch (error) {
      if (request !== mine) return;
      showStatus(state, error.message, 'error');
      if (error.status === 401) openConnect(error.message, 'warning');
    }
  };
  button.addEventListener('click', search);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) void search();
  });
  host.replaceChildren(element('div', { className: 'search' }, element('div', { className: 'row' }, input, button), state, list));
}

function mountSearch() {
  searchBox($('#music-search'), (url) => {
    if (musicRequest) return;
    cur.link = $('#youtube-link').value = url;
    $('#get-youtube').click();
  });
}

/* ---------- 음원 바꾸기 ---------- */
const audioDialog = $('#audio-dialog');
let audioRequest = null;

const setAudioBusy = (busy) => {
  for (const node of audioDialog.querySelectorAll('input, .search button, #audio-get, #audio-pick')) node.disabled = busy;
};

// 새 음원을 다 받기 전에는 아무것도 바꾸지 않는다.
async function takeReplacement(load) {
  if (audioRequest) return;
  const song = cur;
  const request = audioRequest = new AbortController();
  setAudioBusy(true);
  showStatus($('#audio-state'), '음악을 가져오는 중입니다…', 'busy');
  try {
    const { file } = await load(request.signal);
    const media = makeAsset(file, fileType(file, mediaTypes));
    await preparePlayback(media);
    if (audioRequest !== request || cur !== song) return;
    if (!song.media) {
      const bundle = await repo.load(song.id);
      if (audioRequest !== request || cur !== song) return;
      if (bundle.song.mediaId != null) throw new Error('다른 화면에서 음원을 넣었습니다. 곡을 다시 열어 주세요.');
      const record = { ...bundle.song, mediaId: media.id };
      await repo.saveSong({ ...bundle, song: record, assets: [...bundle.assets, media] }, bundle.song);
      const item = songs.find(({ song: { id } }) => id === song.id);
      if (item) item.song = record;
      Object.assign(song, { song: record, media });
      scheduleSync();
      if (cur !== song) return;
      audioRequest = null;
      audioDialog.close();
      if (song.bars.length) {
        mountMedia();
        showPractice();
      } else showStep(song.song.printed || (song.written.length && !problemOf(song.written)) ? 'sync' : 'lines');
      return;
    }
    audioRequest = null;
    audioDialog.close();
    startReplace(media);
  } catch (error) {
    if (audioRequest !== request) return;
    audioRequest = null;
    setAudioBusy(false);
    showStatus($('#audio-state'), error.message, 'error');
    if (error.status === 401) openConnect(error.message, 'warning');
  }
}

// 악보와 마디 수는 그대로 두고 시작 시각만 다시 맞춘다. 저장은 맞춘 뒤 complete()가 한다.
function startReplace(media) {
  player.pause();
  picking = null;
  cur.edit = cur.changed = true;
  layoutLines(cur);
  cur.replaced = cur.media;
  cur.media = media;
  cur.lines = perform(cur);
  cur.first = cur.hand = syncStart = null;
  cur.manual = false;
  cur.origin = { first: null, tempo: cur.tempo };
  showStep('sync');
}

function getReplacement(link) {
  if (!isYouTubeLink(link)) return showStatus($('#audio-state'), '유튜브 영상의 공유 링크를 넣어 주세요.', 'error');
  const connection = savedConnection();
  if (!connection) return openConnect('음악을 가져오려면 처음 한 번만 연결해 주세요.');
  void takeReplacement((signal) => downloadBackingTrack(connection, link, signal));
}

function openAudio() {
  $('#fix-dialog').close();
  player?.pause();
  $('#audio-heading').textContent = cur.media ? '음원 바꾸기' : '음원 넣기';
  $('#audio-help').textContent = cur.media
    ? '새 음원을 넣은 뒤 첫 박을 다시 맞춰요. 악보·필기·기록은 그대로이고, 다 맞추기 전에는 지금 음원이 남아 있어요.'
    : '음원을 넣으면 첫 박과 마디를 맞출 수 있습니다.';
  $('#audio-link').value = '';
  showStatus($('#audio-state'));
  searchBox($('#audio-search'), getReplacement);
  setAudioBusy(false);
  audioDialog.showModal();
}
on('#fix-audio', 'click', openAudio);
on('#add-audio', 'click', openAudio);
on('#audio-get', 'click', () => getReplacement($('#audio-link').value.trim()));
on('#audio-pick', 'click', () => $('#audio-file').click());
on('#audio-file', 'change', () => {
  const file = $('#audio-file').files[0];
  $('#audio-file').value = '';
  if (!file) return;
  if (!file.size || !fileType(file, mediaTypes)) return showStatus($('#audio-state'), '음악은 MP3, M4A, MP4 파일을 골라 주세요.', 'error');
  void takeReplacement(() => ({ file }));
});
on('#close-audio', 'click', () => audioDialog.close());
audioDialog.addEventListener('close', () => {
  audioRequest?.abort();
  audioRequest = null;
});

/* 악보에 적힌 줄(written)과, 반복 기호대로 펼친 연주 순서(lines) */
let lastLineId = 0;
const asWritten = (lines) => lines.map(({ pageId, x, y, w, h, count, cells, groups, marks }) => ({
  pageId, x, y, w, h, count, ...cells && { cells }, ...groups && { groups }, ...marks && { marks }, id: ++lastLineId,
}));
const perform = (song) => expand(song.written, song.again).map((row) => ({ ...row, start: null }));
const linesState = ({ written, lines, again, tempo, first, manual, origin }) => ({ written, lines, again, tempo, first, manual, origin });

const unevenCells = (line) => line.cells?.some(({ w }) => Math.abs(w - line.w / line.count) > line.w * 0.001);

function scoreOf({ written, again, song }) {
  if (!song?.printed && !hasMarks(written) && !written.some((line) => line.groups || unevenCells(line))) return null;
  return { lines: written.map(({ id, ...line }) => line), ...again && { again } };
}

// 줄을 고치면 이미 맞춘 시작은 그 줄을 따라간다. 연주 순서가 바뀌면 달라진 곳부터 다시 맞춘다.
function setWritten(song, written, options) {
  const top = song.lines[0]?.id;
  moveStarts(song, written, options);
  // 손으로 맞춘 곡은 첫 줄이 바뀌면 첫 박도 다른 줄의 것이다.
  if (!song.tempo && top !== undefined && song.lines[0]?.id !== top) song.origin = { ...song.origin, first: null };
  if (!song.tempo) song.first = song.lines[0]?.start ?? null;
  retime(song);
}

function moveStarts(song, written, { again = song.again, reorder = false, widthsOnly = false } = {}) {
  const old = reorder ? beforeMarks.lines : song.lines;
  Object.assign(song, { written, again });
  const rows = perform(song);
  const same = (a, b) => a?.id === b?.id && a?.played.join() === b?.played.join();
  const keep = (row, { start, end, first, lead, nudge, bars, cells }) => {
    const next = { ...row, start, ...nudge && { nudge }, ...end !== undefined && { end }, ...widthsOnly && first !== undefined && { first }, ...widthsOnly && lead && { lead } };
    if (bars) next.bars = bars.map((bar, i) => {
      const { x, y, w, h } = row.cells[i];
      const old = cells[i];
      return x === old.x && y === old.y && w === old.w && h === old.h ? bar : { ...bar, x, y, w, h };
    });
    return next;
  };
  if (widthsOnly) {
    song.lines = rows.map((row, i) => keep(row, old[i]));
    return;
  }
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
function layoutLines(song, duration = durationKnown() ? video.duration : Infinity) {
  const known = Number.isFinite(duration);
  const read = (counts) => linesOf(song.bars, duration, counts);
  const { score } = song.song;
  song.again = Boolean(score?.again);
  song.tempo = song.song.tempo ?? null;
  song.manual = false;
  if (score) song.written = asWritten(score.lines);
  let rows = score ? perform(song) : [];
  if (!score || rows.reduce((sum, { count }) => sum + count, 0) !== song.bars.length) {
    song.written = asWritten(read().map(({ bars, ...line }) => ({ ...line, cells: bars.map(({ x, y, w, h }) => ({ x, y, w, h })) })));
    rows = perform(song);
  }
  const timed = read(rows.map(({ count }) => count));
  song.lines = rows.map((row, i) => ({ ...row, start: timed[i].start, end: known ? timed[i].end : null, first: timed[i].first, bars: timed[i].bars }));
  song.first = firstOf(song.bars, song.tempo, song.lines[0]?.count);
  if (!song.tempo || song.first === null) return;
  // 따로 옮긴 줄은 BPM 자리와의 차이를 기억해 첫 박을 옮겨도 함께 간다.
  const grid = timeLines(song.lines, song.first, song.tempo);
  song.lines = song.lines.map((line, i) => {
    const nudge = line.start - grid[i].start;
    return line.start > 0 && Math.abs(nudge) > 0.005 ? { ...line, nudge } : line;
  });
}

async function saveSong() {
  const title = cur.title.trim();
  if (!title) {
    say('곡 이름을 적어 주세요.', 'error');
    $('#title').focus();
    return;
  }
  if (!cur.dirty) return cur.media ? showStep('lines') : showPractice();
  nextButton('저장하는 중입니다…', false);
  $('#sheet-fallback').disabled = true;
  const song = cur;
  const { score: _, tempo: __, notes: written, ...before } = song.song ?? {};
  const notes = written && Object.fromEntries(Object.entries(written).filter(([id]) => song.pages.some((page) => page.id === id)));
  const score = scoreOf(song);
  const record = {
    ...before, ...score && { score }, ...song.tempo && { tempo: song.tempo }, ...notes && { notes }, id: song.id, title, pageIds: song.pages.map(({ id }) => id), mediaId: song.media?.id ?? null,
    loop: song.loop, draft: draftOf(song.lines),
  };
  try {
    const assets = [...song.pages, ...song.media ? [song.media] : []].map(({ id, mime, blob }) => ({ id, mime, blob }));
    await repo.saveSong({ song: record, assets, bars: [] });
    Object.assign(song, { song: record, title, saved: true, dirty: false });
    const item = songs.find(({ song: { id } }) => id === song.id);
    scheduleSync();
    if (item) item.song = record;
    else songs.push({ song: record, ready: false });
    if (cur === song) song.media ? showStep('lines') : showPractice();
    else renderSongs();
  } catch (error) {
    if (cur !== song) return;
    nextButton('곡 저장하고 다음');
    say(saveFailed(error), 'error');
  } finally {
    $('#sheet-fallback').disabled = false;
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
let resizing = false;
let lastLineTap = null;
let lastBox;
let perLine = 4;
let marking = false; // 반복 기호를 넣는 중
let beforeMarks = null; // 기호를 잘못 넣었다 빼면 맞춰 둔 시작을 되살린다
let markAt = null; // 기호를 고르는 마디 {line, bar}
let groupEdit = null;

function enterLines() {
  mountMedia();
  pageIndex = 0;
  clearLinePick();
  marking = false;
  groupEdit = null;
  lastBox = cur.written.at(-1) ?? { x: 0.05, w: 0.9, h: 0.08 };
  renderLines();
}

function clearLinePick() {
  pickedLine = null;
  resizing = false;
  lastLineTap = null;
}

function place(node, { x, y, w, h }) {
  Object.assign(node.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` });
  return node;
}

function placeBarEdge(edge, cell, line) {
  edge.style.left = `${(cell.x - line.x) / line.w * 100}%`;
}

function renderLines() {
  endDrag();
  const { written: lines, pages } = cur;
  const page = pages[pageIndex];
  const last = pageIndex === pages.length - 1;
  const picked = lines[pickedLine];
  const grouped = Boolean(picked?.groups);
  // 첫 줄이 긴 쉼표면 그 마디 수를 다음 줄에 쓰지 않는다.
  perLine = defaultLineCount(lines, lines.length && cur.emptyLineCount > 8 ? 4 : cur.emptyLineCount);
  const markAction = hasMarks(lines) ? '반복 기호 고치기' : '반복 기호 넣기';
  const pickHelp = '점선을 끌면 마디 폭을 바꿉니다. 상자는 끌어서 옮기고, 두 번 눌러 크기를 바꿉니다.';
  describe(picked ? `${pickedLine + 1}번째 줄은 몇 마디인가요?` : lines.length ? (cur.edit ? '틀린 줄을 고쳐 주세요' : '다음 줄도 톡 치세요') : '1번째 줄을 손가락으로 감싸 주세요',
    picked ? pickHelp
      : lines.length ? `표시한 줄을 눌러 마디 수를 고치세요. 빠진 줄은 톡 쳐서 넣고, 잘못 표시한 줄은 ✕로 지웁니다.${cur.edit ? '' : ' 상자를 끌면 옮겨지고, 두 번 누르면 크기를 바꿉니다.'}`
        : '줄의 왼쪽 위에서 오른쪽 아래로 쭉 그으세요. 첫 줄의 기본 마디 수는 아래에서 정합니다.');
  if (marking) describe('기호가 있는 마디를 누르세요', `연주 순서: ${orderText(cur.lines, lines)}`);
  if (resizing) describe(`${pickedLine + 1}번째 줄 크기를 바꿉니다`, '파란 손잡이를 끌면 크기, 상자 안을 끌면 자리가 바뀝니다. 다 고쳤으면 상자 밖을 한 번 누르세요.');
  if (grouped && !resizing) describe(`${pickedLine + 1}번째 줄의 칸을 확인하세요`, pickHelp);
  if (groupEdit) describe(`${pickedLine + 1}번째 줄의 칸을 고칩니다`, '칸을 눌러 마디 수를 바꾸세요. 칸 사이의 손잡이를 끌면 폭을 바꿉니다.');
  if (picked && unsureOf(picked)) $('#step-help').textContent = `확인: ${unsureOf(picked)}. ${$('#step-help').textContent}`;
  renderAi();
  const problem = problemOf(lines);
  say(problem, 'error');
  const paper = $('#paper');
  paper.style.setProperty('--ratio', page.ratio);
  if ($('#paper-image').src !== page.image.src) $('#paper-image').src = page.image.src;
  $('#paper-image').alt = `${pageIndex + 1}번째 악보`;
  $('#boxes').replaceChildren(...lines.flatMap((original, index) => {
    const editing = groupEdit && index === pickedLine;
    const line = editing ? editedGroupLine(original) : original;
    if (line.pageId !== page.id) return [];
    const cells = cellsOf(line);
    const edges = editing ? [] : cells.slice(1);
    const boundaries = new Set(line.groups ? groupsOf(line).slice(1).map(({ first }) => first) : []);
    const box = place(element('div', { className: index === pickedLine ? 'box picked' : 'box' },
      ...edges.map((cell, i) => {
        const edge = element('u', { className: boundaries.has(i + 1) ? 'group-edge' : '' });
        edge.classList.toggle('bar-edge', index === pickedLine && !marking && !resizing && !groupEdit &&
          (!line.groups || boundaries.has(i + 1)));
        placeBarEdge(edge, cell, line);
        return edge;
      }), element('b', { textContent: index + 1 })), line);
    box.dataset.line = index;
    if (unsureOf(original)) {
      box.classList.add('unsure');
      box.querySelector('b').textContent = `${index + 1}?`;
    }
    if (resizing && index === pickedLine) {
      box.classList.add('resizing');
      box.append(...Object.entries(RESIZE_EDGES).map(([edge, label]) => resizeHandle(box, index, edge, label)));
    } else if (!marking && !resizing && !groupEdit) {
      const remove = element('button', { type: 'button', ariaLabel: `${index + 1}번째 줄 지우기` });
      remove.addEventListener('pointerdown', (event) => event.stopPropagation());
      remove.addEventListener('click', () => removeLine(index));
      box.append(remove);
    }
    return [box, ...cells.flatMap((cell, bar) => markNodes(line, index, cell, bar)), ...(editing ? groupNodes(line) : [])];
  }));
  const needsPick = lines.length > 0 && !picked;
  $('#bar-count').hidden = marking;
  $('#bar-count').classList.toggle('picked', Boolean(picked));
  $('#count-controls').hidden = needsPick || (grouped && !groupEdit);
  $('#count-hint').hidden = !needsPick;
  $('#group-summary').hidden = !grouped || Boolean(groupEdit);
  $('#group-summary').textContent = grouped ? `${picked.count}마디 · ${picked.groups.length}칸` : '';
  $('#open-groups').hidden = !picked || marking || resizing || Boolean(groupEdit);
  $('#open-groups').textContent = grouped ? '칸 고치기' : picked && unevenCells(picked) ? '똑같이 나누기' : '칸 나누기';
  $('#group-actions').hidden = !groupEdit;
  $('#open-marks').hidden = marking || Boolean(groupEdit) || !lines.length;
  $('#open-marks').textContent = markAction;
  const kinds = new Set(lines.flatMap(({ marks }) => marks?.map(({ kind }) => kind) ?? []));
  $('#mark-again').hidden = !marking || !kinds.has('repeat') || !(kinds.has('ds') || kinds.has('dc'));
  $('#line-controls').hidden = marking && $('#mark-again').hidden;
  $('#mark-again').textContent = `돌아간 뒤 도돌이표: ${cur.again ? '다시 반복' : '한 번만'}`;
  $('#pager').hidden = Boolean(groupEdit) || pages.length < 2;
  $('#step-back').textContent = groupEdit ? '‹ 취소' : cur.edit ? '‹ 연습으로' : '‹ 이전';
  $('#step-exit').classList.toggle('unseen', Boolean(groupEdit) || cur.edit);
  $('#page-number').textContent = `${pageIndex + 1} / ${pages.length}쪽`;
  $('#page-prev').disabled = pageIndex === 0;
  $('#page-next').disabled = last;
  const count = groupEdit ? groupEdit.groups[groupEdit.index].count : picked?.count ?? perLine;
  $('#count-label').textContent = groupEdit ? `${groupEdit.index + 1}번째 칸` : picked ? `${pickedLine + 1}번째 줄` : '한 줄에';
  if (document.activeElement !== $('#count')) setNum($('#count'), count);
  $('#count-less').disabled = count <= 1;
  $('#count-more').disabled = groupEdit ? groupCount() >= 64 : count >= 64;
  if (groupEdit) {
    $('#split-group').disabled = count === 1 && groupCount() >= 64;
    $('#merge-group').disabled = groupEdit.groups.length < 2;
    return nextButton('완료');
  }
  if (marking) return nextButton('완료', !problem);
  nextButton(!last && !cur.edit ? '다음 쪽으로' : cur.edit ? '완료' : lines.length ? `${lines.length}줄 표시 완료` : '다음',
    lines.length > 0 && (!problem || (!last && !cur.edit)),
    lines.length ? '' : `줄을 하나 이상 표시하면 ${cur.edit ? '마칠' : '넘어갈'} 수 있습니다`);
}

function changeLines(lines, options) {
  lastLineTap = null;
  setWritten(cur, lines, options);
  cur.changed = true;
  renderLines();
  void saveDraft();
}

function undoLines(message, song, old, box, restore) {
  toast(message, () => {
    if (cur !== song || step !== 'lines' || $('#step').hidden) return;
    if (resizing) followResize(cur.written[pickedLine].id, old.written);
    else if (cur.written[pickedLine]?.id !== old.written[pickedLine]?.id) clearLinePick();
    Object.assign(cur, old);
    restore?.();
    if (box) lastBox = box;
    renderLines();
    void saveDraft();
  });
}

function removeLine(index) {
  const song = cur;
  const old = linesState(cur);
  clearLinePick();
  changeLines(old.written.toSpliced(index, 1));
  undoLines(`${index + 1}번째 줄을 지웠습니다.`, song, old);
}

const countAt = (index) => cur.written[index]?.count ?? perLine;
// 줄 id → 고치기 전의 줄과, 마디 수를 바꾸며 생긴 기호들. 고치기를 열 때마다 id가 새로 생긴다.
const countWas = new Map();
const marksKey = ({ marks = [] }) => JSON.stringify(marks);
const firstCount = (index) => index === null ? 4 : countWas.get(cur.written[index].id)?.line.count ?? countAt(index);

function changeCount(count, selected) {
  if (cur.song?.printed) return;
  const before = countAt(selected);
  if (cur.written[selected]?.groups) return before;
  if (!Number.isInteger(count) || count < 1 || count > 64 || count === before) return before;
  if (selected === null) {
    if (step !== 'lines' || cur.written.length) return before;
    cur.emptyLineCount = count;
    renderLines();
    return count;
  }
  const picked = cur.written[selected];
  if (!countWas.has(picked.id)) countWas.set(picked.id, { line: picked, seen: new Set([marksKey(picked)]) });
  const was = countWas.get(picked.id);
  // 그 사이 기호를 고쳤으면 고친 기호가 맞다.
  if (!was.seen.has(marksKey(picked))) was.line = { ...was.line, marks: undefined };
  const { cells, ...rest } = picked;
  const next = { ...rest, count, ...rest.marks && { marks: rest.marks.map((mark) => ({ ...mark, bar: Math.min(mark.bar, count - 1) })) } };
  // 원래 마디 수로 돌아오면 당겨진 기호를 되살린다. 폭은 마지막으로 고친 마디 수에서 되살린다.
  if (count === was.line.count && was.line.marks) next.marks = was.line.marks;
  const layout = was.layout ?? was.line;
  if (count === layout.count) {
    const { cells: old, x, y, w, h } = layout;
    if (old && [x, y, w, h].join() === [picked.x, picked.y, picked.w, picked.h].join()) next.cells = old;
  }
  was.seen.add(marksKey(next));
  const lines = cur.written.with(selected, next);
  if (step === 'lines') changeLines(lines);
  else {
    const followStart = atSyncStart();
    setWritten(cur, lines);
    cur.changed = true;
    renderSync(followStart);
    void saveDraft();
  }
  return count;
}

function bindCount(input, screen, selected) {
  const apply = () => {
    if (step !== screen) return;
    const index = selected();
    const count = screen === 'lines' && groupEdit ? changeGroupCount(input.valueAsNumber) : changeCount(input.valueAsNumber, index);
    if (index === selected()) setNum(input, count);
  };
  input.addEventListener('change', apply);
  input.addEventListener('blur', apply);
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    apply();
    input.blur();
  });
}

function addLine(box) {
  const line = { pageId: cur.pages[pageIndex].id, ...box, count: perLine, id: ++lastLineId };
  if (overlaps(cur.written, line)) return toast('이미 표시한 줄입니다. 다시 그리려면 ✕로 먼저 지우세요.');
  lastBox = box;
  clearLinePick();
  const lines = insertLine(cur.written, line, cur.pages.map(({ id }) => id));
  pickedLine = lines.findIndex(({ id }) => id === line.id);
  changeLines(lines);
}

bindCount($('#count'), 'lines', () => pickedLine);
bindReset($('.num-unit:has(#count)'), () => {
  if (groupEdit) return changeGroupCount(groupEdit.groups[groupEdit.index].initial);
  const count = firstCount(pickedLine);
  if (count === countAt(pickedLine)) return;
  if (pickedLine === null) return changeCount(count, null);
  const old = linesState(cur);
  changeCount(count, pickedLine);
  undoLines(resetMessage, cur, old);
});
for (const [id, by] of [['#count-less', -1], ['#count-more', 1]]) {
  on(id, 'click', () => {
    if (groupEdit) changeGroupCount(groupEdit.groups[groupEdit.index].count + by);
    else changeCount(countAt(pickedLine) + by, pickedLine);
  });
}
for (const [id, by] of [['#page-prev', -1], ['#page-next', 1]]) {
  on(id, 'click', () => {
    pageIndex += by;
    clearLinePick();
    renderLines();
  });
}

const groupCount = () => groupEdit.groups.reduce((sum, { count }) => sum + count, 0);
const groupWithCount = (box, count) => ({ ...box, count, initial: count });

on('#open-groups', 'click', () => {
  const line = cur.written[pickedLine];
  if (!line || marking || resizing || groupEdit) return;
  if (!line.groups && unevenCells(line)) return applyWidths(pickedLine, undefined, '마디 폭을 똑같이 나눴습니다.');
  const groups = line.groups ? groupsOf(line) : [line];
  groupEdit = {
    groups: groups.map(({ x, w, count }) => groupWithCount({ x, w }, count)),
    index: 0, marks: line.marks, changed: false,
  };
  void settleToast();
  renderLines();
});

function editedGroupLine({ groups: _, cells: __, ...line }) {
  const { groups, marks } = groupEdit;
  const { y, h } = line;
  return { ...line, marks, count: groupCount(), groups: groups.map(({ count }) => count),
    cells: groups.flatMap(({ x, w, count }) => splitBox({ x, y, w, h }, count)) };
}

function endGroupEdit(save = false) {
  $('#count').blur();
  const line = cur.written[pickedLine];
  const edited = save && groupEdit.changed ? editedGroupLine(line) : null;
  groupEdit = null;
  if (!edited) return renderLines();
  if (edited.groups.length === 1) {
    delete edited.groups;
    delete edited.cells;
  }
  const old = { ...linesState(cur), changed: cur.changed };
  changeLines(cur.written.with(pickedLine, edited));
  undoLines('줄의 칸을 바꿨습니다.', cur, old);
}

function shiftGroupMarks(count) {
  const { groups, index, marks } = groupEdit;
  const before = groups[index].count;
  const first = groups.slice(0, index).reduce((sum, item) => sum + item.count, 0);
  const end = first + before;
  groupEdit.marks = marks?.map((mark) => ({
    ...mark, bar: mark.bar < first ? mark.bar : mark.bar >= end ? mark.bar + count - before : Math.min(mark.bar, first + count - 1),
  }));
}

function changeGroupCount(count) {
  const group = groupEdit.groups[groupEdit.index];
  const by = count - group.count;
  if (!Number.isInteger(count) || count < 1 || !by || groupCount() + by > 64) return group.count;
  shiftGroupMarks(count);
  group.count = count;
  groupEdit.changed = true;
  renderLines();
  return count;
}

on('#split-group', 'click', () => {
  const { groups, index } = groupEdit;
  const { x, w, count } = groups[index];
  if (count === 1) {
    if (groupCount() >= 64) return;
    shiftGroupMarks(2);
  }
  groups.splice(index, 1,
    groupWithCount({ x, w: w / 2 }, Math.ceil(count / 2)),
    groupWithCount({ x: x + w / 2, w: w / 2 }, Math.max(1, Math.floor(count / 2))));
  groupEdit.changed = true;
  renderLines();
});

on('#merge-group', 'click', () => {
  const { groups, index } = groupEdit;
  if (groups.length < 2) return;
  const first = Math.min(index, groups.length - 2);
  const [left, right] = groups.slice(first, first + 2);
  groups.splice(first, 2, groupWithCount({ x: left.x, w: right.x + right.w - left.x }, left.count + right.count));
  Object.assign(groupEdit, { index: first, changed: true });
  renderLines();
});

function groupNodes({ y, h }) {
  const { groups, index } = groupEdit;
  const buttons = groups.map(({ x, w, count }, i) => {
    const button = place(element('button', {
      type: 'button', className: 'group-cell', ariaLabel: `${i + 1}번째 칸 ${count}마디`, ariaPressed: String(i === index),
    }), { x, y, w, h });
    button.addEventListener('pointerdown', (event) => {
      if (document.activeElement === $('#count')) event.preventDefault();
    });
    button.addEventListener('click', () => {
      $('#count').blur();
      groupEdit.index = i;
      renderLines();
      $('.group-cell[aria-pressed="true"]').focus();
    });
    return button;
  });
  const handles = groups.slice(1).map((right, i) => {
    const left = groups[i];
    const handle = element('button', { type: 'button', className: 'group-handle', ariaLabel: `${i + 1}번째 칸 오른쪽 경계` });
    handle.style.top = `${(y + h) * 100}%`;
    const preview = (edge) => {
      buttons[i].style.width = `${(edge - left.x) * 100}%`;
      buttons[i + 1].style.left = handle.style.left = `${edge * 100}%`;
      buttons[i + 1].style.width = `${(right.x + right.w - edge) * 100}%`;
    };
    const move = (by) => {
      const min = Math.min(0.01, left.w, right.w);
      return Math.max(left.x + min, Math.min(right.x + right.w - min, right.x + by));
    };
    const apply = (edge) => {
      if (edge === right.x) return;
      const focused = document.activeElement === handle;
      right.w += right.x - edge;
      right.x = edge;
      left.w = edge - left.x;
      groupEdit.changed = true;
      renderLines();
      if (focused) $('#boxes').querySelectorAll('.group-handle')[i].focus();
    };
    let gesture;
    const edgeAt = (event) => move((event.clientX - gesture.x) / gesture.width);
    handle.style.left = `${right.x * 100}%`;
    handle.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      if (document.activeElement === $('#count')) event.preventDefault();
      gesture = { id: event.pointerId, x: event.clientX, width: paper.getBoundingClientRect().width };
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', (event) => {
      if (gesture?.id === event.pointerId) preview(edgeAt(event));
    });
    handle.addEventListener('pointerup', (event) => {
      if (gesture?.id !== event.pointerId) return;
      const edge = edgeAt(event);
      gesture = null;
      preview(edge);
      apply(edge);
    });
    for (const type of ['pointercancel', 'lostpointercapture']) {
      handle.addEventListener(type, ({ pointerId }) => {
        if (gesture?.id !== pointerId) return;
        gesture = null;
        preview(right.x);
      });
    }
    handle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      if (!gesture) apply(move(event.key === 'ArrowLeft' ? -0.01 : 0.01));
    });
    return handle;
  });
  return [...buttons, ...handles];
}

let drag;
const paper = $('#paper');
const clampPoint = (event) => {
  const rect = paper.getBoundingClientRect();
  const clamp = (value, start, size) => Math.min(start + size, Math.max(start, value));
  return pointAt(clamp(event.clientX, rect.left, rect.width), clamp(event.clientY, rect.top, rect.height), rect);
};
function endDrag() {
  if (!drag) return;
  drag.ghost?.remove();
  if (drag.kind === 'widths') placeBarEdges(drag, cellsOf(drag.line));
  if (drag.kind === 'move') {
    place(drag.node, drag.line);
    drag.node.classList.toggle('picked', pickedLine === drag.index);
  }
  drag = null;
}

function placeBarEdges({ edges, line }, cells) {
  edges.forEach((edge, i) => placeBarEdge(edge, cells[i + 1], line));
}

function barEdgeAt({ line, node, edges }, x) {
  const parts = line.groups ? groupsOf(line) : cellsOf(line).map((cell, first) => ({ ...cell, first, count: 1 }));
  const scale = line.w / node.clientWidth;
  let nearest = null;
  let distance = Infinity;
  for (let i = 1; i < parts.length; i++) {
    const [left, right] = [parts[i - 1], parts[i]];
    const edge = edges[right.first - 1];
    const gap = Math.abs(x - edge.getBoundingClientRect().left);
    if (gap < distance && gap <= Math.min(16, Math.min(left.w, right.w) / (3 * scale))) {
      nearest = { left, right, scale };
      distance = gap;
    }
  }
  return nearest;
}

function resizedCells({ line, edge: { left, right, scale } }, dx) {
  const min = line.w * 0.02;
  const by = Math.max(Math.min(min, left.w) - left.w, Math.min(right.w - Math.min(min, right.w), dx * scale));
  if (!by) return null;
  const cells = [...cellsOf(line)];
  for (const { x, w, first, count } of [{ ...left, w: left.w + by }, { ...right, x: right.x + by, w: right.w - by }]) {
    const widths = splitBox({ x, w }, count);
    widths.forEach(({ x, w }, i) => { cells[first + i] = { ...cells[first + i], x, w }; });
  }
  return cells;
}

function applyWidths(index, cells, message = '마디 폭을 바꿨습니다.') {
  const { cells: _, ...line } = cur.written[index];
  const next = { ...line, ...cells && { cells } };
  const old = { ...linesState(cur), changed: cur.changed };
  const was = countWas.get(line.id);
  if (was) countWas.set(line.id, { ...was, layout: next, seen: new Set(was.seen) });
  lastLineTap = null;
  moveStarts(cur, cur.written.with(index, next), { widthsOnly: true });
  cur.changed = true;
  renderLines();
  void saveDraft();
  undoLines(message, cur, old, undefined, () => {
    if (was) countWas.set(line.id, was);
    else countWas.delete(line.id);
  });
}

function previewLineDrag({ clientX, clientY }) {
  const dx = clientX - drag.x;
  const dy = clientY - drag.y;
  if (!drag.kind) {
    if (Math.hypot(dx, dy) <= 8) return null;
    drag.kind = drag.edge && Math.abs(dx) > Math.abs(dy) ? 'widths' : 'move';
    lastLineTap = null;
  }
  if (drag.kind === 'widths') return resizedCells(drag, dx);
  const { width, height } = paper.getBoundingClientRect();
  return moveBox(drag.line, dx / width, dy / height);
}

function followResize(id, written) {
  const index = written.findIndex((line) => line.id === id);
  if (index < 0) clearLinePick();
  else pickedLine = index;
}

function applyMove(index, line, box) {
  if (cur.written[index] !== line) return;
  if (!resizing) clearLinePick();
  if (box.x === line.x && box.y === line.y) return renderLines();
  const changed = moveLines(cur.written, cur.lines, index, box, cur.pages.map(({ id }) => id));
  if (!changed) {
    renderLines();
    return toast('다른 줄과 겹쳐서 위치를 그대로 두었습니다.');
  }
  const old = { ...linesState(cur), changed: cur.changed };
  cur.lines = changed.lines;
  if (changed.reordered) setWritten(cur, changed.written);
  else cur.written = changed.written;
  if (resizing) followResize(line.id, cur.written);
  cur.changed = true;
  renderLines();
  void saveDraft();
  undoLines(`${index + 1}번째 줄을 옮겼습니다.`, cur, old);
}

paper.addEventListener('pointerdown', (event) => {
  if (marking || groupEdit || drag || !event.isPrimary || event.button !== 0) return;
  $('#count').blur();
  const start = clampPoint(event);
  if (!start) return;
  const index = lineAt(cur.written, cur.pages[pageIndex].id, start);
  if (resizing && index !== pickedLine) return;
  drag = { id: event.pointerId, start, index };
  if (index >= 0) Object.assign(drag, {
    line: cur.written[index], node: $(`.box[data-line="${index}"]`), x: event.clientX, y: event.clientY,
  });
  else {
    drag.ghost = element('div', { className: 'box ghost' });
    $('#boxes').append(place(drag.ghost, boxFrom(start, start)));
  }
  if (!resizing && index >= 0 && index === pickedLine) {
    drag.edges = [...drag.node.querySelectorAll('u')];
    drag.edge = barEdgeAt(drag, event.clientX);
  }
  paper.setPointerCapture(event.pointerId);
});
paper.addEventListener('pointermove', (event) => {
  if (drag?.id !== event.pointerId) return;
  if (drag.ghost) place(drag.ghost, boxFrom(drag.start, clampPoint(event)));
  else {
    const next = previewLineDrag(event);
    if (drag.kind === 'widths') placeBarEdges(drag, next ?? cellsOf(drag.line));
    else if (next) place(drag.node, next).classList.add('picked');
  }
});
paper.addEventListener('pointerup', (event) => {
  if (drag?.id !== event.pointerId) return;
  if (step !== 'lines' || $('#step').hidden) return endDrag();
  const { index: hit, line, start } = drag;
  if (hit >= 0) {
    const next = previewLineDrag(event);
    const { kind } = drag;
    endDrag();
    if (kind === 'widths') return next && applyWidths(hit, next);
    if (next) return applyMove(hit, line, next);
    if (resizing) return;
    const now = performance.now();
    resizing = lastLineTap?.index === hit && now - lastLineTap.at <= 400;
    pickedLine = resizing || pickedLine !== hit ? hit : null;
    lastLineTap = resizing ? null : { index: hit, at: now };
    return renderLines();
  }
  const point = clampPoint(event);
  endDrag();
  if (!point) return;
  const box = boxFrom(start, point);
  if (box.w >= MIN_LINE_WIDTH && box.h >= MIN_LINE_HEIGHT) {
    lastLineTap = null;
    return addLine(box);
  }
  const { x, w, h } = lastBox;
  addLine({ x, w, h, y: Math.max(0, Math.min(1 - h, point.y - h / 2)) });
});
for (const type of ['pointercancel', 'lostpointercapture']) {
  paper.addEventListener(type, ({ pointerId }) => { if (drag?.id === pointerId) endDrag(); });
}

const RESIZE_EDGES = { left: '왼쪽', right: '오른쪽', top: '위쪽', bottom: '아래쪽' };

function applyResize(index, box) {
  const line = cur.written[index];
  if (Object.keys(box).every((key) => box[key] === line[key])) return false;
  const changed = resizeLines(cur.written, cur.lines, index, box);
  if (!changed) {
    toast('다른 줄과 겹쳐서 크기를 그대로 두었습니다.');
    return false;
  }
  const old = linesState(cur);
  const previous = lastBox;
  const { x, w, h } = box;
  lastBox = { x, w, h };
  Object.assign(cur, changed, { changed: true });
  renderLines();
  void saveDraft();
  undoLines('줄 크기를 바꿨습니다.', cur, old, previous);
  return true;
}

function resizeHandle(box, index, edge, label) {
  const handle = element('button', { type: 'button', className: 'resize-handle', ariaLabel: `${label} 가장자리 크기 조절` });
  handle.dataset.edge = edge;
  const horizontal = edge === 'left' || edge === 'right';
  const coordinate = horizontal ? 'clientX' : 'clientY';
  let gesture;
  const preview = (event) => resizeBox(gesture.line, edge, (event[coordinate] - gesture.start) / gesture.size);
  handle.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
    if (!event.isPrimary || event.button !== 0) return;
    if (document.activeElement === $('#count')) event.preventDefault();
    const rect = paper.getBoundingClientRect();
    gesture = { id: event.pointerId, line: cur.written[index], start: event[coordinate], size: horizontal ? rect.width : rect.height };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', (event) => {
    if (gesture?.id === event.pointerId) place(box, preview(event));
  });
  handle.addEventListener('pointerup', (event) => {
    if (gesture?.id !== event.pointerId) return;
    const next = preview(event);
    const { line } = gesture;
    const focused = document.activeElement === handle;
    gesture = null;
    if (!applyResize(index, next)) place(box, line);
    else if (focused) $(`.resize-handle[data-edge="${edge}"]`).focus();
  });
  const cancel = (event) => {
    if (gesture?.id !== event.pointerId) return;
    place(box, gesture.line);
    gesture = null;
  };
  handle.addEventListener('pointercancel', cancel);
  handle.addEventListener('lostpointercapture', cancel);
  handle.addEventListener('keydown', (event) => {
    const [less, more] = horizontal ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (event.key !== less && event.key !== more) return;
    event.preventDefault();
    if (gesture) return;
    const next = resizeBox(cur.written[index], edge, event.key === less ? -0.01 : 0.01);
    if (applyResize(index, next)) $(`.resize-handle[data-edge="${edge}"]`).focus();
  });
  return handle;
}

document.addEventListener('pointerdown', (event) => {
  if (step !== 'lines' || $('#step').hidden || !event.isPrimary || event.button !== 0) return;
  if (!paper.contains(event.target)) lastLineTap = null;
  if (!resizing || event.target.closest('.resize-handle, #bar-count, #toast button')) return;
  const { x, y, width, height } = $('.box.resizing').getBoundingClientRect();
  const inside = event.clientX >= x && event.clientX <= x + width &&
    event.clientY >= y && event.clientY <= y + height;
  if (inside) return;
  $('#count').blur();
  clearLinePick();
  renderLines();
  if (event.target.closest('button')) return;
  event.preventDefault();
  event.stopPropagation();
}, { capture: true });

/* 반복 기호 */
const bracket = (n) => `<span class="ending">${n}.</span>`;
const icon = (body) => `<svg viewBox="0 0 32 32" aria-hidden="true">${body}</svg>`;
const codaIcon = icon('<ellipse cx="16" cy="16" rx="7" ry="9"/><path d="M16 2v28M4 16h24"/>');
const MARKS = {
  start: ['도돌이표 시작', '여기서부터 반복합니다', icon('<path d="M9 4v24" stroke-width="5"/><path d="M16 4v24"/><circle cx="23" cy="12" r="1.5"/><circle cx="23" cy="20" r="1.5"/>')],
  end1: ['1번 괄호', '첫 번째에만 칩니다', bracket(1)],
  end2: ['2번 괄호', '두 번째에는 여기로 옵니다', bracket(2)],
  end3: ['3번 괄호', '세 번째에는 여기로 옵니다', bracket(3)],
  segno: ['세뇨', 'D.S.에서 여기로 돌아옵니다', icon('<path d="M22 9c-1-4-11-5-11 1 0 7 11 5 11 12 0 6-10 5-12 1"/><path d="M26 4 6 28"/><circle cx="7" cy="15" r="1.5"/><circle cx="25" cy="17" r="1.5"/>')],
  coda: ['코다', 'To Coda에서 여기로 건너뜁니다', codaIcon],
  repeat: ['도돌이표 끝', '시작한 곳으로 돌아갑니다', icon('<path d="M23 4v24" stroke-width="5"/><path d="M16 4v24"/><circle cx="9" cy="12" r="1.5"/><circle cx="9" cy="20" r="1.5"/>')],
  ds: ['D.S. (달세뇨)', '세뇨로 돌아갑니다 (al Coda, al Fine 포함)', '<span>D.S.</span>'],
  dc: ['D.C. (다카포)', '처음으로 돌아갑니다 (al Coda, al Fine 포함)', '<span>D.C.</span>'],
  tocoda: ['To Coda', '돌아온 뒤 여기서 코다로 갑니다', `<span>To</span>${codaIcon}`],
  fine: ['Fine (피네)', '돌아온 뒤 여기서 끝납니다', '<span>Fine</span>'],
};
const FRONT = ['start', 'end1', 'end2', 'end3', 'segno', 'coda'];
// 한 마디에 함께 있을 수 없는 기호
const RIVALS = [['end1', 'end2', 'end3'], ['ds', 'dc']];
const markIcon = (kind) => element('span', { className: 'mark-icon', innerHTML: MARKS[kind][2] });
const marksAt = (line, bar) => (line.marks ?? []).filter((mark) => mark.bar === bar);
const timesAt = () => marksAt(cur.written[markAt.line], markAt.bar).find(({ kind }) => kind === 'repeat')?.times ?? 2;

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
  markAt.times = timesAt();
  $('#mark-heading').textContent = `${line + 1}번째 줄 ${bar + 1}번째 마디의 기호`;
  renderMark();
  $('#mark-dialog').showModal();
  $('#mark-dialog').scrollTop = 0;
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
  $('#mark-times').hidden = !marks.some(({ kind }) => kind === 'repeat');
  const times = timesAt();
  $('#times').textContent = `${times}번`;
  $('#times-less').disabled = times <= 2;
  $('#times-more').disabled = times >= 8;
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

const setTimes = (times) => changeMarks((marks) => marks.map((mark) => (
  mark.bar === markAt.bar && mark.kind === 'repeat' ? { ...mark, times } : mark)));
for (const [id, by] of [['#times-less', -1], ['#times-more', 1]]) on(id, 'click', () => setTimes(timesAt() + by));
bindReset($('#times'), () => { if (timesAt() !== markAt.times) setTimes(markAt.times); });
on('#open-marks', 'click', () => {
  marking = true;
  beforeMarks = linesState(cur);
  clearLinePick();
  void settleToast();
  renderLines();
});
on('#mark-again', 'click', () => changeLines(cur.written, { again: !cur.again, reorder: true }));

// 어떻게 이 줄로 왔는지 알려 주는 말
const VIA = {
  repeat: '도돌이표로 돌아가서', ds: '세뇨로 돌아가서', dc: '처음으로 돌아가서', coda: '코다로 건너뛰어서', ending: '앞 괄호는 건너뛰고',
};
// 반복으로 다시 나오는 줄은 몇 회째인지 붙여 앞의 것과 구분한다.
function lineName(index) {
  const { no } = cur.lines[index];
  const turn = cur.lines.slice(0, index + 1).filter((line) => line.no === no).length;
  return `${no}번째 줄${turn > 1 ? `(${turn}회째)` : ''}`;
}

function finishLines() {
  if (groupEdit) return endGroupEdit(true);
  if (resizing) {
    clearLinePick();
    renderLines();
  }
  if (marking && !cur.edit) {
    marking = false;
    return renderLines();
  }
  if (!cur.edit && pageIndex < cur.pages.length - 1) {
    pageIndex++;
    clearLinePick();
    return renderLines();
  }
  if (cur.edit && !cur.changed) return showPractice();
  if (cur.edit && timed()) {
    return complete().then((saved) => { if (saved) showPractice(); });
  }
  syncStart = null;
  applyAiTempo();
  showStep('sync');
}

/* ---------- AI로 채우기 ---------- */
let aiRequest = null;

// AI가 확실하지 않다고 한 줄. 마디 수를 고치면 표시가 사라진다. 저장하지 않는다.
function unsureOf(line) {
  const flag = cur.ai?.unsure.get(line.id);
  return flag && flag.count === line.count && flag.groups === String(line.groups) ? flag.why : '';
}

function renderAi() {
  const waiting = aiRequest?.song === cur;
  const button = $('#ai-start');
  button.textContent = waiting ? '취소' : 'AI로 채우기';
  button.hidden = !waiting && cur.written.length > 0;
  const note = cur.aiNote ?? (button.hidden ? null : { text: '맥의 AI가 줄, 마디 수, 반복 기호를 미리 채웁니다.' });
  $('#ai-fill').hidden = step !== 'lines' || Boolean(cur.edit) || (!note && button.hidden);
  showStatus($('#ai-state'), note?.text, note?.tone);
}

function abortAi() {
  const request = aiRequest;
  aiRequest = null;
  if (!request) return;
  request.song.aiNote = null;
  request.abort();
  keepAwake();
}

// 사진을 화면에 보이는 방향 그대로 JPEG로 다시 그려 보낸다.
function pageJpeg(image) {
  const canvas = scorePageCanvas(image);
  try {
    return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
  } finally {
    canvas.width = canvas.height = 0;
  }
}

const DRAWN = '직접 표시한 줄이 있어 AI 결과를 넣지 않았습니다. 줄을 모두 지우면 다시 할 수 있습니다.';

async function fillByAi() {
  if (aiRequest) {
    abortAi();
    return renderAi();
  }
  const connection = savedConnection();
  if (!connection) return openConnect('악보는 맥의 AI가 읽습니다. 처음 한 번만 연결해 주세요.');
  const song = cur;
  if (song.pages.length > 12) {
    song.aiNote = { text: 'AI는 악보 12쪽까지 읽을 수 있습니다. 줄을 직접 표시해 주세요.', tone: 'error' };
    return renderAi();
  }
  const request = aiRequest = Object.assign(new AbortController(), { song });
  try {
    keepAwake();
    song.aiNote = { text: `AI가 악보를 읽는 중입니다. ${KEEP_SCREEN_ON}`, tone: 'busy' };
    renderAi();
    if (song.media) analyze(song.media);
    const { pages } = song;
    const { score } = await runJob(connection, 'score', { pages: pages.map(({ image }) => pageJpeg(image)) }, request.signal);
    // 손가락이 줄을 끌고 있는 동안에는 바꾸지 않는다.
    while (drag && aiRequest === request) await new Promise((resolve) => setTimeout(resolve, 100));
    if (aiRequest !== request) return;
    if (cur !== song) return void (aiRequest = null);
    if (song.written.length) {
      aiRequest = null;
      song.aiNote = { text: DRAWN, tone: 'warning' };
      return renderLines();
    }
    const result = linesFromScore(score, pages);
    if (!result.lines.length) throw new Error('AI가 악보에서 줄을 찾지 못했습니다. 줄을 직접 표시해 주세요.');
    aiRequest = null;
    const old = linesState(song);
    const written = asWritten(result.lines);
    const unsure = new Map(written.flatMap((line, i) => (result.lines[i].unsure
      ? [[line.id, { why: result.lines[i].unsure, count: line.count, groups: String(line.groups) }]] : [])));
    song.ai = { bpm: result.bpm, beats: result.beats, unsure };
    song.aiNote = { tone: 'good', text: [`${written.length}줄을 채웠습니다. 쪽마다 맞는지 확인해 주세요.`,
      unsure.size && `물음표가 붙은 ${unsure.size}줄은 꼭 확인하세요.`,
      result.dropped && `${result.dropped}줄은 읽지 못했습니다.`,
      result.emptyPages && `${result.emptyPages}쪽에서는 줄을 찾지 못했습니다.`].filter(Boolean).join(' ') };
    pageIndex = 0;
    clearLinePick();
    changeLines(written);
    undoLines('AI가 채운 줄을 넣었습니다.', song, old, null, () => { song.ai = song.aiNote = null; });
  } catch (error) {
    if (aiRequest !== request) return;
    aiRequest = null;
    song.aiNote = { text: error.message, tone: 'error' };
    if (cur !== song || step !== 'lines') return;
    renderAi();
    if (error.status === 401) openConnect(error.message, 'warning');
  } finally {
    keepAwake();
  }
}
on('#ai-start', 'click', () => void fillByAi());

function applyAiTempo() {
  const { ai } = cur;
  if (cur.edit || !ai?.bpm || cur.tempo || cur.first !== null || cur.manual) return;
  cur.tempo = { bpm: ai.bpm, beats: ai.beats ?? 4 };
  cur.origin = { ...cur.origin, tempo: cur.tempo };
  void saveDraft();
}

/* ---------- 4 첫 박 맞추기 ---------- */
function renderDetectedFirst() {
  const panel = $('#ai-first');
  const { media, first, firstNotice } = cur;
  const notice = firstNotice?.media === media && firstNotice.first === first ? firstNotice : null;
  const eligible = firstNotice?.media !== media && !cur.edit && first === null && cur.lines[0]?.start === null &&
    (!cur.manual || hasStarts(cur.lines)) && !fillJob && !player.playing && document.activeElement !== $('#bpm');
  const result = analyses.get(media)?.result;
  const waiting = eligible && (result === undefined || (result?.first != null && !durationKnown() && !video.error));
  const message = notice?.text ?? (waiting ? '음원에서 첫 소리를 찾는 중입니다.' : '');
  panel.hidden = cur.edit || (cur.manual && player.playing) || !message;
  if (message) {
    const label = $('#ai-first span');
    if (label.textContent !== message) label.textContent = message;
    $('#ai-first button').hidden = first === null;
  }
  if (eligible && !waiting) void applyDetectedFirst(result?.first ?? null);
}

async function applyDetectedFirst(first) {
  const song = cur;
  const { media } = song;
  const report = (text, found = null) => { song.firstNotice = { media, text, first: found }; };
  if (!validFirst(first, video.duration)) {
    report('음원에서 첫 소리를 찾지 못했습니다. 첫 박을 직접 맞춰 주세요.');
    renderDetectedFirst();
    return;
  }
  if (song.lines.some(({ start }) => start !== null && start <= first)) {
    report('찾은 첫 소리가 이미 맞춘 줄보다 늦습니다. 첫 박을 직접 맞춰 주세요.');
    renderDetectedFirst();
    return;
  }
  const duration = video.duration;
  report('첫 박을 저장하는 중입니다.');
  renderDetectedFirst();
  const screen = $('#step');
  screen.inert = true;
  try {
    const saved = await saveDetectedFirst(repo, song, first, duration, newId);
    if (!saved) {
      report('저장된 곡이 바뀌었습니다. 곡을 다시 열어 주세요.');
      return;
    }
    Object.assign(song, saved, { first, changed: true, origin: { ...song.origin, first } });
    const item = songs.find(({ song: { id } }) => id === song.id);
    if (item) Object.assign(item, { song: saved.song, ready: Boolean(saved.bars.length) });
    scheduleSync();
    let message = `음원에서 첫 박 ${first.toFixed(2)}초를 잡았습니다.`;
    if (cur === song && inSync() && saved.bars.length) {
      const found = songBpm();
      if (bpmChange(found)) message += ` 악보는 ${song.tempo.bpm} BPM, 음원은 ${found} BPM입니다.`;
    }
    report(message, first);
    if (cur === song && inSync()) {
      fillFrom = 0;
      if (saved.bars.length) {
        showPractice();
        toast(message, () => startEdit('sync'), null, '첫 박 고치기');
      }
    }
  } catch (error) {
    report(saveFailed(error));
  } finally {
    screen.inert = false;
    if (cur === song && inSync()) renderSync(true);
  }
}

on('#ai-first button', 'click', () => $('#first').focus());

let beats = 4;
let bpmEdited = false;
let bpmBeforeEdit;
let tuned = []; // 들어 보기에 쓰는, 지금 설정대로 계산한 마디
let shownTuned;
let taps = []; // 되돌릴 수 있는, 직접 친 줄
let fillFrom = 0;
let fillGroup = 0;
let resumeFrom = null;
let syncStart = null; // 연주 순서의 줄과 그 줄 안의 마디
let syncRate = 1; // 맞추는 동안만 쓰는 빠르기. 시각은 원래 음악 기준이라 느리게 쳐도 그대로 맞다.

let fillJob = null;
let anchorBars = null; // 마지막으로 소리에 맞춘 자리가 첫 마디에서 몇 마디 뒤인지
let waveform;
const analyses = new WeakMap();
const inSync = () => cur && step === 'sync' && !$('#step').hidden;

// 재생 중에는 이미 잰 BPM만 쓴다.
function songBpm() {
  const entry = analyses.get(cur.media);
  if (!cur.tempo || !entry?.result) return null;
  const { bpm } = cur.tempo;
  const { strength } = entry.result;
  entry.bpms ??= new Map();
  if (!entry.bpms.has(bpm)) {
    if (player.playing) return null;
    entry.bpms.set(bpm, steadyBpm(strength, ANALYSIS_FPS, bpm));
  }
  return entry.bpms.get(bpm);
}

function bpmChange(found) {
  const result = analyses.get(cur.media)?.result;
  return found !== null && Math.abs(1 - cur.tempo.bpm / found) * result.strength.length / ANALYSIS_FPS > 0.15;
}

function renderBpmCheck() {
  if (document.activeElement === $('#bpm')) return; // 적는 중에는 재지 않는다.
  const found = songBpm();
  const change = bpmChange(found);
  // 바꿀 것이 없으면 BPM 칸 옆 작은 글로만 알려 화면 높이를 늘리지 않는다.
  $('#bpm-check').hidden = !change;
  $('#audio-tempo').hidden = found === null || change;
  if (found === null) return;
  $('#audio-tempo').textContent = `음원 ${found}`;
  $('#bpm-check span').textContent = `음원 원템포 ${found} BPM`;
  $('#bpm-check button').textContent = `${found}${/[036]$/.test(found) ? '으로' : '로'} 바꾸기`;
}

on('#bpm-check button', 'click', () => {
  const found = songBpm();
  if (!bpmChange(found)) return;
  player.pause();
  const restore = syncUndo();
  const { first, tempo } = cur;
  // 소리에 맞춰 둔 마디는 그 자리에 두고 간격만 바꾼다.
  if (first !== null) {
    const bars = anchorBars ?? (first < 0 ? 1 : 0);
    cur.first = first + bars * tempo.beats * (60 / tempo.bpm - 60 / found);
  }
  $('#bpm').value = found;
  changeTempo();
  void saveDraft();
  toast(first === null ? 'BPM을 바꿨습니다.' : '모든 줄을 이 BPM으로 다시 맞췄습니다.', restore);
});

function analyze(media) {
  if (!analyses.has(media)) {
    const entry = {};
    entry.promise = analyzeAudio(media.blob).catch(() => null).then((result) => {
      entry.result = result;
      return result;
    });
    analyses.set(media, entry);
  }
  return analyses.get(media);
}

const timed = () => cur.lines.length > 0 && cur.lines.every(({ start }) => start !== null);
const hasStarts = (lines) => lines.some(({ start }) => start !== null);
const nextLine = () => nextUntimedLine(cur.lines, cur.manual ? fillFrom : 0);
const syncDone = () => cur.first !== null && nextLine() === -1;
const maxFillFrom = () => Math.max(0, cur.lines.length - (cur.manual ? 2 : 1));
const canPlaceWavePoint = () => inSync() && durationKnown() && !player.playing && !fillJob &&
  nextLine() >= 0 && (cur.manual || cur.first === null);

function fillGroups(row) {
  const line = cur.lines[row];
  const written = cur.written[line?.line];
  return !cur.manual && written?.groups ? playedGroups(written, line.played) : [];
}

function fillName(group) {
  return lineName(fillFrom) + (group ? ` ${group.index + 1}번째 칸` : '');
}

function defaultFillFrom() {
  const first = cur.lines.findIndex(({ count }) => count < 9);
  return Math.min(Math.max(0, first), maxFillFrom());
}

function syncStartTime() {
  if (syncStart && cur.lines[syncStart.row]) {
    const { row, bar } = syncStart;
    const before = cur.lines.slice(0, row).reduce((sum, line) => sum + line.count, 0);
    const index = before + Math.min(bar, cur.lines[row].count - 1);
    if (index > 0 && tuned[index]) return tuned[index].start;
  }
  return Math.max(0, cur.first - 2);
}

const atSyncStart = () => syncDone() && !player.playing &&
  Math.abs(video.currentTime - Math.min(syncStartTime(), video.duration)) < timeSlack();

// BPM을 적은 곡은 첫 박에서 모든 줄을 계산한다.
function retime(song) {
  if (!song.tempo || song.first === null) return;
  song.first = Math.max(song.first, lowestFirst(song.tempo));
  song.lines = timeLines(song.lines, song.first, song.tempo);
}

function enterSync(rate = 1) {
  mountMedia();
  player.setMetronome(null);
  anchorBars = null;
  syncRate = rate;
  player.setLoop({ ...NO_LOOP, rate });
  beats = cur.tempo?.beats ?? cur.song?.printed?.beats ?? 4;
  const hasTiming = hasStarts(cur.lines);
  fillFrom = hasTiming ? 0 : defaultFillFrom();
  fillGroup = 0;
  bpmEdited = false;
  bpmBeforeEdit = undefined;
  $('#bpm').value = cur.tempo?.bpm ?? '';
  taps = [];
  if (cur.manual && hasTiming && !cur.edit && !timed()) {
    fillFrom = Math.max(0, cur.lines.findIndex(({ start }) => start !== null));
    const next = nextLine();
    taps = cur.lines.slice(fillFrom, next < 0 ? cur.lines.length : next).map((_, index) => fillFrom + index);
  }
  resumeFrom = null;
  const song = cur;
  const media = song.media;
  const analysis = analyze(media);
  waveform ??= createWaveform($('#sync-wave'), {
    time: () => video.currentTime,
    playing: () => player.playing,
    canMove: () => durationKnown() && (timed() || !player.playing),
    together: () => Boolean(cur.tempo),
    limits: waveLimits,
    pause: () => player.pause(),
    seek(time) {
      player.seek(time);
      if (!syncDone() && !player.playing) resumeFrom = video.currentTime;
    },
    move: moveWavePoint,
    place: placeWavePoint,
    resume(time) {
      player.seek(time);
      void player.play();
      renderSync();
    },
  });
  renderSync();
  if (analysis.result === undefined) void analysis.promise.then(() => {
    if (inSync() && cur === song && cur.media === media) {
      renderSyncWave();
      renderBpmCheck();
      renderDetectedFirst();
    }
  });
}

function crop(line, room, page = cur.pages.find(({ id }) => id === line.pageId)) {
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

function renderSyncPreview(container, next, listening, targetName) {
  const start = Math.max(0, next < 0 ? cur.lines.length - 2 : next - 1);
  const rows = cur.lines.slice(start, start + 2);
  // 쪽 너비를 기준으로 두 줄에 같은 배율을 적용한다.
  const heights = rows.map((line) => line.h / cur.pages.find(({ id }) => id === line.pageId).ratio);
  const height = Math.max(...heights);
  const width = Math.max(...rows.map((line) => line.w));
  container.replaceChildren(...rows.map((line, i) => {
    const target = start + i === next;
    const skipped = !target && (listening || (next < 0 && line.start === null));
    const label = target ? '여기가 시작될 때 톡!' : skipped ? '치지 않고 듣기' : next === 0 ? '다음 줄' : player.playing ? '지금 연주 중' : '방금 친 줄';
    const via = line.via ? `${VIA[line.via]} ` : '';
    const score = crop(line, `${100 * heights[i] / height}cqh`);
    score.style.maxWidth = `${100 * line.w / width}cqw`;
    return element('div', { className: skipped ? 'sync-score later' : 'sync-score' },
      element('p', target ? { id: 'sync-target', className: 'target' } : {},
        `${via}${(target && targetName) || lineName(start + i)} · ${label}`),
      element('div', { className: 'sync-crop' }, score));
  }));
}

function renderRate(prefix, rate, bpm) {
  const output = $(`#${prefix}speed`);
  const group = output.closest('.speed');
  const label = bpm === null ? '빠르기' : 'BPM';
  const value = Math.round((grip?.rate ?? rate) * (bpm ?? 100));
  const original = Math.round(bpm ?? 100);
  group.ariaLabel = label;
  group.querySelector('span').textContent = label;
  const note = group.querySelector('.original');
  note.hidden = false;
  // 맞추기 화면은 원본보다 빠르게 할 수 없다.
  const fastest = value >= Math.round((prefix ? 1 : 1.5) * (bpm ?? 100));
  note.textContent = prefix && fastest ? '원본이 최고' : bpm === null ? '원본' : `원본 ${original}`;
  // 적는 중에도 눌려야 해서 끄지 않고 흐리게만 한다.
  note.ariaDisabled = String(value === original);
  note.ariaLabel = `원본 빠르기 ${original}`;
  const display = bpm === null ? `${value}%` : String(value);
  if (prefix) output.textContent = display;
  else {
    output.nextElementSibling.hidden = bpm !== null;
    if (speedEdit?.song !== cur) setNum(output, value);
  }
  output.ariaLabel = bpm === null ? display : `${value} BPM, 원본 ${original} BPM`;
  // Safari는 꺼진 버튼에 손을 뗀 것을 알려 주지 않는다. 누르는 동안에는 그대로 둔다.
  if (grip?.rate !== undefined) return;
  $(`#${prefix}slower`).disabled = value <= Math.round(0.25 * (bpm ?? 100));
  $(`#${prefix}faster`).disabled = fastest;
}

function setSyncRate(rate) {
  syncRate = rate;
  player.setLoop({ ...NO_LOOP, rate });
  renderSyncRate();
}

const syncBpm = (done = syncDone()) => originalBpm(cur.tempo, done ? cur.lines : []);

function renderSyncRate(done) {
  renderRate('sync-', syncRate, syncBpm(done));
}

function placeSyncControl(control, container, focused, before = null) {
  if (control.parentElement === container) return;
  container.insertBefore(control, before);
  if (control.contains(focused)) focused.focus({ preventScroll: true });
}

function renderSync(followStart = false) {
  keepAwake();
  const focused = document.activeElement;
  const { lines, tempo, first, manual } = cur;
  const ready = durationKnown();
  const next = nextLine();
  const done = first !== null && next === -1;
  // 첫 박의 원래 값은 고치기를 연 때나 첫 박을 친 때의 값이다.
  if (first === null ? !cur.edit : cur.origin?.first == null) cur.origin = { ...cur.origin, first };
  renderSyncRate(done);
  if (fillJob && !sameFill(fillJob)) fillJob = null;
  const hand = manual && !done;
  const groups = fillGroups(fillFrom);
  const group = groups[fillGroup];
  const tapping = next >= 0 && (hand || first === null) && player.playing;
  const hasTiming = hasStarts(lines);
  const started = hasTiming || resumeFrom !== null;
  const listening = (fillFrom > 0 || group?.offset > 0) && (!hand || !hasTiming);
  const knownEnd = next < 0 ? lines.length : next;
  const canFill = hand && knownEnd - fillFrom >= 2 && lines.slice(knownEnd).every(({ start }) => start === null);
  const estimate = tempo ? null : done ? medianBpm(lines, beats) : measuredBpm(lines, beats, fillFrom);
  const shownBpm = estimate === null ? '' : Math.round(estimate * 10) / 10;
  const approx = shownBpm === '' ? '' : `약 ${shownBpm} BPM`;
  const bpm = $('#bpm');
  if (done && !tempo && !bpmEdited && document.activeElement !== bpm) setNum(bpm, shownBpm);
  // 줄마다 손으로 맞춘 옛 곡은 BPM 없이도 그대로 쓴다.
  const invalidBpm = bpmEdited && (bpm.value !== '' || bpm.validity.badInput);
  const missing = !tempo && (invalidBpm || (!manual && (Boolean(cur.song?.tempo) || !done)));
  const late = done && ready ? lateBy(lines, video.duration) : -1;
  const handHelp = canFill ? '이제 [나머지는 자동으로]를 누르세요. 앱이 음악의 박을 찾아 끝까지 맞춥니다.'
    : knownEnd > fillFrom ? '다음 줄이 시작될 때 한 번 더 치세요.'
    : fillFrom === lines.length - 1 ? '마지막 줄이라 한 번만 치면 됩니다.'
    : fillFrom > 0 ? '앞 줄은 듣기만 하세요. 이 줄과 다음 줄, 두 번만 치면 나머지는 앱이 맞춥니다.'
    : '이 줄과 다음 줄, 두 번만 치면 나머지는 앱이 맞춥니다. 전주가 있으면 [치기 시작]을 드럼이 들어오는 줄로 바꾸세요.';
  const chooseStart = `쉬고 들어가는 곡이면 [치기 시작]을 드럼이 들어오는 ${groups.length > 1 ? '칸' : '줄'}로 바꾸세요.`;
  const bpmHelp = group?.offset > 0 ? '앞 마디는 듣기만 하세요.'
    : fillFrom > 0 ? '앞 줄은 듣기만 하세요.' : lines.length > 1 || groups.length > 1 ? chooseStart : '';
  if (hand && next >= 0 && (tapping || !hasTiming)) describe(`${lineName(next)}이 시작될 때 치세요`, handHelp);
  else if (tapping || (!done && tempo && first === null && listening)) describe(fillFrom > 0 || group
    ? `${fillName(group)}이 시작될 때 한 번 치세요` : '첫 박에 한 번만 치세요',
    bpmHelp || '앞부분 반주는 그냥 듣다가, 악보 첫 줄이 시작될 때 치면 됩니다.');
  else if (done) describe('들어 보고 어긋나면 고치세요', !tempo
    ? '파형의 번호표를 옮기거나 [이 줄부터 다시 치기]를 누르세요.'
    : '빨간 막대가 어긋나면 첫 박 시각을 바꾸세요. 다음 줄로 너무 일찍 넘어가면 마디 수를 확인하세요.');
  else if (hand) describe(started ? '이어서 맞춰 볼까요?' : '곡이 어디서 시작하는지 알려 주세요', handHelp);
  else describe('BPM을 적으세요', first === null
    ? `그다음 음악을 재생하고 한 번 치면, 나머지 줄은 자동으로 맞춰집니다.${bpmHelp ? ` ${bpmHelp}` : ''}`
    : '나머지 줄은 자동으로 맞춰집니다.');
  const typing = document.activeElement === bpm && !(bpm.valueAsNumber > 300);
  say(missing && !typing && invalidBpm ? 'BPM은 30에서 300 사이로 적어 주세요.'
    : late >= 0 ? '악보가 음악보다 깁니다. BPM, 한 마디 박 수, 마디 수, 도돌이표를 확인해 주세요.' : '', 'error');

  $('#sync-ready').hidden = tapping;
  $('#sync-tap').hidden = !tapping;
  const review = $('#step').classList;
  const enteringReview = done && !review.contains('sync-review');
  review.toggle('sync-review', done);
  $('#sync-bpm').hidden = tapping || !hand || !approx;
  $('#sync-bpm').textContent = approx;
  $('#sync-ready .set').hidden = hand && first === null;
  $('#sync-set-title').hidden = $('#sync-restart').hidden = !done;
  $('#sync-bpm-label').textContent = done ? '곡 BPM' : 'BPM';
  $('#sync-bpm-hint').hidden = !done || Boolean(tempo);
  if (done && !tempo) bpm.setAttribute('aria-describedby', 'sync-bpm-hint');
  else bpm.removeAttribute('aria-describedby');
  $('#beats-label').textContent = done ? '한 마디 박 수' : '한 마디';
  $('#beats').textContent = `${beats}박`;
  $('#beats-less').disabled = beats <= 1;
  $('#beats-more').disabled = beats >= 16;
  $('#sync-first').hidden = !done;
  // 치는 도중(이어서 재생)에는 감춘다: 전화에서 재생 버튼이 화면 밖으로 밀린다.
  $('#first-row').hidden = first === null || (!done && resumeFrom !== null);
  const play = $('#sync-play');
  play.hidden = !hand && first !== null && !done;
  play.classList.toggle('go', !done && !canFill);
  play.disabled = !ready || missing || Boolean(fillJob);
  $('#sync-play-label').textContent = done ? (player.playing ? '일시정지' : '재생') : started ? '이어서 재생' : '음악 재생';
  $('.sync-play-icon').hidden = !done || player.playing;
  $('#sync-redo-line').hidden = !done || Boolean(tempo);
  $('#sync-redo-line').disabled = !ready;
  $('#sync-redo').hidden = !done || !tempo;
  const mode = $('#sync-mode');
  mode.hidden = tapping;
  $('#sync-mode-label').textContent = hand ? 'BPM으로 맞추기' : '두 번 쳐서 맞추기';
  const modeHint = $('#sync-mode-hint');
  modeHint.hidden = !done;
  modeHint.textContent = lines.length === 1 ? '지금 맞춘 것을 지우고 한 줄만 칩니다' : '지금 맞춘 것을 지우고 두 줄만 칩니다';
  const foot = $('#step .foot');
  const listen = $('#sync-listen-controls');
  const stop = $('#sync-review-stop');
  stop.disabled = !ready;
  placeSyncControl(play, done ? listen : $('#sync-ready'), focused, done ? stop : null);
  placeSyncControl(mode, done ? $('#sync-restart-controls') : foot, focused, done ? null : $('#sync-undo'));
  placeSyncControl($('#sync-rate'), done ? listen : foot, focused, done ? null : mode);
  $('#sync-undo').hidden = !hand;
  $('#sync-undo').disabled = !taps.length;
  $('#sync-stop').hidden = !tapping;
  $('#sync-fill').hidden = !canFill;
  $('#sync-fill').disabled = !ready || Boolean(fillJob);
  $('#sync-fill').textContent = fillJob ? '박을 찾는 중…' : '나머지는 자동으로';
  nextButton(done ? '연습하기' : '', ready && !missing && late < 0);
  const preview = $('#sync-next');
  const picker = $('#sync-fill-from');
  const container = tapping ? $('#sync-tap') : $('#sync-ready');
  picker.hidden = (!hand && first !== null) || (lines.length < 2 && groups.length < 2);
  preview.hidden = !tapping && !hand;
  placeSyncControl(picker, container, focused, container.firstElementChild);
  placeSyncControl(preview, container, focused, picker);
  if (!preview.hidden) renderSyncPreview(preview, hand ? next : fillFrom, listening, group ? fillName(group) : '');
  if (!picker.hidden) {
    $('#fill-from-value').textContent = `${fillName(group)}부터`;
    $('#fill-from-less').disabled = (hand && hasTiming) || (fillFrom === 0 && fillGroup === 0);
    $('#fill-from-more').disabled = (hand && hasTiming) || (fillFrom >= maxFillFrom() && fillGroup >= groups.length - 1);
    $('#fill-from-less').ariaLabel = groups.length > 1 ? '치기 시작 칸 앞으로' : '치기 시작 줄 앞으로';
    $('#fill-from-more').ariaLabel = groups.length > 1 ? '치기 시작 칸 뒤로' : '치기 시작 줄 뒤로';
  }
  if (tapping) $('#pad small').textContent = hand ? approx || (knownEnd > fillFrom ? '한 번 더' : '줄 시작에 한 번')
    : group ? '칸 시작에 한 번' : fillFrom > 0 ? '줄 시작에 한 번' : '첫 박에 한 번';
  // 음악 길이를 늦게 알게 된 때에도 처음 한 번은 시작 위치로 간다.
  const toStart = followStart || (!player.playing && (enteringReview || !tuned.length));
  tuned = done && ready ? buildBars(lines, video.duration, cur.id, () => '') : [];
  if (done && toStart) player.seek(syncStartTime());
  if (first !== null) {
    if (document.activeElement !== $('#first')) setNum($('#first'), first.toFixed(2));
    const low = tempo ? lowestFirst(tempo) : 0;
    $('#first-less').disabled = first <= low + 0.001;
    $('#first').min = low.toFixed(2);
    $('#first-hint').textContent = first < -0.3 ? '첫 마디를 짧게 맞췄습니다'
      : tempo ? '늦으면 앞당기기 · 막대 꾹 누르면 한 줄만' : '빨간 막대가 늦게 오면 앞당기세요';
  }
  if (done) updateTuned();
  renderSyncWave();
  renderBpmCheck();
  renderDetectedFirst();
  if (enteringReview) $('#sync-ready').parentElement.scrollTop = 0;
}

function renderSyncWave() {
  if (!waveform) return;
  const done = !$('#sync-first').hidden;
  const host = done ? $('#sync-first') : $('#sync-tap').hidden ? $('#sync-ready') : $('#sync-tap');
  const markers = cur.lines.flatMap(({ start, no }, index) =>
    start !== null && (done || taps.includes(index)) ? [{ start: cur.lines[index].lead ?? start, no, index }] : []);
  const ticks = [];
  if (done) {
    let bar = 0;
    for (const { count } of cur.lines) {
      for (let i = 1; i < count && bar + i < tuned.length; i++) ticks.push(tuned[bar + i].start);
      bar += count;
    }
  } else {
    for (const { index, start } of markers) {
      const next = cur.lines[index + 1]?.start;
      if (next == null) continue;
      const { count } = cur.lines[index];
      for (let i = 1; i < count; i++) ticks.push(start + (next - start) * i / count);
    }
  }
  const analysis = analyses.get(cur.media)?.result;
  $('#wave-place-hint').hidden = !analysis || !canPlaceWavePoint();
  waveform.show(host, analysis, markers, ticks);
}

function placeWavePoint(time) {
  if (!canPlaceWavePoint() || !analyses.get(cur.media)?.result || time < 0 || time >= video.duration) return;
  if (cur.manual) tapLine(time);
  else if (cur.tempo) tapFirst(time);
  else toast('BPM을 먼저 적어 주세요.');
}

function waveLimits({ index, start }, single) {
  if (!durationKnown()) return [start, start];
  if (cur.tempo && !single) {
    const last = cur.lines.at(-1).start;
    return [start - cur.first + lowestFirst(cur.tempo), Math.max(start, start + video.duration - last - 0.001)];
  }
  if (cur.tempo) {
    const at = (line) => line.lead ?? line.start;
    const min = index ? lowestNext(cur.lines[index - 1], 0.5) : lowestFirst(cur.tempo);
    const max = index + 1 < cur.lines.length ? at(cur.lines[index + 1]) - 0.5 : video.duration - 0.001;
    return min <= max ? [min, max] : [start, start];
  }
  const before = cur.lines.slice(0, index).findLast((line) => line.start !== null);
  const after = cur.lines.slice(index + 1).find((line) => line.start !== null);
  const min = before ? before.start + 0.5 : 0;
  const max = after ? after.start - 0.5 : video.duration - 0.001;
  return min <= max ? [min, max] : [start, start];
}

// 그 줄만 옮긴다. 첫 줄은 첫 박이므로 첫 박을 옮기고 나머지는 제자리에 남긴다.
function moveOneLine(index, by) {
  const followStart = atSyncStart();
  if (!index) {
    cur.first += by;
    // 첫 박을 되돌려도 나머지 줄은 밀리지 않게 원래 값도 옮긴다.
    if (cur.origin.first != null) cur.origin = { ...cur.origin, first: cur.origin.first + by };
  }
  cur.lines = cur.lines.map((line, i) => (index ? i === index : i > 0)
    ? { ...line, nudge: (line.nudge ?? 0) + (index ? by : -by) } : line);
  tune(followStart);
  void saveDraft();
}

function moveWavePoint({ index, no, start }, time, single) {
  if (start === time) return;
  const restore = syncUndo();
  if (cur.tempo && single) {
    moveOneLine(index, time - start);
    toast(`${no}번째 줄만 옮겼습니다.`, restore);
  } else if (cur.tempo) {
    moveFirst(cur.first + (time - start));
    anchorBars = barsBefore(index);
    toast('모든 줄을 함께 옮겼습니다.', restore);
  } else {
    const followStart = atSyncStart();
    const { bars, end, ...line } = cur.lines[index];
    cur.lines = cur.lines.with(index, { ...line, start: time });
    // 첫 박을 되돌리면 모든 줄이 함께 밀린다. 표만 옮긴 만큼은 원래 값도 옮긴다.
    if (index === 0) cur.origin = { ...cur.origin, first: time + (cur.origin.first - start) };
    cur.first = cur.lines[0].start;
    tune(followStart);
    void saveDraft();
    toast(`${no}번째 줄을 옮겼습니다.`, restore);
  }
}

// 들어 보는 동안 지금 줄 위로 막대가 지나간다.
function updateTuned() {
  if (step !== 'sync' || $('#sync-first').hidden || !tuned.length || document.activeElement === $('#tuned-count')) return;
  const { index, x } = headAt(tuned, video.currentTime);
  let row = 0;
  for (let left = index; left >= cur.lines[row].count; row++) left -= cur.lines[row].count;
  const line = cur.lines[row];
  if (shownTuned !== line) {
    shownTuned = line;
    $('#tuned-label').textContent = `${line.via ? `${VIA[line.via]} ` : ''}${lineName(row)}`;
    const count = $('#tuned-count');
    count.disabled = Boolean(cur.song?.printed || cur.written[line.line].groups);
    setNum(count, countAt(line.line));
    $('#tuned-line').replaceChildren(crop(line, '20vh'), element('i', { className: 'head' }));
  }
  const head = $('#tuned-line .head');
  head.hidden = x === null;
  if (x !== null) head.style.left = `${((x - line.x) / line.w) * 100}%`;
}

function playSync() {
  if (player.playing) player.pause();
  else {
    void settleToast();
    if (!syncDone()) {
      const previous = cur.manual ? cur.lines[nextLine() - 1]?.start : cur.first;
      player.seek(resumeFrom ?? Math.max(0, (previous ?? 0) - (cur.manual ? 3 : 2)));
      resumeFrom = null;
    } else if (video.currentTime >= video.duration) player.seek(syncStartTime());
    void player.play();
  }
  renderSync();
}

const barsBefore = (index) => cur.lines.slice(0, index).reduce((sum, { count }) => sum + count, 0);

function tapFirst(time) {
  if (!cur.tempo || cur.first !== null) return;
  const offset = fillGroups(fillFrom)[fillGroup]?.offset ?? 0;
  const first = firstFromTap(cur.lines, fillFrom, time, cur.tempo, offset);
  if (first === null) {
    toast(offset ? '앞의 쉬는 마디가 음악보다 깁니다. 앞 칸과 줄의 마디 수를 확인해 주세요.'
      : '앞의 쉬는 마디가 음악보다 깁니다. 앞 줄의 마디 수를 확인해 주세요.');
    return;
  }
  const restore = syncUndo();
  cur.first = first;
  anchorBars = barsBefore(fillFrom) + offset;
  tune();
  void saveDraft();
  toast(first < -0.3 ? '첫 마디를 짧게 맞췄습니다.' : '첫 박을 맞췄습니다.', restore);
}

function tapLine(start) {
  const next = nextLine();
  if (next < 0) return;
  const previous = cur.lines[next - 1]?.start;
  if (previous != null && start < previous + 0.5) return;
  // 건너뛴 앞 줄을 넣을 수 있도록 0초보다 뒤에서 시작한다.
  if (previous === null && start === 0) return;
  const limit = cur.lines.slice(next + 1).find((line) => line.start !== null)?.start ?? video.duration;
  if (start >= limit) {
    toast('다음 줄이 시작되기 전에 쳐 주세요. 3초 앞에서 다시 들려 드립니다.');
    player.seek(Math.max(0, (previous ?? limit) - 3));
    return;
  }
  const following = nextUntimedLine(cur.lines, next + 1);
  const restore = following < 0 ? syncUndo() : null;
  const { bars, end, ...line } = cur.lines[next];
  cur.lines = cur.lines.with(next, { ...line, start });
  cur.first = cur.lines[0].start;
  cur.changed = true;
  taps.push(next);
  resumeFrom = null;
  if (following < 0 && cur.first === null) fillManualStarts();
  if (following > next + 1) player.seek(Math.max(0, cur.lines[following - 1].start - 3));
  renderSync();
  void saveDraft();
  if (restore) toast('마지막 줄을 맞췄습니다.', restore);
}

function tune(followStart) {
  cur.changed = true;
  retime(cur);
  renderSync(followStart);
}

function changeTempo() {
  const followStart = atSyncStart();
  const bpm = $('#bpm').valueAsNumber;
  const tempo = bpm >= 30 && bpm <= 300 ? { bpm, beats } : null;
  // BPM을 바꾸면 모든 줄을 다시 맞추므로 따로 옮긴 값은 버린다.
  if (tempo?.bpm !== cur.tempo?.bpm || tempo?.beats !== cur.tempo?.beats) cur.lines = cur.lines.map(({ nudge, ...line }) => line);
  cur.tempo = tempo;
  if (cur.tempo) cur.manual = false;
  tune(followStart);
}

function moveFirst(first) {
  if (!cur.tempo && !timed() && cur.lines.slice(1).some(({ start }) => start !== null && start <= first)) return;
  const followStart = atSyncStart();
  if (!cur.tempo) cur.lines = timed() ? shiftLines(cur.lines, first - cur.first)
    : cur.lines.with(0, { ...cur.lines[0], start: first });
  cur.first = first;
  tune(followStart);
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
    const { replaced, media } = song;
    if (replaced) {
      // 새 음원, 마디 시각, 옛 음원 지우기를 한 번에 저장한다. 실패하면 모두 그대로다.
      const { song: old, assets: stored } = await repo.load(song.id);
      const { score: _, tempo: __, draft: ___, ...rest } = old;
      const record = { ...rest, ...score && { score }, ...tempo && { tempo }, mediaId: media.id, loop };
      // 옛 음원만 빼고 모두 남긴다. 다시 그린 악보는 원본 사진(sourceIds)도 곡의 파일이다.
      const assets = [...stored.filter(({ id }) => id !== old.mediaId), media].map(({ id, mime, blob }) => ({ id, mime, blob }));
      await repo.saveSong({ song: record, assets, bars }, old);
    } else await repo.savePractice(song.id, bars, loop, null, { score, tempo });
    scheduleSync();
    const { score: _, tempo: __, draft, ...before } = song.song;
    Object.assign(song, { song: { ...before, loop, ...score && { score }, ...tempo && { tempo }, ...replaced && { mediaId: media.id } }, bars, loop, edit: true, changed: false, replaced: null, freshTiming: false });
    const item = songs.find((item) => item.song.id === song.id);
    item.song.loop = loop;
    item.ready = true;
    if (cur === song) layoutLines(song);
    saved = true;
  } catch (error) {
    if (cur === song) say(saveFailed(error), 'error');
  }
  return saved && cur === song;
}

async function finishSync() {
  applyFirstInput();
  if ((cur.bars.length && !cur.changed) || await complete()) showPractice();
}

on('#sync-play', 'click', playSync);
on('#sync-review-stop', 'click', () => {
  player.pause();
  player.seek(syncStartTime());
  renderSync();
});
on('#sync-stop', 'click', () => {
  resumeFrom = video.currentTime;
  player.pause();
  renderSync();
});
bindRate('sync-', $('#sync-speed'), { rate: () => syncRate, bpm: syncBpm, max: 1, apply: setSyncRate });
function setFillFrom(row, group = 0) {
  fillFrom = row;
  fillGroup = group;
  renderSync();
}
on('#fill-from-less', 'click', () => {
  if (fillGroup > 0) setFillFrom(fillFrom, fillGroup - 1);
  else setFillFrom(fillFrom - 1, Math.max(0, fillGroups(fillFrom - 1).length - 1));
});
on('#fill-from-more', 'click', () => {
  if (fillGroup + 1 < fillGroups(fillFrom).length) setFillFrom(fillFrom, fillGroup + 1);
  else setFillFrom(fillFrom + 1);
});
bindReset($('#fill-from-value'), () => {
  if (!cur.manual || !hasStarts(cur.lines)) setFillFrom(defaultFillFrom());
});
const tapSync = () => {
  if (!player.playing) return;
  if (cur.manual) tapLine(video.currentTime);
  else tapFirst(video.currentTime);
};
on('#pad', 'pointerdown', (event) => {
  event.preventDefault();
  if (event.isPrimary) tapSync();
});
on('#pad', 'click', (event) => { if (event.detail === 0) tapSync(); });
for (const input of document.querySelectorAll('.num')) {
  input.addEventListener('input', () => fitNum(input));
  input.addEventListener('focus', () => {
    const value = input.value;
    input.select();
    requestAnimationFrame(() => {
      if (document.activeElement === input && input.value === value) input.select();
    });
  });
}
bindCount($('#tuned-count'), 'sync', () => shownTuned?.line);
on('#tuned-count', 'focus', () => player.pause());
on('#tuned-count', 'blur', updateTuned);
bindReset($('.num-unit:has(#tuned-count)'), (index) => {
  if (index === undefined || cur.song?.printed || cur.written[index].groups) return;
  const count = firstCount(index);
  if (count !== countAt(index)) resetSync(() => changeCount(count, index));
}, () => shownTuned?.line);
on('#bpm', 'input', () => {
  if (!cur.tempo && !bpmEdited) cur.hand = { lines: cur.lines, manual: cur.manual };
  if (!cur.tempo && timed()) bpmBeforeEdit ??= syncUndo();
  bpmEdited = true;
  changeTempo();
});
on('#bpm', 'blur', () => {
  if (step !== 'sync') return;
  const restore = bpmBeforeEdit;
  bpmBeforeEdit = undefined;
  if (bpmEdited) void saveDraft();
  renderSync();
  if (restore && cur.tempo) toast('모든 줄을 이 BPM으로 다시 맞췄습니다.', restore);
});
on('#bpm', 'keydown', (event) => { if (event.key === 'Enter') $('#bpm').blur(); });
bindReset($('#bpm'), () => {
  const tempo = cur.origin?.tempo;
  if (tempo ? cur.tempo?.bpm === tempo.bpm : !cur.tempo && !bpmEdited) return;
  resetSync(() => {
    $('#bpm').value = tempo?.bpm ?? '';
    bpmEdited = false;
    if (tempo) changeTempo();
    else {
      // 적은 BPM으로 다시 계산한 줄 시각을 적기 전으로 돌린다. 그 사이 고친 마디 수는 남는다.
      const followStart = atSyncStart();
      player.pause(); // BPM이 비면 멈출 버튼도 숨는다.
      const { first } = cur;
      Object.assign(cur, cur.hand ?? { lines: [], manual: false }, { tempo: null });
      setWritten(cur, cur.written);
      if (!hasStarts(cur.lines)) fillFrom = Math.min(fillFrom, maxFillFrom());
      cur.first ??= first;
      tune(followStart);
    }
    void saveDraft();
  });
});
function setBeats(count) {
  beats = count;
  if (cur.tempo || bpmEdited) {
    changeTempo();
    void saveDraft();
  } else renderSync();
}
for (const [id, by] of [['#beats-less', -1], ['#beats-more', 1]]) on(id, 'click', () => setBeats(beats + by));
bindReset($('#beats'), () => {
  const count = cur.origin?.tempo?.beats ?? 4;
  if (beats !== count) resetSync(() => setBeats(count));
});
on('#first', 'focus', () => player.pause());
function applyFirstInput() {
  if (!inSync() || cur.first == null) return;
  const input = $('#first');
  const first = input.valueAsNumber;
  if (validFirst(first, video.duration, cur.tempo ? lowestFirst(cur.tempo) : 0) && first !== Number(cur.first.toFixed(2))) moveFirst(first);
  setNum(input, cur.first.toFixed(2));
}
on('#first', 'blur', applyFirstInput);
on('#first', 'keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  $('#first').blur();
});
for (const [id, by] of [['#first-less', -0.05], ['#first-more', 0.05]]) {
  on(id, 'click', () => moveFirst(Math.max(cur.tempo ? lowestFirst(cur.tempo) : 0, Math.round((cur.first + by) * 1000) / 1000)));
}
bindReset($('.num-unit:has(#first)'), () => {
  const { first } = cur.origin;
  if (cur.first !== first) resetSync(() => moveFirst(first));
});
function syncUndo() {
  const song = cur;
  const old = { ...linesState(cur), changed: cur.changed };
  const oldSync = { beats, fillFrom, fillGroup, taps: [...taps], resumeFrom, syncStart };
  const time = video.currentTime;
  return () => {
    if (!inSync() || cur !== song) return;
    player.pause();
    Object.assign(cur, old);
    enterSync(syncRate);
    ({ beats, fillFrom, fillGroup, taps, resumeFrom, syncStart } = oldSync);
    renderSync();
    player.seek(time);
    void saveDraft();
  };
}

// 실수로 두 번 눌렀으면 고친 값으로 되돌릴 수 있다.
function resetSync(change) {
  const restore = syncUndo();
  change();
  toast(resetMessage, restore);
}

// 맞춘 박자를 지우고 다시 시작한다. 잘못 눌렀으면 되돌릴 수 있다.
function restartSync(change) {
  const hadTiming = cur.first !== null || hasStarts(cur.lines);
  const restore = syncUndo();
  change?.();
  resetStarts();
  if ((cur.tempo || cur.manual) && durationKnown()) playSync();
  else renderSync();
  if (hadTiming) toast('맞춘 박자를 지우고 처음부터 다시 맞춥니다.', restore);
}

function resetStarts() {
  player.pause();
  cur.first = null;
  cur.changed = true;
  cur.lines = cur.lines.map(({ bars, end, nudge, ...line }) => ({ ...line, start: null }));
  taps = [];
  fillFrom = defaultFillFrom();
  fillGroup = 0;
  resumeFrom = syncStart = null;
  void saveDraft();
}

on('#sync-redo', 'click', () => restartSync());
on('#sync-redo-line', 'click', () => {
  const from = cur.lines.indexOf(shownTuned);
  if (cur.tempo || from < 0 || !timed()) return;
  const restore = syncUndo();
  player.pause();
  syncStart = null;
  resumeFrom = from > 0 ? cur.lines[from - 1].start : Math.max(0, shownTuned.start - 3);
  cur.lines = cur.lines.map((line, index) => {
    if (index < from) return line;
    const { bars, end, ...rest } = line;
    return { ...rest, start: null };
  });
  cur.first = cur.lines[0].start;
  cur.manual = cur.changed = true;
  bpmEdited = false;
  $('#bpm').value = '';
  fillFrom = from;
  fillGroup = 0;
  taps = [];
  playSync();
  void saveDraft();
  toast('이 줄부터 다시 맞춥니다.', restore);
});
on('#sync-mode', 'click', () => {
  if (!cur.manual && !cur.tempo && !timed() && (cur.first !== null || cur.edit && hasStarts(cur.lines))) {
    cur.manual = true;
    fillFrom = 0;
    fillGroup = 0;
    taps = cur.first === null ? [] : [0];
    bpmEdited = false;
    $('#bpm').value = '';
    if (durationKnown()) playSync();
    else renderSync();
    return;
  }
  restartSync(() => {
    cur.manual = !cur.manual || timed();
    cur.tempo = null;
    $('#bpm').value = '';
    bpmEdited = false;
  });
});
on('#sync-undo', 'click', () => {
  const index = taps.pop();
  if (index === undefined) return;
  const line = cur.lines[index];
  cur.lines = cur.lines.with(index, { ...line, start: null });
  cur.first = cur.lines[0].start;
  if (!hasStarts(cur.lines)) fillFrom = Math.min(fillFrom, maxFillFrom());
  resumeFrom = Math.max(0, line.start - 3);
  if (player.playing) player.seek(resumeFrom);
  renderSync();
  void saveDraft();
  toast('3초 앞으로 돌아갔습니다. 다시 치세요.');
});
function fillManualStarts() {
  cur.lines = fillStarts(cur.lines, video.duration, beats, fillFrom);
  cur.first = cur.lines[0].start;
}
function sameFill({ song, media, lines, from, meter }) {
  return inSync() && song === cur && media === cur.media && lines === cur.lines &&
    from === fillFrom && meter === beats;
}

function weakTail(lines) {
  for (let i = 0; i + 2 < lines.length; i++) {
    if (lines[i].power >= 0.15) continue;
    const powers = lines.slice(i).map(({ power }) => power).sort((a, b) => a - b);
    const middle = Math.floor(powers.length / 2);
    const median = powers.length % 2 ? powers[middle] : (powers[middle - 1] + powers[middle]) / 2;
    if (median < 0.15) return i;
  }
  return -1;
}

on('#sync-fill', 'click', async () => {
  if (fillJob || !durationKnown() || $('#sync-fill').hidden) return;
  void settleToast();
  const { media, lines } = cur;
  const job = fillJob = { song: cur, media, lines, from: fillFrom, meter: beats };
  const next = nextLine();
  const known = lines.slice(fillFrom, next);
  const rest = lines.slice(next);
  player.pause();
  renderSync();

  const [result] = await Promise.all([
    analyze(media).promise,
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  ]);
  if (fillJob !== job || !sameFill(job)) return;
  fillJob = null;
  if (!durationKnown()) return renderSync();
  const found = result && follow(result.strength, ANALYSIS_FPS, known, rest.map(({ count }) => count), beats);
  const valid = found && found.every(({ start }, i) =>
    start > (i ? found[i - 1].start : known.at(-1).start) && start < video.duration);
  if (valid) {
    cur.lines = [
      ...fillBefore(lines, fillFrom, found.beat * beats), ...known,
      ...rest.map((line, i) => ({ ...line, start: found[i].start })),
    ];
    cur.first = cur.lines[0].start;
    const weak = weakTail(found);
    if (weak >= 0) toast(`${rest[weak].no}번째 줄부터 빠르기가 바뀌는 것 같습니다. 그 줄에서 [${$('#sync-redo-line').textContent}]를 누르세요.`);
  } else {
    fillManualStarts();
    toast('박이 뚜렷하지 않아 친 빠르기로 채웠습니다.');
  }
  cur.changed = true;
  resumeFrom = null;
  renderSync(true);
  void saveDraft();
});

/* ---------- 고치기 ---------- */
function startEdit(fix) {
  $('#fix-dialog').close();
  player.pause();
  if (fix === 'sync') {
    const time = video.currentTime;
    let index = picking && loopRange()?.first;
    if (index == null) {
      index = barAt(time);
      if (time >= endSec(cur.bars, index, video.duration)) index = -1;
    }
    const row = lineOfBar(index);
    syncStart = row < 0 ? null : { row, bar: index - cur.lines[row].first };
  }
  picking = null;
  cur.edit = true;
  cur.changed = false;
  layoutLines(cur);
  cur.origin = { first: cur.first, tempo: cur.tempo };
  if (fix === 'sync') {
    showStep('sync');
    player.seek(syncStartTime());
    return;
  }
  showStep('lines');
  if (fix === 'marks') $('#open-marks').click();
}

function cancelEdit() {
  const { changed, media, replaced } = cur;
  const old = linesState(cur);
  const song = cur;
  const from = step;
  const oldSync = { beats, fillFrom, fillGroup, taps, resumeFrom, syncStart };
  const time = video.currentTime;
  player.pause();
  if (replaced) {
    cur.media = replaced;
    cur.replaced = null;
    mountMedia();
  }
  showPractice();
  if (!changed) return;
  toast('고치던 것은 저장하지 않았습니다.', () => {
    if (cur !== song) return;
    player.pause();
    Object.assign(cur, old, { changed, edit: true, media, replaced });
    showStep(from);
    if (from === 'sync') {
      ({ beats, fillFrom, fillGroup, taps, resumeFrom, syncStart } = oldSync);
      renderSync();
      player.seek(time);
    }
  });
}

on('#open-fix', 'click', () => {
  player?.pause();
  if (menuLoop) {
    menuLoop = rampRate = null;
    setPracticeLoop(playerLoop());
    updateControls();
    updateTime();
  }
  const chart = Boolean(cur.song?.chart);
  const printed = Boolean(cur.song?.printed);
  $('#fix-chart').hidden = !chart && !printed;
  $('#fix-chart').textContent = printed ? '음표 고치기' : '손으로 고치기';
  $('#fix-chart-photo').hidden = !chart;
  $('#fix-redraw').hidden = !canRedraw(cur);
  $('#fix-audio').hidden = !cur.media || chart || Boolean(exerciseSide(cur.song));
  for (const id of ['lines', 'marks']) $(`#fix-${id}`).hidden = chart || printed;
  $('#fix-sync').hidden = !cur.media || chart;
  $('#fix-dialog').showModal();
});
on('#fix-lines', 'click', () => startEdit('lines'));
on('#fix-marks', 'click', () => startEdit('marks'));
on('#fix-sync', 'click', () => startEdit('sync'));

/* ---------- 연습 ---------- */
let picking = null; // 반복할 마디를 고르는 중이면 {anchor, edge}
let choosing = false;
let weakOnly = false;
let weakReturn = null;
let weakAt = 0;
let weakRound = 0;
let weakPicked = [];
let weakParts = [];
let sheetPage = 0; // 재생하지 않을 때 보이는 쪽
let shown = null;
let sheetPortrait;
let currentBar = -1;
let barNumbers = [];
let printed = [];
let barMemos = new Map();
let practicePasses = new Map();
let paperView;
let paperParts;
let paperSeek = false;
const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
const practice = $('#practice');
const practiceHeader = $('#practice > .bar');
const sheet = $('#sheet');
const scrub = $('#scrub');
const scorePass = $('#score-pass');
const loopPasses = $('#loop-passes');
const sheetPager = $('#sheet-pager');
const playToggle = $('#play-toggle');
const speed = $('#speed');
let speedEdit = null;
const weakOnlyButton = $('#weak-only');
const barMenu = $('#bar-menu');
let barTarget = null;
let menuLoop = null; // 마디 메뉴의 평속 반복 또는 앞 마디를 포함한 가속 범위
const loopOptionsKey = 'drum-practice.loop-options';
const savedLoopOptions = readLocal(loopOptionsKey);
let neighbors = savedLoopOptions?.neighbors === true;
const rampFirst = { start: 70, every: 4, step: 5 };
const rampLimits = { start: [25, 95], every: [1, 20], step: [1, 50] };
const ramp = { on: savedLoopOptions?.ramp?.on === true, ...rampFirst };
for (const [key, [min, max]] of Object.entries(rampLimits)) {
  const value = savedLoopOptions?.ramp?.[key];
  if (Number.isInteger(value) && value >= min && value <= max) ramp[key] = value;
}
let rampRate = null; // 빨라지는 중인 지금 빠르기. 저장하는 cur.loop.rate와 따로 둔다.
let rampDone = false;
const currentRate = () => rampRate ?? cur.loop.rate;
$('#loop-neighbors').checked = neighbors;
const delayKey = 'drum-practice.delay';
const delayFirst = 150;
const savedDelay = readLocal(delayKey);
const delay = { on: savedDelay?.on === true, ms: delayFirst };
if (Number.isInteger(savedDelay?.ms) && savedDelay.ms >= 0 && savedDelay.ms <= 500) delay.ms = savedDelay.ms;
const displayHistory = [];
const leadTimers = new Map();
const dotTimers = new Map();
let practiceRange = null;
let wholeRate = null;
let lapRate = null;

function renderBest() {
  const record = $('#practice-best');
  record.textContent = bestText(cur.id);
  record.hidden = !record.textContent;
}

function saveBest(kind, rate) {
  if (rate === null) return;
  const percent = Math.round(rate * 100);
  const record = best[cur.id] ??= {};
  if (percent <= (record[kind] ?? 0)) return;
  record[kind] = percent;
  saveLocal(bestKey, best);
  renderBest();
}

function startRecord(from) {
  if (!cur || practice.hidden || medleyLoad) return;
  const rate = currentRate();
  if (practiceRange) {
    if (lapRate !== null || Math.abs(from - practiceRange.a) <= 0.02) lapRate = Math.min(lapRate ?? rate, rate);
  } else if (!medley && (wholeRate !== null || from <= cur.bars[0].start + 1e-6)) {
    wholeRate = Math.min(wholeRate ?? rate, rate);
  }
}

// 지금 치는 것: 곡, 마디, 빠르기
function practiceEntry() {
  const weak = weakView() && Boolean(weakParts[weakAt]);
  let range = weak ? weakParts[weakAt] : hasLoop() && practiceReady() ? loopRange() : null;
  if (!weak && range?.first === 0 && range.last === cur.bars.length - 1) range = null;
  const pass = range ? passName(barNumbers, range.first) : '';
  const rate = currentRate();
  const bpm = originalBpm(cur.tempo, cur.lines);
  return {
    id: cur.id, name: cur.title, bars: range ? rangeName(range) : '전곡',
    ...pass && { pass },
    ...weak && { weak }, ...bpm ? { bpm: Math.round(bpm * rate) } : { rate: Math.round(rate * 100) },
  };
}

let tickedAt = performance.now();
let loops = 0; // 미리 듣기에서 지난 시간
function tick() {
  const now = performance.now();
  const sec = Math.min(2, (now - tickedAt) / 1000);
  tickedAt = now;
  showChain();
  if (document.hidden) return;
  if (cur && !practice.hidden && !medleyLoad && player?.playing && !(menuLoop?.range && player.counting)) note(practiceEntry(), sec, 0);
  else if (preview && currentDrill() && !chartEdit) {
    const drill = currentDrill();
    const length = preview.loopEnd - preview.loopStart;
    loops += sec;
    note({ id: drillWork.preset ? presetKey(drillWork.preset, drillWork.at) : 'video', name: drillName(drillWork, drillWork.at), bpm: drill.bpm }, sec, loops >= length ? 1 : 0);
    if (loops >= length) loops -= length;
  } else loops = 0;
}

function setPracticeLoop(loop, reset = false) {
  const range = loop.a !== null && loop.b !== null && loop.a < loop.b ? loop : null;
  if (range?.a !== practiceRange?.a || range?.b !== practiceRange?.b) lapRate = null;
  if (range || medley) wholeRate = null;
  practiceRange = range;
  if (player.playing) {
    if (lapRate !== null) lapRate = Math.min(lapRate, loop.rate);
    if (wholeRate !== null) wholeRate = Math.min(wholeRate, loop.rate);
  }
  player.setLoop(loop, reset);
}

function showLead(beat) {
  $('#lead').textContent = beat || '';
  $('#lead').hidden = !beat;
}

function clearCues(pending, showLatest = false) {
  const latest = [...pending.values()].at(-1);
  for (const timer of pending.keys()) clearTimeout(timer);
  pending.clear();
  if (showLatest) latest?.();
}

function delayCue(pending, show, value) {
  if (!delay.on || !delay.ms) return show(value);
  const paint = () => show(value);
  const timer = setTimeout(() => {
    pending.delete(timer);
    paint();
  }, delay.ms);
  pending.set(timer, paint);
}

function clearLead() {
  clearCues(leadTimers);
  if (!$('#lead').hidden) showLead(0);
}

function clearDisplay() {
  displayHistory.length = 0;
  clearLead();
}

function displayTime() {
  const time = player.time;
  if (!player.playing) clearDisplay();
  if (!delay.on || !player.playing) return time;
  const at = performance.now();
  displayHistory.push({ at, time });
  while (displayHistory[0].at < at - 1000) displayHistory.shift();
  return (displayHistory.findLast((sample) => sample.at <= at - delay.ms) ?? displayHistory[0]).time;
}

const viewOf = () => cur.media && (medley || weakOnly) ? 'weak' : 'page';
const weakView = () => viewOf() === 'weak' && !choosing && Boolean(weakParts.length);
const onPaper = () => viewOf() === 'page' || choosing;

const effectiveLoop = () => menuLoop?.range ? { ...cur.loop, ...menuLoop.range } : cur.loop;
const hasLoop = () => {
  const { a, b } = effectiveLoop();
  return viewOf() !== 'weak' && a !== null && b !== null && a < b;
};
const activeRamp = () => hasLoop() && (menuLoop ? Boolean(menuLoop.range) : ramp.on);
const betweenBars = (a, b = a) => ({ first: Math.min(a, b), last: Math.max(a, b) });
const savedRange = () => cur.loop.a !== null && cur.loop.b !== null
  ? barsForRange(cur.bars, cur.loop.a, cur.loop.b, practiceDuration()) : null;
const loopRange = () => picking ? (picking.anchor === null ? null : betweenBars(picking.anchor, picking.edge ?? picking.anchor))
  : hasLoop() ? (menuLoop?.bars ?? savedRange()) : null;
const pickedRange = ({ first, last }) => neighbors
  ? { first: hasBarTime(first - 1) ? first - 1 : first, last: hasBarTime(last + 1) ? last + 1 : last }
  : { first, last };

function playerLoop() {
  const loop = { ...effectiveLoop(), prepSec: 0 };
  if (!activeRamp()) {
    rampRate = null;
    rampDone = false;
  }
  if (choosing) return { ...loop, a: null, b: null };
  if (activeRamp()) {
    rampRate ??= ramp.start / 100;
    return { ...loop, rate: rampRate, ramp: { every: ramp.every, step: ramp.step / 100, max: 1 }, requireLead: Boolean(menuLoop?.range) };
  }
  if (!weakView()) return loop;
  const range = ({ first, last }) => ({ a: cur.bars[first].start, b: practiceReady() ? endSec(cur.bars, last, practiceDuration()) : null });
  const next = weakParts[weakAt + 1] ?? (medley?.ids.length > 1 ? null : weakParts[0]);
  // 네 번 뒤 옮겨 갈 때는 첫 박이 한 번 더 나기 전에 넘어간다.
  const moves = weakParts.length > 1 || medley?.ids.length > 1;
  return { ...loop, ...range(weakParts[weakAt]), rounds: moves ? 4 : 0, next: moves && next ? range(next) : null };
}

const weakIndices = ({ bars, pages }, points) => weakBars(bars, pages.map(({ id }) => id), points);

function layoutWeak(points) {
  weakPicked = weakIndices(cur, points);
  weakParts = weakSections(weakPicked);
}

function resumeMedley() {
  if (!medleyResume || !practiceReady()) return false;
  medleyResume = false;
  void player.play();
  return true;
}

function skipMedleySong() {
  const { at, ids } = medley;
  ids.splice(at, 1);
  void nextMedley(at % (ids.length || 1));
}

async function nextMedley(at = ((medleyLoad ?? medley).at + 1) % medley.ids.length) {
  const session = medley;
  const request = medleyLoad = { at };
  speedEdit = grip = null;
  medleyResume ||= Boolean(player?.playing);
  player?.pause();
  if (cur) updateControls();
  while (session.ids.length) {
    const id = session.ids[request.at];
    const next = id === cur?.id ? cur : await loadSong(id).catch(() => null);
    if (medleyLoad !== request) {
      if (next && next !== cur) void closeLoadedSong(next);
      return;
    }
    if (next?.bars.length && weakIndices(next, next.loop.weak ?? []).length) {
      const previous = cur;
      session.at = request.at;
      cur = next;
      mountMedia();
      medleyLoad = null;
      showPractice();
      if (previous && previous !== next) void closeLoadedSong(previous);
      if (resumeMedley()) updateControls();
      return;
    }
    if (next && next !== cur) void closeLoadedSong(next);
    session.ids.splice(request.at, 1);
    request.at %= session.ids.length || 1;
    session.at = session.ids.indexOf(cur?.id);
  }
  const closed = goHome();
  if (closed) void closeLoadedSong(closed);
  toast('약한 부분을 열 수 없습니다. 다시 시도해 주세요.');
}

on('#weak-all', 'click', () => {
  if (opening || medley) return;
  const ids = weakSongs().map(({ song }) => song.id);
  if (!ids.length) return;
  void settleToast();
  medley = { ids, at: 0 };
  void nextMedley(0);
});

function showPractice(time) {
  closeBarMenu();
  void settleToast();
  step = null;
  cur.edit = false;
  hidePen();
  picking = null;
  weakOnly = choosing = false;
  weakReturn = null;
  menuLoop = null;
  weakAt = weakRound = sheetPage = 0;
  layoutWeak(cur.loop.weak ?? []);
  choosing = viewOf() === 'weak' && !weakParts.length;
  weakOnlyButton.hidden = !cur.media || Boolean(medley);
  $('#open-fix').hidden = Boolean(medley) || (!cur.media && !cur.song.printed);
  $('#open-fix').disabled = false;
  $('#add-audio').hidden = Boolean(cur.media);
  practice.classList.toggle('no-audio', !cur.media);
  $('#practice-title').textContent = cur.title;
  renderBest();
  practiceRange = wholeRate = lapRate = rampRate = null;
  rampDone = false;
  clearDisplay();
  showScreen('practice');
  if (!cur.media) {
    practice.classList.remove('playing-full');
    playToggle.disabled = true;
    $('#tip').textContent = '음원을 넣으면 첫 박과 마디를 맞출 수 있습니다.';
    shown = null;
    updateTime();
    sheet.scrollTop = 0;
    $('#practice-title').focus();
    return;
  }
  if (practiceSoundSong !== cur || practiceSoundMedia !== cur.media) {
    practiceSoundSong = cur;
    practiceSoundMedia = cur.media;
    exerciseMode = 'mixed';
    mixWhy = '';
    if (requiresPracticeClick()) {
      if (cur.media.mime.startsWith('video/')) mixWhy = videoMixHelp;
      else if (video.error) mixWhy = musicMixHelp;
      if (mixWhy) exerciseMode = 'click';
    }
  }
  layoutPractice();
  applyClick();
  const loop = playerLoop();
  setPracticeLoop(loop);
  const start = time ?? (weakView() || hasLoop() ? loop.a : 0);
  sheetPage = pageAtTime(start);
  player.seek(start);
  updateControls();
  updateTime();
  if (clickDialog.open || requiresPracticeClick()) checkMix();
  sheet.scrollTop = 0;
  $('#practice-title').focus();
}

function layoutPractice() {
  layoutLines(cur, practiceReady() ? practiceDuration() : Infinity);
  barNumbers = cur.lines.flatMap(({ nums }) => nums);
  printed = printedBars(cur.written, barNumbers, cur.bars);
  layoutBarMemos();
  practicePasses = repeatPasses(cur.written, cur.lines, printed);
  paperParts = null;
  shown = null;
}

function layoutBarMemos() {
  barMemos = new Map();
  for (const memo of cur.song.barMemos ?? []) {
    const index = barForPoint(cur.bars, cur.song.pageIds, memo);
    if (index < 0) continue;
    const num = barNumbers[index];
    const before = barMemos.get(num);
    barMemos.set(num, before ? `${before}\n${memo.text}` : memo.text);
  }
}

const lineOfBar = (index) => cur.lines.findLastIndex(({ first }) => first <= index);
// Safari는 멈춘 채 옮긴 자리를 몇 ms 앞으로 알려 줄 수 있다. 재생 중에는 반복 끝에서 다음 마디로 넘어가지 않게 좁게 본다.
const timeSlack = () => player.playing ? 1e-6 : 0.02;
const barAt = (time, bars = cur.bars) => bars.findLastIndex(({ start }) => start <= time + timeSlack());

// 지금 치는 마디와 막대의 가로 자리. 치는 마디가 없으면 x는 null이다.
function headAt(bars, time) {
  const index = Math.max(0, barAt(time, bars));
  const bar = bars[index];
  const end = practiceReady() ? endSec(bars, index, practiceDuration()) : 0;
  const active = time >= bar.start - timeSlack() && time < end;
  // 첫 박을 0초보다 당겼으면 잘린 앞은 이미 지나간 것으로 친다.
  // 마디 하나짜리 첫 줄이나 좁게 인쇄된 첫 칸은 못갖춘마디라 칸 전체를 지나간다.
  const pickup = (cur.written[0] ?? cur.song?.score?.lines[0])?.count === 1 || (bars[1] && bar.w < bars[1].w * 0.75);
  let from = bar.start;
  if (!index && !pickup && bar.start === 0 && cur.tempo && bars[1] && practiceReady()) {
    from = Math.min(0, end - (endSec(bars, 1, practiceDuration()) - bars[1].start));
  }
  return { index, x: active ? bar.x + (bar.w * Math.max(0, time - from)) / (end - from) : null };
}

function hitBar(bar, box, num, index) {
  const hit = element('button', { type: 'button', className: 'hit-bar' });
  Object.assign(hit.dataset, { bar: index, num });
  Object.assign(hit.style, {
    left: `${((bar.x - box.x) / box.w) * 100}%`, width: `${(bar.w / box.w) * 100}%`,
    top: `${((bar.y - box.y) / box.h) * 100}%`, height: `${(bar.h / box.h) * 100}%`,
  });
  decorateBar(hit);
  if (barMenu.open && barTarget?.num === num) hit.classList.add('held');
  return hit;
}

function decorateBar(hit) {
  const num = Number(hit.dataset.num);
  hit.classList.toggle('is-weak', printed[num - 1]?.positions.some((i) => weakPicked.includes(i)) ?? false);
  const text = barMemos.get(num);
  const label = hit.querySelector('.bar-memo');
  if (!text) label?.remove();
  else if (label) {
    if (label.textContent !== text) label.textContent = text;
  }
  else hit.append(element('span', { className: 'bar-memo', textContent: text, ariaHidden: 'true' }));
  hit.ariaLabel = `${num}번 마디${hit.classList.contains('is-weak') ? ', 약한 마디' : ''}${text ? `, 메모 ${text}` : ''}`;
}

function rangeName({ first, last }, numbers = barNumbers) {
  const runs = barRuns(numbers.slice(first, last + 1));
  return `${runs.map(({ first, last }) => first === last ? first : `${first}–${last}`).join(' → ')}번 마디`;
}

function drawWeak() {
  const { lines, bars } = cur;
  const parts = weakParts.map(({ first, last }) =>
    lines.slice(lineOfBar(first), lineOfBar(last) + 1).map((line) => {
      const from = Math.max(first, line.first);
      const items = bars.slice(from, Math.min(last + 1, line.first + line.count));
      const x = Math.min(...items.map((bar) => bar.x));
      const w = Math.max(...items.map((bar) => bar.x + bar.w)) - x;
      return { line, from, items, box: { pageId: line.pageId, x, y: line.y, w, h: line.h } };
    }));
  const widest = Math.max(...lines.map(({ w }) => w));
  const maxWidth = Math.max(...parts.flat().map(({ box }) => box.w));
  const k = maxWidth <= widest / 2 + 1e-9 ? 2 : 1;
  const cards = parts.map((rows, i) => {
    const width = Math.max(...rows.map(({ box }) => box.w));
    const card = element('div', { className: 'weak-card' }, element('small', { textContent: rangeName(weakParts[i]) }));
    const fraction = k * width / widest;
    card.style.width = `calc(2 * var(--weak-pad) + (100% - var(--weak-gap) - 4 * var(--weak-pad)) * ${fraction})`;
    for (const { line, from, items, box } of rows) {
      const row = element('div', { className: 'ln' }, crop(box), ...items.map((bar, j) =>
        hitBar({ ...bar, y: line.y, h: line.h }, box, line.nums[from - line.first + j], from + j)), inkLayer(line.pageId, box));
      row.style.width = `${100 * box.w / width}%`;
      card.append(row);
    }
    return card;
  });
  sheet.replaceChildren(...cards);
  const height = sheet.clientHeight - 2 * parseFloat(getComputedStyle(sheet).paddingTop);
  // 제목, 여백, 줄 사이 간격을 뺀 높이에 모든 카드의 악보를 같은 비율로 맞춘다.
  const scale = Math.min(1, ...cards.map((card) => {
    const scoreHeight = [...card.querySelectorAll('.ln')].reduce((sum, row) => sum + row.getBoundingClientRect().height, 0);
    const fixedHeight = card.getBoundingClientRect().height - scoreHeight;
    return Math.max(0, height - fixedHeight - 1) / scoreHeight;
  }));
  if (scale < 1) {
    for (const card of cards) card.style.width = card.style.width.replace(/[\d.]+\)$/, (fraction) => `${parseFloat(fraction) * scale})`);
  }
  markWeakCard();
}

function markWeakCard(scroll = false) {
  for (const [i, card] of [...sheet.children].entries()) {
    const active = i === weakAt;
    card.classList.toggle('on', active);
    card.ariaCurrent = active ? 'true' : null;
    if (active && scroll) card.scrollIntoView({ block: 'nearest' });
  }
}

function paperGeometry(portrait) {
  const { pages, written, lines } = cur;
  const boxes = new Map(written.map((line) => [line.id, [line, ...(line.cells ?? [])]]));
  for (const line of lines) for (const bar of line.bars) boxes.get(line.id).push(bar);
  const bounds = written.map((line) => {
    const { id, pageId } = line;
    const items = boxes.get(id);
    const x = Math.min(...items.map((box) => box.x));
    const y = Math.min(...items.map((box) => box.y));
    // 마디 사이에서만, 양쪽에 두 마디 이상 남게 자른다. 어느 마디 칸을 가로지르는 곳은 뺀다.
    const starts = portrait ? [] : [...new Set(items.slice(1).map((box) => box.x))];
    const tail = cur.song.chart && line.count === 3 ? 1 : 2;
    const cuts = starts.filter((cut) => starts.filter((start) => start < cut).length >= 2 && starts.filter((start) => start >= cut).length >= tail &&
      !items.slice(1).some((box) => box.x < cut - 0.005 && box.x + box.w > cut + 0.005) &&
      !(line.groups && groupsOf(line).some((group) => group.x < cut - 0.005 && group.x + group.w > cut + 0.005)));
    return { id, line: id, pageId, x, y, cuts, w: Math.max(...items.map((box) => box.x + box.w)) - x,
      h: Math.max(...items.map((box) => box.y + box.h)) - y };
  });
  const full = pages.map(({ id, ratio }) => ({ id, ratio, lines: bounds.filter((line) => line.pageId === id) }));
  if (portrait) return { portrait, bounds, full };
  const halves = splitLines(bounds);
  const halved = halves.map((strip) => ({ id: strip.id, ratio: pages.find(({ id }) => id === strip.pageId).ratio, lines: [strip] }));
  halved.sort((a, b) => pages.findIndex(({ id }) => id === a.lines[0].pageId) - pages.findIndex(({ id }) => id === b.lines[0].pageId));
  return { portrait, bounds, full, halves, halved };
}

function paperPage(pageId, box, hits) {
  const page = cur.pages.find(({ id }) => id === pageId);
  const image = element('img', { src: page.image.src, alt: '', decoding: 'sync', draggable: false });
  Object.assign(image.style, {
    width: `${100 / box.w}%`, height: `${100 / box.h}%`,
    left: `${-100 * box.x / box.w}%`, top: `${-100 * box.y / box.h}%`,
  });
  const node = element('div', { className: 'page' }, image,
    ...hits.map(({ bar, num, i }) => hitBar(bar, box, num, i)), inkLayer(pageId, box));
  node.style.aspectRatio = box.w * box.ratio / box.h;
  return node;
}

function drawPaper(split) {
  const { bounds, full, halves, halved } = paperParts;
  const pagesWithLines = split ? halved : full;
  const strips = split ? halves : bounds;
  const stack = element('div', { className: 'paper-stack' });
  const { crops, rows } = paperLayout(pagesWithLines, 1, 1);
  const hits = new Map(crops.map((box) => [box.id, []]));
  const stripOf = ({ line, box }) => {
    const middle = box.x + box.w / 2;
    return strips.find((strip) => strip.line === line && middle < strip.x + strip.w) ?? strips.findLast((strip) => strip.line === line);
  };
  const printedRows = [];
  for (const [index, bar] of printed.entries()) {
    const row = split ? stripOf(bar).id : bar.line;
    printedRows.push(row);
    hits.get(split ? row : bar.box.pageId).push({ row, bar: bar.box, num: index + 1, i: bar.positions[0] ?? -1 });
  }
  for (const box of crops) {
    const pageId = split ? strips.find(({ id }) => id === box.id).pageId : box.id;
    stack.append(paperPage(pageId, box, hits.get(box.id)));
  }
  const rowOf = (i) => printedRows[barNumbers[i] - 1];
  const order = new Map(rows.map(({ id }, i) => [id, i]));
  sheet.replaceChildren(element('div', { className: 'paper-clip' }, stack));
  sheet.scrollTop = 0;
  paperView = { stack, pages: pagesWithLines, crops, strips, hits, split, rowOf, order, scrollTop: 0, row: -1 };
  currentBar = undefined;
  markLoop();
}

// 폭에 막혀 작게 보여서, 줄을 반으로 자르면 확실히 커질 때만 자른다. 낮은 화면은 높이에 막혀 여기 걸리지 않는다.
function splitPaper() {
  // 스크롤바가 생겨도 같은 폭으로 판단한다.
  const { offsetWidth: width, clientHeight: height } = sheet;
  // 반복을 고르는 도구가 나타날 때는 보던 모양을 유지하고, 화면을 돌리면 다시 판단한다.
  if (paperParts.width !== width || (!picking && !choosing && paperParts.height !== height)) {
    const { full, halved, bounds, halves } = paperParts;
    const split = halves.length > bounds.length && splitFits(full, halved, width, height);
    Object.assign(paperParts, { width, height, split });
  }
  return paperParts.split && (player.playing || !hiddenByStrips(paperParts.halves));
}

// 줄 없는 쪽(표지 등)이나 조각 밖 필기가 있으면 멈췄을 때는 쪽 그대로 보인다. 안 보이면 없어진 것처럼 보인다.
function hiddenByStrips(strips) {
  if (cur.pages.some(({ id }) => !strips.some((strip) => strip.pageId === id))) return true;
  return cur.pages.some(({ id, ratio }) => inkOf(cur, id).some(({ points }) => points.some(([px, py]) => {
    const x = px / INK_WIDTH;
    const y = py * ratio / INK_WIDTH;
    return !strips.some((strip) => strip.pageId === id && x >= strip.x - 0.02 && x <= strip.x + strip.w + 0.02 &&
      y >= strip.y - 0.02 && y <= strip.y + strip.h + 0.02);
  })));
}

function sizePaper(portrait) {
  const { clientWidth: width, clientHeight: height } = sheet;
  if (paperView.width === width && paperView.height === height && paperView.portrait === portrait) return false;
  paperView.motion?.cancel();
  const { crops, rows, scale } = paperLayout(paperView.pages, width, height, portrait);
  for (const [i, box] of crops.entries()) paperView.stack.children[i].style.width = `${box.w * scale}px`;
  Object.assign(paperView, { width, height, portrait, rows, scale });
  return true;
}

// 돌아간 곳으로 넘어갈 때 화면이 휙 바뀌지 않게, 방금 보던 모습을 위에 얹고 천천히 걷는다.
function dissolvePaper() {
  if (reducedMotion?.matches) return;
  const view = sheet.getBoundingClientRect(), at = paperView.stack.getBoundingClientRect();
  const copy = paperView.stack.cloneNode(true);
  for (const extra of copy.querySelectorAll('.hit-bar, .group-progress')) extra.remove();
  Object.assign(copy.style, { position: 'absolute', left: `${at.left - view.left}px`, top: `${at.top - view.top}px`, width: `${at.width}px` });
  const ghost = element('div', { className: 'paper-ghost' }, copy);
  Object.assign(ghost.style, { left: `${view.left}px`, top: `${view.top}px`, width: `${view.width}px`, height: `${view.height}px` });
  sheet.after(ghost);
  ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 700, easing: 'ease-in-out', fill: 'forwards' })
    .finished.then(() => ghost.remove(), () => ghost.remove());
}

// 돌아가는 곳을 알리는 파란 테두리
function paperFrame(top, height, width) {
  const frame = element('div', { className: 'paper-frame' });
  Object.assign(frame.style, { top: `${top}px`, height: `${height}px`, width: `${width}px` });
  return frame;
}

function showPaperPreview(next, now, resized) {
  const { preview, stack, split, strips, crops, scale, hits, rows, order, rowOf } = paperView;
  if (preview?.next === next && (!preview || !resized)) return false;
  preview?.node.remove();
  stack.style.paddingBottom = '';
  paperView.preview = null;
  if (next === undefined) return Boolean(preview);

  // 돌아간 곳부터 이어 칠 두 줄을 지금 줄 뒤에 붙인다. 첫 줄은 돌아간 마디부터 보인다.
  const top = rows[order.get(rowOf(now))].bottom;
  const node = element('div', { className: 'paper-preview' });
  let from = next, height = 0, inset = 0, width = 0;
  for (let n = 0; n < 2 && cur.bars[from]; n++) {
    const strip = strips.find(({ id }) => id === rowOf(from));
    const crop = crops.find(({ id }) => id === (split ? strip.id : strip.pageId));
    const neighbors = strips.filter((row) => row.pageId === strip.pageId && row !== strip);
    const y = split ? crop.y : Math.max(crop.y, strip.y - 0.03,
      ...neighbors.filter((row) => row.y + row.h <= strip.y).map((row) => row.y + row.h));
    const bottom = split ? crop.y + crop.h : Math.min(crop.y + crop.h, strip.y + strip.h + 0.03,
      ...neighbors.filter((row) => row.y >= strip.y + strip.h).map((row) => row.y));
    const box = { ...crop, y, h: bottom - y };
    let after = from + 1;
    while (cur.bars[after] && rowOf(after) === strip.id) after++;
    const first = from;
    const buttons = hits.get(crop.id).filter(({ row }) => row === strip.id).map((hit) => ({
      ...hit, i: playablePositions(hit.num).find((i) => i >= first && i < after) ?? nearestBar(hit.num, first),
    }));
    const page = paperPage(strip.pageId, box, buttons);
    page.style.width = `${box.w * scale}px`;
    const skip = (cur.bars[from].x - box.x) / box.w;
    if (!n) {
      inset = (strip.y - y) * scale / box.ratio;
      if (skip > 0.08) page.style.clipPath = `inset(0 0 0 ${100 * skip - 0.5}%)`;
    }
    node.append(page);
    width ||= box.w * scale;
    height += box.h * scale / box.ratio;
    from = after;
  }
  const end = top + height;
  node.style.top = `${top}px`;
  // 덮지 않고 끼워 넣는다: 원래 악보의 아랫부분을 붙인 줄 뒤에 다시 이어, 그만큼 밀려 내려가 보이게 한다.
  const full = stack.getBoundingClientRect().height;
  const copy = stack.cloneNode(true);
  for (const extra of copy.querySelectorAll('.hit-bar, .group-progress, .paper-frame')) extra.remove();
  copy.style.marginTop = `${-top}px`;
  node.append(element('div', { className: 'paper-rest' }, copy), paperFrame(0, height, width));
  stack.style.paddingBottom = `${height}px`;
  stack.append(node);
  paperView.preview = { next, node, end, inset, width };
  return true;
}

// 다음 줄로 넘어가기 한 박 앞에서 떠나 한 박 뒤에 멈춘다. lead는 그 한 박(초)이고, 아주 빠르거나 느린 곡은 누른다.
function paperAhead(index, time) {
  const beat = (endSec(cur.bars, index, practiceDuration()) - cur.bars[index].start) / (cur.tempo?.beats ?? 4) / currentRate();
  const lead = Math.min(1.2, Math.max(0.35, beat)) || 0.35;
  const range = loopRange();
  const next = range && index === range.last ? range.first : index + 1;
  const left = (endSec(cur.bars, index, practiceDuration()) - time) / currentRate();
  return { index: !paperSeek && cur.bars[next] && time >= cur.bars[index].start && left <= lead ? next : index, lead };
}

function scrollPaper(top, lead) {
  const animate = lead > 0;
  if (animate && Math.abs(top - sheet.scrollTop) < 0.5) return;
  const before = paperView.stack.getBoundingClientRect().top;
  paperView.motion?.cancel();
  sheet.scrollTop = top;
  paperView.scrollTop = sheet.scrollTop;
  const by = before - paperView.stack.getBoundingClientRect().top;
  if (animate && Math.abs(by) >= 0.5 && !reducedMotion?.matches) {
    paperView.motion = paperView.stack.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }],
      { duration: 2000 * lead, easing: 'cubic-bezier(0.45, 0.05, 0.55, 0.95)' });
  }
}

function followPaper(now, time, portrait) {
  if (pen) return; // 쓰는 동안에는 악보를 움직이지 않고, 펜을 떼면 따라간다.
  const ahead = player.playing ? paperAhead(now, time) : { index: now, lead: 0 };
  if (!player.playing) paperView.motion?.cancel();
  const layoutPortrait = portrait && !paperView.split;
  const resized = sizePaper(layoutPortrait);
  const { preview, rowOf, order } = paperView;
  let next;
  if (!portrait && player.playing && !hasLoop() && !picking && !choosing && time >= cur.bars[now].start) {
    // 돌아가기 두 마디 전부터 붙여 둔다. 갈 줄이 이미 다 보이면 붙이지 않는다.
    for (let last = now; last <= now + 1 && cur.bars[last + 1]; last++) {
      const step = order.get(rowOf(last + 1)) - order.get(rowOf(last));
      if ((step < 0 || step > 1) && hasBarTime(last + 1)) {
        const row = paperView.rows[order.get(rowOf(last + 1))];
        if (preview?.next === last + 1 || row.top < sheet.scrollTop - 0.5 || row.bottom > sheet.scrollTop + paperView.height + 0.5) next = last + 1;
        break;
      }
    }
  }
  // 붙여 둔 줄에서 원래 자리로 넘어가는 순간
  const landing = player.playing && !paperSeek && !resized && preview?.next === now ? true : undefined;
  if (landing !== undefined) dissolvePaper();
  const previewChanged = showPaperPreview(next, now, resized);
  // 돌아간 곳에 들어서면 테두리만 천천히 사라진다.
  if (landing !== undefined) {
    const at = paperView.order.get(paperView.rowOf(now));
    const first = paperView.rows[at], last = paperView.rows[at + 1] ?? first;
    const frame = paperFrame(first.top, last.bottom - first.top, preview.width);
    paperView.stack.append(frame);
    frame.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 2500, fill: 'forwards' }).finished.then(() => frame.remove(), () => {});
  }
  const index = next === undefined && landing === undefined ? ahead.index : now;
  const row = paperView.order.get(paperView.rowOf(index));
  const changed = row !== paperView.row;
  paperView.row = row;
  if (!changed && !resized && !paperSeek && !previewChanged) return;
  // 반복을 고르는 동안 도구가 나타나 높이가 바뀌어도 보던 곳에 둔다.
  if (!layoutPortrait && (picking || choosing) && !changed && !paperSeek) return;
  // 멈춰서 마디를 눌렀을 때 그 줄이 이미 다 보이면 움직이지 않는다.
  const shownRow = paperView.rows[row];
  if (!player.playing && !resized && shownRow.top >= sheet.scrollTop - 0.5 && shownRow.bottom <= sheet.scrollTop + paperView.height + 0.5) return;
  const range = paperSeek ? null : loopRange();
  let loop;
  if (range && index >= range.first && index <= range.last) {
    // 연주 순서의 줄을 모두 모은다. 도돌이표를 넘으면 화면에서는 뒤 마디가 위에 있다.
    const rows = Array.from({ length: range.last - range.first + 1 },
      (_, i) => paperView.rows[paperView.order.get(paperView.rowOf(range.first + i))]);
    loop = { top: Math.min(...rows.map(({ top }) => top)), bottom: Math.max(...rows.map(({ bottom }) => bottom)) };
  }
  // 마디를 누를 때는 움직이는 중에도 실제로 보이는 위치를 기준으로 삼는다.
  const top = paperSeek && paperView.motion?.playState === 'running'
    ? sheet.getBoundingClientRect().top - paperView.stack.getBoundingClientRect().top : sheet.scrollTop;
  const max = sheet.scrollHeight - paperView.height;
  let target = paperScroll(paperView.rows, row, {
    top, height: paperView.height, max, loop,
  });
  if (paperView.preview) target = Math.min(max, Math.max(target, Math.min(shownRow.top, paperView.preview.end - paperView.height)));
  scrollPaper(target, resized || paperSeek || landing !== undefined ? 0 : ahead.lead);
}

// 멈춰 있을 때 보이는 부분: 줄과 마디, 펜으로 쓴 것이 들어가는 만큼. 사진의 빈 여백은 뺀다.
function pageCrop({ id, ratio }) {
  const ink = inkOf(cur, id).flatMap(({ points }) => points.map(([x, y]) => ({ x: x / INK_WIDTH, y: y * ratio / INK_WIDTH, w: 0, h: 0 })));
  const items = [...cur.written.filter((line) => line.pageId === id).flatMap((line) => [line, ...(line.cells ?? [])]), ...cur.bars.filter((bar) => bar.pageId === id)];
  // 줄이 없는 쪽(표지)은 쪽 전체를 보인다. 필기만 있다고 그 부분만 키우지 않는다.
  if (!items.length) return { x: 0, y: 0, w: 1, h: 1 };
  items.push(...ink);
  const x = Math.max(0, Math.min(...items.map((box) => box.x)) - 0.02);
  const y = Math.max(0, Math.min(...items.map((box) => box.y)) - 0.02);
  return { x, y, w: Math.min(1, Math.max(...items.map((box) => box.x + box.w)) + 0.02) - x,
    h: Math.min(1, Math.max(...items.map((box) => box.y + box.h)) + 0.02) - y };
}

function drawSheet(first, split, portrait) {
  cancelBarHold(true);
  shown = first;
  sheetPortrait = portrait;
  sheet.classList.toggle('whole', onPaper());
  sheet.classList.toggle('continuous', first === 'paper');
  sheet.classList.toggle('weak', weakView());
  const { pages } = cur;
  sheetPager.hidden = !pages[first] || pages.length < 2;
  $('#sheet-number').textContent = `${sheetPage + 1} / ${pages.length}쪽`;
  $('#sheet-prev').disabled = sheetPage === 0;
  $('#sheet-next').disabled = sheetPage === pages.length - 1;
  if (first === 'paper') return drawPaper(split);
  paperView = null;
  if (weakView()) {
    sheet.classList.remove('pick');
    return drawWeak();
  }
  const style = getComputedStyle(sheet);
  const width = sheet.clientWidth - parseFloat(style.paddingLeft) * 2;
  const height = sheet.clientHeight - parseFloat(style.paddingTop) * 2;
  const page = pages[first];
  const crop = portrait ? { x: 0, y: 0, w: 1, h: 1 } : pageCrop(page);
  const image = element('img', { src: page.image.src, alt: '', decoding: 'sync', draggable: false });
  const box = element('div', { className: 'page' }, image);
  if (!portrait) {
    Object.assign(image.style, {
      position: 'absolute', maxWidth: 'none', width: `${100 / crop.w}%`, height: `${100 / crop.h}%`,
      left: `${-100 * crop.x / crop.w}%`, top: `${-100 * crop.y / crop.h}%`,
    });
    box.style.overflow = 'hidden';
  }
  const ratio = page.ratio * crop.w / crop.h;
  box.style.width = `${Math.min(width, height * ratio)}px`;
  box.style.aspectRatio = ratio;
  // 여러 번 치는 마디도 악보에는 한 번만 있다.
  for (const [index, bar] of (cur.media ? printed : []).entries()) {
    if (bar.box.pageId === page.id) box.append(hitBar(bar.box, crop, index + 1, bar.positions[0] ?? -1));
  }
  box.append(inkLayer(page.id, crop));
  sheet.replaceChildren(box);
  if (cur.media) markLoop();
  else sheet.classList.remove('pick');
}

function markLoop() {
  const range = loopRange();
  const inside = new Set(range ? barNumbers.slice(range.first, range.last + 1) : []);
  const preview = pull && pull.song === cur ? pull.weak : null;
  sheet.classList.toggle('pick', choosing || Boolean(picking));
  for (const hit of sheet.querySelectorAll('.hit-bar')) {
    decorateBar(hit);
    const index = Number(hit.dataset.bar);
    // 악보 보기에서는 반복 구간을 고르는 동안에만 파랗게 칠한다.
    hit.classList.toggle('in', choosing ? preview?.has(index) ?? weakPicked.includes(index) : Boolean(picking) && inside.has(Number(hit.dataset.num)));
  }
}

function updateTime() {
  const portrait = window.innerHeight > window.innerWidth;
  if (!cur.media) {
    if (!pen && (shown !== sheetPage || sheetPortrait !== portrait)) drawSheet(sheetPage, false, portrait);
    return;
  }
  const time = displayTime();
  const { index, x } = headAt(cur.bars, time);
  const page = onPaper();
  const useFullRows = portrait && !((cur.song.chart || cur.song.printed) && window.innerWidth <= 480);
  if (page && (player.playing || !useFullRows) && paperParts?.portrait !== useFullRows) paperParts = paperGeometry(useFullRows);
  const split = page && !useFullRows && splitPaper();
  const paper = page && (player.playing || split);
  if (shown === 'paper' && !paper && !pen) sheetPage = pageAtTime();
  const top = weakView() ? -1 : paper ? 'paper' : sheetPage;
  const redraw = !pen && (top !== shown || (paper && paperView.split !== split) || (top >= 0 && sheetPortrait !== portrait));
  if (redraw) drawSheet(top, split, portrait);
  if (paperView) followPaper(index, time, portrait);
  scrub.value = time;
  const active = x === null ? -1 : index;
  if (!redraw && active === currentBar) return;
  currentBar = active;
  const row = active < 0 ? null : cur.lines[lineOfBar(active)];
  const pass = practicePasses.get(active) ?? '';
  if (scorePass.textContent !== pass) scorePass.textContent = pass;
  scorePass.hidden = !pass;
  const before = sheet.querySelector('.hit-bar.now');
  const hit = active < 0 ? null : sheet.querySelector(onPaper()
    ? `.hit-bar[data-num="${barNumbers[active]}"]` : `.hit-bar[data-bar="${active}"]`);
  if (hit === before) return;
  sheet.querySelector('.group-progress')?.remove();
  if (before) {
    before.classList.remove('now');
    before.removeAttribute('aria-current');
  }
  if (hit) {
    hit.classList.add('now');
    hit.setAttribute('aria-current', 'true');
    const line = cur.written[row.line];
    if (!line.groups) return;
    const bar = row.played[active - row.first];
    const group = groupsOf(line).find(({ first, count }) => bar >= first && bar < first + count);
    if (!group || group.count < 2) return;
    const label = element('span', { className: 'group-progress', textContent: `${group.count}마디 중 ${bar - group.first + 1}` });
    const cell = cur.bars[active];
    const left = parseFloat(hit.style.left) + parseFloat(hit.style.width) * (group.x + group.w / 2 - cell.x) / cell.w;
    label.style.left = `clamp(38px, ${left}%, 100% - 38px)`;
    label.style.top = `max(0px, ${hit.style.top} - 16px)`;
    hit.after(label);
  }
}

function updateControls() {
  if (!cur.media) return;
  keepAwake();
  const ready = practiceReady();
  const rate = currentRate();
  const tip = $('#tip');
  weakOnlyButton.disabled = viewOf() === 'page' && (!ready || !weakParts.some(playableWeakPart));
  weakOnlyButton.textContent = weakOnly ? '악보로 돌아가기' : '약한 마디만 치기';
  scrub.max = ready ? practiceDuration() : 0;
  scrub.classList.toggle('unseen', viewOf() === 'weak');
  scrub.disabled = viewOf() === 'weak' || !ready;
  $('#open-fix').disabled = !durationKnown();
  playToggle.disabled = !ready && !player.playing && !medleyResume;
  playToggle.textContent = player.playing || medleyResume ? '멈추기' : '재생';
  const full = player.playing && !picking && !choosing;
  $('#loop-options').hidden = !picking || viewOf() === 'weak' || player.playing;
  renderLoopPasses();
  $('#ramp-numbers').hidden = !ramp.on;
  for (const key of Object.keys(rampLimits)) {
    if (document.activeElement !== $(`#ramp-${key}`)) setNum($(`#ramp-${key}`), ramp[key]);
  }
  const focused = document.activeElement;
  if (full && (practiceHeader.contains(focused) || focused === scrub || sheetPager.contains(focused) || loopPasses.contains(focused))) playToggle.focus();
  practice.classList.toggle('playing-full', full);
  renderRate('', rate, originalBpm(cur.tempo, cur.lines));
  const loop = $('#loop-toggle');
  loop.disabled = medley ? medley.ids.length < 2 : choosing ? !weakPicked.length : !weakView() && !ready;
  loop.textContent = medley ? '다음 곡' : picking || choosing ? '선택 완료' : weakView() ? '마디 고르기' : hasLoop() ? '반복 끄기' : '마디 반복';
  loop.classList.toggle('unseen', medley?.ids.length === 1);
  $('#click-toggle').classList.toggle('sel', practiceClickMode() !== 'music');
  $('#click-toggle').ariaPressed = practiceClickMode() !== 'music';
  $('#click-toggle').disabled = !ready;
  loop.classList.toggle('sel', choosing || Boolean(picking) || hasLoop());
  tip.classList.remove('order');
  if (choosing) {
    tip.textContent = '약한 마디를 누르거나 끌어서 고르세요.';
    return;
  }
  if (weakView()) {
    if (medleyLoad) return;
    const name = rangeName(weakParts[weakAt]);
    if (!medley && weakParts.length === 1) {
      tip.textContent = `${name} 반복 중`;
      return;
    }
    const nextPart = weakParts[weakAt + 1];
    const nextId = medley?.ids.length > 1 ? medley.ids[(medley.at + 1) % medley.ids.length] : null;
    const nextSong = songs.find(({ song }) => song.id === nextId)?.song.title;
    const next = nextPart ? rangeName(nextPart) : nextSong ?? (weakParts.length > 1 ? rangeName(weakParts[0]) : '');
    tip.textContent = `${name} · ${weakRound + 1}/4번째` + (next ? ` · 다음 ${next}` : '');
    return;
  }
  const range = ready ? loopRange() : null;
  const name = range ? rangeName(range) : '';
  const preview = range && picking && neighbors ? rangeName(pickedRange(range)) : '';
  tip.classList.toggle('order', name.includes('→') || preview.includes('→'));
  tip.textContent = picking
    ? name ? `${name}를 골랐습니다.${preview ? ` ${preview}를 반복합니다.` : name.includes('→') ? '' : ' 더 누르면 넓어집니다.'}`
      : `반복할 마디를 누르거나 ${paperView ? '옆으로' : '쭉'} 끄세요.`
    : name ? `${name} 반복 중${activeRamp() ? ` · ${ramp.every}번마다 ${ramp.step}% 빠르게` : ''}`
      : hasLoop() ? `${cur.loop.a.toFixed(1)}–${cur.loop.b.toFixed(1)}초 반복 중`
        : !ready ? '' : weakOnlyButton.disabled ? '마디를 꾹 눌러 약한 마디를 지정하세요.' : '마디를 꾹 누르면 메뉴가 열립니다.';
}

async function setLoop(changes, menu = null) {
  const song = cur;
  const previous = { menuLoop, rampRate, rampDone };
  const rangeChange = 'a' in changes || 'b' in changes;
  const patch = 'weak' in changes ? changes : { prepSec: 0, ...changes };
  const loop = song.loop = { ...song.loop, ...patch };
  if (rangeChange) {
    menuLoop = menu;
    rampRate = null;
    rampDone = false;
  }
  if (!('weak' in changes)) setPracticeLoop(playerLoop(), Boolean(menu));
  updateControls();
  updateTime();
  if (onPaper()) markLoop();
  try {
    const saved = await repo.saveChartLoop(song.id, patch, song.bars, song.song.pageIds);
    song.song.loop = saved;
    const item = songs.find(({ song: record }) => record.id === song.id);
    if (item) item.song.loop = saved;
    renderWeakAll();
    if ('weak' in changes) renderPracticeLists();
    scheduleSync();
    return true;
  } catch (error) {
    if (cur === song && song.loop === loop) {
      if (menu?.range) player.pause();
      ({ menuLoop, rampRate, rampDone } = previous);
      song.loop = song.song.loop;
      layoutWeak(song.loop.weak ?? []);
      weakAt = weakRound = 0;
      choosing = viewOf() === 'weak' && (choosing || !weakParts.length);
      if (shown === -1) sheetPage = pageAtTime();
      shown = null;
      setPracticeLoop(playerLoop());
      updateControls();
      updateTime();
    }
    toast(saveFailed(error));
    return false;
  }
}

// 빨라지는 중에 바꾼 빠르기는 저장하지 않고, 거기서부터 다시 센다.
function setRate(rate) {
  if (rampRate === null) return setLoop({ rate });
  rampRate = rate;
  rampDone = false;
  setPracticeLoop(playerLoop());
  updateControls();
  updateTime();
}

function seek(time) {
  if (hasLoop() && !insideLoop(time)) void setLoop({ a: null, b: null });
  const playing = player.playing;
  paperSeek = true;
  player.seek(time);
  paperSeek = false;
  if (playing !== player.playing) updateControls();
}

function finishPicking() {
  const range = loopRange();
  picking = null;
  if (!range) {
    updateControls();
    markLoop();
    return;
  }
  applyBarRange(pickedRange(range));
}

function barRangeTimes({ first, last }) {
  if (!hasBarTime(first) || !hasBarTime(last)) return null;
  const a = cur.bars[first].start;
  const duration = practiceDuration();
  const b = Math.min(duration, endSec(cur.bars, last, duration));
  return a < b ? { a, b } : null;
}

function applyBarRange(range, menu) {
  const times = barRangeTimes(range);
  if (!times) return noBarTime(barNumbers[range.first]);
  const a = menu?.range?.a ?? times.a;
  sheetPage = pageAtTime(a);
  void setLoop(times, menu);
  player.seek(a);
}

function weakPoint(index, pageIds) {
  // 줄이나 박자를 고친 뒤에도 찾을 수 있게 쪽 순번과 마디 가운데를 저장한다.
  return barPoint(cur.bars[index], pageIds);
}

function toggleWeak(index) {
  const pageIds = cur.pages.map(({ id }) => id);
  const points = cur.loop.weak ?? [];
  const point = weakPoint(index, pageIds);
  const first = barForPoint(cur.bars, pageIds, point);
  const weak = weakPicked.includes(first)
    ? points.filter((saved) => barForPoint(cur.bars, pageIds, saved) !== first)
    : [...points, point];
  return saveWeakSelection(weak);
}

function saveWeakSelection(weak) {
  layoutWeak(weak);
  return setLoop({ weak });
}

function pageAtTime(time = player.time) {
  return pageForTime(cur.bars, cur.song.pageIds, time, timeSlack());
}

function startChoosing() {
  player.pause();
  choosing = true;
  sheetPage = pageAtTime();
}

function turnSheet(by) {
  if (!cur.pages[sheetPage + by]) return;
  sheetPage += by;
  updateTime();
}

function moveWeak(at) {
  const moved = at !== weakAt;
  weakAt = at;
  const loop = playerLoop();
  const playing = player.playing;
  setPracticeLoop(loop);
  if (!playing) player.seek(loop.a);
  updateControls();
  updateTime();
  if (moved) markWeakCard(true);
}

const playableWeakPart = ({ first, last }) => Boolean(barRangeTimes({ first, last }));

function enterWeak(at) {
  layoutWeak(cur.loop.weak ?? []);
  const part = at === undefined ? weakParts.find(playableWeakPart) : weakParts[at];
  if (!part || !practiceReady() || !playableWeakPart(part)) return toast('재생할 약한 마디가 없습니다.');
  weakParts = weakParts.filter(playableWeakPart);
  player.pause();
  weakReturn = { time: player.time, page: shown === 'paper' ? pageAtTime() : sheetPage };
  picking = null;
  menuLoop = null;
  weakOnly = true;
  choosing = false;
  weakRound = 0;
  shown = null;
  moveWeak(weakParts.indexOf(part));
}

function leaveWeak() {
  player.pause();
  weakOnly = choosing = false;
  const loop = playerLoop();
  const repeat = hasLoop();
  const time = repeat ? loop.a : weakReturn.time;
  sheetPage = repeat ? pageAtTime(time) : weakReturn.page;
  weakReturn = null;
  shown = null;
  setPracticeLoop(loop);
  player.seek(time);
  updateControls();
  updateTime();
}

function finishChoosing() {
  weakParts = weakParts.filter(playableWeakPart);
  if (!weakParts.length) return;
  choosing = false;
  weakRound = 0;
  shown = null;
  moveWeak(0);
}

on('#back-to-songs', 'click', () => closeLoadedSong(goHome()));
// 누를 때마다 한 마디를 치고 들어간다. 반복과 다음 곡으로 이어질 때는 치지 않는다.
const leadBar = (time) => click.lead === false ? null // 브라우저 시험에서만 끈다.
  : countIn(cur.bars, cur.tempo?.beats ?? 4, time, practiceDuration(), cur.tempo);
const rampLead = (time) => requiredCountIn(cur.bars, time, practiceDuration(), cur.tempo);

function startPracticePlayback() {
  if (picking) finishPicking();
  if (choosing) {
    finishChoosing();
    if (choosing) return toast('재생할 약한 마디를 먼저 지정해 주세요.');
  }
  if (rampDone) setRate(ramp.start / 100); // 원래 빠르기까지 갔으면 처음부터 다시
  void player.play(menuLoop?.range ? rampLead : leadBar);
}

on('#play-toggle', 'click', () => {
  if (medleyResume || player.playing) {
    medleyResume = false;
    player.pause();
    scheduleSync();
  } else if (medleyLoad) medleyResume = true;
  else startPracticePlayback();
  updateControls();
  updateTime();
});
on('#scrub', 'input', () => {
  const time = scrub.valueAsNumber;
  sheetPage = pageAtTime(time);
  seek(time);
});
on('#sheet-prev', 'click', () => turnSheet(-1));
on('#sheet-next', 'click', () => turnSheet(1));
bindRate('', $('.num-unit:has(#speed)'), {
  rate: currentRate, bpm: () => originalBpm(cur.tempo, cur.lines), max: 1.5, apply: (rate) => void setRate(rate),
});
on('#speed', 'focus', () => {
  if (!medleyLoad) speedEdit = { song: cur, changed: false };
});
on('#speed', 'input', () => {
  if (speedEdit) speedEdit.changed = true;
});
on('#speed', 'blur', () => {
  const edit = speedEdit;
  speedEdit = null;
  if (!edit || edit.song !== cur || practice.hidden) return;
  const value = Math.round(speed.valueAsNumber);
  const bpm = originalBpm(cur.tempo, cur.lines);
  if (edit.changed && Number.isFinite(value)) {
    const min = Math.round((bpm ?? 100) * 0.25);
    const max = Math.round((bpm ?? 100) * 1.5);
    if (value < min || value > max) toast(`${min}~${max}${bpm === null ? '%' : ' BPM'} 사이로 맞춥니다.`);
    const rate = rateForSpeed(value, bpm);
    if (rate !== currentRate()) {
      void setRate(rate);
      return;
    }
  }
  renderRate('', currentRate(), bpm);
});
on('#speed', 'keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  speed.blur();
});
weakOnlyButton.addEventListener('click', () => weakOnly ? leaveWeak() : enterWeak());
on('#loop-toggle', 'click', () => {
  if (medley) return nextMedley();
  if (choosing) return finishChoosing();
  if (weakView()) {
    startChoosing();
    setPracticeLoop(playerLoop());
    shown = null;
    updateControls();
    return updateTime();
  }
  if (picking) return finishPicking();
  if (hasLoop()) return setLoop({ a: null, b: null });
  player.pause();
  picking = { anchor: null, edge: null };
  void player.loadMusic(); // 고르는 동안 미리 풀어 둔다.
  updateControls();
  updateTime();
  markLoop();
});
on('#loop-neighbors', 'change', ({ target }) => {
  neighbors = target.checked;
  saveLocal(loopOptionsKey, { neighbors, ramp });
  updateControls();
});
function changeRamp(changes) {
  Object.assign(ramp, changes);
  saveLocal(loopOptionsKey, { neighbors, ramp });
  if (cur) updateControls();
}
$('#loop-ramp').checked = ramp.on;
on('#loop-ramp', 'change', ({ target }) => changeRamp({ on: target.checked }));
for (const [key, [min, max]] of Object.entries(rampLimits)) {
  bindNumber(`#ramp-${key}`, { get: () => ramp[key], set: (value) => changeRamp({ [key]: value }), min, max, step: key === 'start' ? 5 : 1, first: rampFirst[key] });
}
const insideLoop = (time) => {
  const { a, b } = effectiveLoop();
  return time >= a && time < b;
};
function hasBarTime(index) {
  const start = cur.bars[index]?.start;
  return start < practiceDuration() && !(cur.bars[index + 1]?.start <= start);
}
const playablePositions = (num) => (printed[num - 1]?.positions ?? []).filter(hasBarTime);

// 반복 중에는 구간 안의 차례부터 찾는다. 그 밖에는 지금(또는 먼저 고른 마디)에 가까운 차례다.
function nearestBar(num, from = picking?.anchor ?? (currentBar >= 0 ? currentBar : Math.max(0, barAt(player.time)))) {
  const positions = playablePositions(num);
  const within = hasLoop() ? positions.filter((index) => insideLoop(cur.bars[index].start)) : [];
  return (within.length ? within : positions).reduce((best, index) =>
    best < 0 || Math.abs(index - from) < Math.abs(best - from) ? index : best, -1);
}

function closeBarMenu() {
  cancelBarHold(true);
  barTarget = null;
  barMenu.close();
}

function openBarMenu(hit, num, index) {
  const positions = printed[num - 1].positions;
  const pass = positions.length > 1 ? ` · ${positions.indexOf(index) + 1}/${positions.length}회째` : '';
  barTarget = { song: cur, num, index };
  $('#bar-menu-heading').textContent = `${num}번 마디${pass}`;
  $('#bar-weak').textContent = positions.some((i) => weakPicked.includes(i)) ? '약한 마디 해제' : '약한 마디로 지정';
  const looping = hasLoop();
  $('#bar-loop-off').hidden = !looping;
  const memo = barMemos.get(num) ?? '';
  $('#bar-memo-view').textContent = memo;
  $('#bar-memo-view').hidden = !memo;
  $('#bar-memo').textContent = barMemos.has(num) ? '메모 수정' : '메모';
  $('#bar-actions').hidden = false;
  $('#bar-memo-form').hidden = true;
  $('#bar-memo-state').textContent = '';
  $('#bar-memo-save').disabled = false;
  hit.classList.add('held');
  const { top, bottom } = hit.getBoundingClientRect();
  const above = top > innerHeight - bottom;
  barMenu.style.marginBlock = above ? 'var(--inset-top) auto' : 'auto var(--inset-bottom)';
  barMenu.style.maxHeight = above ? `calc(${top}px - var(--inset-top) - 4px)`
    : `calc(${innerHeight - bottom}px - var(--inset-bottom) - 4px)`;
  barMenu.showModal();
  barMenu.scrollTop = 0;
}

barMenu.addEventListener('cancel', (event) => {
  if (event.isTrusted || $('#bar-memo-form').hidden) return;
  const input = $('#bar-memo-text');
  if (input.readOnly || (input.value.trim() !== input.defaultValue.trim() && !confirm('적던 메모를 저장하지 않고 닫을까요?'))) event.preventDefault();
});
barMenu.addEventListener('close', () => {
  if (barMenu.open) return;
  barTarget = null;
  for (const hit of sheet.querySelectorAll('.hit-bar.held')) hit.classList.remove('held');
});
const activeBarTarget = () => barTarget?.song === cur && barMenu.open ? barTarget : null;
on('#bar-weak', 'click', () => {
  const target = activeBarTarget();
  if (!target) return;
  closeBarMenu();
  toggleWeak(printed[target.num - 1].positions[0]);
});
on('#bar-loop-off', 'click', () => {
  if (!activeBarTarget()) return;
  closeBarMenu();
  void setLoop({ a: null, b: null });
});
on('#bar-memo', 'click', () => {
  const target = activeBarTarget();
  if (!target) return;
  const input = $('#bar-memo-text');
  input.value = barMemos.get(target.num) ?? '';
  input.defaultValue = input.value;
  input.readOnly = false;
  $('#bar-actions').hidden = true;
  $('#bar-memo-form').hidden = false;
  barMenu.style.marginBlock = 'var(--inset-top) auto';
  barMenu.style.maxHeight = '';
  barMenu.scrollTop = 0;
  input.focus();
});
on('#bar-memo-form', 'submit', async (event) => {
  event.preventDefault();
  const target = activeBarTarget();
  const save = $('#bar-memo-save');
  if (!target || save.disabled || barMenu.classList.contains('leaving')) return;
  const { song, num } = target;
  const bar = printed[num - 1].box;
  const input = $('#bar-memo-text');
  save.disabled = true;
  input.readOnly = true;
  $('#bar-memo-state').textContent = '';
  try {
    const barMemos = await repo.saveBarMemo(song.id, bar, song.song.pageIds, input.value);
    song.song.barMemos = barMemos;
    const item = songs.find(({ song: record }) => record.id === song.id);
    if (item) item.song.barMemos = barMemos;
    scheduleSync();
    if (cur === song && !practice.hidden) {
      layoutBarMemos();
      markLoop();
    }
    if (barTarget === target) closeBarMenu();
  } catch (error) {
    if (barTarget === target) {
      $('#bar-memo-state').textContent = error.name === 'QuotaExceededError' ? quotaMessage : error.message;
      save.disabled = false;
      input.readOnly = false;
    }
  }
});
function renderLoopPasses() {
  const same = picking?.edge != null && barNumbers[picking.anchor] === barNumbers[picking.edge];
  for (const group of loopPasses.children) {
    const end = group.dataset.end;
    const index = picking?.[end];
    const num = barNumbers[index];
    const positions = playablePositions(num);
    group.hidden = positions.length < 2;
    if (group.hidden) continue;
    const label = `${same ? (end === 'anchor' ? '처음 ' : '다음 ') : ''}${num}번`;
    group.ariaLabel = `${label} 마디 차례`;
    const all = printed[num - 1].positions;
    const key = `${num}:${positions.join()}/${all.join()}`;
    if (group.dataset.passes !== key) {
      group.replaceChildren(element('span'), ...positions.map((position) => {
        const button = element('button', { type: 'button', textContent: `${all.indexOf(position) + 1}회째` });
        button.dataset.position = position;
        return button;
      }));
      group.dataset.passes = key;
    }
    group.firstElementChild.textContent = label;
    for (const button of group.querySelectorAll('button')) button.ariaPressed = Number(button.dataset.position) === index;
  }
  loopPasses.hidden = Boolean(pull?.moved) || [...loopPasses.children].every(({ hidden }) => hidden);
}
on('#loop-passes', 'click', ({ target }) => {
  const button = target.closest('[data-position]');
  if (!picking || !button) return;
  picking = { ...picking, [button.parentElement.dataset.end]: Number(button.dataset.position) };
  updateControls();
  markLoop();
});
/* 필기: 펜을 대면 바로 써지고, 손가락은 악보를 움직이거나 마디를 누르는 데만 쓴다. */
const penTools = $('#pen-tools');
let ink = '#d3261c'; // 고른 색. 지우개는 ''
let lastInk = ink;
let pen = null; // 쓰는 중인 획
let penAt = -Infinity; // 펜을 마지막으로 쓴 때
let penTimer;
const inkPaths = new WeakMap();
// 쓰는 손이 화면에 닿아 마디를 누르거나 쪽을 넘기지 않게, 뗀 뒤에도 잠깐은 펜을 쓰는 중으로 본다.
const penBusy = () => Boolean(pen) || performance.now() - penAt < 500;
// 마디를 고르는 동안에는 펜도 손가락처럼 누른다.
const penWrites = () => Boolean(cur) && !picking && !choosing && !medleyLoad;

function svg(name, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function inkNode(stroke) {
  if (!inkPaths.has(stroke)) inkPaths.set(stroke, inkPath(stroke.points));
  return svg('path', { d: inkPaths.get(stroke), fill: stroke.color });
}

const inkOf = (song, pageId) => song.song.notes?.[pageId] ?? [];

// box는 그 쪽에서 보이는 부분(0~1)
function inkLayer(pageId, box, song = cur) {
  const { ratio } = song.pages.find(({ id }) => id === pageId);
  const layer = svg('svg', { class: 'ink', 'aria-hidden': 'true', preserveAspectRatio: 'none',
    viewBox: [box.x, box.y / ratio, box.w, box.h / ratio].map((value) => value * INK_WIDTH).join(' ') });
  layer.dataset.page = pageId;
  layer.append(...inkOf(song, pageId).map(inkNode));
  return layer;
}

function setInk(song, pageId, strokes) {
  song.song.notes = { ...song.song.notes, [pageId]: strokes };
  if (song !== cur) return;
  for (const layer of sheet.querySelectorAll('.ink')) {
    if (layer.dataset.page === pageId) layer.replaceChildren(...strokes.map(inkNode));
  }
}

async function saveInk(song, pageId) {
  try {
    const page = song.song.chart || song.song.printed ? { id: pageId, previousIds: song.song.pageIds } : undefined;
    await repo.saveNotes(song.id, song.song.notes, page);
    if (!player?.playing) scheduleSync();
  } catch (error) {
    toast(saveFailed(error));
  }
}

function hidePen() {
  clearTimeout(penTimer);
  penTools.hidden = true;
  ink = lastInk; // 도구가 사라진 뒤에 대면 늘 써진다.
}

function showPen() {
  penTools.hidden = false;
  for (const button of penTools.querySelectorAll('[data-ink]')) button.ariaPressed = button.dataset.ink === ink;
  $('#pen-undo').disabled = !cur.inkPast?.length;
  clearTimeout(penTimer);
  penTimer = setTimeout(() => pen && cur ? showPen() : hidePen(), 6000);
}

function penPoint({ clientX, clientY }) {
  const { left, top, width, height } = pen.layer.getBoundingClientRect();
  const { x, y, width: w, height: h } = pen.layer.viewBox.baseVal;
  return [x + (clientX - left) * w / width, y + (clientY - top) * h / height];
}

function movePen(event) {
  const [x, y] = penPoint(event);
  if (!pen.stroke) {
    // 빨리 문질러도 건너뛰지 않게 앞 자리부터 잘게 짚는다.
    const [fromX, fromY] = pen.at ?? [x, y];
    const steps = Math.ceil(Math.hypot(x - fromX, y - fromY) / 10) || 1;
    const path = Array.from({ length: steps }, (_, i) => [fromX + (x - fromX) * (i + 1) / steps, fromY + (y - fromY) * (i + 1) / steps]);
    pen.at = [x, y];
    const strokes = inkOf(pen.song, pen.pageId);
    const left = strokes.filter((stroke) => !path.some(([px, py]) => touchesInk(stroke, px, py)));
    if (left.length < strokes.length) setInk(pen.song, pen.pageId, left);
    return;
  }
  // 누르는 힘은 튀지 않게 조금씩 따라간다.
  pen.force += (event.pressure - pen.force) * 0.4;
  const point = inkPoint(x, y, pen.force);
  const [lastX, lastY] = pen.stroke.points.at(-1);
  if (Math.hypot(point[0] - lastX, point[1] - lastY) >= 1) pen.stroke.points.push(point);
}

function endPen() {
  const { song, pageId, before, stroke, node } = pen;
  pen = null;
  penAt = performance.now();
  node?.remove();
  if (stroke) setInk(song, pageId, [...inkOf(song, pageId), stroke]);
  if (song === cur) updateTime();
  if (inkOf(song, pageId) === before) return;
  (song.inkPast ??= []).push({ pageId, before });
  void saveInk(song, pageId);
  if (song === cur) showPen();
}

sheet.addEventListener('pointerdown', (event) => {
  if (event.pointerType !== 'pen' || event.button || pen || !penWrites()) return;
  const layer = event.target.closest('.page, .ln')?.querySelector('.ink');
  if (!layer) return;
  cancelBarHold(true);
  event.preventDefault();
  const pageId = layer.dataset.page;
  pen = { id: event.pointerId, song: cur, pageId, layer, before: inkOf(cur, pageId), force: event.pressure || 0.1 };
  if (ink) {
    pen.stroke = { color: ink, points: [inkPoint(...penPoint(event), pen.force)] };
    pen.node = layer.appendChild(svg('path', { d: inkPath(pen.stroke.points), fill: ink }));
  } else movePen(event);
  sheet.setPointerCapture(event.pointerId);
  showPen();
}, true);
sheet.addEventListener('pointermove', (event) => {
  if (pen?.id !== event.pointerId) return;
  // 쓰는 사이에 악보가 새로 그려졌으면 거기까지만 남긴다.
  if (!pen.layer.isConnected) return endPen();
  const events = event.getCoalescedEvents?.() ?? [];
  for (const move of events.length ? events : [event]) movePen(move);
  pen.node?.setAttribute('d', inkPath(pen.stroke.points));
});
for (const type of ['pointerup', 'pointercancel']) {
  sheet.addEventListener(type, (event) => { if (pen?.id === event.pointerId) endPen(); }, true);
}
// iPad Safari는 펜으로 밀어도 악보를 움직이므로, 펜일 때만 막는다.
for (const type of ['touchstart', 'touchmove']) {
  sheet.addEventListener(type, (event) => {
    if (event.cancelable && penWrites() && [...event.changedTouches].some(({ touchType }) => touchType === 'stylus')) event.preventDefault();
  }, { passive: false });
}
penTools.addEventListener('click', (event) => {
  const button = event.target.closest('[data-ink]');
  if (!button) return;
  ink = button.dataset.ink;
  if (ink) lastInk = ink;
  showPen();
});
on('#pen-undo', 'click', () => {
  const { pageId, before } = cur.inkPast.pop();
  setInk(cur, pageId, before);
  void saveInk(cur, pageId);
  showPen();
});

let press = null; // 한 쪽 보기에서 누르기 시작한 자리
let dragged = false;
let pull = null; // 마디를 끌어서 고르는 중. before는 끌기 전에 골라 둔 반복 구간
let barHold = null;
let heldPointer = null;
const dragDistance = 10;

function cancelBarHold(suppressClick = false) {
  if (!barHold) return;
  clearTimeout(barHold.timer);
  barHold.hit.classList.remove('holding');
  barHold = null;
  if (suppressClick) dragged = true;
}

const canHoldBar = () => cur?.media && !practice.hidden && !document.hidden && viewOf() === 'page' &&
  !picking && !choosing && !penBusy() && practiceReady() && !document.querySelector('dialog:modal');

function startBarHold(event, hit) {
  const hold = { id: event.pointerId, x: event.clientX, y: event.clientY, song: cur, hit };
  barHold = hold;
  hit.classList.add('holding');
  hit.setPointerCapture(hold.id);
  hold.timer = setTimeout(() => {
    if (barHold !== hold) return;
    if (!hold.hit.isConnected || hold.song !== cur || !canHoldBar()) return cancelBarHold();
    cancelBarHold(true);
    if (player.playing) return toast('멈춘 뒤 꾹 눌러 주세요.', null, null, undefined, 1600);
    press = null;
    heldPointer = { id: hold.id, released: false };
    const num = Number(hit.dataset.num);
    const index = nearestBar(num);
    if (index < 0) return noBarTime(num);
    openBarMenu(hit, num, index);
  }, 500);
}

// 창이 손가락 아래에 나타나도 손을 떼는 동작으로 창의 단추를 누르지 않는다.
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, (event) => {
    if (heldPointer?.id === event.pointerId) heldPointer.released = true;
  }, true);
}
document.addEventListener('click', (event) => {
  if (!heldPointer || (!event.detail && heldPointer.id !== event.pointerId)) return;
  if (event.pointerId > 0 && event.pointerId !== heldPointer.id) return;
  heldPointer = null;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);
sheet.addEventListener('contextmenu', (event) => {
  if (event.target.closest('.hit-bar')) event.preventDefault();
});
const weakDragBar = (num) => playablePositions(num).length ? num : -1;

function weakPull(from, to) {
  const selected = new Set(weakPicked);
  const remove = selected.has(printed[from - 1].positions[0]);
  // 악보에 적힌 마디 번호 사이만 고른다.
  for (let num = Math.min(from, to); num <= Math.max(from, to); num++) {
    if (!playablePositions(num).length) continue;
    const index = printed[num - 1].positions[0];
    if (remove) selected.delete(index);
    else selected.add(index);
  }
  return selected;
}

function finishWeakPull(selected) {
  const pageIds = cur.pages.map(({ id }) => id);
  const weak = (cur.loop.weak ?? []).filter((point) => {
    const [index] = weakBars(cur.bars, pageIds, [point]);
    return index === undefined || selected.has(index);
  });
  const before = new Set(weakPicked);
  for (const index of selected) if (!before.has(index)) weak.push(weakPoint(index, pageIds));
  saveWeakSelection(weak);
}

function movePull({ clientX, clientY, type, pointerId }) {
  if (pull.song !== cur || (pull.choosing ? !choosing : !picking)) return void (pull = null);
  const moved = pull.moved;
  if (!moved) {
    if (Math.hypot(clientX - pull.x, clientY - pull.y) <= dragDistance) return;
    if (type === 'pointermove') sheet.setPointerCapture(pointerId);
  }
  pull.moved = true;
  // 줄 사이 빈 곳에서는 마지막으로 지난 마디를 그대로 둔다.
  const hit = document.elementFromPoint(clientX, clientY)?.closest('#sheet .hit-bar');
  const num = Number(hit?.dataset.num);
  const target = pull.choosing ? weakDragBar(num) : nearestBar(num, pull.from);
  const index = target < 0 ? pull.last : target;
  if (index === pull.last && moved) return target < 0 ? num : undefined;
  pull.last = index;
  if (pull.choosing) pull.weak = weakPull(pull.from, index);
  else {
    picking = { anchor: pull.from, edge: index === pull.from ? null : index };
    updateControls();
  }
  markLoop();
  return target < 0 ? num : undefined;
}

sheet.addEventListener('pointermove', (event) => {
  if (barHold?.id === event.pointerId && Math.hypot(event.clientX - barHold.x, event.clientY - barHold.y) > dragDistance) cancelBarHold(true);
  if (pull?.id === event.pointerId) movePull(event);
});
for (const type of ['pointercancel', 'lostpointercapture']) {
  sheet.addEventListener(type, (event) => {
    if (barHold?.id === event.pointerId) cancelBarHold(true);
    if (press?.id === event.pointerId) press = null;
    if (pull?.id !== event.pointerId || (type === 'lostpointercapture' && event.target !== sheet)) return;
    const { before, moved, choosing: weak, song } = pull;
    pull = null;
    if (!moved || song !== cur || (weak ? !choosing : !picking)) return;
    dragged = true;
    if (!weak) {
      picking = before;
      updateControls();
    }
    markLoop();
  });
}
sheet.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary) return;
  dragged = false;
  const hit = !event.button && event.target.closest('.hit-bar');
  const bar = (picking || choosing) && !pen && hit;
  if (bar) {
    const num = Number(bar.dataset.num);
    const from = choosing ? weakDragBar(num) : nearestBar(num);
    if (from >= 0) {
      pull = { id: event.pointerId, x: event.clientX, y: event.clientY, from, last: from, before: picking, choosing, song: cur, moved: false };
      // 짧게 누르면 이 단추의 클릭을 살리고, 밖으로 끌어도 이 마디에서 누른 손을 따라간다.
      bar.setPointerCapture(event.pointerId);
    }
    press = null;
    return;
  }
  press = !event.button && onPaper() && !paperView && !penBusy()
    ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
  if (hit && event.pointerType !== 'pen' && canHoldBar()) startBarHold(event, hit);
});
sheet.addEventListener('pointerup', (event) => {
  if (barHold?.id === event.pointerId) cancelBarHold();
  if (heldPointer?.id === event.pointerId) return;
  if (pull?.id === event.pointerId) {
    const skipped = movePull(event);
    dragged = Boolean(pull?.moved);
    const weak = pull?.weak;
    pull = null;
    if (dragged) {
      if (weak) finishWeakPull(weak);
      else renderLoopPasses();
      if (skipped) noBarTime(skipped);
    }
    return;
  }
  if (press?.id !== event.pointerId || penBusy()) return;
  const x = event.clientX - press.x;
  const y = event.clientY - press.y;
  press = null;
  dragged ||= Math.hypot(x, y) > dragDistance;
  if (Math.abs(x) >= 50 && Math.abs(x) > Math.abs(y)) turnSheet(x < 0 ? 1 : -1);
});
const noBarTime = (num) => toast(`${num}번 마디는 재생 구간이 없습니다.`);
sheet.addEventListener('click', (event) => {
  if (!cur?.media) return;
  // 키보드로 누른 것(detail 0)은 앞서 민 것과 상관없다.
  if ((dragged || (picking || choosing ? pen : penBusy())) && event.detail) return;
  const hit = event.target.closest('.hit-bar');
  if (!hit) {
    if (event.target.matches('.page img')) toast('재생 위치가 표시된 마디를 누르세요.');
    return;
  }
  const num = Number(hit.dataset.num);
  if (!practiceReady()) return toast('음악을 불러온 뒤 마디를 누르세요.');
  if (choosing) {
    const index = Number(hit.dataset.bar);
    return index < 0 ? noBarTime(num) : toggleWeak(index);
  }
  if (weakView()) {
    const index = Number(hit.dataset.bar);
    return moveWeak(weakParts.findIndex(({ first, last }) => index >= first && index <= last));
  }
  const preview = paperView?.preview;
  const index = preview?.node.contains(hit) ? Number(hit.dataset.bar) : nearestBar(num);
  if (index < 0) return noBarTime(num);
  if (!picking) {
    const time = cur.bars[index].start;
    const leaving = hasLoop() && !insideLoop(time);
    seek(time);
    if (leaving) toast(`반복을 끄고 ${num}번 마디로 이동했습니다.`);
    return;
  }
  const range = loopRange();
  if (!range) picking = { anchor: index, edge: null };
  else if (picking.edge === null && (index !== picking.anchor || playablePositions(num).length > 1)) picking = { ...picking, edge: index };
  else if (index < range.first) picking = { anchor: index, edge: range.last };
  else if (index > range.last) picking = { anchor: range.first, edge: index };
  else picking = { anchor: index, edge: null };
  updateControls();
  markLoop();
});
sheet.addEventListener('scroll', () => {
  // 재생을 따라 악보를 움직인 경우에는 누르는 시간을 계속 잰다.
  if (player?.playing && paperView && sheet.scrollTop === paperView.scrollTop) return;
  cancelBarHold();
  if (!paperView || sheet.scrollTop === paperView.scrollTop) return;
  if (paperView.motion?.playState === 'running') {
    scrollPaper(sheet.getBoundingClientRect().top - paperView.stack.getBoundingClientRect().top, false);
  } else paperView.scrollTop = sheet.scrollTop;
});
reducedMotion?.addEventListener('change', () => {
  if (reducedMotion.matches) paperView?.motion?.cancel();
});
globalThis.addEventListener?.('resize', () => {
  if (cur && !practice.hidden) updateTime();
});
if (globalThis.ResizeObserver) {
  new ResizeObserver(() => {
    if (!cur || $('#practice').hidden) return;
    if (!paperView) shown = null;
    updateTime();
  }).observe(sheet);
}

/* ---------- 메트로놈 ---------- */
const musicMixHelp = '이 음악은 메트로놈과 함께 들을 수 없습니다.';
const videoMixHelp = '영상 곡은 메트로놈과 함께 들을 수 없습니다.';
const requiresPracticeClick = () => Boolean(exerciseSide(cur?.song));
const practiceClickMode = () => requiresPracticeClick() ? exerciseMode : clickMode;
const exerciseDuration = () => {
  const last = cur.bars.at(-1);
  const barLength = cur.tempo ? 60 * cur.tempo.beats / cur.tempo.bpm : 2;
  return endSec(cur.bars, cur.bars.length - 1, Math.max(last.end ?? 0, last.start + barLength));
};
const practiceReady = () => durationKnown() || (requiresPracticeClick() && exerciseMode === 'click' && Boolean(cur.bars.length));
const practiceDuration = () => !durationKnown() && practiceReady()
  ? exerciseDuration() : video.duration;

let practiceSoundSong, practiceSoundMedia;
let exerciseMode = 'mixed';
let clickMode = 'music'; // 연습할 때 듣는 것: music, click, mixed. 곡을 닫으면 음악으로 돌아온다.
let clicker; // 시작 화면의 메트로놈
let taster; // 고른 소리를 잠깐 들려주는 메트로놈
let tasteEnd = 0;
let mixWhy = ''; // 이 곡을 메트로놈과 함께 들을 수 없는 까닭
let awake = null;
const clickDialog = $('#click-dialog');
const clickKey = 'drum-practice.click';
const clickFirst = { sound: CLICKS[0].id, bpm: 100, beats: 4, split: 1, accent: true, music: 1, click: 1,
  rest: false, restOn: 2, restOff: 2, max: false, boom: false };
const click = { ...clickFirst, ...readLocal(clickKey) };
// v97에서 '강한 …'을 따로 골라 둔 것은 그 소리 + [최대]로 옮긴다.
if (typeof click.sound === 'string' && click.sound.endsWith('_loud')) Object.assign(click, { sound: click.sound.slice(0, -5), max: true });
if (!CLICKS.some(({ id }) => id === click.sound)) click.sound = clickFirst.sound;
click.max = click.max === true;
click.boom = click.boom === true;
setBoom(click.boom);
const clickSound = () => (click.max || click.boom ? `${click.sound}_loud` : click.sound);
for (const key of ['music', 'click']) {
  if (!Number.isFinite(click[key]) || click[key] < 0 || click[key] > 1) click[key] = clickFirst[key];
}
for (const [key, min, max] of [['bpm', 20, 400], ['beats', 1, 12], ['split', 1, 4], ['restOn', 1, 8], ['restOff', 1, 8]]) {
  if (!Number.isInteger(click[key]) || click[key] < min || click[key] > max) click[key] = clickFirst[key];
}
click.rest = click.rest === true;
const requiredClickVolumes = () => ({ ...click, click: click.click || clickFirst.click });
const requiredClickMix = () => mixVolumes(requiredClickVolumes());
const practiceClickVolumes = () => requiresPracticeClick() ? requiredClickVolumes() : click;
const practiceSoundOptions = () => ({ fallback: requiresPracticeClick() });
preload(clickSound());

// 재생하거나 악보를 읽는 동안 화면이 꺼지지 않게 한다.
function keepAwake() {
  const want = !document.hidden && Boolean(player?.playing || clicker?.running || chain || aiRequest || photoReads.size);
  if (want === Boolean(awake)) return;
  if (want) {
    // 거절되면 비워 두어 다음에 다시 청한다. iOS는 누름을 뗀 뒤에야 허락한다.
    const asked = globalThis.navigator?.wakeLock?.request('screen').catch(() => { if (awake === asked) awake = null; return null; });
    awake = asked;
  }
  else {
    void awake.then((lock) => lock?.release()).catch(() => {});
    awake = null;
  }
}
document.addEventListener('visibilitychange', keepAwake);

function saveClick(changes) {
  Object.assign(click, changes);
  saveLocal(clickKey, click);
}

// BPM을 모르는 곡은 마디 길이의 가운데 값으로 정한다.
function clickBpm({ tempo, lines, bars }, beats, duration = video.duration) {
  const bpm = originalBpm(tempo, lines);
  if (bpm !== null) return bpm;
  const lengths = bars.slice(1).map(({ start }, i) => start - bars[i].start).sort((a, b) => a - b);
  return 60 * beats / (lengths[lengths.length >> 1] ?? endSec(bars, 0, duration) - bars[0].start);
}

// 강조를 끄면 첫 박도 다른 박과 똑같이 난다.
// [최대]에서 강조를 끄면 모든 박을 센 소리로 낸다.
const clickLevel = (beat, part) => (part ? 0.25 : click.accent ? (beat ? 0.5 : 1) : click.max ? 1 : 0.5);
const applyRest = (target) => target.setRest(click.restOn, click.rest ? click.restOff : 0);

function applyClick() {
  const video = cur.media.mime.startsWith('video/');
  const mode = practiceClickMode();
  const required = requiresPracticeClick();
  if (mode === 'mixed' && video) toast('영상 곡은 음악만 들려줍니다.');
  player.setLevels(clickLevel); // 음악만 들을 때도 들어가기 전 한 마디에 쓴다.
  applyRest(player);
  player.setSound(clickSound(), practiceSoundOptions()).catch(() => {});
  if (mode === 'music' || (mode === 'mixed' && video)) player.setMetronome(null);
  else {
    const beats = cur.tempo?.beats ?? 4;
    const fallbackDuration = required ? exerciseDuration() : undefined;
    const duration = required && !durationKnown() ? fallbackDuration : video.duration;
    player.setMetronome({ bars: cur.bars, beats, bpm: clickBpm(cur, beats, duration), split: click.split,
      mixed: mode === 'mixed', tempo: Boolean(cur.tempo), fallbackDuration });
  }
  player.setVolumes(practiceClickVolumes());
}

function renderClick() {
  const chaining = chainDialog.open;
  const exercise = !chaining && requiresPracticeClick();
  const mode = chaining ? chainMode() : practiceClickMode();
  const unavailable = chaining ? '' : mixWhy;
  const musicButton = $('#click-mode [data-mode="music"]');
  const chainWhy = $('#chain-click-why');
  const exerciseWhy = $('#exercise-click-why');
  const requiredWhy = chaining ? chainWhy : exercise ? exerciseWhy : null;
  musicButton.disabled = Boolean(requiredWhy);
  chainWhy.hidden = !chaining;
  exerciseWhy.hidden = !exercise;
  if (requiredWhy) musicButton.setAttribute('aria-describedby', requiredWhy.id);
  else musicButton.removeAttribute('aria-describedby');
  for (const button of document.querySelectorAll('#click-mode button')) button.ariaPressed = button.dataset.mode === mode;
  for (const button of document.querySelectorAll('#click-split button')) button.ariaPressed = Number(button.dataset.split) === click.split;
  for (const button of $('#click-sounds').children) button.ariaPressed = button.dataset.sound === click.sound;
  const mixing = mode === 'mixed' && !unavailable;
  $('#click-mix').hidden = !mixing;
  $('#click-mode [data-mode="mixed"]').disabled = Boolean(unavailable);
  const why = unavailable || (!chaining && !mixing ? '[함께]를 고르면 음악과 메트로놈 소리 크기를 따로 바꿀 수 있습니다.'
    : mixing && click.boom ? '[찢어지게 더 크게]가 메트로놈 소리 크기를 최대로 고정합니다.'
    : mixing && click.max ? '[메트로놈 최대]를 끄면 메트로놈 소리 크기를 바꿀 수 있습니다.' : '');
  if ($('#click-why').textContent !== why) showStatus($('#click-why'), why); // 그대로면 다시 읽어 주지 않는다.
  for (const [id, key] of mixBars) {
    const full = key === 'click' && (click.max || click.boom); // [최대]는 막대와 상관없이 끝까지 낸다.
    const value = full ? 1 : click[key];
    $(id).disabled = full;
    $(id).value = value;
    if (requiredWhy && key === 'click') $(id).setAttribute('aria-describedby', requiredWhy.id);
    else $(id).removeAttribute('aria-describedby');
    $(id).ariaValueText = full ? '최대' : value ? `20단계 중 ${Math.round(value * 20)}` : requiredWhy ? '0, 기본 크기로 재생' : '소리 없음';
  }
  // 음악만 들을 때는 고를 것이 없다.
  $('#click-notes').hidden = $('#click-pattern').hidden = $('#click-options').hidden = (Boolean(cur) || chainDialog.open) && mode === 'music';
  $('#click-accent-row').hidden = $('#click-pattern').hidden;
  if (document.activeElement !== $('#click-bpm')) setNum($('#click-bpm'), click.bpm);
  $('#click-slower').disabled = click.bpm <= 20;
  $('#click-faster').disabled = click.bpm >= 400;
  $('#click-beats').textContent = `${click.beats}박`;
  $('#click-beats-less').disabled = click.beats <= 1;
  $('#click-beats-more').disabled = click.beats >= 12;
  const dots = $('#click-dots');
  if (dots.children.length !== click.beats) dots.replaceChildren(...Array.from({ length: click.beats }, () => element('i')));
  dots.classList.toggle('accent', click.accent);
  $('#click-accent').checked = click.accent;
  $('#click-max').checked = click.max;
  $('#click-boom').checked = click.boom;
  $('#click-rest').checked = click.rest;
  $('#click-rest-counts').hidden = !click.rest;
  for (const [id, value] of [['#click-rest-on', click.restOn], ['#click-rest-off', click.restOff], ['#click-delay-ms', delay.ms]]) {
    if (document.activeElement !== $(id)) setNum($(id), value);
  }
  $('#click-delay').checked = delay.on;
  $('#click-delay-value').hidden = !delay.on;
  $('#click-start').textContent = clicker?.running ? '멈추기' : '시작';
}

const mixBars = [['#mix-music', 'music'], ['#mix-click', 'click']];

function lightDot(at) {
  for (const [i, dot] of [...$('#click-dots').children].entries()) dot.classList.toggle('on', i === at);
}

function clickStopped() {
  clearCues(dotTimers);
  lightDot(-1);
  renderClick();
  keepAwake();
  scheduleSync();
}

function stopClick() {
  if (!clicker?.running) return;
  clicker.stop();
  clickStopped();
}

const clickFailed = () => showStatus($('#click-state'), '소리를 내지 못했습니다. 다시 누르거나 다른 소리를 골라 주세요.', 'error');

// 누르는 동작 안에서 소리 장치를 미리 켜, [시작]을 누르자마자 소리가 나게 한다.
const warmSound = () => { if (!soundAwake() && !player?.playing) void wake().catch(() => {}); }; // 못 켜면 시작할 때 알린다.

function openClick() {
  const practiceSound = Boolean(cur) || chainDialog.open;
  if (!practiceSound) stopPreview();
  warmSound();
  if (!$('#click-sounds').children.length) {
    $('#click-sounds').append(...CLICKS.map(({ id, name }) => {
      const button = element('button', { type: 'button', textContent: name });
      button.dataset.sound = id;
      button.addEventListener('click', () => pickSound(id));
      return button;
    }));
  }
  clicker ??= createMetronome({
    onBeat: (n) => delayCue(dotTimers, lightDot, n % click.beats),
    onStop: clickStopped,
  });
  if (!cur) clicker.setSound(clickSound()).catch(() => {}); // 못 읽으면 시작할 때 알린다.
  taster ??= createMetronome({ onBeat: (n) => { if (n >= tasteEnd) taster.stop(); } });
  clicker.setLevels(clickLevel);
  applyRest(clicker);
  $('#click-practice').hidden = !practiceSound;
  $('#click-home').hidden = $('#click-run').hidden = practiceSound;
  $('#click-delay-options').hidden = chainDialog.open;
  clickDialog.classList.toggle('practice', practiceSound);
  $('#click-heading').textContent = practiceSound ? '소리 설정' : '메트로놈';
  showStatus($('#click-state'));
  renderClick();
  if (practiceSound) clickDialog.showModal();
  else {
    clickDialog.show();
    clickDialog.scrollTop = 0;
    $(`#${hubTab}`).inert = true;
  }
  $('#click-body').scrollTop = 0;
}

function closeHubClick() {
  stopClickSheet();
  $(`#${hubTab}`).inert = false;
  clickDialog.close();
}

// 고른 소리는 한 번, 음표와 첫 박 강조는 두 박 들려준다. 메트로놈이나 곡이 나고 있으면 그 소리로 듣는다.
function taste(beats = 0, volume = 1) {
  if (clicker.running || player?.playing || medleyResume) return;
  tasteEnd = beats;
  taster.setVolume(volume);
  taster.setLevels(beats ? clickLevel : () => 1);
  taster.setSound(clickSound()).catch(() => {});
  taster.start(beats ? { bpm: 100, beats, split: click.split } : { bpm: 20, beats: 1, split: 1 }).catch(clickFailed);
}

function pickSound(sound) {
  saveClick({ sound });
  showStatus($('#click-state'));
  renderClick();
  (cur ? player : clicker).setSound(clickSound(), practiceSoundOptions()).catch(player?.playing ? clickFailed : () => {});
  taste();
}

on('#click-boom', 'change', ({ target }) => {
  saveClick({ boom: target.checked });
  setBoom(click.boom);
  applyClickLoudness();
});
on('#click-max', 'change', ({ target }) => {
  saveClick({ max: target.checked });
  applyClickLoudness();
});
function applyClickLoudness() {
  (cur ? player : clicker).setLevels(clickLevel);
  player?.setVolumes(practiceClickVolumes());
  pickSound(click.sound);
}

function setTempo(changes) {
  saveClick(changes);
  if (clicker.running) clicker.change({ bpm: click.bpm, beats: click.beats, split: click.split });
  renderClick();
}

on('#open-click', 'click', () => {
  if (opening || cur || medley || document.querySelector('dialog[open]')) return;
  if (!clickHistoryBack && history.state?.drumTab !== 'metronome') history.pushState({ drumTab: 'metronome', under: hubTab }, '');
  openClick();
  markTab('metronome');
});
// 들으면서 맞출 수 있게 재생은 멈추지 않는다.
on('#click-toggle', 'click', () => {
  if (!medleyResume && !player.playing) scheduleSync();
  openClick();
  checkMix();
});

// 이어 연습은 창을 열어 둔 채로도 곡이 바뀐다.
function checkMix() {
  const song = cur;
  const media = song.media;
  const required = requiresPracticeClick();
  const isVideo = media.mime.startsWith('video/');
  if (!required) mixWhy = isVideo ? videoMixHelp : '';
  if (clickDialog.open) renderClick();
  if (isVideo || (required && mixWhy)) return;
  void player.loadMusic().then((ok) => {
    if (cur !== song || song.media !== media || practice.hidden || ok) return;
    if (required) {
      if (!player.fallbackToClick()) {
        mixWhy = musicMixHelp;
        if (clickDialog.open) renderClick();
      }
    } else if (clickDialog.open) {
      mixWhy = musicMixHelp;
      if (clickMode === 'mixed') setClickMode('music');
      else renderClick();
    }
  });
}
function stopClickSheet() {
  grip = null;
  taster?.stop();
  stopClick();
}

on('#click-dialog', 'close', () => {
  if (clickDialog.open) return;
  stopClickSheet();
  if (cur || chainDialog.open) return;
  $(`#${hubTab}`).inert = false;
  markTab(hubTab);
  if (!clickHistoryBack && history.state?.drumTab === 'metronome') {
    clickHistoryBack = true;
    history.back();
  }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) stopClick(); });

// 듣는 방식이나 음표가 바뀌면 재생을 멈춘다.
function changeClick() {
  medleyResume = false;
  applyClick();
  renderClick();
  updateControls();
  updateTime();
}
function setClickMode(mode) {
  if (requiresPracticeClick()) {
    if (mode === 'music' || (mode === 'mixed' && mixWhy)) return;
    exerciseMode = mode;
  } else clickMode = mode;
  changeClick();
}
on('#click-mode', 'click', ({ target }) => {
  const { mode } = target.dataset;
  if (!mode || target.disabled) return;
  if (chainDialog.open) {
    saveChainSettings({ mode });
    renderClick();
  } else if (mode !== practiceClickMode()) setClickMode(mode);
});
for (const [id, key] of mixBars) {
  const set = (value) => {
    saveClick({ [key]: value });
    player?.setVolumes(practiceClickVolumes());
    renderClick();
  };
  const hear = () => {
    if (key !== 'click') return;
    const volumes = chainDialog.open ? requiredClickVolumes() : practiceClickVolumes();
    taste(0, mixVolumes(volumes).click);
  };
  on(id, 'input', () => set($(id).valueAsNumber));
  on(id, 'change', hear);
  bindReset($(id), () => {
    set(clickFirst[key]);
    hear();
  });
}
on('#click-split', 'click', ({ target }) => {
  const button = target.closest('[data-split]');
  if (!button) return;
  setTempo({ split: Number(button.dataset.split) });
  if (cur) changeClick();
  taste(2);
});
on('#click-accent', 'change', () => {
  saveClick({ accent: $('#click-accent').checked });
  (cur ? player : clicker).setLevels(clickLevel);
  renderClick();
  taste(2);
});
function changeRest(changes) {
  saveClick(changes);
  applyRest(cur ? player : clicker);
  renderClick();
}
on('#click-rest', 'change', ({ target }) => changeRest({ rest: target.checked }));
for (const [id, key] of [['#click-rest-on', 'restOn'], ['#click-rest-off', 'restOff']]) {
  bindNumber(id, { get: () => click[key], set: (value) => changeRest({ [key]: value }), min: 1, max: 8, first: clickFirst[key] });
}

function changeDelay(changes) {
  Object.assign(delay, changes);
  saveLocal(delayKey, delay);
  if (!delay.on || !delay.ms) {
    if (!delay.on) displayHistory.length = 0;
    clearCues(leadTimers, true);
    clearCues(dotTimers, true);
  }
  renderClick();
  if (cur && !practice.hidden) updateTime();
}
on('#click-delay', 'change', ({ target }) => changeDelay({ on: target.checked }));
bindNumber('#click-delay-ms', { get: () => delay.ms, set: (ms) => changeDelay({ ms }), min: 0, max: 500, step: 10, first: delayFirst });

bindDial('click-', $('#click-tempo .num-unit'), {
  get: () => click.bpm, limits: () => [20, 400, 400], show: (bpm) => setTempo({ bpm }),
  reset() { if (click.bpm !== clickFirst.bpm) setTempo({ bpm: clickFirst.bpm }); },
});
for (const [id, by] of [['#click-beats-less', -1], ['#click-beats-more', 1]]) {
  on(id, 'click', () => setTempo({ beats: Math.min(12, Math.max(1, click.beats + by)) }));
}
bindReset($('#click-beats'), () => { if (click.beats !== clickFirst.beats) setTempo({ beats: clickFirst.beats }); });
on('#click-bpm', 'input', () => fitNum($('#click-bpm')));
on('#click-bpm', 'change', () => {
  const value = Math.round($('#click-bpm').valueAsNumber);
  const bpm = Number.isFinite(value) ? Math.min(400, Math.max(20, value)) : click.bpm;
  showStatus($('#click-state'), bpm !== value ? 'BPM은 20에서 400 사이로 적어 주세요.' : '');
  setNum($('#click-bpm'), bpm);
  setTempo({ bpm });
});
on('#click-bpm', 'keydown', (event) => { if (event.key === 'Enter') $('#click-bpm').blur(); });
function toggleClick() {
  // 적던 BPM은 시작하기 전에 반영한다.
  if (document.activeElement?.matches('input')) document.activeElement.blur();
  if (clicker.running) return stopClick();
  showStatus($('#click-state'));
  taster.stop();
  clicker.start({ bpm: click.bpm, beats: click.beats, split: click.split }).catch(clickFailed).finally(() => {
    renderClick();
    keepAwake();
  });
  renderClick();
  keepAwake();
}
// 소리 장치가 켜져 있으면 손이 닿는 순간 시작하고 멈춘다. 꺼져 있으면 iOS가 소리를 허락하는 click에서 켠다.
let pressed = false; // 이번 누름을 pointerdown에서 이미 처리했는지
on('#click-start', 'pointerdown', ({ isPrimary, button }) => {
  if (!isPrimary) return;
  pressed = !button && soundAwake();
  if (pressed) toggleClick();
});
on('#click-start', 'click', () => {
  if (!pressed) return toggleClick();
  pressed = false;
  // pointerdown에서 청한 화면 켜짐이 거절됐으면 여기서 다시 청한다.
  void Promise.resolve(awake).then(keepAwake);
});
on('#click-start', 'pointercancel', () => { pressed = false; });
on('#click-start', 'keydown', () => { pressed = false; }); // 밖에서 뗀 누름이 남아 있지 않게
// 화면을 나갔다 온 뒤에는 창 안을 처음 만질 때 다시 켠다.
clickDialog.addEventListener('pointerup', warmSound);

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
  } catch (error) {
    showStatus(backupState, error instanceof MissingSourceError ? error.message : '백업을 만들지 못했습니다. 다시 시도해 주세요.', 'error');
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

/* ---------- 영상으로 드릴 만들기 ---------- */
// 저장을 누르기 전까지는 여기에만 있다. 창을 닫아도 남는다.
const newDrillWork = () => ({ request: null, progress: '', list: null, at: 0, dropped: 0, saved: new Set(), undo: new Map(), selected: null, saving: false });
let videoWork = newDrillWork();
let drillWork = videoWork; // 패드나 세트를 보고 있을 때도 videoWork는 계속 쓴다.
// 앱이 다시 켜져도 맥의 일을 이어 받도록 일 이름과 저장한 순번을 남긴다.
const drillJobKey = 'drum-practice.drill-job';
const forgetDrillJob = () => saveLocal(drillJobKey, null);
const presetCopy = {
  pad: [
    ['한 번씩, 두 번씩', '오른손과 왼손을 번갈아 한 번씩 치고, 이어서 두 번씩 쳐요.'],
    ['왼손만 치기', '왼손으로 같은 간격을 유지하며 쳐요.'],
    ['오른손 다음 왼손', '오른손으로 네 번 친 다음, 왼손으로 네 번 쳐요.'],
    ['두 손으로 동시에 치기', '두 손을 맞춰 치고, 다음 마디에서 두 배로 자주 쳐요.'],
    ['두 손으로 작게, 그다음 크게', '두 손으로 나란히 치다가 뒤쪽 네 음을 더 세게 쳐요.'],
    ['같은 박에 더 자주 치기', '한 박에 한 번, 두 번, 네 번, 다시 한 번씩 쳐요.'],
  ],
  kit: [
    ['심벌 열고 닫기', '발로 두 장의 심벌을 닫고, 열린 소리를 낸 다음 다시 닫아요.'],
    ['발로 치며 심벌 더하기', '발로 큰북을 일정하게 치다가 손으로 심벌을 더해요.'],
    ['짧게 몰아치고 처음으로', '마지막에 작은북을 네 번 빠르게 치고 첫 박으로 돌아와요.'],
  ],
};
const presetWorks = Object.fromEntries(Object.entries(PRESETS).map(([preset, source]) => [
  preset, { ...newDrillWork(), preset, list: readDrills(source).drills },
]));

let drillLayout;
let drillPlaying = false;
let preview;
let previewRequest;
let previewClick; // 연습 화면 재생과 함께 치는 메트로놈
let discardAsked = false;
let dupAsked;
const drillScreen = $('#drills');
const drillPaper = $('.drill-paper');
const drillStrip = $('#drill-score');
const drillCanvas = $('#drill-score canvas');
const drillMore = $('#drill-more');
const drillCorrection = $('#drill-correction');

function drillSay(message, tone, work = drillWork) {
  work.status = [message, tone];
  if (work === drillWork) showStatus($(chartEdit ? '#chart-edit-state' : '#drill-state'), message, tone);
}

const currentDrill = () => drillPlaying ? drillWork.list[drillWork.at] : null;
function drillName(work, index) {
  const { list, preset } = work;
  const { title } = list[index];
  return preset && title === PRESETS[preset].drills[index].title ? presetCopy[preset][index][0] : title;
}

const presetKey = (preset, index) => `${preset}:${PRESETS[preset].drills[index].title}`;

function fillDrillList(node, work) {
  node.replaceChildren(...work.list.map((drill, index) => {
    const description = work.preset ? presetCopy[work.preset][index][1]
      : drill.bars.some(({ notes }) => notes.some(({ hand }) => hand))
        ? '영상에 나온 손 표시를 따라 쳐요.'
        : '영상에 나온 리듬을 듣고 따라 쳐요.';
    const button = element('button', { type: 'button' },
      element('b', { textContent: drillName(work, index) }),
      element('small', { textContent: description }));
    button.addEventListener('click', () => showDrill(index, work));
    const row = element('li', {}, button);
    row.dataset.at = index;
    return row;
  }));
}

// 기본 연습 한 줄. mine은 지정한 연습 목록의 줄이다.
function presetRow(preset, index, mine) {
  const work = presetWorks[preset];
  const key = presetKey(preset, index);
  const name = drillName(work, index);
  const starred = exercises.starred.includes(key);
  const button = element('button', { type: 'button' },
    element('b', { textContent: name }),
    element('small', { textContent: mine ? `${preset === 'pad' ? '패드' : '드럼 세트'} · ${work.list[index].bpm} BPM` : presetCopy[preset][index][1] }));
  button.addEventListener('click', () => showDrill(index, work));
  const row = element('li', {}, button);
  if (!mine) {
    row.dataset.at = index;
    const star = element('button', { type: 'button', className: 'star', textContent: starred ? '★' : '☆', ariaPressed: String(starred), ariaLabel: `${name} 지정` });
    star.addEventListener('click', () => {
      exercises.starred = starred ? exercises.starred.filter((item) => item !== key) : [...exercises.starred, key];
      saveExercises();
      renderPracticeLists();
      $(`#drill-${preset}-items [data-at="${index}"] .star`)?.focus({ preventScroll: true });
    });
    row.append(star);
  }
  return swipeRow(row, name, () => {
    const before = { starred: exercises.starred, hidden: exercises.hidden };
    exercises.starred = before.starred.filter((item) => item !== key);
    if (!mine) exercises.hidden = [...before.hidden, key];
    saveExercises();
    renderPracticeLists();
    toast(mine ? `‘${name}’을(를) 지정에서 뺐습니다.` : `‘${name}’ 연습을 지웠습니다.`, () => {
      Object.assign(exercises, before);
      saveExercises();
      renderPracticeLists();
    });
  });
}

const savedExercises = (side) => songs.filter(({ song }) => exerciseSide(song) === side);
const shownPresets = (side) => presetWorks[side].list.map((_, index) => index).filter((index) => !exercises.hidden.includes(presetKey(side, index)));

function savedRow(item) {
  const { song } = item;
  const button = element('button', { type: 'button' },
    element('b', { textContent: song.title }),
    element('small', { textContent: `${exerciseSide(song) === 'pad' ? '패드' : '드럼 세트'} · ${Math.round(song.tempo?.bpm ?? 0) || '-'} BPM` }));
  button.addEventListener('click', () => openSong(item, button));
  return swipeRow(element('li', {}, button), song.title, () => removeSong(item));
}

function renderPracticeLists() {
  const side = exercises.side === 'kit' ? 'kit' : 'pad';
  for (const button of $('#side').children) button.setAttribute('aria-pressed', String(button.dataset.side === side));
  const mine = [
    ...savedExercises(side).map(savedRow),
    ...shownPresets(side).filter((index) => exercises.starred.includes(presetKey(side, index))).map((index) => presetRow(side, index, true)),
  ];
  $('#mine-items').replaceChildren(...mine);
  $('#mine-empty').hidden = Boolean(mine.length);
  for (const preset of Object.keys(presetWorks)) {
    const list = $(`#drill-${preset}-items`);
    list.hidden = preset !== side;
    list.replaceChildren(...shownPresets(preset).map((index) => presetRow(preset, index)));
  }
  $('#drill-restore').hidden = !exercises.hidden.some((key) => key.startsWith(`${side}:`));
  $('#drill-restore').textContent = '지운 기본 연습 다시 꺼내기';
  $('#drill-library').open = exercises.basic;
  $('#weak-section').hidden = side !== 'kit' || !weakSongs().length;
  void renderWeakItems();
}

let weakRender = 0;

const weakRanges = (song, bars, points) => weakSections(weakBars(bars, song.pageIds, points));
function weakNumbers(song, bars) {
  const laid = { song, bars };
  layoutLines(laid);
  return laid.lines.flatMap(({ nums }) => nums);
}

async function renderWeakItems() {
  const render = ++weakRender;
  const groups = await Promise.all(weakSongs().map(async (item) => {
    try {
      const { song, bars } = await repo.load(item.song.id);
      const numbers = weakNumbers(song, bars);
      const pageIds = song.pageIds;
      // 저장 중일 수 있어 목록의 표시를 쓴다.
      const points = item.song.loop.weak ?? [];
      const rows = weakRanges(song, bars, points).map((range, at) => {
        const name = rangeName(range, numbers);
        const button = element('button', { type: 'button' },
          element('b', { textContent: song.title }), element('small', { textContent: name }));
        button.addEventListener('click', () => openWeak(item, at, button));
        return swipeRow(element('li', {}, button), `${song.title} ${name}`, () => {
          const kept = points.filter((point) => !weakBars(bars, pageIds, [point]).some((index) => index >= range.first && index <= range.last));
          void saveWeak(item, bars, kept);
          toast(`‘${song.title}’ ${name}를 약한 부분에서 뺐습니다.`, () => void saveWeak(item, bars, points));
        });
      });
      return rows;
    } catch (error) {
      console.error('약한 부분을 읽지 못했습니다.', error);
      return [];
    }
  }));
  if (render === weakRender) $('#weak-items').replaceChildren(...groups.flat());
}

async function saveWeak(item, bars, weak) {
  const before = item.song.loop;
  item.song.loop = { ...before, weak };
  renderWeakAll();
  renderPracticeLists();
  try {
    // 막대(bars)는 다시 쓰지 않는다. 그사이 다른 기기에서 바뀐 박자를 옛값으로 덮지 않게.
    await repo.saveChartLoop(item.song.id, { weak }, bars, item.song.pageIds);
    scheduleSync();
  } catch (error) {
    item.song.loop = before;
    renderWeakAll();
    renderPracticeLists();
    toast(saveFailed(error));
  }
}

async function openWeak(item, at, button) {
  await openSong(item, button);
  const song = cur;
  if (song?.id !== item.song.id || practice.hidden) return;
  if (!practiceReady() && !video.error) await new Promise((done) => {
    const target = video;
    const waiting = new AbortController();
    for (const type of ['loadedmetadata', 'error']) target.addEventListener(type, () => {
      waiting.abort();
      done();
    }, { signal: waiting.signal });
  });
  if (cur !== song || practice.hidden || !practiceReady()) return;
  enterWeak(at);
}

on('#side', 'click', (event) => {
  const side = event.target.closest('button')?.dataset.side;
  if (!side) return;
  exercises.side = side;
  saveExercises();
  renderPracticeLists();
});
on('#drill-library', 'toggle', () => {
  exercises.basic = $('#drill-library').open;
  saveExercises();
});
on('#drill-restore', 'click', () => {
  exercises.hidden = exercises.hidden.filter((key) => !key.startsWith(`${exercises.side === 'kit' ? 'kit' : 'pad'}:`));
  saveExercises();
  renderPracticeLists();
});

/* ---------- 연습 시작 ---------- */
const chainDialog = $('#chain-dialog');
const chainKey = 'drum-practice.chain-settings';
const chainFirstBpm = 100;
const chainLimits = [30, 300, 300];
const savedChain = readLocal(chainKey);
const chainModes = [...document.querySelectorAll('#click-mode button')];
const chainSettings = {
  mode: chainModes.some(({ dataset }) => dataset.mode === savedChain?.mode) ? savedChain.mode : 'mixed',
  fixed: savedChain?.fixed === true,
  bpm: Number.isInteger(savedChain?.bpm) && savedChain.bpm >= chainLimits[0] && savedChain.bpm <= chainLimits[2]
    ? savedChain.bpm : chainFirstBpm,
};
let chainPicked = [];
let chainChoices = [];
let chain = null;

const chainMode = () => chainSettings.mode === 'music' ? 'mixed' : chainSettings.mode;
const chainModeName = (mode) => chainModes.find(({ dataset }) => dataset.mode === mode).textContent;

function renderChainSettings() {
  $('#chain-sound').textContent = `소리 설정 · ${chainModeName(chainMode())}`;
  for (const button of $('#chain-speed-mode').children) button.ariaPressed = (button.dataset.bpm === 'fixed') === chainSettings.fixed;
  $('#chain-speed').hidden = !chainSettings.fixed;
  setNum($('#chain-bpm'), chainSettings.bpm);
  $('#chain-slower').disabled = chainSettings.bpm === chainLimits[0];
  $('#chain-faster').disabled = chainSettings.bpm === chainLimits[2];
}

function saveChainSettings(changes) {
  Object.assign(chainSettings, changes);
  saveLocal(chainKey, chainSettings);
  renderChainSettings();
}

on('#chain-sound', 'click', () => { if (!chain) openClick(); });
on('#chain-speed-mode', 'click', ({ target }) => {
  if (target.dataset.bpm) saveChainSettings({ fixed: target.dataset.bpm === 'fixed' });
});
bindDial('chain-', $('#chain-speed .num-unit'), {
  get: () => chainSettings.bpm, limits: () => chainLimits,
  show: (bpm) => saveChainSettings({ bpm }), reset: () => saveChainSettings({ bpm: chainFirstBpm }),
});
on('#chain-bpm', 'change', ({ target }) => {
  const bpm = Math.round(target.valueAsNumber);
  if (Number.isFinite(bpm)) saveChainSettings({ bpm: Math.max(chainLimits[0], Math.min(chainLimits[2], bpm)) });
  else renderChainSettings();
});
on('#chain-bpm', 'keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) event.target.blur(); });

const chainSong = (item) => ({ key: item.song.id, name: item.song.title, bpm: item.song.tempo?.bpm, item });
const chainOrder = (key) => chainPicked.indexOf(key) + 1;

function renderChainGroup(group, choices) {
  const list = $(`#chain-${group}`);
  list.parentElement.hidden = !choices.length;
  list.replaceChildren(...choices.map(({ key, name, bpm }) => {
    const button = element('button', { type: 'button', ariaPressed: 'false' },
      element('b', { textContent: name }), element('small', { textContent: bpm ? `${Math.round(bpm)} BPM` : 'BPM 모름' }));
    button.addEventListener('click', () => {
      chainPicked = chainOrder(key) ? chainPicked.filter((picked) => picked !== key) : [...chainPicked, key];
      showStatus($('#chain-status'));
      renderChainOrder();
    });
    const row = element('li', {}, button, element('span', { className: 'order' }));
    row.dataset.choice = key;
    return row;
  }));
}

function renderChainOrder() {
  for (const row of $('#chain-items').querySelectorAll('li')) {
    const order = chainOrder(row.dataset.choice);
    row.firstElementChild.ariaPressed = Boolean(order);
    row.lastElementChild.textContent = order || '';
  }
  const start = $('#chain-start');
  start.textContent = chainPicked.length ? `${chainPicked.length}개 시작` : '전체 시작';
  start.disabled = !chainSelection().length;
  const empty = $('#chain-empty');
  empty.hidden = !start.disabled;
  empty.textContent = chainChoices.some(({ basic }) => basic)
    ? '아래 기본 연습을 고르거나, 연습 목록에서 별을 눌러 지정하세요.'
    : '연습 목록에서 기본 연습을 다시 꺼내거나 연습을 지정하세요.';
}

const chainSelection = () => chainPicked.length ? chainPicked.map((key) => chainChoices.find((choice) => choice.key === key))
  : chainChoices.filter((choice) => !choice.basic);

// 메트로놈만 칠 때는 고른 빠르기로 마디와 악보를 같은 박에 맞춘다.
// 마디 표시를 얹을 수 있게 악보를 감싼다. boxes 는 악보에 대한 비율이다.
function chainMarks(node, boxes) {
  const paper = element('div', { className: 'whole' }, node);
  return { paper, marks: boxes.map((box) => {
    const mark = element('span', { className: 'chain-bar' });
    Object.assign(mark.style, { left: `${100 * box.x}%`, top: `${100 * box.y}%`, width: `${100 * box.w}%`, height: `${100 * box.h}%` });
    return { paper, mark };
  }) };
}

const chainGrid = (bars, from, span) => bars.map(({ pageId }, i) => ({ pageId, start: from + i * span }));

const drillRepeats = 4;

async function chainParts(group, run) {
  const { choice } = group;
  const { context } = run;
  const { mode, fixed } = run.settings;
  const target = fixed ? run.settings.bpm : null;
  if (choice.drill) {
    const bpm = target ?? choice.bpm;
    const drill = { ...choice.drill, title: choice.name, bpm };
    let buffer;
    if (mode !== 'click') {
      const pcm = renderDrill(drill);
      buffer = context.createBuffer(1, pcm.length, RATE);
      buffer.copyToChannel(pcm, 0);
    }
    const layout = layoutDrill(drill);
    const paper = element('canvas', { width: layout.width, height: layout.height });
    drawDrill(paper.getContext('2d'), drill, layout);
    const beats = beatsOf(drill.meter);
    const span = beats * 60 / bpm;
    const bars = chainGrid(drill.bars, LEAD, span);
    const whole = chainMarks(paper, layout.rows.flatMap(({ cells }) => cells));
    const part = { ...choice, bpm, beats, bars, buffer, from: LEAD, end: LEAD + bars.length * span, rate: 1,
      marks: whole.marks, papers: new Map([[undefined, whole.paper]]) };
    return Array.from({ length: drillRepeats }, (_, i) => ({ ...part, repeat: i + 1 }));
  }
  const { song, assets, bars: savedBars } = await repo.load(choice.item.song.id);
  if (chain !== run) return [];
  const byId = new Map(assets.filter(Boolean).map((asset) => [asset.id, asset]));
  const beats = song.tempo?.beats ?? 4;
  if (!savedBars.length) throw new Error('맞춘 마디가 없습니다');
  const ranges = choice.weak ? weakRanges(song, savedBars, choice.item.song.loop.weak ?? [])
    : [{ first: 0, last: savedBars.length - 1 }];
  if (!ranges.length) throw new Error('고른 마디가 없습니다');
  const papers = new Map();
  const pages = [];
  const laid = { song, bars: savedBars };
  if (choice.weak) layoutLines(laid);
  const numbers = laid.lines?.flatMap(({ nums }) => nums);
  const ids = new Set(ranges.flatMap(({ first, last }) => savedBars.slice(first, last + 1).map(({ pageId }) => pageId)));
  const pageAssets = choice.weak ? await sheetPageImages(song, byId) : [...ids].map((id) => byId.get(id));
  for (const asset of pageAssets) {
    if (chain !== run) return [];
    if (choice.weak && !ids.has(asset.id)) continue;
    const page = await readPage(asset);
    if (chain !== run) {
      URL.revokeObjectURL(page.image.src);
      return [];
    }
    group.urls.push(page.image.src);
    pages.push(page);
    page.image.alt = '연습 악보';
    papers.set(page.id, page.image);
  }
  const wholes = new Map();
  if (!choice.weak) {
    for (const [id, image] of papers) {
      const whole = chainMarks(image, savedBars.filter(({ pageId }) => pageId === id));
      papers.set(id, whole.paper);
      wholes.set(id, whole.marks);
    }
  }
  const decoded = new WeakMap();
  const parts = [];
  let original;
  for (const range of ranges) {
    const { first, last } = range;
    let bars = savedBars.slice(first, last + 1);
    const weakRows = [];
    const weakPapers = choice.weak ? bars.map((bar, i) => {
      const row = laid.lines.findLast(({ first: index }) => index <= first + i);
      const box = laid.written[row.line];
      if (i === 0 || row.first === first + i) {
        const paper = crop(box, undefined, pages.find(({ id }) => id === bar.pageId));
        paper.firstElementChild.alt = '연습 악보 줄';
        paper.append(inkLayer(bar.pageId, box, { song, pages }));
        weakRows.push(paper);
      }
      const mark = element('span', { className: 'chain-bar' });
      Object.assign(mark.style, {
        left: `${100 * (bar.x - box.x) / box.w}%`, width: `${100 * bar.w / box.w}%`,
        top: `${100 * (bar.y - box.y) / box.h}%`, height: `${100 * bar.h / box.h}%`,
      });
      return { row: weakRows.length - 1, mark };
    }) : null;
    let from = 0, end, rate = 1, looper;
    let timingBars, timingEnd;
    let bpm = target ?? song.tempo?.bpm;
    const media = byId.get(song.mediaId);
    if (mode === 'mixed' && media) {
      looper = createLooper({ onStop: () => {
        if (context.state === 'running') chainClickOnly(run, group);
        else chainFailed(run);
      } });
      group.loopers.push(looper);
      let ready;
      try {
        ready = await looper.load(media.blob, decoded);
      } catch {
        ready = false;
      }
      if (chain !== run) return [];
      if (ready) {
        const { duration } = looper;
        original ??= clickBpm({ tempo: song.tempo, lines: linesOf(savedBars, duration), bars: savedBars }, beats, duration);
        bpm = target ?? original;
        rate = bpm / original;
        from = bars[0].start;
        end = endSec(savedBars, last, duration);
      }
      if (!ready || !Number.isFinite(end) || !(from >= 0 && end > from && end <= looper.duration) ||
          !(Number.isFinite(rate) && rate > 0)) {
        looper.unload();
        looper = undefined;
      }
    }
    if (looper) {
      if (choice.weak) bars[bars.length - 1] = { ...bars.at(-1), end };
      if (last === 0 && savedBars[1]?.start === end) {
        // 첫 마디만 재생해도 못갖춘마디의 박 간격은 다음 마디에서 잰다.
        timingEnd = endSec(savedBars, 1, looper.duration);
        timingBars = [bars[0], { ...savedBars[1], end: timingEnd }];
      }
    } else {
      if (!(Number.isFinite(bpm) && bpm > 0)) {
        bpm = clickBpm({ tempo: song.tempo, lines: linesOf(savedBars, Infinity), bars: savedBars }, beats, savedBars.at(-1).end);
      }
      if (!(Number.isFinite(bpm) && bpm > 0)) bpm = click.bpm;
      from = 0;
      rate = 1;
      const span = beats * 60 / bpm;
      bars = chainGrid(bars, from, span);
      end = bars.length * span;
      if (mode === 'mixed') group.clickOnly = true;
    }
    const marks = choice.weak ? null : savedBars.slice(first, last + 1).map((bar) =>
      wholes.get(bar.pageId)[savedBars.filter(({ pageId }) => pageId === bar.pageId).indexOf(bar)]);
    const tempo = looper && first === 0 ? song.tempo : null;
    const weakName = choice.weak ? rangeName(range, numbers) : '';
    const pass = choice.weak ? passName(numbers, first) : '';
    parts.push({ ...choice, bpm, beats, bars, from, end, rate, tempo, timingBars, timingEnd, looper, papers, weakRows, weakPapers, weakName, pass, marks });
  }
  return parts;
}

function stopChainGroup(group, unload = true) {
  group.plan = null;
  clearTimeout(group.timer);
  group.metronome?.stop();
  for (const source of group.sources) source.stop();
  group.sources.clear();
  for (const looper of group.loopers) {
    if (unload) looper.unload();
    else looper.stop();
  }
  if (unload) for (const url of group.urls) URL.revokeObjectURL(url);
}

function stopChain() {
  if (!chain) return;
  const run = chain;
  chain = null;
  clearTimeout(run.timer);
  run.counter?.stop();
  const now = run.context ? heardAt() : 0;
  for (const group of run.groups) {
    recordChain(group, now);
    const part = group.parts[group.logged];
    if (part && now > part.start) note(chainEntry(part), now - part.start, 0);
    stopChainGroup(group);
  }
  if (run.loading) stopChainGroup(run.loading);
  $('#chain-count').hidden = true;
  $('#chain-paper').replaceChildren();
  $('#chain-peek').replaceChildren();
  $('#chain-peek').part = undefined;
  $('#chain-pick').hidden = false;
  $('#chain-play').hidden = true;
  if (chainDialog.open) $('#chain-start').focus({ preventScroll: true });
  keepAwake();
}

function chainStatus(run, message = '', tone = '') {
  showStatus($('#chain-status'), [...run.skipped, ...run.clickOnly, message].filter(Boolean).join(' '), tone);
}

function chainClickOnly(run, group) {
  if (chain !== run) return;
  run.clickOnly.add(`‘${group.choice.name}’ 반주를 함께 재생할 수 없어 메트로놈으로 칩니다.`);
  chainStatus(run);
}

function chainFailed(run) {
  if (chain !== run) return;
  stopChain();
  chainStatus(run, '소리를 준비하지 못했습니다. 다시 시도해 주세요.', 'error');
}

function skipChainGroup(run, group) {
  const i = run.groups.indexOf(group);
  if (chain !== run || i < 0) return;
  run.groups.splice(i, 1);
  stopChainGroup(group);
  for (const part of group.parts.slice(0, group.logged)) run.barOffset += part.bars.length;
  run.skipped.push(`‘${group.choice.name}’ 연습을 열지 못해 건너뛰었습니다.`);
  chainStatus(run);
  // 다음 항목을 이미 예약했다면 시간을 당겨 다시 예약한다.
  if (i === 0) {
    run.counter?.stop();
    run.counter = null;
    const [next] = run.groups;
    if (next) {
      stopChainGroup(next, false);
      scheduleChainGroup(run, next);
    }
  }
  showChain(run);
  void fillChain(run);
}

async function scheduleChainAudio(run, group, plan, i = 0) {
  if (group.plan !== plan) return;
  const { context, volume } = run;
  for (; i < group.parts.length; i++) {
    const part = group.parts[i];
    // 음높이 보정 작업은 이 구간이 시작되기 직전에만 연다.
    const wait = part.start - context.currentTime - Math.max(0.5, leadOf(context) + 0.2);
    if (wait > 0.01) {
      group.timer = setTimeout(() => void scheduleChainAudio(run, group, plan, i), wait * 1000);
      return;
    }
    try {
      if (part.looper) {
        const { from: a, end: b, rate } = part;
        const ready = await part.looper.prepare({ a, b, rate, loop: false });
        if (group.plan !== plan) return;
        if (!ready) throw new Error();
        part.looper.setVolume(volume.music);
        part.looper.start(part.from, part.start);
      } else if (part.buffer) {
        const source = context.createBufferSource();
        source.buffer = part.buffer;
        const gain = context.createGain();
        gain.gain.value = volume.music;
        source.connect(gain).connect(audioOutput(context));
        source.start(part.start, part.from, part.until - part.start);
        group.sources.add(source);
        source.onended = () => {
          source.disconnect();
          gain.disconnect();
          group.sources.delete(source);
        };
      }
    } catch {
      if (group.plan !== plan) return;
      part.looper?.stop();
      chainClickOnly(run, group);
    }
  }
}

function scheduleChainGroup(run, group, previous) {
  const { context } = run;
  const first = group.parts[0];
  let when = Math.max(previous?.until ?? 0, context.currentTime + Math.max(0.3, leadOf(context)));
  if (!run.started) {
    const { timingBars = first.bars, timingEnd = first.end } = first;
    const { length, times } = countIn(timingBars, first.beats, first.from, timingEnd, first.tempo);
    run.count = times.length;
    const clicks = times.map((time, beat) => ({ time, beat, part: 0, split: 1 }));
    void run.counter.follow({ clicks, anchor: { at: when, a: 0, b: length, rate: first.rate, loop: false } })
      .then((started) => { if (!started && run.counter) chainFailed(run); }, () => chainFailed(run));
    when += length / first.rate;
    run.started = true;
  }
  group.start = when;
  group.barOffset = previous ? previous.barOffset + previous.barCount : run.barOffset;
  let barOffset = 0;
  const clicks = [];
  for (const part of group.parts) {
    part.start = when;
    part.until = when += (part.end - part.from) / part.rate;
    if (group.metronome) {
      const { timingBars = part.bars, timingEnd = part.end } = part;
      for (const beat of clickTimes(timingBars, part.beats, timingEnd, click.split, Boolean(part.tempo))) {
        if (beat.time < part.from - 1e-6 || beat.time >= part.end - 1e-6) continue;
        clicks.push({ ...beat, time: part.start - group.start + (beat.time - part.from) / part.rate, bar: barOffset + beat.bar });
      }
    }
    barOffset += part.bars.length;
  }
  group.until = when;
  group.barCount = barOffset;
  const plan = group.plan = {};
  if (group.metronome) {
    void group.metronome.follow({ clicks, anchor: { at: group.start, a: 0, b: when - group.start, rate: 1, loop: false },
      barOffset: group.barOffset }).then((started) => {
      if (!started && group.plan === plan) skipChainGroup(run, group);
    }, () => { if (group.plan === plan) skipChainGroup(run, group); });
  }
  if (run.settings.mode !== 'click') queueMicrotask(() => void scheduleChainAudio(run, group, plan));
}

async function fillChain(run) {
  // 재생이 끝난 항목을 놓아 준 뒤에야 그다음 음원을 푼다.
  while (chain === run && !run.loading && run.groups.length < 2 && run.next < run.choices.length) {
    const choice = run.choices[run.next++];
    const group = run.loading = { choice, urls: [], loopers: [], sources: new Set(), logged: 0 };
    try {
      group.parts = await chainParts(group, run);
      if (chain !== run) return;
      group.metronome = createMetronome({ onStop: () => chainFailed(run) });
      group.metronome.setLevels(clickLevel);
      group.metronome.setVolume(run.volume.click);
      applyRest(group.metronome);
      await group.metronome.setSound(clickSound(), { fallback: true });
      if (chain !== run) return;
      scheduleChainGroup(run, group, run.groups.at(-1));
      run.groups.push(group);
      if (group.clickOnly) chainClickOnly(run, group);
    } catch {
      if (chain !== run) return;
      stopChainGroup(group);
      run.skipped.push(`‘${choice.name}’ 연습을 열지 못해 건너뛰었습니다.`);
      chainStatus(run);
    }
    run.loading = null;
    showChain(run);
  }
}

async function startChain() {
  if (chain || $('#chain-start').disabled) return;
  const choices = chainSelection();
  if (document.activeElement === $('#chain-bpm')) $('#chain-bpm').blur();
  stopPreview();
  stopClickSheet();
  const run = chain = { settings: { ...chainSettings, mode: chainMode() }, choices, groups: [], skipped: [], clickOnly: new Set(), next: 0, finished: 0, barOffset: 0 };
  const { mode } = run.settings;
  showStatus($('#chain-status'));
  $('#chain-pick').hidden = true;
  $('#chain-play').hidden = false;
  $('#chain-stop').focus({ preventScroll: true });
  const count = $('#chain-count');
  count.hidden = true;
  $('#chain-count-info').hidden = true;
  $('#chain-now').textContent = '소리를 준비하는 중입니다.';
  $('#chain-listening').textContent = `${chainModeName(mode)} · 소리와 BPM은 멈춘 뒤 바꿀 수 있습니다.`;
  showChainNext(run, 1);
  keepAwake();
  try {
    await wake();
    if (chain !== run) return;
    run.context = audio();
    const volume = run.volume = mode === 'mixed' ? requiredClickMix() : { music: 1, click: 1 };
    const counter = run.counter = createMetronome({
      onBeat: (beat) => {
        if (chain !== run || run.counter !== counter) return;
        count.textContent = run.count - beat;
        count.hidden = false;
        $('#chain-now').textContent = '';
      },
      onStop: () => chainFailed(run),
    });
    counter.setLevels(clickLevel);
    counter.setVolume(volume.click);
    await counter.setSound(clickSound(), { fallback: true });
    if (chain === run) await fillChain(run);
  } catch { chainFailed(run); }
}

function showChain(run) {
  if (chain !== run) return;
  clearTimeout(run.timer);
  const now = heardAt();
  let group = run.groups[0];
  while (group) {
    recordChain(group, now);
    if (group.logged !== group.parts.length) break;
    stopChainGroup(run.groups.shift());
    run.finished++;
    run.barOffset = group.barOffset + group.barCount;
    group = run.groups[0];
    void fillChain(run);
  }
  if (!group) {
    $('#chain-count').hidden = true;
    if (run.loading || run.next < run.choices.length) {
      $('#chain-now').textContent = '다음 연습을 준비하는 중입니다.';
      $('#chain-count-info').hidden = true;
      $('#chain-paper').replaceChildren();
      showChainNext(run, run.finished + 1);
      return;
    }
    stopChain();
    return chainStatus(run, run.finished ? '연습을 마쳤습니다.' : '재생할 연습이 없습니다.', run.finished ? '' : 'error');
  }

  const part = group.parts[group.logged];
  const bar = Math.max(0, part.bars.findLastIndex(({ start }) => start <= part.from + (now - part.start) * part.rate));
  let next = part.until;
  let shown = part;
  let shownBar = bar;
  const following = group.logged === group.parts.length - 1 ? run.groups[1]?.parts[0] : undefined;
  if (now < group.start) next = group.start;
  else if (following) {
    const turn = Math.max(part.start, following.start - 60 / following.bpm);
    if (now >= turn) {
      shown = following;
      shownBar = 0;
    } else next = Math.min(next, turn);
  }
  if (shown === part && now >= group.start) {
    const after = part.bars[bar + 1];
    const turns = after && part.start + (after.start - part.from) / part.rate;
    if (turns > now) next = Math.min(next, turns);
    for (let i = bar + 1; i < part.bars.length; i++) {
      if (!part.weakPapers && part.bars[i].pageId === part.bars[i - 1].pageId) continue;
      const at = part.start + (part.bars[i].start - part.from) / part.rate;
      const turn = part.weakPapers ? at : Math.max(part.start, at - 60 / part.bpm);
      if (turn > now) {
        next = Math.min(next, turn);
        break;
      }
      shownBar = i;
    }
  }
  const counting = Boolean(run.counter) && now < group.start;
  if (!counting) {
    $('#chain-count').hidden = true;
    if (run.counter) {
      run.counter.stop();
      run.counter = null;
    }
  }
  const label = counting ? $('#chain-count-info') : $('#chain-now');
  $('#chain-count-info').hidden = !counting;
  const upcoming = shown !== part || (!counting && now < group.start);
  const order = run.finished + (shown === part ? 1 : 2);
  chainLabel(label, run, shown, order, upcoming);
  // 아래 줄은 지금 치는 연습 기준이다. 악보를 한 박 먼저 넘겨도 앞서 바뀌지 않는다.
  // 같은 연습을 되풀이하는 것은 '다음'이 아니다.
  const own = part.repeat ? undefined : group.parts[group.logged + 1];
  showChainNext(run, run.finished + (own ? 1 : 2), own ?? run.groups[1]?.parts[0]);
  const weak = shown.weakPapers?.[shownBar];
  const paper = weak ? shown.weakRows[weak.row] : shown.papers.get(shown.bars[shownBar].pageId);
  const sheet = $('#chain-paper');
  const current = weak ?? (shown.marks?.[bar]?.paper === paper ? shown.marks[bar] : undefined);
  const mark = !upcoming && !counting ? current?.mark : undefined;
  const previousMark = sheet.querySelector('.chain-bar');
  if (previousMark !== mark) previousMark?.remove();
  if (paper !== sheet.firstElementChild) {
    const rows = weak ? shown.weakRows.slice(weak.row) : [paper];
    if (rows.length > 1) {
      // 같은 너비로 그린 첫 두 줄이 악보 칸에 들어가는 최대 너비를 구한다.
      const heightPerWidth = rows.slice(0, 2).reduce((sum, row) => sum + 1 / Number(row.style.getPropertyValue('--ratio')), 0);
      sheet.style.setProperty('--chain-pair-ratio', 1 / heightPerWidth);
    }
    sheet.replaceChildren(...rows);
    sheet.scrollTop = 0;
  }
  if (mark && mark !== previousMark) {
    paper.append(mark);
    mark.scrollIntoView({ block: 'nearest' });
  }
  run.timer = setTimeout(() => showChain(run), Math.max(4, (next - now) * 1000) + 10);
}

function recordChain(group, now) {
  for (let part; (part = group.parts[group.logged]) && now >= part.until; group.logged++) {
    note(chainEntry(part), part.until - part.start, 1);
  }
}

function showChainNext(run, order, part) {
  const node = $('#chain-next-text');
  const peek = $('#chain-peek');
  const choice = run.loading?.choice ?? run.choices[run.next];
  if (part || choice) {
    const { name } = part ?? choice;
    const bpm = part ? part.bpm : run.settings.fixed ? run.settings.bpm : choice.bpm;
    chainLabel(node, run, { name, bpm, weakName: part?.weakName }, order, true);
  } else if (node.textContent !== '마지막 연습') {
    node.textContent = '마지막 연습';
  }
  if (peek.part === part) return;
  peek.part = part;
  peek.replaceChildren(...part ? [chainPeek(part)] : []);
}

// 다음 연습의 첫 줄. 원래 노드는 차례가 오면 써야 하므로 베낀다.
function chainPeek(part) {
  const weak = part.weakPapers?.[0];
  const paper = weak ? part.weakRows[weak.row] : part.papers.get(part.bars[0].pageId);
  if (weak) {
    const copy = paper.cloneNode(true);
    copy.querySelector('.chain-bar')?.remove();
    return copy;
  }
  // 첫 줄만 잘라 비율을 유지한 채 미리보기 칸에 맞춘다.
  const source = paper.firstElementChild;
  const { top, height } = part.marks[0].mark.style;
  const y = parseFloat(top) / 100;
  const h = Math.min(1 - y, parseFloat(height) / 100);
  const width = source.naturalWidth ?? source.width;
  const imageHeight = source.naturalHeight ?? source.height;
  if (source instanceof HTMLImageElement) {
    return crop({ x: 0, y, w: 1, h }, undefined, { image: source, ratio: width / imageHeight });
  }
  const copy = element('canvas', { width, height: Math.max(1, Math.ceil(imageHeight * h)) });
  copy.style.setProperty('--ratio', width / copy.height);
  copy.getContext('2d').drawImage(source, 0, y * imageHeight, width, imageHeight * h, 0, 0, width, copy.height);
  return copy;
}

function chainLabel(node, run, { name, bpm, weakName, repeat }, order, upcoming) {
  const total = run.choices.length - run.skipped.length;
  const lead = `${upcoming ? '다음 · ' : ''}${order}/${total} · `;
  const tail = Number.isFinite(bpm) && bpm > 0 ? ` · ${Math.round(bpm)} BPM` : '';
  const range = weakName ? ` · ${weakName}` : repeat ? ` · ${repeat}/${drillRepeats}번째` : '';
  if (node.textContent === lead + name + range + tail) return;
  node.replaceChildren(element('span', { textContent: lead }),
    element('span', { className: 'chain-name', textContent: name, title: name }),
    ...range ? [element('span', { textContent: range })] : [],
    ...tail ? [element('span', { textContent: tail })] : []);
}

const chainEntry = ({ key, item, name, bpm, weakName, pass }) => ({
  id: weakName ? item.song.id : key, name, bpm: Math.round(bpm),
  ...weakName && { bars: weakName, weak: true }, ...pass && { pass },
});

on('#chain-open', 'click', () => {
  const side = exercises.side === 'kit' ? 'kit' : 'pad';
  const presets = shownPresets(side).map((index) => {
    const key = presetKey(side, index);
    const drill = presetWorks[side].list[index];
    return { key, name: drillName(presetWorks[side], index), bpm: drill.bpm, drill, basic: !exercises.starred.includes(key) };
  });
  const mine = [...savedExercises(side).filter(({ ready }) => ready).map(chainSong), ...presets.filter((choice) => !choice.basic)];
  const weak = side === 'kit' ? weakSongs().map((item) => ({ ...chainSong(item), key: `weak:${item.song.id}`, weak: true })) : [];
  const basic = presets.filter((choice) => choice.basic);
  chainChoices = [...mine, ...weak, ...basic];
  chainPicked = [];
  showStatus($('#chain-status'));
  $('#chain-hint').textContent = side === 'kit' ? '고르지 않으면 지정한 연습과 약한 부분을 칩니다.'
    : '고르지 않으면 지정한 연습을 모두 칩니다.';
  renderChainSettings();
  renderChainGroup('mine', mine);
  renderChainGroup('weak', weak);
  renderChainGroup('basic', basic);
  renderChainOrder();
  chainDialog.showModal();
  $('#chain-pick-body').scrollTop = 0;
});
on('#chain-start', 'click', () => void startChain());
on('#chain-stop', 'click', stopChain);
on('#close-chain', 'click', () => chainDialog.close());
chainDialog.addEventListener('close', stopChain);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || !chain) return;
  const run = chain;
  stopChain();
  chainStatus(run, '화면을 벗어나 연습을 멈췄습니다.');
});

function paintDrill(work = drillWork) {
  $('#drill-reading').hidden = Boolean(chartEdit) || !drillWork.preset || !videoWork.list;
  if (work !== drillWork) return;
  const { request, list, progress, saving, status } = videoWork;
  $('#drill-pick').hidden = drillPlaying;
  $('#drill-list-back').hidden = !drillPlaying;
  $('#drill-list-back').disabled = drillWork.saving;
  if (!drillPlaying) $('#drill-heading').textContent = '연습';
  $('#drill-source').hidden = Boolean(request || list);
  $('#drill-video-list').hidden = !list;
  $('#drill-busy').hidden = !request;
  $('#drill-review').hidden = !drillPlaying;
  $('#drill-progress').textContent = progress;
  $('#drill-new').disabled = saving;
  $('#drill-new').textContent = discardAsked ? '저장하지 않은 연습을 버리려면 한 번 더 누르세요' : '다른 영상 읽기';
  showStatus($('#drill-state'), ...(chartEdit ? [] : drillPlaying ? drillWork.status ?? [] : status ?? []));
  if (drillScreen.hidden) return;
  if (drillPlaying) renderReview();
  else {
    renderPracticeLists();
    if (list) fillDrillList($('#drill-video-items'), videoWork);
  }
}

// 고른 자리가 없으면 첫 음표
function selectedNote(drill) {
  const { selected } = drillWork;
  if (selected && drill.bars[selected.bar]) return selected;
  const bar = Math.max(0, drill.bars.findIndex(({ notes }) => notes.length));
  return drillWork.selected = { bar, tick: drill.bars[bar].notes[0]?.tick ?? 0 };
}

function drawPracticeScore(drill, selected) {
  const comparing = chartEdit?.compare;
  const width = comparing ? compareWidth(drill) : (chartEdit?.sheet ? drillStrip : drillPaper).clientWidth - 2;
  if (width <= 0) return;
  if (comparing) {
    drillPaper.style.setProperty('--compare-width', `${width}px`);
    const zoom = compareZoom(drill);
    $('#compare-less').disabled = zoom <= 1;
    $('#compare-more').disabled = zoom >= 3 || width >= compareWidth(drill, zoom + .5);
  }
  const scale = Math.max(6, Math.min(8, width / 95)) / S;
  if (chartEdit?.sheet) {
    drillLayout = layoutDrill(drill, { chart: true, compact: comparing, comparison: comparing, printed: [drill.bars.length],
      ...comparing && drill.bars.length <= 2 && { width: 56 * S * drill.bars.length } });
  } else if (chartEdit) {
    const { dense } = chartEdit.original.pages[drillWork.at];
    drillLayout = layoutDrill(drill, { dense, chart: true });
  } else {
    drillLayout = layoutDrill(drill, { width: Math.min(110 * S, width / scale), compact: true });
  }
  const ratio = devicePixelRatio || 1;
  const zoom = chartEdit ? width / drillLayout.width : scale;
  drillCanvas.style.width = `${drillLayout.width * zoom}px`;
  drillCanvas.width = Math.round(drillLayout.width * zoom * ratio);
  drillCanvas.height = Math.round(drillLayout.height * zoom * ratio);
  const context = drillCanvas.getContext('2d');
  context.scale(zoom * ratio, zoom * ratio);
  const held = pie.target;
  const selectedBars = chartEdit?.selection?.filter(({ line }) => line === drillWork.at).map(({ bar }) => bar) ?? [];
  if (held?.kind === 'bar' || held?.kind === 'empty') {
    selectedBars.push(held.bar);
    selected = null;
  }
  if (held?.kind === 'note') selected = held;
  const shown = chartEdit?.sheet ? {
    ...drill, ...printedTies(drillWork.list[drillWork.at - 1], drillWork.list[drillWork.at + 1]),
  } : drill;
  drawDrill(context, shown, drillLayout, { selected, selectedBars, marks: true, compact: comparing || !chartEdit });
}

const correctingScore = () => (chartEdit || (drillMore.open && drillCorrection.open)) && !$('#drill-edit').disabled;

const drumNames = (note) => note.on.map((name) => $(`#drill-drums [data-drum="${name}"] span`).textContent).join('+');
const editBarNumber = (drill, bar) => chartEdit?.sheet
  ? chartEdit.sheet[drillWork.at].first + drill.bars.slice(0, bar).reduce((sum, { span }) => sum + span, 1)
  : (chartEdit?.original.pages[drillWork.at].first ?? 0) + bar + 1;

// 곡의 첫 음은 이을 앞 음이 없다. 이미 붙어 있으면 뺄 수 있게 둔다.
const mayTie = (drill, bar, order, note) => Boolean(note && (note.tie || order > 0 ||
  drill.bars.slice(0, bar).some(({ notes }) => notes.length) ||
  drillWork.list.slice(0, drillWork.at).some(({ bars }) => bars.some(({ notes }) => notes.length))));

function renderReview() {
  clearPencil();
  const { at, dropped, saved, saving, undo } = drillWork;
  const drill = currentDrill();
  $('#drill-heading').textContent = drillName(drillWork, at) || '연습';
  const chart = Boolean(chartEdit);
  const sheet = chartEdit?.sheet;
  $('#drill-list-back').textContent = chart ? (sheet ? chartEdit.backLabel : '‹ 연습으로') : '‹ 연습 목록';
  $('.drill-tempo').hidden = $('#drill-listen').hidden = chart;
  $('label[for="drill-title"]').hidden = $('#drill-title').hidden = chart;
  $('#chart-pages').hidden = $('#chart-edit-feedback').hidden = !chart;
  $('#chart-photo-actions').hidden = !chart || Boolean(sheet);
  $('#sheet-reference').hidden = !sheet;
  $('#sheet-warnings').hidden = $('#sheet-selection').hidden = $('#sheet-repeat-warnings').hidden = !sheet;
  $('#sheet-confirm-bar').hidden = true;
  $('#sheet-duration').hidden = true;
  if (chart) {
    if (chartEdit.compare) {
      const first = sheet[at].first + 1;
      const last = first + drill.bars.reduce((sum, { span }) => sum + span, 0) - 1;
      $('#chart-page').textContent = `${at + 1}/${sheet.length}줄 · ${first === last ? first : `${first}–${last}`}마디`;
    } else {
      $('#chart-page').textContent = `${at + 1} / ${drillWork.list.length}${sheet ? '줄' : '쪽'}`;
    }
    $('#chart-prev').disabled = saving || at === 0;
    $('#chart-next').disabled = saving || at === drillWork.list.length - 1;
    $('#chart-photo-pick').disabled = saving;
    $('#chart-photo-undo').hidden = !chartEdit.photoUndo || Boolean(chartEdit.pendingPhoto);
    $('#chart-photo-undo').disabled = saving;
    $('#chart-photo-cancel').hidden = !chartEdit.pendingPhoto;
    drillStrip.classList.toggle('pick-chart-bar', Boolean(chartEdit.pendingPhoto));
  }
  if (sheet) {
    renderSheetWarnings();
    renderSheetReference();
  }
  const keys = [drill.bars.some(({ notes }) => notes.some(({ hand }) => hand)) && 'R은 오른손, L은 왼손',
    drill.bars.some((bar) => cuesIn(bar, 'M').length) && 'M은 심벌을 잡아 끊기'].filter(Boolean);
  $('#drill-hand-key').hidden = !keys.length;
  $('#drill-hand-key').textContent = keys.join(' · ');
  const unsure = drill.bars.some(({ notes }) => notes.some(({ seen }) => !seen));
  $('#drill-unsure').textContent = [
    unsure && '물음표(?)는 확실히 읽지 못한 음표예요.',
    drill.unsure,
    dropped && `영상에서 연습 ${dropped}개를 읽지 못했어요.`,
  ].filter(Boolean).join(' · ');
  drillCanvas.setAttribute('aria-label', unsure ? '연습 악보. 물음표는 확실히 읽지 못한 음표예요.' : '연습 악보');

  const done = saved.has(at);
  $('#sheet-confirm-bar').disabled = $('#drill-edit').disabled = done || saving || Boolean(chartEdit?.pendingPhoto);
  $('#drill-list-back').disabled = saving;
  $('#drill-reading').disabled = saving;
  $('#drill-bpm').disabled = saving;
  setNum($('#drill-bpm'), drill.bpm);
  $('#drill-slower').disabled = saving || drill.bpm <= 30;
  $('#drill-faster').disabled = saving || drill.bpm >= 300;
  $('#drill-listen').textContent = preview || previewRequest ? '멈추기' : '재생';
  $('#drill-save').disabled = done || saving || (chart && !chartEdit.newSheet && (!chartEdited() || Boolean(chartEdit.pendingPhoto)));
  $('#drill-save').textContent = done ? '저장했어요' : saving ? '작업 중…' : chartEdit?.redraw ? '새로 그린 악보 저장' : chartEdit?.newSheet ? '곡 저장하고 다음' : chart ? '고친 악보 저장' : '연습에 저장';

  const selected = correctingScore() ? selectedNote(drill) : null;
  drawPracticeScore(drill, selected);
  $('#drill-splits').hidden = false;
  if (!selected) return;
  if (document.activeElement !== $('#drill-title')) $('#drill-title').value = drill.title;
  const picked = drill.bars[selected.bar];
  const note = picked.notes.find(({ tick }) => tick === selected.tick);
  const order = picked.notes.indexOf(note);
  if (sheet && note) {
    const next = picked.notes[order + 1]?.tick ?? barTicks(drill.meter);
    const lengths = [...PRINTED_DURATIONS].filter(([ticks]) => ticks <= next - note.tick);
    const select = $('#sheet-duration-value');
    select.replaceChildren(element('option', { value: '0', textContent: '자동' }), ...lengths.map(([value, textContent]) =>
      element('option', { value, textContent })));
    select.value = lengths.some(([ticks]) => ticks === note.dur) ? note.dur : 0;
    $('#sheet-duration').hidden = false;
  }
  const barNumber = editBarNumber(drill, selected.bar);
  $('#sheet-confirm-bar').hidden = !sheet || chartEdit.selecting || !(picked.issue || picked.notes.some(({ seen }) => !seen));
  $('#drill-splits').hidden = Boolean(picked.symbol);
  $('#drill-note').textContent = [`${barNumber}마디`, ...note
    ? [`${order + 1}번째`, drumNames(note), note.hand === 'B' ? '양손' : note.hand, !note.seen && '짐작']
    : [picked.symbol === 'same' ? '마디 반복' : picked.symbol === 'rest' ? `${picked.span}마디 쉼표` : '빈 자리']].filter(Boolean).join(' · ');
  for (const button of $('#drill-hands').children) {
    button.setAttribute('aria-pressed', String(note?.hand === button.dataset.hand));
    button.disabled = !note;
  }
  for (const button of $('#drill-drums').children) {
    const pressed = Boolean(note?.on.includes(button.dataset.drum));
    button.setAttribute('aria-pressed', String(pressed));
    button.disabled = Boolean(picked.symbol) || (!note && !chart) || (pressed && note.on.length === 1); // 음표를 없애는 것은 ‘음표 빼기’
  }
  for (const key of ['accent', 'flam']) {
    $(`#drill-${key}`).setAttribute('aria-pressed', String(Boolean(note?.[key])));
    $(`#drill-${key}`).disabled = !note;
  }
  $('#drill-remove').disabled = !note;
  // 뮤트는 고른 음표나 쉼표에, 브레이크는 고른 마디에 넣는다. 사진 악보에만 있다.
  for (const [id, name] of [['#drill-mute', 'M'], ['#drill-break', 'Break']]) {
    const slot = name === 'M' ? cueSlot(drill, selected.bar, selected.tick) : [];
    $(id).hidden = !sheet;
    $(id).setAttribute('aria-pressed', String(cuesIn(picked, name, ...slot).length > 0));
    $(id).disabled = name === 'M' && Boolean(picked.symbol) && !cuesIn(picked, name).length;
  }
  $('#sheet-tie').hidden = !sheet; // 붙임줄은 사진 악보에만 있다.
  $('#sheet-tie').setAttribute('aria-pressed', String(Boolean(note?.tie)));
  $('#sheet-tie').disabled = !mayTie(drill, selected.bar, order, note);
  for (const button of $('#drill-splits').querySelectorAll('button')) button.hidden = beatTicks(drill.meter) % button.dataset.split !== 0;
  $('#drill-drop-bar').hidden = chart || drill.bars.length === 1;
  $('#drill-undo').disabled = !undo.has(at);
}

// 악보 고치기 화면은 여러 번 되돌릴 수 있게 앞의 기록도 남긴다.
function editDrill(change, keepUndo = true, pencil = false) {
  const { list, at, saved, saving, selected, undo } = drillWork;
  if (!list || saved.has(at) || saving) return;
  const next = change(list[at]);
  if (next === list[at]) return renderReview();
  if (chartEdit?.sheet) chartEdit.confirmUndo = null;
  if (keepUndo) undo.set(at, { drill: list[at], selected, ...(chartEdit || pencil) && { prev: undo.get(at) } });
  const sounds = next.title === list[at].title; // 이름만 바꾸면 소리는 그대로다.
  list[at] = next;
  renderReview();
  if ((preview || previewRequest) && sounds) void playDrill();
}

const editNote = (patch, add = false) => editDrill((drill) => {
  const { bar, tick } = drillWork.selected;
  if (drill.bars[bar].symbol) return drill;
  const note = drill.bars[bar].notes.find((item) => item.tick === tick);
  return note || (chartEdit && add) ? setNote(drill, bar, tick, patch(note ?? { on: [] })) : drill;
});

function stopPreview() {
  preview?.stop();
  preview = null;
  previewClick?.stop();
  drillStrip.querySelector('.chain-bar')?.remove();
  previewRequest = null;
  loops = 0;
  $('#drill-listen').textContent = '재생';
}

function followPreview(source, started, span) {
  const mark = element('span', { className: 'chain-bar' });
  let shown;
  const step = () => {
    if (preview !== source) return;
    const cells = drillLayout.rows.flatMap(({ cells }) => cells);
    const at = heardAt() - started - 0.05;
    const index = Math.floor(at / span) % cells.length;
    const cell = cells[index];
    if (cell && !chartEdit) {
      const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = drillCanvas;
      Object.assign(mark.style, { left: `${x + cell.x * w}px`, top: `${y + cell.y * h}px`, width: `${cell.w * w}px`, height: `${cell.h * h}px` });
      if (!mark.isConnected) drillStrip.append(mark);
      if (shown !== index) mark.scrollIntoView({ block: 'nearest' });
      shown = index;
    } else mark.remove();
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// 첫 박부터 드릴 끝까지를 되풀이한다.
async function playDrill() {
  stopPreview();
  const drill = currentDrill();
  if (!drill || drillScreen.hidden || document.hidden) return;
  const request = previewRequest = {};
  $('#drill-listen').textContent = '멈추기';
  try {
    await wake();
    if (request !== previewRequest) return;
    previewClick ??= createMetronome({ onStop: stopPreview });
    const volume = requiredClickMix();
    previewClick.setLevels(clickLevel);
    previewClick.setVolume(volume.click);
    await previewClick.setSound(clickSound(), { fallback: true });
    if (request !== previewRequest) return;
    const context = audio();
    const pcm = renderDrill(drill);
    const buffer = context.createBuffer(1, pcm.length, RATE);
    buffer.copyToChannel(pcm, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.loopStart = LEAD;
    source.loopEnd = pcm.length / RATE - 1;
    const gain = context.createGain();
    gain.gain.value = volume.music;
    source.connect(gain).connect(audioOutput(context));
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
    };
    const started = context.currentTime + leadOf(context);
    source.start(started, LEAD - 0.05); // 첫 박의 꾸밈음부터
    preview = source;
    const beats = beatsOf(drill.meter);
    if (!await previewClick.start({ bpm: drill.bpm, beats, split: click.split, at: started + 0.05 })) {
      if (request === previewRequest) stopPreview();
      return;
    }
    if (request !== previewRequest) return;
    previewRequest = null;
    followPreview(source, started, beats * 60 / drill.bpm);
  } catch (error) {
    if (request !== previewRequest) return;
    stopPreview();
    drillSay(error.message, 'error');
  }
}

function showDrill(at, work) {
  Object.assign(work, { at, selected: null });
  if (!chartEdit && (work !== videoWork || !drillWork.preset)) openDrill(work);
  else paintDrill(work); // 다른 연습을 치는 동안 끝난 영상은 버튼으로 연다.
}

function openDrill(work) {
  stopPreview();
  drillWork = work;
  drillPlaying = true;
  drillMore.open = drillCorrection.open = Boolean(chartEdit);
  discardAsked = false;
  dupAsked = null;
  drillSay('', undefined, work);
  paintDrill();
  drillStrip.scrollTop = drillScreen.scrollTop = 0;
  if (!drillScreen.hidden) $('#drill-heading').focus({ preventScroll: true });
}

const STEPS_SAY = { download: '맥이 영상을 받는 중입니다.', frames: '장면을 뽑는 중입니다.', ai: 'AI가 읽는 중입니다.' };
const STAY = ' 몇 분 걸려요. 다른 탭으로 가거나 연습을 골라도 계속 읽어요.';

// source가 없으면 남겨 둔 일(kept)을 이어 받는다.
async function readDrillVideo(source, kept) {
  if (videoWork.request) return;
  const connection = savedConnection();
  if (!connection) return openConnect('영상은 맥의 AI가 읽습니다. 처음 한 번만 연결해 주세요.');
  const request = new AbortController();
  const left = !kept && readLocal(drillJobKey)?.job; // 이어 받지 못한 채 남은 일
  if (!kept) forgetDrillJob();
  const work = { ...newDrillWork(), request,
    progress: kept ? '맥에서 읽던 영상을 이어 받는 중입니다.' : source instanceof File ? '영상을 보내는 중입니다. 보내는 동안 앱을 열어 두세요.' : '맥에 맡기는 중입니다.' };
  if (drillWork === videoWork) {
    stopPreview();
    drillWork = work;
  }
  videoWork = work;
  drillSay('', undefined, work);
  paintDrill(work);
  try {
    if (left) await cancelDrill(connection, left).catch(() => {});
    if (work.request !== request) return;
    const { drill } = await runJob(connection, 'drill', !source || source instanceof File ? source : { url: source }, request.signal, {
      job: kept?.job,
      onJob: (job) => {
        if (work.request === request) saveLocal(drillJobKey, { job, saved: [] });
      },
      onStep: (step) => {
        if (work.request !== request || !STEPS_SAY[step]) return;
        work.progress = STEPS_SAY[step] + STAY;
        paintDrill(work);
      },
    });
    if (work.request !== request) return;
    const { drills, dropped } = readDrills(drill);
    if (!drills.length) throw Object.assign(new Error('영상에서 연습을 찾지 못했습니다.'), { final: true });
    const saved = new Set(kept?.saved);
    const first = drills.findIndex((_, i) => !saved.has(i));
    Object.assign(work, { request: null, list: drills, dropped, saved });
    showDrill(Math.max(0, first), work);
    if (drillScreen.hidden) toast('영상을 다 읽었습니다.');
  } catch (error) {
    if (work.request !== request) return;
    work.request = null;
    // 끊기거나 코드가 틀린 것이면 일은 맥에 남아 있어 나중에 이어 받는다.
    if (error.final) forgetDrillJob();
    drillSay(error.message, 'error', work);
    paintDrill(work);
    // 이어 받기는 저절로 다시 하므로, 끝난 것이 아니면 창을 띄우지 않는다.
    if (error.status === 401 && !kept && work === drillWork && !drillScreen.hidden) openConnect(error.message, 'warning');
    else if (drillScreen.hidden && (!kept || error.final)) toast(error.message);
  }
}

function resumeDrill() {
  const kept = readLocal(drillJobKey);
  if (kept?.job && !videoWork.request && !videoWork.list && savedConnection()) void readDrillVideo(null, kept);
}

async function saveDrill() {
  const work = drillWork;
  const { at } = work;
  const drill = currentDrill();
  if (!drill || work.saving || work.saved.has(at)) return;
  const connection = savedConnection();
  // 같은 이름이 이미 있으면 한 번 더 눌러야 저장한다.
  if (dupAsked !== drill.title && songs.some(({ song }) => song.title === drill.title)) {
    dupAsked = drill.title;
    return drillSay(`‘${drill.title}’은(는) 이미 저장한 연습입니다. 하나 더 만들려면 [연습에 저장]을 한 번 더 누르세요.`);
  }
  dupAsked = null;
  stopPreview();
  work.saving = true;
  drillSay('저장하는 중입니다.', 'busy');
  renderReview();
  try {
    const pcm = renderDrill(drill);
    const sound = await drillSound(connection, wavOf(pcm));
    const layout = layoutDrill(drill);
    const page = element('canvas', { width: layout.width, height: layout.height });
    drawDrill(page.getContext('2d'), drill, layout);
    const image = await new Promise((resolve) => page.toBlob(resolve, 'image/png'));
    if (!image) throw new Error('악보 그림을 만들지 못했습니다.');
    const bundle = drillBundle({
      drill, layout, duration: pcm.length / RATE, newId: () => crypto.randomUUID(),
      page: { id: crypto.randomUUID(), mime: 'image/png', blob: image },
      media: { id: crypto.randomUUID(), mime: sound.type, blob: sound },
    });
    await repo.addAll([bundle]);
    const item = { song: bundle.song, ready: true };
    songs.push(item);
    renderSongs();
    scheduleSync();
    work.saved.add(at);
    work.saving = false;
    if (work === videoWork) {
      const kept = readLocal(drillJobKey);
      if (work.saved.size === work.list.length) forgetDrillJob();
      else if (kept?.job) saveLocal(drillJobKey, { ...kept, saved: [...work.saved] });
    }
    if (drillWork !== work) return;
    paintDrill();
    drillSay(`‘${bundle.song.title}’을(를) 지정한 연습에 저장했습니다.`, 'good');
    leavePreset();
  } catch (error) {
    work.saving = false;
    if (drillWork !== work) return;
    paintDrill();
    drillSay(error.name === 'QuotaExceededError' ? quotaMessage : error.message, 'error');
  }
}

function leavePreset() {
  if (!drillScreen.hidden || !drillWork.preset || drillWork.saving) return;
  drillWork = videoWork;
  drillPlaying = Boolean(videoWork.list);
  drillMore.open = drillCorrection.open = false;
  paintDrill();
  resumeDrill();
  applyUpdate();
}

document.addEventListener('visibilitychange', () => { if (document.hidden) stopPreview(); });
if (globalThis.ResizeObserver) {
  new ResizeObserver(() => {
    const drill = currentDrill();
    if (drill && !drillScreen.hidden) drawPracticeScore(drill, correctingScore() ? selectedNote(drill) : null);
  }).observe(drillPaper);
}
for (const details of [drillMore, drillCorrection]) details.addEventListener('toggle', () => {
  if (currentDrill() && !drillScreen.hidden) renderReview();
});
on('#drill-reading', 'click', () => openDrill(videoWork));
on('#drill-list-back', 'click', () => {
  if (chartEdit) {
    if (!chartEdited() || confirm('고친 음표를 저장하지 않고 돌아갈까요?')) closeChartEdit();
    return;
  }
  const { at, preset } = drillWork;
  stopPreview();
  drillWork = videoWork;
  drillPlaying = discardAsked = false;
  paintDrill();
  const button = $(`#drill-${preset ?? 'video'}-items [data-at="${at}"]`)?.firstElementChild;
  button?.focus({ preventScroll: true });
  button?.scrollIntoView({ block: 'nearest' });
});
on('#drill-choose', 'click', () => {
  if (!savedConnection()) return openConnect('영상은 맥의 AI가 읽습니다. 처음 한 번만 연결해 주세요.');
  $('#drill-file').click();
});
on('#drill-file', 'change', () => {
  const [file] = $('#drill-file').files;
  $('#drill-file').value = '';
  if (file) void readDrillVideo(file);
});
on('#drill-get', 'click', () => {
  const link = $('#drill-link').value.trim();
  if (isDrillLink(link)) return void readDrillVideo(link);
  drillSay('유튜브나 인스타그램 릴스의 공유 링크를 넣어 주세요.', 'error');
  $('#drill-link').focus();
});
on('#drill-cancel', 'click', () => {
  const connection = savedConnection();
  const job = readLocal(drillJobKey)?.job;
  if (connection && job) void cancelDrill(connection, job).catch(() => {});
  forgetDrillJob();
  videoWork.request?.abort();
  videoWork.request = null;
  paintDrill();
  drillSay('영상 읽기를 취소했습니다.');
});
on('#drill-title', 'input', () => {
  const title = $('#drill-title').value;
  editDrill((drill) => ({ ...drill, title: title.trim() ? title : '연습' }), false);
});
function changeBpm(bpm) {
  const drill = currentDrill();
  if (!drill || drillWork.saving || drill.bpm === bpm) return;
  drillWork.list[drillWork.at] = { ...drill, bpm };
  renderReview();
  if (preview || previewRequest) void playDrill();
}
bindNumber('#drill-bpm', { get: () => currentDrill()?.bpm ?? 80, set: changeBpm, min: 30, max: 300, first: NaN });
on('#drill-slower', 'click', () => changeBpm(Math.max(30, currentDrill().bpm - 10)));
on('#drill-faster', 'click', () => changeBpm(Math.min(300, currentDrill().bpm + 10)));
on('#drill-listen', 'click', () => (preview || previewRequest ? stopPreview() : void playDrill()));
function scorePoint(event, box = drillCanvas.getBoundingClientRect()) {
  return { x: (event.clientX - box.left) * drillLayout.width / box.width,
    y: (event.clientY - box.top) * drillLayout.height / box.height };
}

function selectScoreAt({ x, y }) {
  if (!drillLayout || chartEdit?.selecting || (!correctingScore() && !chartEdit?.pendingPhoto)) return;
  if (chartEdit?.pendingPhoto) {
    const bar = scoreBarAt(drillLayout, x, y);
    if (bar !== null) placePhotoAt(bar);
    return;
  }
  const note = noteAt(drillLayout, x, y, { rests: Boolean(chartEdit), meter: currentDrill()?.meter });
  if (!note) return;
  drillWork.selected = { bar: note.bar, tick: note.tick };
  renderReview();
}

let pencilStroke, pencilClick;
const canPencil = () => chartEdit && correctingScore() && !chartEdit.selecting && !chartEdit.pendingPhoto && !drillWork.saving;
const redrawPencil = () => {
  const drill = currentDrill();
  if (drill) drawPracticeScore(drill, drillWork.selected);
};
const pie = pencilMenu(drillCanvas, { redraw: redrawPencil, choose: choosePencilItem });

function clearPencil() {
  clearTimeout(pencilStroke?.timer);
  pencilStroke = null;
  pie.close(false);
  pie.stop();
}

function pencilTarget(point) {
  const drill = currentDrill();
  const place = pencilPosition(drillLayout, drill, point);
  if (!place) return null;
  const { bar, tick, y } = place;
  const number = editBarNumber(drill, bar);
  const title = `${number}마디`;
  const { notes, symbol } = drill.bars[bar];
  const head = symbol ? null : drillLayout.notes.reduce((best, item) => {
    if (item.bar !== bar || Math.abs(item.x - point.x) > 1.5 * S) return best;
    const dy = Math.min(...item.heads.map((head) => Math.abs(head.y - point.y)));
    const distance = Math.hypot(item.x - point.x, dy);
    return dy <= 1.4 * S && (!best || distance < best.distance) ? { item, distance } : best;
  }, null)?.item;
  const order = head ? notes.findIndex((note) => note.tick === head.tick) : -1;
  if (order >= 0) return { kind: 'note', bar, tick: head.tick, title: `${title} ${order + 1}번째 음표` };
  // 빽빽한 쪽에서도 보표 위에는 마디, 오선 안에는 빈 자리 메뉴를 열 수 있다.
  if (symbol || y < -2.4 || y > (drillLayout.dense ? 5.25 : 6)) return { kind: 'bar', bar, title };
  return { kind: 'empty', bar, tick, title: `${title} 빈 곳` };
}

function pencilWeakBar(drill, bar) {
  if (chartEdit.newSheet || chartEdit.redraw) return { reason: '악보를 저장하고 첫 박을 맞춘 뒤 표시할 수 있어요' };
  if (!cur.bars.length) return { reason: '시각을 맞춘 마디가 없어요' };
  const nums = cur.lines.flatMap(({ nums }) => nums ?? []);
  if (nums.length !== cur.bars.length) return { reason: '이 마디의 연주 시각을 찾을 수 없어요' };
  const first = editBarNumber(drill, bar) - 1;
  const span = drill.bars[bar].span ?? 1;
  // 묶음 쉼표는 마디마다 따로 표시할 수 있어 묶음 전체를 본다.
  const positions = printedBars(cur.written, nums, cur.bars).slice(first, first + span).flatMap((item) => item.positions);
  if (!positions.length) return { reason: '이 마디의 연주 시각을 찾을 수 없어요' };
  const picked = weakIndices(cur, cur.loop.weak ?? []);
  return { index: positions[0], positions, marked: positions.some((index) => picked.includes(index)) };
}

// 뮤트를 찾고 넣을 칸: 그 음표나 쉼표의 길이만큼이다. 묶음 쉼표와 마디 반복은 마디 전체다.
function cueSlot(drill, bar, tick) {
  const { notes, symbol } = drill.bars[bar];
  // 빈 마디는 M을 가운데 하나만 그리므로 마디 전체가 한 칸이다.
  if (symbol || !notes.length) return [0, Infinity];
  const rest = pieces(notes, drill.meter, { printed: true }).find((event) => tick >= event.tick && tick < event.tick + event.len);
  return rest ? [rest.tick, rest.tick + rest.len] : [tick, tick + 1];
}

// 첫 칸은 12시. 그 뒤로는 시계 방향이다.
function pencilItems(target) {
  const drill = currentDrill();
  const { kind, bar, tick } = target;
  const { notes, symbol } = drill.bars[bar];
  const order = notes.findIndex((note) => note.tick === tick);
  const item = notes[order];
  const where = `${editBarNumber(drill, bar)}마디`;
  const cue = (icon, name, label, from, to) => {
    const on = cuesIn(drill.bars[bar], name, from, to).length > 0;
    const reason = !chartEdit.sheet ? `사진 악보에서만 ${label} 표시를 넣을 수 있어요`
      : symbol && name === 'M' && !on ? '마디 반복이나 묶음 쉼표에는 뮤트를 넣을 수 없어요' : '';
    return { icon, label: [label], on, off: Boolean(reason), cue: { name, from, to },
      tip: reason || (on ? `${label} 표시 빼기` : `${label} 표시 넣기`), message: `${where} · ${label} 표시를 ${on ? '뺐어요' : '넣었어요'}` };
  };
  const mute = () => cue('mute', 'M', '뮤트', ...cueSlot(drill, bar, tick));
  if (kind === 'note') {
    const toggle = (icon, label, on, patch, name = label.join(' ')) => {
      return { icon, label, on: Boolean(on), tip: on ? `${name} 끄기` : name, patch,
        message: `${where} · ${name} ${on ? '껐어요' : '넣었어요'}` };
    };
    const tie = toggle('tie', ['앞 음과', '붙임줄'], item.tie, { tie: !item.tie || undefined });
    const tieReason = !chartEdit.sheet ? '사진 악보에서만 붙임줄을 넣을 수 있어요'
      : !mayTie(drill, bar, order, item) ? '이을 앞 음이 없어요' : '';
    const half = item.on.includes('hihat_half');
    // 끄면 음표가 사라지지 않게 닫힌 하이햇으로 되돌린다.
    const halfOn = [...item.on.filter((name) => !HATS.includes(name)), half ? 'hihat' : 'hihat_half'];
    return [
      toggle('accent', ['세게 치기'], item.accent, { accent: !item.accent }),
      toggle('flam', ['작게 한 번', '먼저'], item.flam, { flam: !item.flam }, '작게 한 번 먼저 치기'),
      toggle('R', ['오른손'], item.hand === 'R', { hand: item.hand === 'R' ? '' : 'R' }),
      { icon: 'remove', label: ['음표 빼기'], danger: true, tip: '음표 빼기', message: `${where} · 음표를 뺐어요` },
      mute(),
      toggle('L', ['왼손'], item.hand === 'L', { hand: item.hand === 'L' ? '' : 'L' }),
      tieReason ? { ...tie, off: true, tip: tieReason } : tie,
      // 끄면 닫힌 하이햇이 남으므로 '끄기'라고 하지 않는다.
      { ...toggle('half', ['하프오픈'], half, { on: halfOn }), drum: 'hihat_half',
        ...half && { tip: '닫힌 하이햇으로 바꾸기', message: `${where} · 닫힌 하이햇으로 바꿨어요` } },
    ];
  }
  if (kind === 'empty') return ['crash', 'ride', 'snare', 'kick', 'hihat_half', 'hihat_open', 'hihat'].map((drum) => {
    const name = drumNames({ on: [drum] });
    const on = item?.on ?? [];
    const reason = symbol ? '마디 반복이나 묶음 쉼표에는 음표를 넣을 수 없어요'
      : on.includes(drum) ? `${name} 음표가 이미 있어요` : '';
    return { drum, label: drum.startsWith('hihat') ? name.split(' ') : [name], off: Boolean(reason), tip: reason || `${name} 넣기`,
      patch: { on: [...on, drum], ...item && { seen: item.seen } }, message: `${where} · ${name} 넣었어요` };
  }).toSpliced(4, 0, mute());
  const { at, list } = drillWork;
  const previous = bar ? drill : list[at - 1];
  const fromBar = bar ? bar - 1 : (previous?.bars.length ?? 0) - 1;
  const measure = (icon, label, to, source, from, tip, message, missing) => {
    const next = missing ? drill : replaceBarNotes(drill, to, source, from);
    const off = Boolean(missing) || next === drill;
    const reason = icon === 'remove' ? (symbol ? '마디 반복이나 묶음 쉼표는 비울 수 없어요' : '이미 빈 마디예요')
      : '같은 박자표의 일반 마디끼리만 음표를 복사할 수 있어요';
    return { icon, label, to, next, message, off, danger: icon === 'remove',
      tip: missing || (off ? reason : tip) };
  };
  const weak = pencilWeakBar(drill, bar);
  return [
    { icon: 'weak', label: ['약한 마디'], on: Boolean(weak.marked), off: Boolean(weak.reason), weak,
      tip: weak.reason || (weak.marked ? '약한 마디 표시 끄기 · 즉시 저장' : '약한 마디로 표시 · 즉시 저장') },
    measure('after', ['다음 마디에', '복사'], bar + 1, drill, bar, `${editBarNumber(drill, bar + 1)}마디에 복사`,
      '다음 마디에 복사했어요', bar === drill.bars.length - 1 && (list[at + 1]
        ? `다음 마디는 다음 ${chartEdit.sheet ? '줄' : '쪽'}에 있어요` : '다음 마디가 없어요')),
    cue('break', 'Break', '브레이크'),
    ...symbol && cuesIn(drill.bars[bar], 'M').length ? [mute()] : [],
    measure('remove', ['마디 비우기'], bar, null, null, '마디 비우기', `${where}를 비웠어요`),
    measure('before', ['앞 마디와', '똑같이'], bar, previous, fromBar, '앞 마디와 똑같이', `${where}를 앞 마디와 똑같이 했어요`,
      !previous && '앞 마디가 없어요'),
  ];
}

function choosePencilItem(target, item) {
  if (!canPencil()) return;
  if (item.off) return drillSay(item.tip, 'warning');
  const { bar, tick } = target;
  if (item.weak) {
    const work = drillWork;
    const { index, marked } = item.weak;
    // 약한 마디만 치던 상태가 남아 있으면 구간이 줄 때 저장 전에 멈춘다. 고치기를 닫으면 어차피 풀린다.
    weakOnly = choosing = false;
    weakReturn = null;
    weakAt = weakRound = 0;
    weakPicked = weakIndices(cur, cur.loop.weak ?? []);
    const pageIds = cur.pages.map(({ id }) => id);
    const saving = marked
      ? saveWeakSelection((cur.loop.weak ?? []).filter((point) => !item.weak.positions.includes(barForPoint(cur.bars, pageIds, point))))
      : toggleWeak(index);
    void saving.then((saved) => {
      if (saved && work === drillWork) drillSay(`약한 마디 표시를 ${marked ? '해제' : '지정'}하고 바로 저장했어요.`, 'good');
    });
    return;
  }
  editDrill((drill) => {
    if (item.cue) {
      drillWork.selected = { bar, tick: tick ?? drill.bars[bar].notes[0]?.tick ?? 0 };
      return toggleCue(drill, bar, item.cue.name, item.cue.from, item.cue.to);
    }
    if (item.next) {
      drillWork.selected = { bar: item.to, tick: item.next.bars[item.to].notes[0]?.tick ?? 0 };
      return item.next;
    }
    if (drill.bars[bar].symbol) return drill;
    drillWork.selected = { bar, tick };
    return item.patch ? setNote(drill, bar, tick, item.patch) : removeNote(drill, bar, tick);
  }, true, true);
  drillSay(item.message, 'good');
}

function drawInk(points) {
  const context = drillCanvas.getContext('2d');
  context.save();
  context.strokeStyle = '#2675d8';
  context.lineWidth = 2.5;
  context.lineCap = context.lineJoin = 'round';
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  for (const { x, y } of points) context.lineTo(x, y);
  context.stroke();
  context.restore();
}

function erasePencil(gesture) {
  const hits = rubbedHeads(drillLayout, gesture);
  if (!hits.length) return drillSay('문지른 곳에 음표 머리가 없어요.', 'warning');
  editDrill((drill) => hits.reduce((next, { bar, tick, names }) => {
    const note = next.bars[bar].notes.find((item) => item.tick === tick);
    if (!note) return next;
    const on = note.on.filter((name) => !names.includes(name));
    return on.length ? setNote(next, bar, tick, { on, seen: note.seen }) : removeNote(next, bar, tick);
  }, drill), true, true);
  drillSay('문지른 음표 머리를 지웠어요.', 'good');
}

function applyPencil(stroke) {
  const gesture = classifyStroke(stroke);
  if (gesture?.kind === 'tap') return selectScoreAt(gesture.center);
  if (!gesture) return drillSay('/, ―, ɑ, ○ 또는 지그재그로 그려 주세요.', 'warning');
  if (gesture.kind === 'scribble') {
    erasePencil(gesture);
    return;
  }
  const drill = currentDrill();
  const place = pencilPosition(drillLayout, drill, gesture.center);
  if (!place) return drillSay('마디 안에 그려 주세요.', 'warning');
  const { bar, tick, y } = place;
  const { symbol, notes } = drill.bars[bar];
  if (symbol) return drillSay('마디 반복이나 묶음 쉼표에는 음표를 넣을 수 없어요.', 'warning');
  const drum = pencilInstrument(gesture.kind, y);
  const existing = notes.find((note) => note.tick === tick);
  const on = existing?.on ?? [];
  if (on.includes(drum)) return drillSay(`이미 ${drumNames({ on: [drum] })} 음표가 있어요.`);
  editDrill((current) => {
    drillWork.selected = { bar, tick };
    // 읽기가 불확실했던 음표의 물음표는 악기를 더해도 남긴다.
    return setNote(current, bar, tick, { on: [...on, drum], ...existing && { seen: existing.seen } });
  }, true, true);
  const number = editBarNumber(drill, bar);
  drillSay(`${number}마디 · ${drumNames({ on: [drum] })} 넣었어요`, 'good');
}

drillCanvas.addEventListener('pointerdown', (event) => {
  pencilClick = Boolean(event.pointerType === 'pen' && canPencil());
  if (!pencilClick || !drillLayout || pencilStroke || pie.target || event.button !== 0) return;
  drillCanvas.setPointerCapture(event.pointerId);
  // 긋는 도중 화면이 밀려도 처음 댄 때의 악보 자리를 끝까지 쓴다.
  const box = drillCanvas.getBoundingClientRect();
  const { clientX: x, clientY: y } = event;
  const stroke = pencilStroke = { id: event.pointerId, box, x, y, points: [scorePoint(event, box)] };
  pie.start(x, y);
  stroke.timer = setTimeout(() => {
    if (pencilStroke !== stroke) return;
    if (!canPencil()) return clearPencil();
    const target = pencilTarget(stroke.points[0]);
    if (!target) return pie.stop();
    stroke.menu = true;
    pie.open(target, pencilItems(target), x, y);
  }, 400);
});
function extendPencil(event) {
  const { points, box, x, y } = pencilStroke;
  // Safari의 getCoalescedEvents 좌표는 믿지 않고 pointermove만 쓴다.
  points.push(scorePoint(event, box));
  if (pencilStroke.drawing) drawInk(points.slice(-2));
  else if (Math.hypot(event.clientX - x, event.clientY - y) > 7) {
    pencilStroke.drawing = true;
    clearTimeout(pencilStroke.timer);
    pie.stop();
    drawInk(points);
  }
}
drillCanvas.addEventListener('pointermove', (event) => {
  if (pencilStroke?.id !== event.pointerId || !canPencil()) return;
  if (pencilStroke.menu) pie.drag(event.clientX, event.clientY);
  else extendPencil(event);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) drillCanvas.addEventListener(type, (event) => {
  if (pencilStroke?.id !== event.pointerId) return;
  const finished = type === 'pointerup' && canPencil();
  if (finished && !pencilStroke.menu) extendPencil(event);
  const { points, drawing, menu, timer } = pencilStroke;
  clearTimeout(timer);
  pencilStroke = null;
  pie.stop();
  if (menu) {
    if (!finished) return pie.close();
    pie.drag(event.clientX, event.clientY);
    pie.release();
  } else {
    // 7px 안 되는 짧은 사선도 판독에 맡긴다. 누르기였으면 applyPencil이 그 자리를 고른다.
    if (drawing) redrawPencil();
    if (finished) applyPencil(points);
  }
});
drillCanvas.addEventListener('contextmenu', (event) => event.preventDefault());
for (const type of ['touchstart', 'touchmove']) drillCanvas.addEventListener(type, (event) => {
  if (event.cancelable && canPencil() && [...event.changedTouches].some(({ touchType }) => touchType === 'stylus')) event.preventDefault();
}, { passive: false });
drillCanvas.addEventListener('click', (event) => {
  const fromPencil = pencilClick;
  pencilClick = false;
  if (!fromPencil && drillLayout) selectScoreAt(scorePoint(event));
});
function stepNote(by) {
  const { bar, tick } = drillWork.selected;
  const notes = chartEdit ? [...drillLayout.notes, ...drillLayout.rests].sort((a, b) => a.bar - b.bar || a.tick - b.tick) : drillLayout.notes;
  const after = notes.findIndex((note) => note.bar > bar || (note.bar === bar && note.tick >= tick));
  const here = after >= 0 && notes[after].bar === bar && notes[after].tick === tick;
  const next = after < 0 ? (by < 0 ? notes.length - 1 : 0) : after + (by < 0 ? -1 : here ? 1 : 0);
  const note = notes[(next + notes.length) % notes.length];
  if (!note) return;
  drillWork.selected = { bar: note.bar, tick: note.tick };
  renderReview();
  const x = note.x * drillCanvas.clientWidth / drillLayout.width;
  const paper = chartEdit?.compare ? drillPaper : drillStrip;
  if (chartEdit && (x < paper.scrollLeft + 20 || x > paper.scrollLeft + paper.clientWidth - 20)) {
    paper.scrollLeft = x - paper.clientWidth / 2;
  }
  if (chartEdit?.compare) return;
  const y = drillLayout.rows[note.row].top * drillCanvas.clientHeight / drillLayout.height;
  if (y < drillStrip.scrollTop + 40 || y > drillStrip.scrollTop + drillStrip.clientHeight - 40) {
    drillStrip.scrollTop = y - drillStrip.clientHeight / 2;
  }
}
on('#drill-previous-note', 'click', () => stepNote(-1));
on('#drill-next-note', 'click', () => stepNote(1));
for (const hand of ['R', 'L', 'B', '']) on(`#drill-hands [data-hand="${hand}"]`, 'click', () => editNote(() => ({ hand })));
on('#drill-drums', 'click', (event) => {
  const drum = event.target.closest('button')?.dataset.drum;
  if (drum) editNote((note) => ({ on: note.on.includes(drum) ? note.on.filter((name) => name !== drum) : [...note.on, drum] }), true);
});
on('#drill-accent', 'click', () => editNote((note) => ({ accent: !note.accent })));
on('#drill-flam', 'click', () => editNote((note) => ({ flam: !note.flam })));
function cueButton(name, label) {
  const drill = currentDrill();
  const { bar, tick } = drillWork.selected;
  if (name === 'M' && drill.bars[bar].symbol && !cuesIn(drill.bars[bar], 'M').length) return;
  const slot = name === 'M' ? cueSlot(drill, bar, tick) : [];
  const was = cuesIn(drill.bars[bar], name, ...slot).length > 0;
  editDrill((value) => toggleCue(value, bar, name, ...slot));
  drillSay(`${editBarNumber(drill, bar)}마디 · ${label} 표시를 ${was ? '뺐어요' : '넣었어요'}`, 'good');
}
on('#drill-mute', 'click', () => cueButton('M', '뮤트'));
on('#drill-break', 'click', () => cueButton('Break', '브레이크'));
on('#sheet-tie', 'click', () => editNote((note) => ({ tie: !note.tie || undefined })));
on('#sheet-duration-value', 'change', (event) => editNote(() => ({ dur: Number(event.target.value) || undefined })));
on('#drill-remove', 'click', () => editDrill((drill) => removeNote(drill, drillWork.selected.bar, drillWork.selected.tick)));
on('#drill-splits', 'click', (event) => {
  const n = Number(event.target.closest('button')?.dataset.split);
  if (n) editDrill((drill) => drill.bars[drillWork.selected.bar].symbol ? drill : splitBeat(drill, drillWork.selected.bar, drillWork.selected.tick, n));
});
on('#sheet-confirm-bar', 'click', () => confirmSheetBars([{ line: drillWork.at, bar: drillWork.selected.bar }]));
on('#drill-drop-bar', 'click', () => editDrill((drill) => {
  if (chartEdit) return drill;
  const { bar } = drillWork.selected;
  drillWork.undo.set(drillWork.at, { drill, selected: drillWork.selected });
  drillWork.selected = null;
  return dropBar(drill, bar);
}, false));
on('#drill-undo', 'click', () => {
  const back = drillWork.undo.get(drillWork.at);
  if (!back) return;
  if (back.prev) drillWork.undo.set(drillWork.at, back.prev);
  else drillWork.undo.delete(drillWork.at);
  drillWork.selected = back.selected;
  editDrill((drill) => undoDrillEdit(drill, back.drill), false);
});
on('#drill-save', 'click', () => {
  clearPencil();
  return chartEdit?.sheet ? void saveSheetReview() : chartEdit ? void saveChartEdit() : void saveDrill();
});
on('#drill-new', 'click', () => {
  if (videoWork.saved.size < videoWork.list.length && !discardAsked) {
    discardAsked = true;
    return paintDrill();
  }
  forgetDrillJob();
  drillWork = videoWork = newDrillWork();
  $('#drill-link').value = '';
  discardAsked = false;
  paintDrill();
  $('#drill-choose').focus();
});

const newId = () => crypto.randomUUID();
let chartEdit = null;

/* ---------- 채보 악보 고치기 ---------- */
function chartDrills(chart) {
  return chart.pages.map(({ first, count }) => ({ ...chart, bars: chart.bars.slice(first, first + count) }));
}

function editedChart() {
  return { ...chartEdit.original, bars: drillWork.list.flatMap(({ bars }) => bars) };
}

function chartEdited() {
  if (chartEdit.sheet) return drillWork.list.some(({ bars }, i) => bars !== chartEdit.sheet[i].row.bars);
  return drillWork.list.some(({ bars }, page) =>
    bars.some((bar, i) => bar !== chartEdit.original.bars[chartEdit.original.pages[page].first + i]));
}

function openChartEdit(photo = false) {
  const original = cur.song.chart;
  $('#fix-dialog').close();
  hidePen();
  chartEdit = { original, time: video.currentTime, previousWork: drillWork, previousPlaying: drillPlaying };
  const work = { ...newDrillWork(), list: chartDrills(original), at: Math.min(sheetPage, original.pages.length - 1) };
  drillScreen.classList.add('chart-edit');
  showScreen('drills');
  $('#bottom-nav').hidden = true;
  openDrill(work);
  if (photo) $('#chart-photo').click();
}
on('#fix-chart', 'click', () => cur.song.printed ? void openSavedSheet() : openChartEdit());
on('#fix-chart-photo', 'click', () => openChartEdit(true));

function closeChartEdit() {
  clearPencil();
  const { time, previousWork, previousPlaying, returnTo } = chartEdit;
  if (chartEdit.compare) setSheetCompare(false);
  chartEdit = null;
  drillWork = previousWork;
  drillPlaying = previousPlaying;
  drillMore.open = drillCorrection.open = false;
  drillScreen.classList.remove('chart-edit', 'sheet-selecting');
  drillStrip.classList.remove('pick-chart-bar');
  const source = $('#sheet-reference canvas');
  source.width = source.height = 0;
  showStatus($('#sheet-reference-state'));
  if (returnTo) returnTo();
  else showPractice(time);
}

function showChartPage(at, selected = null) {
  Object.assign(drillWork, { at, selected });
  renderReview();
  drillStrip.scrollTop = drillStrip.scrollLeft = 0;
  if (chartEdit?.sheet) {
    const cell = selected && drillLayout?.rows[0].cells[selected.bar];
    drillPaper.scrollTop = 0;
    drillPaper.scrollLeft = cell ? Math.max(0, cell.x * drillCanvas.clientWidth - 20) : 0;
  }
}

on('#chart-prev', 'click', () => showChartPage(drillWork.at - 1));
on('#chart-next', 'click', () => showChartPage(drillWork.at + 1));
on('#chart-photo-pick', 'click', () => $('#chart-photo').click());
on('#chart-photo', 'change', async () => {
  const files = [...$('#chart-photo').files];
  $('#chart-photo').value = '';
  if (!files.length || !chartEdit || drillWork.saving) return;
  if (files.length > 12) return drillSay('사진은 한 번에 12장까지 고를 수 있습니다.', 'error');
  const connection = savedConnection();
  if (!connection) return openConnect('맥에 연결하면 사진으로 악보를 고칠 수 있습니다.');
  chartEdit.pendingPhoto = null;
  drillWork.saving = true;
  drillSay('사진에서 악보를 읽는 중입니다.', 'busy');
  renderReview();
  try {
    const pages = [];
    for (const file of files) {
      const { image } = await readPage(makeAsset(file, file.type || 'image/jpeg'));
      try {
        pages.push(pageJpeg(image));
      } finally {
        URL.revokeObjectURL(image.src);
      }
    }
    const { chartfix } = await runJob(connection, 'chartfix', { pages });
    const result = applyChartFix(editedChart(), chartfix);
    if (result.placed) finishPhotoFix(result);
    else if (result.remaining && result.remaining <= chartEdit.original.bars.length) {
      chartEdit.pendingPhoto = chartfix;
      drillSay('사진이 시작하는 마디를 눌러 주세요.', 'warning');
    } else drillSay('사진의 마디를 이 악보에 적용할 수 없습니다.', 'warning');
  } catch (error) {
    drillSay(error.message, 'error');
  } finally {
    drillWork.saving = false;
    renderReview();
  }
});
function finishPhotoFix({ chart, changed, changes, remaining }) {
  chartEdit.pendingPhoto = null;
  if (!changed.length) {
    drillSay('사진과 같은 마디입니다.', 'good');
    renderReview();
    return;
  }
  chartEdit.photoUndo = changes;
  drillWork.list = chartDrills(chart);
  drillWork.undo.clear();
  showChartPage(chart.pages.findLastIndex(({ first }) => first < changed[0]));
  const ranges = [];
  for (const bar of changed) {
    const last = ranges.at(-1);
    if (last && last[1] + 1 === bar) last[1] = bar;
    else ranges.push([bar, bar]);
  }
  const labels = ranges.map(([first, last]) => first === last ? first : `${first}~${last}`);
  drillSay(`${labels.join(', ')}마디를 사진대로 바꿨어요.` +
    (remaining ? ` 위치가 확실하지 않은 사진 마디 ${remaining}개는 건너뛰었어요. 그 줄만 다시 찍어 올려 주세요.` : ''), 'good');
}

function placePhotoAt(bar) {
  const start = chartEdit.original.pages[drillWork.at].first + bar;
  const result = applyChartFix(editedChart(), chartEdit.pendingPhoto, start);
  if (result.placed) finishPhotoFix(result);
  else drillSay('사진의 모든 마디가 들어가는 시작 마디를 눌러 주세요.', 'warning');
}

on('#chart-photo-cancel', 'click', () => {
  chartEdit.pendingPhoto = null;
  drillSay('');
  renderReview();
});
on('#chart-photo-undo', 'click', () => {
  const chart = undoChartFix(editedChart(), chartEdit.photoUndo);
  chartEdit.photoUndo = null;
  drillWork.list = chartDrills(chart);
  drillWork.undo.clear();
  drillSay('사진 수정을 되돌렸습니다.');
  renderReview();
});

async function saveChartEdit() {
  if (drillWork.saving || !chartEdited()) return;
  const work = drillWork;
  work.saving = true;
  const decoded = [];
  renderReview();
  try {
    const chart = reflowChart(editedChart());
    const pages = await renderChartPages(chart, newId);
    for (const page of pages) decoded.push(await readPage(page));
    const before = await repo.load(cur.id);
    if (JSON.stringify(before.song.chart) !== JSON.stringify(chartEdit.original) ||
        before.song.pageIds.some((id, i) => id !== cur.song.pageIds[i])) {
      throw new Error('다른 화면에서 이 악보가 바뀌었습니다. 곡을 다시 열어 주세요.');
    }
    const bundle = replaceChartPages(before, chart, pages);
    await repo.saveSong(bundle, before.song);
    for (const { image } of cur.pages) URL.revokeObjectURL(image.src);
    const inkPast = chartInkHistory(cur.inkPast, cur.song.pageIds, bundle.song.pageIds);
    Object.assign(cur, { song: bundle.song, bars: bundle.bars, pages: decoded, loop: bundle.song.loop, inkPast });
    const item = songs.find(({ song }) => song.id === cur.id);
    if (item) item.song = bundle.song;
    scheduleSync();
    closeChartEdit();
    toast('고친 악보를 저장했습니다.');
  } catch (error) {
    for (const { image } of decoded) URL.revokeObjectURL(image.src);
    drillSay(error.name === 'QuotaExceededError' ? quotaMessage : error.message, 'error');
  } finally {
    work.saving = false;
    if (chartEdit) renderReview();
  }
}

/* ---------- 사진 악보 확인 ---------- */
const canRedraw = (song) => song?.saved && song.media && !song.song?.printed && !song.song?.chart;

on('#fix-redraw', 'click', () => void redrawSavedPhoto());
on('#step-redraw', 'click', () => void redrawSavedPhoto());
on('#redraw-cancel', 'click', abortSheetRead);
on('#redraw-dialog', 'cancel', (event) => {
  event.preventDefault();
  abortSheetRead();
});

async function redrawSavedPhoto() {
  if (opening || sheetRead || chartEdit || !canRedraw(cur)) return;
  const song = cur;
  const from = step;
  const time = video.currentTime;
  $('#fix-dialog').close();
  const connection = savedConnection();
  if (!connection) return openConnect('악보는 맥의 AI가 읽습니다. 처음 한 번만 연결해 주세요.');
  await settleToast();
  if (cur !== song || sheetRead || chartEdit) return;
  player.pause();
  hidePen();
  const dialog = $('#redraw-dialog');
  const status = (message, tone) => showStatus($('#redraw-state'), message, tone);
  const request = sheetRead = { song, connection, controller: new AbortController(), redraw: true };
  const { signal } = request.controller;
  status('저장된 원본 사진을 불러오는 중입니다…', 'busy');
  dialog.showModal();
  try {
    const before = await repo.load(song.id);
    signal.throwIfAborted();
    if (before.song.printed || before.song.chart || before.song.pageIds.join() !== song.song.pageIds.join() ||
        before.song.mediaId !== song.media.id) throw new Error('다른 화면에서 이 곡이 바뀌었습니다. 곡을 다시 열어 주세요.');
    const pages = song.pages.map(({ readingFile, ...page }) => page);
    const { score, printed } = await readPhotoSheet(pages, request, status);
    const { lines: photo } = linesFromScore(score, song.pages, { printed: true });
    const copy = Object.values(before.song.notes ?? {}).some((strokes) => strokes.length);
    const title = before.song.title + (copy ? ' (새 악보)' : '');
    const redraw = { before, photo, title, copy, from, time };
    dialog.close();
    openSheetReview(printed, song.pages, { redraw });
    if (copy) drillSay(`원본 필기는 사진 곡에 보관하고 ‘${title}’으로 저장합니다.`);
  } catch (error) {
    if (sheetRead !== request) return;
    dialog.close();
    toast(error.message);
  } finally {
    if (sheetRead === request) sheetRead = null;
  }
}

function redrawnBundle(edit, printed, pages) {
  const { before, photo, title, copy } = edit.redraw;
  const { song, bars, assets } = before;
  const { notes, barMemos, draft, tempo: oldTempo, ...original } = song;
  const { again } = song.score ?? {};
  const pageIds = pages.map(({ id }) => id);
  const score = { ...sheetScore(printed, title, pageIds), ...again && { again } };
  const written = song.score?.lines ?? (bars.length
    ? linesOf(bars, Infinity).map(({ bars: cells, ...line }) => ({ ...line, cells }))
    : draft?.lines ?? []);
  const rows = redrawRows(written, photo, score.lines, again, bars);
  const sameDraft = !draft?.lines.length || draft.lines.length === rows?.length &&
    draft.lines.every(({ count, pageId }, i) => count === rows[i].count &&
      pageId === song.pageIds[pageIds.indexOf(rows[i].pageId)]);
  const cells = rows?.flatMap(({ cells, pageId }) => cells.map((cell) => ({ ...cell, pageId })));
  const movePoints = (points) => points?.map((point) => {
    const cell = cells?.[barForPoint(bars, song.pageIds, point)];
    return cell && { ...point, ...barPoint(cell, pageIds) };
  });
  const weak = movePoints(song.loop.weak);
  const memos = movePoints(barMemos);
  const matched = rows && sameDraft && !weak?.includes(undefined) && !memos?.includes(undefined) && (!oldTempo || oldTempo.beats === printed.beats) &&
    !printed.pages.flat(2).some(({ bars }) => bars.some(({ check }) => check));
  if (!matched && !copy) throw new Error('원본과 새 악보의 마디 위치나 반복 순서를 맞출 수 없습니다. 저장된 곡을 그대로 두었습니다.');

  const ready = matched && bars.length;
  const lines = (matched ? rows : expand(score.lines, again)).map((row, i) => ({
    ...row, start: matched ? draft?.lines[i]?.start ?? null : null,
    ...matched && draft?.lines[i]?.nudge && { nudge: draft.lines[i].nudge },
  }));
  const tempo = matched ? oldTempo : printed.bpm && { bpm: printed.bpm, beats: printed.beats };
  const loop = matched ? { ...song.loop, ...weak && { weak } } : { ...NO_LOOP };
  const record = { ...original, title, pageIds, printed, score, loop, ...tempo && { tempo }, ...matched && memos && { barMemos: memos },
    ...!ready && { draft: draftOf(lines) } };
  const bundle = sheetBundle({
    song: record, pages, sources: song.pageIds.map((id) => assets.find((asset) => asset.id === id)),
    media: assets.find(({ id }) => id === song.mediaId),
  });
  bundle.bars = ready ? bars.map((bar, i) => ({ ...bar, ...cells[i] })) : [];
  return { bundle: copy ? rekey([bundle], newId)[0] : bundle, matched };
}

async function saveRedrawnSheet(edit, printed, pages, decoded) {
  const { bundle, matched } = redrawnBundle(edit, printed, pages);
  const { before, copy, time } = edit.redraw;
  await repo.saveSong(bundle, before.song, before.bars);
  const record = bundle.song;
  const ready = Boolean(bundle.bars.length);
  if (copy) {
    songs.push({ song: record, ready });
    for (const { image } of decoded) URL.revokeObjectURL(image.src);
    return matched ? `‘${record.title}’을(를) 저장했습니다.` : `‘${record.title}’을(를) 저장했습니다. 새 악보의 첫 박을 맞춰 주세요.`;
  }

  const song = cur;
  for (const { image } of song.pages) URL.revokeObjectURL(image.src);
  const written = asWritten(record.score.lines);
  const lines = perform({ written, again: Boolean(record.score.again) }).map((row, i) => ({
    ...row, start: record.draft?.lines[i]?.start ?? null,
    ...record.draft?.lines[i]?.nudge && { nudge: record.draft.lines[i].nudge },
  }));
  const first = firstOf(record.draft?.lines ?? bundle.bars, record.tempo, record.score.lines[0]?.count);
  Object.assign(song, { song: record, title: record.title, pages: decoded, bars: bundle.bars, loop: record.loop,
    written, lines, first, tempo: record.tempo ?? null, again: Boolean(record.score.again), freshTiming: false,
    inkPast: [], manual: !record.tempo && lines.some(({ start }) => start !== null), origin: { first, tempo: record.tempo } });
  const item = songs.find(({ song: entry }) => entry.id === song.id);
  if (item) Object.assign(item, { song: record, ready });
  edit.returnTo = ready ? () => showPractice(time) : () => showStep('sync');
  return '악보를 다시 그려 저장했습니다.';
}

function openSheetReview(original, sources, { newSheet = true, at = 0, time = 0, sync = false, redraw } = {}) {
  player?.pause();
  let first = 0;
  const sheet = original.pages.flatMap((rows, page) => rows.map((row) => {
    const entry = { row, page, first };
    first += row.bars.reduce((sum, { span }) => sum + span, 0);
    return entry;
  }));
  const list = sheet.map(({ row }) => ({ title: redraw?.title ?? cur.title.trim(), meter: original.meter, bpm: original.bpm, bars: row.bars }));
  chartEdit = {
    original, sheet, sources, newSheet, redraw, compare: true, selecting: false, selection: [],
    repeatWarnings: [...new Set([
      problemOf(sheetScore(original, cur.title, original.sourceIds).lines),
      ...original.pages.flat(2).flatMap(({ bars }) => bars.map(({ check }) => check)),
    ].filter(Boolean))].join(' · '),
    previousWork: drillWork, previousPlaying: drillPlaying,
    backLabel: redraw ? '‹ 원본 곡으로' : newSheet ? '‹ 음악으로' : sync ? '‹ 첫 박으로' : '‹ 연습으로',
    returnTo: redraw ? () => redraw.from ? showStep(redraw.from) : showPractice(redraw.time)
      : newSheet ? () => showStep('music') : sync ? () => showStep('sync') : () => showPractice(time),
  };
  $('#sheet-warnings').open = false;
  $('#sheet-warning-list').scrollTop = 0;
  drillScreen.classList.add('chart-edit');
  setSheetCompare(true);
  showScreen('drills');
  $('#bottom-nav').hidden = true;
  openDrill({ ...newDrillWork(), list, at });
}

async function openSavedSheet(sync = false) {
  if (opening || chartEdit) return;
  const song = cur;
  const time = video.currentTime;
  opening = true;
  $('#fix-dialog').close();
  player?.pause();
  hidePen();
  try {
    const { song: saved, assets } = await repo.load(song.id);
    if (cur !== song) return;
    if (saved.pageIds.join() !== song.song.pageIds.join()) throw new Error('다른 화면에서 이 악보가 바뀌었습니다. 곡을 다시 열어 주세요.');
    const sheet = saved.printed;
    const at = sync ? 0 : sheet.pages.slice(0, sheetPage).reduce((sum, rows) => sum + rows.length, 0);
    openSheetReview(sheet, sheet.sourceIds.map((id) => assets.find((asset) => asset?.id === id)), { newSheet: false, at, time, sync });
  } catch (error) {
    if (cur === song) toast(error.message);
  } finally {
    opening = false;
  }
}

function editedSheet() {
  let at = 0;
  return { ...chartEdit.original, pages: chartEdit.original.pages.map((rows) => rows.map((row) => ({
    ...row, bars: drillWork.list[at++].bars,
  }))) };
}

function showSheetWarning({ line, bar }) {
  $('#sheet-warnings').open = false; // 고른 마디가 목록에 가리지 않게 닫는다
  const { notes } = drillWork.list[line].bars[bar];
  showChartPage(line, { bar, tick: notes.find(({ seen }) => !seen)?.tick ?? notes[0]?.tick ?? 0 });
}

const sameSheetBar = (a, b) => a.line === b.line && a.bar === b.bar;

function renderSheetWarnings() {
  const edit = chartEdit;
  const issues = reviewBars(drillWork.list);
  const details = $('#sheet-warnings');
  const list = $('#sheet-warning-list');
  details.hidden = !issues.length;
  $('#sheet-warning-count').textContent = `확인할 곳 ${issues.length}개`;
  const repeat = $('#sheet-repeat-warnings');
  repeat.textContent = edit.repeatWarnings;
  repeat.hidden = !edit.repeatWarnings;
  const key = JSON.stringify([issues, edit.selecting, drillWork.saving]);
  if (edit.warningKey !== key) {
    edit.warningKey = key;
    list.replaceChildren(...issues.map(({ number, span, reason, line, bar }, index) => {
      const label = span === 1 ? `${number}마디` : `${number}–${number + span - 1}마디`;
      const button = element('button', { type: 'button', textContent: label + ' · ' + reason, disabled: drillWork.saving });
      if (edit.selecting) button.onclick = () => {
        const at = issues[index];
        const remaining = edit.selection.filter((item) => !sameSheetBar(item, at));
        setSheetSelection(remaining.length === edit.selection.length ? [...remaining, at] : remaining);
      };
      else button.onclick = () => showSheetWarning({ line, bar });
      const handle = element('span', { className: 'selection-handle', textContent: '↕' });
      handle.setAttribute('aria-hidden', 'true');
      const item = element('li', {}, ...edit.selecting ? [handle, button] : [button]);
      item.dataset.review = index;
      return item;
    }));
  }
  renderSheetSelection(issues);
}

function renderSheetSelection(issues = reviewBars(drillWork.list)) {
  const { selecting, selection, confirmUndo } = chartEdit;
  const count = selection.reduce((sum, { line, bar }) => sum + drillWork.list[line].bars[bar].span, 0);
  const { saving } = drillWork;
  const select = $('#sheet-select');
  select.disabled = saving;
  select.ariaPressed = String(selecting);
  select.textContent = selecting ? '선택 끝내기' : '여러 마디 선택';
  const canConfirm = issues.some((issue) => selection.some((item) => sameSheetBar(item, issue)));
  const help = $('#sheet-select-help');
  help.hidden = !selecting;
  help.textContent = count && !canConfirm ? '선택한 마디에는 확인할 곳이 없어요.'
    : '악보·손잡이를 끌거나 목록의 줄을 누르세요.';
  $('#sheet-selected-count').hidden = !selecting;
  $('#sheet-selected-count').textContent = `${count}마디`;
  $('#sheet-confirm-selection').hidden = !selecting;
  $('#sheet-confirm-selection').disabled = saving || !canConfirm;
  $('#sheet-undo-confirmation').hidden = !confirmUndo;
  $('#sheet-undo-confirmation').disabled = saving;
  for (const [i, button] of [...$('#sheet-warning-list').querySelectorAll('button')].entries()) {
    if (!selecting) break;
    button.ariaPressed = String(selection.some((at) => sameSheetBar(at, issues[i])));
  }
}

function setSheetSelection(selection) {
  chartEdit.selection = selection;
  renderSheetSelection();
  drawPracticeScore(currentDrill(), correctingScore() ? drillWork.selected : null);
}

on('#sheet-select', 'click', () => {
  chartEdit.selecting = !chartEdit.selecting;
  chartEdit.selection = [];
  drillScreen.classList.toggle('sheet-selecting', chartEdit.selecting);
  renderReview();
});

for (const target of [drillCanvas, $('#sheet-warning-list')]) {
  const score = target === drillCanvas;
  const scroll = score ? drillPaper : target;
  let drag;
  function hit(event) {
    if (!score) return Number(document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-review]')?.dataset.review ?? -1);
    const box = drillCanvas.getBoundingClientRect();
    return scoreBarAt(drillLayout, (event.clientX - box.left) * drillLayout.width / box.width,
      (event.clientY - box.top) * drillLayout.height / box.height) ?? -1;
  }
  function select(event) {
    const end = hit(event);
    if (end < 0 || end === drag.end || (!score && drag.end === undefined && end === drag.first)) return;
    drag.end = end;
    const { items, first, previous } = drag;
    const range = items.slice(Math.min(first, end), Math.max(first, end) + 1);
    setSheetSelection([...previous, ...range.filter((item) => !previous.some((at) => sameSheetBar(at, item)))]);
  }
  function scrollSelection() {
    if (!drag || chartEdit !== drag.edit) return;
    const { point } = drag;
    drag.frame = null;
    const { left, right, top, bottom } = scroll.getBoundingClientRect();
    const near = score ? point.clientX - left : point.clientY - top;
    const far = score ? right - point.clientX : bottom - point.clientY;
    const by = near < 24 ? -12 : far < 24 ? 12 : 0;
    const axis = score ? 'scrollLeft' : 'scrollTop';
    const before = scroll[axis];
    scroll[axis] += by;
    if (scroll[axis] === before) return;
    select({
      clientX: Math.min(right - 4, Math.max(left + 4, point.clientX)),
      clientY: Math.min(bottom - 4, Math.max(top + 4, point.clientY)),
    });
    drag.frame = requestAnimationFrame(scrollSelection);
  }
  function endDrag() {
    if (drag?.frame != null) cancelAnimationFrame(drag.frame);
    drag = null;
  }
  target.addEventListener('pointerdown', (event) => {
    if (!chartEdit?.selecting || drillWork.saving || !event.isPrimary || event.button !== 0) return;
    if (!score && !event.target.closest('.selection-handle')) return;
    const first = hit(event);
    if (first < 0) return;
    const items = score ? currentDrill().bars.map((_, bar) => ({ line: drillWork.at, bar })) : reviewBars(drillWork.list);
    drag = { id: event.pointerId, edit: chartEdit, first, items, previous: chartEdit.selection, start: event };
    target.setPointerCapture(event.pointerId);
  });
  target.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId || chartEdit !== drag.edit) return;
    const { start } = drag;
    if (score && event.pointerType === 'touch' && Math.abs(event.clientY - start.clientY) > Math.abs(event.clientX - start.clientX)) return;
    select(event);
    drag.point = event;
    drag.frame ??= requestAnimationFrame(scrollSelection);
  });
  target.addEventListener('pointerup', (event) => {
    if (drag?.id !== event.pointerId) return;
    if (chartEdit === drag.edit) select(event);
    endDrag();
  });
  target.addEventListener('lostpointercapture', (event) => {
    if (drag?.id !== event.pointerId) return;
    if (chartEdit === drag.edit) setSheetSelection(drag.previous);
    endDrag();
  });
}

function confirmSheetBars(selected) {
  if (!chartEdit?.sheet || drillWork.saving) return;
  const { list, at } = drillWork;
  const { changed, next } = confirmBars(list, selected);
  if (!changed.size) return;
  chartEdit.confirmUndo = { rows: [...changed.keys()].map((line) => [line, list[line], drillWork.undo.get(line)]), at, selected: drillWork.selected };
  for (const [line, drill] of changed) {
    list[line] = drill;
    drillWork.undo.delete(line);
  }
  chartEdit.selection = [];
  if (next) {
    drillSay();
    showSheetWarning(next);
  } else {
    renderReview();
    drillSay('확인할 마디를 모두 확인했습니다.', 'good');
  }
}

on('#sheet-confirm-selection', 'click', () => confirmSheetBars(chartEdit.selection));
on('#sheet-undo-confirmation', 'click', () => {
  const undo = chartEdit.confirmUndo;
  for (const [line, drill, previousUndo] of undo.rows) {
    drillWork.list[line] = drill;
    if (previousUndo) drillWork.undo.set(line, previousUndo);
  }
  chartEdit.confirmUndo = null;
  chartEdit.selection = [];
  drillSay('마디 확인을 되돌렸습니다.');
  showChartPage(undo.at, undo.selected);
});

function renderSheetReference() {
  const edit = chartEdit;
  const { at } = drillWork;
  if (edit.referenceAt === at) return;
  edit.referenceAt = at;
  const { row, page } = edit.sheet[at];
  const source = edit.sources[page];
  const canvas = $('#sheet-reference canvas');
  const current = () => chartEdit === edit && drillWork.at === at;
  const enlarge = $('#compare-enlarge');
  const status = $('#sheet-reference-state');
  enlarge.hidden = true;
  showStatus(status);
  canvas.width = canvas.height = 0;
  if (!source) {
    showStatus(status, '이 기기에 원본 사진이 없습니다. 음표는 계속 고칠 수 있고 새 사진으로 비교할 수도 있습니다.', 'warning');
    return;
  }
  const draw = (image) => {
    cropStaff(canvas, image, row.crop);
    enlarge.hidden = false;
  };
  if (source.image) {
    draw(source.image);
    return;
  }
  void readPage(source).then(({ image }) => {
    try {
      if (current()) {
        draw(image);
        drawPracticeScore(currentDrill(), drillWork.selected);
      }
    } finally {
      URL.revokeObjectURL(image.src);
    }
  }).catch(() => {
    if (current()) showStatus(status, '원본 사진을 열 수 없습니다.', 'warning');
  });
}

const defaultCompareZoom = (drill) =>
  (drill.bars.length >= 2 && matchMedia('(max-width: 600px) and (orientation: portrait)').matches ? 2 : 1);
const compareZoom = (drill) => chartEdit.zoom ?? defaultCompareZoom(drill);

function compareWidth(drill, zoom = compareZoom(drill)) {
  const photo = $('#sheet-reference canvas');
  const width = drillPaper.clientWidth;
  const limit = drill.bars.length <= 2 && photo.height
    ? innerHeight * .17 * photo.width / photo.height * zoom / defaultCompareZoom(drill) : Infinity;
  return Math.floor(Math.min(1320, width * zoom, limit));
}
const compareOriginal = $('#compare-original');
const compareReadDialog = $('#compare-read-dialog');

function setSheetCompare(active) {
  drillScreen.classList.toggle('sheet-compare', active);
  const tools = $('#compare-read-tools');
  if (active) {
    drillMore.scrollTop = 0;
    drillPaper.scrollTop = drillPaper.scrollLeft = 0;
    $('#compare-less').disabled = true;
    $('#compare-read-stored').disabled = !chartEdit.sources.some(Boolean);
  } else {
    drillPaper.style.removeProperty('--compare-width');
    if (compareOriginal.open) compareOriginal.close();
    if (compareReadDialog.open) compareReadDialog.close();
  }
  tools.open = false;
  tools.hidden = $('#compare-zoom').hidden = !active;
  for (const [id, label, original] of [
    ['chart-prev', '이전 줄', '앞쪽'], ['chart-next', '다음 줄', '다음 쪽'],
  ]) {
    const button = $('#' + id);
    button.textContent = active ? label : id === 'chart-prev' ? '‹' : '›';
    button.ariaLabel = active ? label : original;
  }
}

for (const [id, step] of [['compare-less', -.5], ['compare-more', .5]]) on('#' + id, 'click', () => {
  const drill = currentDrill();
  const { bar, tick } = drillWork.selected;
  const note = [...drillLayout.notes, ...drillLayout.rests].find((note) => note.bar === bar && note.tick === tick);
  const width = compareWidth(drill);
  const left = drillPaper.scrollLeft;
  const visible = drillPaper.clientWidth;
  const picked = note ? note.x * width / drillLayout.width : -1;
  const center = (picked >= left && picked <= left + visible ? picked : left + visible / 2) / width;
  chartEdit.zoom = compareZoom(drill) + step;
  drawPracticeScore(drill, drillWork.selected);
  drillPaper.scrollLeft = center * compareWidth(drill) - visible / 2;
});

let originalView;
on('#compare-enlarge', 'click', async () => {
  const { row, page } = chartEdit.sheet[drillWork.at];
  const request = originalView = {};
  const frame = $('#compare-full-page');
  const status = $('#compare-original-state');
  const image = frame.querySelector('img');
  $('#compare-original-title').textContent = `원본 ${page + 1}쪽 · ${drillWork.at + 1}번째 줄`;
  frame.hidden = true;
  showStatus(status, '원본 사진을 여는 중입니다…', 'busy');
  compareOriginal.showModal();
  try {
    const { image: decoded, ratio } = await readPage(chartEdit.sources[page]);
    if (originalView !== request || !compareOriginal.open) {
      URL.revokeObjectURL(decoded.src);
      return;
    }
    request.url = image.src = decoded.src;
    frame.style.width = `min(100%, ${80 * ratio}dvh)`;
    const { x, y, w, h } = row.crop;
    Object.assign(frame.querySelector('span').style, {
      left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%`,
    });
    frame.hidden = false;
    showStatus(status);
  } catch {
    if (originalView === request) showStatus(status, '원본 사진을 열 수 없습니다.', 'warning');
  }
});
on('#compare-original', 'close', () => {
  if (originalView?.url) URL.revokeObjectURL(originalView.url);
  originalView = null;
  $('#compare-full-page img').removeAttribute('src');
});

on('#compare-read-stored', 'click', () => void readForComparison());
on('#compare-read-pick', 'click', () => {
  if (!savedConnection()) return openConnect('악보는 맥의 AI가 읽습니다. 처음 한 번만 연결해 주세요.');
  $('#compare-read-file').click();
});
on('#compare-read-file', 'change', (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  if (files.length) void readForComparison(files);
});

let compareRequest;
const compareRetry = $('#compare-read-retry');
on('#compare-read-dialog', 'cancel', (event) => {
  if ($('#compare-read-results li[data-pending]') && !confirm('아직 고르지 않은 마디가 있습니다. 비교를 닫을까요?')) {
    event.preventDefault();
  }
});
on('#compare-read-dialog form', 'submit', (event) => {
  event.preventDefault();
  if (mayClose(compareReadDialog)) compareReadDialog.close();
});
on('#compare-read-dialog', 'close', () => {
  if (compareRequest) cancelPhotoRead(compareRequest);
  compareRequest = null;
  compareRetry.onclick = null;
  $('#compare-read-results').replaceChildren();
});

async function readForComparison(files, retry = false) {
  const edit = chartEdit;
  if (!edit?.compare || compareRequest || compareReadDialog.open !== retry || drillWork.saving) return;
  const connection = savedConnection();
  if (!connection) return openConnect('악보는 맥의 AI가 읽습니다. 처음 한 번만 연결해 주세요.');
  const sourcePages = files ? undefined : edit.sources.flatMap((source, page) => source ? [page] : []);
  const sources = files ? files.map((file) => makeAsset(file, file.type || 'image/jpeg')) : sourcePages.map((page) => edit.sources[page]);
  const request = compareRequest = { connection, controller: new AbortController() };
  const { signal } = request.controller;
  const status = (message, tone) => showStatus($('#compare-read-state'), message, tone);
  const close = $('#compare-read-close');
  const current = () => compareRequest === request && compareReadDialog.open;
  close.textContent = '취소';
  compareRetry.hidden = true;
  status('사진을 불러오는 중입니다…', 'busy');
  if (retry) close.focus();
  else compareReadDialog.showModal();
  compareReadDialog.scrollTop = 0;
  const pages = [];
  try {
    if (sources.length > 12) throw new Error('사진은 한 번에 12장까지 고를 수 있습니다.');
    for (const source of sources) {
      pages.push(await readPage(source));
      signal.throwIfAborted();
    }
    const { printed } = await readPhotoSheet(pages, request, status);
    if (!current()) return;
    const { changes, skipped, skippedRows } = comparePrintedSheets(editedSheet(), printed, sourcePages);
    showComparisonChanges(changes, pages);
    status([
      changes.length ? `다른 마디 ${changes.length}개. 새로 읽은 것을 쓰면 그 마디의 음표와 붙임줄·손·강세도 바뀝니다.` : '비교할 수 있는 마디에 차이가 없습니다.',
      skipped && `위치나 읽은 내용이 확실하지 않아 ${skipped}개를 건너뛰었습니다.`,
      skippedRows.length && `건너뜀 (읽은 줄) · ${skippedRows.map(({ page, row }) => `${page + 1}쪽 ${row + 1}번째 줄`).join(', ')}`,
    ].filter(Boolean).join(' '));
  } catch (error) {
    if (current()) {
      status(error.message, 'error');
      compareRetry.hidden = false;
      compareRetry.onclick = () => void readForComparison(files, true);
      compareRetry.focus();
    }
  } finally {
    for (const { image } of pages) URL.revokeObjectURL(image.src);
    if (current()) {
      compareRequest = null;
      close.textContent = '닫기';
    }
  }
}

function showComparisonChanges(changes, pages) {
  const photos = new Map();
  const thumbnail = ({ page, crop }) => {
    const key = JSON.stringify([page, crop]);
    if (!photos.has(key)) {
      const { image } = pages[page];
      const rect = lineCrop(crop, image.naturalWidth, image.naturalHeight);
      const canvas = element('canvas', { width: Math.min(640, rect[2]), height: Math.max(1, Math.round(Math.min(640, rect[2]) * rect[3] / rect[2])) });
      canvas.getContext('2d').drawImage(image, ...rect, 0, 0, canvas.width, canvas.height);
      photos.set(key, canvas.toDataURL('image/jpeg', .85));
    }
    return element('img', { src: photos.get(key), alt: '비교에 사용한 원본 사진 줄', loading: 'lazy' });
  };
  const preview = (meter, bar, label) => {
    // Hairpins can refer to other bars in the same row.
    const drill = { meter, bars: [{ ...bar, marks: bar.marks?.filter(({ endBar }) => endBar === undefined) }] };
    const layout = layoutDrill(drill, { width: 56 * S, compact: true, chart: true, printed: [1] });
    const canvas = element('canvas', { width: layout.width, height: layout.height });
    drawDrill(canvas.getContext('2d'), drill, layout, { marks: true, compact: true });
    const image = element('img', { src: canvas.toDataURL(), alt: `${label} 악보`, loading: 'lazy' });
    canvas.width = canvas.height = 0;
    return element('figure', {}, element('figcaption', { textContent: label }), image);
  };
  const itemFor = (change) => {
    const { line, bar, number, read } = change;
    const drill = drillWork.list[line];
    const { meter, bars } = drill;
    const before = bars[bar];
    const describe = (note) => note ? [
      drumNames(note),
      note.dur && PRINTED_DURATIONS.get(note.dur),
      note.hand === 'B' ? '양손' : note.hand,
      note.accent && '강세', note.flam && '꾸밈음', note.tie && '붙임줄',
    ].filter(Boolean).join(' · ') : '쉼';
    const oldNotes = new Map(before.notes.map((note, i) => [note.tick, { note, i }]));
    const newNotes = new Map(read.notes.map((note, i) => [note.tick, { note, i }]));
    const differences = [...new Set([...oldNotes.keys(), ...newNotes.keys()])].sort((a, b) => a - b).flatMap((tick) => {
      const old = oldNotes.get(tick);
      const fresh = newNotes.get(tick);
      if (samePrintedNote(old?.note, fresh?.note)) return [];
      return [element('li', { textContent: `${(old ?? fresh).i + 1}번째: ${describe(old?.note)} → ${describe(fresh?.note)}` })];
    });
    const actions = element('div', { className: 'drill-wrap' });
    const item = element('li', {}, element('h3', { textContent: `${number}마디 · 이 줄 ${bar + 1}번째` }), thumbnail(change),
      element('div', { className: 'compare-read-scores' }, preview(meter, before, '지금'),
        preview(meter, usePrintedReading(drill, change).bars[bar], '새로 읽음')),
      element('ul', {}, ...differences), actions);
    const decision = (message, undo) => {
      delete item.dataset.pending;
      actions.replaceChildren(element('p', { textContent: message, tabIndex: -1 }), ...undo ? [undo] : []);
      (undo ?? actions.firstChild).focus({ preventScroll: true });
    };
    const keep = element('button', { type: 'button', textContent: '지금 것 유지', onclick: () => decision('지금 음표를 유지했습니다.') });
    const use = element('button', { type: 'button', textContent: '새로 읽은 것 쓰기', onclick: () => {
      showChartPage(line, { bar, tick: drillWork.list[line].bars[bar].notes[0]?.tick ?? 0 });
      editDrill((current) => usePrintedReading(current, change));
      drillWork.selected = { bar, tick: read.notes[0]?.tick ?? 0 };
      renderReview();
      decision('편집본에 넣었습니다.', undo);
    } });
    const undo = element('button', { type: 'button', textContent: '되돌리기', onclick: () => {
      const selected = { bar, tick: before.notes[0]?.tick ?? 0 };
      const original = chartEdit.sheet[line].row.bars;
      const restore = (current) => {
        const bars = current.bars.with(bar, before);
        return { ...current, bars: bars.every((value, i) => value === original[i]) ? original : bars };
      };
      showChartPage(line, selected);
      const restored = restore(currentDrill());
      // 편집 화면의 되돌리기에서도 이미 뺀 판독이 살아나지 않게 한다.
      let newer = null;
      for (let back = drillWork.undo.get(line); back; back = back.prev) {
        back.drill = restore(back.drill);
        if (back.drill.bars.every((value, i) => value === (newer?.drill ?? restored).bars[i])) {
          if (newer) newer.prev = back.prev;
          else if (back.prev) drillWork.undo.set(line, back.prev);
          else drillWork.undo.delete(line);
        } else newer = back;
      }
      editDrill(() => restored, false);
      choose();
      use.focus({ preventScroll: true });
    } });
    function choose() {
      item.dataset.pending = '';
      actions.replaceChildren(keep, use);
    }
    choose();
    return item;
  };
  $('#compare-read-results').replaceChildren(...changes.map(itemFor));
}

async function saveSheetReview() {
  const edit = chartEdit;
  const work = drillWork;
  if (work.saving || (!edit.newSheet && !chartEdited())) return;
  const printed = editedSheet();
  const issues = sheetIssues(printed);
  if (issues.length && !confirm(`확인할 곳 ${issues.length}개가 남았습니다. 물음표를 남기고 저장할까요?`)) return;
  work.saving = true;
  renderReview();
  const decoded = [];
  const song = cur;
  try {
    const title = edit.redraw?.title ?? song.title.trim();
    const pages = await renderSheetPages(printed, title, newId);
    for (const page of pages) decoded.push(await readPage(page));
    if (edit.redraw) {
      const message = await saveRedrawnSheet(edit, printed, pages, decoded);
      scheduleSync();
      closeChartEdit();
      toast(message);
      return;
    }
    if (edit.newSheet) {
      const pageIds = pages.map(({ id }) => id);
      const score = sheetScore(printed, title, pageIds);
      const written = asWritten(score.lines);
      const lines = perform({ written });
      const tempo = printed.bpm ? { bpm: printed.bpm, beats: printed.beats } : null;
      const record = { id: song.id, title, pageIds, mediaId: song.media?.id ?? null, loop: song.loop, printed, score,
        draft: draftOf(lines), ...tempo && { tempo } };
      const sources = edit.sources.map(({ id, mime, blob }) => ({ id, mime, blob }));
      await repo.saveSong(sheetBundle({ song: record, pages, sources, media: song.media }));
      for (const { image } of song.pages) URL.revokeObjectURL(image.src);
      Object.assign(song, { song: record, title, pages: decoded, written, lines, tempo, saved: true, dirty: false,
        printedRead: null });
      songs.push({ song: record, ready: false });
      edit.returnTo = () => song.media ? showStep('sync') : showPractice();
    } else {
      const before = await repo.load(song.id);
      if (JSON.stringify(before.song.printed) !== JSON.stringify(edit.original) ||
          before.song.pageIds.join() !== song.song.pageIds.join()) {
        throw new Error('다른 화면에서 이 악보가 바뀌었습니다. 곡을 다시 열어 주세요.');
      }
      const bundle = replaceSheetPages(before, printed, pages);
      await repo.saveSong(bundle, before.song);
      for (const { image } of song.pages) URL.revokeObjectURL(image.src);
      const move = (rows) => rows.map((row) => ({ ...row, pageId: bundle.song.pageIds[song.song.pageIds.indexOf(row.pageId)] }));
      const inkPast = chartInkHistory(song.inkPast, song.song.pageIds, bundle.song.pageIds);
      Object.assign(song, { song: bundle.song, bars: bundle.bars, pages: decoded, loop: bundle.song.loop, inkPast,
        written: move(song.written), lines: move(song.lines) });
      const item = songs.find(({ song: record }) => record.id === song.id);
      if (item) item.song = bundle.song;
    }
    scheduleSync();
    closeChartEdit();
    if (!edit.newSheet) toast('고친 악보를 저장했습니다.');
  } catch (error) {
    for (const { image } of decoded) URL.revokeObjectURL(image.src);
    drillSay(error.name === 'QuotaExceededError' ? quotaMessage : error.message, 'error');
    drillMore.scrollTop = 0;
  } finally {
    work.saving = false;
    if (chartEdit === edit) renderReview();
  }
}

/* ---------- 시작 ---------- */
if (globalThis.history?.state?.drumTab) history.replaceState(null, '');
const worker = globalThis.navigator?.serviceWorker;
let outdated = false;
// 새 버전이 준비되면 곡을 열어 두지 않았을 때 바로 바꾼다.
function applyUpdate() {
  const unfinished = (work) => work.saving || work.request || (work.list && work.saved.size < work.list.length);
  if (outdated && drillScreen.hidden && !cur && !opening && !medley && !settle && !syncing && !unfinished(drillWork) && !unfinished(videoWork) && !document.querySelector('dialog[open]')) location.reload();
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
  await finishPendingDeletes();
  await loadSongs();
  $('#new-song').disabled = $('#open-backup').disabled = $('#open-connect').disabled = $('#open-drill').disabled = $('#open-records').disabled = false;
  scheduleSync();
  resumeDrill();
  setInterval(tick, 1000);
  mountSearch();
  addEventListener('online', scheduleSync);
  addEventListener('online', resumeDrill);
  document.addEventListener('visibilitychange', () => { 
    if (document.hidden) return;
    scheduleSync();
    resumeDrill();
    applyUpdate();
    // 홈 화면 앱은 닫지 않고 되살아나는 일이 많아 새 버전을 직접 묻는다.
    void worker?.getRegistration().then((registration) => registration?.update()).catch(() => {});
  });
  setInterval(() => {
    if (document.hidden) return;
    resumeDrill();
    applyUpdate();
    void syncNow();
  }, 30_000);
} catch (error) {
  showStatus($('#library-state'), error.name === 'QuotaExceededError'
    ? quotaMessage : '이 기기에서 곡 저장소를 열 수 없습니다.', 'error');
}
