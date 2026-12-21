import { pack, rekey, unpack } from './backup.js';
import { openRepo } from './db.js';
import { createPlayer } from './player.js';
import { editScan } from './scan-ui.js';
import { mountScore } from './score.js';
import { activeBar, barsForRange, endOf, nudge, rangeFor, splitBox, tempoStarts } from './timing.js';
import { downloadBackingTrack, isYouTubeLink, parseConnectionCode } from './youtube.js';

const form = document.querySelector('#registration');
const fields = document.querySelector('#registration-fields');
const titleInput = document.querySelector('#title');
const pageInput = document.querySelector('#pages');
const takePage = document.querySelector('#take-page');
const capturePage = document.querySelector('#capture-page');
const scanDialog = document.querySelector('#scan-dialog');
const mediaInput = document.querySelector('#media');
const mediaFilename = document.querySelector('#media-filename');
const youtubeLink = document.querySelector('#youtube-link');
const getYoutube = document.querySelector('#get-youtube');
const cancelYoutube = document.querySelector('#cancel-youtube');
const youtubeState = document.querySelector('#youtube-state');
const connectionSettings = document.querySelector('#connection-settings');
const connectionCode = document.querySelector('#connection-code');
const saveConnection = document.querySelector('#save-connection');
const connectionState = document.querySelector('#connection-state');
const saveSong = document.querySelector('#save-song');
const pageList = document.querySelector('#page-list');
const pagesDialog = document.querySelector('#pages-dialog');
const managePages = document.querySelector('#manage-pages');
const pageUp = document.querySelector('#page-up');
const pageDown = document.querySelector('#page-down');
const adjustPage = document.querySelector('#adjust-page');
const pagesState = document.querySelector('#pages-state');
const songList = document.querySelector('#song-list');
const libraryState = document.querySelector('#library-state');
const backupDialog = document.querySelector('#backup-dialog');
const openBackup = document.querySelector('#open-backup');
const closeBackup = document.querySelector('#close-backup');
const backupFields = document.querySelector('#backup-fields');
const prepareBackup = document.querySelector('#prepare-backup');
const shareBackup = document.querySelector('#share-backup');
const restoreFile = document.querySelector('#restore-file');
const backupState = document.querySelector('#backup-state');
const registrationState = document.querySelector('#registration-state');
const main = document.querySelector('main');
const library = songList.closest('section');
const registration = form.closest('section');
const openRegistration = document.querySelector('#open-registration');
const closeRegistration = document.querySelector('#close-registration');
const connectionStorageKey = 'drum-practice.youtube-connection';
const connectionNeeded = '유튜브에서 받으려면 연결 설정에 연결 코드를 저장해 주세요.';
let mediaFile;
let youtubeRequest;

function showStatus(node, message = '', tone = '') {
  const prefix = tone === 'error' ? '오류: ' : tone === 'warning' ? '주의: ' : '';
  node.className = tone;
  node.textContent = prefix + message;
}

function savedConnection() {
  try {
    return parseConnectionCode(localStorage.getItem(connectionStorageKey) ?? '');
  } catch {
    return null;
  }
}

function setMedia(file) {
  mediaFile = file;
  mediaFilename.textContent = file?.name ?? '';
}

function setYoutubeBusy(busy) {
  getYoutube.disabled = youtubeLink.disabled = connectionCode.disabled = saveConnection.disabled = saveSong.disabled = busy;
  cancelYoutube.hidden = !busy;
}

function abortYoutube() {
  if (!youtubeRequest) return;
  const request = youtubeRequest;
  youtubeRequest = null;
  request.abort();
  setYoutubeBusy(false);
}

openRegistration.addEventListener('click', () => {
  library.hidden = true;
  registration.hidden = false;
  showStatus(registrationState);
  const connection = savedConnection();
  showStatus(connectionState, connection ? '연결 코드가 저장되어 있습니다.' : '맥에서 받은 연결 코드를 붙여넣어 주세요.');
  showStatus(youtubeState, connection ? '' : connectionNeeded);
  titleInput.focus();
});

closeRegistration.addEventListener('click', () => {
  if (fields.disabled) return;
  abortYoutube();
  connectionCode.value = '';
  connectionSettings.open = false;
  registration.hidden = true;
  library.hidden = false;
  openRegistration.focus();
});

saveConnection.addEventListener('click', () => {
  const code = connectionCode.value.trim();
  if (!parseConnectionCode(code)) {
    showStatus(connectionState, '연결 코드는 https://호스트/drum#키 형식으로 입력해 주세요.', 'error');
    return;
  }
  try {
    localStorage.setItem(connectionStorageKey, code);
  } catch {
    showStatus(connectionState, '이 기기에 연결 코드를 저장할 수 없습니다.', 'error');
    return;
  }
  connectionCode.value = '';
  showStatus(connectionState, '연결 코드를 저장했습니다.');
  showStatus(youtubeState);
});

