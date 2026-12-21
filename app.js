import { pack, rekey, unpack } from './backup.js';
import { openRepo } from './db.js';
import { createPlayer } from './player.js';
import { editScan } from './scan-ui.js';
import { mountScore } from './score.js';
import { activeBar, endOf, nudge, rangeFor } from './timing.js';

const form = document.querySelector('#registration');
const fields = document.querySelector('#registration-fields');
const titleInput = document.querySelector('#title');
const pageInput = document.querySelector('#pages');
const takePage = document.querySelector('#take-page');
const capturePage = document.querySelector('#capture-page');
const scanDialog = document.querySelector('#scan-dialog');
const mediaInput = document.querySelector('#media');
const pageList = document.querySelector('#page-list');
const songList = document.querySelector('#song-list');
const libraryState = document.querySelector('#library-state');
const backupFields = document.querySelector('#backup-fields');
const prepareBackup = document.querySelector('#prepare-backup');
const shareBackup = document.querySelector('#share-backup');
const restoreFile = document.querySelector('#restore-file');
const backupState = document.querySelector('#backup-state');
const registrationState = document.querySelector('#registration-state');
const main = document.querySelector('main');
const library = songList.closest('section');
const registration = form.closest('section');

const serviceWorker = globalThis.navigator?.serviceWorker;
if (serviceWorker) {
  serviceWorker.register('./sw.js').catch(() => {
    document.querySelector('#offline-state').textContent =
      '오프라인 준비를 시작하지 못했습니다. 인터넷에 연결한 뒤 앱을 다시 열어 주세요.';
  });
}

