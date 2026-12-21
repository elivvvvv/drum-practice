function isId(value) {
  return typeof value === 'string' && value.length > 0;
}

function isTime(value) {
  return Number.isFinite(value) && value >= 0;
}

function validatePractice(song, bars, loop) {
  if (!loop || (loop.a !== null && !isTime(loop.a)) ||
      (loop.b !== null && !isTime(loop.b)) ||
      !Number.isFinite(loop.rate) || loop.rate <= 0 || ![0, 1, 2].includes(loop.prepSec)) {
    throw new Error('반복 설정이 올바르지 않습니다.');
  }

  if (!Array.isArray(bars)) throw new Error('마디 목록이 올바르지 않습니다.');
  const ids = new Set();
  const pages = new Set(song.pageIds);
  for (const bar of bars) {
    if (!bar || !isId(bar.id) || ids.has(bar.id) ||
        bar.songId !== song.id || !pages.has(bar.pageId) ||
        ![bar.x, bar.y, bar.w, bar.h].every(isTime) || bar.w === 0 || bar.h === 0 ||
        bar.x + bar.w > 1 || bar.y + bar.h > 1 || !isTime(bar.start) ||
        (bar.end !== null && (!isTime(bar.end) || bar.end <= bar.start)) ||
        typeof bar.joinsNext !== 'boolean') {
      throw new Error('마디 정보가 올바르지 않습니다.');
    }
    ids.add(bar.id);
  }
}

export function validateBundle(bundle) {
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
  if (!['audio/mpeg', 'audio/mp4', 'video/mp4'].includes(byId.get(song.mediaId)?.mime)) {
    throw new Error('미디어는 MP3 또는 MP4 파일을 선택해 주세요.');
  }
  if (byId.size !== pages.size + 1) throw new Error('곡에 연결되지 않은 파일이 있습니다.');
  validatePractice(song, bars, song.loop);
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
          files = [...song.result.pageIds, song.result.mediaId].map((id) => assets.get(id));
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

    async savePractice(songId, bars, loop) {
      const practice = structuredClone({ bars, loop });
      const tx = db.transaction(['songs', 'bars'], 'readwrite');
      const done = finished(tx);
      const songs = tx.objectStore('songs');
      const storedBars = tx.objectStore('bars');
      const song = songs.get(songId);
      const oldIds = storedBars.index('songId').getAllKeys(songId);
      let failure;

      // 요청 콜백 안에서 쓰기를 등록해 같은 트랜잭션을 사용한다.
      oldIds.onsuccess = () => {
        try {
          if (!song.result) throw new Error('곡을 찾을 수 없습니다.');
          validatePractice(song.result, practice.bars, practice.loop);
          for (const id of oldIds.result) storedBars.delete(id);
          for (const bar of practice.bars) storedBars.add(bar);
          songs.put({ ...song.result, loop: practice.loop });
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
    },

    async saveScoreView(songId, scoreView) {
      const tx = db.transaction('songs', 'readwrite');
      const done = finished(tx);
      const songs = tx.objectStore('songs');
      const song = songs.get(songId);
      song.onsuccess = () => {
        if (song.result) songs.put({ ...song.result, scoreView });
        else tx.abort();
      };
      await done;
    },
  };
}