getYoutube.addEventListener('click', async () => {
  if (fields.disabled || youtubeRequest) return;
  const connection = savedConnection();
  if (!connection) {
    showStatus(youtubeState, connectionNeeded, 'warning');
    connectionSettings.open = true;
    connectionCode.focus();
    return;
  }
  const link = youtubeLink.value.trim();
  if (!isYouTubeLink(link)) {
    showStatus(youtubeState, '유튜브 영상의 공유 링크를 입력해 주세요.', 'error');
    youtubeLink.focus();
    return;
  }

  const request = new AbortController();
  youtubeRequest = request;
  setYoutubeBusy(true);
  showStatus(youtubeState, 'MP3를 받는 중입니다.');
  cancelYoutube.focus();
  try {
    const { file, title } = await downloadBackingTrack(connection, link, request.signal);
    if (youtubeRequest !== request) return;
    mediaInput.value = '';
    setMedia(file);
    if (!titleInput.value.trim() && title) titleInput.value = title;
    showStatus(youtubeState, 'MP3를 반주로 선택했습니다.');
  } catch (error) {
    if (youtubeRequest === request) showStatus(youtubeState, error.message, 'error');
  } finally {
    if (youtubeRequest === request) {
      const restoreFocus = document.activeElement === cancelYoutube;
      youtubeRequest = null;
      setYoutubeBusy(false);
      if (restoreFocus) getYoutube.focus();
    }
  }
});

cancelYoutube.addEventListener('click', () => {
  abortYoutube();
  showStatus(youtubeState, 'MP3 받기를 취소했습니다.');
  getYoutube.focus();
});

for (const [input, button] of [[youtubeLink, getYoutube], [connectionCode, saveConnection]]) {
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    button.click();
  });
}

openBackup.addEventListener('click', () => backupDialog.showModal());
closeBackup.addEventListener('click', () => backupDialog.close());
backupDialog.addEventListener('cancel', (event) => {
  if (closeBackup.disabled) event.preventDefault();
});

function setBackupBusy(busy) {
  backupFields.disabled = closeBackup.disabled = busy;
}

const serviceWorker = globalThis.navigator?.serviceWorker;
if (serviceWorker) {
  serviceWorker.register('./sw.js').catch(() => {
    showStatus(document.querySelector('#offline-state'),
      '오프라인 준비를 시작하지 못했습니다. 인터넷에 연결한 뒤 앱을 다시 열어 주세요.', 'warning');
  });
}

if (globalThis.matchMedia?.('(display-mode: standalone)').matches || globalThis.navigator?.standalone) {
  document.querySelector('#install-hint').hidden = true;
  Promise.resolve()
    .then(() => navigator.storage?.persist?.())
    .catch(() => false)
    .then((persistent) => {
      if (!persistent) {
        showStatus(document.querySelector('#storage-state'),
          '영구 저장을 사용할 수 없습니다. 곡과 연습 기록을 지키려면 전체 백업을 저장해 주세요.', 'warning');
      }
    });
}

const pages = [];
const quotaMessage = '이 기기의 저장 공간이 부족합니다.';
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

function updatePageActions() {
  pageUp.disabled = pageList.selectedIndex <= 0;
  pageDown.disabled = pageList.selectedIndex >= pages.length - 1;
}

function renderPages(index = Math.max(0, pageList.selectedIndex)) {
  pageList.replaceChildren();
  for (const [position, file] of pages.entries()) {
    const option = document.createElement('option');
    option.textContent = `${position + 1}. ${file.name}`;
    pageList.append(option);
  }
  pageList.selectedIndex = Math.min(index, pages.length - 1);
  document.querySelector('#registered-pages').hidden = pages.length === 0;
  document.querySelector('#page-count').textContent = `악보 ${pages.length}장`;
  updatePageActions();
}

managePages.addEventListener('click', () => {
  showStatus(pagesState);
  pagesDialog.showModal();
});
document.querySelector('#close-pages').addEventListener('click', () => pagesDialog.close());
pageList.addEventListener('change', () => {
  updatePageActions();
  showStatus(pagesState);
});
for (const [button, offset] of [[pageUp, -1], [pageDown, 1]]) {
  button.addEventListener('click', () => {
    const from = pageList.selectedIndex;
    const to = from + offset;
    [pages[from], pages[to]] = [pages[to], pages[from]];
    renderPages(to);
    showStatus(pagesState);
    if (button.disabled) pageList.focus();
  });
}
document.querySelector('#remove-page').addEventListener('click', () => {
  const index = pageList.selectedIndex;
  pages.splice(index, 1);
  renderPages(index);
  if (!pages.length) {
    pagesDialog.close();
    pageInput.focus();
  } else {
    showStatus(pagesState, '선택한 페이지를 목록에서 뺐습니다.');
    pageList.focus();
  }
});
adjustPage.addEventListener('click', () => {
  const index = pageList.selectedIndex;
  return scanPage(pages[index], index, adjustPage);
});

async function scanPage(file, index, trigger) {
  if (fields.disabled) return;
  const fromPages = index !== null;
  const state = fromPages ? pagesState : registrationState;
  if (fromPages) pagesDialog.close();
  fields.disabled = true;
  closeRegistration.disabled = true;
  showStatus(state);
  try {
    const result = await editScan(file, { root: scanDialog, allowRetake: !fromPages });
    if (result.action === 'use') {
      if (fromPages) pages[index] = result.file;
      else pages.push(result.file);
      renderPages(index ?? pages.length - 1);
      showStatus(state, fromPages ? '보정한 악보로 바꿨습니다.' : '촬영한 악보를 추가했습니다.');
    } else if (result.action === 'error') {
      showStatus(state, result.message, 'error');
    }
  } catch {
    showStatus(state, '악보 보정을 열 수 없습니다. 다시 시도해 주세요.', 'error');
  } finally {
    fields.disabled = closeRegistration.disabled = false;
    if (fromPages) pagesDialog.showModal();
    trigger.focus();
  }
}

