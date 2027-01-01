import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { clickTimes } from '../player.js';
import { endSec, linesOf } from '../timing.js';

// 손으로 돌리는 시계와 타이머. 난 소리(시작 시각까지 취소되지 않은 것)만 모은다.
let sources = [];
let ticks = new Set();
let broken = false;
let gate = null;
let frozen = false;
let closed = 0;
class FakeContext extends EventTarget {
  state = 'running';
  currentTime = 10;
  outputLatency = 0.03;
  destination = {};
  createGain() { return new GainNode(this, { gain: 1 }); }
  async resume() { if (!frozen) this.currentTime += 0.001; } // 장치가 켜지면 시계가 간다.
  async close() { closed++; }
}
class FakeNode {
  constructor(context, options) { Object.assign(this, options, { context }); }
  connect(node) { this.to = node; return node; }
}
globalThis.AudioContext = class { constructor() { return context; } };
const context = new FakeContext();
globalThis.GainNode = class extends FakeNode {
  constructor(from, { gain }) {
    super(from);
    this.gain = { value: gain, setTargetAtTime: (value) => { this.gain.value = value; } };
  }
};
globalThis.WaveShaperNode = FakeNode;
globalThis.AudioBufferSourceNode = class extends FakeNode {
  start(time) { this.time = time; this.asked = context.currentTime; sources.push(this); }
  stop() { if (this.time > context.currentTime) this.cancelled = true; }
};
globalThis.OfflineAudioContext = class {
  async decodeAudioData(bytes) { return bytes; }
  createBuffer(_channels, length, sampleRate) {
    const samples = new Float32Array(length);
    return { getChannelData: () => samples, duration: length / sampleRate };
  }
};
globalThis.fetch = async (url) => {
  await gate;
  return { ok: !broken, arrayBuffer: async () => url };
};
globalThis.setInterval = (run) => { ticks.add(run); return run; };
globalThis.clearInterval = (run) => ticks.delete(run);

const { CLICKS, createMetronome } = await import('../metronome.js');
const { leadOf, setMasterVolume, wake } = await import('../sound.js');
const run = (seconds, step = 0.0151) => {
  for (const end = context.currentTime + seconds; context.currentTime < end;) {
    context.currentTime += step;
    for (const tick of [...ticks]) tick();
  }
};
const heard = () => sources.filter(({ cancelled }) => !cancelled).sort((x, y) => x.time - y.time);
const times = () => heard().filter(({ time }) => time <= context.currentTime).map(({ time }) => time);
const near = (actual, expected, error = 1e-9) => assert.ok(Math.abs(actual - expected) < error, `${actual} ≠ ${expected}`);
const strong = ({ buffer }) => !buffer.includes('_weak');
const evenly = (list, first, gap) => list.forEach((time, i) => near(time, first + i * gap));

beforeEach(() => {
  sources = [];
  ticks = new Set();
  broken = false;
  gate = null;
  frozen = false;
  context.state = 'running';
});

test('소리는 우드블록·카우벨이고 처음은 우드블록이다', () => {
  assert.deepEqual(CLICKS.map(({ id }) => id), ['woodblock', 'cowbell']);
});

test('137 BPM으로 10분 동안 박 시각이 밀리지 않고 첫 박만 강하다', async () => {
  const metro = createMetronome();
  assert.equal(await metro.start({ bpm: 137, beats: 3 }), true);
  run(600);
  const list = times();
  assert.ok(list.length >= 1369);
  evenly(list, list[0], 60 / 137);
  heard().forEach((source, i) => assert.equal(strong(source), i % 3 === 0));
  metro.stop();
});

test('onBeat는 들리는 순간(출력 지연 뒤)에 차례로 온다', async () => {
  const beats = [];
  const metro = createMetronome({ onBeat: (n) => beats.push([n, context.currentTime]) });
  await metro.start({ bpm: 120, beats: 4 });
  run(5);
  beats.forEach(([n, at], i) => {
    assert.equal(n, i);
    const late = at - heard()[i].time - context.outputLatency;
    assert.ok(late >= -1e-9 && late < 0.016);
  });
  assert.ok(beats.length >= 9);
  metro.stop();
});

