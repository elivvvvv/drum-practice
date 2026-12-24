const scope = new URL(self.registration.scope);
const cachePrefix = `drum-practice:${scope.pathname}:`;
// 앱 파일을 배포할 때 캐시 버전도 올린다.
const cacheName = `${cachePrefix}v46`;
const indexUrl = new URL('./index.html', scope).href;
const appFiles = new Set([
  './index.html', './style.css', './app.js', './audio-analysis.js', './backup.js', './beat.js', './db.js', './ink.js', './loop.js', './metronome.js', './sound.js', './stretch.js', './stretch-worker.js',
  './mp3.js', './player.js', './repeats.js', './scan.js', './scan-ui.js', './score.js', './sync.js', './timing.js', './waveform.js', './youtube.js', './manifest.webmanifest',
  './icons/192.png', './icons/512.png',
  './sounds/cabasa.wav', './sounds/clap.wav', './sounds/clap_weak.wav', './sounds/claves.wav', './sounds/claves_weak.wav',
  './sounds/cowbell.wav', './sounds/cowbell_weak.wav', './sounds/digital.wav', './sounds/hihat.wav', './sounds/hihat_weak.wav',
  './sounds/metronome.wav', './sounds/metronome_weak.wav', './sounds/rimclick.wav', './sounds/rimclick_weak.wav', './sounds/stick.wav',
  './sounds/woodblock.wav', './sounds/woodblock_weak.wav',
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