const barCounts = new Map();

function renderSongs(songs) {
  songList.replaceChildren();
  songList.hidden = songs.length === 0;
  libraryState.hidden = songs.length !== 0;
  showStatus(libraryState, '등록한 곡이 없습니다. ① 곡 등록 · ② 마디 편집에서 마디 표시 · ③ 구간 반복으로 연습');
  for (const song of songs) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    const title = document.createElement('span');
    const count = document.createElement('span');
    button.className = 'song-row';
    button.type = 'button';
    title.textContent = song.title;
    count.textContent = `마디 ${barCounts.get(song.id) ?? 0}개`;
    button.addEventListener('click', () => openSong(song.id, button));
    button.append(title, count);
    row.append(button);
    songList.append(row);
  }
}

let openingSong = false;
async function openSong(songId, button) {
  if (openingSong) return;
  openingSong = true;
  button.disabled = true;
  libraryState.hidden = false;
  showStatus(libraryState, '악보를 불러오는 중입니다.');
  try {
    const bundle = await repo.load(songId);
    showPractice(bundle, button);
    libraryState.hidden = true;
  } catch {
    showStatus(libraryState, '곡을 열 수 없습니다. 다시 시도해 주세요.', 'error');
  } finally {
    openingSong = false;
    button.disabled = false;
  }
}