if (globalThis.matchMedia?.('(display-mode: standalone)').matches || globalThis.navigator?.standalone) {
  document.querySelector('#install-hint').hidden = true;
  Promise.resolve()
    .then(() => navigator.storage?.persist?.())
    .catch(() => false)
    .then((persistent) => {
      if (!persistent) {
        document.querySelector('#storage-state').textContent =
          '영구 저장을 사용할 수 없습니다. 곡과 연습 기록을 지키려면 전체 백업을 저장해 주세요.';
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

function renderPages() {
  pageList.replaceChildren();
  pageList.hidden = pages.length === 0;
  for (const [index, file] of pages.entries()) {
    const row = document.createElement('li');
    const name = document.createElement('span');
    const actions = document.createElement('div');
    row.className = 'page-row';
    actions.className = 'page-actions';
    name.textContent = file.name;

    const controls = [['위로', -1], ['아래로', 1], ['삭제', 0]];
    for (const [actionIndex, [label, offset]] of controls.entries()) {
      const button = document.createElement('button');
      const target = index + offset;
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-label', `${label} (${file.name}, ${index + 1}번째 악보)`);
      button.disabled = target < 0 || target >= pages.length;
      button.addEventListener('click', () => {
        pages.splice(index, 1);
        if (offset !== 0) pages.splice(target, 0, file);
        renderPages();
        const nextRow = pageList.children[Math.min(target, pages.length - 1)];
        const nextAction = nextRow?.querySelectorAll('button')[actionIndex];
        const fallback = nextRow?.querySelector('button:not(:disabled)') ?? pageInput;
        (nextAction && !nextAction.disabled ? nextAction : fallback).focus();
      });
      actions.append(button);
    }
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = '보정';
    edit.setAttribute('aria-label', `보정 (${file.name}, ${index + 1}번째 악보)`);
    edit.addEventListener('click', () => scanPage(file, index, edit));
    actions.append(edit);
    row.append(name, actions);
    pageList.append(row);
  }
}

async function scanPage(file, index, trigger) {
  if (fields.disabled) return;
  fields.disabled = true;
  registrationState.textContent = '';
  try {
    const result = await editScan(file, { root: scanDialog, allowRetake: index === null });
    if (result.action === 'use') {
      if (index === null) pages.push(result.file);
      else pages[index] = result.file;
      renderPages();
      if (index !== null) trigger = pageList.children[index].querySelector('button:last-child');
      registrationState.textContent = index === null ? '촬영한 악보를 추가했습니다.' : '보정한 악보로 바꿨습니다.';
    } else if (result.action === 'error') {
      registrationState.textContent = result.message;
    }
  } catch {
    registrationState.textContent = '악보 보정을 열 수 없습니다. 다시 시도해 주세요.';
  } finally {
    fields.disabled = false;
    trigger?.focus();
  }
}

function renderSongs(songs) {
  songList.replaceChildren();
  songList.hidden = songs.length === 0;
  libraryState.hidden = songs.length !== 0;
  libraryState.textContent = '등록한 곡이 없습니다.';
  for (const song of songs) {
    const row = document.createElement('li');
    const title = document.createElement('button');
    const count = document.createElement('span');
    title.type = 'button';
    title.textContent = song.title;
    title.addEventListener('click', () => openSong(song.id, title));
    count.textContent = `악보 ${song.pageIds.length}장`;
    row.append(title, count);
    songList.append(row);
  }
}

let openingSong = false;
async function openSong(songId, button) {
  if (openingSong) return;
  openingSong = true;
  button.disabled = true;
  libraryState.hidden = false;
  libraryState.textContent = '악보를 불러오는 중입니다.';
  try {
    const bundle = await repo.load(songId);
    showPractice(bundle, button);
    libraryState.hidden = true;
  } catch {
    libraryState.textContent = '곡을 열 수 없습니다. 다시 시도해 주세요.';
  } finally {
    openingSong = false;
    button.disabled = false;
  }
}

function showPractice(bundle, songButton) {
  const { song, assets, bars } = bundle;
  const panel = document.createElement('section');
  panel.id = 'practice';
  panel.setAttribute('aria-labelledby', 'practice-heading');
  panel.innerHTML = `
    <div class="practice-actions">
      <button type="button" id="back-to-songs">곡 목록</button>
      <h2 id="practice-heading"></h2>
    </div>
    <video playsinline preload="metadata" aria-label="곡 재생"></video>
    <p id="media-state" role="status"></p>
    <div class="practice-actions" role="group" aria-label="악보 조작">
      <button type="button" id="zoom-out" aria-label="악보 축소">−</button>
      <output id="zoom-level"></output>
      <button type="button" id="zoom-in" aria-label="악보 확대">+</button>
      <button type="button" id="draw-bar" aria-pressed="false">마디 영역 그리기</button>
    </div>
    <p id="draw-hint" hidden>악보에서 마디의 한 모서리부터 반대쪽 모서리까지 드래그하세요.</p>
    <fieldset id="bar-editor" hidden>
      <legend></legend>
      <div class="practice-actions">
        <span id="bar-start"></span>
        <button type="button" id="stamp-start">지금 시작 찍기</button>
        <button type="button" id="start-back" aria-label="시작 시각 0.1초 줄이기">−0.1초</button>
        <button type="button" id="start-forward" aria-label="시작 시각 0.1초 늘리기">+0.1초</button>
      </div>
      <div class="practice-actions">
        <span id="bar-end"></span>
        <button type="button" id="stamp-end">끝 찍기</button>
        <button type="button" id="end-back" aria-label="끝 시각 0.1초 줄이기">−0.1초</button>
        <button type="button" id="end-forward" aria-label="끝 시각 0.1초 늘리기">+0.1초</button>
        <button type="button" id="clear-end">끝 지우기</button>
      </div>
      <label class="bar-join"><input type="checkbox" id="bar-gap"> 다음 마디와 이어지지 않음</label>
    </fieldset>
    <p id="practice-state" role="status"></p>
    <div class="score-scroll" tabindex="0" aria-label="악보">
      <div class="score-browsing"></div>
    </div>`;
  panel.append(document.querySelector('#practice-transport').content.cloneNode(true));

  const get = (selector) => panel.querySelector(selector);
  const close = get('#back-to-songs');
  const video = get('video');
  const scoreRoot = get('.score-browsing');
  const drawButton = get('#draw-bar');
  const drawHint = get('#draw-hint');
  const editor = get('#bar-editor');
  const status = get('#practice-state');
  const gap = get('#bar-gap');
  const stampStart = get('#stamp-start');
  const stampEnd = get('#stamp-end');
  const startBack = get('#start-back');
  const startForward = get('#start-forward');
  const endBack = get('#end-back');
  const endForward = get('#end-forward');
  const clearEnd = get('#clear-end');
  const zoomIn = get('#zoom-in');
  const zoomOut = get('#zoom-out');
  const playButton = get('#play-toggle');
  const scrub = get('#scrub');
  const playTime = get('#play-time');
  const rate = get('#play-rate');
  const prep = get('#prep-time');
  const loopPoints = get('#loop-points');
  const loopState = get('#loop-state');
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

  const score = mountScore(scoreRoot, {
    bundle,
    onBarTap(id) {
      if (drawing || saving) return;
      selected = bars.find((bar) => bar.id === id);
      seek(selected.start);
      status.textContent = '';
      showEditor();
    },
    onBox(pageId, box) {
      if (!drawing || saving) return;
      selected = {
        id: crypto.randomUUID(), songId: song.id, pageId, ...box,
        start: null, end: null, joinsNext: true,
      };
      setDrawing(false);
      status.textContent = '곡을 재생하거나 탐색한 뒤 마디 시작을 찍으세요.';
      showEditor();
      if (!stampStart.disabled) stampStart.focus();
    },
  });

  const player = createPlayer(video, {
    onTime: updateTime,
    onCount: (value) => { count.textContent = `반복 ${value}회`; },
    onError(message) {
      setPlaying(false);
      mediaState.textContent = message;
      showEditor();
      updateTime(video.currentTime);
    },
  });

  function setDrawing(value) {
    drawing = value;
    scoreRoot.classList.toggle('score-browsing', !value);
    drawButton.setAttribute('aria-pressed', String(value));
    drawButton.textContent = value ? '영역 그리기 취소' : '마디 영역 그리기';
    drawHint.hidden = !value;
  }

  function setZoom(value) {
    zoom = value;
    scoreRoot.style.width = `${value}%`;
    get('#zoom-level').textContent = `${value}%`;
    zoomOut.disabled = value === 100;
    zoomIn.disabled = value === 250;
  }

  function selectedEnd() {
    return selected && endOf(bars, bars.indexOf(selected), video.duration);
  }

  function showEditor() {
    editor.hidden = !selected;
    editor.disabled = saving;
    close.disabled = saving;
    drawButton.disabled = saving;
    showTransport();
    if (!selected) return;

    const index = bars.indexOf(selected);
    const end = selectedEnd();
    const ready = durationKnown();
    get('legend').textContent = index < 0 ? '새 마디' : `${index + 1}번 마디`;
    get('#bar-start').textContent = `시작 ${selected.start == null ? '미지정' : `${selected.start.toFixed(3)}초`}`;
    get('#bar-end').textContent = end
      ? `끝 ${end.sec.toFixed(3)}초${end.source === 'estimated' ? ' (추정)' : ''}`
      : '끝 미지정';
    stampStart.disabled = !ready;
    startBack.disabled = startForward.disabled = stampEnd.disabled = !ready || index < 0;
    endBack.disabled = endForward.disabled = !ready || !end;
    clearEnd.disabled = selected.end == null;
    gap.checked = !selected.joinsNext;
  }

  function updateTime(sec) {
    const duration = durationKnown() ? video.duration : 0;
    scrub.value = sec;
    playTime.textContent = `${sec.toFixed(1)} / ${duration.toFixed(1)}초`;
    score.highlight(duration ? activeBar(bars, sec, duration) : null);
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
    clearLoop.disabled = saving || (a === null && b === null);
    loopPoints.textContent = `A ${a === null ? '미지정' : `${a.toFixed(3)}초`} · B ${b === null ? '미지정' : `${b.toFixed(3)}초${estimatedB ? ' (추정)' : ''}`}`;

    const end = selectedEnd();
    for (const button of pointButtons) {
      const { point, action } = button.dataset;
      const available = action === 'stamp' || (action === 'bar'
        ? (point === 'a' ? selected?.start != null : Boolean(end))
        : song.loop[point] !== null);
      button.disabled = !ready || saving || !available;
      if (point === 'b' && action === 'bar') {
        button.textContent = end?.source === 'estimated' ? '선택 마디 끝 (추정)' : '선택 마디 끝';
      }
    }
    const invalid = ready && a !== null && b !== null && !hasLoop();
    loopState.textContent = loopError || (invalid ? 'A는 B보다 앞에, B는 곡 길이 안에 지정해 주세요.' : '');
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
    if (saving) return;
    const loop = { ...song.loop, ...changes };
    saving = true;
    loopError = '';
    showEditor();
    try {
      await repo.savePractice(song.id, bars, loop);
      song.loop = loop;
      estimatedB = estimated;
      player.setLoop(loop);
    } catch (error) {
      loopError = error.name === 'QuotaExceededError'
        ? quotaMessage : '반복 설정을 저장하지 못했습니다. 다시 시도해 주세요.';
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
      status.textContent = '마디 시작 시각은 앞뒤 마디와 겹치지 않도록 순서대로 찍어 주세요.';
      return;
    }
    if (bar.start >= video.duration || (bar.end != null && bar.end <= bar.start)) {
      status.textContent = '마디 시작은 곡 끝보다 앞서야 하고, 마디 끝은 시작보다 뒤여야 합니다.';
      return;
    }

    const updated = [...bars];
    updated[slot] = bar;
    saving = true;
    showEditor();
    status.textContent = '마디를 저장하는 중입니다.';
    try {
      await repo.savePractice(song.id, updated, song.loop);
      bars[slot] = selected = bar;
      if (index < 0) score.renderBars();
      updateTime(video.currentTime);
      status.textContent = '마디를 저장했습니다.';
    } catch (error) {
      status.textContent = error.name === 'QuotaExceededError'
        ? quotaMessage : '마디를 저장하지 못했습니다. 다시 시도해 주세요.';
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
    library.hidden = registration.hidden = false;
    songButton.focus();
  });
  zoomIn.addEventListener('click', () => setZoom(zoom + 25));
  zoomOut.addEventListener('click', () => setZoom(zoom - 25));
  drawButton.addEventListener('click', () => setDrawing(!drawing));
  stampStart.addEventListener('click', () => saveBar({ start: nudge(video.currentTime, 0, video.duration) }));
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
      mediaState.textContent = '';
      void player.play();
    } else player.pause();
  });
  scrub.addEventListener('input', () => seek(scrub.valueAsNumber));
  rate.addEventListener('change', () => saveLoop({ rate: Number(rate.value) }));
  prep.addEventListener('change', () => saveLoop({ prepSec: Number(prep.value) }));
  clearLoop.addEventListener('click', () => saveLoop({ a: null, b: null }, false));
  for (const button of pointButtons) {
    button.addEventListener('click', () => {
      const { point, action } = button.dataset;
      let sec = video.currentTime;
      let steps = 0;
      let estimated = false;
      if (action === 'bar') {
        if (point === 'a') sec = selected.start;
        else {
          const range = rangeFor(bars, selected.id, selected.id, video.duration);
          if (!range) return;
          sec = range.b;
          estimated = selectedEnd().source === 'estimated';
        }
      } else if (action !== 'stamp') {
        sec = song.loop[point];
        steps = action === 'back' ? -1 : 1;
      }
      void saveLoop({ [point]: nudge(sec, steps, video.duration) }, point === 'b' ? estimated : estimatedB);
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
  video.classList.toggle('audio-media', media.mime.startsWith('audio/'));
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
    registrationState.textContent = '악보는 비어 있지 않은 PNG 또는 JPG 파일을 선택해 주세요.';
    return;
  }
  pages.push(...files);
  renderPages();
  registrationState.textContent = '';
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
  renderSongs(songs);
  fields.disabled = backupFields.disabled = false;
} catch (error) {
  libraryState.textContent = error.name === 'QuotaExceededError'
    ? quotaMessage : '이 기기에서 곡 저장소를 열 수 없습니다.';
}

let backupFile;
prepareBackup.addEventListener('click', async () => {
  backupFields.disabled = shareBackup.hidden = true;
  backupFile = null;
  backupState.textContent = '전체 백업을 준비하는 중입니다.';
  try {
    const bundles = [];
    for (const { id } of await repo.list()) bundles.push(await repo.load(id));
    const blob = pack(bundles);
    backupFile = new File([blob], '드럼-연습-백업.drum', { type: blob.type });
    shareBackup.hidden = false;
    backupState.textContent = `곡 ${bundles.length}개의 백업을 준비했습니다.`;
  } catch {
    backupState.textContent = '백업을 준비하지 못했습니다. 다시 시도해 주세요.';
  } finally {
    backupFields.disabled = false;
  }
});

shareBackup.addEventListener('click', async () => {
  if (!backupFile) return;
  backupFields.disabled = true;
  try {
    const data = { files: [backupFile] };
    try {
      if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
        await navigator.share(data);
        backupState.textContent = '백업 파일 공유를 완료했습니다.';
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
    backupState.textContent = '백업 파일 다운로드를 시작했습니다.';
  } catch {
    backupState.textContent = '백업 파일을 다운로드하지 못했습니다. 다시 시도해 주세요.';
  } finally {
    backupFields.disabled = false;
  }
});

restoreFile.addEventListener('change', async () => {
  const file = restoreFile.files[0];
  restoreFile.value = '';
  if (!file) return;

  backupFields.disabled = true;
  backupState.textContent = '백업 파일을 확인하는 중입니다.';
  let bundles;
  try {
    bundles = rekey(await unpack(file), () => crypto.randomUUID());
    await repo.addAll(bundles);
    for (const { song } of bundles) songs.push(song);
    renderSongs(songs);
    backupState.textContent = `곡 ${bundles.length}개를 내 곡에 추가했습니다.`;
  } catch (error) {
    if (!bundles) backupState.textContent = '백업 파일이 손상되었거나 지원하지 않는 형식입니다.';
    else if (error.name === 'QuotaExceededError') backupState.textContent = quotaMessage;
    else backupState.textContent = '백업을 복원하지 못했습니다. 다시 시도해 주세요.';
  } finally {
    backupFields.disabled = false;
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (fields.disabled) return;
  const title = titleInput.value.trim();
  if (!title) {
    registrationState.textContent = '곡명을 입력해 주세요.';
    titleInput.focus();
    return;
  }
  if (pages.length === 0) {
    registrationState.textContent = '악보를 한 장 이상 선택해 주세요.';
    pageInput.focus();
    return;
  }
  const file = mediaInput.files[0];
  const mime = file && fileType(file, mediaTypes);
  if (!file?.size || !mime) {
    registrationState.textContent = '미디어는 비어 있지 않은 MP3 또는 MP4 파일을 선택해 주세요.';
    mediaInput.focus();
    return;
  }

  fields.disabled = true;
  registrationState.textContent = '곡을 저장하는 중입니다.';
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
    pages.length = 0;
    renderPages();
    registrationState.textContent = '곡을 저장했습니다.';
  } catch (error) {
    registrationState.textContent = error.name === 'QuotaExceededError'
      ? quotaMessage
      : '곡을 저장할 수 없습니다. 다시 시도해 주세요.';
  } finally {
    fields.disabled = false;
  }
});
