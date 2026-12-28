// 鑫成通訊處 行政輔助功能模組 - 輕量離線快取 Service Worker
// 策略：同源靜態檔採「網路優先、離線快取備援」，有網路永遠拿最新版，無網路可正常開啟首頁與課表 App

const CACHE_NAME = 'xincheng-admin-shell-v1';

const CORE_ASSETS = [
  './',
  './index.html',
  './portal.css',
  './manifest.json',
  './icon.svg',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './libs/html2canvas.min.js',
  './libs/jspdf.umd.min.js',
  './schedule/index.html',
  './schedule/schedule.html',
  './schedule/styles.css',
  './schedule/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      // 逐一快取核心檔案，單檔失敗不影響其餘快取
      return Promise.allSettled(
        CORE_ASSETS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
        )
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // 跨網域請求（Google API、國定假日 CDN 等）直接走網路，不介入快取
  if (url.origin !== self.location.origin) return;

  // 避免快取過大的商品全文索引資料檔（ft_*.js），維持 iPad 空間輕量
  if (/\/products\/data\/ft_\d+\.js$/i.test(url.pathname)) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true }).then((cached) => {
          if (cached) return cached;
          // 離線導覽至子資料夾時嘗試對應檔案
          if (req.mode === 'navigate') {
            if (url.pathname.includes('/schedule')) {
              return caches.match('./schedule/schedule.html');
            }
            return caches.match('./index.html');
          }
          return Response.error();
        })
      )
  );
});
