import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cancelDrill, drillSound, linesFromScore, runJob } from '../autofill.js';
import { wavOf } from '../drill-sound.js';
import { guessFirst } from '../beat.js';
import { isDrillLink, isYouTubeLink } from '../youtube.js';

const pages = [{ id: 'p1' }, { id: 'p2' }];
const line = (top, bars = [1, 1, 1, 1], extra = {}) => ({ page: 1, top, bottom: top + 0.05, unsure: '', measures: bars.map((count, i) => ({
  left: 0.1 + (i * 0.8) / bars.length, right: 0.1 + ((i + 1) * 0.8) / bars.length, bars: count, marks: [] })), ...extra });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('맥이 M4A를 주면 쓰고, 쓸 수 없으면 같은 WAV를 저장한다', async (t) => {
  const wav = wavOf(Float32Array.of(0, 0.5, -0.5));
  const connection = { endpoint: 'https://mac.test/drum/mp3', key: 'test' };
  let requests = 0;
  let reply = () => new Response('m4a', { headers: { 'Content-Type': 'audio/mp4' } });
  t.mock.method(globalThis, 'fetch', async (url, { body, signal }) => {
    requests++;
    assert.equal(url, 'https://mac.test/drum/drill/sound');
    assert.equal(body, wav);
    assert.ok(signal instanceof AbortSignal);
    return reply();
  });
  assert.equal(await drillSound(null, wav, true), wav);
  assert.equal(await drillSound(connection, wav, false), wav);
  assert.equal(requests, 0);
  const encoded = await drillSound(connection, wav, true);
  assert.deepEqual([encoded.type, await encoded.text(), requests], ['audio/mp4', 'm4a', 1]);
  for (const failure of [
    () => { throw new TypeError('offline'); },
    () => new Response(null, { status: 502 }),
    () => new Response('wrong format'),
  ]) {
    reply = failure;
    assert.equal(await drillSound(connection, wav, true), wav);
  }
  assert.equal(requests, 4);
});

test('읽은 마디를 빈틈 없는 칸으로 만들고 긴 쉼표는 칸 묶음으로 둔다', () => {
  const result = linesFromScore({ bpm: 112, beats: 4, lines: [line(0.3, [4, 3, 1]), line(0.45), line(0.6, [8])] }, pages);
  const [rest, plain, long] = result.lines;
  assert.deepEqual([rest.count, rest.groups, plain.count, plain.groups, long.count, long.groups], [8, [4, 3, 1], 4, undefined, 8, undefined]);
  for (const { x, w, cells, count } of result.lines) {
    assert.equal(cells.length, count);
    near(cells[0].x, x);
    cells.slice(1).forEach((cell, i) => near(cell.x, cells[i].x + cells[i].w));
    near(cells.at(-1).x + cells.at(-1).w, x + w);
  }
  near(rest.x, 0.065);
  assert.deepEqual([result.bpm, result.beats, result.dropped, result.emptyPages], [112, 4, 0, 1]);
});

test('가까운 줄의 상자는 겹치지 않고, 읽는 순서로 놓는다', () => {
  const { lines } = linesFromScore({ lines: [line(0.37), line(0.3), line(0.02, [1, 1], { page: 2 })] }, pages);
  assert.deepEqual(lines.map(({ pageId }) => pageId), ['p1', 'p1', 'p2']);
  assert.ok(lines[0].y + lines[0].h <= lines[1].y + 1e-9);
  assert.ok(lines[0].y < 0.3 && lines[1].y + lines[1].h > 0.42);
});

test('반복 기호는 마디의 앞이나 뒤에 붙이고, 겹치는 기호는 확인하게 한다', () => {
  const marked = line(0.3, [1, 2]);
  marked.measures[0].marks = ['start', 'segno', 'segno', 'nonsense'];
  marked.measures[1].marks = ['repeat', 'ds', 'dc'];
  const [found] = linesFromScore({ lines: [marked] }, pages).lines;
  assert.deepEqual(found.marks, [{ bar: 0, kind: 'start' }, { bar: 0, kind: 'segno' }, { bar: 2, kind: 'repeat', times: 2 }, { bar: 2, kind: 'ds' }]);
  assert.equal(found.unsure, '반복 기호가 헷갈려요');
});

