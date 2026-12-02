const CACHE_NAME = 'paper-pwa-v2';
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

  // Never cache dynamic Neon DB API queries; DO cache immutable R2 media URLs
  if (url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/media/')) {
    return;
  }

  e.respondWith(
    caches.match(e.request).then((cached) => {
      const fetched = fetch(e.request).then((res) => {
        if (res && res.ok) {
          caches.open(CACHE_NAME).then((c) => c.put(e.request, res.clone()));
        }
        return res;
      }).catch(() => cached);
      return cached || fetched;
    })
  );
});
