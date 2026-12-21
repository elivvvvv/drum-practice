export function pointAt(clientX, clientY, { left, top, width, height }) {
  if (width <= 0 || height <= 0) return null;
  const x = (clientX - left) / width;
  const y = (clientY - top) / height;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

export function boxFrom(p, q) {
  return {
    x: Math.min(p.x, q.x), y: Math.min(p.y, q.y),
    w: Math.abs(p.x - q.x), h: Math.abs(p.y - q.y),
  };
}

function place(element, { x, y, w, h }) {
  Object.assign(element.style, {
    left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%`,
  });
}

export function mountScore(root, { bundle, onBarTap, onBox }) {
  const { song, assets, bars } = bundle;
  const urls = [];
  const layers = new Map();
  const marks = new Map();
  const draft = document.createElement('span');
  draft.className = 'score-mark score-draft';
  let active = null;
  let selected = null;
  let followed = null;
  let looped = [];

  for (const [index, pageId] of song.pageIds.entries()) {
    const { blob, mime } = assets.find(({ id }) => id === pageId);
    const url = URL.createObjectURL(blob.slice(0, blob.size, mime));
    urls.push(url);
    const page = document.createElement('div');
    const image = document.createElement('img');
    const layer = document.createElement('div');
    const preview = document.createElement('span');
    page.className = 'score-page';
    image.alt = `${index + 1}번째 악보`;
    image.draggable = false;
    layer.className = 'score-layer';
    preview.className = 'score-mark score-preview';
    preview.hidden = true;
    page.append(image, layer, preview);
    root.append(page);
    layers.set(pageId, layer);
    image.addEventListener('load', () => {
      page.style.setProperty('--page-ratio', image.naturalWidth / image.naturalHeight);
    });
    image.src = url;

    layer.addEventListener('click', (event) => {
      const targetId = event.target.dataset.barId;
      if (!targetId) return;
      const point = event.detail && pointAt(event.clientX, event.clientY, image.getBoundingClientRect());
      const hit = point && bars.find(({ pageId: id, x, y, w, h }) =>
        id === pageId && point.x >= x && point.x <= x + w && point.y >= y && point.y <= y + h
      );
      onBarTap(hit?.id ?? targetId);
    });

    let drag;
    function reset() {
      drag = null;
      preview.hidden = true;
    }
    image.addEventListener('pointerdown', (event) => {
      if (drag || !event.isPrimary || event.button !== 0 || root.classList.contains('score-browsing')) return;
      const rect = image.getBoundingClientRect();
      const start = pointAt(event.clientX, event.clientY, rect);
      if (!image.naturalWidth || !start) return;
      drag = { id: event.pointerId, start, width: rect.width, height: rect.height };
      image.setPointerCapture(event.pointerId);
    });
    function dragBox(event) {
      const rect = image.getBoundingClientRect();
      if (rect.width !== drag.width || rect.height !== drag.height) return null;
      const point = pointAt(event.clientX, event.clientY, rect);
      return point && boxFrom(drag.start, point);
    }
    image.addEventListener('pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      const box = dragBox(event);
      preview.hidden = !box;
      if (box) place(preview, box);
    });
    image.addEventListener('pointerup', (event) => {
      if (drag?.id !== event.pointerId) return;
      const box = dragBox(event);
      reset();
      if (box?.w && box.h) onBox(pageId, box);
    });
    image.addEventListener('pointercancel', (event) => {
      if (drag?.id === event.pointerId) reset();
    });
    image.addEventListener('lostpointercapture', reset);
  }

  function renderBars() {
    for (const layer of layers.values()) layer.replaceChildren();
    marks.clear();
    active = null;
    selected = null;
    for (const [index, bar] of bars.entries()) {
      const mark = document.createElement('span');
      const button = document.createElement('button');
      mark.className = 'score-mark';
      button.className = 'score-hit';
      button.type = 'button';
      button.setAttribute('aria-label', `${index + 1}번 마디`);
      button.dataset.barId = bar.id;
      place(mark, bar);
      place(button, { ...bar, x: bar.x + bar.w / 2, y: bar.y + bar.h / 2 });
      layers.get(bar.pageId).append(mark, button);
      marks.set(bar.id, mark);
    }
  }

  renderBars();
  return {
    renderBars,
    setLoopBars(loopBars) {
      looped = loopBars;
      const ids = new Set(loopBars.map(({ id }) => id));
      for (const [id, mark] of marks) mark.classList.toggle('looped', ids.has(id));
    },
    select(bar, firstId) {
      const id = firstId ?? bar?.id;
      if (id !== selected) {
        marks.get(selected)?.classList.remove('selected');
        marks.get(id)?.classList.add('selected');
        selected = id;
      }
      if (bar && !marks.has(bar.id)) {
        place(draft, bar);
        layers.get(bar.pageId).append(draft);
      } else draft.remove();
    },
    follow(id) {
      const bar = bars.find((item) => item.id === id);
      if (!bar) { followed = null; return; }
      let box = root.parentElement;
      while (box && !(box.scrollHeight > box.clientHeight + 2 && getComputedStyle(box).overflowY !== 'visible')) box = box.parentElement;
      if (!box) return;
      const rectOf = (item) => marks.get(item.id).getBoundingClientRect();
      const rowTop = (of) => bars.filter((item) => item.pageId === of.pageId
        && Math.abs(item.y + item.h / 2 - of.y - of.h / 2) < Math.max(item.h, of.h) * 0.6)
        .reduce((a, b) => (b.y < a.y ? b : a), of);
      // 반복 구간이 한 화면에 들어오면 첫 줄에 고정해, 처음으로 돌아갈 때 악보가 움직이지 않게 한다.
      const loopTop = looped.includes(bar) && rowTop(looped[0]);
      const top = loopTop && rectOf(looped.at(-1)).bottom - rectOf(loopTop).top <= box.clientHeight - 16
        ? loopTop : rowTop(bar);
      const key = `${top.pageId}:${top.id}`;
      if (key === followed) return;
      followed = key;
      const behavior = matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
      box.scrollTo?.({ top: box.scrollTop + rectOf(top).top - box.getBoundingClientRect().top - 8, behavior });
    },
    highlight(id) {
      if (id === active) return;
      marks.get(active)?.classList.remove('active');
      marks.get(id)?.classList.add('active');
      active = id;
    },
    destroy() {
      root.replaceChildren();
      for (const url of urls) URL.revokeObjectURL(url);
    },
  };
}
