// Cipher City service worker - makes a repeat visit near-instant and a flaky network survivable.
//
// Strategy:
// - Navigations (the app shell document): network-first. A cached document may reference
//   build chunks a newer deployment removed, which dead-ends the boot; the cache is the
//   offline fallback only.
// - Game assets (same-origin /assets/..., the VITE_ASSET_BASE origin, Hugging Face dataset
//   paths): cache-first. A path never changes content, so a hit is always correct.
// - Other same-origin shell files: stale-while-revalidate.
// - Anything else (RPC, wallet, analytics) and every non-GET request: not intercepted.
//
// Caches are versioned; bumping VERSION retires the old pair on activate().

const VERSION = 'cipher-city-v2';
const SHELL = `${VERSION}-shell`;
const ASSETS = `${VERSION}-assets`;
const KEEP = new Set([SHELL, ASSETS]);
const MAX_ASSET_ENTRIES = 400;
// A hung Cache API operation (quota pressure, a corrupted cache) or a network request that
// never delivers response headers must not stall the page forever. Cache work gets
// CACHE_DEADLINE_MS; the network gets NET_HEAD_DEADLINE_MS to produce headers, after which the
// body may stream for as long as it needs (the page has its own byte watchdog).
const CACHE_DEADLINE_MS = 10000;
const NET_HEAD_DEADLINE_MS = 30000;

// main.js passes the build's asset origin because a service worker cannot read import.meta.env.
const ASSET_BASE = new URL(self.location.href).searchParams.get('asset') || '';

function isGameAsset(url) {
  // Generated data (ped navmesh) changes with the build: keep it on the revalidating path.
  if (url.pathname.startsWith('/assets/nav/')) return false;
  if (url.origin === self.location.origin && url.pathname.startsWith('/assets/')) return true;
  if (ASSET_BASE && url.href.startsWith(ASSET_BASE)) return true; // VITE_ASSET_BASE origin
  // Hugging Face dataset/CDN paths (the production asset origin).
  return url.hostname.endsWith('huggingface.co') || url.hostname.endsWith('hf.co');
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // Precache the scope root so the first offline navigation has a shell to show.
  event.waitUntil(
    caches.open(SHELL).then((cache) => cache.add(new URL('./', self.location.href)).catch(() => {})),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (!KEEP.has(key)) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // RPC and wallet traffic are POSTs: never cached
  if (req.headers.has('range')) return; // partial responses cannot be stored whole
  const url = new URL(req.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  // The document decides which hashed chunks exist: always take the fresh one when online.
  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req, SHELL));
    return;
  }
  if (isGameAsset(url)) {
    event.respondWith(cacheFirst(req, ASSETS));
    return;
  }
  if (url.origin !== self.location.origin || url.pathname.endsWith('/sw.js')) return;
  event.respondWith(staleWhileRevalidate(req, SHELL));
});

/** Reject if `promise` does not settle within `ms`; the losing promise keeps running harmlessly. */
function deadline(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** fetch() bounded until the response headers arrive; the body then streams unbounded. */
async function fetchWithHeadDeadline(req) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), NET_HEAD_DEADLINE_MS);
  try {
    return await fetch(req, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function cacheFirst(req, name) {
  let hit = null;
  try {
    const cache = await deadline(caches.open(name), CACHE_DEADLINE_MS, 'cache open');
    hit = await deadline(cache.match(req), CACHE_DEADLINE_MS, 'cache match');
  } catch {
    // Cache API stuck or unavailable: fall through to the network instead of hanging the page.
  }
  if (hit) return hit;
  const res = await fetchWithHeadDeadline(req);
  // Opaque (no-cors) responses are cacheable too; errors are not. Clone before returning:
  // the page may start reading the body as soon as respondWith settles.
  if (res.ok || res.type === 'opaque') {
    const copy = res.clone();
    caches
      .open(name)
      .then((cache) => cache.put(req, copy).then(() => trim(cache)))
      .catch(() => {});
  }
  return res;
}

async function staleWhileRevalidate(req, name) {
  let cache = null;
  let hit = null;
  try {
    cache = await deadline(caches.open(name), CACHE_DEADLINE_MS, 'cache open');
    hit = await deadline(cache.match(req), CACHE_DEADLINE_MS, 'cache match');
  } catch {
    // Cache API stuck: the network path below still serves the request.
  }
  const network = fetchWithHeadDeadline(req).then((res) => {
    if (res.ok && cache) cache.put(req, res.clone()).catch(() => {});
    return res;
  });
  if (hit) {
    network.catch(() => {}); // keep the cached copy even if the refresh fails
    return hit;
  }
  if (req.mode === 'navigate') {
    // Offline deep link: fall back to the precached shell entry.
    return network.catch(async () => {
      try {
        const c = cache ?? (await deadline(caches.open(name), CACHE_DEADLINE_MS, 'cache open'));
        return (await deadline(c.match(new URL('./', self.location.href)), CACHE_DEADLINE_MS, 'cache match')) || Response.error();
      } catch {
        return Response.error();
      }
    });
  }
  return network;
}

// Bound the asset cache: Cache API entries keep insertion order, so the oldest go first.
async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_ASSET_ENTRIES; i++) await cache.delete(keys[i]);
}

// Network-first: the fresh document online, the cached one (or the precached shell) offline.
async function networkFirst(req, name) {
  let cache = null;
  try {
    cache = await deadline(caches.open(name), CACHE_DEADLINE_MS, 'cache open');
  } catch {
    // Cache API stuck: the network path below still serves the request.
  }
  try {
    const res = await fetchWithHeadDeadline(req);
    if (res.ok && cache) cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch {
    try {
      if (cache) {
        const hit = await deadline(cache.match(req), CACHE_DEADLINE_MS, 'cache match');
        if (hit) return hit;
        const shell = await deadline(cache.match(new URL('./', self.location.href)), CACHE_DEADLINE_MS, 'cache match');
        if (shell) return shell;
      }
    } catch {
      // fall through to a network error
    }
    return Response.error();
  }
}
