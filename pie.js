const HEAD = '<ellipse class="solid" cx="-3" cy="8" rx="5" ry="3.6" transform="rotate(-20 -3 8)"/><path d="M1.6 7V-9"/>';
const ICONS = {
  accent: '<path d="M-10-7 10 0-10 7"/>',
  flam: `<g transform="translate(6 0)">${HEAD}</g><g transform="translate(-9 3) scale(.6)">${HEAD}<path d="M-3 1 7-6"/></g>`,
  R: '<text y="8">R</text>', L: '<text y="8">L</text>',
  tie: '<g transform="translate(0 -4)"><ellipse class="solid" cx="-11" cy="5" rx="4" ry="3"/><path d="M-7 4V-9"/><ellipse class="solid" cx="8" cy="5" rx="4" ry="3"/><path d="M12 4V-9M-11 11Q-1.500 18 8 11"/></g>',
  remove: '<path d="M-10-6h20M-4-6v-4h8v4M-7-6l1 16h12l1-16M-2-1v6m4-6v6"/>',
  before: '<path d="M-14 0H-3m-5-5 5 5-5 5M2-9h12V9H2Z"/>', after: '<path d="M3 0h11M9-5l5 5-5 5M-14-9h12V9h-12Z"/>',
  weak: '<path d="M-7 11V-10H8L4-4l4 6H-7"/>',
  mute: '<text y="8">M</text>', break: '<text y="6" style="font-size:15px">Break</text>',
};

const OUT = 144, IN = 46, MID = 98, SIZE = 296;
const point = (radius, angle) => `${(radius * Math.cos(angle)).toFixed(2)} ${(radius * Math.sin(angle)).toFixed(2)}`;