test('확실하지 않은 줄을 알려 준다', () => {
  const uneven = line(0.45);
  uneven.measures[0].right = uneven.measures[1].left = 0.55;
  uneven.measures[1].right = uneven.measures[2].left = 0.6;
  const gap = line(0.6);
  gap.measures[1].left += 0.05;
  const { lines } = linesFromScore({ lines: [line(0.1, undefined, { unsure: '기둥과 헷갈려요' }), line(0.2), line(0.3), uneven, gap, line(0.95)] }, pages);
  assert.deepEqual(lines.map(({ unsure }) => unsure), ['기둥과 헷갈려요', '', '', '마디 폭이 다른 줄과 달라요', '마디 사이가 비어 있어요', '바로 위에 빠진 줄이 있을 수 있어요']);
});

test('쓸 수 없는 줄과 빠르기는 버린다', () => {
  const bad = [line(0.3, undefined, { page: 3 }), line(1.2), line(0.3, []), line(0.3, [0]), line(0.3, [65]), line(0.3, undefined, { measures: null }), null];
  const result = linesFromScore({ bpm: 500, beats: 17, lines: bad }, pages);
  assert.deepEqual([result.lines, result.bpm, result.beats, result.dropped], [[], null, null, bad.length]);
  assert.deepEqual(linesFromScore(null, pages).lines, []);
});

const connection = { endpoint: 'https://server.example/drum/mp3', key: 'k' };
async function job(t, replies, signal, path = 'score') {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options]);
    const next = replies.shift();
    if (!next) throw new TypeError('offline');
    return new Response(JSON.stringify(next[1]), { status: next[0] });
  });
  return { calls, result: runJob(connection, path, { pages: [] }, signal, { every: 1 }) };
}
const ok = [200, {}];
const started = [202, { job: 'abc' }];

for (const path of ['score', 'sheetnotes']) {
  for (const method of ['GET', 'POST']) {
    test(`${path}의 ${method}가 한 번 끊겨도 일을 끝까지 읽는다`, async (t) => {
      const done = { state: 'done' };
      const replies = method === 'GET' ? [null, ok, started] : [ok, null, started];
      const { calls, result } = await job(t, [...replies, [200, done]], undefined, path);
      assert.deepEqual(await result, done);
      assert.deepEqual(calls.map(([, options]) => options.method ?? 'GET'),
        method === 'GET' ? ['GET', 'GET', 'POST', 'GET'] : ['GET', 'POST', 'POST', 'GET']);
      if (method === 'POST') assert.equal(calls[1][1].body, calls[2][1].body);
    });
  }
}

test('일을 맡기고 끝날 때까지 묻는다. 잠깐 끊겨도 이어서 묻는다', async (t) => {
  const { calls, result } = await job(t, [ok, started, [200, { state: 'running' }], null, [200, { state: 'done', score: 1 }]]);
  assert.deepEqual(await result, { state: 'done', score: 1 });
  assert.deepEqual(calls.map(([url]) => url.replace('https://server.example/drum/', '')), ['score', 'score', 'score/abc', 'score/abc', 'score/abc']);
  assert.ok(calls.every(([url, options]) => options.headers['X-Key'] === 'k' && !url.includes('k#')));
});

test('안 되는 까닭을 말하고 손으로 하라고 알린다', async (t) => {
  for (const [replies, message, status] of [
    [[], /맥에 연결할 수 없습니다/],
    [[[401, {}]], /연결 코드가 맞지 않습니다/, 401],
    [[[404, {}]], /옛 버전/, 404],
    [[ok, [413, {}]], /너무 큽니다/, 413],
    [[ok, [429, {}]], /다른 악보/, 429],
    [[ok, started, [200, { state: 'failed', reason: 'quota', resetsAt: Date.now() / 1000 + 60 }]], /한도가 찼습니다.*부터 다시/],
    [[ok, started, [200, { state: 'failed', reason: 'quota', resetsAt: null }]], /한도가 풀린 뒤/],
    [[ok, started, [200, { state: 'failed', reason: 'timeout' }]], /너무 오래/],
    [[ok, started, [200, { state: 'failed', reason: 'login' }]], /로그인이 풀렸습니다/],
    [[ok, started, [404, {}]], /읽지 못했습니다/, 404],
    [[ok, started], /맥에 연결할 수 없습니다/],
  ]) {
    const { result } = await job(t, replies);
    await assert.rejects(result, (error) => message.test(error.message) && error.message.endsWith('직접 표시해도 됩니다.') && error.status === status);
  }
});

