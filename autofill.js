// 맥의 AI가 읽은 악보를 앱의 줄로 바꾸고, 맥 서버에 일을 맡긴다.
import { KINDS } from './repeats.js';
import { insertLine, MIN_LINE_HEIGHT, MIN_LINE_WIDTH, overlaps } from './score.js';
import { splitBox } from './timing.js';

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const fraction = (value) => Number.isFinite(value) && value >= 0 && value <= 1;
const RIVALS = [['end1', 'end2', 'end3'], ['ds', 'dc']];
const AT_END = new Set(['repeat', 'tocoda', 'ds', 'dc', 'fine']);

function readLine(raw, pages) {
  const page = pages[raw?.page - 1];
  const { top, bottom } = raw ?? {};
  if (!page || !fraction(top) || !fraction(bottom) || !(top < bottom)) return null;
  const measures = Array.isArray(raw.measures) && raw.measures.every((item) => item && typeof item === 'object')
    ? [...raw.measures].sort((a, b) => a.left - b.left) : [];
  const valid = measures.length && measures.every(({ left, right, bars }) =>
    fraction(left) && fraction(right) && right > left && Number.isInteger(bars) && bars >= 1);
  const count = valid ? measures.reduce((sum, { bars }) => sum + bars, 0) : 0;
  // 칸은 빈틈 없이 이어야 한다. 저장한 마디에서 줄 상자를 다시 만들기 때문이다.
  if (!valid || count > 64 || measures.some(({ left }, i) => i && left <= measures[i - 1].left)) return null;
  return { page: raw.page - 1, pageId: page.id, top, bottom, measures, count, note: String(raw.unsure ?? '').trim().slice(0, 80) };
}

// 음표와 가사가 함께 보이도록 오선 위아래를 띄우되, 이웃 줄과는 겹치지 않게 나눈다.
function padded(line, others, printed) {
  const height = line.bottom - line.top;
  const above = Math.max(0, ...others.filter((other) => other.bottom <= line.top + 1e-9).map((other) => other.bottom));
  const below = Math.min(1, ...others.filter((other) => other.top >= line.bottom - 1e-9).map((other) => other.top));
  const share = (gap, mine, theirs) => Math.min(mine * height, gap * mine / (mine + theirs));
  const upper = printed ? 0.85 : 0.35;
  const lower = 0.6;
  const top = line.top - (above ? share(line.top - above, upper, lower) : Math.min(upper * height, line.top));
  const bottom = line.bottom + (below < 1 ? share(below - line.bottom, lower, upper) : Math.min(lower * height, 1 - line.bottom));
  return { y: top, h: bottom - top };
}

