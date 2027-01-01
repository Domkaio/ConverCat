/* ConverCat Service Worker — Offline app shell + lazy FFmpeg bundle caching */
const SHELL_CACHE = 'convercat-shell-v2';
const VENDOR_CACHE = 'convercat-vendor-v1';

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './css/base.css',
  './css/layout.css',
  './css/components.css',
  './css/animations.css',
  './css/responsive.css',
  './js/app.js',
  './js/core/config.js',
  './js/core/errors.js',
  './js/core/events.js',
  './js/core/queue.js',
  './js/core/state.js',
  './js/core/utils.js',
  './js/services/download-service.js',
  './js/services/ffmpeg-service.js',
  './js/services/file-service.js',
  './js/services/storage-service.js',
  './js/converters/audio-converter.js',
  './js/converters/image-converter.js',
  './js/converters/pdf-converter.js',
  './js/converters/video-converter.js',
  './js/ui/components.js',
  './js/ui/mascot.js',
  './js/ui/notifications.js',
  './js/ui/tabs.js',
  './js/ui/theme.js',
  './vendor/ffmpeg/ffmpeg.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      // Cache each lightweight asset individually so a single missing file never breaks SW installation
      await Promise.all(
        SHELL_ASSETS.map(async (asset) => {
          try {
            const url = new URL(asset, self.registration.scope).href;
            const res = await fetch(url, { cache: 'no-cache' });
            if (res.ok) await cache.put(url, res);
          } catch {
            // Skip failed optional asset during install
          }
        })
      );
      await self.skipWaiting();
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(async (keys) => {
      const valid = new Set([SHELL_CACHE, VENDOR_CACHE]);
      await Promise.all(keys.filter((k) => !valid.has(k)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Only handle same-origin requests within this app's scope
  if (url.origin !== self.location.origin) return;
  if (!url.href.startsWith(self.registration.scope)) return;

  // Lazy cache-first for heavy FFmpeg inline bundle (only cached once requested by user)
  if (url.pathname.endsWith('/vendor/ffmpeg-inline.js')) {
    event.respondWith(
      caches.open(VENDOR_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const response = await fetch(request);
          if (response.ok) {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        } catch {
          return new Response('FFmpeg bundle offline and not cached yet.', {
            status: 503,
            statusText: 'Service Unavailable',
          });
        }
      })
    );
    return;
  }

  // Navigation requests: network-first with cached index.html fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE);
          return (
            (await cache.match(request)) ||
            (await cache.match(new URL('./index.html', self.registration.scope).href)) ||
            (await cache.match(self.registration.scope)) ||
            new Response('Offline', { status: 503 })
          );
        })
    );
    return;
  }

  // App shell assets: stale-while-revalidate for fast startup + safe background updates
  event.respondWith(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const networkPromise = fetch(request)
        .then((response) => {
          if (response.ok) {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }

      const fresh = await networkPromise;
      return fresh || new Response('Resource unavailable offline.', { status: 503 });
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