function showPractice(bundle, songButton) {
  const { song, assets, bars } = bundle;
  const panel = document.querySelector('#practice-template').content.firstElementChild.cloneNode(true);
  const get = (selector) => panel.querySelector(selector);
  const video = get('video');
  const close = get('#back-to-songs');
  const scoreRoot = get('.score-pages');
  const practiceMode = get('#practice-mode');
  const editMode = get('#edit-mode');
  const drawButton = get('#draw-bar');
  const stepGuide = get('#step-guide');
  const stepText = get('#step-text');
  const stepActions = get('#step-actions');
  const goToEdit = get('#go-to-edit');
  const editor = get('#bar-editor');
  const status = get('#practice-state');
  const barDetails = get('#bar-details');
  const barDialog = get('#bar-dialog');
  const barDetailsState = get('#bar-details-state');
  const gap = get('#bar-gap');
  const stampStart = get('#stamp-start');
  const stampZero = get('#stamp-zero');
  const stampEnd = get('#stamp-end');
  const startBack = get('#start-back');
  const startForward = get('#start-forward');
  const endBack = get('#end-back');
  const endForward = get('#end-forward');
  const clearEnd = get('#clear-end');
  const zoomButtons = panel.querySelectorAll('[data-zoom]');
  const zoomLevels = panel.querySelectorAll('.zoom-level');
  const fitWidth = get('#fit-width');
  const fitPage = get('#fit-page');
  const scoreViewState = get('#score-view-state');
  const playButton = get('#play-toggle');
  const transportActions = get('.transport-actions');
  const practiceActions = get('#practice-actions');
  const editActions = get('#edit-actions');
  const scrub = get('#scrub');
  const playTime = get('#play-time');
  const rate = get('#play-rate');
  const prep = get('#prep-time');
  const tempoGroup = get('#tempo-group');
  const tempoBpm = get('#tempo-bpm');
  const tempoBeats = get('#tempo-beats');
  const tempoRow = get('#tempo-row');
  const tempoState = get('#tempo-state');
  const tempoKey = `drum-practice.tempo.${song.id}`;
  try {
    const saved = JSON.parse(localStorage.getItem(tempoKey) ?? 'null');
    if (saved) {
      tempoBpm.value = saved.bpm ?? '';
      tempoBeats.value = saved.beats ?? '4';
      tempoRow.value = saved.row ?? '1';
    }
  } catch { /* 저장된 템포가 없거나 읽을 수 없으면 비워 둡니다. */ }
  function readTempo() {
    const bpm = Number(tempoBpm.value);
    return Number.isFinite(bpm) && bpm >= 30 && bpm <= 300
      ? { bpm, beats: Number(tempoBeats.value) || 4, row: Number(tempoRow.value) || 1 } : null;
  }
  function showTempo() {
    const tempo = readTempo();
    tempoState.textContent = tempo
      ? `한 마디 ${(60 / tempo.bpm * tempo.beats).toFixed(2)}초. 마디를 하나 이상 찍은 뒤 [마디 추가]로 악보를 끌어 감싸면 시간이 자동으로 정해집니다.`
      : 'BPM을 입력하면 다음 마디부터 시간이 자동으로 정해집니다. 비워 두면 직접 찍습니다.';
  }
  for (const field of [tempoBpm, tempoBeats, tempoRow]) {
    field.addEventListener('input', () => {
      try {
        localStorage.setItem(tempoKey, JSON.stringify({ bpm: tempoBpm.value, beats: tempoBeats.value, row: tempoRow.value }));
      } catch { /* 저장 공간이 없어도 이번 화면에서는 쓸 수 있습니다. */ }
      showTempo();
      showEditor();
    });
  }
  showTempo();
  const loopPoints = get('#loop-points');
  const loopState = get('#loop-state');
  const loopSelect = get('#loop-select');
  const more = get('#practice-more');
  const moreDialog = get('#more-dialog');
  const moreState = get('#more-state');
  const count = get('#loop-count');
  const mediaState = get('#media-state');
  const clearLoop = get('#clear-loop');
  const pointButtons = panel.querySelectorAll('[data-point]');
  const durationKnown = () => Number.isFinite(video.duration) && video.duration > 0 && !video.error;
  let selected = null;
  let saving = false;
  let drawing = false;
  let zoom = 100;
  let playing = false;
  let estimatedB = false;
  let loopError = '';
  let loopSelection = null;
  let loopWarning = '';
  let editing = false;

  const score = mountScore(scoreRoot, {
    bundle,
    onBarTap(id) {
      if (drawing || saving) return;
      const bar = bars.find((item) => item.id === id);
      if (!bar) return;
      if (editing) {
        selected = bar;
        showBarStatus();
        showEditor();
      } else if (loopSelection) {
        return tapLoopBar(id);
      } else {
        seek(bar.start);
      }
    },
    onBox(pageId, box) {
      if (!drawing || saving) return;
      const tempo = readTempo();
      if (tempo && bars.length) {
        setDrawing(false);
        addByTempo(pageId, box, tempo);
        return;
      }
      selected = {
        id: crypto.randomUUID(), songId: song.id, pageId, ...box,
        start: null, end: null, joinsNext: true,
      };
      setDrawing(false);
      if (!stampStart.disabled) stampStart.focus({ preventScroll: true });
    },
  });

  const player = createPlayer(video, {
    onTime: updateTime,
    onCount: (value) => { count.textContent = `반복 ${value}회`; },
    onError(message) {
      setPlaying(false);
      showStatus(mediaState, message, 'error');
      showEditor();
      updateTime(video.currentTime);
    },
  });

  function setDrawing(value) {
    drawing = value;
    scoreRoot.classList.toggle('score-browsing', !value);
    drawButton.setAttribute('aria-pressed', String(value));
    drawButton.textContent = value ? '추가 취소' : '마디 추가';
    showBarStatus();
    showEditor();
  }

  function setMode(value) {
    if (editing === value || saving) return;
    editing = value;
    practiceMode.setAttribute('aria-pressed', String(!editing));
    editMode.setAttribute('aria-pressed', String(editing));
    practiceActions.hidden = loopState.hidden = editing;
    tempoGroup.hidden = !editing;
    editActions.hidden = status.hidden = !editing;
    loopSelection = null;
    loopWarning = '';
    setDrawing(false);
  }

  function setZoom(value) {
    zoom = value;
    scoreRoot.style.setProperty('--score-zoom', value / 100);
    for (const level of zoomLevels) level.textContent = `${value}%`;
    for (const button of zoomButtons) button.disabled = Number(button.dataset.zoom) < 0 ? value === 100 : value === 250;
  }

  function showScoreView() {
    const fullPage = song.scoreView === 'page';
    scoreRoot.classList.toggle('fit-page', fullPage);
    fitWidth.setAttribute('aria-pressed', String(!fullPage));
    fitPage.setAttribute('aria-pressed', String(fullPage));
    // Keep the selected control focusable while the dialog is open.
    for (const button of [fitWidth, fitPage]) button.setAttribute('aria-disabled', String(saving));
  }

  async function saveScoreView(view) {
    if (saving || view === (song.scoreView === 'page' ? 'page' : 'width')) return;
    saving = true;
    showEditor();
    showStatus(scoreViewState);
    try {
      await repo.saveScoreView(song.id, view);
      song.scoreView = view;
    } catch (error) {
      showStatus(scoreViewState, error.name === 'QuotaExceededError'
        ? quotaMessage : '악보 보기 방식을 저장하지 못했습니다. 다시 시도해 주세요.', 'error');
    } finally {
      saving = false;
      showEditor();
    }
  }

  function selectedEnd() {
    return selected && endOf(bars, bars.indexOf(selected), video.duration);
  }

  function showEditor() {
    const current = editing && !drawing ? selected : null;
    editor.hidden = !current;
    editor.disabled = saving;
    close.disabled = practiceMode.disabled = editMode.disabled = saving;
    drawButton.disabled = saving;
    const rangeLabel = showTransport();
    showScoreView();
    showStep(current, rangeLabel);
    score.select(current, loopSelection?.firstId);
    if (!current) return;

    const index = bars.indexOf(current);
    const end = selectedEnd();
    const ready = durationKnown();
    stampZero.hidden = selected.start === 0 || !(index === 0 || (index < 0 && !bars.some((bar) => bar.start !== null)));
    stampEnd.hidden = index < 0;
    barDetails.hidden = index < 0 || selected.start === null;
    get('#bar-heading').textContent = `${index + 1}번 마디 수정`;
    get('#bar-start').textContent = selected.start == null ? '시작 미지정' : `시작 ${selected.start.toFixed(3)}초`;
    get('#bar-end').textContent = end
      ? `끝 ${end.sec.toFixed(3)}초${end.source === 'estimated' ? ' (추정)' : ''}`
      : '끝 미지정';
    stampStart.disabled = stampZero.disabled = !ready;
    stampEnd.disabled = !ready;
    endBack.disabled = endForward.disabled = saving || !ready || !end;
    startBack.disabled = startForward.disabled = saving || !ready;
    clearEnd.disabled = saving || selected.end == null;
    gap.disabled = saving;
    gap.checked = !selected.joinsNext;
  }

  function showStep(current, rangeLabel) {
    let step = '';
    let message;
    let action;
    if (editing) {
      if (drawing) {
        message = '① 악보에서 한 마디를 손가락으로 끌어 감싸세요.';
      } else if (current?.start === null) {
        step = 'stamp';
        message = '② 음악을 그 마디가 시작하는 곳에 두고 [여기서 시작]을 누르세요. (곡 처음이면 [처음부터 시작])';
      } else if (current) {
        step = 'draw';
        message = `③ 다음 마디도 같은 방법으로 표시하세요. (${bars.indexOf(current) + 1}번 마디 시작 ${current.start.toFixed(3)}초)${readTempo() ? ' 템포가 있어서 [마디 추가] 후 끌어 감싸기만 하면 됩니다.' : ' 더보기에서 템포(BPM)를 입력하면 시간이 자동으로 정해집니다.'}`;
      } else {
        step = 'draw';
        message = '① [마디 추가]를 누르고 악보에서 한 마디를 손가락으로 끌어 감싸세요.';
      }
    } else if (loopSelection) {
      message = loopSelection.firstId ? '끝 마디를 누르세요.' : '시작 마디를 누르세요.';
    } else if (rangeLabel) {
      message = rangeLabel;
      action = playButton;
    } else if (!bars.length) {
      message = '① 마디 편집에서 마디를 표시하세요';
      action = goToEdit;
    } else {
      message = '② [구간 반복]을 누르고, 시작 마디와 끝 마디를 차례로 누르세요. (한 마디만 연습하려면 같은 마디를 두 번 누르세요.)';
      action = loopSelect;
    }

    stepGuide.dataset.step = step;
    if (stepText.textContent !== message) showStatus(stepText, message);
    goToEdit.hidden = action !== goToEdit;
    if (loopSelect.parentElement === stepActions && action !== loopSelect) {
      const focused = document.activeElement === loopSelect;
      practiceActions.insertBefore(loopSelect, clearLoop);
      if (focused) loopSelect.focus({ preventScroll: true });
    }
    if (playButton.parentElement === stepActions && action !== playButton) {
      const focused = document.activeElement === playButton;
      transportActions.prepend(playButton);
      if (focused) playButton.focus({ preventScroll: true });
    }
    if (action && action.parentElement !== stepActions) {
      const focused = document.activeElement === action;
      stepActions.append(action);
      if (focused) action.focus({ preventScroll: true });
    }
  }

  function showBarStatus(message, tone) {
    showStatus(status, message, tone);
    showStatus(barDetailsState, message, tone);
  }

  function updateTime(sec) {
    const duration = durationKnown() ? video.duration : 0;
    scrub.value = sec;
    playTime.textContent = `${sec.toFixed(1)} / ${duration.toFixed(1)}초`;
    const current = duration ? activeBar(bars, sec, duration) : null;
    score.highlight(current);
    if (!editing) score.follow(current);
  }

  function hasLoop() {
    const { a, b } = song.loop;
    return durationKnown() && a !== null && b !== null && a < b && b <= video.duration;
  }

  function showTransport() {
    const { a, b, rate: savedRate, prepSec } = song.loop;
    const ready = durationKnown();
    playButton.disabled = scrub.disabled = !ready;
    scrub.max = ready ? video.duration : 0;
    rate.disabled = prep.disabled = !ready || saving;
    rate.value = savedRate;
    prep.value = prepSec;
    clearLoop.hidden = a === null && b === null;
    clearLoop.disabled = saving;
    const looping = hasLoop();
    loopSelect.hidden = looping && !loopSelection;
    loopSelect.disabled = saving || (!loopSelection && bars.length > 0 && !ready);
    loopSelect.textContent = loopSelection ? '선택 취소' : '구간 반복';
    loopSelect.setAttribute('aria-pressed', String(Boolean(loopSelection)));
    loopPoints.textContent = `A ${a === null ? '미지정' : `${a.toFixed(3)}초`} · B ${b === null ? '미지정' : `${b.toFixed(3)}초${estimatedB ? ' (추정)' : ''}`}`;

    for (const button of pointButtons) {
      const { point, action } = button.dataset;
      button.disabled = !ready || saving || (action !== 'stamp' && song.loop[point] === null);
    }
    const range = looping ? barsForRange(bars, a, b, video.duration) : null;
    let rangeLabel = '';
    if (range) {
      const { first, last } = range;
      const numbers = first === last ? `${first + 1}` : `${first + 1}–${last + 1}`;
      rangeLabel = `반복 중: ${numbers}번 마디`;
    } else if (looping) {
      rangeLabel = `반복 중: ${a.toFixed(1)}–${b.toFixed(1)}초`;
    }
    score.setLoopBars(range ? bars.slice(range.first, range.last + 1) : []);

    const invalid = ready && a !== null && b !== null && !looping;
    const invalidMessage = invalid ? 'A는 B보다 앞에, B는 곡 길이 안에 지정해 주세요.' : '';
    count.hidden = editing || !looping;
    showStatus(loopState, loopError || loopWarning || invalidMessage,
      loopError ? 'error' : loopWarning || invalid ? 'warning' : '');
    showStatus(moreState, loopError || invalidMessage, loopError ? 'error' : invalid ? 'warning' : '');
    return rangeLabel;
  }

  function setPlaying(value) {
    playing = value;
    playButton.textContent = value ? '일시정지' : '재생';
  }

  function seek(sec) {
    if (!durationKnown()) return;
    const { a, b } = song.loop;
    if (playing && (video.paused || (hasLoop() && (sec < a || sec >= b)))) setPlaying(false);
    player.seek(sec);
  }

  async function saveLoop(changes, estimated = estimatedB) {
    if (saving) return false;
    const loop = { ...song.loop, ...changes };
    saving = true;
    loopError = '';
    showEditor();
    try {
      await repo.savePractice(song.id, bars, loop);
      song.loop = loop;
      estimatedB = estimated;
      player.setLoop(loop);
      return true;
    } catch (error) {
      loopError = error.name === 'QuotaExceededError'
        ? quotaMessage : '반복 설정을 저장하지 못했습니다. 다시 시도해 주세요.';
      return false;
    } finally {
      saving = false;
      showEditor();
    }
  }

  async function tapLoopBar(id) {
    loopError = loopWarning = '';
    if (!loopSelection.firstId) {
      loopSelection.firstId = id;
    } else {
      const first = bars.findIndex((bar) => bar.id === loopSelection.firstId);
      const last = bars.findIndex((bar) => bar.id === id);
      if (last < first) {
        loopWarning = '시작 마디부터 뒤쪽으로 끝 마디를 다시 선택하세요.';
      } else {
        const range = rangeFor(bars, loopSelection.firstId, id, video.duration);
        if (!range) {
          loopWarning = '끝 시각을 정할 수 없습니다. 마디 편집에서 끝을 찍으세요.';
        } else if (await saveLoop(range, endOf(bars, last, video.duration).source === 'estimated')) {
          loopSelection = null;
          if (!playing) seek(range.a);
        }
      }
    }
    showEditor();
  }

  async function addByTempo(pageId, box, tempo) {
    const parts = splitBox(box, tempo.row);
    const starts = tempoStarts(bars.at(-1).start, tempo.bpm, tempo.beats, parts.length, video.duration);
    if (!starts.length) {
      showBarStatus('곡 끝을 넘어서 마디를 더 추가할 수 없습니다.', 'warning');
      return;
    }
    const added = starts.map((start, i) => ({
      id: crypto.randomUUID(), songId: song.id, pageId, ...parts[i], start, end: null, joinsNext: true,
    }));
    saving = true;
    showEditor();
    showBarStatus('마디를 저장하는 중입니다.');
    try {
      await repo.savePractice(song.id, [...bars, ...added], song.loop);
      bars.push(...added);
      selected = added.at(-1);
      score.renderBars();
      updateTime(video.currentTime);
      showBarStatus(added.length < parts.length
        ? `곡 끝까지 ${added.length}개만 추가했습니다. (템포 ${tempo.bpm})`
        : `${added.length}개 마디를 템포 ${tempo.bpm}으로 추가했습니다. 어긋나면 [마디 수정]에서 0.1초씩 조정하세요.`);
    } catch (error) {
      showBarStatus(error.name === 'QuotaExceededError'
        ? quotaMessage : '마디를 저장하지 못했습니다. 다시 시도해 주세요.', 'error');
    } finally {
      saving = false;
      showEditor();
    }
  }

  async function saveBar(changes) {
    if (!selected || saving) return;
    const bar = { ...selected, ...changes };
    if (bar.start == null) {
      selected = bar;
      showEditor();
      return;
    }

    const index = bars.indexOf(selected);
    const slot = index < 0 ? bars.length : index;
    const previous = bars[slot - 1];
    const next = bars[slot + 1];
    if ((previous && bar.start <= previous.start) || (next && bar.start >= next.start)) {
      showBarStatus('마디 시작 시각은 앞뒤 마디와 겹치지 않도록 순서대로 찍어 주세요.', 'warning');
      return;
    }
    if (bar.start >= video.duration || (bar.end != null && bar.end <= bar.start)) {
      showBarStatus('마디 시작은 곡 끝보다 앞서야 하고, 마디 끝은 시작보다 뒤여야 합니다.', 'warning');
      return;
    }

    const updated = [...bars];
    updated[slot] = bar;
    saving = true;
    showEditor();
    showBarStatus('마디를 저장하는 중입니다.');
    try {
      await repo.savePractice(song.id, updated, song.loop);
      bars[slot] = selected = bar;
      if (index < 0) score.renderBars();
      updateTime(video.currentTime);
      showBarStatus('마디를 저장했습니다.');
    } catch (error) {
      showBarStatus(error.name === 'QuotaExceededError'
        ? quotaMessage : '마디를 저장하지 못했습니다. 다시 시도해 주세요.', 'error');
    } finally {
      saving = false;
      showEditor();
    }
  }

  function visibilityChanged() {
    if (document.hidden) setPlaying(false);
  }

  get('#practice-heading').textContent = song.title;
  close.addEventListener('click', () => {
    player.destroy();
    document.removeEventListener('visibilitychange', visibilityChanged);
    score.destroy();
    panel.remove();
    library.hidden = false;
    barCounts.set(song.id, bars.length);
    songButton.lastElementChild.textContent = `마디 ${bars.length}개`;
    songButton.focus();
  });
  practiceMode.addEventListener('click', () => setMode(false));
  editMode.addEventListener('click', () => setMode(true));
  goToEdit.addEventListener('click', () => {
    setMode(true);
    drawButton.focus({ preventScroll: true });
  });
  fitWidth.addEventListener('click', () => saveScoreView('width'));
  fitPage.addEventListener('click', () => saveScoreView('page'));
  for (const button of zoomButtons) {
    button.addEventListener('click', () => setZoom(zoom + Number(button.dataset.zoom)));
  }
  more.addEventListener('click', () => moreDialog.showModal());
  get('#close-more').addEventListener('click', () => moreDialog.close());
  barDetails.addEventListener('click', () => {
    showBarStatus();
    barDialog.showModal();
  });
  get('#close-bar-details').addEventListener('click', () => barDialog.close());
  drawButton.addEventListener('click', () => setDrawing(!drawing));
  stampStart.addEventListener('click', () => saveBar({ start: nudge(video.currentTime, 0, video.duration) }));
  stampZero.addEventListener('click', () => {
    seek(0);
    return saveBar({ start: 0 });
  });
  stampEnd.addEventListener('click', () => saveBar({ end: nudge(video.currentTime, 0, video.duration) }));
  startBack.addEventListener('click', () => saveBar({ start: nudge(selected.start, -1, video.duration) }));
  startForward.addEventListener('click', () => saveBar({ start: nudge(selected.start, 1, video.duration) }));
  endBack.addEventListener('click', () => saveBar({ end: nudge(selectedEnd().sec, -1, video.duration) }));
  endForward.addEventListener('click', () => saveBar({ end: nudge(selectedEnd().sec, 1, video.duration) }));
  clearEnd.addEventListener('click', () => saveBar({ end: null }));
  gap.addEventListener('change', () => saveBar({ joinsNext: !gap.checked }));
  playButton.addEventListener('click', () => {
    setPlaying(!playing);
    if (playing) {
      showStatus(mediaState);
      void player.play();
    } else player.pause();
  });
  scrub.addEventListener('input', () => seek(scrub.valueAsNumber));
  rate.addEventListener('change', () => saveLoop({ rate: Number(rate.value) }));
  prep.addEventListener('change', () => saveLoop({ prepSec: Number(prep.value) }));
  loopSelect.addEventListener('click', () => {
    if (!bars.length) {
      stepText.className = 'warning';
      goToEdit.focus({ preventScroll: true });
      return;
    }
    loopSelection = loopSelection ? null : { firstId: null };
    loopError = loopWarning = '';
    showEditor();
  });
  clearLoop.addEventListener('click', async () => {
    const focused = document.activeElement === clearLoop;
    const saved = await saveLoop({ a: null, b: null }, false);
    if (focused && (document.activeElement === document.body || document.activeElement === clearLoop)) {
      const next = saved ? (loopSelect.disabled ? more : loopSelect) : clearLoop;
      next.focus();
    }
  });
  for (const button of pointButtons) {
    button.addEventListener('click', async () => {
      const { point, action } = button.dataset;
      const stamp = action === 'stamp';
      const sec = stamp ? video.currentTime : song.loop[point];
      const steps = stamp ? 0 : action === 'back' ? -1 : 1;
      const saved = await saveLoop({ [point]: nudge(sec, steps, video.duration) }, point === 'a' && estimatedB);
      if (saved && loopSelection) {
        loopSelection = null;
        loopWarning = '';
        showEditor();
      }
    });
  }
  document.addEventListener('visibilitychange', visibilityChanged);
  video.addEventListener('ended', () => {
    if (video.ended && !hasLoop()) setPlaying(false);
  });
  video.addEventListener('durationchange', () => {
    showEditor();
    updateTime(video.currentTime);
  });

  const media = assets.find(({ id }) => id === song.mediaId);
  if (![...rate.options].some((option) => Number(option.value) === song.loop.rate)) {
    rate.add(new Option(`${song.loop.rate * 100}%`, song.loop.rate));
  }
  if (media.mime.startsWith('audio/')) {
    video.hidden = true;
  }
  player.load(media.blob.slice(0, media.blob.size, media.mime));
  player.setLoop(song.loop);
  showEditor();
  setZoom(100);
  library.hidden = registration.hidden = true;
  main.append(panel);
  close.focus();
}