export function linesFromScore(score, pages, { printed = false } = {}) {
  const raws = Array.isArray(score?.lines) ? score.lines : [];
  const read = raws.map((raw) => readLine(raw, pages));
  const found = read.filter(Boolean);
  const widths = found.flatMap(({ measures }) => measures.filter(({ bars }) => bars === 1).map(({ left, right }) => right - left));
  const usual = widths.length ? median(widths) : 0;
  const tops = found.map((line, i) => (i && found[i - 1].page === line.page ? line.top - found[i - 1].top : 0));
  const pitches = tops.filter((pitch) => pitch > 0);
  const pitch = pitches.length > 2 ? median(pitches) : 0;

  let lines = [];
  const order = pages.map(({ id }) => id);
  for (const [i, line] of found.entries()) {
    const { measures, pageId, count } = line;
    // 첫 마디 앞의 음자리표까지 넣는다.
    const x = Math.max(0, measures[0].left - 0.035);
    const edges = [x, ...measures.slice(1).map(({ left }) => left), measures.at(-1).right];
    const { y, h } = padded(line, found.filter((other) => other !== line && other.page === line.page), printed);
    const box = { x, y, w: edges.at(-1) - x, h };
    if (box.w < MIN_LINE_WIDTH || box.h < MIN_LINE_HEIGHT) continue;
    const cells = measures.flatMap(({ bars }, m) => splitBox({ x: edges[m], y, w: edges[m + 1] - edges[m], h }, bars));
    let clash = false;
    const marks = [];
    let offset = 0;
    for (const { bars, marks: kinds, times } of measures) {
      for (const kind of Array.isArray(kinds) ? kinds : []) {
        const bar = offset + (AT_END.has(kind) ? bars - 1 : 0);
        if (!KINDS.includes(kind) || marks.some((mark) => mark.bar === bar && mark.kind === kind)) continue;
        if (RIVALS.some((group) => group.includes(kind) && marks.some((mark) => mark.bar === bar && group.includes(mark.kind)))) clash = true;
        else marks.push({ bar, kind, ...kind === 'repeat' && {
          times: printed && Number.isInteger(times) && times >= 2 && times <= 8 ? times : 2,
        } });
      }
      offset += bars;
    }
    const unsure = line.note
      || (clash && '반복 기호가 헷갈려요')
      || (usual && measures.some(({ left, right, bars }) => bars === 1 && (right - left > usual * 1.6 || right - left < usual * 0.5)) && '마디 폭이 다른 줄과 달라요')
      || (measures.some(({ left }, m) => m && Math.abs(left - measures[m - 1].right) > 0.02) && '마디 사이가 비어 있어요')
      || (pitch && tops[i] > pitch * 1.6 && '바로 위에 빠진 줄이 있을 수 있어요')
      || '';
    const next = {
      pageId, ...box, count, cells, unsure,
      ...measures.length > 1 && measures.some(({ bars }) => bars > 1) && { groups: measures.map(({ bars }) => bars) },
      ...marks.length && { marks },
      ...printed && { measures: measures.map(({ bars, symbol, volta, times, marks: kinds }) => ({
        span: bars, symbol: symbol === 'same' ? 'same' : bars > 1 ? 'rest' : '',
        ...['1', '2', '3'].includes(volta) && { volta },
        ...times > 2 && (times > 8 || !kinds?.includes('repeat')) && { badTimes: true },
      })) },
    };
    if (!overlaps(lines, next)) lines = insertLine(lines, next, order);
  }
  const { bpm, beats } = score ?? {};
  return {
    lines,
    bpm: Number.isFinite(bpm) && bpm >= 30 && bpm <= 300 ? bpm : null,
    beats: Number.isInteger(beats) && beats >= 1 && beats <= 16 ? beats : null,
    dropped: raws.length - lines.length,
    emptyPages: pages.filter(({ id }) => !lines.some(({ pageId }) => pageId === id)).length,
  };
}

const BY_HAND = ' 줄을 직접 표시해도 됩니다.';
const messages = {
  offline: '맥에 연결할 수 없습니다. 맥이 켜져 있는지와 인터넷 연결을 확인해 주세요.',
  401: '연결 코드가 맞지 않습니다. 코드를 다시 붙여 넣어 주세요.',
  old: '맥 서버가 옛 버전이라 AI로 채울 수 없습니다.',
  413: '악보 사진이 너무 큽니다.',
  429: '맥이 다른 악보를 읽고 있습니다. 잠시 후 다시 눌러 주세요.',
  timeout: 'AI가 너무 오래 걸려 멈췄습니다. 다시 눌러 주세요.',
  login: '맥의 Claude 로그인이 풀렸습니다. 맥에서 다시 로그인해 주세요.',
  error: 'AI가 악보를 읽지 못했습니다. 다시 눌러 주세요.',
};

function quotaMessage(resetsAt) {
  if (!resetsAt) return 'AI 사용 한도가 찼습니다. 한도가 풀린 뒤 다시 눌러 주세요.';
  const at = new Date(resetsAt * 1000);
  const day = at.toDateString() === new Date().toDateString() ? '' : `${at.getMonth() + 1}월 ${at.getDate()}일 `;
  const time = at.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  return `AI 사용 한도가 찼습니다. ${day}${time}부터 다시 쓸 수 있습니다.`;
}

export const failure = (reason, status) =>
  Object.assign(new Error((messages[reason] ?? reason) + BY_HAND), { ...status && { status } });

