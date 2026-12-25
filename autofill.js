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
  const measures = Array.isArray(raw.measures) ? [...raw.measures].sort((a, b) => a.left - b.left) : [];
  const valid = measures.length && measures.every(({ left, right, bars }) =>
    fraction(left) && fraction(right) && right > left && Number.isInteger(bars) && bars >= 1);
  const count = valid ? measures.reduce((sum, { bars }) => sum + bars, 0) : 0;
  // 칸은 빈틈 없이 이어야 한다. 저장한 마디에서 줄 상자를 다시 만들기 때문이다.
  if (!valid || count > 64 || measures.some(({ left }, i) => i && left <= measures[i - 1].left)) return null;
  return { page: raw.page - 1, pageId: page.id, top, bottom, measures, count, note: String(raw.unsure ?? '').trim().slice(0, 80) };
}

// 음표와 가사가 함께 보이도록 오선 위아래를 띄우되, 이웃 줄과는 겹치지 않게 나눈다.
function padded(line, others) {
  const height = line.bottom - line.top;
  const above = Math.max(0, ...others.filter((other) => other.bottom <= line.top + 1e-9).map((other) => other.bottom));
  const below = Math.min(1, ...others.filter((other) => other.top >= line.bottom - 1e-9).map((other) => other.top));
  const share = (gap, mine, theirs) => Math.min(mine * height, gap * mine / (mine + theirs));
  const top = line.top - (above ? share(line.top - above, 0.35, 0.6) : Math.min(0.35 * height, line.top));
  const bottom = line.bottom + (below < 1 ? share(below - line.bottom, 0.6, 0.35) : Math.min(0.6 * height, 1 - line.bottom));
  return { y: top, h: bottom - top };
}

export function linesFromScore(score, pages) {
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
    const { y, h } = padded(line, found.filter((other) => other !== line && other.page === line.page));
    const box = { x, y, w: edges.at(-1) - x, h };
    if (box.w < MIN_LINE_WIDTH || box.h < MIN_LINE_HEIGHT) continue;
    const cells = measures.flatMap(({ bars }, m) => splitBox({ x: edges[m], y, w: edges[m + 1] - edges[m], h }, bars));
    let clash = false;
    const marks = [];
    let offset = 0;
    for (const { bars, marks: kinds } of measures) {
      for (const kind of Array.isArray(kinds) ? kinds : []) {
        const bar = offset + (AT_END.has(kind) ? bars - 1 : 0);
        if (!KINDS.includes(kind) || marks.some((mark) => mark.bar === bar && mark.kind === kind)) continue;
        if (RIVALS.some((group) => group.includes(kind) && marks.some((mark) => mark.bar === bar && group.includes(mark.kind)))) clash = true;
        else marks.push({ bar, kind, ...kind === 'repeat' && { times: 2 } });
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

// 맥에 일을 맡기고 끝날 때까지 묻는다. path는 'score'처럼 /drum 아래의 이름이다.
export async function runJob({ endpoint, key }, path, body, signal, { every = 2500, limit = 5 * 60 * 1000 } = {}) {
  const root = endpoint.replace(/\/mp3$/, `/${path}`);
  const request = async (url, options = {}) => {
    const response = await fetch(url, {
      ...options,
      headers: { 'X-Key': key, ...options.body && { 'Content-Type': 'application/json' } },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal,
    }).catch(() => null);
    signal?.throwIfAborted();
    return response;
  };
  const refused = ({ status }) => failure([401, 413, 429].includes(status) ? status : 'error', status);

  // 큰 사진을 보내기 전에 연결과 코드를 먼저 확인한다.
  const ready = await request(root);
  if (!ready) throw failure('offline');
  if (ready.status === 404) throw failure('old', 404);
  if (!ready.ok) throw refused(ready);
  const started = await request(root, { method: 'POST', body: JSON.stringify(body) });
  if (!started) throw failure('offline');
  if (!started.ok) throw refused(started);
  const { job } = await started.json().catch(() => ({}));
  if (!job) throw failure('error');

  // 화면이 잠깐 잠들면 몇 번은 끊긴다.
  let lost = 0;
  for (const until = Date.now() + limit; Date.now() < until;) {
    await pause(every, signal);
    const response = await request(`${root}/${job}`);
    const state = response?.ok ? await response.json().catch(() => null) : null;
    if (!state) {
      if (response && !response.ok) throw refused(response);
      if (++lost > 4) throw failure('offline');
      continue;
    }
    lost = 0;
    if (state.state === 'done') return state;
    if (state.state === 'failed') throw failure(state.reason === 'quota' ? quotaMessage(state.resetsAt) : messages[state.reason] ? state.reason : 'error');
  }
  throw failure('timeout');
}