test('소수 자리에서 시작하면 다음 정수 박부터 나고 beat는 이어진다', async () => {
  const metro = createMetronome();
  await metro.start({ bpm: 60, beats: 4, from: 2.25 });
  const start = context.currentTime + 0.02;
  assert.equal(metro.beat, 2.25);
  run(1);
  near(heard()[0].time, start + 0.75);
  near(metro.beat, 2.25 + context.currentTime - 0.03 - start);
  run(1);
  assert.ok(strong(heard()[1])); // 4박 = 다음 마디 첫 박
  metro.stop();
  await metro.start({ bpm: 60, beats: 4, from: 3.0000000001 });
  assert.equal(metro.beat, 3.0000000001);
  near(heard().find(({ time }) => time > context.currentTime).time, context.currentTime + 0.02);
  metro.stop();
});

test('BPM을 바꾸면 다음 박은 제자리, 그 뒤부터 새 간격이다', async () => {
  const metro = createMetronome();
  await metro.start({ bpm: 120, beats: 4 });
  const start = context.currentTime + 0.02;
  run(2.3);
  const before = metro.beat;
  for (const bpm of [121, 150, 90, 180]) metro.change({ bpm });
  near(metro.beat, before);
  run(5);
  const list = times();
  evenly(list.slice(0, 6), start, 0.5);
  evenly(list.slice(5), start + 2.5, 1 / 3);
  // 20 BPM이면 다음 박이 아직 예약되지 않았을 수 있다.
  metro.change({ bpm: 20 });
  run(7.2);
  const slow = times().at(-1);
  metro.change({ bpm: 400 });
  run(4);
  const after = times().filter((time) => time > slow + 0.001);
  evenly(after, slow + 3, 0.15);
  metro.stop();
});

test('박 수를 바꾸면 위치는 그대로, 첫 박 자리만 바뀐다', async () => {
  const metro = createMetronome();
  await metro.start({ bpm: 120, beats: 4 });
  run(1.2);
  metro.change({ beats: 3 });
  run(4);
  evenly(times(), times()[0], 0.5);
  assert.deepEqual(heard().slice(0, 10).flatMap((source, i) => (strong(source) ? [i] : [])), [0, 3, 6, 9]);
  metro.stop();
});

test('구간 반복은 이음매도 같은 간격이고 바퀴마다 onWrap이 한 번 온다', async () => {
  const beats = [];
  let laps = 0;
  const metro = createMetronome({ onBeat: (n) => beats.push(n), onWrap: () => laps++ });
  metro.setLoop(4, 8);
  await metro.start({ bpm: 137, beats: 4, from: 6, at: context.currentTime + 0.06 });
  for (let i = 0; i < 4000; i++) {
    run(0.015);
    assert.ok(metro.beat >= 4 && metro.beat < 8);
  }
  evenly(times(), times()[0], 60 / 137);
  assert.deepEqual(beats.slice(0, 8), [6, 7, 4, 5, 6, 7, 4, 5]);
  assert.equal(laps, Math.floor((beats.length + 1) / 4 - 1 / 4));

  metro.setLoop(4, null); // 그만두면 8박으로 이어 간다.
  run(4);
  assert.ok(beats.includes(8));
  metro.setLoop(0, 2); // 이미 지난 구간이면 다음 박에 처음으로 간다.
  const count = beats.length;
  run(3);
  assert.deepEqual(beats.slice(count, count + 4), [0, 1, 0, 1]);
  evenly(times(), times()[0], 60 / 137);
  metro.stop();
});

test('한 마디를 반복하면 쪼갠 박까지 두 마디 치고 두 마디 쉰다', async () => {
  const beats = [];
  let laps = 0;
  const metro = createMetronome({ onBeat: (n) => beats.push(n), onWrap: () => laps++ });
  metro.setLoop(4, 8);
  metro.setRest(2, 2);
  await metro.start({ bpm: 240, beats: 4, split: 2, from: 4 });
  const start = context.currentTime + 0.02;
  run(4.97);
  assert.deepEqual(beats, Array.from({ length: 20 }, (_, i) => 4 + i % 4));
  assert.equal(laps, 4);
  const played = times();
  assert.equal(played.length, 24);
  evenly(played.slice(0, 16), start, 0.125);
  evenly(played.slice(16), start + 4, 0.125);
  assert.ok(metro.beat >= 4 && metro.beat < 8);
  metro.stop();

  sources = [];
  await metro.start({ bpm: 240, beats: 4, from: 4 });
  run(2.8);
  assert.equal(times().length, 8, '쉼 설정은 남고 마디 순번은 처음부터 센다');
  metro.stop();
});

