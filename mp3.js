// Safari는 VBR MP3 중간으로 갈 때 위치를 어림잡아 소리가 어긋난다. 프레임을 그대로 MOV 표에 담으면 정확하다.
const RATES = [44100, 48000, 32000];
const KBPS = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
// 가장 작은 프레임이 24바이트라, 이보다 적게 버리면 프레임(시간)을 잃은 것이 아니다.
const MIN_FRAME = 24;

const text = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length));

function frameAt(bytes, at) {
  const [a, b, c, d] = bytes.subarray(at, at + 4);
  if (a !== 0xff || (b & 0xe6) !== 0xe2 || d === undefined) return null;
  const version = b >> 3 & 3; // 3: MPEG1, 2: MPEG2, 0: MPEG2.5
  const mpeg1 = version === 3;
  const kbps = KBPS[mpeg1 ? 0 : 1][c >> 4];
  const base = RATES[c >> 2 & 3];
  if (version === 1 || !kbps || !base) return null;
  const rate = base / (mpeg1 ? 1 : version === 2 ? 2 : 4);
  const channels = d >> 6 === 3 ? 1 : 2;
  const samples = mpeg1 ? 1152 : 576;
  return {
    kbps, rate, channels, samples, mpeg1,
    size: Math.floor(samples * 125 * kbps / rate) + (c >> 1 & 1),
    key: `${rate}/${channels}`,
  };
}

function audioRange(bytes) {
  let start = 0, end = bytes.length;
  while (text(bytes, start, 3) === 'ID3') {
    const [flags, a, b, c, d] = bytes.subarray(start + 5, start + 10);
    if (d === undefined || (a | b | c | d) & 0x80) return null;
    start += 10 + (a << 21 | b << 14 | c << 7 | d) + (flags & 0x10 ? 10 : 0);
    while (bytes[start] === 0) start++;
  }
  if (end - start >= 128 && text(bytes, end - 128, 3) === 'TAG') end -= 128;
  if (end - start >= 32 && text(bytes, end - 32, 8) === 'APETAGEX') {
    const footer = new DataView(bytes.buffer, bytes.byteOffset + end - 32, 32);
    end -= footer.getUint32(12, true) + (footer.getUint32(20, true) >>> 31 ? 32 : 0);
  }
  return start < end ? [start, end] : null;
}

function crc16(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? crc >> 1 ^ 0xa001 : crc >> 1;
  }
  return crc;
}

// 정보 프레임이면 앞뒤로 잘라 낼 샘플 수, 소리 프레임이면 null.
function infoTrim(frame, { mpeg1, channels }) {
  if (text(frame, 36, 4) === 'VBRI') return [0, 0];
  const at = 4 + (mpeg1 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17));
  if (!['Xing', 'Info'].includes(text(frame, at, 4))) return null;
  const flags = frame[at + 7];
  const tag = at + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  if (tag + 36 > frame.length) return [0, 0];
  // 애플은 LAME 이름이 있거나 태그 CRC가 맞을 때만 delay를 뺀다. 시각 0을 맞추려면 똑같이 해야 한다.
  const trusted = text(frame, tag, 4) === 'LAME'
    || crc16(frame.subarray(0, tag + 34)) === (frame[tag + 34] << 8 | frame[tag + 35]);
  if (!trusted) return [0, 0];
  const [a, b, c] = frame.subarray(tag + 21, tag + 24);
  return [a << 4 | b >> 4, (b & 15) << 8 | c];
}

const u32 = values => {
  const view = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((value, i) => view.setUint32(i * 4, value));
  return new Uint8Array(view.buffer);
};

function box(type, ...parts) {
  const size = parts.reduce((sum, part) => sum + part.length, 8);
  const out = new Uint8Array(size);
  out.set(u32([size]));
  out.set([...type].map(char => char.charCodeAt(0)), 4);
  let at = 8;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

const ascii = value => Uint8Array.from(value, char => char.charCodeAt(0));
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];

