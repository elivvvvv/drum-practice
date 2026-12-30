import { requireSourcePhotos, validateBundle } from './db.js';

const MAGIC = 0x4452554d; // DRUM
const VERSION = 1;
const HEADER_SIZE = 10;
const MAX_JSON_BYTES = 16 * 1024 * 1024;

function validateBundles(bundles) {
  const songIds = new Set();
  const assetIds = new Set();
  const barIds = new Set();

  for (const bundle of bundles) {
    validateBundle(bundle);
    const { song, assets, bars } = bundle;
    for (const [records, ids] of [[[song], songIds], [assets, assetIds], [bars, barIds]]) {
      for (const { id } of records) {
        if (ids.has(id)) throw new Error('백업에 중복된 ID가 있습니다.');
        ids.add(id);
      }
    }
  }
}

export function pack(bundles) {
  for (const bundle of bundles) requireSourcePhotos(bundle);
  validateBundles(bundles);
  const parts = [];
  let offset = 0;
  const metadata = bundles.map(({ song, assets, bars }) => ({
    song,
    assets: assets.map(({ id, mime, blob }) => {
      const entry = { id, mime, offset, length: blob.size };
      parts.push(blob);
      offset += blob.size;
      return entry;
    }),
    bars,
  }));

  const json = new TextEncoder().encode(JSON.stringify(metadata));
  if (json.byteLength > MAX_JSON_BYTES) throw new Error('백업의 곡 정보가 너무 큽니다.');
  const header = new DataView(new ArrayBuffer(HEADER_SIZE));
  header.setUint32(0, MAGIC);
  header.setUint16(4, VERSION, true);
  header.setUint32(6, json.byteLength, true);
  return new Blob([header.buffer, json, ...parts], { type: 'application/octet-stream' });
}

export async function unpack(file) {
  if (file.size < HEADER_SIZE) throw new Error('백업 헤더가 잘렸습니다.');
  const header = new DataView(await file.slice(0, HEADER_SIZE).arrayBuffer());
  if (header.getUint32(0) !== MAGIC || header.getUint16(4, true) !== VERSION) {
    throw new Error('지원하지 않는 백업 형식입니다.');
  }

  const jsonLength = header.getUint32(6, true);
  const bodyStart = HEADER_SIZE + jsonLength;
  if (!jsonLength || jsonLength > MAX_JSON_BYTES || bodyStart > file.size) {
    throw new Error('백업의 곡 정보 길이가 올바르지 않습니다.');
  }
  const json = await file.slice(HEADER_SIZE, bodyStart).arrayBuffer();
  const metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  if (!Array.isArray(metadata)) throw new Error('백업의 곡 목록이 올바르지 않습니다.');

  let position = bodyStart;
  const bundles = metadata.map((entry) => {
    if (!Array.isArray(entry?.assets)) throw new Error('백업의 파일 목록이 올바르지 않습니다.');
    const { song, assets, bars } = entry;
    return {
      song,
      assets: assets.map((asset) => {
        const { id, mime, offset, length } = asset ?? {};
        if (typeof mime !== 'string' || offset !== position - bodyStart ||
            !Number.isSafeInteger(length) || length <= 0 || length > file.size - position) {
          throw new Error('백업의 파일 범위가 올바르지 않습니다.');
        }
        const blob = file.slice(position, position + length, mime);
        position += length;
        return { id, mime, blob };
      }),
      bars,
    };
  });
  if (position !== file.size) throw new Error('백업의 파일 길이가 올바르지 않습니다.');
  validateBundles(bundles);
  return bundles;
}

export function rekey(bundles, newId) {
  return bundles.map(({ song, assets, bars }) => {
    const songId = newId();
    const assetIds = new Map(assets.map(({ id }) => [id, newId()]));
    const moved = (part) => ({ ...part, lines: part.lines.map((line) => ({ ...line, pageId: assetIds.get(line.pageId) })) });
    return {
      song: {
        ...song,
        id: songId,
        pageIds: song.pageIds.map((id) => assetIds.get(id)),
        ...song.mediaId != null && { mediaId: assetIds.get(song.mediaId) },
        ...song.printed && { printed: { ...song.printed, sourceIds: song.printed.sourceIds.map((id) => assetIds.get(id)) } },
        ...song.draft && { draft: moved(song.draft) },
        ...song.score && { score: moved(song.score) },
        ...song.notes && { notes: Object.fromEntries(Object.entries(song.notes).map(([id, strokes]) => [assetIds.get(id), strokes])) },
      },
      assets: assets.map((asset) => ({ ...asset, id: assetIds.get(asset.id) })),
      bars: bars.map((bar) => ({ ...bar, id: newId(), songId, pageId: assetIds.get(bar.pageId) })),
    };
  });
}
