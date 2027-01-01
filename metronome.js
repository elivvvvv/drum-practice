// 메트로놈. 타이머는 예약만 하고 소리는 오디오 시계가 정확한 시각에 낸다.
import { audio, audioOutput, awake, heardAt, leadOf, wake } from './sound.js';

// 소리마다 센 소리(<id>.wav)와 여린 소리(<id>_weak.wav)가 있다. 첫 것이 처음 고른 소리다.
// [최대]를 켜면 같은 소리의 <id>_loud 파일을 쓴다.
export const CLICKS = [
  { id: 'woodblock', name: '우드블록' },
  { id: 'cowbell', name: '카우벨' },
];

const AHEAD = 3; // 이만큼 미리 예약한다. 화면이 잠깐 막혀도 박이 빠지지 않는다.
const LATE = 0.005; // 이보다 늦은 박은 몰아서 내지 않고 건너뛴다.
// 마디의 몇째 박(beat), 그 박을 split으로 쪼갠 몇째 소리(part)인지로 정하는 크기. part 0이 박이다.
const usual = (beat, part) => (part ? 0.25 : beat ? 0.5 : 1);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// 촘촘한 박이 겹칠 때만 부드럽게 제한한다. 함께 듣기의 크기를 줄이기 전에 적용한다.
const clickCeiling = Float32Array.from({ length: 1025 }, (_, i) => {
  const sample = i / 512 - 1;
  const over = Math.max(0, Math.abs(sample) - 0.92);
  return sample - Math.sign(sample) * over ** 2 / 0.16;
});

async function read(name) {
  const response = await fetch(`sounds/${name}.wav`);
  if (!response.ok) throw new Error(`메트로놈 소리를 읽지 못했습니다: ${name}`);
  // 화면을 누르기 전에도 풀 수 있게 소리를 내지 않는 context를 쓴다.
  return new OfflineAudioContext(1, 1, 48000).decodeAudioData(await response.arrayBuffer());
}

const decoded = new Map(); // id → Promise<[강박, 약박]>
function load(id) {
  if (!decoded.has(id)) {
    const loading = Promise.all([read(id), read(`${id}_weak`)]);
    decoded.set(id, loading);
    loading.catch(() => decoded.delete(id)); // 다음에 다시 시도한다.
  }
  return decoded.get(id);
}

// 파일을 읽을 수 없을 때 쓸 짧은 클릭을 만든다.
let backupClick;
function backupBuffers() {
  if (backupClick) return backupClick;
  const rate = 48000;
  const size = Math.round(rate * 0.04);
  const context = new OfflineAudioContext(1, size, rate);
  backupClick = [0.9, 0.45].map((level) => {
    const buffer = context.createBuffer(1, size, rate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < size; i++) {
      const t = i / rate;
      samples[i] = level * Math.sin(2 * Math.PI * 1500 * t) * Math.exp(-150 * t);
    }
    return buffer;
  });
  return backupClick;
}

// 고른 소리를 누르기 전에 읽어 둔다.
export const preload = (id) => { load(id).catch(() => {}); };

// [찢어지게 더 크게]: 박을 한계 위로 16배 밀어 아래 clickCeiling 에서 잘라 낸다.
let boom = false;
export const setBoom = (on) => { boom = on; };