export function pencilMenu(canvas, { redraw, choose }) {
  const get = (id) => document.getElementById(`pie-${id}`);
  const layer = get('layer'), menu = get('menu'), ring = menu.querySelector('svg');
  const hold = get('hold'), veil = get('veil'), tip = get('tip'), shut = get('shut');
  const viewport = window.visualViewport;
  let opened;

  function showLayer() {
    if (!layer.hidden) return;
    (canvas.closest('dialog[open]') ?? document.body).append(layer);
    layer.hidden = false;
    layer.showPopover?.();
  }

  function hideLayer() {
    layer.hidePopover?.();
    layer.hidden = true;
  }

  function start(x, y) {
    showLayer();
    Object.assign(hold.style, { left: `${x}px`, top: `${y}px` });
    hold.hidden = false;
  }

  function stop() {
    hold.hidden = true;
    if (!opened && !layer.hidden) hideLayer();
  }

  function position() {
    if (!opened) return;
    const { x, y } = opened;
    const inset = getComputedStyle(layer), pad = (side) => parseFloat(inset[`scrollMargin${side}`]) || 0;
    const left = (viewport?.offsetLeft ?? 0) + pad('Left'), top = (viewport?.offsetTop ?? 0) + pad('Top');
    const width = (viewport?.width ?? innerWidth) - pad('Left') - pad('Right'), height = (viewport?.height ?? innerHeight) - pad('Top') - pad('Bottom');
    const gap = 10, tipRoom = 72;
    const size = Math.max(0, Math.min(SIZE, width - 2 * gap, height - tipRoom - 2 * gap));
    const radius = size / 2;
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const cx = clamp(x, left + radius + gap, left + width - radius - gap);
    const up = y - radius - gap - tipRoom >= top;
    const cy = clamp(y, top + radius + gap + (up ? tipRoom : 0),
      top + height - radius - gap - (up ? 0 : tipRoom));
    menu.style.setProperty('--pie-size', `${size}px`);
    Object.assign(menu.style, { left: `${cx}px`, top: `${cy}px` });
    tip.style.setProperty('--pie-tip-width', `${width - 2 * gap}px`);
    const tipX = clamp(cx, left + tip.offsetWidth / 2 + gap, left + width - tip.offsetWidth / 2 - gap);
    Object.assign(tip.style, { left: `${tipX}px`, top: `${up ? cy - radius - gap - tip.offsetHeight : cy + radius + gap}px` });
  }

  function aim(n) {
    opened.hot = n;
    ring.querySelectorAll('.pie-item').forEach((item, i) => item.classList.toggle('hot', i === n));
    tip.firstElementChild.textContent = opened.items[n]?.tip ??
      (opened.left ? '놓으면 닫혀요' : opened.stay ? '하나를 눌러 고르세요' : '원하는 쪽으로 끌어요');
    position();
  }

  function open(target, items, x, y) {
    const arc = 2 * Math.PI / items.length;
    const wedge = (middle) => {
      const a = middle - arc / 2, b = middle + arc / 2, o = 2.5 / OUT, i = 2.5 / IN;
      return `M${point(OUT, a + o)}A${OUT} ${OUT} 0 0 1 ${point(OUT, b - o)}L${point(IN, b - i)}A${IN} ${IN} 0 0 0 ${point(IN, a + i)}Z`;
    };
    ring.innerHTML = items.map((item, n) => {
      const angle = n * arc - Math.PI / 2, two = item.label.length > 1;
      // 여덟 칸은 좁아 글자를 바깥으로 밀고, 왼쪽 칸의 ✓는 반대편에 둔다.
      const mid = items.length > 7 ? MID + 6 : MID, tick = Math.cos(angle) < -0.01 ? 0.3 : -0.3;
      const state = `${item.on ? ' on' : ''}${item.danger ? ' danger' : ''}${item.off ? ' off' : ''}`;
      return `<g class="pie-item${state}" data-n="${n}" tabindex="-1" role="${item.on === undefined ? 'menuitem' : 'menuitemcheckbox'}">
        <path class="wedge" d="${wedge(angle)}"/>
        <g class="pie-icon" transform="translate(${point(mid, angle)}) translate(0 ${two ? -20 : -13})">${ICONS[item.icon] ?? ''}</g>
        <text transform="translate(${point(mid, angle)})">${item.label.map((line, k) => `<tspan x="0" y="${(two ? 13 : 21) + k * 18}"></tspan>`).join('')}</text>
        ${item.on ? `<text transform="translate(${point(OUT - 18, angle + arc * tick)})" y="5" aria-hidden="true">✓</text>` : ''}</g>`;
    }).join('') + '<circle id="pie-dot" r="6" hidden/>';
    ring.querySelectorAll('.pie-item').forEach((cell, i) => {
      const item = items[i];
      cell.setAttribute('aria-label', item.tip);
      if (item.on !== undefined) cell.setAttribute('aria-checked', Boolean(item.on));
      if (item.off) cell.setAttribute('aria-disabled', 'true');
      cell.querySelectorAll('tspan').forEach((line, k) => { line.textContent = item.label[k]; });
      const drum = item.drum && document.querySelector(`#drill-drums [data-drum="${item.drum}"] svg`);
      if (drum) {
        const icon = drum.cloneNode(true);
        const { width, height } = drum.viewBox.baseVal;
        const scale = Math.min(38 / width, 30 / height);
        for (const [key, value] of Object.entries({ x: -width * scale / 2, y: -height * scale / 2, width: width * scale, height: height * scale })) {
          icon.setAttribute(key, value);
        }
        cell.querySelector('.pie-icon').append(icon);
      }
    });
    opened = { target, items, x, y, hot: null, left: false, back: document.activeElement };
    menu.setAttribute('aria-label', `${target.title} 메뉴`);
    tip.lastElementChild.textContent = target.title;
    showLayer();
    hold.hidden = true;
    veil.hidden = menu.hidden = tip.hidden = false;
    aim(null);
    redraw();
  }

  function close(paint = true) {
    if (!opened) return;
    const { stay, back } = opened;
    opened = null;
    veil.hidden = menu.hidden = tip.hidden = shut.hidden = true;
    hideLayer();
    ring.replaceChildren();
    if (stay) back?.focus({ preventScroll: true });
    if (paint) redraw();
  }

  function pick(n) {
    const { target, items } = opened;
    close();
    choose(target, items[n]);
  }

  function drag(x, y) {
    if (!opened) return;
    // 가장자리에서 메뉴가 옮겨져도 방향은 펜을 처음 댄 자리에서 잰다.
    const dx = x - opened.x, dy = y - opened.y, far = Math.hypot(dx, dy);
    const count = opened.items.length;
    if (far > IN) opened.left = true;
    // 두 칸의 경계에서는 아무것도 고르지 않는다. 마디 메뉴는 6시가 경계다.
    const turn = (Math.atan2(dy, dx) + Math.PI / 2) / (2 * Math.PI / count) + count;
    const edge = Math.abs(turn % 1 - 0.5) * (360 / count) < 5;
    const n = far <= IN || edge ? null : Math.round(turn) % count;
    const dot = get('dot'), pull = Math.min(1, (IN - 10) / (far || 1));
    dot.removeAttribute('hidden');
    dot.setAttribute('cx', dx * pull);
    dot.setAttribute('cy', dy * pull);
    if (n !== opened.hot || n === null) aim(n);
  }

  function release() {
    if (!opened) return;
    if (opened.hot !== null) return pick(opened.hot);
    if (opened.left) return close();
    opened.stay = true;
    get('dot').setAttribute('hidden', '');
    shut.hidden = false;
    aim(null);
    menu.focus({ preventScroll: true });
  }

  menu.addEventListener('click', (event) => {
    if (!opened?.stay) return;
    if (event.target.closest('#pie-shut')) return close();
    const cell = event.target.closest('.pie-item');
    if (cell) pick(Number(cell.dataset.n));
  });
  veil.addEventListener('click', () => { if (opened?.stay) close(); });
  veil.addEventListener('contextmenu', (event) => event.preventDefault());
  window.addEventListener('keydown', (event) => {
    if (!opened) return;
    const { key } = event;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Tab: event.shiftKey ? -1 : 1 }[key];
    if (!step && !['Escape', ' ', 'Enter'].includes(key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key === 'Escape') return close();
    const cells = [...ring.children].filter((cell) => cell.matches('.pie-item'));
    if (!shut.hidden) cells.push(shut);
    const now = cells.indexOf(document.activeElement);
    if (step) {
      cells.at(now < 0 ? (step < 0 ? -1 : 0) : (now + step + cells.length) % cells.length).focus();
    } else if (cells[now] === shut) close();
    else if (now >= 0) pick(now);
  }, true);
  menu.addEventListener('focusin', (event) => {
    const cell = event.target.closest('.pie-item');
    if (cell) aim(Number(cell.dataset.n));
  });
  window.addEventListener('resize', position);
  viewport?.addEventListener('resize', position);
  viewport?.addEventListener('scroll', position);

  return { start, stop, open, close, drag, release, get target() { return opened?.target; } };
}
