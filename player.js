import { audio, audioOutput, getMasterVolume, heardAt, leadOf, wake } from './sound.js';
import { beatSnapFraction, endSec, validCountIn } from './timing.js';

const defaultLoop = { a: null, b: null, rate: 1, prepSec: 0 };
const READY = 3; // 틈 없는 반복이 준비되기를 기다리는 가장 긴 시간(초)
const formatHelp = '미디어를 재생할 수 없습니다. MP3 또는 MP4(H.264 영상, AAC 음성)를 사용해 주세요.';
const clickHelp = '소리를 내지 못했습니다. 다시 누르거나 다른 메트로놈 소리를 골라 주세요.';
const mixHelp = '이 음악은 메트로놈과 함께 들을 수 없습니다.';
const volumeHelp = '소리를 내지 못했습니다. 전체 음량을 100%로 올리고 다시 재생해 주세요.';
const leadHelp = '메트로놈 소리를 준비하지 못했습니다. 다시 눌러 주세요.';
const leadTimeHelp = '마디 길이를 알 수 없습니다. 첫 박과 BPM을 확인해 주세요.';
const leadVolumeHelp = '전체 음량이 0입니다. 소리 설정에서 음량을 올려 주세요.';

// 메트로놈의 박 번호와 곡 시각을 마디로 잇는다. 마디 사이 빈 시간은 없는 것으로 본다.
export function beatMap(bars, beats, duration, tempo = false) {
  const spans = bars.map(({ start }, i) => ({ start, length: endSec(bars, i, duration) - start }));
  // BPM을 적은 곡의 0초에서 잘린 첫 마디는 앞이 지나간 온전한 마디로 센다.
  if (tempo && spans[1] && spans[0].start === 0 && spans[0].length < spans[1].length - 1e-6) {
    spans[0] = { start: spans[0].length - spans[1].length, length: spans[1].length };
  }
  return {
    total: bars.length * beats,
    end: spans.at(-1).start + spans.at(-1).length,
    time(beat) {
      const i = Math.min(bars.length - 1, Math.max(0, Math.floor(beat / beats)));
      return Math.max(0, spans[i].start + spans[i].length * Math.min(1, Math.max(0, beat / beats - i)));
    },
    beat(time) {
      const i = Math.max(0, spans.findLastIndex(({ start }) => start <= time + 1e-6));
      const beat = (i + Math.min(1, Math.max(0, (time - spans[i].start) / spans[i].length))) * beats;
      // Safari가 멈춘 자리를 조금 다르게 알려 줘도 그 박을 빠뜨리지 않는다.
      return Math.abs(beat - Math.round(beat)) < beatSnapFraction ? Math.round(beat) : beat;
    },
  };
}

// 음악과 함께 칠 박의 곡 시각. 마디 시작마다 다시 맞춘다.
// tempo면 첫 마디 앞의 전주에도 같은 간격으로 이어 친다.
export function clickTimes(bars, beats, duration, split = 1, tempo = false) {
  const count = beats * split;
  const first = bars[0].start;
  const firstLength = tempo && bars[1] ? bars[1].start - first : Infinity;
  const whole = first > 0 && tempo && bars[1] ? endSec(bars, 1, duration) - bars[1].start : 0;
  const pickup = firstLength < whole - 1e-6;
  // 짧은 첫 마디 앞에서는 예비 박과 같은 간격으로 정박만 친다.
  // 몇 ms만 당겨진 마디는 쪼개기를 그대로 둔다.
  const introSplit = firstLength < whole * 0.9 ? 1 : split;
  const introCount = beats * introSplit;
  const gap = (pickup ? whole : firstLength) / introCount;
  const intro = Array.from({ length: Math.floor((first + 1e-6) / gap) }, (_, i) => {
    const n = introCount - 1 - i % introCount;
    return { time: first - (i + 1) * gap, beat: Math.floor(n / introSplit), part: n % introSplit,
      split: introSplit, bar: -1 - Math.floor(i / introCount) };
  }).reverse();
  return intro.concat(bars.flatMap(({ start }, i) => {
    const end = bars[i + 1]?.start ?? endSec(bars, i, duration);
    const shortFirst = i === 0 && pickup;
    const next = i === 0 && start === 0 && bars[1] ? endSec(bars, 1, duration) - end : 0;
    // 0초에서 잘린 짧은 첫 마디는 다음 마디의 박 간격으로 뒤에서부터 센다.
    // BPM을 적은 곡은 첫 박을 조금만 당겨도 잘린 것이다.
    const length = end - start < (tempo ? next - 1e-6 : next * 0.9) ? next : end - start;
    const tolerance = Math.max(0.02, length / beats * beatSnapFraction);
    const clicks = Array.from({ length: count }, (_, n) => {
      const time = shortFirst ? start + n * whole / count : end - length * (count - n) / count;
      const part = n % split;
      const snap = part === 0 && time < start && start - time < tolerance;
      return { time: snap ? start : time, beat: Math.floor(n / split), part, split, bar: i };
    });
    // 둘째 마디의 첫 박에 반 간격보다 가까운 클릭은 뺀다. 첫 마디의 시작은 남긴다.
    return clicks.filter(({ time }) => shortFirst ? time === start || end - time >= whole / (2 * count) : time >= start - 1e-6);
  }));
}

