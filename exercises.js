// 내 곡과 섞여 저장된 연습을 가려내고, 연습한 기록을 모으는 함수. 저장된 곡은 고치지 않는다.
import { LEAD } from './drill.js';

const PREFIX = { '패드 · ': 'pad', '세트 · ': 'kit' };

// 연습이면 'pad'나 'kit', 곡이면 null. 표시가 없는 옛 연습은 이름과 모양으로 가린다.
export function exerciseSide(song) {
  if (song?.exercise === 'pad' || song?.exercise === 'kit') return song.exercise;
  if (!song?.tempo || song.chart || song.printed || song.pageIds?.length !== 1) return null;
  const named = PREFIX[String(song.title).slice(0, 5)];
  if (named) return named;
  // 손으로 맞추는 곡의 악보에는 시작 시각이 없다. 연습으로 만든 것만 첫 줄이 LEAD에서 시작한다.
  return song.score?.lines?.[0]?.start === LEAD ? 'kit' : null; // 어느 쪽인지 모르면 드럼 세트에 보인다.
}

export const soundSide = (drill) =>
  drill.bars.every(({ notes }) => notes.every(({ on }) => on.every((name) => name === 'snare' || name === 'rim'))) ? 'pad' : 'kit';

const SAME = ['day', 'id', 'name', 'bars', 'pass', 'weak', 'bpm', 'rate'];

// 도돌이로 여러 번 치는 마디면 몇 회째인지. numbers는 연주 순서대로의 마디 번호다.
export function passName(numbers, index) {
  const positions = numbers.flatMap((num, i) => (num === numbers[index] ? [i] : []));
  return positions.length > 1 ? `${positions.indexOf(index) + 1}회째` : '';
}

// 같은 날 같은 것을 같은 빠르기로 친 것은 한 줄에 더한다.
export function addLog(log, entry, sec = 0, count = 0) {
  let row = log.findLast((item) => SAME.every((key) => item[key] === entry[key]));
  if (!row) {
    log.push(row = { ...entry, sec: 0, count: 0 });
  }
  row.sec += sec;
  row.count += count;
  return log;
}

export function logDays(log) {
  const days = new Map();
  for (const row of log) {
    if (!row?.day || !row.name || !(row.sec >= 1 || row.count)) continue;
    days.set(row.day, [...days.get(row.day) ?? [], row]);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a));
}

export const logLine = ({ bars, pass, weak, bpm, rate, count, sec }) => [
  bars, pass, weak && '약한 부분', bpm ? `${bpm} BPM` : rate && `${rate}%`, count && `${count}바퀴`,
  sec < 60 ? '1분 미만' : `${Math.round(sec / 60)}분`,
].filter(Boolean).join(' · ');

export const dayKey = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

// 왼쪽으로 끌면 지우기가 나온다. 마우스는 오른쪽 누르기, 글자판은 Delete로 연다.
export function swipeRow(row, label, remove) {
  const button = document.createElement('button');
  Object.assign(button, { type: 'button', className: 'swipe-delete', textContent: '지우기', hidden: true });
  button.setAttribute('aria-label', `${label} 지우기`);
  const open = (value) => {
    if (value) {
      const previous = row.closest('.screen')?.querySelector('.swiped');
      if (previous && previous !== row) {
        previous.classList.remove('swiped');
        previous.querySelector('.swipe-delete').hidden = true;
      }
    }
    button.hidden = !value;
    row.classList.toggle('swiped', value);
  };
  let from = null;
  let dragged = false;
  row.classList.add('swipe');
  row.addEventListener('pointerdown', ({ clientX, clientY, button: which }) => {
    dragged = false;
    from = which ? null : { x: clientX, y: clientY };
  });
  row.addEventListener('pointermove', ({ clientX, clientY }) => {
    if (!from) return;
    const dx = clientX - from.x;
    if (Math.abs(dx) < 30 || Math.abs(dx) < Math.abs(clientY - from.y)) return;
    dragged = true;
    open(dx < 0);
    from = null;
  });
  for (const type of ['pointerup', 'pointercancel']) row.addEventListener(type, () => { from = null; });
  row.addEventListener('click', (event) => {
    if (event.target === button) return;
    // 끌고 난 뒤의 누름과, 열린 줄을 닫는 누름은 연습을 열지 않는다.
    if (dragged || row.classList.contains('swiped')) {
      event.preventDefault();
      event.stopPropagation();
      if (!dragged) open(false);
      dragged = false;
    }
  }, true);
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    open(true);
  });
  row.addEventListener('keydown', ({ key }) => {
    if (key === 'Delete' || key === 'Backspace') {
      open(true);
      button.focus();
    } else if (key === 'Escape') open(false);
  });
  button.addEventListener('click', remove);
  row.append(button);
  return row;
}
