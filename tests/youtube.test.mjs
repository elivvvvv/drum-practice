import assert from 'node:assert/strict';
import { test } from 'node:test';
import { downloadBackingTrack, isYouTubeLink, parseConnectionCode } from '../youtube.js';

const code = 'https://server.example/drum#sample-secret';
const link = 'https://youtu.be/example';
const mp3 = (title = '한글 반주', data = 'mp3') => new Response(data, {
  headers: { 'Content-Type': 'audio/mpeg', 'X-Title': encodeURIComponent(title) },
});

test('연결 코드는 HTTPS와 명시된 로컬 HTTP 주소만 허용하고 키와 요청 주소를 분리한다', () => {
  assert.deepEqual(parseConnectionCode(` ${code}\n`), {
    endpoint: 'https://server.example/drum/mp3', key: 'sample-secret',
  });
  for (const host of ['localhost', '127.0.0.1']) {
    assert.deepEqual(parseConnectionCode(`http://${host}:8794/drum#local-key`), {
      endpoint: `http://${host}:8794/drum/mp3`, key: 'local-key',
    });
  }
  for (const input of [
    '', 'http://server.example/drum#key', 'http://127.1/drum#key', 'http://2130706433/drum#key',
    'http://localhost.example/drum#key', 'https://server.example/drum#', 'https://server.example/nope#key',
    'https://server.example/drum?key=secret#key', 'https://user@server.example/drum#key',
    'https://server.example/drum#bad key', 'https://server.example/drum#bad\nkey',
  ]) assert.equal(parseConnectionCode(input), null, input);
  assert.equal(isYouTubeLink(link), true);
  assert.equal(isYouTubeLink('https://www.youtube.com/watch?v=example'), true);
  for (const input of ['https://youtu.be.example/a', 'https://youtube.com@server.example/', 'http://youtu.be/a']) {
    assert.equal(isYouTubeLink(input), false);
  }
});

test('X-Key로만 인증하고 MP3 본문과 영상 제목을 File로 변환한다', async (t) => {
  const { signal } = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', async () => mp3('연습 / 반주'));
  const { file, title } = await downloadBackingTrack(parseConnectionCode(code), link, signal);
  assert.deepEqual(fetch.mock.calls[0].arguments, ['https://server.example/drum/mp3', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Key': 'sample-secret' },
    body: JSON.stringify({ url: link }), cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
  }]);
  assert.equal(title, '연습 / 반주');
  assert.ok(file instanceof File);
  assert.equal(file.name, '연습 - 반주.mp3');
  assert.equal(file.type, 'audio/mpeg');
  assert.equal(await file.text(), 'mp3');
});

test('서버 연결, 인증, 요청 제한과 잘못된 MP3를 한국어로 안내한다', async (t) => {
  let reply;
  t.mock.method(globalThis, 'fetch', () => reply());
  const request = () => downloadBackingTrack(parseConnectionCode(code), link, new AbortController().signal);
  for (const [status, message] of [[400, /공유 링크/], [401, /연결 코드가 맞지/], [429, /잠시 후/], [502, /MP3를 받지 못했습니다/]]) {
    reply = async () => new Response(null, { status });
    await assert.rejects(request(), message);
  }
  reply = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(request(), /맥이 켜져 있는지/);
  for (const response of [new Response('text'), mp3('제목', '')]) {
    reply = async () => response;
    await assert.rejects(request(), /MP3를 받지 못했습니다/);
  }
});
