// 영상 없이 바로 고르는 연습. readDrills가 읽는 모양으로 만든다.
const bar = (notes) => {
  const list = notes[0].tick ? [{ tick: 0, on: [] }, ...notes] : notes;
  return { notes: list.map((note, i) => ({ seen: true, ...note, dur: (list[i + 1]?.tick ?? 96) - note.tick })) };
};
// 한 마디를 같은 간격으로 채운다. hands는 'RLRL'처럼 돌아가며 쓴다.
const even = (step, hands, extra = {}) =>
  bar(Array.from({ length: 96 / step }, (_, i) => ({ tick: i * step, on: ['snare'], hand: hands[i % hands.length], ...extra })));
const hits = (list) => bar(list.map(([tick, ...on]) => ({ tick, on, hand: '' })));
const drill = (title, bpm, bars) => ({ title, bpm, meter: '4/4', bars });

const groove = [[0, 'kick', 'hihat'], [12, 'hihat'], [24, 'snare', 'hihat'], [36, 'hihat'], [48, 'kick', 'hihat'], [60, 'hihat'], [72, 'snare', 'hihat'], [84, 'hihat']];

const crescendo = even(12, 'B');
for (const note of crescendo.notes.slice(4)) note.accent = true;

export const PRESETS = {
  pad: { drills: [
    drill('패드 · 싱글과 더블', 70, [even(12, 'RLRL'), even(12, 'RRLL')]),
    drill('패드 · 왼손 리바운드 A', 60, [even(24, 'L')]),
    drill('패드 · 왼손 리바운드 B', 60, [even(24, 'R'), even(24, 'L')]),
    drill('패드 · 양손 동시에 “탁”', 70, [even(12, 'B'), even(6, 'B')]),
    drill('패드 · 양손 크레센도 (2마디 점점 크게)', 60, [even(12, 'B'), crescendo]),
    drill('패드 · 리듬 쪼개기 4·8·16·4', 60, [even(24, 'RL'), even(12, 'RL'), even(6, 'RL'), even(24, 'RL')]),
  ] },
  kit: { drills: [
    drill('세트 · 오픈 하이햇 닫기', 70, [
      hits([[24, 'hihat_pedal'], [72, 'hihat_pedal']]),
      hits([[0, 'hihat_pedal'], [12, 'hihat_open'], [24, 'hihat_pedal'], [48, 'hihat_pedal'], [60, 'hihat_open'], [72, 'hihat_pedal']]),
    ]),
    drill('세트 · 킥 4분에서 8비트', 65, [
      hits([[0, 'kick'], [24, 'kick'], [48, 'kick'], [72, 'kick']]),
      hits(groove.map(([tick, ...on]) => [tick, ...on.filter((name) => name !== 'snare')])),
    ]),
    drill('세트 · 필인 뒤 1박으로 돌아오기', 70, [
      hits([[0, 'crash', 'kick'], ...groove.slice(1)]),
      hits(groove),
      hits(groove),
      hits([...groove.slice(0, 6), [72, 'snare'], [78, 'snare'], [84, 'snare'], [90, 'snare']]),
    ]),
  ] },
};
