import test from 'node:test';
import assert from 'node:assert/strict';
import { movFromMp3, seekable } from '../mp3.js';

const join = (...parts) => Uint8Array.from(parts.flatMap(part => [...part]));
const ascii = value => [...value].map(char => char.charCodeAt(0));
const be32 = value => [value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255];
// MPEG1 48kHz: 크기 = 3 × kbps
const KBPS = { 64: 5, 128: 9, 192: 11 };
function frame(kbps, { b1 = 0xfb, rate = 1, mode = 0, size = kbps * 3 } = {}) {
  const out = new Uint8Array(size).fill(0x55);
  out.set([0xff, b1, KBPS[kbps] << 4 | rate << 2, mode << 6]);
  return out;
}
function xing(encoder, delay, padding, at = 36) {
  const out = frame(128).fill(0, 4);
  out.set([...ascii('Xing'), ...be32(15)], at);
  const tag = at + 8 + 112;
  out.set(ascii(encoder), tag);
  out.set([delay >> 4, (delay & 15) << 4 | padding >> 8, padding & 255], tag + 21);
  return out;
}
const id3 = (body, flags = 0) =>
  [...ascii('ID3'), 4, 0, flags, 0, 0, body.length >> 7, body.length & 127, ...body];
const vbr = [frame(64), frame(128), frame(192), frame(64)];
const SIZES = [192, 384, 576, 192];

async function read(blob) {
  assert.ok(blob);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const boxes = {};
  (function walk(at, end) {
    while (at < end) {
      const size = view.getUint32(at);
      const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
      assert.ok(size >= 8 && at + size <= end, type);
      boxes[type] = { at: at + 8, size };
      if (['moov', 'trak', 'edts', 'mdia', 'minf', 'stbl'].includes(type)) walk(at + 8, at + size);
      at += size;
    }
    assert.equal(at, end);
  })(0, bytes.length);
  const words = (type, from, count) =>
    Array.from({ length: count }, (_, i) => view.getUint32(boxes[type].at + (from + i) * 4));
  const count = words('stsz', 2, 1)[0];
  const sizes = words('stsz', 3, count);
  assert.equal(words('stco', 1, 1)[0], count);
  const frames = words('stco', 2, count).map((at, i) => bytes.slice(at, at + sizes[i]));
  return { boxes, words, sizes, frames, view };
}

test('VBR 프레임을 크기·위치·길이 표와 함께 그대로 담는다', async () => {
  const blob = movFromMp3(join(...vbr));
  assert.equal(blob.type, 'video/quicktime');
  const mov = await read(blob);
  assert.deepEqual(mov.sizes, SIZES);
  assert.deepEqual(mov.frames, vbr);
  assert.deepEqual(mov.words('stts', 1, 3), [1, 4, 1152]);
  assert.deepEqual(mov.words('stsc', 1, 4), [1, 1, 1, 1]);
  assert.deepEqual(mov.words('mdhd', 3, 2), [48000, 4 * 1152]);
  assert.deepEqual(mov.words('elst', 1, 4), [1, 4 * 1152, 0, 0x10000]);
  const entry = mov.boxes.stsd.at + 8;
  assert.equal(mov.view.getUint32(entry + 4), 0x2e6d7033);
  assert.equal(mov.view.getUint16(entry + 24), 2);
  assert.equal(mov.view.getUint32(entry + 32), 48000 * 65536);
});

test('ID3(footer 포함)·정보 프레임·꼬리를 빼고 LAME delay만큼 앞을 자른다', async () => {
  const ape = [...ascii('APETAGEX'), ...[0xd0, 7, 0, 0], ...[40, 0, 0, 0], ...[1, 0, 0, 0], 0, 0, 0, 0x80, ...Array(8).fill(0)];
  const tail = [...ape, ...Array(8).fill(7), ...ape, ...ascii('TAG'), ...Array(125).fill(0)];
  const mov = await read(movFromMp3(join(
    id3([0xff, 0xfb, 0x54, 0]), id3(Array(200).fill(1), 0x10), Array(10).fill(3), Array(5).fill(0),
    xing('LAME3.100', 576, 700), ...vbr, frame(192).slice(0, 100), tail)));
  assert.deepEqual(mov.frames, vbr);
  assert.deepEqual(mov.words('elst', 1, 3), [1, 4 * 1152 - 576 - 700, 576]);
});