test('취소하면 묻기를 멈춘다', async (t) => {
  const abort = new AbortController();
  const { result } = await job(t, [ok, started], abort.signal);
  abort.abort();
  await assert.rejects(result, { name: 'AbortError' });
});

test('첫 연결을 다시 시도하기 전에 취소할 수 있다', async (t) => {
  const abort = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    setTimeout(() => abort.abort(), 0);
    throw new TypeError('offline');
  });
  await assert.rejects(runJob(connection, 'sheetnotes', {}, abort.signal, { every: 1000 }), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 1);
});

// 120 BPM, 한 마디 2초. 첫 박은 first, 네 마디마다 크기가 바뀐다.
function song(first, counts, tail) {
  const fps = 100;
  const bars = counts.reduce((a, b) => a + b, 0);
  const duration = Math.max(0, first) + bars * 2 + tail;
  const peaks = new Float32Array(Math.round(duration * fps));
  const strength = new Float32Array(peaks.length);
  let at = first;
  counts.forEach((count, i) => {
    peaks.fill(i % 2 ? 0.9 : 0.2, Math.max(0, Math.round(at * fps)), Math.round((at + count * 2) * fps));
    at += count * 2;
  });
  for (let beat = first; beat < duration; beat += 0.5) if (beat >= 0) strength[Math.round(beat * fps)] = 1;
  return [peaks, strength, fps, counts, { bpm: 120, beats: 4 }, duration];
}

test('긴 전주와 후주, 못갖춘마디에서도 유일한 첫 박을 짐작한다', () => {
  const near2 = (a, b) => assert.ok(a !== null && Math.abs(a - b) < 0.1, `${a} != ${b}`);
  near2(guessFirst(...song(1.5, [4, 4, 4, 4], 0.5), false), 1.5);
  near2(guessFirst(...song(-1, [1, 4, 4, 4], 1), true), -1);
  assert.ok(guessFirst(...song(-1, [1, 4, 4, 4], 1), false) >= 0);
  near2(guessFirst(...song(1.5, [4, 4, 4, 4], 20), false), 1.5);
  const long = song(13.5, [4, 3, 5, 4], 19);
  long[0].fill(0.07, 0, 1350);
  long[0].fill(0.08, 4550);
  for (let i = 21; i < 1350; i += 54) long[1][i] = 10;
  for (let i = 4567; i < long[1].length; i += 56) long[1][i] = 10;
  near2(guessFirst(...long, false), 13.5);
  assert.equal(guessFirst(...song(1.5, [4], 0.5), false), null);
  const short = song(1.5, [4, 4], 0);
  short[5] = 10;
  assert.equal(guessFirst(...short, false), null);
});

test('무음이거나 비슷한 시작이 여럿이면 첫 박을 짐작하지 않는다', () => {
  const [peaks, strength, ...timing] = song(0, [4, 4, 4], 20);
  peaks.fill(0.2);
  assert.equal(guessFirst(peaks, strength, ...timing, false), null);
  peaks.fill(0);
  strength.fill(0);
  assert.equal(guessFirst(peaks, strength, ...timing, false), null);
});

