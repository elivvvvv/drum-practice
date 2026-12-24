import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attacks, stretchLoop, stretchPart, PAD, TAIL } from '../stretch.js';

const SR = 48000;

// 정해진 시각에 치는 북소리(짧은 잡음). 뒤에 낮은 음을 깔 수 있다.
function drums(seconds, times, tone = 0) {
  const out = new Float32Array(Math.round(seconds * SR));
  let seed = 1;
  const noise = () => (seed = seed * 48271 % 2147483647) / 1073741823.5 - 1;
  for (const time of times) {
    const at = Math.round(time * SR);
    for (let i = 0; i < 4800 && at + i < out.length; i++) out[at + i] += noise() * 0.8 * Math.exp(-i / 700);
  }
  if (tone) for (let i = 0; i < out.length; i++) out[i] += tone * Math.sin(2 * Math.PI * 110 * i / SR);
  return out;
}

const beats = Array.from({ length: 16 }, (_, i) => 0.01 + i * 0.25);
const errors = (found, wanted) => {
  assert.equal(found.length, wanted.length, '친 횟수가 그대로여야 한다');
  return Math.max(...found.map((at, i) => Math.abs(at / SR - wanted[i])));
};

for (const rate of [0.25, 0.6, 0.85, 1.5]) test(`반복 늘이기 ${rate}: 길이, 친 시각, 이음매`, () => {
  const length = Math.round(4 / rate * SR);
  const [out] = stretchLoop([drums(4, beats, 0.05)], length);
  assert.equal(out.length, length);
  // 두 바퀴를 이어 붙여 이음매 너머의 간격까지 본다. 맨 끝은 뒤에 견줄 소리가 없어 뺀다.
  const twice = new Float32Array(length * 2);
  twice.set(out); twice.set(out, length);
  const wanted = [0, 4].flatMap(lap => beats.map(time => (time + lap) / rate));
  assert.ok(errors(attacks(twice.subarray(0, -2400)), wanted) < 0.003);
  assert.ok(Math.abs(out[0] - out[length - 1]) < 0.05);
});

test('느려져도 음높이가 그대로', () => {
  const tone = new Float32Array(SR * 2).map((_, i) => Math.sin(2 * Math.PI * 440 * i / SR));
  const [out] = stretchLoop([tone], Math.round(2 / 0.6 * SR));
  let crossings = 0;
  for (let i = 1; i < out.length; i++) if (out[i - 1] < 0 && out[i] >= 0) crossings++;
  assert.ok(Math.abs(crossings / (out.length / SR) - 440) < 3, String(crossings / (out.length / SR)));
});

test('조각으로 이어 붙여도 친 시각이 맞고 틈이 없다', () => {
  const rate = 0.6, seconds = 20;
  const times = Array.from({ length: 79 }, (_, i) => 0.1 + i * 0.25);
  const song = drums(seconds, times, 0.05);
  const out = new Float32Array(Math.round(seconds / rate * SR) + TAIL);
  let cursor = 0;
  while (cursor < song.length) {
    const last = cursor + 4.5 * SR >= song.length;
    const to = last ? song.length : cursor + 3 * SR;
    const slice = new Float32Array(to - cursor + PAD * 2);
    for (let i = 0; i < slice.length; i++) slice[i] = song[cursor - PAD + i] || 0;
    const part = stretchPart({ channels: [slice], from: PAD, to: PAD + to - cursor, offset: cursor - PAD, rate, last });
    part.channels[0].forEach((value, i) => { out[part.start + i] += cursor && i < TAIL ? value * (i + 0.5) / TAIL : value; });
    assert.ok(part.end > cursor);
    cursor = part.end;
  }
  assert.ok(errors(attacks(out.subarray(0, -2400)), times.map(time => time / rate)) < 0.003);
});

class FakeContext extends EventTarget {
  state = 'suspended';
  currentTime = 0;
  sampleRate = SR;
  baseLatency = 0;
  destination = {};
  started = [];
  gains = [];
  resume() { return Promise.resolve(); }
  createGain() {
    const node = { connect() {}, disconnect() {}, gain: { set: [], setValueAtTime(...args) { this.set.push(args); }, linearRampToValueAtTime(...args) { this.set.push(args); },
      cancelScheduledValues() {}, setTargetAtTime(...args) { this.set.push(args); } } };
    this.gains.push(node);
    return node;
  }
  createBufferSource() {
    const source = { context: this, connect() {}, disconnect() {}, start: (...args) => { source.args = args; this.started.push(source); }, stop() { source.stopped = true; } };
    return source;
  }
  go(state) { this.state = state; this.dispatchEvent(new Event('statechange')); }
}

