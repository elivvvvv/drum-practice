import { chartLoopForPages, chartPageId, validSheetMark } from './chart.js';
import { barTicks, HANDS, INSTRUMENTS, METERS } from './drill.js';
import { validateNotes } from './ink.js';
import { KINDS } from './repeats.js';
import { barForPoint, barPoint } from './timing.js';

function isId(value) {
  return typeof value === 'string' && value.length > 0;
}

function isTime(value) {
  return Number.isFinite(value) && value >= 0;
}

function isBox({ x, y, w, h }) {
  // 한 줄을 나눈 마디는 소수 오차로 1을 아주 조금 넘을 수 있다.
  return [x, y, w, h].every(isTime) && w > 0 && h > 0 && x + w <= 1 + 1e-9 && y + h <= 1 + 1e-9;
}

function isLineCount(count) {
  return Number.isInteger(count) && count >= 1 && count <= 64;
}

const sourceIdsOf = (song) => song.printed?.sourceIds ?? [];
const assetIdsOf = (song) => [...song.pageIds, ...song.mediaId == null ? [] : [song.mediaId], ...sourceIdsOf(song)];

export class MissingSourceError extends Error {}

export function requireSourcePhotos(bundle) {
  const { song, assets } = bundle ?? {};
  const ids = song?.printed?.sourceIds;
  if (Array.isArray(ids) && Array.isArray(assets) && ids.some((id) => !assets.some((asset) => asset?.id === id))) {
    throw new MissingSourceError(`「${song.title}」 곡의 원본 사진 파일이 없습니다.`);
  }
}

function validatePrinted(song, assets, missingSources) {
  if (song.printed == null) return;
  const { sourceIds, pages, meter, bpm, beats } = song.printed;
  const valid = METERS.includes(meter) && (bpm === null || (bpm >= 30 && bpm <= 300)) &&
    Number.isInteger(beats) && beats >= 1 && beats <= 16 &&
    Array.isArray(sourceIds) && sourceIds.length === song.pageIds.length && sourceIds.length <= 12 &&
    new Set(assetIdsOf(song)).size === assetIdsOf(song).length &&
    sourceIds.every((id) => isId(id) && (missingSources.has(id) || ['image/png', 'image/jpeg'].includes(assets.get(id)?.mime))) &&
    Array.isArray(pages) && pages.length === sourceIds.length && pages.every((rows) =>
      Array.isArray(rows) && rows.length > 0 && rows.every((row) => row && row.crop && isBox(row.crop) &&
        Array.isArray(row.bars) && row.bars.length > 0 && row.bars.every((bar, i) =>
          bar && bar.src === i && isLineCount(bar.span) && ['', 'rest', 'same'].includes(bar.symbol) &&
          (bar.volta === undefined || ['1', '2', '3'].includes(bar.volta)) &&
          (bar.issue === undefined || typeof bar.issue === 'string') &&
          (bar.marks === undefined || (Array.isArray(bar.marks) && Array.from(bar.marks).every((mark) =>
            validSheetMark(mark, barTicks(meter), i, row.bars.length)))) &&
          Array.isArray(bar.signs) && bar.signs.every((mark) => mark && KINDS.includes(mark.kind) &&
            (mark.times === undefined || (Number.isInteger(mark.times) && mark.times >= 2 && mark.times <= 8))) &&
          Array.isArray(bar.notes) && bar.notes.every((note, j) => note &&
            Number.isInteger(note.tick) && note.tick >= 0 && note.tick < barTicks(meter) &&
            (!j || note.tick > bar.notes[j - 1].tick) && (note.dur === undefined || (Number.isInteger(note.dur) && note.dur > 0)) &&
            Array.isArray(note.on) && note.on.length && note.on.every((name) => INSTRUMENTS.includes(name)) &&
            HANDS.includes(note.hand) && typeof note.seen === 'boolean')) &&
        isLineCount(row.bars.reduce((sum, { span }) => sum + span, 0))));
  if (!valid) throw new Error('그린 악보 정보가 올바르지 않습니다.');
}

// 아직 만드는 중인 곡의 줄. 시작을 모두 맞추면 마디로 바꾸고 지운다.
function validateDraft(song, draft) {
  if (draft == null) return;
  const valid = Array.isArray(draft.lines) && draft.lines.every((line) => line &&
    song.pageIds.includes(line.pageId) && isBox(line) &&
    isLineCount(line.count) &&
    (line.start === null || isTime(line.start)));
  if (!valid) throw new Error('줄 표시가 올바르지 않습니다.');
}