test('드릴은 파일을 그대로 보내고, 드릴 말로 알리고, 시간이 지나 깨어나도 한 번 더 묻는다', async (t) => {
  const connection = { endpoint: 'https://server.example/drum/mp3', key: 'k' };
  const sent = [];
  let ready = { ready: true, busy: null, max: 10 };
  let state = { state: 'done', drill: { drills: [] } };
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    sent.push({ url, ...options });
    if (options.method === 'POST') return Response.json({ job: 'a' }, { status: 202 });
    return Response.json(url.endsWith('/drill') ? ready : state);
  });
  const file = new Blob(['video']);
  assert.deepEqual(await runJob(connection, 'drill', file, undefined, { every: 1, limit: 0 }), state);
  const post = sent.find(({ method }) => method === 'POST');
  assert.equal(post.url, 'https://server.example/drum/drill');
  assert.equal(post.body, file);
  assert.equal(post.headers['Content-Type'], 'application/octet-stream');
  await assert.rejects(runJob(connection, 'drill', new Blob(['x'.repeat(11)]), undefined, { every: 1 }), /500MB/);
  ready = { ...ready, busy: 'score' };
  await assert.rejects(runJob(connection, 'drill', file, undefined, { every: 1 }), /다른 일/);
  ready = { ...ready, busy: 'drill' };
  state = { state: 'failed', reason: 'private' };
  await assert.rejects(runJob(connection, 'drill', { url: 'x' }, undefined, { every: 1 }), (error) =>
    /영상 파일 고르기/.test(error.message) && !error.message.includes('줄을 직접'));
  state = { state: 'failed', reason: 'big' };
  await assert.rejects(runJob(connection, 'drill', { url: 'x' }, undefined, { every: 1 }), (error) => error.final && /링크의 영상이 너무/.test(error.message));
  // 맡긴 일의 이름을 알려 주고, 그 이름으로는 올리지 않고 이어 묻는다.
  state = { state: 'done', drill: { drills: [] } };
  const jobs = [];
  await runJob(connection, 'drill', file, undefined, { every: 1, onJob: (job) => jobs.push(job) });
  assert.deepEqual(jobs, ['a']);
  sent.length = 0;
  assert.deepEqual(await runJob(connection, 'drill', null, undefined, { every: 1, job: 'kept' }), state);
  assert.deepEqual(sent.map(({ url, method }) => [url, method]), [['https://server.example/drum/drill/kept', undefined]]);
  sent.length = 0;
  await cancelDrill(connection, 'kept');
  assert.deepEqual([sent[0].url, sent[0].method, sent[0].headers['X-Key']], ['https://server.example/drum/drill/kept/cancel', 'POST', 'k']);
  state = { state: 'running', step: 'ai' };
  const steps = [];
  await assert.rejects(runJob(connection, 'drill', file, undefined, { every: 1, limit: 5, onStep: (step) => steps.push(step) }), /너무 오래/);
  assert.ok(steps.includes('ai'));
});

test('드릴 링크는 유튜브·쇼츠·인스타 게시물만 받는다', () => {
  for (const link of ['https://youtu.be/abc', 'https://www.youtube.com/shorts/abc', 'https://www.instagram.com/reel/A_b-1/?igsh=x', 'https://instagram.com/p/abc', 'https://www.instagram.com/reels/abc']) {
    assert.ok(isDrillLink(link), link);
  }
  for (const link of ['http://instagram.com/reel/a', 'https://instagram.com/someone', 'https://instagram.com.example/reel/a', 'https://x@instagram.com/reel/a', 'https://example.com/reel/a']) {
    assert.ok(!isDrillLink(link), link);
  }
  assert.ok(!isYouTubeLink('https://instagram.com/reel/a'), '반주 받기는 유튜브만');
});

test('채보는 업로드 전에 크기를 검사하고, 이어 받을 때 원곡을 다시 보내지 않는다', async (t) => {
  const connection = { endpoint: 'https://mac.test/drum/mp3', key: 'test' };
  const sent = [];
  let state = Response.json({ state: 'running', step: 'hits' });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    sent.push({ url, ...options });
    return url.endsWith('/chart') ? Response.json({ max: 3 }) : state.clone();
  });
  await assert.rejects(runJob(connection, 'chart', new Blob(['four'])), { status: 413 });
  assert.equal(sent.length, 1);
  const steps = [];
  const result = await runJob(connection, 'chart', null, undefined, {
    job: 'kept', every: 1, onStep: (step) => {
      steps.push(step);
      state = Response.json({ state: 'done', chart: { bars: [] } });
    },
  });
  assert.deepEqual(steps, ['hits']);
  assert.deepEqual(result.chart, { bars: [] });
  assert.ok(sent.slice(1).every(({ url, body }) => url.endsWith('/chart/kept') && body === undefined));
  state = new Response(null, { status: 404 });
  await assert.rejects(runJob(connection, 'chart', null, undefined, { job: 'gone', every: 1 }), { status: 404, final: true });
});