test('재생 중 쉼과 간격을 바꿔도 시작한 마디와 누적 순번을 지킨다', async () => {
  const beats = [];
  const metro = createMetronome({ onBeat: (n) => beats.push(n) });
  await metro.start({ bpm: 240, beats: 4, from: 5.5 });
  const start = context.currentTime + 0.02;
  run(0.98);
  const before = metro.beat;
  metro.setRest(1, 1);
  metro.change({ bpm: 120 });
  assert.equal(metro.running, true);
  near(metro.beat, before);
  run(2);
  assert.deepEqual(beats, [6, 7, 8, 9, 10, 11, 12, 13]);
  const played = times();
  assert.equal(played.length, 6);
  [0.125, 0.375, 0.625, 0.875, 2.125, 2.625].forEach((sec, i) => near(played[i], start + sec));
  metro.setRest(1, null);
  run(2);
  near(times().at(-1), start + 4.625);
  metro.stop();
});

test('되돌아가기 직전에 BPM을 바꿔도 이음매가 맞는다', async () => {
  const beats = [];
  let laps = 0;
  const metro = createMetronome({ onBeat: (n) => beats.push(n), onWrap: () => laps++ });
  metro.setLoop(0, 4);
  await metro.start({ bpm: 120, beats: 4 });
  const start = context.currentTime + 0.02;
  run(1.9);
  metro.change({ bpm: 60 });
  run(6);
  assert.deepEqual(beats.slice(0, 8), [0, 1, 2, 3, 0, 1, 2, 3]);
  assert.equal(laps, 2);
  evenly(times().slice(4), start + 2, 1);
  metro.stop();
});

test('0.4초 막혀도 빠지지 않고, 예약보다 오래 막히면 지난 박은 건너뛴다', async () => {
  let laps = 0;
  const metro = createMetronome({ onWrap: () => laps++ });
  metro.setLoop(0, 4);
  await metro.start({ bpm: 400, beats: 4 });
  const start = context.currentTime + 0.02;
  run(10, 0.4);
  run(11.2, 2.8);
  evenly(times(), start, 0.15);
  sources = [];
  run(5, 5);
  run(1);
  for (const { time, asked } of heard()) {
    assert.ok(time >= asked - 0.005);
    near((time - start) / 0.15, Math.round((time - start) / 0.15), 1e-6);
  }
  assert.equal(laps, Math.floor((context.currentTime - 0.03 - start) / 0.6));
  metro.stop();
});

test('멈추면 예약된 소리가 없어지고 자리는 남는다', async () => {
  let stops = 0;
  const metro = createMetronome({ onStop: () => stops++ });
  await metro.start({ bpm: 120, beats: 4 });
  run(2.2);
  const place = metro.beat;
  metro.stop();
  assert.equal(heard().filter(({ time }) => time > context.currentTime).length, 0);
  assert.equal(ticks.size, 0);
  run(1);
  assert.deepEqual([metro.running, metro.beat, stops], [false, place, 0]);
});

test('전화 등으로 끊기면 멈추고 onStop이 한 번 온다', async () => {
  let stops = 0;
  const metro = createMetronome({ onStop: () => stops++ });
  await metro.start({ bpm: 120, beats: 4 });
  for (const state of ['interrupted', 'suspended']) {
    context.state = state;
    context.dispatchEvent(new Event('statechange'));
  }
  assert.deepEqual([metro.running, stops, ticks.size], [false, 1, 0]);
});

test('소리를 못 읽으면 알리고, 다음에는 다시 읽는다. 읽는 동안 멈추면 시작하지 않는다', async () => {
  const fresh = await import('../metronome.js?unread');
  const metro = fresh.createMetronome();
  broken = true;
  await assert.rejects(metro.setSound(CLICKS[1].id));
  await assert.rejects(metro.start({ bpm: 120, beats: 4 }));
  assert.equal(metro.running, false);
  broken = false;
  assert.equal(await metro.start({ bpm: 120, beats: 4 }), true);
  assert.equal(heard()[0].buffer, `sounds/${CLICKS[1].id}.wav`);
  run(0.7);
  await metro.setSound(CLICKS[0].id); // 재생 중 바꾸기
  run(2);
  evenly(times(), times()[0], 0.5);
  assert.equal(heard()[2].buffer, `sounds/${CLICKS[0].id}_weak.wav`);

  const late = (await import('../metronome.js?late')).createMetronome();
  let open;
  gate = new Promise((resolve) => { open = resolve; });
  void late.setSound(CLICKS[1].id);
  const starting = late.start({ bpm: 120, beats: 4, from: 3 });
  assert.deepEqual([late.running, late.beat], [true, 3]);
  metro.stop();
  late.stop();
  sources = [];
  open();
  assert.equal(await starting, false);
  assert.equal(sources.length, 0);
});

