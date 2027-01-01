const scope = new URL(self.registration.scope);
const cachePrefix = `drum-practice:${scope.pathname}:`;
// 앱 파일을 배포할 때 캐시 버전도 올린다.
const cacheName = `${cachePrefix}v104`;
const indexUrl = new URL('./index.html', scope).href;
const appFiles = new Set([
  './index.html', './style.css', './app.js', './autofill.js', './audio-analysis.js', './backup.js', './beat.js', './chart.js', './db.js', './drill.js', './exercises.js', './drill-presets.js', './drill-score.js', './drill-sound.js', './ink.js', './loop.js', './metronome.js', './sound.js', './stretch.js', './stretch-worker.js',
  './mp3.js', './pencil.js', './pie.js', './player.js', './repeats.js', './scan.js', './scan-ui.js', './score.js', './sync.js', './timing.js', './waveform.js', './youtube.js', './manifest.webmanifest',
  './icons/192.png', './icons/512.png',
  './sounds/cowbell.wav', './sounds/cowbell_weak.wav', './sounds/woodblock_loud.wav', './sounds/woodblock_loud_weak.wav', './sounds/cowbell_loud.wav', './sounds/cowbell_loud_weak.wav', './sounds/woodblock.wav', './sounds/woodblock_weak.wav',
].map((path) => new URL(path, scope).href));

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then(async (cache) => {
    await cache.addAll([...appFiles].map((url) => new Request(url, { cache: 'reload' })));
    await self.skipWaiting?.();
  }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then(async (names) => {
    await Promise.all(names
      .filter((name) => name.startsWith(cachePrefix) && name !== cacheName)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  }));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  let key = request.url;
  if (request.mode === 'navigate') {
    const url = new URL(key);
    url.search = '';
    if (url.href !== scope.href && url.href !== indexUrl) return;
    key = indexUrl;
  } else if (!appFiles.has(key)) return;

  event.respondWith(caches.open(cacheName).then(async (cache) => (
    (await cache.match(key)) ?? fetch(request)
  )));
});
