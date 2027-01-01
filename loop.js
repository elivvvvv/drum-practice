import { audio, audioOutput, heardAt } from './sound.js';
import { PAD, TAIL } from './stretch.js';

const RATE = 48000;
const LIMIT = 200e6; // 한 구간이 쥘 수 있는 바이트
const EARLY = 0.03; // 첫 바퀴에 앞서 들려줄 a 바로 앞의 소리(초)
const SEAM = 240; // 이음매를 잇는 길이(5ms)
const PART = 10; // 곡 전체를 늘일 때 한 조각의 길이(초)
const AHEAD = 12; // 이만큼(초)은 미리 늘여 둔다

const newWorker = () => new Worker(new URL('./stretch-worker.js', import.meta.url), { type: 'module' });

function toBuffer(channels, sampleRate) {
  const buffer = new AudioBuffer({ numberOfChannels: channels.length, length: channels[0].length, sampleRate });
  channels.forEach((channel, i) => buffer.copyToChannel(channel, i));
  return buffer;
}

async function decode(blob) {
  const data = await blob.arrayBuffer();
  // Safari는 AAC를 파일과 같은 표본율로 풀면 아주 느리다(4분에 10초 넘게). 48k 파일이면 다른 값으로 푼다.
  const bytes = new Uint8Array(data);
  let rate = RATE;
  if (String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp') {
    for (let i = bytes.indexOf(0x6d); i >= 0 && i + 30 < bytes.length; i = bytes.indexOf(0x6d, i + 1)) {
      if (bytes[i + 1] === 0x70 && bytes[i + 2] === 0x34 && bytes[i + 3] === 0x61 && bytes[i + 4] === 0 && bytes[i + 5] === 0) {
        if ((bytes[i + 28] << 8 | bytes[i + 29]) === RATE) rate = 44100;
        break;
      }
    }
  }
  return new OfflineAudioContext(1, 1, rate).decodeAudioData(data);
}