test('드릴과 이어 치기는 클릭 파일을 읽지 못해도 강박과 약박을 낸다', async () => {
  const { createMetronome } = await import('../metronome.js?backup-click');
  const metro = createMetronome();
  const sound = CLICKS[1].id;
  broken = true;
  await metro.setSound(sound, { fallback: true });
  metro.setVolume(0.5);
  assert.equal(await metro.start({ bpm: 120, beats: 4 }), true);
  const [hard, soft] = heard().map(({ buffer }) => buffer);
  assert.equal(hard.duration, 0.04);
  const peak = (buffer) => Math.max(...buffer.getChannelData(0));
  assert.ok(peak(hard) > 0.5);
  near(peak(soft), peak(hard) / 2);
  assert.equal(heard()[0].to.to.to.gain.value, 0.5);
  metro.stop();

  broken = false;
  await metro.setSound(sound, { fallback: true });
  await metro.start({ bpm: 120, beats: 4 });
  assert.equal(heard().find(({ time }) => time > context.currentTime).buffer, `sounds/${sound}.wav`);
  metro.stop();
});

test('클릭 파일이 재생을 요청한 뒤 실패해도 대체 소리를 내고 일반 곡에는 남기지 않는다', async () => {
  const { createMetronome } = await import('../metronome.js?pending-backup-click');
  const metro = createMetronome();
  let release;
  gate = new Promise((resolve) => { release = resolve; });
  broken = true;
  const sound = CLICKS[1].id;
  const loading = metro.setSound(sound, { fallback: true });
  const playing = metro.start({ bpm: 120, beats: 4 });
  assert.equal(heard().length, 0);
  release();
  assert.equal(await playing, true);
  await loading;
  assert.ok(heard().length > 1);
  assert.ok(heard().every(({ buffer }) => buffer.duration === 0.04));
  metro.stop();

  sources = [];
  await assert.rejects(metro.setSound(sound));
  await assert.rejects(metro.start({ bpm: 120, beats: 4 }));
  assert.equal(heard().length, 0);
});

// 여린 파일은 이미 절반 크기다.
const loud = ({ buffer, to }) => to.gain.value * to.to.to.gain.value * (buffer.includes('_weak') ? 0.5 : 1);
const same = (x, y) => x.buffer === y.buffer && x.to.gain.value === y.to.gain.value && x.playbackRate === y.playbackRate;

test('전체 음량은 이미 예약된 박에도 함께 듣기 비율 뒤에 적용한다', async (t) => {
  const metro = createMetronome();
  t.after(() => { metro.stop(); setMasterVolume(1); });
  metro.setVolume(0.5);
  setMasterVolume(0.6);
  await metro.start({ bpm: 100, beats: 4 });
  const [hit] = sources;
  const output = hit.to.to.to.to;
  near(loud(hit) * output.gain.value, 0.3);
  setMasterVolume(0);
  near(output.gain.value, 0);
  assert.equal(sources[0], hit);
  assert.equal(hit.cancelled, undefined);
  setMasterVolume(1);
  near(loud(hit) * output.gain.value, 0.5);
});