export function createMetronome({ onBeat, onWrap, onStop } = {}) {
  let sound = CLICKS[0].id;
  let fallbackSound = false;
  let loadedId;
  let buffers;
  let context;
  let levelOf = usual;
  let volume = 1;
  let hits;
  let out; // 메트로놈 크기. 예약해 둔 소리도 바로 바뀐다.
  let timer;
  let running = false;
  let turn = 0; // 읽는 동안 멈추거나 다시 시작하면 앞의 것을 버린다.
  let gap = 0.5;
  let beats = 4;
  let split = 1; // 한 박을 몇으로 쪼갤지
  let loop = null;
  let rest = 0; // 멈춰 있을 때의 자리
  let restOn = 0;
  let restOff = 0;
  let next = 0; // 다음에 예약할 소리. 박 = next / split
  let pieces = []; // 간격이 바뀌거나 처음으로 돌아갈 때마다 하나. n박의 시각 = base + (n + shift) × gap
  let turnGap = 0; // 다음에 처음으로 돌아갈 때부터 쓸 간격
  let turned = null; // 예약에 이미 넣은 turnGap { at, before }
  let coming = null; // 음악이 다음에 갈아탈 이음매 { at, a, b, rate, laps }
  let song = null; // 음악을 따라갈 때 { clicks, anchor }. 이때 next = 바퀴 × 개수 + 순서
  let queue = []; // 예약했지만 아직 들리지 않은 박

  function timeOf(n, piece = pieces.at(-1)) {
    if (!song) return piece.base + (n / piece.split + piece.shift) * piece.gap;
    const { clicks, anchor: { at, a, b, rate, loop: repeats } } = song;
    if (!clicks.length || (!repeats && n >= clicks.length)) return Infinity;
    const lap = Math.floor(n / clicks.length);
    if (coming && lap >= coming.laps) {
      return coming.at + ((lap - coming.laps) * (coming.b - coming.a) + clicks[n % clicks.length].time - coming.a) / coming.rate;
    }
    return at + (lap * (b - a) + clicks[n % clicks.length].time - a) / rate;
  }

  function position() {
    const now = heardAt();
    const piece = pieces.findLast(({ at }) => at <= now) ?? pieces[0];
    return Math.max(piece.first, (now - piece.base) / piece.gap - piece.shift);
  }

  const barOf = (n, piece) => piece.bars + Math.floor(n / piece.beats) - Math.floor(piece.first / piece.beats);

  // 가장 큰 소리(1)만 센 소리로 내고 나머지는 여린 소리로 낸다.
  function play(time, level) {
    const [hard, soft] = buffers;
    const gentle = level < 1;
    const source = new AudioBufferSourceNode(context, { buffer: gentle ? soft : hard });
    const gain = (gentle ? level * 2 : level) * (boom ? 16 : 1); // 여린 파일은 이미 절반(-6dB) 크기다.
    source.connect(new GainNode(context, { gain })).connect(hits);
    source.start(Math.max(0, time));
    return source;
  }

  function schedule() {
    for (;;) {
      const time = timeOf(next);
      if (!(time <= context.currentTime + AHEAD)) return; // 잘못된 숫자(NaN)여도 멎지 않게
      const piece = pieces.at(-1);
      let n = song ? next % song.clicks.length : next / piece.split;
      const part = song ? song.clicks[n].part : next % piece.split;
      const sub = part !== 0;
      let bar = song ? Math.floor(next / song.clicks.length) * song.bars + (song.clicks[n].bar ?? 0) - song.origin : barOf(n, piece);
      let wrap = false;
      if (!song && !sub) { // 되돌아가기와 새 간격·쪼개기는 박에서만
        wrap = Boolean(loop && n >= loop.to);
        const to = wrap ? loop.from : n;
        if (wrap) bar = barOf(n - 1, piece) + 1;
        if (wrap && turnGap) {
          turned = { at: time, before: gap };
          gap = turnGap;
          turnGap = 0;
        }
        if (piece.gap !== gap) pieces.push({ at: time, base: time, first: to, shift: -to, gap, split, beats, bars: bar });
        else if (wrap || piece.split !== split || piece.beats !== beats) {
          pieces.push({ ...piece, at: time, first: to, shift: piece.shift + n - to, split, beats, bars: bar });
        }
        n = to;
        next = n * split;
      }
      const level = song ? levelOf(song.clicks[n].beat, part, song.clicks[n].split) : levelOf(Math.floor(n) % beats, part, piece.split);
      let source;
      if (level && (!restOff || bar % (restOn + restOff) < restOn) && time >= context.currentTime - LATE) source = play(time, level);
      queue.push({ n, time, wrap, sub, source });
      next++;
    }
  }

  // 아직 나지 않은 예약을 지우고 다음 박부터 새 값으로 다시 예약한다.
  function replan() {
    if (!timer) return;
    const cut = context.currentTime + leadOf(context);
    if (turned?.at > cut) {
      turnGap = gap;
      gap = turned.before;
    }
    turned = null;
    for (const { time, source } of queue) if (time > cut) source?.stop();
    queue = queue.filter(({ time }) => time <= cut);
    if (song) {
      skipTo(cut);
    } else {
      pieces = pieces.filter(({ at }, i) => !i || at <= cut);
      next = firstIn(pieces.at(-1));
      while (timeOf(next) <= cut) next++;
    }
    schedule();
  }

  const firstIn = ({ first, split: parts }) => Math.ceil(first * parts - 1e-6) || 0; // -0은 0으로

  function skipTo(cut) {
    const { clicks, anchor: { at, a, b, rate, loop: repeats } } = song;
    next = repeats ? Math.max(0, Math.floor((cut - at) * rate / (b - a))) * clicks.length : 0;
    next = Math.max(next, song.first);
    if (coming && cut >= coming.at) {
      next = (coming.laps + Math.floor((cut - coming.at) * coming.rate / (coming.b - coming.a))) * clicks.length;
    }
    while (timeOf(next) <= cut) next++;
  }

  // 갈아탄 이음매가 지났으면 거기서부터 다시 센다.
  function passStep() {
    if (!coming || !song || context.currentTime < coming.at) return;
    const { laps, ...anchor } = coming;
    next = Math.max(0, next - laps * song.clicks.length);
    song = { ...song, anchor: { ...anchor, loop: true }, first: 0, origin: song.origin - laps * song.bars };
    coming = null;
  }

  function tick() {
    const now = heardAt();
    const mine = turn;
    while (queue[0]?.time <= now) {
      const { n, wrap, sub } = queue.shift();
      if (wrap) onWrap?.();
      if (mine === turn && !sub) onBeat?.(n);
      if (mine !== turn) return; // 콜백에서 멈추거나 다시 시작했다.
    }
    while (pieces[1]?.at <= now) pieces.shift();
    schedule();
    passStep();
  }

  function stop() {
    turn++;
    if (pieces.length) rest = position();
    running = false;
    clearInterval(timer);
    timer = undefined;
    context?.removeEventListener('statechange', interrupted);
    // 이미 나고 있는 소리는 짧으니 그대로 끝나게 둔다.
    for (const { time, source } of queue) if (time > context.currentTime) source?.stop();
    pieces = [];
    queue = [];
    song = coming = turned = null;
    turnGap = 0;
  }

  function interrupted() {
    if (context.state === 'running') return;
    stop();
    onStop?.();
  }

  const readSound = (id, fallback) => fallback ? load(id).catch(backupBuffers) : load(id);

  // 시작하면 true, 읽는 사이 멈췄으면 false, 소리를 못 읽으면 reject.
  async function begin(place) {
    stop();
    const mine = turn;
    running = true;
    context = audio(); // 누르는 동작 안이어야 하므로 await보다 먼저
    if (out?.context !== context) {
      out = new GainNode(context, { gain: volume });
      hits = new WaveShaperNode(context, { curve: clickCeiling });
      hits.connect(out).connect(audioOutput(context));
    }
    // 다 준비됐으면 기다리지 않는다. 음악의 첫 박을 놓치지 않으려는 것이다.
    if (loadedId !== sound || !awake()) {
      try {
        const id = sound;
        const [loaded] = await Promise.all([loadedId === id ? buffers : readSound(id, fallbackSound), wake()]);
        if (mine !== turn) return false;
        if (id === sound) [buffers, loadedId] = [loaded, id];
        else buffers ??= loaded; // 새로 고른 소리는 setSound가 이어서 바꾼다.
      } catch (error) {
        if (mine !== turn) return false;
        running = false;
        throw error;
      }
    }
    context.addEventListener('statechange', interrupted);
    interrupted(); // 읽는 동안 끊겼을 수 있다.
    if (!running) return false;
    place();
    schedule();
    timer = setInterval(tick, 15);
    return true;
  }

  function setTempo({ bpm = 60 / gap, beats: count = beats, split: parts = split }) {
    gap = 60 / clamp(bpm, 20, 400);
    beats = clamp(Math.round(count), 1, 12);
    split = clamp(Math.round(parts), 1, 4);
  }

  return {
    // 읽지 못하면 reject. 재생 중이면 다음 박부터 새 소리.
    async setSound(id, { fallback = false } = {}) {
      sound = id;
      fallbackSound = fallback;
      if (!fallback && buffers && buffers === backupClick) loadedId = undefined;
      const loaded = await readSound(id, fallback);
      if (sound !== id || fallbackSound !== fallback) return;
      [buffers, loadedId] = [loaded, id];
      replan();
    },
    // level(beat, part, split)은 0~1, 0이면 내지 않는다. 재생 중이면 다음 소리부터. 멈춰도 남는다.
    setLevels(level) {
      levelOf = level;
      replan();
    },
    // 몇 마디 치고 몇 마디 쉴지. 쉬는 마디에도 박과 자리는 그대로 간다.
    setRest(on, off) {
      restOn = on;
      restOff = off;
      replan();
    },
    // 전체 크기 0~1. 멈춰도 남는다.
    setVolume(value) {
      volume = boom && value ? 1 : value;
      out?.gain.setTargetAtTime(volume, context.currentTime, 0.01);
    },
    // at은 from을 낼 context 시각. 없으면 바로 낸다.
    // split: 1=4분음표, 2=8분, 3=셋잇단, 4=16분. from과 beat, onBeat의 단위는 언제나 박이다.
    start({ bpm, beats: count, split: parts = 1, from = 0, at: when = 0 }) {
      setTempo({ bpm, beats: count, split: parts });
      const started = begin(() => {
        const at = Math.max(when, context.currentTime + leadOf(context));
        pieces = [{ at, base: at, first: from, shift: -from, gap, split, beats, bars: 0 }];
        next = firstIn(pieces[0]);
      });
      if (!pieces.length) rest = from;
      return started;
    },
    // 음악(loop.js의 anchor)과 같은 시계로 곡 시각마다 소리를 낸다. clicks: { time, beat, part, split, bar }
    // onBeat는 구간 안 clicks의 몇 번째인지 주고(쪼갠 박도 센다), 쪼갠 박에는 부르지 않는다.
    follow({ clicks, anchor, from = anchor.a, keepBars = false, barOffset = 0 }) {
      passStep();
      const previous = keepBars && song;
      const laps = previous ? Math.max(0, Math.floor((heardAt() - previous.anchor.at) * previous.anchor.rate /
        (previous.anchor.b - previous.anchor.a))) : 0;
      return begin(() => {
        const { a, b } = anchor;
        // 소수 오차로 구간 첫 박이 빠지거나 끝 박(다음 바퀴의 첫 박)이 끼지 않게 1ms 당겨 자른다.
        const inside = clicks.filter(({ time }) => time >= a - 0.001 && time < b - 0.001).sort((x, y) => x.time - y.time);
        const bars = (inside.at(-1)?.bar ?? 0) - (inside[0]?.bar ?? 0) + 1;
        const start = inside.findIndex(({ time }) => time >= from - 0.001);
        const first = start < 0 ? inside.length : start;
        const origin = previous ? previous.origin - laps * previous.bars
          : ((inside.findLast(({ time }) => time <= from + 0.001) ?? inside[0])?.bar ?? 0) - barOffset;
        song = { clicks: inside, anchor, bars, first, origin };
        skipTo(context.currentTime - LATE);
      });
    },
    // 음악이 laps바퀴 뒤 at에서 다른 빠르기로 갈아탄다. null이면 갈아타지 않는다.
    setStep(step) {
      passStep();
      coming = step;
      if (song) replan();
    },
    // 다음에 처음으로 돌아가는 박부터 새 BPM. 0이면 바꾸지 않는다.
    changeAtWrap(bpm) {
      if (!bpm && !turnGap && !turned) return;
      if (turned?.at <= context.currentTime + leadOf(context)) turned = null;
      if (turned) {
        gap = turned.before;
        turned = null;
      }
      turnGap = bpm && 60 / clamp(bpm, 20, 400);
      replan();
    },
    // 다음 박부터 새 값
    change(tempo) {
      turnGap = 0;
      turned = null;
      setTempo(tempo);
      replan();
    },
    // [from, to) 박을 반복한다. 이미 to를 지났으면 다음 박에 from으로 간다. 멈춰도 남는다.
    setLoop(from, to) {
      loop = to == null ? null : { from: Math.round(from), to: Math.round(to) };
      if (loop && loop.to <= loop.from) loop = null;
      replan();
    },
    stop,
    get running() { return running; },
    get beat() { return pieces.length ? position() : rest; },
  };
}
