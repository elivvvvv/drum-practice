export function parseConnectionCode(code) {
  const match = /^(https?:\/\/([^\s/?#\\@]+)\/drum\/?)[#]([\x21-\x7e]{1,4096})$/i.exec(code.trim());
  if (!match) return null;
  const [, address, authority, key] = match;
  let server;
  try {
    server = new URL(address);
  } catch {
    return null;
  }
  if (server.protocol === 'http:' && !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(authority)) return null;
  return { endpoint: `${server.origin}/drum/mp3`, key };
}

export function isYouTubeLink(link) {
  return !/[\x00-\x20\x7f\\]/.test(link) &&
    /^https:\/\/(?:(?:(?:www|m|music)\.)?youtube\.com|youtu\.be)(?::443)?(?:[/?#]|$)/i.test(link);
}

// 드릴은 유튜브(쇼츠 포함)와 인스타그램의 게시물·릴스를 받는다.
export function isDrillLink(link) {
  return isYouTubeLink(link) || (!/[\x00-\x20\x7f\\]/.test(link) &&
    /^https:\/\/(?:www\.)?instagram\.com(?::443)?\/(?:p|reels?)\/[\w-]+/i.test(link));
}

const downloadFailed = '음원을 받지 못했습니다. 영상 링크를 확인하고 다시 시도해 주세요.';
// 서버가 아직 옛 버전이면 M4A를 청해도 MP3로 답한다.
const extensions = { 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3' };
const serverErrors = new Map([
  [400, '유튜브 영상의 공유 링크를 확인해 주세요.'],
  [401, '연결 코드가 맞지 않습니다. 코드를 다시 붙여 넣어 주세요.'],
  [413, '링크가 너무 깁니다. 유튜브에서 영상의 공유 링크를 복사해 주세요.'],
  [429, '지금은 서버가 바쁩니다. 잠시 후 다시 시도해 주세요.'],
]);

export async function downloadBackingTrack({ endpoint, key }, link, signal) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Key': key },
    body: JSON.stringify({ url: link, format: 'm4a' }),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal,
  }).catch(() => {
    throw new Error('맥에 연결할 수 없습니다. 맥이 켜져 있는지와 인터넷 연결을 확인해 주세요.');
  });

  if (!response.ok) throw Object.assign(new Error(serverErrors.get(response.status) ?? downloadFailed), { status: response.status });

  try {
    const title = decodeURIComponent(response.headers.get('X-Title') ?? '').trim();
    const blob = await response.blob();
    const extension = extensions[blob.type];
    if (!blob.size || !extension) throw new Error(downloadFailed);
    const name = title.replace(/[\/\\\x00-\x1f\x7f]/g, '-');
    return { title, file: new File([blob], `${name || '유튜브 반주'}.${extension}`, { type: blob.type }) };
  } catch {
    throw new Error(downloadFailed);
  }
}

const searchErrors = new Map([
  [400, '검색어를 확인해 주세요. 200자까지 찾을 수 있어요.'],
  [401, serverErrors.get(401)],
  [404, '맥 앱이 옛 버전이라 검색할 수 없습니다. 링크를 붙여 넣어 주세요.'],
  [429, '맥이 다른 검색을 하고 있습니다. 잠시 후 다시 찾아 주세요.'],
  [504, '검색이 너무 오래 걸립니다. 다시 찾아 주세요.'],
]);

export async function searchYoutube({ endpoint, key }, query, signal) {
  const response = await fetch(endpoint.replace(/\/mp3$/, '/search'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Key': key },
    body: JSON.stringify({ query }),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal,
  }).catch(() => {
    throw new Error('맥에 연결할 수 없습니다. 맥이 켜져 있는지와 인터넷 연결을 확인해 주세요.');
  });
  const failed = '검색하지 못했습니다. 잠시 후 다시 찾아 주세요.';
  if (!response.ok) throw Object.assign(new Error(searchErrors.get(response.status) ?? failed), { status: response.status });
  const { results } = await response.json().catch(() => ({}));
  if (!Array.isArray(results)) throw new Error(failed);
  return results.filter((item) => typeof item?.title === 'string' && isYouTubeLink(item.url ?? ''));
}