test('칸마다 크기를 따로 정하고 재생 중에도 다음 소리부터 바뀐다', async () => {
  const beats = [];
  const metro = createMetronome({ onBeat: (n) => beats.push(n) });
  for (const id of ['woodblock', 'cowbell']) {
    metro.setVolume(1);
    metro.setLevels((beat, part) => (part ? 0.25 : beat ? 0.5 : 1));
    await metro.setSound(id);
    sources = [];
    beats.length = 0;
    await metro.start({ bpm: 60, beats: 2, split: 2 });
    run(2.2);
    assert.deepEqual(heard().slice(0, 5).map(loud), [1, 0.25, 0.5, 0.25, 1]);
    metro.setLevels((beat, part, split) => (part ? (beat ? 1 : 0.25) : split / 4));
    run(1.5);
    const planned = sources.length;
    metro.setVolume(0.8);
    assert.equal(sources.length, planned, '크기만 바꾸면 다시 예약하지 않는다');
    const [sub, beat, last, first] = heard().slice(5);
    assert.ok(same(beat, first)); // 크기가 같으면 강조가 없다.
    assert.deepEqual([sub, beat, last].map(loud), [0.2, 0.4, 0.8]); // 0.8은 전체 크기
    assert.ok(strong(last)); // 쪼갠 박도 가장 크면 센 소리
    metro.setLevels((beat, part) => (part || beat ? 0 : 1)); // 0이면 내지 않지만 박은 센다.
    run(4);
    evenly(times().slice(-2), times().at(-2), 2);
    assert.ok(beats.length >= 7 && beats.every((n, i) => n === i));
    evenly(heard().slice(0, 7).map(({ time }) => time), heard()[0].time, 0.5);
    metro.stop();
  }
});

test('셋잇단은 10분 동안 밀리지 않고 onBeat는 정수 박에만 온다', async () => {
  const beats = [];
  const metro = createMetronome({ onBeat: (n) => beats.push(n) });
  await metro.start({ bpm: 137, beats: 2, split: 3 });
  run(600);
  evenly(times(), times()[0], 20 / 137);
  assert.deepEqual(heard().slice(0, 7).map(loud), [1, 0.25, 0.25, 0.5, 0.25, 0.25, 1]);
  assert.ok(beats.length > 1360 && beats.every((n, i) => n === i));
  metro.stop();
});

test('쪼갠 채 소수 자리에서 시작하고, 재생 중 바꾸면 자리를 지키며 다음 박부터 바뀐다', async () => {
  const beats = [];
  const metro = createMetronome({ onBeat: (n) => beats.push(n) });
  await metro.start({ bpm: 60, beats: 4, split: 2, from: 2.5, at: context.currentTime + 0.06 });
  const zero = context.currentTime + 0.06 - 2.5; // 0박의 시각
  run(1.8);
  const place = metro.beat;
  metro.change({ split: 3 });
  near(metro.beat, place);
  run(1.7);
  metro.change({ split: 4, bpm: 120 });
  run(1.7);
  const expected = [2.5, 3, 3.5, 4, 4.5, 5, 5 + 1 / 3, 5 + 2 / 3, 6, 6.125, 6.25, 6.375, 6.5, 6.625];
  expected.forEach((time, i) => near(times()[i], zero + time));
  assert.deepEqual(beats.slice(0, 4), [3, 4, 5, 6]);
  metro.stop();
});

test('16분으로 구간을 반복해도 이음매가 고르고, 지난 구간으로는 박에서 되돌아간다', async () => {
  const beats = [];
  let laps = 0;
  const metro = createMetronome({ onBeat: (n) => beats.push(n), onWrap: () => laps++ });
  metro.setLoop(4, 8);
  await metro.start({ bpm: 180, beats: 4, split: 4, from: 4, at: context.currentTime + 0.06 });
  run(60);
  assert.equal(laps, Math.floor((beats.length - 1) / 4));
  assert.ok(beats.every((n, i) => n === 4 + i % 4));
  metro.setLoop(0, 2);
  const count = beats.length;
  run(3);
  assert.ok(beats.length > count + 4 && beats.slice(count).every((n, i) => n === i % 2));
  evenly(times(), times()[0], 1 / 12);
  heard().forEach((source, i) => assert.equal(loud(source) === 0.25, i % 4 !== 0));
  metro.stop();
});

test('follow: sub는 쪼갠 박 크기로 내고 onBeat는 부르지 않는다', async () => {
  const beats = [];
  const metro = createMetronome({ onBeat: (n) => beats.push(n) });
  await metro.setSound(CLICKS[0].id);
  const clicks = [0, 0.5, 1, 1.5].map((time, i) => ({ time, beat: i >> 1, part: i % 2, split: 2 }));
  const start = context.currentTime + 0.05;
  void metro.follow({ clicks, anchor: { at: start, a: 0, b: 2, rate: 1, loop: true } });
  run(4);
  evenly(times(), start, 0.5);
  assert.deepEqual(heard().slice(0, 5).map(loud), [1, 0.25, 0.5, 0.25, 1]);
  assert.deepEqual(beats, [0, 2, 0, 2]);
  metro.setLevels((beat, part) => (part ? 0 : 1));
  run(2.2);
  assert.equal(times().filter((time) => time > start + 4.02).length, 2);
  metro.stop();
});