// 함께 들을 때 둘을 더해도 1을 넘어 깨지지 않게 같은 비율로 줄인다. 둘 다 1이면 반씩이다.
// [최대](max)는 메트로놈을 줄이지 않고 음악만 자리를 내준다.
export function mixVolumes({ music, click, max, boom }) {
  // shortcut: max에서는 박과 음악이 겹치는 순간 합이 1을 넘어 잘릴 수 있다. 거슬리면 음악을 더 줄인다.
  if (max || boom) return { music: music / (1 + music), click: 1 };
  const room = 1 / Math.max(1, music + click);
  return { music: music * room, click: click * room };
}

// 소리는 셋 중 하나가 낸다: video(engine null), 틈 없는 반복기('song'), 메트로놈('click').
export function createPlayer(video, { onTime, onCount, onLead, onRate, onStart, onSeek, onEnd, onError, onMixFallback, onStop, onMediaChange, createLooper, createMetronome }) {
  const native = video;
  let routed;
  let motion = 0;
  let loop = defaultLoop;
  let phase = 'paused';
  let started = false;
  let laps = 0; // 지금 빠르기로 돈 바퀴. loop.ramp { every, step, max }가 있을 때 쓴다.
  let count = 0;
  let frame;
  let session;
  let mediaUrl;
  let spare;
  let engine = null;
  let music = null; // 반복기가 풀 음악. 영상 곡은 null
  let loaded; // 음악 풀기의 약속
  let heard; // 반복기가 지금 내는 구간
  let turn = 0; // 마지막 준비 요청만 쓴다.
  let plan = null; // fallbackDuration이 있으면 반주가 실패해도 악보 길이로 메트로놈을 친다.
  let map;
  const primed = new WeakSet();
  let counter; // 들어가기 전에 한 마디를 치는 메트로놈
  let leading = null; // 치는 중이면 다시 칠 때 쓸 countIn
  const chosen = { level: undefined, volumes: { music: 1, click: 1 }, sound: undefined };
  let late = 0.05; // video가 play() 뒤 소리를 내기까지(초). 낼 때마다 새로 잰다.
  const looper = createLooper?.({
    onWrap: wrapped,
    onStep: (step) => { if (plan) metronome.setStep(step); },
    onStop: stoppedOutside,
    onError: () => { if (!fallbackToClick()) stoppedOutside(); },
    onEnd: () => { if (engine === 'song') finish(video.duration); },
  });
  const metronome = createMetronome?.({ onWrap: () => { if (engine === 'click') wrapped(); }, onStop: stoppedOutside });

  function keepPitch(element) {
    if ('preservesPitch' in element) element.preservesPitch = true;
    else if ('webkitPreservesPitch' in element) element.webkitPreservesPitch = true;
  }
  keepPitch(native);

  const duration = () => plan?.fallbackDuration && (video.error || !(video.duration > 0) || !Number.isFinite(video.duration))
    ? plan.fallbackDuration : video.duration;

  function hasRange() {
    return Number.isFinite(loop.a) && Number.isFinite(loop.b) &&
      loop.a >= 0 && loop.a < loop.b && loop.b <= duration();
  }

  function resetCount() {
    count = 0;
    onCount(count);
  }

  const now = () => engine === 'song' ? looper.time : engine === 'click' ? map.time(metronome.beat) : video.currentTime;

  function reportTime() {
    onTime(now());
  }

  function pause() {
    const at = engine && now();
    phase = 'paused';
    session?.abort();
    cancelAnimationFrame(frame);
    endLead();
    if (engine) {
      engine = null;
      looper?.stop();
      metronome?.stop();
    }
    video.pause();
    if (at !== null) video.currentTime = at; // 멈춘 자리는 늘 video가 기억한다.
  }

  // 반복기로 낼 구간. 함께 들을 때는 반복이 아니어도 곡 전체를 낸다.
  function wanted() {
    if (!looper || !music || (plan && !plan.mixed)) return null;
    if (hasRange()) return { a: loop.a, b: loop.b, rate: loop.rate };
    return plan && Number.isFinite(video.duration) ? { a: 0, b: video.duration, rate: loop.rate, loop: false } : null;
  }

  const songReady = () => {
    const want = wanted();
    return Boolean(want) && looper.ready(want);
  };
  const loadMusic = () => (loaded ??= looper && music ? looper.load(music) : Promise.resolve(false));

  // 끝날 때까지는 지금 소리를 그대로 두고, 준비되면 같은 자리에서 갈아탄다.
  async function prepare() {
    const mine = ++turn;
    const want = wanted();
    if (!want) return;
    const ok = await loadMusic() && mine === turn && await looper.prepare(want);
    if (mine !== turn) return;
    if (!ok && fallbackToClick()) return;
    if (plan && !ok && phase !== 'paused') fail(mixHelp);
    else if (plan && phase === 'waiting') launch('song', video.currentTime);
    else if (engine === 'song' && ['a', 'b', 'rate'].some((key) => heard[key] !== want[key])) {
      if (ok) sound(looper.time, undefined, heard.a === want.a && heard.b === want.b);
      else {
        pause();
        void play(undefined, false, true);
      }
    } else if (ok && engine === 'song') aim();
  }

  // 반복기가 지금 구간을 낼 수 있을 때까지. 못 내거나 READY초가 지나면 그냥 끝난다.
  async function loopReady(signal) {
    const want = wanted();
    if (want) await Promise.race([loadMusic().then((ok) => ok && looper.prepare(want)), wait(READY, signal)]);
  }

  const tempo = () => Math.min(400, Math.max(20, plan.bpm * loop.rate));

  // 다음 바퀴부터 쓸 빠르기. 더 올릴 것이 없으면 0
  function nextRate() {
    const { ramp, rate } = loop;
    return ramp && hasRange() && rate < ramp.max - 1e-9 ? Math.min(ramp.max, Math.round((rate + ramp.step) * 1e6) / 1e6) : 0;
  }

  // 다음에 빨라질 이음매를 미리 예약한다. video는 repeat()에서 바꾼다.
  function aim() {
    const rate = nextRate();
    if (!loop.ramp) return;
    if (engine === 'song' && rate) looper.stepUp(rate, loop.ramp.every - laps);
    if (engine === 'click') metronome.changeAtWrap(rate && laps >= loop.ramp.every - 1 ? Math.min(400, Math.max(20, plan.bpm * rate)) : 0);
  }

  function speedUp(rate) {
    laps = 0;
    loop = { ...loop, rate };
    video.playbackRate = rate;
    onRate?.(rate);
  }

  function sound(sec, at, keepBars = false) {
    const { signal } = session;
    const kind = engine;
    let clicks;
    if (engine === 'song') {
      heard = wanted();
      try {
        looper.start(sec, at);
      } catch (error) {
        if (fallbackToClick(sec, at)) return false;
        throw error;
      }
      if (plan) clicks = metronome.follow({
        clicks: clickTimes(plan.bars, plan.beats, video.duration, plan.split, plan.tempo), anchor: looper.anchor, from: sec, keepBars,
      });
    } else {
      map = beatMap(plan.bars, plan.beats, duration(), plan.tempo);
      if (hasRange()) metronome.setLoop(map.beat(loop.a), map.beat(loop.b));
      else metronome.setLoop(null);
      clicks = metronome.start({ bpm: tempo(), beats: plan.beats, split: plan.split, from: map.beat(sec), at });
    }
    aim();
    Promise.all([clicks, wake()]).catch(() => { if (!signal.aborted && engine === kind) fail(clickHelp); });
  }

  function launch(kind, sec, at) {
    cancelAnimationFrame(frame);
    phase = 'playing';
    engine = kind;
    video.pause();
    if (sound(sec, at) !== false) frame = requestAnimationFrame(tick);
  }

  function fallbackToClick(sec, at) {
    if (!plan?.fallbackDuration || !plan.mixed) return false;
    const resume = phase === 'waiting' || engine === 'song';
    const from = sec ?? now();
    turn++;
    engine = null;
    plan = { ...plan, mixed: false };
    looper?.stop();
    metronome.setVolume(1);
    if (resume) launch('click', from, at);
    onMixFallback?.();
    return true;
  }

  function counted() {
    onCount(++count);
    // 마지막 바퀴에는 다음 구간을 미리 준비한다.
    if (engine === 'song' && loop.next && heard.rate === loop.rate && count === loop.rounds - 1) void looper.prepare({ ...loop.next, rate: loop.rate });
  }

  function wrapped(stepped) {
    if (!engine) return;
    counted();
    // 한 바퀴를 알리는 동안 멈추거나 구간이 바뀌었을 수 있다.
    if (!engine || !loop.ramp) return;
    laps++;
    const rate = nextRate();
    if (engine === 'song') {
      if (!stepped) return;
      heard = { ...heard, rate: stepped };
      if (stepped !== rate) return; // 경계에서 사용자가 빠르기를 바꿨다. 준비되면 그것으로 갈아탄다.
      speedUp(rate);
      aim();
    } else {
      if (rate && laps >= loop.ramp.every) speedUp(rate);
      aim();
    }
  }

  function finish(sec) {
    pause();
    video.currentTime = Math.min(sec, duration());
    reportTime();
    onEnd?.();
    onStop?.();
  }

  function stoppedOutside() {
    if (!engine && !leading) return;
    pause();
    onStop?.();
  }

  // 이미 예약된 다음 소리가 나기 직전에 끝낸다.
  function engineTick() {
    frame = requestAnimationFrame(tick);
    reportTime();
    const last = hasRange() ? count === loop.rounds - 1 : engine === 'click';
    if (!last) return;
    const left = engine === 'song' ? (heard.b - looper.time) / heard.rate
      : ((hasRange() ? map.beat(loop.b) : map.total) - metronome.beat) * 60 / tempo();
    if (left > audio().currentTime - heardAt() + (hasRange() ? 0.02 : 0.05)) return;
    if (hasRange()) counted();
    else finish(map.end);
  }

  function fail(message) {
    pause();
    onError(message);
  }

  function setSource(media) {
    const previous = mediaUrl;
    mediaUrl = URL.createObjectURL(media);
    swapMedia(native);
    if (routed?.element.hasAttribute('src')) clearMedia(routed.element);
    video.src = mediaUrl;
    if (previous) URL.revokeObjectURL(previous);
    video.playbackRate = loop.rate;
    started = false;
  }

  // 변환한 음악을 기기가 거부하면 원래 파일로 한 번 더 연다.
  function mediaError() {
    if (plan?.fallbackDuration) {
      fallbackToClick();
      return;
    }
    if (!spare) return fail(formatHelp);
    const wasPlaying = phase !== 'paused';
    pause();
    setSource(spare);
    spare = null;
    if (wasPlaying) onStop?.();
  }

  function playbackError(signal, error) {
    if (!signal.aborted) {
      fail(error.name === 'NotAllowedError' ? '재생을 시작하려면 재생 버튼을 한 번 더 눌러 주세요.' : formatHelp);
    }
  }

  function clearMedia(element) {
    element.removeAttribute('src');
    element.load();
  }

  // Web Audio에 잇고 나면 연결을 되돌릴 수 없다. 100% 재생에는 원래 video를 쓴다.
  function mediaForPlayback({ prime = false } = {}) {
    if (getMasterVolume() === 1) return native;
    const context = audio();
    if (routed?.context !== context) {
      const element = native.cloneNode(false);
      if (routed && routed.element !== video) clearMedia(routed.element);
      routed?.source?.disconnect();
      routed = { element, context };
      keepPitch(element);
    }
    if (routed.element.src !== mediaUrl) routed.element.src = mediaUrl;
    // 누르는 동작 안에서 video를 켜 두되, 실제로 video가 소리를 낼 때만 잇는다.
    if (!prime && !routed.source) {
      routed.source = context.createMediaElementSource(routed.element);
      routed.source.connect(audioOutput(context));
    }
    return routed.element;
  }

  function swapMedia(next) {
    if (next === video) return;
    const previous = video;
    listenMedia(previous, false);
    previous.pause();
    next.hidden = previous.hidden;
    previous.replaceWith(next);
    video = next;
    onMediaChange?.(next, previous);
    listenMedia(next, true);
    if (previous !== native && previous !== routed?.element) clearMedia(previous);
  }

  function moveMedia(target) {
    if (target === video) return;
    const at = video.currentTime;
    swapMedia(target);
    if (target.currentTime !== at) target.currentTime = at; // 메타데이터가 아직 없으면 첫 재생 위치가 된다.
    target.playbackRate = loop.rate;
  }

  async function primeMotion({ once = false, useActive = false, from, silent = false } = {}) {
    const target = useActive ? video : mediaForPlayback({ prime: true });
    if (once && primed.has(target)) return;
    if (target !== video && from !== undefined) target.currentTime = from;
    const muted = target.muted;
    if (silent) target.muted = true;
    let playback;
    try {
      playback = target.play();
      primed.add(target);
      target.pause();
    } finally {
      if (silent) target.muted = muted;
    }
    await playback;
  }

  async function startMotion(signal, measureFrom) {
    const mine = ++motion;
    phase = 'playing';
    let target;
    try {
      target = mediaForPlayback();
      moveMedia(target);
      if (measureFrom !== undefined) measureStart(target, measureFrom, signal);
      const playback = target.play();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(tick);
      await Promise.all([playback, target !== native && wake()]);
    } catch (error) {
      if (mine !== motion || signal.aborted) return;
      if (!target || (target !== native && error.name !== 'NotAllowedError' && !target.error)) fail(volumeHelp);
      else playbackError(signal, error);
    }
  }

  function measureStart(target, from, signal) {
    const called = performance.now();
    function clear() {
      target.removeEventListener('timeupdate', measure);
      signal.removeEventListener('abort', clear);
    }
    function measure() {
      const passed = (target.currentTime - from) / loop.rate;
      if (target === video && passed < 0.15) return; // 막 켜졌을 때의 시각은 고르지 않는다.
      if (target === video && passed < 1) late = Math.min(0.4, Math.max(0, (performance.now() - called) / 1000 - passed));
      clear();
    }
    target.addEventListener('timeupdate', measure);
    signal.addEventListener('abort', clear);
  }

  async function startAtA(signal, prepSec) {
    phase = 'waiting';
    if (video.currentTime !== loop.a || video.seeking) {
      await new Promise((resolve) => {
        function finish() {
          if (!signal.aborted && video.seeking) return;
          video.removeEventListener('seeked', finish);
          signal.removeEventListener('abort', finish);
          resolve();
        }
        video.addEventListener('seeked', finish);
        signal.addEventListener('abort', finish);
        if (video.currentTime !== loop.a) video.currentTime = loop.a;
        reportTime();
      });
    }
    if (signal.aborted) return;

    if (prepSec) {
      await new Promise((resolve) => {
        const timer = setTimeout(finish, prepSec * 1000);
        function finish() {
          clearTimeout(timer);
          signal.removeEventListener('abort', finish);
          resolve();
        }
        signal.addEventListener('abort', finish);
      });
    }
    if (!signal.aborted) await startMotion(signal);
  }

  async function start(signal, fromA, prepSec, measureFrom) {
    try {
      if (fromA) await startAtA(signal, prepSec);
      else await startMotion(signal, measureFrom);
    } catch (error) {
      playbackError(signal, error);
    }
  }

  function repeat() {
    if (songReady()) {
      laps++;
      launch('song', loop.a);
      counted();
      return;
    }
    phase = 'waiting';
    cancelAnimationFrame(frame);
    video.pause();
    const { signal } = session;
    onCount(++count);
    const rate = nextRate();
    if (!signal.aborted && loop.ramp && ++laps >= loop.ramp.every && rate) {
      speedUp(rate);
      void prepare();
    }
    if (!signal.aborted) void start(signal, true, loop.prepSec);
  }

  function tick() {
    if (phase !== 'playing') return;
    if (engine) return engineTick();
    if (hasRange() && !video.seeking && video.currentTime >= loop.b) repeat();
    else {
      frame = requestAnimationFrame(tick);
      reportTime();
    }
  }

  function ended() {
    if (engine || phase !== 'playing' || !video.ended) return;
    if (hasRange()) repeat();
    else {
      pause();
      reportTime();
      onEnd?.();
      onStop?.();
    }
  }

  // 이어폰을 빼거나 전화가 와서 기기가 멈춘 경우에도 상태를 맞춘다.
  function pausedOutside() {
    if (engine || phase !== 'playing' || !video.paused || video.ended) return;
    pause();
    onStop?.();
  }

  function visibilityChanged() {
    if (!document.hidden) return;
    const wasPlaying = phase !== 'paused';
    pause();
    if (wasPlaying) onStop?.();
  }

  function endLead() {
    if (!leading) return;
    leading = null;
    counter?.stop();
    onLead?.(0);
  }

  const wait = (sec, signal) => new Promise((resolve) => {
    const timer = setTimeout(finish, Math.max(0, sec * 1000));
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish);
  });

  // 한 마디를 치기 시작하고 음악이 들어갈 context 시각을 준다. 소리를 못 내면 0(바로 들어간다).
  async function countOff({ length, times }, signal, required) {
    try {
      counter ??= createMetronome({
        onBeat: (n) => onLead?.(n + 1),
        onStop: () => loop.requireLead && phase === 'counting' ? fail(leadHelp) : stoppedOutside(),
      });
      if (chosen.level) counter.setLevels(chosen.level);
      // 메트로놈 소리를 껐어도 들어가는 박은 들려야 한다.
      const { music, click: loud } = mixVolumes(chosen.volumes);
      counter.setVolume(plan?.mixed ? loud || music || (required ? 1 : 0) : 1);
      const context = audio();
      const ready = Promise.all([chosen.sound && counter.setSound(chosen.sound, chosen.soundOptions), wake()]).then(() => true);
      if (!await Promise.race([ready, wait(READY, signal)]) || signal.aborted) return 0;
      const at = context.currentTime + leadOf(context);
      const clicks = times.map((time, beat) => ({ time, beat, part: 0, split: 1 }));
      const followed = counter.follow({ clicks, anchor: { at, a: 0, b: length, rate: loop.rate, loop: false } });
      if (await Promise.race([followed, wait(READY, signal).then(() => false)]) === false) return 0;
      return at + length / loop.rate;
    } catch {
      return 0;
    }
  }

  async function leadIn(countIn, lead, required) {
    const { signal } = session;
    const { from } = lead;
    phase = 'counting';
    leading = countIn;
    try {
      audio(); // 누르는 동작 안에서 소리 장치와 video를 켜 둔다.
    } catch {
      return fail(leadHelp);
    }
    if (!plan?.fallbackDuration) void primeMotion({ useActive: Boolean(plan), from, silent: required }).catch(() => {});
    if (video.currentTime !== from) video.currentTime = from;
    reportTime();
    const preparing = prepare();
    // 음악이 준비된 뒤에 센다. 반복은 오래 걸리면 video로 들어간다.
    if (plan?.mixed) {
      if (plan.fallbackDuration && !wanted()) fallbackToClick();
      await preparing;
    } else if (!plan) await loopReady(signal);
    if (signal.aborted) return;
    if (required && getMasterVolume() === 0) return fail(leadVolumeHelp);
    const at = await countOff(lead, signal, required);
    if (signal.aborted) return;
    if (required && !at) return fail(leadHelp);
    // 소리 장치로 내는 것은 조금 일찍 예약하고, video는 늦게 나는 만큼 앞당겨 누른다.
    if (at) await wait(at - audio().currentTime - 0.4, signal);
    if (signal.aborted) return;
    if (required && getMasterVolume() === 0) return fail(leadVolumeHelp);
    if (required) onStart?.(from);
    const kind = plan && !plan.mixed ? 'click' : songReady() ? 'song' : null;
    if (kind) launch(kind, from, at);
    else if (plan) {
      phase = 'waiting';
      void prepare();
    } else {
      if (at) await wait(at - heardAt() - late, signal);
      if (signal.aborted) return;
      void start(signal, false, 0, from);
    }
    if (at) await wait(at - heardAt(), signal);
    if (!signal.aborted) endLead();
  }

  // countIn(곡 시각)이 있으면 한 마디를 먼저 친다(timing.js countIn).
  async function play(countIn, afterSeek = false, continuing = false) {
    if (!mediaUrl || document.hidden || phase !== 'paused') return;
    session = new AbortController();
    const { signal } = session;
    let fromA = hasRange() && (!started || video.currentTime < loop.a || video.currentTime >= loop.b);
    const prepSec = started ? 0 : loop.prepSec;
    started = true;
    const mixed = Boolean(plan?.mixed);
    const last = plan && !mixed ? beatMap(plan.bars, plan.beats, duration()).end : video.duration;
    const nearEnd = !hasRange() && video.currentTime > last - 0.05;
    const from = fromA ? loop.a : (plan ? nearEnd : video.ended) ? 0 : video.currentTime;
    const leadFrom = nearEnd ? 0 : from;
    const lead = countIn && createMetronome && Number.isFinite(duration())
      ? countIn(plan && !mixed ? Math.max(leadFrom, plan.bars[0].start) : leadFrom) : null;
    const required = loop.requireLead && !continuing;
    if (required && getMasterVolume() === 0) return fail(leadVolumeHelp);
    if (required && !createMetronome) return fail(leadHelp);
    if (required && !validCountIn(lead)) return fail(leadTimeHelp);
    if (!required && !afterSeek) onStart?.(lead && nearEnd ? 0 : from);
    if (lead) return leadIn(countIn, lead, required);
    if (plan?.fallbackDuration || (plan && !mixed) || wanted()) {
      audio(); // 누르는 동작 안에서 소리 장치를 켠다.
      const ready = songReady();
      if (plan || ready) {
        // 나중에 video로 돌아가도 Safari가 막지 않게 한 번 눌러 둔다.
        if (!plan?.fallbackDuration) void primeMotion({ once: true, useActive: true }).catch(() => {});
        if (!mixed || ready) return launch(ready ? 'song' : 'click', from);
        phase = 'waiting';
        if (video.currentTime !== from) video.currentTime = from;
        return wanted() ? void prepare() : void fallbackToClick();
      }
      // 준비되면 첫 바퀴부터 틈 없이 낸다. 못 하거나 오래 걸리면 video로 낸다.
      void primeMotion({ once: true, from }).catch(() => {});
      phase = 'loading';
      if (fromA && video.currentTime !== loop.a) video.currentTime = loop.a;
      reportTime();
      await loopReady(signal);
      if (signal.aborted) return;
      if (songReady()) return launch('song', video.currentTime);
      fromA &&= video.currentTime === loop.a; // 기다리는 동안 자리를 옮겼으면 거기서 낸다.
    }
    if (fromA && (prepSec || video.currentTime !== loop.a || video.seeking)) {
      // Safari needs play() in the tap handler, even when playback starts later.
      primeMotion({ from }).catch((error) => {
        if (getMasterVolume() === 1 && error.name !== 'AbortError') playbackError(signal, error);
      });
    }
    await start(signal, fromA, prepSec);
  }

  const mediaEvents = { timeupdate: reportTime, loadedmetadata: prepare, ended, pause: pausedOutside, error: mediaError };
  function listenMedia(target, listen) {
    for (const [type, handle] of Object.entries(mediaEvents)) {
      if (listen) target.addEventListener(type, handle);
      else target.removeEventListener(type, handle);
    }
  }
  listenMedia(video, true);
  document.addEventListener('visibilitychange', visibilityChanged);

  return {
    // seamless는 반복기가 풀 음악이다.
    load(media, original = null, seamless = null) {
      pause();
      looper?.unload();
      turn++;
      laps = 0;
      loaded = undefined;
      music = seamless;
      plan = null;
      spare = original;
      loop = defaultLoop;
      setSource(media);
      resetCount();
      onTime(0);
    },
    setLoop(next, reset = false) {
      const changed = next.a !== loop.a || next.b !== loop.b;
      const required = loop.requireLead;
      if (changed || reset || next.rate !== loop.rate) laps = 0;
      loop = { ...next };
      video.playbackRate = loop.rate;
      if (leading && phase === 'counting') {
        // 치는 중에 빠르기나 구간이 바뀌면 처음부터 다시 친다.
        const countIn = leading;
        pause();
        if (required && !loop.requireLead) return;
        if (changed) {
          started = false;
          resetCount();
        }
        return void play(countIn, !changed);
      }
      if (!changed && !reset) {
        if (engine === 'click') metronome.change({ bpm: tempo(), beats: plan.beats });
        if (engine === 'click') aim();
        return void prepare();
      }
      const restart = phase === 'waiting' || phase === 'loading' || (phase === 'playing' && hasRange());
      started = false;
      resetCount();
      if (restart || (engine === 'song' && !plan)) {
        pause();
        void play(undefined, false, true);
      } else if (engine === 'click') metronome.setLoop(null);
      void prepare();
    },
    // null이면 음악만 듣는다.
    setMetronome(next) {
      pause();
      plan = next;
      if (!plan) looper?.setVolume?.(1);
      void prepare();
    },
    setSound(id, options) {
      chosen.sound = id;
      chosen.soundOptions = options;
      counter?.setSound(id, options).catch(() => {}); // 들어가는 중에 바꿔도 남은 박부터 새 소리.
      return metronome.setSound(id, options);
    },
    setLevels(level) {
      chosen.level = level;
      metronome.setLevels(level);
    },
    setRest(on, off) {
      metronome.setRest(on, off);
    },
    // 함께 들을 때만 쓴다. 하나만 들을 때는 언제나 원래 크기다.
    setVolumes(volumes) {
      chosen.volumes = volumes;
      const { music, click } = plan?.mixed ? mixVolumes(volumes) : { music: 1, click: 1 };
      looper?.setVolume?.(music);
      metronome.setVolume(click);
    },
    updateOutput() {
      if (loop.requireLead && phase === 'counting' && getMasterVolume() === 0) return fail(leadVolumeHelp);
      if (engine) return;
      const full = getMasterVolume() === 1;
      if (phase === 'paused') {
        if (full) moveMedia(native);
        return;
      }
      if (phase === 'playing' && full !== (video === native)) void startMotion(session.signal);
      else if (phase !== 'playing' && !plan) void primeMotion({ once: true, silent: Boolean(loop.requireLead) }).catch(() => {});
    },
    // 메트로놈과 함께 들을 수 있는 음악인지
    loadMusic,
    fallbackToClick,
    play,
    pause,
    get time() { return now(); },
    get playing() { return phase !== 'paused'; },
    get counting() { return phase === 'counting'; },
    seek(sec) {
      if (!Number.isFinite(sec) || !Number.isFinite(duration()) || (video.error && !plan?.fallbackDuration)) return;
      const time = Math.max(0, Math.min(sec, duration()));
      onSeek?.();
      if (phase === 'counting') {
        const countIn = leading;
        pause();
        video.currentTime = time;
        void play(countIn, true);
        return reportTime();
      }
      if ((phase === 'waiting' && !plan) || (hasRange() && (time < loop.a || time >= loop.b))) pause();
      if (engine === 'song' && !songReady()) {
        // 다른 구간을 준비하던 중이면 지금 구간부터 다시 준비한다.
        pause();
        video.currentTime = time;
        void play(undefined, true, true);
      } else if (engine) sound(time);
      else if (video.currentTime !== time) video.currentTime = time;
      reportTime();
    },
    destroy() {
      pause();
      turn++;
      looper?.unload();
      swapMedia(native);
      listenMedia(video, false);
      document.removeEventListener('visibilitychange', visibilityChanged);
      clearMedia(video);
      if (routed) {
        routed.source?.disconnect();
        clearMedia(routed.element);
      }
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      mediaUrl = undefined;
    },
  };
}
