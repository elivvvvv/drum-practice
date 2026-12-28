// 가짜 응답 없이: 임시 서버·임시 저장소에서 실제 사진·음원으로 새 곡을 만든다.
// node tests/live-sheet.mjs <서버 server.py> <저장소 사본> <곡 id 앞부분> <스크린샷 폴더> [전화|세로|가로]
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [server, library, id, shots, view = '전화'] = process.argv.slice(2);
const app = path.join(import.meta.dirname, '..');
const live = path.join(app, '_live');
const temp = mkdtempSync(path.join(tmpdir(), 'drum-live-'));
const file = readdirSync(path.join(library, 'songs')).find((name) => name.startsWith(id));
const record = JSON.parse(readFileSync(path.join(library, 'songs', file), 'utf8'));
mkdirSync(live, { recursive: true });
mkdirSync(shots, { recursive: true });
for (const asset of [...record.song.pageIds, record.song.mediaId]) cpSync(path.join(library, 'files', asset), path.join(live, asset));

const source = readFileSync(path.join(import.meta.dirname, 'browser.mjs'), 'utf8');
const port = 20000 + Math.floor(Math.random() * 20000);
const part = `async function liveSheet() {
  const key = (await readFile(${JSON.stringify(path.join(temp, 'key'))}, 'utf8')).trim();
  await run(\`localStorage.setItem('drum-practice.youtube-connection', 'http://127.0.0.1:${port}/drum#\${key}')\`);
  await open();
  await tap('#new-song');
  await run(\`(async () => {
    const files = await Promise.all(${JSON.stringify(record.song.pageIds)}.map(async (id, i) => new File([await (await fetch('_live/' + id)).arrayBuffer()], i + '.jpg', { type: 'image/jpeg' })));
    pick('#pages', files);
  })()\`);
  await until(\`document.querySelectorAll('#page-list li').length === ${record.song.pageIds.length}\`);
  await tap('#step-next');
  await run(\`(async () => pick('#media', [new File([await (await fetch('_live/${record.song.mediaId}')).arrayBuffer()], 'song.mp3', { type: 'audio/mpeg' })]))()\`);
  await until(\`!document.querySelector('#title-field').hidden\`);
  const started = Date.now();
  await tap('#step-next');
  const snap = async (name) => { await wait(500); const { data } = await send('Page.captureScreenshot', { format: 'png' }); await writeFile(path.join(shots, name + '.png'), Buffer.from(data, 'base64')); };
  await wait(1500);
  await snap('00-loading');
  while (!(await run(\`document.querySelector('#sheet-reference')?.checkVisibility() && document.querySelector('#sheet-reference canvas').width > 0\`))) {
    if (Date.now() - started > 900000) { await snap('99-stuck'); throw new Error('15분 안에 못 읽음'); }
    await wait(3000);
  }
  console.log('읽기', Math.round((Date.now() - started) / 1000), '초 ·', await text('#chart-page'), '·', await text('#sheet-warning-count').catch(() => '확인할 곳 없음'));
  console.log(await run(\`[...document.querySelectorAll('#sheet-warning-list li')].map((li) => li.textContent).join(' | ')\`));
  for (let i = 1; i <= 4; i++) { await snap('0' + i + '-review'); await run(\`document.querySelector('#chart-next').click()\`); }
  await run('window.confirm = () => true');
  await run(\`document.querySelector('#drill-save').click()\`);
  await ready();
  const saved = await stored(await run(\`(async () => (await (await (await import('./db.js')).openRepo()).list())[0].title)()\`));
  const shape = (lines) => lines.map((l) => l.count + (l.marks?.length ? '[' + l.marks.map((m) => m.bar + ':' + m.kind).join(',') + ']' : '')).join(' ');
  console.log('새로 읽음', shape(saved.song.score.lines));
  console.log('저장돼 있던', shape(${JSON.stringify(record.song.score.lines)}));
  await tap('#sync-play');
  await at(1);
  await tap('#pad');
  await tap('#step-next');
  await practiceReady();
  await snap('10-practice');
}
`;
const script = source.replace('let failed;\ntry {', `${part}let failed;\ntry {`).replace(/for \(const part of \[[^\]]*\]\.filter\([^\n]*\{\n/, 'for (const part of [liveSheet]) {\n');
const run = path.join(import.meta.dirname, '_live-run.mjs');
writeFileSync(run, script);
try {
  // 앱 시험 서버 주소를 고정해야 서버의 Origin 검사를 통과한다.
  const appPort = port + 1;
  writeFileSync(run, script.replace("server.listen(0, '127.0.0.1'", `server.listen(${appPort}, '127.0.0.1'`));
  const real = spawn('python3', [server], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, DRUM_PORT: String(port), DRUM_KEY_FILE: path.join(temp, 'key'), DRUM_DATA: path.join(temp, 'library'), DRUM_ORIGIN: `http://127.0.0.1:${appPort}` } });
  try {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    execFileSync('node', [run, view, shots], { stdio: 'inherit' });
  } finally {
    real.kill();
  }
} finally {
  rmSync(run, { force: true });
  rmSync(live, { recursive: true, force: true });
  rmSync(temp, { recursive: true, force: true });
}