// 칸이나 반복 기호를 넣은 곡의 줄이다. 연주 순서의 마디는 따로 저장한다.
function validateScore(song, score) {
  if (score == null) return;
  const valid = Array.isArray(score.lines) && score.lines.every((line) => line &&
    song.pageIds.includes(line.pageId) && isBox(line) && isLineCount(line.count) &&
    (line.cells === undefined || (Array.isArray(line.cells) && line.cells.length === line.count && Array.from(line.cells).every((cell) => cell && isBox(cell)))) &&
    (line.groups === undefined || (line.cells && Array.isArray(line.groups) && Array.from(line.groups).every(isLineCount) &&
      line.groups.reduce((sum, count) => sum + count, 0) === line.count)) &&
    (line.marks === undefined || (Array.isArray(line.marks) && line.marks.every((mark) => mark && KINDS.includes(mark.kind) &&
      Number.isInteger(mark.bar) && mark.bar >= 0 && mark.bar < line.count &&
      (mark.times === undefined || (Number.isInteger(mark.times) && mark.times >= 2 && mark.times <= 8))))));
  if (!valid) throw new Error('반복 기호가 올바르지 않습니다.');
}

// 빠르기를 적은 곡에만 있다. 첫 박은 첫 마디의 시작이다.
function validateTempo(tempo) {
  if (tempo == null) return;
  if (!(tempo.bpm >= 30 && tempo.bpm <= 300) || !Number.isInteger(tempo.beats) || tempo.beats < 1 || tempo.beats > 16) {
    throw new Error('BPM이 올바르지 않습니다.');
  }
}

const validPoint = (song, point) => point && Number.isInteger(point.page) && point.page >= 0 && point.page < song.pageIds.length &&
  isTime(point.x) && point.x <= 1 && isTime(point.y) && point.y <= 1;

function validateBarMemos(song, memos) {
  if (memos !== undefined && (!Array.isArray(memos) || !memos.every((memo) =>
    validPoint(song, memo) && typeof memo.text === 'string' && memo.text.trim() && memo.text.length <= 200))) {
    throw new Error('마디 메모가 올바르지 않습니다.');
  }
}

function validatePractice(song, bars, loop) {
  if (!loop || (loop.a !== null && !isTime(loop.a)) ||
      (loop.b !== null && !isTime(loop.b)) ||
      !Number.isFinite(loop.rate) || loop.rate <= 0 || ![0, 1, 2].includes(loop.prepSec)) {
    throw new Error('반복 설정이 올바르지 않습니다.');
  }
  if (loop.weak !== undefined && (!Array.isArray(loop.weak) || !loop.weak.every((point) => validPoint(song, point)))) {
    throw new Error('약한 마디 위치가 올바르지 않습니다.');
  }

  if (!Array.isArray(bars)) throw new Error('마디 목록이 올바르지 않습니다.');
  const ids = new Set();
  const pages = new Set(song.pageIds);
  for (const bar of bars) {
    if (!bar || !isId(bar.id) || ids.has(bar.id) ||
        bar.songId !== song.id || !pages.has(bar.pageId) ||
        !isBox(bar) || !isTime(bar.start) ||
        (bar.end !== null && (!isTime(bar.end) || bar.end <= bar.start)) ||
        typeof bar.joinsNext !== 'boolean') {
      throw new Error('마디 정보가 올바르지 않습니다.');
    }
    ids.add(bar.id);
  }
}

export function validateBundle(bundle, keptSources = []) {
  const { song, assets, bars } = bundle ?? {};
  if (!song || !isId(song.id) || typeof song.title !== 'string' || !song.title.trim()) {
    throw new Error('곡 정보가 올바르지 않습니다.');
  }
  if (!Array.isArray(song.pageIds) || song.pageIds.length === 0) {
    throw new Error('악보를 한 장 이상 선택해 주세요.');
  }
  if (!Array.isArray(assets)) throw new Error('파일 목록이 올바르지 않습니다.');

  const byId = new Map();
  for (const asset of assets) {
    if (!asset || !isId(asset.id) || !(asset.blob instanceof Blob) || asset.blob.size === 0) {
      throw new Error('저장할 파일이 올바르지 않습니다.');
    }
    if (byId.has(asset.id)) throw new Error('중복된 파일 ID가 있습니다.');
    byId.set(asset.id, asset);
  }

  const pages = new Set(song.pageIds);
  if (pages.size !== song.pageIds.length) throw new Error('중복된 악보 ID가 있습니다.');
  for (const pageId of pages) {
    if (!['image/png', 'image/jpeg'].includes(byId.get(pageId)?.mime)) {
      throw new Error('악보는 PNG 또는 JPG 파일을 선택해 주세요.');
    }
  }
  if (song.mediaId != null && !['audio/mpeg', 'audio/mp4', 'video/mp4', 'audio/wav'].includes(byId.get(song.mediaId)?.mime)) {
    throw new Error('저장할 소리나 영상의 형식이 올바르지 않습니다.');
  }
  const missingSources = new Set(sourceIdsOf(song).filter((id) => !byId.has(id) && keptSources.includes(id)));
  validatePrinted(song, byId, missingSources);
  if (byId.size + missingSources.size !== assetIdsOf(song).length) throw new Error('곡에 연결되지 않은 파일이 있습니다.');
  validatePractice(song, bars, song.loop);
  validateDraft(song, song.draft);
  validateScore(song, song.score);
  validateTempo(song.tempo);
  validateNotes(song, song.notes);
  validateBarMemos(song, song.barMemos);
}

