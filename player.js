const defaultLoop = { a: null, b: null, rate: 1, prepSec: 0 };
const formatHelp = '미디어를 재생할 수 없습니다. MP3 또는 MP4(H.264 영상, AAC 음성)를 사용해 주세요.';

export function createPlayer(video, { onTime, onCount, onError, onStop }) {
  let loop = defaultLoop;
  let phase = 'paused';
  let started = false;
  let count = 0;
  let frame;
  let session;
  let mediaUrl;
  let spare;

  if ('preservesPitch' in video) video.preservesPitch = true;
  else if ('webkitPreservesPitch' in video) video.webkitPreservesPitch = true;

  function hasRange() {
    return Number.isFinite(loop.a) && Number.isFinite(loop.b) &&
      loop.a >= 0 && loop.a < loop.b && loop.b <= video.duration;
  }

  function resetCount() {
    count = 0;
    onCount(count);
  }

  function reportTime() {
    onTime(video.currentTime);
  }

  function pause() {
    phase = 'paused';
    session?.abort();
    cancelAnimationFrame(frame);
    video.pause();
  }

  function fail(message) {
    pause();
    onError(message);
  }

  function setSource(media) {
    const previous = mediaUrl;
    mediaUrl = URL.createObjectURL(media);
    video.src = mediaUrl;
    if (previous) URL.revokeObjectURL(previous);
    video.playbackRate = loop.rate;
    started = false;
  }

  // 변환한 음악을 기기가 거부하면 원래 파일로 한 번 더 연다.
  function mediaError() {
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

  async function startMotion(signal) {
    phase = 'playing';
    const playback = video.play();
    if (!signal.aborted) frame = requestAnimationFrame(tick);
    await playback;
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

  async function start(signal, fromA, prepSec) {
    try {
      if (fromA) await startAtA(signal, prepSec);
      else await startMotion(signal);
    } catch (error) {
      playbackError(signal, error);
    }
  }

  function repeat() {
    phase = 'waiting';
    cancelAnimationFrame(frame);
    video.pause();
    const { signal } = session;
    onCount(++count);
    if (!signal.aborted) void start(signal, true, loop.prepSec);
  }

  function tick() {
    if (phase !== 'playing') return;
    if (hasRange() && !video.seeking && video.currentTime >= loop.b) repeat();
    else {
      frame = requestAnimationFrame(tick);
      reportTime();
    }
  }

  function ended() {
    if (phase !== 'playing' || !video.ended) return;
    if (hasRange()) repeat();
    else {
      pause();
      reportTime();
      onStop?.();
    }
  }

  // 이어폰을 빼거나 전화가 와서 기기가 멈춘 경우에도 상태를 맞춘다.
  function pausedOutside() {
    if (phase !== 'playing' || !video.paused || video.ended) return;
    pause();
    onStop?.();
  }

  function visibilityChanged() {
    if (!document.hidden) return;
    const wasPlaying = phase !== 'paused';
    pause();
    if (wasPlaying) onStop?.();
  }

  async function play() {
    if (!mediaUrl || document.hidden || phase !== 'paused') return;
    session = new AbortController();
    const { signal } = session;
    const fromA = hasRange() && (!started || video.currentTime < loop.a || video.currentTime >= loop.b);
    const prepSec = started ? 0 : loop.prepSec;
    started = true;
    if (fromA && (prepSec || video.currentTime !== loop.a || video.seeking)) {
      // Safari needs play() in the tap handler, even when playback starts later.
      const playback = video.play();
      video.pause();
      playback.catch((error) => {
        if (error.name !== 'AbortError') playbackError(signal, error);
      });
    }
    await start(signal, fromA, prepSec);
  }

  video.addEventListener('timeupdate', reportTime);
  video.addEventListener('ended', ended);
  video.addEventListener('pause', pausedOutside);
  video.addEventListener('error', mediaError);
  document.addEventListener('visibilitychange', visibilityChanged);

  return {
    load(media, original = null) {
      pause();
      spare = original;
      loop = defaultLoop;
      setSource(media);
      resetCount();
      onTime(0);
    },
    setLoop(next) {
      const changed = next.a !== loop.a || next.b !== loop.b;
      loop = { ...next };
      video.playbackRate = loop.rate;
      if (!changed) return;
      const restart = phase === 'waiting' || (phase === 'playing' && hasRange());
      started = false;
      resetCount();
      if (restart) {
        pause();
        void play();
      }
    },
    play,
    pause,
    get playing() { return phase !== 'paused'; },
    seek(sec) {
      if (!Number.isFinite(sec) || !Number.isFinite(video.duration) || video.error) return;
      const time = Math.max(0, Math.min(sec, video.duration));
      if (phase === 'waiting' || (hasRange() && (time < loop.a || time >= loop.b))) pause();
      if (video.currentTime !== time) video.currentTime = time;
      reportTime();
    },
    destroy() {
      pause();
      video.removeEventListener('timeupdate', reportTime);
      video.removeEventListener('ended', ended);
      video.removeEventListener('pause', pausedOutside);
      video.removeEventListener('error', mediaError);
      document.removeEventListener('visibilitychange', visibilityChanged);
      video.removeAttribute('src');
      video.load();
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      mediaUrl = undefined;
    },
  };
}
