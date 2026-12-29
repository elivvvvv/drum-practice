export const ANALYSIS_FPS = 100;

export async function analyzeAudio(blob) {
  if (blob.size > 80 * 1024 * 1024) return null;
  const audio = await new OfflineAudioContext(1, 1, 11025).decodeAudioData(await blob.arrayBuffer());
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  // 디코더가 돌려준 PCM은 작업자에게 넘기고, 두 종류의 요약만 보관한다.
  const worker = new Worker(new URL('./audio-analysis.js', import.meta.url), { type: 'module' });
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = (event) => {
        event.preventDefault();
        reject(event.error);
      };
      worker.onmessageerror = reject;
      worker.postMessage({ channels, rate: audio.sampleRate, fps: ANALYSIS_FPS }, channels.map(({ buffer }) => buffer));
    });
  } finally {
    worker.terminate();
  }
}

const WINDOW_SEC = 12;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// 재생 중에는 플레이어의 프레임에서, 멈춰 있을 때는 위치나 크기가 바뀔 때 그린다.
export function createWaveform(root, controls) {
  const canvas = root.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const status = root.querySelector('p');
  const labels = root.querySelector('.wave-labels');
  const value = root.querySelector('output');
  const nodes = new Map();
  let data;
  let markers = [];
  let ticks = [];
  let gesture;

  const position = (sec, width, time = controls.time()) => width * (0.5 + (sec - time) / WINDOW_SEC);
  const seconds = (sec) => `${sec.toFixed(2)}초`;
  const changes = (marker) => gesture?.marker && (gesture.together || gesture.marker.index === marker.index);
  const held = (marker) => Boolean(gesture?.held) && gesture.marker.index === marker.index;
  const offset = () => gesture?.marker ? gesture.start - gesture.marker.start : 0;

  function paint() {
    if (root.hidden || !data || !ctx) return;
    const width = root.clientWidth;
    const height = root.clientHeight;
    if (!width || !height) return;
    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const time = controls.time();
    const middle = 26 + (height - 26) / 2;
    const amplitude = (height - 30) / 2;
    const { peaks } = data;
    for (const [from, to, color] of [[0, width / 2, '#aaa69f'], [width / 2, width, '#a0b3ca']]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = from; x < to; x++) {
        const frame = (time + (x / width - 0.5) * WINDOW_SEC) * ANALYSIS_FPS;
        if (frame < 0 || frame >= peaks.length) continue;
        let peak = peaks[Math.floor(frame)];
        for (let i = Math.floor(frame) + 1; i < frame + WINDOW_SEC * ANALYSIS_FPS / width && i < peaks.length; i++) {
          peak = Math.max(peak, peaks[i]);
        }
        const h = Math.max(0.5, Math.min(1, peak) * amplitude);
        ctx.moveTo(x, middle - h);
        ctx.lineTo(x, middle + h);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = '#bfbcb6';
    ctx.beginPath();
    for (const tick of ticks) {
      const x = position(tick + (gesture?.together ? offset() : 0), width, time);
      if (x < 0 || x > width) continue;
      ctx.moveTo(x, height - 10);
      ctx.lineTo(x, height);
    }
    ctx.stroke();

    ctx.strokeStyle = '#82b2ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const marker of markers) {
      const start = marker.start + (changes(marker) ? offset() : 0);
      const x = position(start, width, time);
      const label = nodes.get(marker.index);
      label.hidden = x < 0 || x > width;
      label.classList.toggle('held', held(marker));
      if (label.hidden) continue;
      label.style.left = `${clamp(x, 22, width - 22)}px`;
      const now = seconds(start);
      if (label.getAttribute('aria-valuetext') !== now) {
        label.setAttribute('aria-valuetext', now);
        label.setAttribute('aria-valuenow', start.toFixed(2));
      }
      if (held(marker)) continue;
      ctx.moveTo(x, 25);
      ctx.lineTo(x, height);
    }
    ctx.stroke();
    const one = markers.find(held);
    if (one) { // 꾹 누른 막대만 굵은 흰색으로 그린다.
      const x = position(gesture.start, width, time);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x, 25);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.lineWidth = 2;
    }
    ctx.strokeStyle = '#ff8185';
    ctx.beginPath();
    ctx.moveTo(width / 2, 0);
    ctx.lineTo(width / 2, height);
    ctx.stroke();
  }

  const resize = new ResizeObserver(paint);
  resize.observe(root);

  function cancel() {
    const current = gesture;
    gesture = undefined;
    value.hidden = true;
    clearTimeout(current?.timer);
    for (const node of nodes.values()) node.classList.remove('held');
    if (current && root.hasPointerCapture(current.id)) root.releasePointerCapture(current.id);
  }

  function updateMarker(marker, start, single) {
    const [min, max] = controls.limits(marker, single);
    return clamp(start, min, max);
  }

  root.addEventListener('pointerdown', (event) => {
    if (!data || gesture || !event.isPrimary || event.button !== 0) return;
    const rect = root.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const time = controls.time();
    let nearest = 22;
    let marker;
    if (controls.canMove()) {
      const badge = event.target.closest('.wave-labels span')?.parentElement;
      marker = markers.find(({ index }) => nodes.get(index) === badge);
      if (!marker) {
        for (const candidate of markers) {
          const at = position(candidate.start, rect.width, time);
          const distance = Math.abs(at - x);
          if (distance > nearest || at < 0 || at > rect.width) continue;
          marker = candidate;
          nearest = distance;
        }
      }
    }
    event.preventDefault();
    root.setPointerCapture(event.pointerId);
    const secPerPixel = WINDOW_SEC / rect.width;
    gesture = {
      id: event.pointerId, x: event.clientX, y: event.clientY, secPerPixel, time, marker,
      at: time + (x / rect.width - 0.5) * WINDOW_SEC,
      seeking: controls.playing(),
    };
    if (marker) {
      gesture.start = marker.start;
      gesture.together = controls.together();
      gesture.wasPlaying = controls.playing();
      controls.pause();
      value.textContent = seconds(marker.start);
      value.hidden = false;
      // 움직이지 않고 0.4초 누르면 이 막대만 옮긴다.
      gesture.timer = setTimeout(() => {
        Object.assign(gesture, { held: true, together: false, start: marker.start });
        value.textContent = seconds(marker.start);
        paint();
      }, 400);
    }
    paint();
  });

  const moved = (event) => Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 8;
  root.addEventListener('pointermove', (event) => {
    if (gesture?.id !== event.pointerId) return;
    const by = (event.clientX - gesture.x) * gesture.secPerPixel;
    if (gesture.marker) {
      if (!gesture.held && moved(event)) clearTimeout(gesture.timer);
      gesture.start = updateMarker(gesture.marker, gesture.marker.start + by, gesture.held);
      value.textContent = seconds(gesture.start);
      paint();
    } else if (gesture.seeking || moved(event)) {
      gesture.seeking = true;
      controls.seek(gesture.time - by);
    }
  });

  function end(event, commit) {
    if (gesture?.id !== event.pointerId) return;
    const { marker, start, wasPlaying, seeking, at, time, x, secPerPixel, held: single } = gesture;
    const dragged = moved(event);
    cancel();
    if (marker && commit) controls.move(marker, start, single);
    if (!marker && commit && !seeking) {
      if (dragged) controls.seek(time - (event.clientX - x) * secPerPixel);
      else controls.place(at);
    }
    if (wasPlaying) controls.resume(Math.max(0, (commit ? start : marker.start) - 1));
    paint();
  }
  root.addEventListener('contextmenu', (event) => event.preventDefault()); // 길게 누르기 메뉴
  root.addEventListener('pointerup', (event) => end(event, true));
  root.addEventListener('pointercancel', (event) => end(event, false));
  root.addEventListener('lostpointercapture', (event) => end(event, false));

  labels.addEventListener('keydown', (event) => {
    if (!controls.canMove() || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const marker = markers.find(({ index }) => nodes.get(index) === event.target);
    if (!marker) return;
    event.preventDefault();
    const by = event.key === 'ArrowRight' ? 0.05 : -0.05;
    const start = updateMarker(marker, marker.start + by);
    if (start === marker.start) return;
    const wasPlaying = controls.playing();
    controls.pause();
    controls.move(marker, start);
    if (wasPlaying) controls.resume(Math.max(0, start - 1));
  });

  return {
    show(host, analysis, nextMarkers, nextTicks) {
      if (root.parentElement !== host) {
        cancel();
        host.insertBefore(root, [...host.children].find((node) => node.matches('.ln, .set, #pad')) ?? null);
      }
      data = analysis;
      root.hidden = analysis === null;
      status.hidden = Boolean(data);
      canvas.hidden = labels.hidden = !data;
      markers = nextMarkers;
      ticks = nextTicks;
      for (const [index, node] of nodes) {
        if (markers.some((marker) => marker.index === index)) continue;
        node.remove();
        nodes.delete(index);
      }
      for (const marker of markers) {
        let node = nodes.get(marker.index);
        if (!node) {
          node = document.createElement('div');
          node.setAttribute('role', 'slider');
          const badge = document.createElement('span');
          node.append(badge);
          nodes.set(marker.index, node);
          labels.append(node);
        }
        const [min, max] = controls.limits(marker);
        const movable = controls.canMove();
        node.tabIndex = movable ? 0 : -1;
        node.setAttribute('aria-disabled', String(!movable));
        node.setAttribute('aria-label', `${marker.no}번째 줄 시작`);
        node.setAttribute('aria-valuemin', min.toFixed(2));
        node.setAttribute('aria-valuemax', max.toFixed(2));
        node.firstElementChild.textContent = marker.no;
      }
      paint();
    },
    paint,
    hide() {
      cancel();
      root.hidden = true;
    },
  };
}
