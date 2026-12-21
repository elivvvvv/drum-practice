import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodePage } from '../scan-ui.js';

class Element {
  children = [];
  selectedIndex = -1;
  listeners = new Map();
  style = { setProperty(name, value) { this[name] = value; } };
  files = [];
  addEventListener(type, listener) { this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]); }
  removeEventListener(type, listener) {
    this.listeners.set(type, this.listeners.get(type).filter((event) => event !== listener));
  }
  fire(type, props) {
    return Promise.all((this.listeners.get(type) ?? []).map((listener) => listener({ preventDefault() {}, ...props })));
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  closest() { return new Element(); }
  focus() { document.activeElement = this; }
  setAttribute() {}
  removeAttribute() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
}

function environment(t, [imageWidth, imageHeight] = [6000, 8000]) {
  const nodes = new Map();
  const corners = Array.from({ length: 4 }, () => new Element());
  const bitmaps = [];
  let failJpeg = false;
  const createElement = (tag) => {
    const node = new Element();
    if (tag === 'img') {
      node.naturalWidth = imageWidth;
      node.naturalHeight = imageHeight;
      Object.defineProperty(node, 'src', { set() { queueMicrotask(() => node.onload()); } });
    }
    if (tag === 'canvas') {
      const pixels = (w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(160) });
      const ctx = { drawImage() {}, fillRect() {}, getImageData: (_x, _y, w, h) => pixels(w, h),
        putImageData(image) { node.pixel = image.data[0]; } };
      node.getContext = () => ctx;
      node.toBlob = (callback) => setImmediate(() => callback(failJpeg ? null : new Blob(['jpeg'], { type: 'image/jpeg' })));
    }
    return node;
  };
  const get = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, createElement('div'));
    return nodes.get(selector);
  };
  const dialog = get('#scan-dialog');
  dialog.querySelector = get;
  dialog.querySelectorAll = () => corners;
  for (const handle of corners) handle.setPointerCapture = (id) => { handle.captured = id; };
  t.mock.method(URL, 'createObjectURL', () => 'blob:photo');
  const revoke = t.mock.method(URL, 'revokeObjectURL', () => {});
  const descriptors = new Map();
  for (const [key, value] of Object.entries({
    document: { querySelector: get, createElement },
    createImageBitmap: async (_image, options) => {
      const bitmap = { options, width: options.resizeWidth, height: options.resizeHeight, close() { this.closed = true; } };
      bitmaps.push(bitmap);
      return bitmap;
    },
    navigator: {},
    ImageData: class { constructor(data) { this.data = data; } },
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  t.after(() => {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { get, dialog, corners, bitmaps, revoke, failEncoding() { failJpeg = true; } };
}

const photo = (name) => new File(['photo'], name, { type: 'image/png' });
const tick = () => new Promise(setImmediate);

test('방향이 반영된 디코더 크기로 축소하고 비트맵과 사진 URL을 해제한다', async (t) => {
  const { bitmaps, revoke } = environment(t);
  const canvas = await decodePage(photo('A.png'));
  assert.deepEqual([canvas.width, canvas.height], [1650, 2200]);
  assert.equal(bitmaps[0].options.imageOrientation, 'from-image');
  assert.equal(bitmaps[0].closed, true);
  assert.equal(revoke.mock.callCount(), 1);

  globalThis.createImageBitmap = async () => { throw new Error('축소 옵션 미지원'); };
  const fallback = await decodePage(photo('B.png'), 200);
  assert.deepEqual([fallback.width, fallback.height], [150, 200]);
  assert.equal(revoke.mock.callCount(), 2);
});

test('사진 보정 취소와 JPEG 실패는 목록을 유지하고 확정과 재촬영은 한 번만 반영한다', async (t) => {
  const { get, dialog, corners, failEncoding } = environment(t, [180, 240]);
  await import('../app.js');
  const list = get('#page-list');
  const names = () => list.children.map((option) => option.textContent.slice(3));
  const editButton = get('#adjust-page');
  const pagesDialog = get('#pages-dialog');
  const editFirst = () => {
    list.selectedIndex = 0;
    return editButton.fire('click');
  };
  const pages = get('#pages');
  const capture = get('#capture-page');
  const use = get('#scan-use');
  pages.files = [photo('A.png'), photo('B.png')];
  await pages.fire('change');
  await get('#manage-pages').fire('click');
  assert.equal(pagesDialog.open, true);
  assert.equal(get('#page-up').disabled, true);
  await get('#page-down').fire('click');
  assert.deepEqual(names(), ['B.png', 'A.png']);
  assert.equal(list.selectedIndex, 1);
  assert.equal(get('#page-down').disabled, true);
  await get('#page-up').fire('click');
  assert.deepEqual(names(), ['A.png', 'B.png']);

  const cancelled = editFirst();
  await tick();
  assert.equal(dialog.open, true);
  assert.equal(pagesDialog.open, false);
  assert.equal(get('#scan-step').textContent, '① 원본');
  assert.equal(use.textContent, '보정 적용');
  const [handle] = corners;
  const surface = get('#scan-surface');
  surface.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 200 });
  await handle.fire('pointerdown', { pointerId: 1, button: 0, clientX: 15, clientY: 30 });
  assert.equal(handle.captured, 1);
  surface.getBoundingClientRect = () => ({ left: 30, top: 40, width: 200, height: 400 });
  await handle.fire('pointermove', { pointerId: 1, clientX: 70, clientY: 80 });
  assert.deepEqual([handle.style.left, handle.style.top], ['20%', '10%']);
  await handle.fire('pointercancel', { pointerId: 1 });
  await handle.fire('pointermove', { pointerId: 1, clientX: 140, clientY: 160 });
  assert.deepEqual([handle.style.left, handle.style.top], ['20%', '10%']);
  await get('#scan-cancel').fire('click');
  await cancelled;
  assert.deepEqual(names(), ['A.png', 'B.png']);
  assert.equal(pagesDialog.open, true);
  assert.equal(document.activeElement, editButton);

  const confirmed = editFirst();
  await tick();
  await get('#scan-preview').fire('click');
  assert.equal(get('#scan-step').textContent, '② 결과');
  const enhance = get('#scan-enhance');
  const [output] = get('#scan-result').children;
  assert.equal(output.pixel, 160);
  enhance.checked = true;
  await enhance.fire('change');
  assert.equal(output.pixel, 247);
  enhance.checked = false;
  await enhance.fire('change');
  assert.equal(output.pixel, 160);
  await use.fire('click');
  await confirmed;
  assert.deepEqual(names(), ['A.jpg', 'B.png']);
  assert.equal(list.selectedIndex, 0);
  assert.equal(document.activeElement, editButton);
  await get('#close-pages').fire('click');

  capture.files = [photo('처음.png')];
  const captured = capture.fire('change');
  await tick();
  assert.equal(use.textContent, '악보 추가');
  const retake = get('#scan-retake');
  retake.files = [photo('다시.png')];
  await retake.fire('change');
  await tick();
  await get('#scan-preview').fire('click');
  await Promise.all([use.fire('click'), use.fire('click')]);
  await captured;
  assert.deepEqual(names(), ['A.jpg', 'B.png', '다시.jpg']);

  await get('#manage-pages').fire('click');
  const interrupted = editFirst();
  await tick();
  await get('#scan-preview').fire('click');
  const saving = use.fire('click');
  await get('#scan-cancel').fire('click');
  await Promise.all([saving, interrupted]);
  assert.deepEqual(names(), ['A.jpg', 'B.png', '다시.jpg']);
  assert.equal(get('#pages-state').textContent, '');

  failEncoding();
  const failed = editFirst();
  await tick();
  await get('#scan-preview').fire('click');
  await use.fire('click');
  await failed;
  assert.deepEqual(names(), ['A.jpg', 'B.png', '다시.jpg']);
  assert.match(get('#pages-state').textContent, /^오류: JPEG/);
});
