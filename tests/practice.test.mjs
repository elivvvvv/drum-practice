import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

class Element {
  children = [];
  attributes = new Map();
  listeners = new Map();
  classes = new Set();
  dataset = {};
  style = { setProperty(name, value) { this[name] = String(value); } };
  classList = {
    contains: (name) => this.classes.has(name),
    add: (name) => this.classes.add(name),
    remove: (name) => this.classes.delete(name),
    toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name),
  };

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
  fire(type, props = {}) {
    return Promise.all([...this.listeners.get(type) ?? []].map((listener) => listener(props)));
  }
  append(...children) {
    for (const child of children) this.insertBefore(child, null);
  }
  insertBefore(child, reference) {
    child.remove();
    child.parent = this;
    const index = reference ? this.children.indexOf(reference) : this.children.length;
    this.children.splice(index, 0, child);
  }
  prepend(child) { this.insertBefore(child, this.children[0]); }
  get parentElement() { return this.parent ?? null; }
  replaceChildren() { this.children.length = 0; }
  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this);
      this.parent = null;
    }
  }
  get lastElementChild() { return this.children.at(-1); }
  closest() { return new Element(); }
  focus() { document.activeElement = this; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 800 }; }
  setPointerCapture() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
}

function practiceStore() {
  const song = (id, title) => ({
    id, title, pageIds: [id + '-page'], mediaId: id + '-media',
    loop: { a: null, b: null, rate: 0.8, prepSec: 2 },
  });
  const mp4 = song('video', '영상');
  const mp3 = song('audio', '반주');
  const records = new Map([
    ['songs', new Map([mp4, mp3].map((record) => [record.id, record]))],
    ['assets', new Map([mp4, mp3].flatMap(({ id, mediaId, pageIds: [page] }) => [
      [page, { id: page, mime: 'image/png', blob: new Blob(['page']) }],
      [mediaId, { id: mediaId, mime: id === 'audio' ? 'audio/mpeg' : 'video/mp4', blob: new Blob(['media']) }],
    ]))],
    ['bars', new Map([1, 3, 6].map((start, i) => {
      const id = `bar-${i}`;
      return [id, { id, songId: mp4.id, pageId: mp4.pageIds[0], start,
        end: i === 1 ? 4 : null, joinsNext: i < 2, x: 0.1 + i * 0.2, y: 0.1, w: 0.2, h: 0.1 }];
    }))],
  ]);
  let fail = false;
  let writes = 0;
  const database = {
    transaction(_names, mode) {
      if (mode === 'readwrite') {
        writes++;
        if (fail) throw new DOMException('저장 실패', 'QuotaExceededError');
      }
      const requests = [];
      const read = (result) => {
        const request = { result: structuredClone(result) };
        requests.push(request);
        return request;
      };
      const tx = {
        objectStore(name) {
          const rows = records.get(name);
          const matching = (songId) => [...rows.values()].filter((bar) => bar.songId === songId);
          return {
            get: (id) => read(rows.get(id)),
            getAll: () => read([...rows.values()]),
            index: () => ({
              getAll: (songId) => read(matching(songId)),
              getAllKeys: (songId) => read(matching(songId).map(({ id }) => id)),
              count: (songId) => read(matching(songId).length),
            }),
            delete: (id) => rows.delete(id),
            add: (row) => rows.set(row.id, structuredClone(row)),
            put: (row) => rows.set(row.id, structuredClone(row)),
          };
        },
      };
      queueMicrotask(() => {
        for (const request of requests) request.onsuccess?.();
        tx.oncomplete();
      });
      return tx;
    },
  };
  return {
    indexedDB: {
      open() {
        const request = { result: database };
        queueMicrotask(() => request.onsuccess());
        return request;
      },
    },
    failSaving(value) { fail = value; },
    song: (id) => records.get('songs').get(id),
    loop: (id) => records.get('songs').get(id).loop,
    bars: (id) => [...records.get('bars').values()].filter(({ songId }) => songId === id),
    writes: () => writes,
  };
}

