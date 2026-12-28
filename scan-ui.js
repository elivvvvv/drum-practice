import { detectQuad, enhancePaper, warpPerspective } from './scan.js';

function canvasAt(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function release(canvas) {
  if (canvas) canvas.width = canvas.height = 0;
}

export function scorePageSize(width, height) {
  const scale = Math.min(1, 2000 / Math.max(width, height));
  return [Math.round(width * scale), Math.round(height * scale)];
}

export function lineCrop({ x, y, w, h }, width, height) {
  const left = Math.max(0, Math.floor(x * width));
  const top = Math.max(0, Math.floor(y * height));
  return [left, top, Math.min(width, Math.ceil((x + w) * width)) - left,
    Math.min(height, Math.ceil((y + h) * height)) - top];
}

export function scorePageCanvas(image) {
  const canvas = canvasAt(...scorePageSize(image.naturalWidth, image.naturalHeight));
  const { width, height } = canvas;
  const context = canvas.getContext('2d', { alpha: false });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return canvas;
}

export function cropStaff(canvas, page, box) {
  const width = page.naturalWidth ?? page.width;
  const height = page.naturalHeight ?? page.height;
  const crop = lineCrop(box, width, height);
  [, , canvas.width, canvas.height] = crop;
  canvas.getContext('2d', { alpha: false }).drawImage(page, ...crop, 0, 0, canvas.width, canvas.height);
}

export function staffJpegs(image, rows) {
  const page = scorePageCanvas(image);
  const canvas = canvasAt(1, 1);
  try {
    return rows.map(({ crop, bars }) => {
      cropStaff(canvas, page, crop);
      return { image: canvas.toDataURL('image/jpeg', 0.85).split(',')[1], slots: bars.map(({ span, symbol }) => [span, symbol]) };
    });
  } finally {
    release(canvas);
    release(page);
  }
}

export async function decodePage(file, maxSide = 2200) {
  const image = document.createElement('img');
  const url = URL.createObjectURL(file);
  let bitmap, canvas;
  try {
    // Read the oriented dimensions without explicitly decoding a full-size pixel buffer.
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    try {
      bitmap = await globalThis.createImageBitmap?.(image, {
        imageOrientation: 'from-image', resizeWidth: width, resizeHeight: height, resizeQuality: 'high',
      });
    } catch {
      // Safari may support the image but reject the bitmap resize options.
    }
    canvas = canvasAt(width, height);
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    const source = bitmap?.width === width && bitmap?.height === height ? bitmap : image;
    context.drawImage(source, 0, 0, width, height);
    return canvas;
  } catch (error) {
    release(canvas);
    throw error;
  } finally {
    bitmap?.close();
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

function detectIn(canvas) {
  const scale = Math.min(1, 512 / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const small = canvasAt(w, h);
  try {
    const ctx = small.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const gray = new Uint8Array(w * h);
    for (let i = 0; i < gray.length; i++) {
      const p = i * 4;
      gray[i] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8;
    }
    return detectQuad(gray, w, h);
  } finally {
    release(small);
  }
}

function jpeg(canvas, name) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob?.type === 'image/jpeg' && blob.size) resolve(blob);
      else reject(new Error('JPEG 생성 실패'));
    }, 'image/jpeg', 0.9);
  }).then((blob) => new File([blob], `${name.replace(/\.[^.]+$/, '') || '악보'}.jpg`, { type: blob.type }));
}

