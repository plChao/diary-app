/* 改善日記 service worker
 * 只快取這個網站自己的靜態檔案；API（script.google.com）與其他網域一律不經過快取。
 * __BUILD__ 會在 GitHub Actions 部署時換成 commit 編號，每次部署都是新的快取。
 */
const VERSION = '__BUILD__';
const CACHE = 'kaishan-static-' + VERSION;
const FILES = [
  './',
  'index.html',
  'styles.css',
  'api.js',
  'app.js',
  'phone-usage.js',
  'manifest.webmanifest',
  'privacy.html',
  'terms.html',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('kaishan-static-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // 只處理同網域、在這個 scope 底下的檔案
  if (url.origin !== self.location.origin || !url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;

  if (req.mode === 'navigate') {
    // 網頁：先拿網路上的新版，離線才用快取
    event.respondWith(
      fetch(req).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
    );
    return;
  }
  // 其他靜態檔：快取優先（每次部署換 VERSION 就會更新）
  event.respondWith(caches.match(req, { ignoreSearch: true }).then((r) => r || fetch(req)));
});