pageInput.addEventListener('change', () => {
  if (fields.disabled) return;
  const files = [...pageInput.files];
  pageInput.value = '';
  if (files.some((file) => !file.size || !fileType(file, imageTypes))) {
    showStatus(registrationState, '악보는 비어 있지 않은 PNG 또는 JPG 파일을 선택해 주세요.', 'error');
    return;
  }
  pages.push(...files);
  renderPages(pages.length - files.length);
  showStatus(registrationState);
});

mediaInput.addEventListener('change', () => {
  const file = mediaInput.files[0];
  if (!file) return;
  abortYoutube();
  setMedia(file);
  showStatus(youtubeState);
  showStatus(registrationState);
});

takePage.addEventListener('click', () => capturePage.click());
capturePage.addEventListener('change', () => {
  const file = capturePage.files[0];
  capturePage.value = '';
  if (file) return scanPage(file, null, takePage);
});

let repo;
let songs;
try {
  repo = await openRepo();
  songs = await repo.list();
  if (songs.length) {
    const counts = await repo.countBars(songs.map(({ id }) => id));
    songs.forEach(({ id }, index) => barCounts.set(id, counts[index]));
  }
  renderSongs(songs);
  fields.disabled = backupFields.disabled = openRegistration.disabled = openBackup.disabled = false;
} catch (error) {
  showStatus(libraryState, error.name === 'QuotaExceededError'
    ? quotaMessage : '이 기기에서 곡 저장소를 열 수 없습니다.', 'error');
}

