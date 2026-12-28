import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drillBundle, readDrills } from '../drill.js';
import { layoutDrill } from '../drill-score.js';
import { PRESETS } from '../drill-presets.js';
import { rekey } from '../backup.js';
import { validateBundle } from '../db.js';
import { addLog, exerciseSide, logDays, logLine, passName } from '../exercises.js';

let n = 0;
const bundle = (drill) => drillBundle({
  drill, layout: layoutDrill(drill), duration: 60, newId: () => `id-${++n}`,
  page: { id: `page-${++n}`, mime: 'image/png', blob: new Blob(['p']) },
  media: { id: `media-${++n}`, mime: 'audio/mp4', blob: new Blob(['m']) },
});

test('새로 저장한 연습은 패드와 드럼 세트가 표시되고 백업해도 남는다', () => {
  for (const side of ['pad', 'kit']) {
    for (const drill of readDrills(PRESETS[side]).drills) {
      const saved = bundle(drill);
      validateBundle(saved);
      assert.equal(saved.song.exercise, side);
      assert.equal(rekey([saved], () => `new-${++n}`)[0].song.exercise, side);
    }
  }
});

test('표시가 없는 옛 연습도 하나도 빠지지 않고 가려내고, 곡은 곡으로 남는다', () => {
  const old = (title) => {
    const { exercise: _, ...song } = bundle(readDrills(PRESETS.kit).drills[0]).song;
    return { ...song, title };
  };
  assert.equal(exerciseSide(old('세트 · 오픈 하이햇 닫기')), 'kit');
  assert.equal(exerciseSide(old('패드 · 싱글과 더블')), 'pad');
  assert.equal(exerciseSide(old('연습')), 'kit'); // 이름을 바꾼 연습
  const line = { pageId: 'a', x: 0, y: 0, w: 1, h: 0.1, count: 4 };
  const loop = { a: null, b: null, rate: 1, prepSec: 0 };
  for (const song of [
    { title: '웃는거야', pageIds: ['a', 'b'], score: { lines: [line] }, loop },
    { title: 'Rolling In The Deep', pageIds: ['a'], tempo: { bpm: 105, beats: 4 }, loop },
    { title: 'Wherever', pageIds: ['a'], tempo: { bpm: 108, beats: 4 }, score: { lines: [line] }, loop },
    { title: '손으로 맞추는 곡', pageIds: ['a'], score: { lines: [line] }, loop },
    { title: '노래 악보', pageIds: ['a'], tempo: { bpm: 90, beats: 4 }, chart: {}, score: { lines: [{ ...line, start: 0.25 }] }, loop },
    { title: '패드 · 다시 그린 악보', pageIds: ['a'], tempo: { bpm: 90, beats: 4 }, printed: {}, loop },
  ]) assert.equal(exerciseSide(song), null, song.title);
});

test('같은 날 같은 빠르기는 한 줄에 더하고 날마다 묶는다', () => {
  const entry = { day: '2026-12-28', id: 'a', name: 'Shine', bars: '5–8번 마디', weak: true, bpm: 96 };
  const log = addLog(addLog([], entry, 90), entry, 90, 1);
  addLog(log, { ...entry, bpm: 100 }, 1);
  addLog(log, { ...entry, day: '2026-12-27' }, 30);
  assert.equal(log.length, 3);
  const played = [1, 2, 1, 2, 3]; // 1–2번 마디를 도돌이로 두 번
  assert.deepEqual(played.map((_, i) => passName(played, i)), ['1회째', '1회째', '2회째', '2회째', '']);
  assert.equal(addLog([], entry, 1).concat(addLog([], { ...entry, pass: '2회째' }, 1)).map(logLine)[1], '5–8번 마디 · 2회째 · 약한 부분 · 96 BPM · 1분 미만');
  assert.equal(logLine(log[0]), '5–8번 마디 · 약한 부분 · 96 BPM · 1바퀴 · 3분');
  assert.deepEqual(logDays(log).map(([day, rows]) => [day, rows.length]), [['2026-12-28', 2], ['2026-12-27', 1]]);
});