function movie({ rate, channels, samples }, sizes, offsets, [delay, padding]) {
  const total = sizes.length * samples;
  const length = total - delay - padding;
  const handler = (kind, subtype) => box('hdlr', u32([0]), ascii(kind + subtype), u32([0, 0, 0]), [0]);
  return box('moov',
    box('mvhd', u32([0, 0, 0, rate, length, 0x10000, 0x01000000, 0, 0, ...MATRIX, 0, 0, 0, 0, 0, 0, 2])),
    box('trak',
      box('tkhd', u32([3, 0, 0, 1, 0, length, 0, 0, 0, 0x01000000, ...MATRIX, 0, 0])),
      // 529(해독기 지연)는 애플이 MOV에서도 스스로 빼므로 더하지 않는다. 더하면 소리가 11ms 빨라진다.
      box('edts', box('elst', u32([0, 1, length, delay, 0x10000]))),
      box('mdia',
        box('mdhd', u32([0, 0, 0, rate, total, 0x7fff0000])),
        handler('mhlr', 'soun'),
        box('minf',
          box('smhd', u32([0, 0])),
          handler('dhlr', 'url '),
          box('dinf', box('dref', u32([0, 1]), box('url ', u32([1])))),
          box('stbl',
            box('stsd', u32([0, 1]), box('.mp3', u32([
              0, 1, 0x10000, 0, channels << 16 | 16, 0xfffe0000, rate << 16, samples, 0, 0, 2,
            ]))),
            box('stts', u32([0, 1, sizes.length, samples])),
            box('stsc', u32([0, 1, 1, 1, 1])),
            box('stsz', u32([0, 0, sizes.length]), u32(sizes)),
            box('stco', u32([0, offsets.length]), u32(offsets)))))));
}

export function movFromMp3(bytes) {
  const range = audioRange(bytes);
  if (!range) return null;
  const [start, end] = range;
  const first = frameAt(bytes, start);
  if (!first) return null;
  const sizes = [], offsets = [], bitrates = new Set();
  let trim = [0, 0], at = start;
  while (at < end) {
    let frame = frameAt(bytes, at);
    if (!frame) {
      const limit = at + MIN_FRAME;
      let next = at + 1, found;
      for (; next < limit; next++) {
        found = frameAt(bytes, next);
        if (found && frameAt(bytes, next + found.size)?.key === found.key) break;
      }
      if (next === limit) {
        // 뒤에 소리가 더 이어지면 시간을 잃은 것이고, 없으면 가사 같은 꼬리다.
        for (; next < end; next++) {
          found = frameAt(bytes, next);
          if (found?.key === first.key && frameAt(bytes, next + found.size)?.key === first.key) return null;
        }
        break;
      }
      at = next;
      frame = found;
    }
    if (frame.key !== first.key) return null;
    if (at + frame.size > end) break;
    const info = at === start && infoTrim(bytes.subarray(at, at + frame.size), frame);
    if (info) trim = info;
    else {
      sizes.push(frame.size);
      offsets.push(at);
      bitrates.add(frame.kbps);
    }
    at += frame.size;
  }
  if (bitrates.size < 2 || sizes.length * first.samples <= trim[0] + trim[1]) return null;
  const type = box('ftyp', ascii('qt  '), u32([0x200]), ascii('qt  '));
  const data = bytes.subarray(offsets[0], at);
  const shift = type.length + 8 - offsets[0];
  const head = u32([data.length + 8, 0x6d646174]); // 'mdat'
  return new Blob([type, head, data, movie(first, sizes, offsets.map(offset => offset + shift), trim)],
    { type: 'video/quicktime' });
}

export async function seekable(blob, canPlayMov) {
  if (!canPlayMov) return blob;
  try {
    // 큰 영상까지 통째로 읽지 않도록 앞부분만 먼저 본다.
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (text(head, 0, 3) !== 'ID3' && !frameAt(head, 0)) return blob;
    return movFromMp3(new Uint8Array(await blob.arrayBuffer())) || blob;
  } catch {
    return blob;
  }
}
