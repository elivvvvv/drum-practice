import { openRepo } from './db.js';

const form = document.querySelector('#registration');
const fields = document.querySelector('#registration-fields');
const titleInput = document.querySelector('#title');
const pageInput = document.querySelector('#pages');
const mediaInput = document.querySelector('#media');
const pageList = document.querySelector('#page-list');
const songList = document.querySelector('#song-list');
const libraryState = document.querySelector('#library-state');
const registrationState = document.querySelector('#registration-state');

const pages = [];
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
    row.append(name, actions);
    pageList.append(row);
  }
}

function renderSongs(songs) {
  songList.replaceChildren();
  songList.hidden = songs.length === 0;
  libraryState.hidden = songs.length !== 0;
  libraryState.textContent = '등록한 곡이 없습니다.';
  for (const song of songs) {
    const row = document.createElement('li');
    const title = document.createElement('strong');
    const count = document.createElement('span');
    title.textContent = song.title;
    count.textContent = `악보 ${song.pageIds.length}장`;
    row.append(title, count);
    songList.append(row);
  }
}

pageInput.addEventListener('change', () => {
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

let repo;
let songs;
try {
  repo = await openRepo();
  songs = await repo.list();
  renderSongs(songs);
  fields.disabled = false;
} catch {
  libraryState.textContent = '이 기기에서 곡 저장소를 열 수 없습니다.';
}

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
      ? '이 기기의 저장 공간이 부족합니다.'
      : '곡을 저장할 수 없습니다. 다시 시도해 주세요.';
  } finally {
    fields.disabled = false;
  }
});
