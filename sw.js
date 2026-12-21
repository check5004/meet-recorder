// 会議レコーダー Service Worker
// 更新するときは VERSION を上げる（ページ側に「更新があります」が出ます）
const VERSION = '2026-12-21.2';
const CACHE = 'meet-recorder-' + VERSION;
const ASSETS = [
  './',
  './index.html',
  './app.js',
  './app.css',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('meet-recorder-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// 録画中に勝手に切り替わらないよう、ページから頼まれたときだけ新版に切り替える
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });

// キャッシュ優先（オフラインでも起動できる）。更新は sw.js の VERSION で行う
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = req.mode === 'navigate' ? './index.html' : req;
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) return hit;
    try { return await fetch(req); }
    catch { return (await cache.match('./index.html')) || Response.error(); }
  })());
});
