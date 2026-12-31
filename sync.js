import { rekey } from './backup.js';
import { requireSourcePhotos, validateBundle } from './db.js';

// 모든 기기의 곡을 맥에 있는 서버와 맞춘다. 이 기기의 저장소가 늘 작업용 원본이고,
// 곡마다 마지막으로 맞춘 내용(base)을 기억해 어느 쪽이 바뀌었는지 가린다.
const DELETED = '{"deleted":true}';

// 키 순서와 상관없이 같은 내용이면 같은 글자가 되게 한다.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item ?? null)).join()}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join()}}`;
}

async function hash(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// 빠르기와 반복 범위는 content에서 빼고, 약한 마디 위치는 악보 메모처럼 보존한다.
export async function describeSong({ song, assets, bars }) {
  requireSourcePhotos({ song, assets });
  const files = assets.map(({ id, mime, blob, size = blob.size }) => ({ id, mime, size }));
  const ordered = bars.toSorted((a, b) => (a.id < b.id ? -1 : 1));
  // 별표는 내용에서 빼서, 별만 달라졌을 때 곡의 사본이 생기지 않게 한다.
  const { loop, star, ...rest } = song;
  const text = canonical({ song, assets: files, bars: ordered });
  const plain = { song: rest, assets: files, bars: ordered };
  const weak = loop?.weak?.length ? canonical(loop.weak) : '';
  const legacyContent = await hash(canonical(plain));
  return { text, rev: await hash(text), star: Boolean(star), weak, legacyContent, content: weak ? await hash(canonical({ ...plain, weak })) : legacyContent };
}

export class SyncError extends Error {}

function connect({ endpoint, key }) {
  const root = endpoint.replace(/\/mp3$/, '/sync');
  return async (method, path = '', body, base) => {
    const response = await fetch(root + path, {
      method, body, cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { 'X-Key': key, 'X-Device': navigator.maxTouchPoints > 1 ? 'touch' : 'mac', ...base && { 'X-Base': base } },
    }).catch(() => {
      throw new SyncError('맥에 연결하지 못했습니다. 연결되면 저절로 맞춥니다.');
    });
    if (response.status === 401) throw new SyncError('연결 코드가 맞지 않습니다. [기기 연결]에서 다시 저장해 주세요.');
    if (response.status === 507) throw new SyncError('맥의 저장 공간이 부족해 맞추지 못했습니다.');
    if (!response.ok && response.status !== 409) throw new Error(`동기화 실패 ${response.status}`);
    return response;
  };
}

// state: { base: {곡 ID: {rev, content}}, sent: {답을 기다리는 곡}, removed: [지운 곡 ID] }
// lock(id, work): 그 곡이 열려 있지 않을 때만 work를 실행하고, 실행했는지 알려 준다.
export async function syncSongs({ repo, connection, state, saveState, lock, skip = () => false }) {
  const call = connect(connection);
  const deletedRev = await hash(DELETED);
  const { songs: remote, files } = await (await call('GET')).json();
  const local = new Set((await repo.list()).map(({ id }) => id));
  let changed = false;
  let again = false;
  let failure = null;

  const setBase = (id, base) => {
    if (base) state.base[id] = { rev: base.rev, content: base.content, ...base.star && { star: true } };
    else delete state.base[id];
    delete state.sent[id];
    saveState();
  };

  async function push(id, bundle, mine) {
    for (const { id: file, blob } of bundle.assets) {
      if (files[file] === blob.size) continue;
      await call('PUT', `/files/${file}`, blob);
      files[file] = blob.size;
    }
    state.sent[id] = { rev: mine.rev, content: mine.content, ...mine.star && { star: true } };
    saveState();
    const response = await call('PUT', `/songs/${id}`, mine.text, remote[id]);
    if (response.status === 409) again = true;
    else setBase(id, mine);
  }

  async function fetchSong(id) {
    const { song, assets, bars } = JSON.parse(await (await call('GET', `/songs/${id}`)).text());
    return { song, assets, bars, info: await describeSong({ song, assets, bars }) };
  }

  // 파일을 모두 받은 뒤, 그사이 이 기기에서 바뀌지 않았을 때만 한 번에 바꾼다.
  async function pull(id, theirs, mine, keepCopy) {
    const have = new Map(mine ? (await repo.load(id)).assets.map((asset) => [asset.id, asset]) : []);
    const assets = [];
    for (const { id: file, mime, size } of theirs.assets) {
      let blob = have.get(file)?.blob;
      if (!blob) {
        const data = await (await call('GET', `/files/${file}`)).blob().catch(() => {
          throw new SyncError('맥과 연결이 끊겼습니다. 연결되면 저절로 맞춥니다.');
        });
        blob = data.slice(0, data.size, mime);
      }
      if (blob.size !== size) throw new Error('파일이 잘렸습니다.');
      assets.push({ id: file, mime, blob });
    }
    const bundle = { song: theirs.song, assets, bars: theirs.bars };
    validateBundle(bundle);
    await lock(id, async () => {
      const now = mine && await repo.load(id).catch(() => null);
      if (mine && (!now || (await describeSong(now)).rev !== mine.rev)) {
        again = true;
        return;
      }
      if (state.removed.includes(id) || skip(id)) return;
      if (keepCopy) {
        const [copy] = rekey([now], () => crypto.randomUUID());
        copy.song.title += ' (이 기기에서 고친 것)';
        await repo.addAll([copy]);
        again = true;
      }
      await repo.saveSong(bundle);
      setBase(id, theirs.info);
      changed = true;
    });
  }

  async function remove(id) {
    const base = state.base[id];
    const known = remote[id];
    if (known && known !== deletedRev) {
      // 다른 기기에서 그 뒤에 고친 곡이면 지우지 않고 다시 받는다.
      const same = !base || base.rev === known || (await fetchSong(id)).info.content === base.content;
      if (same && (await call('PUT', `/songs/${id}`, DELETED, known)).status === 409) {
        again = true;
        return;
      }
      if (!same) again = true;
    }
    // 저장소에서 지우기 직전에 앱이 꺼졌을 수 있다.
    if (local.has(id)) {
      await repo.deleteSong(id);
      changed = true;
    }
    state.removed = state.removed.filter((item) => item !== id);
    setBase(id, null);
  }

  async function syncSong(id) {
    const removing = state.removed.includes(id);
    const bundle = !removing && local.has(id) ? await repo.load(id) : null;
    const mine = bundle && await describeSong(bundle);
    // 저장은 됐는데 답만 못 받았던 곡
    if (remote[id] && state.sent[id]?.rev === remote[id]) setBase(id, state.sent[id]);
    if (removing) return remove(id);
    const theirRev = remote[id];
    if (!bundle) {
      // 직접 지운 기록이 없으면 이 기기에서 사라진 것이므로 다시 받는다.
      if (theirRev && theirRev !== deletedRev) return pull(id, await fetchSong(id));
      if (state.base[id]) setBase(id, null);
      return;
    }
    const base = state.base[id];
    if (theirRev === mine.rev) {
      if (base?.rev !== mine.rev || base.content !== mine.content) setBase(id, mine);
      return;
    }
    if (theirRev === deletedRev && (base?.rev === mine.rev || base?.content === mine.content)) {
      await lock(id, async () => {
        const now = await repo.load(id).catch(() => null);
        if (!now || skip(id)) return;
        if ((await describeSong(now)).content !== mine.content) {
          again = true;
          return;
        }
        await repo.deleteSong(id);
        setBase(id, null);
        changed = true;
      });
      return;
    }
    if (!theirRev || theirRev === deletedRev || theirRev === base?.rev) return push(id, bundle, mine);
    const theirs = await fetchSong(id);
    if (base?.rev === mine.rev) return pull(id, theirs, mine);
    // 별표는 내용과 따로 합친다. 마지막으로 맞춘 뒤에 바꾼 쪽이 이긴다.
    const star = mine.star !== Boolean(base?.star) ? mine.star : theirs.info.star;
    if (star !== mine.star) {
      await lock(id, () => repo.setStar(id, star));
      again = !skip(id);
      if (again) changed = true;
      return;
    }
    // 받은 곡에 내 별표를 얹었으면 한 번 더 돌아 맥에도 올린다.
    if (star !== theirs.info.star) again = true;
    if (star) theirs.song.star = true;
    else delete theirs.song.star;
    // v78까지는 약한 위치를 content에 넣지 않았다. 양쪽 위치가 같을 때 옛 기준도 쓸 수 있다.
    const atBase = (info) => info.content === base?.content ||
      (mine.weak === theirs.info.weak && info.legacyContent === base?.content);
    if (theirs.info.content === mine.content || atBase(theirs.info)) return push(id, bundle, mine);
    return pull(id, theirs, mine, !atBase(mine));
  }

  for (const id of new Set([...state.removed, ...local, ...Object.keys(remote)])) {
    if (skip(id)) continue;
    try {
      await syncSong(id);
    } catch (error) {
      // 맥과 연결이 끊긴 것이면 멈추고, 한 곡만 잘못된 것이면 나머지는 맞춘다.
      if (error instanceof SyncError) {
        await call('GET').catch((lost) => { throw Object.assign(lost, { changed }); });
      }
      failure = error;
    }
  }
  return { changed, again, failure };
}