let backupFile;
prepareBackup.addEventListener('click', async () => {
  setBackupBusy(true);
  shareBackup.hidden = true;
  backupFile = null;
  showStatus(backupState, '전체 백업을 준비하는 중입니다.');
  try {
    const bundles = [];
    for (const { id } of await repo.list()) bundles.push(await repo.load(id));
    const blob = pack(bundles);
    backupFile = new File([blob], '드럼-연습-백업.drum', { type: blob.type });
    shareBackup.hidden = false;
    showStatus(backupState, `곡 ${bundles.length}개의 백업을 준비했습니다.`);
  } catch {
    showStatus(backupState, '백업을 준비하지 못했습니다. 다시 시도해 주세요.', 'error');
  } finally {
    setBackupBusy(false);
  }
});

shareBackup.addEventListener('click', async () => {
  if (!backupFile) return;
  setBackupBusy(true);
  try {
    const data = { files: [backupFile] };
    try {
      if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
        await navigator.share(data);
        showStatus(backupState, '백업 파일 공유를 완료했습니다.');
        return;
      }
    } catch (error) {
      if (error.name === 'AbortError') return;
    }

    const link = document.createElement('a');
    const url = URL.createObjectURL(backupFile);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    link.href = url;
    link.download = backupFile.name;
    link.hidden = true;
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
    showStatus(backupState, '백업 파일 다운로드를 시작했습니다.');
  } catch {
    showStatus(backupState, '백업 파일을 다운로드하지 못했습니다. 다시 시도해 주세요.', 'error');
  } finally {
    setBackupBusy(false);
  }
});