// 소리를 틈 없이 이어 재생한다. 반복은 표본 단위로 이어진 한 덩어리, 곡 전체는 조각을 이어 붙인다.
export function createLooper({ onWrap, onStop, onError = onStop, onEnd, onStep }) {
  let song, loading, want, step, now, lastTime = 0, volume = 1;

  // 원래 소리의 from~to. 곡 밖은 조용한 소리.
  function cut(from, to) {
    return Array.from({ length: song.numberOfChannels }, (_, c) => {
      const out = new Float32Array(to - from);
      const start = Math.max(0, from);
      if (start < to) out.set(song.getChannelData(c).subarray(start, to), start - from);
      return out;
    });
  }

  // a~b를 떼어, 끝 5ms를 a 바로 앞의 소리로 넘긴다. b 뒤의 소리는 쓰지 않는다.
  function ring(a, b) {
    const from = Math.round(a * song.sampleRate), size = Math.max(1, Math.round((b - a) * song.sampleRate));
    const seam = Math.min(SEAM, size >> 2);
    const lead = cut(from - seam, from);
    return cut(from, from + size).map((channel, c) => {
      for (let i = 0; i < seam; i++) {
        const mixed = (i + 0.5) / seam;
        channel[size - seam + i] = channel[size - seam + i] * (1 - mixed) + lead[c][i] * mixed;
      }
      return channel;
    });
  }

  function discard(item) {
    if (!item) return;
    item.dropped = true;
    item.worker?.terminate();
    item.cancel();
  }

  function dropWant() {
    discard(want);
    want = null;
  }

  // 다음 빠르기로 넘어가려던 것을 없던 일로 한다. 지금 소리는 계속 돈다.
  function dropStep() {
    // 새 소리가 이미 나기 시작했으면 watch가 넘겨받게 둔다.
    if (!step || step.source && step.last.context.currentTime > step.at - 0.005) return;
    const { source, last } = step;
    discard(step);
    step = null;
    if (!source) return;
    source.stop(0); // 시작 전에 멈추면 나지 않는다.
    now?.sources.delete(source);
    last.stop(last.context.currentTime + 1e6);
    onStep?.(null);
  }

  function drop() {
    stop();
    dropWant();
    song = loading = null;
    lastTime = 0;
  }

  const keyOf = ({ a, b, rate, loop = true }) => [a, b, rate, loop].join();

  async function build(mine, { a, b, rate, loop = true }) {
    if (!await loading || mine.dropped || !(b > a) || !(rate > 0)) return false;
    if (loop) {
      const length = Math.round((b - a) / rate * song.sampleRate);
      if (length * song.numberOfChannels * 4 > LIMIT) return false;
      let channels = ring(a, b);
      if (rate !== 1) {
        mine.worker = newWorker();
        channels = await new Promise((resolve, reject) => {
          mine.worker.onmessage = ({ data }) => resolve(data.channels);
          mine.worker.onerror = reject;
          mine.worker.postMessage({ channels, length }, channels.map(channel => channel.buffer));
        });
        mine.worker.terminate();
        mine.worker = null;
      }
      mine.buffer = toBuffer(channels, song.sampleRate);
    } else if (rate !== 1) mine.worker = newWorker();
    return mine.done = true;
  }

  function prepare(range) {
    const key = keyOf(range);
    if (want?.key === key) return want.promise;
    dropStep();
    dropWant();
    return (want = item(range, key)).promise;
  }

  function item(range, key) {
    const mine = { ...range, loop: range.loop ?? true, key };
    // 더 새로운 요청이 오면 기다리던 쪽은 바로 false를 받는다.
    const cancelled = new Promise(resolve => { mine.cancel = () => resolve(false); });
    mine.promise = Promise.race([cancelled, build(mine, range).catch(() => false).then(done => {
      if (!done && want === mine) dropWant();
      return done && !mine.dropped;
    })]);
    return mine;
  }

  // 지금 구간을 laps바퀴 돌고 나면 rate로 이어 낸다. 그때까지 준비가 안 되면 그 뒤의 첫 이음매에서 바꾼다.
  function stepUp(rate, laps) {
    dropStep();
    if (!now?.loop || step) return;
    const goal = now.laps + laps;
    const range = { a: now.a, b: now.end, rate };
    const mine = step = item(range, keyOf(range));
    void mine.promise.then(done => {
      if (step !== mine) return;
      if (!done) return void (step = null);
      const { context, at, source: last } = now;
      const lap = (now.b - now.a) / now.rate;
      mine.laps = Math.max(now.laps + 1, goal, Math.ceil((context.currentTime + 0.02 - at) / lap));
      mine.at = Math.round((at + mine.laps * lap) * context.sampleRate) / context.sampleRate;
      mine.b = mine.a + mine.buffer.duration * rate;
      mine.last = last;
      last.stop(mine.at);
      mine.source = play(mine.buffer, mine.at, 0);
      onStep?.({ at: mine.at, a: mine.a, b: mine.b, rate, laps: mine.laps });
    });
  }

  // 예약한 이음매를 귀로 지났으면 새 빠르기가 지금 소리다.
  function takeStep() {
    const { at, b, rate, source } = step;
    if (want === now.item) want = step; // 그사이 다른 구간이나 빠르기를 준비하고 있으면 그대로 둔다.
    Object.assign(now, { at, b, rate, source, item: step, laps: 0, from: now.a });
    step = null;
  }

  function play(buffer, when, offset, length) {
    const { context, gain } = now;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    source.onended = () => { source.disconnect(); now?.sources.delete(source); };
    now.sources.add(source);
    if (length === undefined) {
      source.loop = true;
      source.start(when, offset);
    } else source.start(when, offset, length);
    return source;
  }

  // 곡 전체: 다음 조각을 늘여 정해진 시각에 붙인다.
  function pump() {
    const mine = now;
    const { context, at, a, rate } = mine;
    const first = Math.round(a * song.sampleRate), end = Math.round(mine.b * song.sampleRate);
    if (mine.cursor >= end) return;
    const queued = at + (mine.cursor - first) / song.sampleRate / rate - context.currentTime;
    if (queued > AHEAD) {
      mine.pump = setTimeout(pump, 1000);
      return;
    }
    // 첫 조각은 짧게 해서 빨리 시작한다.
    const size = Math.round((mine.fresh ? 3 : PART) * song.sampleRate * rate);
    // 짧은 꼬리는 남기지 않는다.
    const last = mine.cursor + size * 1.5 >= end;
    const to = last ? end : mine.cursor + size;
    mine.fresh = false;
    const channels = cut(mine.cursor - PAD, to + PAD);
    mine.worker.onmessage = ({ data }) => {
      if (now !== mine) return;
      const when = at + data.start / song.sampleRate;
      const late = Math.max(0, context.currentTime + 0.005 - when);
      // 앞 조각의 꼬리와 겹쳐 더하면 원래 크기가 된다.
      if (mine.joined) for (const channel of data.channels) for (let j = 0; j < TAIL; j++) channel[j] *= (j + 0.5) / TAIL;
      const buffer = toBuffer(data.channels, song.sampleRate);
      mine.joined = true;
      if (late < buffer.duration) play(buffer, when + late, late, buffer.duration - late);
      mine.cursor = first + data.end;
      pump();
    };
    mine.worker.onerror = () => { if (now === mine) { stop(); onError?.(); } };
    mine.worker.postMessage({ channels, from: PAD, to: PAD + to - mine.cursor, offset: mine.cursor - PAD - first, rate, last },
      channels.map(channel => channel.buffer));
  }

  // 귀에 들리는 때에 맞춰 바퀴와 끝을 알린다.
  function watch() {
    const mine = now;
    const next = () => mine.at + (mine.loop ? mine.laps + 1 : 1) * (mine.b - mine.a) / mine.rate;
    while (now === mine && heardAt() >= next()) {
      if (mine.loop) {
        mine.laps++;
        const stepped = Boolean(step?.source) && mine.laps >= step.laps;
        if (stepped) takeStep();
        onWrap?.(stepped ? mine.rate : 0);
      } else {
        stop();
        lastTime = mine.b;
        onEnd?.();
      }
    }
    if (now === mine) mine.watch = setTimeout(watch, Math.min(250, Math.max(4, (next() - heardAt()) * 1000)));
  }

  function changed() {
    if (!now) return;
    if (now.context.state === 'running') now.live = true;
    else if (now.live) {
      stop();
      onStop?.();
    }
  }

  // when은 from을 낼 context 시각. 없으면 바로 낸다.
  function start(from, when = 0) {
    if (!want?.done) return;
    stop();
    const { a, rate, loop, buffer } = want;
    const context = audio();
    context.addEventListener('statechange', changed);
    const gain = context.createGain();
    const out = context.createGain(); // 듣는 중에 바꾸는 크기. gain은 시작과 끝에만 쓴다.
    out.gain.value = volume;
    gain.connect(out);
    out.connect(audioOutput(context));
    // 표본 단위로 맞춘 길이가 곧 한 바퀴다. b를 거기에 맞추면 몇 바퀴를 돌아도 시각이 밀리지 않는다.
    const b = loop ? a + buffer.duration * rate : want.b;
    from = Math.max(a, Math.min(from, b - 0.001));
    const stream = !loop && rate !== 1;
    // 늘이며 시작할 때는 첫 조각이 나올 틈을 둔다.
    const lead = stream ? 0.3 : 0.03;
    when = Math.ceil(Math.max(when, context.currentTime + lead) * context.sampleRate) / context.sampleRate;
    const at = when - (from - a) / rate;
    now = { item: want, a, b, end: want.b, rate, loop, at, from, context, gain, out, sources: new Set(), laps: 0, live: context.state === 'running' };
    if (from > a) {
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(1, when + 0.003);
    }
    if (loop) {
      // 마디 시작이 북소리보다 조금 늦게 적혀 있어도 첫 음의 앞머리가 잘리지 않게 한다.
      const head = Math.round(a * song.sampleRate) / song.sampleRate;
      const early = from > a ? 0 : Math.min(EARLY, head, when - context.currentTime - 0.005);
      if (early > 0.003) {
        gain.gain.setValueAtTime(0, when - early);
        gain.gain.linearRampToValueAtTime(1, when - early + 0.003);
        play(song, when - early, head - early, early);
      }
      now.source = play(buffer, when, (from - a) / rate);
    }
    else if (!stream) play(song, when, from, b - from);
    else {
      now.worker = want.worker || newWorker();
      want.worker = null;
      now.cursor = Math.round(from * song.sampleRate);
      now.fresh = true;
      pump();
    }
    watch();
  }

  function stop() {
    if (!now) return;
    lastTime = time();
    if (step?.source) onStep?.(null);
    discard(step);
    step = null;
    const { context, gain, sources, worker } = now;
    clearTimeout(now.watch);
    clearTimeout(now.pump);
    worker?.terminate();
    now = null;
    const end = context.currentTime + 0.01;
    if (context.state === 'running') {
      gain.gain.cancelScheduledValues(0);
      gain.gain.setTargetAtTime(0, context.currentTime, 0.002);
    } else gain.disconnect();
    for (const source of sources) source.stop(end);
  }

  function time() {
    if (!now) return lastTime;
    // watch가 아직 못 본 이음매를 이미 지났을 수도 있다.
    const { at, a, b, end, rate, loop, from } = step?.source && heardAt() >= step.at ? { ...now, ...step, end: now.end, from: now.a } : now;
    const passed = a + (heardAt() - at) * rate;
    if (passed < from) return from;
    return loop ? Math.min(end - 1e-6, a + (passed - a) % (b - a)) : Math.min(b, passed);
  }

  return {
    load(blob, cache) {
      drop();
      const decoded = cache?.get(blob) ?? decode(blob);
      cache?.set(blob, decoded);
      const mine = loading = decoded.then(buffer => {
        if (loading !== mine) return false;
        song = buffer;
        return true;
      }, () => false);
      return mine;
    },
    unload: drop,
    prepare,
    ready: range => Boolean(want?.done && want.key === keyOf(range)),
    // 지금 나는 소리도 끊지 않고 바꾼다.
    setVolume(value) {
      volume = value;
      now?.out.gain.setTargetAtTime(volume, now.context.currentTime, 0.01);
    },
    start,
    stop,
    stepUp,
    get duration() { return song?.duration; },
    get running() { return Boolean(now); },
    get time() { return time(); },
    // 곡 시각 t, lap번째 바퀴의 context 시각 = at + (lap * (b - a) + t - a) / rate
    get anchor() {
      if (!now) return null;
      const { at, a, b, rate, loop } = now;
      return { at, a, b, rate, loop };
    },
  };
}
