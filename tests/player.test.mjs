import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPlayer } from '../player.js';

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
}

function setup(t, onStop) {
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
    onStop,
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