test('follow: 반복하는 음악의 박을 같은 식의 시각에 바퀴마다 낸다', async () => {
  const beats = [];
  const metro = createMetronome({ onBeat: (n) => beats.push(n) });
  await metro.setSound(CLICKS[0].id);
  // 구간 [10, 14), 고르지 않은 박. 9와 14(다음 마디 첫 박)는 구간 밖이다.
  const clicks = [9, 10, 11.1, 12, 13.3, 14].map((time) => ({ time, beat: time === 10 ? 0 : 1, part: 0, split: 1 }));
  const at = context.currentTime - 2.05; // 구간 중간에서 시작한 음악
  void metro.follow({ clicks, anchor: { at, a: 10.0000001, b: 14, rate: 0.6, loop: true } });
  run(300);
  const lap = (14 - 10.0000001) / 0.6;
  const expected = [];
  for (let k = 0; k < 60; k++) for (const time of [10, 11.1, 12, 13.3]) expected.push(at + k * lap + (time - 10.0000001) / 0.6);
  const due = expected.filter((time) => time > at + 2.05 && time <= context.currentTime);
  assert.equal(times().length, due.length);
  times().forEach((time, i) => near(time, due[i]));
  assert.deepEqual(beats.slice(0, 5), [2, 3, 0, 1, 2]);
  assert.ok(heard().every((source) => strong(source) === expected.some((x, i) => i % 4 === 0 && Math.abs(x - source.time) < 1e-6)));
  metro.stop();
});

test('이어 치기: 영상 반주 로드 결과와 쉬는 마디 설정에 맞춰 재생한다', async (t) => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const rest = app.slice(app.indexOf('const applyRest ='), app.indexOf('function applyClick('));
  const functions = rest + app.slice(app.indexOf('const chainGrid ='), app.indexOf('function stopChainGroup(')) +
    app.slice(app.indexOf('async function scheduleChainAudio('), app.indexOf('async function startChain('));
  const tempo = { bpm: 240, beats: 4 };
  const bars = [0, 1].map((start) => ({ pageId: 'page', start, end: start + 1 }));
  const media = { id: 'video', mime: 'video/webm', blob: new Blob() };
  const choice = { name: '영상 연습', item: { song: { id: 'song' } } };
  await wake();
  for (const [loadResult, restEnabled] of [['decoded', true], ['decoded', false], ['false', false], ['throw', false]]) {
    await t.test(`${loadResult}, rest=${restEnabled}`, async () => {
      sources = [];
      const session = { context, settings: { mode: 'mixed' }, choices: [choice], next: 0, groups: [],
        barOffset: 0, started: true, skipped: [], volume: { music: 1, click: 1 } };
      const backing = [];
      const fallback = [];
      let attempts = 0;
      let unloads = 0;
      const { fillChain } = runInNewContext(`${functions}\n({ fillChain });`, {
        chain: session,
        repo: { load: async () => ({ song: { mediaId: media.id, tempo }, bars, assets: [{ id: 'page' }, media] }) },
        readPage: async () => ({ id: 'page', image: {} }),
        chainMarks: (paper) => ({ paper, marks: [{}] }),
        createLooper: () => ({
          load(blob) {
            assert.equal(blob, media.blob);
            attempts++;
            if (loadResult === 'throw') throw new Error('반주 로드 실패');
            return Promise.resolve(loadResult === 'decoded');
          },
          unload() { unloads++; },
          duration: 2,
          prepare: async () => true,
          setVolume() {},
          start: (...args) => backing.push(args),
        }),
        createMetronome, clickLevel: () => 1, clickSound: () => CLICKS[0].id,
        clickBpm: () => tempo.bpm, linesOf, endSec, leadOf, clickTimes,
        click: { split: 1, rest: restEnabled, restOn: 1, restOff: 1 },
        queueMicrotask,
        chainClickOnly: (_run, group) => fallback.push(group.choice),
        stopChainGroup() {}, chainStatus() {}, showChain() {},
      });
      await fillChain(session);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(attempts, 1);
      assert.equal(session.groups.length, 1);
      assert.deepEqual(session.skipped, []);
      const [group] = session.groups;
      run(3);
      const played = times();
      assert.equal(played.length, restEnabled ? 4 : 8);
      evenly(played, group.start, 0.25);
      group.metronome.stop();
      if (loadResult === 'decoded') {
        assert.deepEqual(backing, [[0, group.start]]);
        assert.equal(unloads, 0);
        assert.deepEqual(fallback, []);
      } else {
        assert.deepEqual(backing, []);
        assert.equal(unloads, 1);
        assert.deepEqual(fallback, [choice]);
      }
    });
  }
});

