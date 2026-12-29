import assert from 'node:assert/strict';
import test from 'node:test';
import { firstSound } from '../audio-analysis.js';

const rate = 8000;
const fps = 100;
const tone = (i) => Math.sin(2 * Math.PI * 500 * i / rate);
const noise = (i) => (((Math.imul(i + 1, 0x9e3779b1) >>> 0) / 2 ** 31) - 1);
const signal = (seconds, sample) => Float32Array.from({ length: seconds * rate }, (_, i) => sample(i, i / rate));

test('첫 소리는 클라이맥스, 박, BPM과 무관하게 조용한 인트로에서 잡는다', () => {
  const pcm = signal(5, (i, t) => {
    const music = t < 2 ? 0 : t < 3.7 ? 0.031 : 0.42;
    return music * tone(i) + 0.003 * noise(i);
  });
  assert.equal(firstSound([pcm], rate, fps), 2);
});

test('지속하는 약한 잡음과 앞의 순간 클릭을 건너뛴다', () => {
  const pcm = signal(4, (i, t) => {
    const click = t >= 0.31 && t < 0.316 ? 0.9 : 0;
    return click * tone(i) + 0.015 * noise(i) + (t >= 1.37 ? 0.36 * tone(i) : 0);
  });
  assert.equal(firstSound([pcm], rate, fps), 1.37);
});

test('침묵, 작은 잡음, DC 오프셋과 혼자 떨어진 클릭에는 첫 박이 없다', () => {
  const pcm = signal(3, (i) => 0.08 + 0.004 * noise(i) + (i === 1221 ? 0.8 : 0));
  assert.equal(firstSound([pcm], rate, fps), null);
  assert.equal(firstSound([new Float32Array(rate)], rate, fps), null);
});

test('0초부터 시작하거나 반대 위상인 두 채널도 첫 소리를 잡는다', () => {
  const pcm = signal(1, (i) => 0.2 * tone(i));
  assert.equal(firstSound([pcm, pcm.map((sample) => -sample)], rate, fps), 0);
});
