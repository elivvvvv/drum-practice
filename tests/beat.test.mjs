import assert from 'node:assert/strict';
import { test } from 'node:test';
import { follow, onsets } from '../beat.js';

const rate = 11025;
const fps = 100;
const rest = Array(8).fill(4);

function makeSound({ clicks = true, slow = false } = {}) {
  const pcm = new Float32Array(80 * rate);
  let seed = 1101;
  for (let i = 0; i < pcm.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pcm[i] = (seed / 2 ** 32 - 0.5) * 0.014;
  }
  if (clicks) {
    for (let time = 2; time < 80; time += slow && time >= 35 ? 0.53 : 0.5) {
      const start = Math.round(time * rate);
      for (let i = 0; i < 300 && start + i < pcm.length; i++) {
        pcm[start + i] += 0.85 * Math.cos(i * 0.55) * Math.exp(-i / 80);
      }
    }
  }
  return onsets(pcm, rate);
}

const taps = (first, last) => [{ start: 2 + first, count: 4 }, { start: 10 + last, count: 4 }];

test('120 BPM 클릭과 잡음에서 탭이 ±0.2초 흔들려도 마지막 줄은 0.25초 안에 들어온다', () => {
  const strength = makeSound();
  for (const [first, last] of [[0.2, 0.2], [-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2]]) {
    const found = follow(strength, fps, taps(first, last), rest, 4);
    assert.equal(found?.length, rest.length);
    assert.ok(Math.abs(found.beat - 0.5) < 0.001);
    assert.ok(found.every(({ start }, i) => start > (i ? found[i - 1].start : 10 + last)));
    assert.ok(Math.abs(found.at(-1).start - 74) < 0.25, `마지막 줄: ${found.at(-1).start}`);
  }
  for (const sign of [-1, 1]) {
    const known = [{ start: 2 + sign * 0.2, count: 8 }, { start: 18 - sign * 0.2, count: 4 }];
    const found = follow(strength, fps, known, rest.slice(0, 7), 4);
    assert.equal(found?.length, 7);
    assert.ok(Math.abs(found.at(-1).start - 74) < 0.25, `반대 방향 오차: ${found.at(-1).start}`);
  }
});

test('박 없이 잡음만 있으면 추적하지 않는다', () => {
  assert.equal(follow(makeSound({ clicks: false }), fps, taps(0.1, 0.12), rest, 4), null);
});

test('중간에 박 간격이 6% 길어지면 뒤쪽 줄의 power가 낮아진다', () => {
  const regular = follow(makeSound(), fps, taps(0.1, 0.12), rest, 4);
  const changed = follow(makeSound({ slow: true }), fps, taps(0.1, 0.12), rest, 4);
  assert.ok(changed.slice(0, 2).every(({ power }) => power > 0.5));
  assert.ok(changed.slice(3).every(({ power }, i) => power < 0.15 && power < regular[i + 3].power));
});