test('follow: 구간 가운데에서 시작해도 쉬는 마디 순번은 바퀴를 넘어 이어진다', async () => {
  const beats = [];
  const metro = createMetronome({ onBeat: (n) => beats.push(n) });
  await metro.setSound(CLICKS[0].id);
  metro.setRest(1, 2);
  const clicks = [2, 2.25, 3, 3.5, 4.25, 4.375].map((time, i) => ({
    time, beat: 0, part: i % 2, split: 2, bar: 2 + (i >> 1),
  }));
  const start = context.currentTime + 0.08;
  await metro.follow({ clicks, from: 3.5, anchor: { at: start - 1.5, a: 2, b: 5, rate: 1, loop: true } });
  run(4.1);
  const played = times();
  assert.equal(played.length, 3);
  [0, 2.5, 3].forEach((sec, i) => near(played[i], start + sec));
  assert.deepEqual(beats, [4, 0, 2, 4]);
  metro.stop();
});

test('follow: 준비돼 있으면 바로 시작하는 음악의 첫 박도 나고, 다시 부르면 앞의 예약은 없어진다', async () => {
  const metro = createMetronome();
  await metro.setSound(CLICKS[0].id);
  const clicks = Array.from({ length: 8 }, (_, i) => ({ time: i / 2, beat: i % 4, part: 0, split: 1 }));
  const first = context.currentTime;
  void metro.follow({ clicks, anchor: { at: first, a: 0, b: 4, rate: 1, loop: false } });
  assert.equal(times()[0], first);
  run(1.2);
  const again = context.currentTime + 0.05;
  void metro.follow({ clicks, anchor: { at: again, a: 0, b: 4, rate: 0.5, loop: false } });
  run(0.7);
  await metro.setSound(CLICKS[1].id);
  run(20);
  const list = times();
  assert.equal(list.length, 3 + 8); // 반복이 아니면 한 번만
  evenly(list.slice(0, 3), first, 0.5);
  evenly(list.slice(3), again, 1);
  metro.stop();
  assert.equal(ticks.size, 0);
  void metro.follow({ clicks: [], anchor: { at: again, a: 0, b: 4, rate: 1, loop: true } }); // 박이 없어도 멎지 않는다.
  run(1);
  metro.stop();
});

test('소리 장치가 멈춰 있으면 조용히 있지 않고 알리고, 다시 누르면 새 장치로 낸다', async () => {
  const metro = createMetronome();
  context.state = 'interrupted';
  await assert.rejects(metro.start({ bpm: 120, beats: 4 }), /멈춰/);
  assert.equal(metro.running, false);
  assert.equal(sources.length, 0);
  // running이라고 하면서 시계가 가지 않을 때
  context.state = 'running';
  frozen = true;
  await assert.rejects(metro.start({ bpm: 120, beats: 4 }), /멈춰/);
  frozen = false;
  const before = closed;
  assert.equal(await metro.start({ bpm: 120, beats: 4 }), true);
  assert.equal(closed, before + 1);
  assert.ok(heard().length > 0);
  metro.stop();
});

