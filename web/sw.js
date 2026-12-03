// A new VERSION on each deploy makes installed copies show the update prompt.
const VERSION = 'leekha-dev'; // replaced with a unique value by the deploy workflow
const FILES = [
  './', './index.html', './picker.js', './leekha.html', './leekha.js', './leekha-reading.js', './engine-worker.js', './leekha.wasm', './manifest.webmanifest',
  './tarneeb.html', './tarneeb.js', './tarneeb-worker.js', './tarneeb-handtext.js', './tarneeb.wasm', './stats.js', './i18n.js', './ui.js', './text-common.js', './text-leekha.js', './text-tarneeb.js', './text-400.js',
  './four-hundred.html', './four-hundred.js', './400-worker.js', './400-handtext.js', './400.wasm', './mp.js', './mp-ui.js', './mp-page.js', './app-settings.js', './sound.js', './settings-ui.js',
  './trex.html', './trex.js', './trex-handtext.js', './trex-rules.js', './trex-worker.js', './trex.wasm', './text-trex.js',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', e => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request)));
});
