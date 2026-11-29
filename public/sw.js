// Offline support: app shell is cached; GET API calls fall back to the last
// cached response when the network is down. Writes are queued by the app.
const VERSION = 'classvoice-v10';
const SHELL = [
  '/', '/index.html', '/css/app.css', '/css/features.css', '/js/app.js', '/js/api.js', '/js/i18n.js', '/js/voice.js', '/js/offline.js', '/js/ui.js',
  '/js/views/assistant.js', '/js/views/register.js', '/js/views/marks.js', '/js/views/diary.js',
  '/js/views/classes.js', '/js/views/reports.js', '/js/views/settings.js',
  '/js/views/capture.js', '/js/views/lessons.js', '/js/views/students.js', '/js/views/insights.js', '/js/views/circulars.js',
  '/locales/en.json', '/locales/hi.json', '/locales/mr.json', '/icons/icon.svg', '/manifest.webmanifest',
];

// cache: 'reload' bypasses the browser's HTTP cache, so a new version never stores old files.
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/portal') || url.pathname.startsWith('/api/export')) return;

  // Network first (revalidated, never a stale HTTP-cache copy), cache fallback offline.
  const fresh = e.request.mode === 'navigate' ? fetch(e.request) : fetch(e.request, { cache: 'no-cache' });
  e.respondWith(
    fresh
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('/index.html'))),
  );
});
