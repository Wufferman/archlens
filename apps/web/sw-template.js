/* archlens service worker. Generated at build time from apps/web/sw-template.js.
 *
 * It makes the app installable and lets it start without a network, while never serving stale
 * app code when the server is reachable:
 *   - page loads: network first, the cached shell only when offline;
 *   - hashed bundle files (/assets/…): cache first (their names change with every build);
 *   - icons, branding and the manifest: network first, cached copy when offline;
 *   - everything else, including /api and /mcp: not touched at all.
 */
const BUILD = __BUILD_ID__;
const PRECACHE = __PRECACHE__;
const CACHE = `archlens-${BUILD}`;
const base = new URL(self.registration.scope).pathname;
const SHELL = `${base}index.html`;
const STATIC = new Set(
  ['branding.json', 'manifest.webmanifest', 'favicon.svg'].map((f) => `${base}${f}`),
);

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // Best effort: a file missing on the server must not stop the worker from installing.
      await Promise.all(
        [SHELL, `${base}branding.json`, ...PRECACHE.map((f) => `${base}${f}`)].map((u) =>
          cache.add(new Request(u, { cache: 'reload' })).catch(() => undefined),
        ),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith('archlens-') && key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

async function networkFirst(request, fallbackUrl) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      await cache.put(fallbackUrl ?? request, response.clone());
    }
    return response;
  } catch (err) {
    const cached = await cache.match(fallbackUrl ?? request, { ignoreVary: true });
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  // Hashed files never change; ignore Vary (module scripts send Origin, the precache did not).
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') await cache.put(request, response.clone());
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(base)) return;
  const path = url.pathname.slice(base.length);
  if (path.startsWith('api/') || path === 'mcp' || path === 'version.json' || path === 'sw.js') {
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, SHELL));
  } else if (path.startsWith('assets/')) {
    event.respondWith(cacheFirst(request));
  } else if (path.startsWith('icons/') || STATIC.has(url.pathname)) {
    event.respondWith(networkFirst(request));
  }
});
