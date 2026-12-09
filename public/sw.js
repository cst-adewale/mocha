const CACHE_NAME = 'mocha-pwa-v19';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/converter.js',
  './js/api.js',
  './js/templates.js',
  './js/paper3d.js',
  './js/editor.js',
  './js/app.js',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/cover-emerald.svg',
  './assets/cover-waves.jpg',
  './assets/cover-travel.jpg'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => Promise.allSettled(SHELL.map((u) => cache.add(u))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);

  // Never intercept /api/* requests (auth cookies, Neon DB, private R2 media must hit network directly)
  if (url.pathname.startsWith('/api/')) return;

  // Network-first for HTML/JS/CSS/manifest so every deployment updates immediately (cache fallback offline)
  const isCode =
    e.request.mode === 'navigate' ||
    /\.(html|js|css|webmanifest)$/i.test(url.pathname) ||
    url.pathname === '/';

  // Clone the response synchronously, before waiting for caches.open(). The browser can
  // start consuming the original as soon as respondWith resolves, which makes a later
  // Response.clone() throw "body is already used".
  const cacheResponse = (response) => {
    if (!response || !response.ok || response.bodyUsed) return;
    const copy = response.clone();
    e.waitUntil(
      caches.open(CACHE_NAME)
        .then((cache) => cache.put(e.request, copy))
        .catch(() => { })
    );
  };

  if (isCode) {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          cacheResponse(res);
          return res;
        })
        .catch(() => caches.match(e.request))
    );
    return;
  }

  // Static images/fonts: cache-first with background refresh
  e.respondWith(
    caches.match(e.request).then((cached) => {
      const fetched = fetch(e.request)
        .then((res) => {
          cacheResponse(res);
          return res;
        })
        .catch(() => cached);
      return cached || fetched;
    })
  );
});
