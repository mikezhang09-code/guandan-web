/* Service Worker —— 让单机版掼蛋与升级在添加到主屏幕后支持完全离线游玩。
   策略:
   - 安装时预缓存单机核心页面与静态资源（voices/ 语音按需懒缓存，不拖慢首次安装）。
   - HTML 导航: 网络优先，断网回退缓存（保证联网时能自动拿到最新部署，离线可正常打开）。
   - 静态资源: 缓存优先并后台更新（stale-while-revalidate）。
   - 跳过 WebSocket、/healthz、跨域请求。 */
'use strict';

var CACHE_NAME = 'card-games-offline-v1';
var CORE_ASSETS = [
  './',
  './index.html',
  './guandan.html',
  './shengji.html',
  './help.html',
  './practice.html',
  './replay.html',
  './theme.css',
  './theme.js',
  './game-ui.js',
  './gamelog.js',
  './replay.js',
  './replay-view.js',
  './rules.js',
  './ai-engine.js',
  './sfx.js',
  './voices.js',
  './manifest.json',
  './favicon.ico',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return Promise.allSettled(CORE_ASSETS.map(function (url) {
        return cache.add(new Request(url, { cache: 'reload' }));
      }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== CACHE_NAME) return caches.delete(key);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function matchWithFallback(request) {
  return caches.match(request).then(function (hit) {
    if (hit) return hit;
    return caches.match(request, { ignoreSearch: true });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/ws') || url.pathname.endsWith('/healthz')) return;

  // 页面导航: 网络优先，离线回退缓存
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () {
        return matchWithFallback(req).then(function (cached) {
          return cached || caches.match('./index.html');
        });
      })
    );
    return;
  }

  // 语音包: 缓存优先 + 按需懒缓存
  if (url.pathname.indexOf('/voices/') !== -1) {
    event.respondWith(
      caches.match(req).then(function (cached) {
        if (cached) return cached;
        return fetch(req).then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            caches.open(CACHE_NAME).then(function (cache) { cache.put(req, copy); });
          }
          return res;
        });
      })
    );
    return;
  }

  // 其他静态资源: 缓存优先 + 后台刷新（stale-while-revalidate）
  event.respondWith(
    matchWithFallback(req).then(function (cached) {
      var fetched = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () { return null; });
      return cached || fetched;
    })
  );
});
