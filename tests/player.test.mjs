import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { beatMap, clickTimes, createPlayer, mixVolumes } from '../player.js';
import { audio, leadOf, setMasterVolume } from '../sound.js';
import { countIn, endSec, linesOf, requiredCountIn } from '../timing.js';

class FakeVideo extends EventTarget {
  duration = 20;
  playbackRate = 1;
  preservesPitch = false;
  current = 0;
  seeking = false;
  ended = false;
  seeks = [];
  plays = 0;

  get currentTime() { return this.current; }
  set currentTime(sec) {
    this.current = sec;
    this.seeking = true;
    this.ended = false;
    this.seeks.push(sec);
  }

  finishSeek() {
    this.seeking = false;
    this.dispatchEvent(new Event('seeked'));
  }

  async play() { this.plays++; }
  pause() {}
  load() {}
  removeAttribute() { delete this.src; }
  hasAttribute() { return this.src !== undefined; }
  cloneNode() { return new FakeVideo(); }
  replaceWith() {}
}

function setup(t, onStop, parts) {
  const document = Object.assign(new EventTarget(), { hidden: false });
  const frames = new Map();
  const timers = new Map();
  const globals = [];
  let nextId = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    timers.set(++nextId, { callback, ms });
    return nextId;
  });
  t.mock.method(globalThis, 'clearTimeout', (id) => timers.delete(id));
  for (const [name, value] of Object.entries({
    document,
    requestAnimationFrame: (callback) => {
      frames.set(++nextId, callback);
      return nextId;
    },
    cancelAnimationFrame: (id) => frames.delete(id),
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    globals.push([name, previous]);
  }

  const video = new FakeVideo();
  const counts = [];
  const times = [];
  const errors = [];
  const player = createPlayer(video, {
    onTime: (sec) => times.push(sec),
    onCount: (count) => counts.push(count),
    onError: (message) => errors.push(message),
    onStop, ...parts,
  });
  t.after(() => {
    player.destroy();
    for (const [name, previous] of globals) {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    }
  });
  const media = new Blob(['media'], { type: 'audio/mpeg' });
  player.load(media);
  return {
    video, player, counts, times, errors, media, timers, document,
    frame(sec) {
      video.current = sec;
      for (const [id, callback] of [...frames]) {
        frames.delete(id);
        callback(0);
      }
    },
    fireTimer() {
      const [id, { callback }] = timers.entries().next().value;
      timers.delete(id);
      callback();
    },
  };
}

const loop = { a: 2, b: 20, rate: 0.7, prepSec: 0 };
const flushEvents = () => new Promise((resolve) => setImmediate(resolve));

for (const { label, seek, prepSec } of [
  { label: 'A 탐색만', seek: true, prepSec: 0 },
  { label: '준비 시간만', seek: false, prepSec: 1 },
  { label: 'A 탐색과 준비 시간', seek: true, prepSec: 2 },
]) {
  test(`${label}: 비동기 대기 전에 play를 동기 호출하고 즉시 일시정지한다`, async (t) => {
    const { player, video, timers, fireTimer, errors } = setup(t);
    const calls = [];
    let rejectFirstPlay;
    t.mock.method(video, 'play', () => {
      calls.push('play');
      if (calls.length > 1) return Promise.resolve();
      return new Promise((_, reject) => { rejectFirstPlay = reject; });
    });
    t.mock.method(video, 'pause', () => {
      calls.push('pause');
      rejectFirstPlay?.(new DOMException('Playback interrupted', 'AbortError'));
    });
    if (!seek) video.current = loop.a;
    player.setLoop({ ...loop, prepSec });

    const playing = player.play();
    assert.deepEqual(calls, ['play', 'pause']);
    if (seek) {
      await flushEvents();
      assert.deepEqual(calls, ['play', 'pause']);
      video.finishSeek();
    }
    if (prepSec) {
      await flushEvents();
      assert.deepEqual(calls, ['play', 'pause']);
      assert.deepEqual([...timers.values()].map(({ ms }) => ms), [prepSec * 1000]);
      fireTimer();
    }
    await playing;
    assert.deepEqual(calls, ['play', 'pause', 'play']);
    assert.deepEqual(errors, []);
  });
}

test('B 프레임 두 번과 늦은 ended에서 한 번만 집계하고 한 번만 탐색한다', async (t) => {
  const { player, video, counts, times, frame } = setup(t);
  player.setLoop(loop);
  const playing = player.play();
  video.finishSeek();
  await playing;
  assert.equal(video.preservesPitch, true);
  assert.equal(video.playbackRate, 0.7);
  frame(19.9);
  assert.equal(times.at(-1), 19.9);

  frame(20);
  frame(20);
  video.ended = true;
  video.dispatchEvent(new Event('ended'));
  assert.deepEqual(counts.filter(Boolean), [1]);
  assert.deepEqual(video.seeks, [2, 2]);
  assert.equal(video.plays, 2);

  video.current = 2;
  video.ended = false;
  video.finishSeek();
  await flushEvents();
  assert.equal(video.plays, 3);
});

test('프레임보다 곡 끝 이벤트가 먼저 와도 같은 경로로 반복한다', async (t) => {
  const { player, video, counts, frame } = setup(t);
  player.setLoop(loop);
  const playing = player.play();
  video.finishSeek();
  await playing;

  video.current = video.duration - 0.001;
  video.ended = true;
  video.dispatchEvent(new Event('ended'));
  frame(20);
  assert.deepEqual(counts.filter(Boolean), [1]);
  assert.deepEqual(video.seeks, [2, 2]);
});

test('최초와 A 복귀 후 2초를 기다리고 일시정지 재개는 즉시 재생한다', async (t) => {
  const { player, video, frame, timers, fireTimer } = setup(t);
  player.setLoop({ ...loop, prepSec: 2 });
  const playing = player.play();
  assert.equal(timers.size, 0);
  video.finishSeek();
  await flushEvents();
  assert.deepEqual([...timers.values()].map(({ ms }) => ms), [2000]);
  assert.equal(video.plays, 1);
  fireTimer();
  await playing;
  assert.equal(video.plays, 2);

  frame(20);
  assert.equal(timers.size, 0);
  video.finishSeek();
  await flushEvents();
  assert.deepEqual([...timers.values()].map(({ ms }) => ms), [2000]);
  fireTimer();
  await flushEvents();
  assert.equal(video.plays, 3);

  frame(3);
  player.pause();
  await player.play();
  assert.equal(timers.size, 0);
  assert.equal(video.plays, 4);
  assert.equal(video.currentTime, 3);
});

test('문서가 숨겨진 뒤 늦은 seeked가 와도 재생하지 않는다', async (t) => {
  const onStop = t.mock.fn();
  const { player, video, document, frame } = setup(t, onStop);
  player.setLoop(loop);
  const playing = player.play();
  video.finishSeek();
  await playing;
  frame(20);

  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(player.playing, false);
  assert.equal(onStop.mock.callCount(), 1);
  document.hidden = false;
  video.finishSeek();
  await flushEvents();
  assert.equal(video.plays, 2);
});

test('준비 중 일시정지하면 대기를 취소하고 다시 누를 때 바로 재생한다', async (t) => {
  const { player, video, timers } = setup(t);
  player.setLoop({ ...loop, prepSec: 2 });
  const playing = player.play();
  video.finishSeek();
  await flushEvents();
  assert.equal(timers.size, 1);
  player.pause();
  await playing;
  assert.equal(timers.size, 0);
  assert.equal(video.plays, 1);
  await player.play();
  assert.equal(video.plays, 2);
});

test('일시정지와 속도 변경은 횟수를 유지하고 A/B나 곡을 바꾸면 초기화한다', async (t) => {
  const { player, video, counts, frame, media } = setup(t);
  player.setLoop(loop);
  const playing = player.play();
  video.finishSeek();
  await playing;
  frame(20);
  video.finishSeek();
  await flushEvents();
  player.pause();
  player.setLoop({ ...loop, rate: 0.8 });
  assert.equal(video.playbackRate, 0.8);
  assert.equal(counts.at(-1), 1);

  player.setLoop({ ...loop, b: 18 });
  assert.equal(counts.at(-1), 0);
  await player.play();
  frame(18);
  assert.equal(counts.at(-1), 1);
  player.load(media);
  assert.equal(counts.at(-1), 0);
  video.finishSeek();
  await flushEvents();
  assert.equal(video.plays, 4);
});

test('반복 범위 밖으로 직접 탐색해도 횟수가 늘지 않는다', async (t) => {
  const { player, video, counts, times, frame } = setup(t);
  player.setLoop({ ...loop, b: 10 });
  const playing = player.play();
  video.finishSeek();
  await playing;
  player.seek(12);
  video.finishSeek();
  frame(12);
  assert.equal(times.at(-1), 12);
  assert.deepEqual(counts.filter(Boolean), []);
});

test('미디어 오류에는 지원 형식을 안내한다', (t) => {
  const { video, errors } = setup(t);
  video.dispatchEvent(new Event('error'));
  assert.match(errors.at(-1), /MP3.*MP4.*H\.264.*AAC/);
});

test('변환본을 못 열면 원래 음악으로 한 번만 다시 열고, 그것도 안 되면 알린다', (t) => {
  let stops = 0;
  const { player, video, errors } = setup(t, () => { stops++; });
  const opened = [];
  t.mock.method(URL, 'createObjectURL', (blob) => { opened.push(blob.type); return `blob:${opened.length}`; });
  player.load(new Blob([], { type: 'video/quicktime' }), new Blob([], { type: 'audio/mpeg' }));
  player.setLoop({ a: 2, b: 6, rate: 0.6, prepSec: 0 });
  void player.play();
  video.playbackRate = 1;
  video.dispatchEvent(new Event('error'));
  assert.deepEqual(opened, ['video/quicktime', 'audio/mpeg']);
  assert.equal(video.src, 'blob:2');
  assert.equal(video.playbackRate, 0.6);
  assert.equal(player.playing, false);
  assert.equal(stops, 1);
  assert.deepEqual(errors, []);
  video.dispatchEvent(new Event('error'));
  assert.equal(opened.length, 2);
  assert.equal(errors.length, 1);
});

const bars = [1, 2, 3.5].map((start) => ({ start, end: null, joinsNext: true }));

test('메트로놈의 박과 곡 시각을 마디로 잇는다', () => {
  const map = beatMap(bars, 4, 20);
  assert.equal(map.total, 12);
  assert.deepEqual([0, 4, 6, 8, 12].map(map.time), [1, 2, 2.75, 3.5, 5]);
  assert.deepEqual([0, 1, 2, 2.75, 3.5, 5, 9].map(map.beat), [0, 0, 4, 6, 8, 12, 12]);
  assert.equal(map.beat(1.996), 4, 'Safari가 몇 ms 앞을 알려 줘도 그 박부터');
  const times = clickTimes(bars, 2, 20);
  assert.deepEqual(times.map(({ time }) => time), [1, 1.5, 2, 2.75, 3.5, 4.25]);
  assert.deepEqual(times.map(({ beat }) => beat), [0, 1, 0, 1, 0, 1]);
  assert.deepEqual(times.map(({ bar }) => bar), [0, 0, 1, 1, 2, 2]);
  // BPM을 아는 곡은 전주에도 같은 간격으로 이어 친다.
  const late = [5, 7, 9].map((start) => ({ start, end: null, joinsNext: true }));
  const intro = clickTimes(late, 4, 20, 1, true).filter(({ time }) => time < 5);
  assert.deepEqual(intro.map(({ time }) => time), [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5]);
  assert.deepEqual(intro.map(({ beat }) => beat), [2, 3, 0, 1, 2, 3, 0, 1, 2, 3]);
  assert.deepEqual(intro.map(({ bar }) => bar), [-3, -3, -2, -2, -2, -2, -1, -1, -1, -1]);
  assert.equal(clickTimes(late, 4, 20)[0].time, 5);
  const split = clickTimes(bars, 2, 20, 2);
  assert.deepEqual(split.slice(4, 8), [2, 2.375, 2.75, 3.125].map((time, i) => ({ time, beat: i >> 1, part: i % 2, split: 2, bar: 1 })));
});

function loopParts(t, loads = true, slow = false) {
  class FakeContext { state = 'running'; currentTime = 0; baseLatency = 0; async resume() { this.currentTime += 0.001; } async close() {} }
  globalThis.AudioContext ??= FakeContext;
  const calls = [];
  let hooks;
  let ready;
  let finish;
  const gate = new Promise((resolve) => { finish = resolve; });
  let at = 0;
  const looper = {
    load: async () => loads, unload() {},
    prepare: async (range) => { if (slow) await gate; ready = range; calls.push(['prepare', range.rate]); return true; },
    ready: (range) => ready?.a === range.a && ready.b === range.b && ready.rate === range.rate,
    start(from) { at = from; calls.push(['start', from]); },
    stop() { calls.push(['stop']); },
    get time() { return at; },
  };
  return { calls, finish, wrap: () => hooks.onWrap(), move: (sec) => { at = sec; }, parts: {
    createLooper: (given) => { hooks = given; return looper; },
  } };
}

for (const failure of ['decode', 'start', 'stream', 'media']) {
  test(`저장한 연습: ${failure} 실패 뒤에도 같은 재생에서 메트로놈을 친다`, async (t) => {
    loopParts(t);
    let decoded;
    const loading = new Promise((resolve) => { decoded = resolve; });
    const starts = [];
    const follows = [];
    const soundOptions = [];
    const playingFrom = [];
    let looperHooks;
    let failures = 0;
    let ready = false;
    let volume;
    const { player, video, errors } = setup(t, undefined, {
      onStart: (from) => playingFrom.push(from),
      onMixFallback: () => failures++,
      createLooper(hooks) {
        looperHooks = hooks;
        return {
          load: () => loading,
          unload() {},
          prepare: async () => ready = true,
          ready: () => ready,
          start() {
            if (failure === 'start') throw new Error('시험용 재생 실패');
          },
          stop() {},
          anchor: { a: 0, b: 20, at: 0, rate: 1, loop: false },
          time: 2.5,
        };
      },
      createMetronome: () => ({
        beat: 5,
        stop() {}, setLoop() {},
        setVolume(value) { volume = value; },
        setSound(id, options) { soundOptions.push({ id, options }); return Promise.resolve(); },
        follow() { follows.push(volume); return true; },
        start(options) { starts.push({ ...options, volume }); return true; },
      }),
    });
    const bars = [{ start: 2, end: 3 }, { start: 3, end: 4 }];
    const media = new Blob(['오디오'], { type: 'audio/wav' });
    player.load(media, null, media);
    video.current = 2;
    player.setMetronome({ bars, bpm: 240, beats: 4, split: 1, mixed: true, fallbackDuration: 4 });
    player.setVolumes({ music: 1, click: 1 });
    await player.setSound('cowbell', { fallback: true });
    await player.play();
    assert.equal(player.playing, true);
    assert.deepEqual(starts, []);
    if (failure === 'media') {
      video.duration = NaN;
      video.error = { code: 4 };
      video.dispatchEvent(new Event('error'));
    }
    decoded(failure !== 'decode');
    await flushEvents();
    if (failure === 'stream') {
      assert.deepEqual(follows, [0.5]);
      looperHooks.onError();
    } else assert.deepEqual(follows, []);
    assert.equal(failures, 1);
    assert.equal(player.playing, true);
    assert.deepEqual(starts, [{ bpm: 240, beats: 4, split: 1, from: failure === 'stream' ? 2 : 0, at: undefined, volume: 1 }]);
    assert.deepEqual(soundOptions, [{ id: 'cowbell', options: { fallback: true } }]);
    assert.deepEqual(playingFrom, [2]);
    assert.deepEqual(errors, []);
    assert.equal(video.plays, 0, '실패 후 음악만 재생하지 않는다');
    assert.equal(player.time, 3.25);
  });
}

test('전체 음량을 내릴 때만 다른 video를 연결하고 100%에서 원래 video로 돌아온다', async (t) => {
  loopParts(t);
  const context = audio();
  const routed = [];
  let active;
  let starts = 0;
  const { player, video, timers, errors } = setup(t, undefined, {
    onMediaChange: (next) => { active = next; },
    onStart: () => starts++,
  });
  const output = {
    gain: { value: 1, setTargetAtTime(value) { this.value = value; } },
    connect() {},
  };
  context.createGain = () => output;
  context.createMediaElementSource = (element) => ({
    context,
    connect(node) { routed.push({ element, node }); },
    disconnect() {},
  });
  t.after(() => {
    delete context.createGain;
    delete context.createMediaElementSource;
    setMasterVolume(1);
  });
  player.setLoop({ a: null, b: null, rate: 0.8, prepSec: 0 });
  await player.play();
  assert.equal(routed.length, 0);
  assert.equal(video.plays, 1);

  video.current = 3;
  setMasterVolume(0.35);
  player.updateOutput();
  assert.deepEqual(routed, [{ element: active, node: output }]);
  assert.notEqual(active, video);
  assert.deepEqual([active.src, active.currentTime, active.playbackRate, output.gain.value], [video.src, 3, 0.8, 0.35]);
  for (const { callback, ms } of timers.values()) if (ms === 10) callback();
  await flushEvents();

  setMasterVolume(0);
  player.updateOutput();
  assert.equal(output.gain.value, 0);
  assert.equal(active.plays, 1);

  active.current = 4;
  setMasterVolume(1);
  player.updateOutput();
  assert.equal(active, video);
  assert.deepEqual([video.currentTime, video.playbackRate, video.plays], [4, 0.8, 2]);

  setMasterVolume(0.5);
  player.updateOutput();
  assert.equal(active, routed[0].element);
  assert.equal(routed.length, 1, '같은 video에는 소스 노드를 다시 만들지 않는다');
  assert.equal(starts, 1, '음량을 바꿔도 연습을 다시 시작하지 않는다');
  active.current = 5;
  player.pause();
  setMasterVolume(1);
  player.updateOutput();
  assert.equal(active, video);
  assert.equal(video.currentTime, 5);
  assert.equal(player.playing, false);
  assert.deepEqual(errors, []);
});

test('쉬는 마디 설정은 재생용 메트로놈에만 가고 들어가기 전에는 네 박을 다 친다', async (t) => {
  loopParts(t); // 손으로 돌리는 소리 장치
  const rests = [];
  const leads = [];
  let made = 0;
  const { player, timers, fireTimer } = setup(t, undefined, {
    onLead: (beat) => leads.push(beat),
    createMetronome({ onBeat }) {
      const id = made++;
      let quiet = false;
      return {
        setRest(on, off) { rests.push([id, on, off]); quiet = Boolean(off); },
        setVolume() {},
        stop() {},
        follow({ clicks }) {
          if (!quiet) clicks.forEach((_, i) => onBeat(i));
        },
      };
    },
  });
  player.setRest(2, 2);
  const playing = player.play(() => ({ from: 0, length: 2, times: [0, 0.5, 1, 1.5] }));
  await flushEvents();
  if ([...timers.values()].some(({ ms }) => ms === 10)) fireTimer();
  await flushEvents();
  assert.equal(made, 2);
  player.setRest(3, 1);
  assert.deepEqual(rests, [[0, 2, 2], [0, 3, 1]]);
  assert.deepEqual(leads, [1, 2, 3, 4]);
  assert.equal(player.playing, true);
  player.pause();
  await playing;
});

test('필수 카운트인을 못 치면 음악과 반복 기록을 시작하지 않는다', async (t) => {
  loopParts(t);
  let starts = 0;
  const priming = [];
  const { player, video, errors, counts, timers, fireTimer } = setup(t, undefined, {
    onStart: () => starts++,
    createMetronome: () => ({ setVolume() {}, stop() {}, follow: () => false }),
  });
  t.mock.method(video, 'play', async () => { priming.push(video.muted); });
  player.setLoop({ ...loop, requireLead: true });
  await player.play();
  assert.match(errors.at(-1), /마디 길이/);
  const lead = () => ({ from: 2, length: 1, times: [0, 0.25, 0.5, 0.75] });
  const playing = player.play(lead);
  await flushEvents();
  if ([...timers.values()].some(({ ms }) => ms === 10)) fireTimer();
  await playing;
  assert.match(errors.at(-1), /메트로놈 소리/);
  assert.deepEqual(priming, [true]);
  assert.equal(player.playing, false);
  assert.equal(starts, 0);
  assert.ok(counts.every((count) => count === 0));
  setMasterVolume(0);
  try {
    await player.play(lead);
    assert.match(errors.at(-1), /전체 음량이 0/);
    assert.deepEqual(priming, [true]);
  } finally {
    setMasterVolume(1);
  }
});

test('전주가 있는 곡은 메트로놈만 들을 때 0초·첫 마디·반복 모두 한 박 뒤에 들어간다', async (t) => {
  loopParts(t);
  const tempo = { bpm: 116, beats: 4 };
  const bars = [{ start: 0.298, joinsNext: true }, { start: 2.367, end: 4.436 }];
  const countsOff = [];
  const starts = [];
  const { player, video, timers, fireTimer, errors } = setup(t, undefined, {
    createMetronome: () => ({
      beat: 0,
      setVolume() {}, setLoop() {}, stop() {},
      follow({ clicks, anchor }) { countsOff.push({ clicks, anchor }); return true; },
      start(options) { starts.push(options); return true; },
    }),
  });
  player.setMetronome({ bars, ...tempo, split: 1, mixed: false, tempo: true });
  for (const [from, range, required] of [[0, false, false], [0.298, false, false], [0, true, false], [0, false, true]]) {
    player.setLoop({ a: range ? 0.298 : null, b: range ? 2.367 : null, rate: 1, prepSec: 0, requireLead: required });
    video.current = from;
    const playing = player.play((time) => required ? requiredCountIn(bars, time, video.duration, tempo)
      : countIn(bars, tempo.beats, time, video.duration, tempo));
    await flushEvents();
    for (let i = 0; i < 10 && timers.size; i++) {
      fireTimer();
      await flushEvents();
    }
    await playing;
    const { clicks, anchor } = countsOff.at(-1);
    const first = starts.at(-1);
    assert.equal(clicks.length, 4);
    assert.equal(first.from, 0);
    assert.ok(Math.abs(first.at - anchor.at - clicks.at(-1).time - 0.51725) < 1e-9);
    player.pause();
  }
  assert.equal(countsOff.length, 4);
  assert.equal(starts.length, 4);
  assert.deepEqual(errors, []);
});

test('필수 카운트인은 음악만 모드에서도 재생할 때마다 한 번 치고 각 반복에서는 한 번도 치지 않는다', async (t) => {
  loopParts(t);
  const countsOff = [];
  let volume;
  const { player, video, frame, counts, errors, timers, fireTimer } = setup(t, undefined, {
    createMetronome: () => ({
      setVolume(loud) { volume = loud; },
      stop() {},
      follow({ clicks }) { countsOff.push({ clicks, volume }); return true; },
    }),
  });
  player.setLoop({ ...loop, b: 3, requireLead: true, ramp: { every: 1, step: 0.15, max: 1 } });
  const lead = () => ({ from: 2, length: 1, times: [0, 0.25, 0.5, 0.75] });
  const start = async () => {
    const playing = player.play(lead);
    await flushEvents();
    for (let i = 0; i < 10 && timers.size; i++) {
      fireTimer();
      await flushEvents();
    }
    await playing;
    video.finishSeek();
  };
  await start();
  assert.equal(countsOff.length, 1);
  assert.deepEqual(countsOff[0].clicks.map(({ time }) => time), lead().times);
  assert.ok(countsOff[0].volume > 0);
  frame(3);
  video.finishSeek();
  await flushEvents();
  assert.equal(counts.at(-1), 1);
  assert.equal(video.playbackRate, 0.85);
  assert.equal(countsOff.length, 1);
  player.pause();
  await start();
  assert.equal(countsOff.length, 2);
  assert.deepEqual(errors, []);
});

test('연습 기록은 재생 시작, 직접 옮긴 자리, 저절로 끝난 때를 구분한다', async (t) => {
  const events = [];
  const { player, video } = setup(t, undefined, {
    onStart: (from) => events.push(['시작', from]),
    onSeek: () => events.push(['옮김']),
    onEnd: () => events.push(['끝']),
  });
  await player.play();
  video.current = 2;
  player.pause();
  await player.play();
  player.seek(5);
  video.current = video.duration;
  video.ended = true;
  video.dispatchEvent(new Event('ended'));
  assert.deepEqual(events, [['시작', 0], ['시작', 2], ['옮김'], ['끝']]);
});

test('음악이 준비되면 첫 바퀴부터 틈 없는 반복으로 낸다', async (t) => {
  const { calls, parts } = loopParts(t);
  const { player, video, media } = setup(t, undefined, parts);
  player.load(media, null, media);
  void player.setLoop({ ...loop, b: 10 });
  void player.play();
  assert.equal(player.playing, true, '기다리는 동안에도 멈추기를 누를 수 있다');
  await flushEvents();
  assert.deepEqual(calls.at(-1), ['start', 2]);
  assert.equal(video.currentTime, 2);
});

test('음량을 내려도 반복 준비 중에는 video를 미리 켜기만 한다', async (t) => {
  const { calls, parts, finish, wrap } = loopParts(t, true, true);
  const { player, video, media, counts } = setup(t, undefined, parts);
  const fallback = new FakeVideo();
  t.mock.method(video, 'cloneNode', () => fallback);
  const context = audio();
  const routes = [];
  context.createMediaElementSource = (element) => {
    routes.push(element);
    return { context, connect() {}, disconnect() {} };
  };
  t.after(() => {
    delete context.createMediaElementSource;
    setMasterVolume(1);
  });
  setMasterVolume(0.4);
  player.load(media, null, media);
  player.setLoop({ ...loop, b: 10 });

  const playing = player.play();
  assert.equal(fallback.plays, 1, '누르는 동작 안에서 video를 켜 둔다');
  assert.deepEqual(routes, []);
  player.updateOutput();
  finish();
  await playing;
  assert.deepEqual(calls.at(-1), ['start', 2]);
  wrap();
  assert.equal(counts.at(-1), 1);
  assert.equal(fallback.plays, 1);
  assert.deepEqual(routes, []);
});

test('준비를 기다리는 중에 자리를 옮기면 멈추지 않고 거기서 낸다', async (t) => {
  const { calls, parts, finish } = loopParts(t, true, true);
  const { player, media } = setup(t, undefined, parts);
  player.load(media, null, media);
  player.setLoop({ ...loop, b: 10 });
  void player.play();
  await flushEvents();
  player.seek(6);
  assert.equal(player.playing, true);
  finish();
  await flushEvents();
  assert.deepEqual(calls.at(-1), ['start', 6]);
});

test('준비를 기다리는 중에 멈추면 소리를 내지 않는다', async (t) => {
  const { calls, parts, finish } = loopParts(t, true, true);
  const { player, media } = setup(t, undefined, parts);
  player.load(media, null, media);
  player.setLoop({ ...loop, b: 10 });
  void player.play();
  await flushEvents();
  player.pause();
  finish();
  await flushEvents();
  assert.equal(player.playing, false);
  assert.equal(calls.some(([name]) => name === 'start'), false);
});

test('준비가 늦으면 video로 들어가 다음 바퀴부터 틈 없는 반복으로 갈아타고 멈춘 자리는 video가 기억한다', async (t) => {
  const { calls, wrap, move, parts, finish } = loopParts(t, true, true);
  const { player, video, counts, times, frame, media, timers } = setup(t, undefined, parts);
  player.load(media, null, media);
  player.setLoop({ ...loop, b: 10 });
  const playing = player.play();
  await flushEvents();
  assert.equal(calls.filter(([name]) => name === 'start').length, 0);
  [...timers.values()].find(({ ms }) => ms === 3000).callback();
  await flushEvents();
  video.finishSeek();
  await playing;
  finish();
  await flushEvents();
  assert.equal(calls.filter(([name]) => name === 'start').length, 0, '이번 바퀴는 video로 마친다');
  frame(10);
  assert.deepEqual(calls.at(-1), ['start', 2]);
  assert.equal(counts.at(-1), 1);
  const { plays, seeks: { length } } = video;
  wrap();
  wrap();
  assert.equal(counts.at(-1), 3);
  assert.deepEqual([video.plays, video.seeks.length], [plays, length], '이음매에서 video를 건드리지 않는다');

  move(5);
  frame(10);
  assert.equal(times.at(-1), 5);
  player.setLoop({ ...loop, b: 10, rate: 0.6 });
  assert.deepEqual(calls.at(-1), ['start', 2], '새 빠르기가 준비될 때까지 그대로');
  await flushEvents();
  assert.deepEqual(calls.at(-1), ['start', 5]);
  player.pause();
  assert.equal(video.currentTime, 5);
  assert.equal(player.time, 5);
  void player.play();
  assert.deepEqual(calls.at(-1), ['start', 5]);
  player.setLoop({ a: null, b: null, rate: 0.6, prepSec: 0 });
  assert.equal(player.playing, true);
  assert.equal(video.plays > plays, true, '반복을 끄면 video로 이어진다');
  assert.equal(video.currentTime, 5);
});

test('함께 들을 때만 크기를 따로 바꾸고 더해도 1을 넘지 않는다', (t) => {
  assert.deepEqual(mixVolumes({ music: 1, click: 1 }), { music: 0.5, click: 0.5 });
  assert.deepEqual(mixVolumes({ music: 0.25, click: 0.5 }), { music: 0.25, click: 0.5 });
  assert.deepEqual(mixVolumes({ music: 0, click: 0 }), { music: 0, click: 0 });
  assert.deepEqual(mixVolumes({ music: 1, click: 0.2, max: true }), { music: 0.5, click: 1 });
  assert.deepEqual(mixVolumes({ music: 1, click: 0.2, boom: true }), { music: 0.5, click: 1 });
  assert.deepEqual(mixVolumes({ music: 0, click: 0, max: true }), { music: 0, click: 1 });
  for (let music = 0; music <= 1; music += 0.05) for (let click = 0; click <= 1; click += 0.05) {
    const mix = mixVolumes({ music, click });
    assert.ok(mix.music + mix.click <= 1 + 1e-12);
  }
  const { parts } = loopParts(t);
  const heard = {};
  const { player, media } = setup(t, undefined, {
    createLooper: (hooks) => Object.assign(parts.createLooper(hooks), { setVolume: (value) => { heard.music = value; } }),
    createMetronome: () => ({ stop() {}, setVolume: (value) => { heard.click = value; } }),
  });
  player.load(media, null, media);
  const bars = [{ start: 1, end: null, joinsNext: true }, { start: 3, end: null, joinsNext: true }];
  for (const [mixed, expected] of [[true, { music: 0.2, click: 0.8 }], [false, { music: 1, click: 1 }]]) {
    player.setMetronome({ bars, beats: 4, bpm: 120, split: 1, mixed });
    player.setVolumes({ music: 0.25, click: 1 });
    assert.deepEqual(heard, expected);
  }
});

test('풀기에 실패하면 video로 반복한다', async (t) => {
  const { calls, parts } = loopParts(t, false);
  const { player, video, counts, frame, media } = setup(t, undefined, parts);
  player.load(media, null, media);
  player.setLoop({ ...loop, b: 10 });
  const playing = player.play();
  video.finishSeek();
  await playing;
  await flushEvents();
  frame(10);
  assert.equal(counts.at(-1), 1);
  assert.equal(video.seeks.at(-1), 2);
  assert.equal(calls.some(([name]) => name === 'start'), false);
});

test('빨라지기: 정한 바퀴마다 올리고, 멈췄다 이어 가고, 직접 바꾸면 거기서 다시 센다', async (t) => {
  const { calls, parts, wrap } = loopParts(t);
  const aims = [];
  const rates = [];
  let hooks;
  const { player, media } = setup(t, undefined, { ...parts, onRate: (rate) => rates.push(rate),
    createLooper(given) { hooks = given; return Object.assign(parts.createLooper(given), { stepUp: (rate, laps) => aims.push([rate, laps]) }); } });
  const ramp = { every: 2, step: 0.2, max: 1 };
  player.load(media, null, media);
  player.setLoop({ ...loop, b: 10, rate: 0.7, ramp });
  void player.play();
  await flushEvents();
  assert.deepEqual(aims.at(-1), [0.9, 2]);
  wrap();
  player.pause();
  void player.play();
  await flushEvents();
  assert.deepEqual(aims.at(-1), [0.9, 1], '멈추기 전의 바퀴를 이어 센다');
  hooks.onWrap(0.9);
  assert.deepEqual(rates, [0.9]);
  assert.deepEqual(aims.at(-1), [1, 2], '원래 빠르기를 넘지 않는다');
  wrap();
  player.setLoop({ ...loop, b: 10, rate: 0.5, ramp });
  await flushEvents();
  assert.deepEqual(aims.at(-1), [0.7, 2], '직접 바꾸면 처음부터 센다');
  hooks.onWrap(0.7);
  hooks.onWrap(0.9);
  const { length } = aims;
  hooks.onWrap(1);
  assert.deepEqual(rates, [0.9, 0.7, 0.9, 1]);
  assert.equal(aims.length, length, '다 오르면 더 예약하지 않는다');
  assert.equal(calls.filter(([name]) => name === 'start').length, 3);
});

for (const [name, ramp, wanted] of [['켜면 되돌아가며 배속을 바꾼다', { every: 2, step: 0.2, max: 1 }, [0.7, 0.9, 0.9, 1]], ['끄면 그대로다', undefined, [0.7, 0.7, 0.7, 0.7]]]) {
  test(`빨라지기: video로 돌 때 ${name}`, async (t) => {
    const { parts } = loopParts(t, false);
    const { player, video, frame, media } = setup(t, undefined, parts);
    player.load(media, null, media);
    player.setLoop({ ...loop, b: 10, rate: 0.7, ramp });
    void player.play();
    await flushEvents();
    video.finishSeek();
    await flushEvents();
    const seen = [];
    for (let i = 0; i < 4; i++) {
      frame(10);
      seen.push(video.playbackRate);
      video.finishSeek();
      await flushEvents();
    }
    assert.deepEqual(seen, wanted);
  });
}

test('BPM을 적은 곡은 첫 박을 조금만 당겨도 잘린 첫 마디의 박 간격을 지킨다', () => {
  const bars = [{ start: 0, end: null, joinsNext: true }, { start: 1.9, end: null, joinsNext: true }, { start: 3.9, end: 5.9, joinsNext: true }];
  assert.deepEqual(clickTimes(bars, 4, 10, 1, true).slice(0, 4).map(({ time }) => Math.round(time * 100) / 100), [0.4, 0.9, 1.4, 1.9]);
});

test('첫 박이 1초 앞이면 메트로놈만 들어도 첫 마디는 남은 두 박만 남은 간격으로 친다', () => {
  const bars = [{ start: 0, end: null, joinsNext: true }, { start: 1, end: null, joinsNext: true }, { start: 3, end: 5, joinsNext: true }];
  const map = beatMap(bars, 4, 10, true);
  assert.deepEqual([map.beat(0), map.beat(1), map.time(3)], [2, 4, 0.5]);
  assert.deepEqual(clickTimes(bars, 4, 10, 1, true).slice(0, 3).map(({ time, beat }) => [time, beat]), [[0, 2], [0.5, 3], [1, 0]]);
});

const pickupTempo = { bpm: 116, beats: 4 };
const barLength = 2.068966;
const pickupBeat = barLength / pickupTempo.beats;
const pickupStarts = [[0.350375, 1.359966], [0.345252, 1.486092]];
const pickupBars = (start, next) => [start, next, next + barLength]
  .map((start) => ({ start, pageId: 'page', joinsNext: true }));

function near(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} / ${expected}`);
}

function checkCount({ clicks, anchor }, rate, label) {
  assert.equal(anchor.rate, rate);
  assert.equal(clicks.length, 4);
  const times = clicks.map(({ time }) => anchor.at + time / anchor.rate);
  for (let i = 1; i < times.length; i++) near(times[i] - times[i - 1], pickupBeat / rate, `${label}, 예비 ${i} → ${i + 1}`);
  return times.at(-1);
}

for (const [start, next] of pickupStarts) {
  test(`양수 시각의 짧은 첫 마디 ${start}: 함께 모드의 예비 박과 첫 본박`, async (t) => {
    const { parts } = loopParts(t);
    const followed = [];
    const { player, video, media, timers, fireTimer, errors } = setup(t, undefined, {
      createLooper(hooks) {
        const looper = parts.createLooper(hooks);
        const { prepare, start } = looper;
        looper.prepare = (range) => { looper.range = range; return prepare(range); };
        looper.start = (from, at) => { looper.anchor = { ...looper.range, at }; start(from); };
        return looper;
      },
      createMetronome: () => ({ setVolume() {}, stop() {}, follow(options) { followed.push(options); return true; } }),
    });
    const bars = pickupBars(start, next);
    video.duration = next + 2 * barLength;
    player.load(media, null, media);
    player.setMetronome({ bars, ...pickupTempo, tempo: true, mixed: true, split: 1 });
    for (const rate of [0.75, 1, 1.5]) {
      for (const [label, position, from, barStart] of [
        ['0초', 0, 0, start], ['첫 마디 21ms 전', start - 0.021, start - 0.021, start],
        ['첫 마디 20ms 전', start - 0.02, start, start], ['첫 마디', start, start, start],
        ['둘째 마디', next, next, next], ['끝에서 재시작', video.duration - 0.01, 0, start],
        ['첫 마디 반복', 0, start, start],
      ]) {
        const repeat = label === '첫 마디 반복';
        player.setLoop({ a: repeat ? start : null, b: repeat ? next : null, rate, prepSec: 0, requireLead: repeat });
        video.current = position;
        followed.length = 0;
        const playing = player.play((time) => repeat ? requiredCountIn(bars, time, video.duration, pickupTempo)
          : countIn(bars, pickupTempo.beats, time, video.duration, pickupTempo));
        await flushEvents();
        for (let i = 0; i < 10 && timers.size; i++) {
          fireTimer();
          await flushEvents();
        }
        await playing;
        assert.equal(followed.length, 2, label);
        const [count, song] = followed;
        const lastCount = checkCount(count, rate, label);
        near(song.from, from, label);
        const first = song.clicks.find(({ time }) => time >= song.from - 0.001);
        near(first.time, barStart, `${label}, 첫 본박 위치`);
        near(song.anchor.at + (first.time - song.from) / rate - lastCount, pickupBeat / rate, `${label}, 예비 4 → 첫 본박`);
        player.pause();
      }
    }
    assert.deepEqual(errors, []);
  });

  test(`양수 시각의 짧은 첫 마디 ${start}: 첫 마디만 이어 치기`, async () => {
    // 브라우저에서만 로드되는 앱의 이어 치기 함수에 필요한 의존성만 전달한다.
    const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
    const functions = app.slice(app.indexOf('async function chainParts('), app.indexOf('function stopChainGroup(')) +
      app.slice(app.indexOf('function scheduleChainGroup('), app.indexOf('async function fillChain('));
    const run = { context: { currentTime: 0 }, settings: { mode: 'mixed' }, barOffset: 0 };
    const bars = pickupBars(start, next);
    const calls = [];
    const follow = async (options) => { calls.push(options); return true; };
    run.counter = { follow };
    const { chainParts, scheduleChainGroup } = runInNewContext(`${functions}\n({ chainParts, scheduleChainGroup });`, {
      chain: run,
      repo: { load: async () => ({ song: { mediaId: 'media', tempo: pickupTempo }, bars, assets: [{ id: 'media' }] }) },
      weakRanges: () => [{ first: 0, last: 0 }],
      layoutLines(laid) {
        laid.lines = [{ nums: [1], first: 0, line: 0 }];
        laid.written = [{}];
      },
      sheetPageImages: async () => [],
      createLooper: () => ({ load: async () => true, duration: next + 2 * barLength }),
      clickBpm: () => pickupTempo.bpm,
      crop: () => ({ firstElementChild: {}, append() {} }),
      inkLayer: () => ({}),
      element: () => ({ style: {} }),
      rangeName: () => '',
      passName: () => '',
      linesOf, endSec, leadOf, countIn, clickTimes,
      click: { split: 1 },
      queueMicrotask() {},
    });
    const group = { choice: { weak: true, item: { song: { id: 'song', loop: {} } } }, urls: [], loopers: [], metronome: { follow } };
    group.parts = await chainParts(group, run);
    scheduleChainGroup(run, group);
    assert.equal(calls.length, 2);
    const last = checkCount(calls[0], 1, '이어 치기');
    near(group.start - last, pickupBeat, '이어 치기 예비 4 → 첫 본박');
    near(calls[1].clicks[0].time, 0, '이어 치기 첫 본박');
    near(group.until - group.start, next - start, '이어 치기 재생 길이');
    assert.equal(group.barCount, 1);
  });
}

test('짧은 첫 마디의 전주는 같은 박으로 세고 둘째 마디와 가까운 클릭은 뺀다', () => {
  for (const [start, next] of [...pickupStarts, [1.7, 2.8]]) {
    const bars = pickupBars(start, next);
    const duration = next + 2 * barLength;
    const clicks = clickTimes(bars, 4, duration, 1, true);
    const intro = clicks.filter(({ time }) => time < start);
    assert.equal(intro.length, Math.floor(start / pickupBeat));
    assert.deepEqual(clickTimes(bars, 4, duration, 2, true).filter(({ time }) => time < start), intro);
    const beforeNext = clicks.filter(({ time }) => time >= start && time < next);
    assert.equal(beforeNext.length, 2);
    near(beforeNext[0].time, start, '첫 마디 시작');
    near(beforeNext[1].time, start + pickupBeat, '첫 마디 다음 박');
    near(clicks[intro.length + beforeNext.length].time, next, '둘째 마디 시작');
    for (let i = 0; i < intro.length; i++) near(clicks[i + 1].time - clicks[i].time, pickupBeat, '전주 간격');
    near(clickTimes(bars, 4, duration)[1].time, start + (next - start) / 4, 'BPM 없는 곡');
    near(beatMap(bars, 4, duration, true).time(1), start + (next - start) / 4, '저장 마디의 박 위치');
  }
});

test('첫 마디가 몇 ms만 짧으면 전주의 쪼개기를 그대로 둔다', () => {
  const clicks = clickTimes([{ start: 4 }, { start: 5.99 }, { start: 7.99 }], 4, 10, 2, true);
  assert.ok(clicks.filter(({ bar }) => bar < 0).every(({ split }) => split === 2));
});