const context = new FakeContext();
globalThis.AudioContext = function () { return context; };
globalThis.AudioBuffer = class {
  constructor({ numberOfChannels, length, sampleRate }) {
    Object.assign(this, { numberOfChannels, length, sampleRate, duration: length / sampleRate });
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(i) { return this.data[i]; }
  copyToChannel(channel, i) { this.data[i].set(channel); }
};
globalThis.OfflineAudioContext = class {
  async decodeAudioData(data) {
    if (!data.byteLength) throw new Error('풀 수 없음');
    const buffer = new AudioBuffer({ numberOfChannels: 1, length: 10 * SR, sampleRate: SR });
    buffer.copyToChannel(new Float32Array(10 * SR).map((_, i) => i / SR), 0);
    return buffer;
  }
};
const workers = [];
globalThis.Worker = class {
  constructor() { workers.push(this); }
  postMessage(data) { this.data = data; }
  terminate() { this.dead = true; }
  answer() {
    const { data } = this;
    this.onmessage({ data: data.length ? { channels: data.channels.map(() => new Float32Array(data.length)) } : stretchPart(data) });
  }
};
const { createLooper } = await import('../loop.js');
const flush = () => new Promise(resolve => setImmediate(resolve));
const media = new Blob(['x'.repeat(40)]);
const near = (actual, wanted) => assert.ok(Math.abs(actual - wanted) < 1e-3, `${actual} ≠ ${wanted}`);

test('반복: 바퀴 알림, 시각, 준비 재사용, 멈춤', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  context.state = 'suspended';
  let wraps = 0, stops = 0;
  const looper = createLooper({ onWrap: () => wraps++, onStop: () => stops++ });
  const range = { a: 2, b: 4, rate: 1 };
  assert.equal(await looper.prepare(range), false, '곡이 없으면 준비되지 않는다');
  assert.equal(await looper.load(media), true);
  assert.equal(await looper.prepare(range), true);
  assert.equal(looper.prepare({ ...range }), looper.prepare(range));
  assert.ok(looper.ready(range) && !looper.ready({ ...range, rate: 0.5 }));

  looper.start(3);
  const source = context.started.at(-1);
  assert.equal(source.loop, true);
  assert.equal(source.buffer.length, 2 * SR);
  near(source.args[1], 1);
  near(looper.time, 3);
  // 끝 5ms는 a 바로 앞 소리로 넘어가고, 처음은 그대로다.
  near(source.buffer.data[0][0], 2);
  assert.ok(Math.abs(source.buffer.data[0].at(-1) - 2) < 0.01);
  near(source.buffer.data[0][2 * SR - 241], 4 - 241 / SR);
  assert.equal(stops, 0, '아직 켜지는 중인 것은 멈춘 것이 아니다');
  context.go('running');

  const { at } = looper.anchor;
  for (const [passed, time, count] of [[1.5, 3.5, 0], [2.1, 2.1, 1], [6.5, 2.5, 3]]) {
    context.currentTime = at + passed;
    t.mock.timers.tick(250);
    near(looper.time, time);
    assert.equal(wraps, count);
  }
  context.go('interrupted');
  assert.equal(stops, 1);
  assert.equal(looper.running, false);
  assert.equal(looper.anchor, null);
  near(looper.time, 2.5);
  assert.ok(source.stopped);
});

test('소리 크기: 나는 중에 바꿔도 시작 램프는 그대로고, 다음 시작에도 남는다', async () => {
  context.state = 'running';
  const looper = createLooper({});
  const range = { a: 2, b: 4, rate: 1 };
  looper.setVolume(0.5);
  await looper.load(media);
  await looper.prepare(range);
  looper.start(3);
  const [ramp, out] = context.gains.slice(-2).map(({ gain }) => gain);
  assert.equal(out.value, 0.5);
  assert.deepEqual(ramp.set.map(([value]) => value), [0, 1]);
  const started = context.started.length;
  looper.setVolume(0.2);
  assert.deepEqual(out.set, [[0.2, context.currentTime, 0.01]]);
  assert.equal(ramp.set.length, 2);
  assert.equal(context.started.length, started, '다시 시작하지 않는다');
  looper.stop();
  looper.setVolume(0.7);
  looper.start(2);
  assert.equal(context.gains.at(-1).gain.value, 0.7);
  looper.stop();
});

test('늦은 준비와 늦은 풀기는 버린다', async () => {
  const looper = createLooper({});
  const old = looper.load(media);
  const fresh = looper.load(media);
  assert.deepEqual(await Promise.all([old, fresh]), [false, true]);
  assert.equal(await looper.load(new Blob([])), false);
  assert.equal(await looper.prepare({ a: 0, b: 2, rate: 1 }), false);
  await looper.load(media);
  const slow = looper.prepare({ a: 0, b: 2, rate: 0.5 });
  await flush();
  const worker = workers.at(-1);
  const next = looper.prepare({ a: 0, b: 2, rate: 0.6 });
  assert.equal(await slow, false);
  assert.ok(worker.dead);
  await flush();
  workers.at(-1).answer();
  assert.equal(await next, true);
  looper.unload();
  assert.ok(!looper.ready({ a: 0, b: 2, rate: 0.6 }));
});