const drillMessages = {
  offline: messages.offline,
  401: messages[401],
  old: '맥 서버가 옛 버전이라 영상으로 연습을 만들 수 없습니다.',
  413: '500MB까지의 영상만 됩니다.',
  big: '링크의 영상이 너무 커서 받을 수 없습니다(300MB까지). 영상을 저장해 짧게 자른 뒤 ‘영상 파일 고르기’로 올려 주세요.',
  gone: '읽던 일이 맥에서 사라졌습니다. 영상을 다시 올려 주세요.',
  cancelled: '취소한 영상입니다. 다시 올려 주세요.',
  429: '맥의 AI가 다른 일을 하고 있습니다. 잠시 후 다시 시도하세요.',
  507: '맥의 저장 공간이 부족합니다.',
  timeout: messages.timeout,
  login: messages.login,
  error: 'AI가 영상을 읽지 못했습니다. 다시 눌러 주세요.',
  link: '영상을 받지 못했습니다. 링크가 맞는지, 공개 영상인지 확인해 주세요. 영상을 저장해 파일로 올려도 됩니다.',
  private: '로그인이 필요한 영상이라 링크로는 받을 수 없습니다. 영상을 저장한 뒤 ‘영상 파일 고르기’로 올려 주세요.',
  long: '15분까지의 영상만 됩니다.',
  video: '영상 파일이 아닙니다.',
  sound: '연습 소리를 만들지 못했습니다. 다시 저장해 주세요.',
};

export const drillFailure = (reason, status) =>
  Object.assign(new Error(drillMessages[reason] ?? reason), { ...status && { status } });
const DRILL = { table: drillMessages, fail: drillFailure };

const chartMessages = {
  ...drillMessages,
  old: '맥 서버를 업데이트해야 노래로 악보를 만들 수 있습니다.',
  413: '200MB까지의 노래만 올릴 수 있습니다.',
  gone: '맥에서 분석 결과를 찾을 수 없습니다. 다시 시작해 주세요.',
  cancelled: '분석을 취소했습니다.',
  timeout: '맥에서 분석에 너무 오래 걸렸습니다. 다시 시도해 주세요.',
  long: '20분까지의 노래만 분석할 수 있습니다.',
  error: '맥에서 노래를 분석하지 못했습니다.',
};
const chartFixMessages = {
  ...chartMessages,
  413: messages[413],
  error: '사진에서 드럼 악보를 읽지 못했습니다.',
};
const sheetMessages = {
  ...chartFixMessages,
  timeout: messages.timeout,
  old: '맥 서버를 업데이트해야 악보를 새로 그릴 수 있습니다.',
  cancelled: '악보 읽기를 취소했습니다.',
};
const jobErrors = (table) => ({
  table, fail: (reason, status) => Object.assign(new Error(table[reason] ?? reason), { status }),
});

const pause = (ms, signal) => new Promise((resolve, reject) => {
  signal?.throwIfAborted();
  const stop = () => {
    clearTimeout(timer);
    reject(signal.reason);
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', stop);
    resolve();
  }, ms);
  signal?.addEventListener('abort', stop, { once: true });
});

const urlFor = (endpoint, path) => endpoint.replace(/\/mp3$/, `/${path}`);

// 키를 붙여 보낸다. 연결이 안 되면 null, 취소하면 던진다. 파일은 그대로, 나머지는 JSON 글자다.
const sender = (key, signal) => async (url, options = {}) => {
  const response = await fetch(url, {
      ...options,
      headers: { 'X-Key': key, ...options.body && { 'Content-Type': options.body instanceof Blob ? 'application/octet-stream' : 'application/json' } },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal,
  }).catch(() => null);
  signal?.throwIfAborted();
  return response;
};

// 만든 소리(WAV)를 맥에서 M4A로 바꾼다.
export async function encodeDrillSound({ endpoint, key }, wav, signal) {
  const response = await sender(key, signal)(urlFor(endpoint, 'drill/sound'), { method: 'POST', body: wav });
  if (!response) throw drillFailure('offline');
  if (!response.ok) throw drillFailure({ 401: 401, 404: 'old', 413: 'sound' }[response.status] ?? 'sound', response.status);
  const blob = await response.blob().catch(() => null);
  signal?.throwIfAborted();
  if (!blob?.size || blob.type !== 'audio/mp4') throw drillFailure('sound');
  return blob;
}