test('연습 탐색, 편집 전환, 마디 반복 저장과 마디 없는 곡의 수동 A/B를 연결한다', async (t) => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const template = html.split('<template id="practice-template">')[1].split('</template>')[0];
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id);
  assert.equal(new Set(ids).size, ids.length);

  const ui = new Map();
  let panel;
  let video;
  let score;
  let nodes;
  const modeFixture = () => {
    nodes = new Map([...template.matchAll(/<[^>]+ id="([^"]+)"[^>]*>/g)].map(([tag, id]) => {
      const node = new Element();
      node.hidden = /\bhidden\b/.test(tag);
      const pressed = tag.match(/aria-pressed="([^"]+)"/);
      if (pressed) node.setAttribute('aria-pressed', pressed[1]);
      return ['#' + id, node];
    }));
    nodes.get('#play-rate').options = [{ value: '0.8' }];
    const transport = new Element();
    nodes.set('.transport-actions', transport);
    transport.append(nodes.get('#play-toggle'), nodes.get('#practice-actions'), nodes.get('#edit-actions'));
    nodes.get('#practice-actions').append(nodes.get('#loop-select'), nodes.get('#clear-loop'));
    score = new Element();
    score.classes.add('score-browsing');
    video = Object.assign(new Element(), {
      currentTime: 0, duration: 12, paused: true, hidden: false,
      playCalls: 0, async play() { this.playCalls++; this.paused = false; },
      pause() { this.paused = true; }, removeAttribute() {}, load() {},
    });
    const pointButtons = [...template.matchAll(/data-point="([ab])" data-action="(\w+)"/g)]
      .map(([, point, action]) => Object.assign(new Element(), { dataset: { point, action } }));
    const zoomButtons = [...template.matchAll(/id="(zoom-[^"]+)" data-zoom="([^"]+)"/g)]
      .map(([, id, zoom]) => Object.assign(nodes.get('#' + id), { dataset: { zoom } }));
    panel = Object.assign(new Element(), {
      querySelector(selector) { return nodes.get(selector) ?? (selector === 'video' ? video : score); },
      querySelectorAll(selector) {
        if (selector === '[data-point]') return pointButtons;
        if (selector === '[data-zoom]') return zoomButtons;
        if (selector === '.now-time') return [];
        return [nodes.get('#zoom-level')];
      },
    });
    return panel;
  };
  const document = Object.assign(new Element(), {
    createElement: (tag) => Object.assign(new Element(), {
      naturalWidth: tag === 'img' ? 400 : 0, naturalHeight: tag === 'img' ? 800 : 0,
    }),
    querySelector(selector) {
      if (!ui.has(selector)) ui.set(selector, new Element());
      return ui.get(selector);
    },
  });
  document.querySelector('#practice-template').content = { firstElementChild: { cloneNode: modeFixture } };
  const store = practiceStore();
  globalThis.document = document;
  globalThis.indexedDB = store.indexedDB;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.document;
    delete globalThis.indexedDB;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  await import('../app.js');

  const open = (index) => document.querySelector('#song-list').children[index].children[0].fire('click');
  const get = (id) => nodes.get('#' + id);
  const click = (id) => get(id).fire('click');
  const settle = () => new Promise(setImmediate);
  const marksWith = (name) => score.children[0].children[1].children
    .flatMap((mark, index) => mark.classes.has(name) ? [index / 2 + 1] : []);
  const tapBar = async (i) => {
    const layer = score.children[0].children[1];
    await layer.fire('click', { target: layer.children[i * 2 + 1], detail: 0 });
    await settle();
  };
  await open(0);
  assert.equal(video.hidden, false);
  assert.equal(get('practice-mode').attributes.get('aria-pressed'), 'true');
  assert.equal(get('step-guide').hidden, true);
  assert.equal(get('loop-select').parentElement, get('practice-actions'));
  await tapBar(2);
  assert.equal(video.currentTime, 6);
  assert.equal(get('bar-editor').hidden, true);
  await click('edit-mode');
  assert.equal(get('edit-mode').attributes.get('aria-pressed'), 'true');
  await tapBar(1);
  assert.equal(get('bar-editor').hidden, false);
  assert.equal(video.currentTime, 6);
  await click('practice-mode');
  assert.equal(get('bar-editor').hidden, true);
  assert.equal(video.playbackRate, 0.8);

  await click('loop-select');
  assert.equal(get('loop-hint').textContent, '시작 마디를 누르세요.');
  await tapBar(1);
  assert.match(get('loop-hint').textContent, /^끝 마디를 누르세요.*같은 마디/);
  assert.equal(video.currentTime, 6);
  await tapBar(0);
  assert.match(get('loop-state').textContent, /다시 선택/);
  await click('loop-select');
  assert.equal(store.writes(), 0);
  await click('loop-select');
  await tapBar(2);
  await tapBar(2);
  assert.match(get('loop-state').textContent, /끝을 정하세요/);
  assert.equal(store.writes(), 0);

  await click('loop-select');
  await click('loop-select');
  await tapBar(1);
  store.failSaving(true);
  await tapBar(1);
  assert.match(get('loop-state').textContent, /저장 공간/);
  assert.equal(store.loop('video').a, null);
  assert.equal(video.currentTime, 6);
  assert.equal(get('clear-loop').hidden, true);
  store.failSaving(false);
  await tapBar(1);
  assert.equal(store.writes(), 2);
  assert.deepEqual(store.loop('video'), { a: 3, b: 4, rate: 0.8, prepSec: 2 });
  assert.equal(video.currentTime, 3);
  assert.equal(video.paused, true);
  assert.equal(video.playCalls, 0);
  assert.equal(get('loop-hint').textContent, '2번 마디 반복 중');
  assert.equal(get('loop-state').textContent, '');
  assert.equal(get('play-toggle').parentElement, nodes.get('.transport-actions'));
  assert.deepEqual(marksWith('looped'), [2]);
  await click('clear-loop');
  assert.deepEqual(store.loop('video'), { a: null, b: null, rate: 0.8, prepSec: 2 });
  assert.equal(get('loop-state').textContent, '');
  assert.deepEqual(marksWith('looped'), []);

  await click('loop-select');
  await tapBar(0);
  await tapBar(1);
  assert.equal(get('loop-hint').textContent, '1–2번 마디 반복 중');
  assert.deepEqual(marksWith('looped'), [1, 2]);
  assert.deepEqual(marksWith('active'), [1]);
  video.currentTime = 3.5;
  await video.fire('timeupdate');
  assert.deepEqual(marksWith('looped'), [1, 2]);
  assert.deepEqual(marksWith('active'), [2]);

  await click('back-to-songs');
  await open(0);
  await video.fire('durationchange');
  assert.equal(get('loop-hint').textContent, '1–2번 마디 반복 중');
  assert.deepEqual(marksWith('looped'), [1, 2]);
  await click('practice-more');
  const moveB = panel.querySelectorAll('[data-point]').find(({ dataset }) =>
    dataset.point === 'b' && dataset.action === 'forward');
  await moveB.fire('click');
  assert.equal(get('loop-hint').textContent, '1.0–4.1초 반복 중');
  assert.deepEqual(marksWith('looped'), []);
  await click('close-more');

  await click('back-to-songs');
  await open(1);
  assert.equal(video.hidden, true);
  assert.equal(get('step-text').textContent, '먼저 마디 편집에서 악보의 마디를 표시하세요.');
  assert.equal(get('loop-select').disabled, false);
  await click('loop-select');
  assert.equal(document.activeElement, get('go-to-edit'));
  await click('practice-more');
  assert.equal(get('more-dialog').open, true);
  for (const [point, time] of [['a', 2], ['b', 6]]) {
    video.currentTime = time;
    const button = panel.querySelectorAll('[data-point]').find(({ dataset }) => dataset.point === point && dataset.action === 'stamp');
    await button.fire('click');
  }
  assert.deepEqual(store.loop('audio'), { a: 2, b: 6, rate: 0.8, prepSec: 2 });
  assert.equal(get('loop-hint').textContent, '2.0–6.0초 반복 중');
  await click('close-more');
  await click('clear-loop');
  await click('go-to-edit');
  assert.equal(document.activeElement, get('draw-bar'));
  assert.equal(get('bar-editor').hidden, true);
  const image = score.children[0].children[0];
  const draw = async (y) => {
    await click('draw-bar');
    assert.match(get('step-text').textContent, /손가락으로 끌어 감싸세요/);
    await image.fire('pointerdown', { isPrimary: true, button: 0, pointerId: 1, clientX: 20, clientY: y });
    await image.fire('pointerup', { pointerId: 1, clientX: 120, clientY: y + 100 });
  };
  assert.match(get('step-text').textContent, /^① \[마디 추가\]/);
  await draw(40);
  assert.equal(get('bar-editor').hidden, false);
  assert.equal(get('stamp-end').hidden, true);
  assert.match(get('step-text').textContent, /^②.*\[여기서 시작\]/);
  assert.equal(score.children[0].children[1].children[0].className, 'score-mark score-draft');
  video.currentTime = 1.5;
  await click('stamp-zero');
  assert.equal(video.currentTime, 0);
  assert.equal(video.paused, true);
  assert.equal(store.bars('audio')[0].start, 0);
  assert.match(get('step-text').textContent, /^1번 마디 · 시작 0\.0초/);
  assert.equal(get('stamp-zero').hidden, true);
  assert.equal(get('stamp-end').hidden, false);
  assert.equal(score.children[0].children[1].children[0].className, 'score-mark');

  await draw(180);
  get('scrub').valueAsNumber = 2.75;
  await get('scrub').fire('input');
  assert.equal(video.paused, true);
  await click('stamp-start');
  assert.equal(store.bars('audio')[1].start, 2.75);
  assert.equal(get('stamp-end').hidden, false);
  assert.equal(get('stamp-start').hidden, true);
  await tapBar(0);
  assert.equal(get('bar-details').hidden, false);
  assert.equal(get('clear-end').hidden, true);
  video.currentTime = 2;
  await click('stamp-end');
  assert.equal(store.bars('audio')[0].end, 2);
  assert.equal(get('clear-end').hidden, false);
  await click('clear-end');
  assert.deepEqual([store.bars('audio')[0].end, store.bars('audio')[0].joinsNext], [null, true]);
  video.currentTime = 0.5;
  await click('restamp-start');
  assert.equal(store.bars('audio')[0].start, 0.5);
  await click('play-toggle');
  video.currentTime = 2;
  await click('stamp-zero');
  assert.equal(video.currentTime, 0);
  assert.equal(video.paused, false);
  assert.equal(store.bars('audio')[0].start, 0);
  assert.deepEqual(marksWith('active'), [1]);
  await click('play-toggle');

  const mark = score.children[0].children[1].children[0];
  const position = { ...mark.style };
  await image.fire('load');
  assert.equal(score.children[0].style['--page-ratio'], '0.5');
  await click('practice-more');
  await click('zoom-in');
  assert.equal(get('zoom-level').textContent, '125%');
  assert.equal(score.style['--score-zoom'], '1.25');
  store.failSaving(true);
  await click('fit-page');
  assert.equal(score.classes.has('fit-page'), false);
  assert.match(get('score-view-state').textContent, /저장 공간/);
  store.failSaving(false);
  await click('fit-page');
  assert.equal(store.song('audio').scoreView, 'page');
  assert.equal(score.classes.has('fit-page'), true);
  assert.equal(score.style['--score-zoom'], '1.25');
  assert.deepEqual(mark.style, position);
  video.currentTime = 4;
  await click('stamp-end');
  assert.equal(store.song('audio').scoreView, 'page');
  await click('close-more');
  await click('back-to-songs');
  await open(0);
  assert.equal(score.classes.has('fit-page'), false);
  assert.equal(get('fit-width').attributes.get('aria-pressed'), 'true');
  await click('back-to-songs');
  await open(1);
  assert.equal(score.classes.has('fit-page'), true);
  assert.equal(get('fit-page').attributes.get('aria-pressed'), 'true');
  await click('fit-width');
  assert.equal(store.song('audio').scoreView, 'width');
  assert.equal(score.classes.has('fit-page'), false);
  await click('back-to-songs');
});

test('app.js가 찾는 연습 화면 id가 모두 index.html에 있다', async () => {
  const [html, app] = await Promise.all(['../index.html', '../app.js']
    .map((path) => readFile(new URL(path, import.meta.url), 'utf8')));
  const missing = [...app.matchAll(/(?:get|querySelector)\('#([\w-]+)'\)/g)]
    .map(([, id]) => id).filter((id) => !html.includes(` id="${id}"`));
  assert.deepEqual(missing, []);
});