export function editScan(file, { root, allowRetake }) {
  const get = (id) => root.querySelector(`#scan-${id}`);
  const status = get('status');
  const step = get('step');
  const original = get('original');
  const surface = get('surface');
  const outline = get('outline');
  const handles = [...root.querySelectorAll('.scan-handle')];
  const rotate = get('rotate');
  const preview = get('preview');
  const result = get('result');
  const use = get('use');
  use.textContent = allowRetake ? '악보 추가' : '보정 적용';
  const back = get('back');
  const options = get('options');
  const enhance = get('enhance');
  const cancel = get('cancel');
  const retake = get('retake');
  const retakeButton = get('retake-button');
  const listeners = [];
  let canvas, quad, warped, output, drag, ending, pending;
  let resolve;
  const done = new Promise((finish) => { resolve = finish; });

  function on(node, type, listener) {
    listeners.push(() => node.removeEventListener(type, listener));
    node.addEventListener(type, listener);
  }

  function clearImages() {
    release(canvas);
    release(output);
    canvas = output = warped = drag = null;
    surface.replaceChildren();
    result.replaceChildren();
  }

  function finish(action) {
    if (ending) return;
    ending = true;
    root.close();
    for (const remove of listeners) remove();
    const cleanup = () => {
      clearImages();
      retake.value = '';
      resolve(action);
    };
    if (pending) pending.then(cleanup);
    else cleanup();
  }

  function controls() {
    const showingResult = Boolean(warped);
    step.textContent = showingResult ? '② 결과' : '① 원본';
    original.hidden = !canvas || showingResult;
    result.hidden = options.hidden = back.hidden = use.hidden = !showingResult;
    rotate.hidden = preview.hidden = !canvas || showingResult;
    retakeButton.hidden = !allowRetake;
  }

  function placeHandles() {
    for (const [i, { x, y }] of quad.entries()) {
      handles[i].style.left = `${x * 100}%`;
      handles[i].style.top = `${y * 100}%`;
    }
    outline.setAttribute('points', quad.map(({ x, y }) => `${x * 100},${y * 100}`).join(' '));
  }

  function showOriginal(image) {
    original.style.setProperty('--scan-ratio', image.width / image.height);
    surface.replaceChildren(image);
  }

  function load(next) {
    if (pending) return;
    file = next;
    clearImages();
    controls();
    enhance.checked = false;
    retakeButton.disabled = true;
    status.className = '';
    status.textContent = '사진을 불러오는 중입니다.';
    pending = (async () => {
      try {
        canvas = await decodePage(file);
        if (ending) return;
        const detection = detectIn(canvas);
        quad = detection.quad;
        showOriginal(canvas);
        placeHandles();
        controls();
        status.textContent = detection.automatic ? '추정한 모서리를 확인하고 손잡이로 맞추세요.'
          : '종이 테두리가 안 보여 사진 전체를 골랐습니다. 잘라 내거나 기울기를 맞추려면 빨간 점을 끌어 옮기세요.';
      } catch {
        finish({ action: 'error', message: '사진을 열거나 처리할 수 없습니다. PNG 또는 JPG 사진을 선택해 주세요.' });
      } finally {
        pending = null;
        retakeButton.disabled = false;
      }
    })();
  }

  function showResult() {
    const pixels = enhance.checked ? enhancePaper(warped.data, warped.width, warped.height) : warped.data;
    output.getContext('2d', { alpha: false }).putImageData(new ImageData(pixels, warped.width, warped.height), 0, 0);
  }

  function previewError() {
    finish({ action: 'error', message: '악보 미리보기를 만들 수 없습니다. 더 작은 사진을 선택해 주세요.' });
  }

  on(rotate, 'click', () => {
    if (!canvas || warped || pending || ending) return;
    drag = null;
    let rotated;
    try {
      rotated = canvasAt(canvas.height, canvas.width);
      const ctx = rotated.getContext('2d', { alpha: false });
      ctx.translate(rotated.width, 0);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(canvas, 0, 0);
      quad = [quad[3], quad[0], quad[1], quad[2]].map(({ x, y }) => ({ x: 1 - y, y: x }));
      showOriginal(rotated);
      placeHandles();
      release(canvas);
      canvas = rotated;
    } catch {
      release(rotated);
      previewError();
    }
  });
  on(preview, 'click', () => {
    if (!canvas || warped || pending || ending) return;
    try {
      const { width, height } = canvas;
      const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
      warped = warpPerspective(data, width, height, quad);
      if (!warped) {
        status.className = 'warning';
        status.textContent = '주의: 모서리가 교차하거나 너무 가깝습니다. 손잡이를 다시 맞추세요.';
        return;
      }
      output = canvasAt(warped.width, warped.height);
      showResult();
      result.append(output);
      controls();
      status.className = '';
      status.textContent = '';
      enhance.focus();
    } catch {
      previewError();
    }
  });
  on(back, 'click', () => {
    if (pending) return;
    release(output);
    output = warped = null;
    result.replaceChildren();
    controls();
    status.className = '';
    status.textContent = '손잡이를 끌어 모서리를 맞추세요.';
    handles[0].focus();
  });
  on(enhance, 'change', () => {
    if (!warped || pending) return;
    try { showResult(); } catch { previewError(); }
  });
  on(use, 'click', () => {
    if (!output || pending || ending) return;
    use.disabled = enhance.disabled = back.disabled = retakeButton.disabled = true;
    status.textContent = 'JPEG 악보를 만드는 중입니다.';
    const save = async () => {
      const saved = await jpeg(output, file.name);
      if (!enhance.checked) return { action: 'use', file: saved };
      output.getContext('2d', { alpha: false }).putImageData(new ImageData(warped.data, warped.width, warped.height), 0, 0);
      return { action: 'use', file: saved, readingFile: await jpeg(output, file.name) };
    };
    pending = save().then(
      finish,
      () => finish({ action: 'error', message: 'JPEG 악보를 만들 수 없습니다. 더 작은 사진으로 다시 시도해 주세요.' }),
    ).finally(() => {
      use.disabled = enhance.disabled = back.disabled = retakeButton.disabled = false;
      pending = null;
    });
  });
  on(cancel, 'click', () => finish({ action: 'cancel' }));
  on(root, 'cancel', (event) => {
    event.preventDefault();
    finish({ action: 'cancel' });
  });
  on(retakeButton, 'click', () => retake.click());
  on(retake, 'change', () => {
    const next = retake.files[0];
    retake.value = '';
    if (allowRetake && next) load(next);
  });

  const move = (i, x, y) => {
    quad[i] = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    placeHandles();
  };
  for (const [i, handle] of handles.entries()) {
    on(handle, 'pointerdown', (event) => {
      if (!quad || drag || event.button !== 0) return;
      const rect = surface.getBoundingClientRect();
      drag = { i, id: event.pointerId, dx: event.clientX - rect.left - quad[i].x * rect.width,
        dy: event.clientY - rect.top - quad[i].y * rect.height };
      handle.setPointerCapture(event.pointerId);
    });
    on(handle, 'pointermove', (event) => {
      if (drag?.i !== i || drag.id !== event.pointerId) return;
      const rect = surface.getBoundingClientRect();
      if (rect.width && rect.height) move(i, (event.clientX - rect.left - drag.dx) / rect.width,
        (event.clientY - rect.top - drag.dy) / rect.height);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      on(handle, type, (event) => {
        if (drag?.id === event.pointerId) drag = null;
      });
    }
    on(handle, 'keydown', (event) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!step || !quad) return;
      event.preventDefault();
      move(i, quad[i].x + step[0] * 0.01, quad[i].y + step[1] * 0.01);
    });
  }
  root.showModal();
  load(file);
  return done;
}