export async function drillSound(connection, wav, online = navigator.onLine) {
  if (!connection || !online) return wav;
  return encodeDrillSound(connection, wav, AbortSignal.timeout(15_000)).catch(() => wav);
}

// 맥의 드릴 일을 멈춘다. 연결이 안 되면 맥의 시간 제한에 맡긴다.
export async function cancelJob({ endpoint, key }, path, job) {
  await sender(key, AbortSignal.timeout(8000))(urlFor(endpoint, `${path}/${job}/cancel`), { method: 'POST' });
}

export const cancelDrill = (connection, job) => cancelJob(connection, 'drill', job);

// 맥에 일을 맡기고 끝날 때까지 묻는다. path는 'score'나 'drill'처럼 /drum 아래의 이름이다.
// job을 주면 올리지 않고 그 일의 결과만 이어서 묻는다. onJob은 맡긴 일의 이름을 알려 준다.
export async function runJob({ endpoint, key }, path, body, signal, { every = 2500, limit, onStep, onJob, job: kept, photo = false } = {}) {
  const drill = path === 'drill';
  const chart = path === 'chart';
  const chartFix = path === 'chartfix';
  const sheet = path === 'sheetnotes';
  const { table, fail } = drill ? DRILL : chart ? jobErrors(chartMessages) :
    sheet || photo ? jobErrors(sheetMessages) : chartFix ? jobErrors(chartFixMessages) : { table: messages, fail: failure };
  limit ??= (chart ? 31 : drill ? 16 : 5) * 60 * 1000;
  const root = urlFor(endpoint, path);
  const request = sender(key, signal);
  const refused = ({ status }) => fail(table[status] ? status : 'error', status);

  let job = kept;
  if (!job) {
    const startRequest = async (options) => {
      let response = await request(root, options);
      if (path === 'score' || sheet) {
        for (let retries = 0; response === null && retries < 2; retries++) {
          await pause(every, signal);
          signal?.throwIfAborted();
          response = await request(root, options);
        }
      }
      return response;
    };
    // 큰 사진을 보내기 전에 연결과 코드를 먼저 확인한다.
    const ready = await startRequest();
    if (!ready) throw fail('offline');
    if (ready.status === 404) throw fail('old', 404);
    if (!ready.ok) throw refused(ready);
    if (drill || chart || chartFix || sheet) {
      // 맥이 거절할 파일을 끝까지 올리면 브라우저에는 끊긴 것으로만 보인다.
      const state = await ready.json().catch(() => ({}));
      if (state.busy && state.busy !== path) throw fail(429, 429);
      if (body instanceof Blob && body.size > state.max) throw fail(413, 413);
    }
    const started = await startRequest({ method: 'POST', body: body instanceof Blob ? body : JSON.stringify(body) });
    if (!started) throw fail('offline');
    if (!started.ok) throw refused(started);
    ({ job } = await started.json().catch(() => ({})));
    if (!job) throw fail('error');
    onJob?.(job);
  }

  // 화면이 잠깐 잠들면 몇 번은 끊긴다.
  let lost = 0;
  // 화면이 오래 잠들었다 깨면 시간이 지났어도 한 번은 더 묻는다.
  for (let late = false, until = Date.now() + limit; !late;) {
    late = Date.now() >= until;
    await pause(every, signal);
    const response = await request(`${root}/${job}`);
    const state = response?.ok ? await response.json().catch(() => null) : null;
    if (!state) {
      // 404는 맥이 그 일을 잊은 것이다(서버를 다시 켰거나 새 일이 들어왔다).
      if ((drill || chart || chartFix || sheet) && response?.status === 404) throw Object.assign(fail('gone', 404), { final: true });
      if (response && !response.ok) throw refused(response);
      if (++lost > 4) throw fail('offline');
      continue;
    }
    lost = 0;
    if (state.state === 'done') return state;
    if (state.state === 'failed') throw Object.assign(fail(state.reason === 'quota' ? quotaMessage(state.resetsAt) : table[state.reason] ? state.reason : 'error'), { final: true });
    onStep?.(state.step);
  }
  throw fail('timeout');
}
