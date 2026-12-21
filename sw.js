// 会議レコーダー Service Worker
// VERSION は build.mjs が「package.json の version + 中身のハッシュ」で書き換える（手で直さない）
// 版を上げるときは npm run release -- patch|minor|major
const VERSION = '2.10.0+a31d73d0';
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
self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
  // 待機中の新版がどの版かをページに教える（「新しいバージョン 2.11.0 があります」の表示用）
  else if (e.data === 'version') e.ports[0]?.postMessage(VERSION);
});

// キャッシュ優先（オフラインでも起動できる）。更新は VERSION が変わったときに届く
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