test('빨라지기 follow: 갈아타는 이음매 앞뒤로 박이 빠지거나 겹치지 않고 쉬는 순번도 이어진다', async () => {
  for (const [span, rest] of [[2, 0], [0.5, 0], [2, 1]]) {
    sources = [];
    const metro = createMetronome();
    await metro.setSound('woodblock');
    metro.setRest(1, rest);
    // 한 마디 네 박
    const clicks = Array.from({ length: 4 }, (_, i) => ({ time: 1 + i * span / 4, beat: i, part: 0, split: 1, bar: 0 }));
    const start = context.currentTime + 0.1;
    let anchor = { at: start, a: 1, b: 1 + span, rate: 0.5, loop: true };
    const wanted = [];
    let bar = 0;
    const lap = (at, rate) => { for (let i = 0; i < 4 && (!rest || bar % 2 === 0); i++) wanted.push(at + i * span / 4 / rate); bar++; };
    await metro.follow({ clicks, anchor });
    for (const rate of [0.6, 0.75, 1]) {
      const at = anchor.at + 3 * span / anchor.rate;
      for (let i = 0; i < 3; i++) lap(anchor.at + i * span / anchor.rate, anchor.rate);
      metro.setStep({ at, a: 1, b: 1 + span, rate, laps: 3 });
      if (rate === 0.75) metro.setLevels(() => 1); // 예약을 다시 짜도 그대로다
      run(at - context.currentTime + 0.02);
      anchor = { ...anchor, at, rate };
    }
    for (let i = 0; i < 2; i++) lap(anchor.at + i * span, 1);
    run(2 * span - 0.05);
    const got = times();
    assert.equal(got.length, wanted.length, `${span} ${rest}`);
    got.forEach((time, i) => near(time, wanted[i], 1e-6));
    metro.stop();
  }
});

test('빨라지기: 되돌아가는 첫 박부터 새 BPM이고, 미리 예약한 뒤 다시 짜도 앞의 박은 그대로다', async () => {
  for (const bpm of [60, 400]) { // 한 바퀴 4초와 0.6초
    sources = [];
    let laps = 0;
    const metro = createMetronome({ onWrap: () => { laps++; } });
    await metro.setSound('woodblock');
    metro.setLoop(0, 4);
    await metro.start({ bpm: bpm / 2, beats: 4, from: 0 });
    metro.changeAtWrap(bpm);
    const gap = 120 / bpm;
    run(gap * 3.2);
    metro.setLevels(() => 1);
    run(gap * 0.7);
    metro.setLevels(() => 0.9);
    run(gap * 0.3 + 0.1);
    assert.equal(laps, 1);
    metro.changeAtWrap(0);
    run(gap * 1.6);
    const got = times();
    const first = got[0];
    assert.ok(got.length >= 7);
    got.forEach((time, i) => near(time, first + (i < 4 ? i * gap : 4 * gap + (i - 4) * gap / 2), 1e-6));
    metro.stop();
  }
});

test('출력 버퍼가 큰 기기에서는 첫 소리를 버퍼보다 뒤에 잡고, 다시 짜도 겹치지 않는다', async () => {
  const metro = createMetronome();
  context.baseLatency = 0.08;
  try {
    const asked = context.currentTime;
    await metro.start({ bpm: 400, beats: 4, split: 4 });
    near(heard()[0].time, asked + 0.09);
    for (let i = 0; i < 40; i++) { run(0.05); metro.change({ bpm: 400 }); }
    run(1);
    evenly(times(), asked + 0.09, 0.0375);
  } finally {
    delete context.baseLatency;
    metro.stop();
  }
});

test('겹쳐 기다리면 늦게 누른 것도 2초를 다 기다린다', async () => {
  const { wake } = await import('../sound.js');
  frozen = true;
  const first = assert.doesNotReject(wake());
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const second = assert.doesNotReject(wake());
  await new Promise((resolve) => setTimeout(resolve, 1000));
  context.currentTime += 0.01; // 처음 누른 지 2.5초 뒤에 장치가 움직인다.
  frozen = false;
  await Promise.all([first, second]);
});

test('[찢어지게 더 크게]는 박마다 16배로 밀고 메트로놈 크기를 끝까지 둔다. 끄면 그대로다', async () => {
  const { setBoom } = await import('../metronome.js');
  for (const [on, gain, volume] of [[false, 1, 0.3], [true, 16, 1]]) {
    setBoom(on);
    sources = [];
    const metro = createMetronome();
    metro.setVolume(0.3);
    await metro.start({ bpm: 120, beats: 4 });
    const [first] = heard();
    assert.equal(first.to.gain.value, gain);
    assert.equal(first.to.to.to.gain.value, volume);
    metro.stop();
  }
  setBoom(false);
});