function finished(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('저장이 중단되었습니다.'));
  });
}

export async function openRepo() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('drum-practice', 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore('songs', { keyPath: 'id' });
      database.createObjectStore('assets', { keyPath: 'id' });
      database.createObjectStore('bars', { keyPath: 'id' }).createIndex('songId', 'songId');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.onversionchange = () => db.close();

  // 곡의 마디를 비우고 새 내용을 한 트랜잭션으로 쓴다. 실패하면 모두 되돌린다.
  async function replaceSong(songId, write, { expectedBars, preserve = false } = {}) {
    const tx = db.transaction(['songs', 'assets', 'bars'], 'readwrite');
    const done = finished(tx);
    const stores = { songs: tx.objectStore('songs'), assets: tx.objectStore('assets'), bars: tx.objectStore('bars') };
    const song = stores.songs.get(songId);
    const index = stores.bars.index('songId');
    const oldBars = expectedBars ? index.getAll(songId) : index.getAllKeys(songId);
    let failure;

    // 요청 콜백 안에서 쓰기를 등록해 같은 트랜잭션을 사용한다.
    oldBars.onsuccess = () => {
      try {
        if (expectedBars && JSON.stringify(oldBars.result.sort((a, b) => a.start - b.start)) !== JSON.stringify(expectedBars)) {
          throw new Error('다른 화면에서 마디 시각이 바뀌었습니다. 곡을 다시 열어 주세요.');
        }
        if (!preserve) for (const bar of oldBars.result) stores.bars.delete(expectedBars ? bar.id : bar);
        write(stores, song.result);
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    try {
      await done;
    } catch (error) {
      throw failure ?? error;
    }
  }

  async function updateSong(id, update, readBars = false) {
    const tx = db.transaction(readBars ? ['songs', 'bars'] : ['songs'], 'readwrite');
    const done = finished(tx);
    const songs = tx.objectStore('songs');
    const song = songs.get(id);
    const bars = readBars ? tx.objectStore('bars').index('songId').getAll(id) : null;
    let updated;
    let failure;
    (bars ?? song).onsuccess = () => {
      try {
        if (!song.result) throw new Error('곡을 찾을 수 없습니다.');
        updated = update(song.result, bars?.result);
        songs.put(updated);
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    await done.catch((error) => { throw failure ?? error; });
    return updated;
  }

  return {
    async list() {
      const tx = db.transaction('songs');
      const done = finished(tx);
      const songs = tx.objectStore('songs').getAll();
      await done;
      return songs.result;
    },

    async countBars(songIds) {
      const tx = db.transaction('bars');
      const done = finished(tx);
      const index = tx.objectStore('bars').index('songId');
      const counts = songIds.map((id) => index.count(id));
      await done;
      return counts.map((count) => count.result);
    },

    async load(songId) {
      const tx = db.transaction(['songs', 'assets', 'bars']);
      const done = finished(tx);
      const song = tx.objectStore('songs').get(songId);
      const bars = tx.objectStore('bars').index('songId').getAll(songId);
      const assets = tx.objectStore('assets');
      let files = [];
      song.onsuccess = () => {
        if (song.result) {
          files = assetIdsOf(song.result).map((id) => assets.get(id));
        }
      };
      await done;
      if (!song.result) throw new Error('곡을 찾을 수 없습니다.');
      return {
        song: song.result,
        assets: files.map((file) => file.result),
        bars: bars.result.sort((first, second) => first.start - second.start),
      };
    },

    async addAll(bundles) {
      for (const bundle of bundles) validateBundle(bundle);
      const tx = db.transaction(['songs', 'assets', 'bars'], 'readwrite');
      const done = finished(tx);
      const songs = tx.objectStore('songs');
      const assets = tx.objectStore('assets');
      const bars = tx.objectStore('bars');
      try {
        for (const bundle of bundles) {
          songs.add(bundle.song);
          for (const asset of bundle.assets) assets.add(asset);
          for (const bar of bundle.bars) bars.add(bar);
        }
      } catch (error) {
        // 동기 요청 오류가 나도 앞에서 큐에 넣은 쓰기까지 취소한다.
        tx.abort();
        await done.catch(() => {});
        throw error;
      }
      await done;
    },

    // 같은 ID의 곡이 있으면 바꾸고, 더 쓰지 않는 파일을 지운다.
    async saveSong(bundle, expected, expectedBars) {
      const keptSources = expected?.id === bundle.song.id ? sourceIdsOf(expected) : [];
      validateBundle(bundle, keptSources);
      const { song, assets, bars } = bundle;
      const originalId = expected?.id ?? song.id;
      const preserve = originalId !== song.id;
      await replaceSong(originalId, (stores, old) => {
        if (expected && JSON.stringify(old) !== JSON.stringify(expected)) {
          throw new Error('다른 화면에서 이 곡이 바뀌었습니다. 곡을 다시 열어 주세요.');
        }
        const kept = new Set(old && !preserve ? assetIdsOf(old) : []);
        for (const asset of assets) if (!kept.delete(asset.id)) stores.assets.add(asset);
        // A note edit can keep a source ID whose photo is missing locally.
        for (const id of sourceIdsOf(song)) kept.delete(id);
        for (const id of kept) stores.assets.delete(id);
        for (const bar of bars) stores.bars.add(bar);
        if (preserve) stores.songs.add(song);
        else stores.songs.put(song);
      }, { expectedBars, preserve });
    },

    async deleteSong(songId) {
      await replaceSong(songId, (stores, old) => {
        if (old) for (const id of assetIdsOf(old)) stores.assets.delete(id);
        stores.songs.delete(songId);
      });
    },

    async setStar(songId, on) {
      return updateSong(songId, ({ star, ...old }) => (on ? { ...old, star: true } : old));
    },

    async saveNotes(songId, notes, page) {
      await updateSong(songId, (old) => {
        if (page) {
          const id = chartPageId(page.id, page.previousIds, old.pageIds);
          if (!id) throw new Error('악보 쪽을 찾을 수 없습니다.');
          notes = { ...old.notes, [id]: notes[page.id] };
        }
        validateNotes(old, notes);
        return { ...old, notes };
      });
    },

    async saveBarMemo(songId, bar, previousIds, text) {
      const updated = await updateSong(songId, (old, bars) => {
        const moved = previousIds.length !== old.pageIds.length || previousIds.some((id, i) => id !== old.pageIds[i]);
        const target = bars.find(({ id }) => id === bar.id) ?? (!moved && bars.find((item) =>
          ['pageId', 'x', 'y', 'w', 'h'].every((key) => item[key] === bar[key])));
        if (!target) throw new Error('악보가 바뀌었습니다. 곡을 다시 열어 주세요.');
        const point = barPoint(target, old.pageIds);
        const index = barForPoint(bars, old.pageIds, point);
        if (index < 0) throw new Error('마디 위치가 바뀌었습니다. 곡을 다시 열어 주세요.');
        const barMemos = (old.barMemos ?? []).filter((memo) => barForPoint(bars, old.pageIds, memo) !== index);
        text = text.trim();
        if (text) barMemos.push({ ...point, text });
        validateBarMemos(old, barMemos);
        return { ...old, barMemos };
      }, true);
      return updated.barMemos;
    },

    async saveChartLoop(songId, changes, previousBars, previousIds) {
      const updated = await updateSong(songId, (old, bars) => {
        const moved = bars && previousIds.some((id, i) => id !== old.pageIds[i]);
        const patch = moved ? chartLoopForPages(changes, previousBars, previousIds, bars, old.pageIds) : changes;
        const loop = { ...old.loop, ...patch };
        validatePractice(old, [], loop);
        return { ...old, loop };
      }, Boolean(changes.weak?.length));
      return updated.loop;
    },

    // score와 tempo를 주지 않으면 그대로 두고, null이면 지운다.
    async savePractice(songId, bars, loop, draft = null, changes = {}) {
      const practice = structuredClone({ bars, loop, draft });
      await replaceSong(songId, (stores, old) => {
        if (!old) throw new Error('곡을 찾을 수 없습니다.');
        const { draft: _, score, tempo, ...song } = { ...old, ...structuredClone(changes) };
        validatePractice(song, practice.bars, practice.loop);
        validateDraft(song, practice.draft);
        validateScore(song, score);
        validateTempo(tempo);
        for (const bar of practice.bars) stores.bars.add(bar);
        stores.songs.put({ ...song, loop: practice.loop, ...practice.draft && { draft: practice.draft }, ...score && { score }, ...tempo && { tempo } });
      });
    },
  };
}