test('애플처럼 LAME 이름도 맞는 CRC도 없는 delay는 쓰지 않는다', async () => {
  const other = xing('Zzzz', 576, 700);
  assert.equal((await read(movFromMp3(join(other, ...vbr)))).words('elst', 3, 1)[0], 0);
  let crc = 0;
  const end = 36 + 120 + 34;
  for (const byte of other.subarray(0, end)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? crc >> 1 ^ 0xa001 : crc >> 1;
  }
  other.set([crc >> 8, crc & 255], end);
  assert.equal((await read(movFromMp3(join(other, ...vbr)))).words('elst', 3, 1)[0], 576);
});

test('VBRI 프레임도 소리에서 뺀다', async () => {
  const info = frame(128);
  info.set(ascii('VBRI'), 36);
  assert.deepEqual((await read(movFromMp3(join(info, ...vbr)))).sizes, SIZES);
});

test('MPEG2 모노·padding·CRC 프레임을 읽는다', async () => {
  // MPEG2 22.05kHz, 40kbps(5)와 80kbps(9): 72000 × kbps / 22050
  const make = (index, size, pad) => {
    const out = new Uint8Array(size + pad).fill(1);
    out.set([0xff, 0xf2, index << 4 | pad << 1, 0xc0]);
    return out;
  };
  const frames = [make(5, 130, 0), make(9, 261, 1), make(5, 130, 1)];
  const mov = await read(movFromMp3(join(...frames)));
  assert.deepEqual(mov.sizes, [130, 262, 131]);
  assert.deepEqual(mov.words('stts', 1, 3), [1, 3, 576]);
  assert.equal(mov.view.getUint16(mov.boxes.stsd.at + 8 + 24), 1);
});

test('프레임을 잃지 않은 작은 틈은 건너뛰고, 시간을 잃으면 원본을 쓴다', async () => {
  const more = [...vbr, ...vbr, ...vbr];
  const mov = await read(movFromMp3(join(...vbr, Array(10).fill(0), ...more)));
  assert.deepEqual(mov.frames, [...vbr, ...more]);
  const broken = join(...vbr, ...more);
  broken[SIZES[0]] = 0;
  assert.equal(movFromMp3(broken), null);
  assert.equal(movFromMp3(join(...vbr, frame(192).slice(0, 300), ...more)), null);
});

test('끝에 가사 같은 긴 꼬리가 있어도 바꾼다', async () => {
  const mov = await read(movFromMp3(join(...vbr, ascii('LYRICSBEGIN'), Array(5000).fill(0))));
  assert.deepEqual(mov.frames, vbr);
});

test('CBR·속성이 바뀌는 것·MP3가 아닌 것은 null', () => {
  assert.equal(movFromMp3(join(xing('LAME3.100', 576, 0), frame(64), frame(64), frame(64))), null);
  assert.equal(movFromMp3(join(...vbr, frame(64, { mode: 3 }))), null);
  assert.equal(movFromMp3(join(...vbr, frame(128, { rate: 0, size: 417 }))), null);
  for (const bytes of [[], [0xff], [0xff, 0xfb], ascii('ID3'), id3([]), Array(5000).fill(0), ascii('\0\0\0\x20ftypM4A ')]) {
    assert.equal(movFromMp3(Uint8Array.from(bytes)), null);
  }
});

test('seekable은 바꿀 수 없으면 받은 blob을 그대로 돌려준다', async () => {
  const mp3 = new Blob([join(...vbr)], { type: 'audio/mpeg' });
  assert.equal((await seekable(mp3, true)).type, 'video/quicktime');
  assert.equal(await seekable(mp3, false), mp3);
  for (const bytes of [ascii('\0\0\0\x20ftypM4A '), join(frame(64), frame(64)), []]) {
    const blob = new Blob([Uint8Array.from(bytes)]);
    assert.equal(await seekable(blob, true), blob);
  }
  const failing = { slice: () => ({ arrayBuffer: () => Promise.reject(new Error('읽기 실패')) }) };
  assert.equal(await seekable(failing, true), failing);
});