restoreFile.addEventListener('change', async () => {
  const file = restoreFile.files[0];
  restoreFile.value = '';
  if (!file) return;

  setBackupBusy(true);
  showStatus(backupState, '백업 파일을 확인하는 중입니다.');
  let bundles;
  try {
    bundles = rekey(await unpack(file), () => crypto.randomUUID());
    await repo.addAll(bundles);
    for (const { song, bars } of bundles) {
      songs.push(song);
      barCounts.set(song.id, bars.length);
    }
    renderSongs(songs);
    showStatus(backupState, `곡 ${bundles.length}개를 내 곡에 추가했습니다.`);
  } catch (error) {
    const message = !bundles ? '백업 파일이 손상되었거나 지원하지 않는 형식입니다.'
      : error.name === 'QuotaExceededError' ? quotaMessage : '백업을 복원하지 못했습니다. 다시 시도해 주세요.';
    showStatus(backupState, message, 'error');
  } finally {
    setBackupBusy(false);
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (fields.disabled || youtubeRequest) return;
  const title = titleInput.value.trim();
  if (!title) {
    showStatus(registrationState, '곡명을 입력해 주세요.', 'error');
    titleInput.focus();
    return;
  }
  if (pages.length === 0) {
    showStatus(registrationState, '악보를 한 장 이상 선택해 주세요.', 'error');
    pageInput.focus();
    return;
  }
  const file = mediaFile;
  const mime = file && fileType(file, mediaTypes);
  if (!file?.size || !mime) {
    showStatus(registrationState, '미디어는 비어 있지 않은 MP3 또는 MP4 파일을 선택해 주세요.', 'error');
    mediaInput.focus();
    return;
  }

  fields.disabled = closeRegistration.disabled = true;
  showStatus(registrationState, '곡을 저장하는 중입니다.');
  try {
    const pageAssets = pages.map((page) => makeAsset(page, fileType(page, imageTypes)));
    const media = makeAsset(file, mime);
    const song = {
      id: crypto.randomUUID(), title, pageIds: pageAssets.map(({ id }) => id), mediaId: media.id,
      loop: { a: null, b: null, rate: 1, prepSec: 0 },
    };
    await repo.addAll([{ song, assets: [...pageAssets, media], bars: [] }]);
    songs.push(song);
    renderSongs(songs);
    form.reset();
    setMedia();
    connectionSettings.open = false;
    pages.length = 0;
    renderPages();
    showStatus(registrationState);
    registration.hidden = true;
    library.hidden = false;
    libraryState.hidden = false;
    showStatus(libraryState, '곡을 저장했습니다.');
    songList.lastElementChild.firstElementChild.focus();
  } catch (error) {
    showStatus(registrationState, error.name === 'QuotaExceededError'
      ? quotaMessage
      : '곡을 저장할 수 없습니다. 다시 시도해 주세요.', 'error');
  } finally {
    fields.disabled = closeRegistration.disabled = false;
  }
});