test('한 번 재생: 조각을 앞서 붙이고 끝나면 알린다', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  context.state = 'running';
  let ends = 0;
  const looper = createLooper({ onEnd: () => ends++ });
  await looper.load(media);
  assert.equal(await looper.prepare({ a: 0, b: 10, rate: 0.5, loop: false }), true);
  const before = context.started.length;
  looper.start(1);
  const worker = workers.at(-1);
  assert.equal(looper.anchor.loop, false);
  worker.answer();
  worker.answer();
  const [one, two] = context.started.slice(before);
  near(one.args[0], looper.anchor.at + 2);
  near(two.args[0], one.args[0] + one.buffer.duration - TAIL / SR);
  context.currentTime = looper.anchor.at + 20.01;
  t.mock.timers.tick(250);
  assert.equal(ends, 1);
  assert.equal(looper.running, false);
  near(looper.time, 10);
});

test('처음부터 낼 때는 바로 앞 소리를 붙여 첫 음의 앞머리를 살리고, 반복 시각은 그대로다', async () => {
  context.state = 'running';
  const looper = createLooper({});
  await looper.load(media);
  await looper.prepare({ a: 2, b: 4, rate: 1 });
  looper.start(2, context.currentTime + 1);
  const [head, ring] = context.started.slice(-2);
  const { at } = looper.anchor;
  near(at, context.currentTime + 1);
  assert.equal(head.loop, undefined);
  [at - 0.03, 1.97, 0.03].forEach((wanted, i) => near(head.args[i], wanted));
  near(ring.args[0], at);
  near(ring.args[1], 0);
  // 구간 안에서 시작하면 붙이지 않는다.
  const before = context.started.length;
  looper.start(3);
  assert.equal(context.started.length, before + 1);
  looper.stop();
});

const stepSetup = async (t, range = { a: 2, b: 4, rate: 0.5 }) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  context.state = 'running';
  const wraps = [], steps = [];
  const looper = createLooper({ onWrap: (rate) => wraps.push(rate), onStep: (step) => steps.push(step) });
  await looper.load(media);
  const preparing = looper.prepare(range);
  await flush();
  workers.at(-1).answer();
  await preparing;
  looper.start(range.a);
  const old = context.started.at(-1);
  old.stops = [];
  old.stop = (at) => old.stops.push(at);
  const pass = (sec) => { context.currentTime = looper.at0 + sec; t.mock.timers.tick(250); };
  looper.at0 = looper.anchor.at;
  const answer = async () => { await flush(); workers.at(-1).answer(); await flush(); };
  return { looper, wraps, steps, old, pass, answer };
};

test('빨라지기: 옛 소리의 끝과 새 소리의 시작이 같은 시각이고 바퀴는 한 번씩만 센다', async t => {
  const { looper, wraps, steps, old, pass, answer } = await stepSetup(t); // 한 바퀴 4초
  looper.stepUp(0.8, 2);
  await answer();
  const source = context.started.at(-1);
  near(source.args[0], looper.at0 + 8);
  assert.deepEqual([old.stops, source.args[1], source.loop], [[source.args[0]], 0, true]);
  assert.deepEqual([steps[0].at, steps[0].laps, steps[0].rate], [source.args[0], 2, 0.8]);
  pass(4.1);
  pass(7.9);
  near(looper.time, 2 + 3.9 * 0.5);
  assert.deepEqual(wraps, [0]);
  context.currentTime = looper.at0 + 8.5; // watch보다 화면이 먼저 물어봐도 맞다
  near(looper.time, 2.4);
  pass(8.5);
  assert.deepEqual(wraps, [0, 0.8]);
  near(looper.time, 2.4);
  assert.ok(looper.ready({ a: 2, b: 4, rate: 0.8 }));
  pass(8 + 2.5 + 1);
  assert.deepEqual(wraps, [0, 0.8, 0]);
  near(looper.time, 2.8);
  looper.stop();
});

test('빨라지기: 준비가 늦으면 다음 이음매에서, 예약 뒤 멈추거나 바꾸면 새 소리는 나지 않는다', async t => {
  const { looper, wraps, old, pass, answer } = await stepSetup(t);
  looper.stepUp(0.8, 1);
  await flush();
  pass(5);
  assert.deepEqual(wraps, [0]);
  await answer();
  const first = context.started.at(-1);
  near(first.args[0], looper.at0 + 8);
  void looper.prepare({ a: 2, b: 4, rate: 0.9 });
  assert.ok(first.stopped);
  assert.ok(old.stops.at(-1) > looper.at0 + 1000, '지금 소리는 계속 돈다');
  pass(8.5);
  assert.deepEqual(wraps, [0, 0]);
  near(looper.time, 2.25);
  looper.stepUp(0.8, 1);
  await answer();
  const second = context.started.at(-1);
  assert.notEqual(second, first);
  looper.stop();
  assert.ok(second.stopped);
});
