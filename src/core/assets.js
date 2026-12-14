// Asset loading helpers (GLTF + meshopt, textures, JSON) with caching.
//
// Every GLTF/JSON request goes through one bounded queue (loadqueue.js) and is retried with
// backoff, so a slow CDN no longer dead-ends the boot. Downloads are resumable: received
// chunks are kept per URL and a retry asks for the rest with a Range request (the CDN answers
// 206; a server that ignores Range answers 200 and the file restarts). A per-request watchdog
// aborts a download that stops delivering bytes for 20 s (the normal retry then runs, keeping
// what arrived), so a hung socket fails visibly instead of freezing the loading meter.
// A second origin (VITE_ASSET_FALLBACK) is tried when the primary one fails, and the winner is
// remembered per file for the session. Progress is aggregated per URL and exposed through
// onProgress()/progress() together with the name of what is in flight and whether it is
// retrying; nothing here touches the DOM.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { ASSET } from './config.js';
import { createLoadQueue } from './loadqueue.js';

const gltfLoader = new GLTFLoader();
gltfLoader.setMeshoptDecoder(MeshoptDecoder);
const imgLoader = new THREE.ImageLoader();
const cache = new Map();

// A download that delivers no bytes for this long is aborted and retried: a stalled socket
// must fail visibly instead of hanging the boot forever. The timer is re-armed on every
// chunk, so a slow-but-moving 8.5 MB city file on Slow 3G may take minutes as long as bytes
// arrive. Retries keep the existing 3 attempts with 1s/4s/10s backoff.
const STALL_MS = 20000;
const ATTEMPTS = 3;
const RETRY_DELAY_MS = [1000, 4000, 10000];

// Bounded download queue: the HF CDN throttles clients that open dozens of sockets at once.
const netQueue = createLoadQueue({ concurrency: 4 });

// Bytes received per URL, kept across an abort so the retry can resume with Range instead of
// starting the whole file over. Dropped on success or final failure.
const partials = new Map();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const resolveUrl = (path) => (path.startsWith('/') ? path : ASSET + path);

// Origin fallback: the boot tier can be served from a fast origin (Vercel) while the full
// asset set lives on the CDN. VITE_ASSET_FALLBACK is a full origin URL with a trailing slash;
// empty means no fallback. The primary is always ASSET (config.js keeps that contract).
const PRIMARY = ASSET;
const FALLBACK = (() => {
  const raw = (import.meta.env?.VITE_ASSET_FALLBACK ?? '').trim();
  return raw && !raw.endsWith('/') ? `${raw}/` : raw;
})();
// Winning origin per asset path for this session: a later load of the same file skips the
// origin that already failed. App-relative paths ('/assets/nav/...') have a single origin.
const originByPath = new Map();

function originsFor(path) {
  if (path.startsWith('/')) return [''];
  const list = [];
  for (const o of [originByPath.get(path), PRIMARY, FALLBACK]) {
    if (o && !list.includes(o)) list.push(o);
  }
  return list;
}

const urlAt = (origin, path) => (origin ? origin + path : path);

function partialFor(url) {
  let p = partials.get(url);
  if (!p) {
    p = { chunks: [], length: 0 };
    partials.set(url, p);
  }
  return p;
}

function dropPartial(url) {
  partials.delete(url);
}

/** Concatenate the kept chunks into one ArrayBuffer. */
function collect(p) {
  const out = new Uint8Array(p.length);
  let off = 0;
  for (const c of p.chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out.buffer;
}

/** Full file size from a 206's Content-Range (`bytes start-end/total`), or start + length. */
function totalFromRange(header, start, fallback) {
  const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(header || '');
  if (!m) return start + fallback;
  if (Number(m[1]) !== start) throw new Error(`range mismatch: asked for ${start}, got ${m[1]}`);
  return m[3] === '*' ? start + fallback : Number(m[3]);
}

// ---------------------------------------------------------------------------------------------
// Progress: one aggregate 0-1 value over every GLTF/JSON load started this session, plus a
// human label for what is in flight so the loading card can explain a stalled meter.
// ---------------------------------------------------------------------------------------------

const progressListeners = new Set();
/**
 * Per-URL download state. `status` drives the loading-card explanation: queued (waiting for
 * a slot), loading (in flight), retrying (backoff after an abort/failure), done, failed.
 * @type {Map<string, { label: string, attempt: number, status: 'queued'|'loading'|'retrying'|'done'|'failed', loaded: number, total: number, settled: boolean }>}
 */
const tracked = new Map();
let lastLabel = '';
let ratio = 0;
let loadedBytes = 0;
let totalBytes = 0;

/**
 * Human name for a download, from its path family. Shown on the loading card; the URL stays
 * in the failure message for anything that needs the exact file.
 * @param {string} path Asset path relative to the asset root.
 * @returns {string}
 */
export function labelOf(path) {
  const file = path.split('/').pop() ?? path;
  if (path.startsWith('sf-city/')) return file.endsWith('.glb') ? 'city map' : `city ${file.replace(/\.json$/, '')}`;
  if (path.startsWith('rocketbox-avatars/')) return 'character body';
  if (path.startsWith('rocketbox-motions/')) return 'character motion';
  if (path.startsWith('quaternius-animations/')) return 'animation library';
  if (path.startsWith('trees-')) return 'tree';
  if (path.startsWith('usdcraft-props/')) return 'street prop';
  if (path.startsWith('vehicles-')) return 'vehicle';
  if (path.startsWith('gpu/')) return 'GPU prop';
  if (path.startsWith('audio-') || path.startsWith('kenney-media')) return 'sound';
  if (path.startsWith('polyhaven-textures') || path.startsWith('ambientcg-textures')) return 'texture';
  return file.replace(/\.[a-z0-9]+$/i, '');
}

function entryFor(url, path) {
  let a = tracked.get(url);
  if (!a) {
    a = { label: labelOf(path), attempt: 0, status: 'queued', loaded: 0, total: 0, settled: false };
    tracked.set(url, a);
  }
  return a;
}

function emitProgress() {
  const snapshot = progress();
  for (const fn of progressListeners) {
    try {
      fn(snapshot);
    } catch {
      // A broken render callback must never break a download.
    }
  }
}

function recomputeProgress() {
  let loaded = 0;
  let total = 0;
  let settled = 0;
  for (const a of tracked.values()) {
    loaded += a.loaded;
    total += a.total;
    if (a.settled) settled += 1;
  }
  loadedBytes = loaded;
  totalBytes = total;
  const raw = total > 0 ? loaded / total : 0;
  // Reserve 100% for "everything settled", so the bar never claims done while a queued
  // download has not even reported its size yet.
  ratio = tracked.size > 0 && settled === tracked.size ? 1 : Math.min(raw, 0.99);
  emitProgress();
}

/**
 * Report bytes for one URL (from the stream reader).
 * Totals are kept once known and `loaded` never decreases: a resumed download continues
 * where the last one stopped, and a server that ignores Range restarts the file internally
 * without the meter going backwards (the already-counted bytes stay counted).
 */
function reportBytes(url, loaded, total) {
  const a = tracked.get(url);
  if (!a) return;
  a.loaded = Math.max(a.loaded, loaded);
  if (total > 0) a.total = total;
  a.status = 'loading';
  a.settled = false; // bytes are moving again (a retry after a failed attempt)
  lastLabel = a.label;
  recomputeProgress();
}

function settle(url, ok) {
  const a = tracked.get(url);
  if (!a) return;
  a.status = ok ? 'done' : 'failed';
  a.settled = true;
  if (ok && a.total > 0) a.loaded = a.total;
  recomputeProgress();
}

/**
 * Subscribe to aggregate download progress. Fires once immediately with the current value.
 * @param {(p: { ratio: number, loaded: number, total: number, active: number, queued: number, label: string, retrying: boolean, attempt: number }) => void} fn
 * @returns {() => void} unsubscribe
 */
export function onProgress(fn) {
  progressListeners.add(fn);
  fn(progress());
  return () => progressListeners.delete(fn);
}

/**
 * Current aggregate progress. `label` names the download that is in flight (or the one
 * retrying) and `retrying` is true while a request sits in its retry backoff, so a frozen
 * percentage always comes with a reason the loading card can show.
 * @returns {{ ratio: number, loaded: number, total: number, active: number, queued: number, label: string, retrying: boolean, attempt: number }}
 */
export function progress() {
  const q = netQueue.stats();
  let retrying = null;
  for (const a of tracked.values()) {
    if (a.status === 'retrying') {
      retrying = a;
      break;
    }
  }
  return {
    ratio,
    loaded: loadedBytes,
    total: totalBytes,
    active: q.active,
    queued: q.queued,
    label: retrying?.label || q.activeLabels[0] || q.queuedLabels[0] || lastLabel,
    retrying: !!retrying,
    attempt: retrying?.attempt ?? 0,
  };
}

// ---------------------------------------------------------------------------------------------
// Network: fetch with a byte watchdog, streaming progress, and retries.
// ---------------------------------------------------------------------------------------------

function httpError(r, url) {
  const err = new Error(`${r.status} ${r.statusText} for ${url}`);
  err.status = r.status;
  return err;
}

/** Transient failures are retried; a 404 or a malformed asset is not. */
function isRetryable(err) {
  if (!err) return true;
  if (err.name === 'AbortError') return true; // our watchdog
  if (err.status) return err.status === 408 || err.status === 429 || err.status >= 500;
  return true; // fetch network errors (TypeError), watchdog timeouts and loader aborts
}

/**
 * One GET with a watchdog: abort when no bytes arrive for STALL_MS (re-armed on every body
 * chunk), reporting byte progress. Received chunks are kept per file, so the next attempt
 * resumes with `Range: bytes=<received>-` instead of starting over.
 * @param {string} key Stable per-file key (progress and partial bytes are tracked under it,
 *   whichever origin serves the bytes).
 * @param {string} url The URL actually requested this attempt.
 * @returns {Promise<ArrayBuffer>}
 */
async function fetchBody(key, url) {
  const part = partialFor(key);
  const ctrl = new AbortController();
  let timedOut = false;
  const trip = () => {
    timedOut = true;
    ctrl.abort();
  };
  let timer = setTimeout(trip, STALL_MS);
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(trip, STALL_MS);
  };
  try {
    // Range offsets refer to the bytes on the wire, but fetch hands us the decoded body. If
    // the last response was content-encoded, resuming would splice decoded bytes at an
    // encoded offset: drop the partial and start clean instead.
    if (part.length > 0 && part.encoded) {
      part.chunks.length = 0;
      part.length = 0;
    }
    const r = await fetch(url, { signal: ctrl.signal, headers: part.length > 0 ? { Range: `bytes=${part.length}-` } : undefined });
    // The range starts past the end: what we hold is everything the server has.
    if (r.status === 416 && part.length > 0) return collect(part);
    if (!r.ok) throw httpError(r, url);
    const encoding = r.headers.get('content-encoding');
    const encoded = !!encoding && encoding !== 'identity';
    if (encoded && part.length > 0 && r.status === 206) {
      part.chunks.length = 0;
      part.length = 0;
      throw new Error(`content-encoded response cannot resume: ${url}`); // retryable: next attempt has no Range
    }
    part.encoded = encoded;
    let total = Number(r.headers.get('content-length')) || 0;
    if (r.status === 206) {
      try {
        total = totalFromRange(r.headers.get('content-range'), part.length, total);
      } catch (err) {
        // The server's range start disagrees with what we hold: restart clean next attempt.
        part.chunks.length = 0;
        part.length = 0;
        throw err;
      }
    } else if (part.length > 0) {
      // The server ignored Range: the file restarts internally. The meter stays monotonic
      // (reportBytes never lowers a URL's count), so the player sees no regression.
      part.chunks.length = 0;
      part.length = 0;
      total = Number(r.headers.get('content-length')) || 0;
    }
    reportBytes(key, part.length, total);
    if (!r.body?.getReader) {
      const buf = await r.arrayBuffer();
      part.chunks.push(new Uint8Array(buf));
      part.length += buf.byteLength;
      reportBytes(key, part.length, total || part.length);
      return collect(part);
    }
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      part.chunks.push(value);
      part.length += value.byteLength;
      reportBytes(key, part.length, total);
    }
    return collect(part);
  } catch (err) {
    // The kept chunks are not discarded on abort: the retry resumes from them.
    if (timedOut) throw new Error(`no bytes for ${STALL_MS} ms, aborted: ${url}`, { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run `attempt` up to ATTEMPTS times with 1s/4s/10s backoff. Marks the file failed on give-up.
 * The retry state is published so the loading card can say "retrying" instead of freezing.
 * @template T
 * @param {string} key Stable per-file key (tracked progress).
 * @param {() => Promise<T>} attempt
 * @returns {Promise<T>}
 */
async function withRetries(key, attempt) {
  let last;
  const a = tracked.get(key);
  for (let i = 0; i < ATTEMPTS; i++) {
    if (a) {
      a.attempt = i + 1;
      a.status = 'loading';
    }
    try {
      return await attempt();
    } catch (err) {
      last = err;
      if (i === ATTEMPTS - 1 || !isRetryable(err)) break;
      if (a) a.status = 'retrying';
      emitProgress();
      await sleep(RETRY_DELAY_MS[i]);
    }
  }
  settle(key, false);
  throw last;
}

/** Parse a downloaded GLB with the shared loader (meshopt decoder already wired). */
function parseGLTF(url, buffer) {
  const base = url.slice(0, url.lastIndexOf('/') + 1);
  return new Promise((resolve, reject) => gltfLoader.parse(buffer, base, resolve, reject));
}

/**
 * Reject a response that cannot be a whole GLB: wrong magic or a header length longer than
 * what arrived (a truncated download). A short-but-declared-equal file still goes to the
 * loader, which is the real structural check.
 * @param {ArrayBuffer} buf
 */
function assertGLB(buf) {
  const b = new Uint8Array(buf);
  const magic = b.byteLength >= 4 ? String.fromCharCode(b[0], b[1], b[2], b[3]) : '';
  if (magic !== 'glTF') throw new Error('not a GLB: bad magic');
  if (b.byteLength >= 12) {
    const declared = new DataView(buf).getUint32(8, true);
    if (declared > b.byteLength) throw new Error(`truncated GLB: header says ${declared}, got ${b.byteLength}`);
  }
}

/**
 * Fetch a body and run `verify` on it. A body that fails verification (corrupt or partial
 * response) is dropped and fetched once more before the failure is surfaced.
 * @template T
 * @param {string} key Stable per-file key.
 * @param {string} url Origin-specific URL for this attempt.
 * @param {(buf: ArrayBuffer) => T|Promise<T>} verify
 * @returns {Promise<T>}
 */
async function fetchVerified(key, url, verify) {
  for (let i = 0; ; i++) {
    const buf = await fetchBody(key, url);
    try {
      return await verify(buf);
    } catch (err) {
      dropPartial(key);
      if (i >= 1) throw err;
    }
  }
}

/**
 * Try each candidate origin (the session's winner first, then primary, then fallback) and
 * remember the origin that succeeded for this file. A switch starts the file clean: byte
 * offsets from another origin cannot be trusted, and the meter stays monotonic because
 * reportBytes never lowers a file's count.
 * @template T
 * @param {string} path Asset path.
 * @param {string} key Stable per-file key.
 * @param {(url: string) => Promise<T>} run
 * @returns {Promise<T>}
 */
async function withOriginFallback(path, key, run) {
  let lastErr;
  for (const origin of originsFor(path)) {
    dropPartial(key);
    try {
      const out = await run(urlAt(origin, path));
      if (origin) originByPath.set(path, origin);
      return out;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------------------------
// Public loaders (cached per URL; a failed entry is dropped so a later caller can retry).
// ---------------------------------------------------------------------------------------------

export function loadGLTF(path) {
  const key = resolveUrl(path);
  if (!cache.has(key)) {
    entryFor(key, path);
    const p = netQueue
      .run(
        () =>
          withOriginFallback(path, key, (url) =>
            withRetries(key, () =>
              fetchVerified(key, url, (buf) => {
                assertGLB(buf);
                return parseGLTF(url, buf);
              }),
            ),
          ),
        { label: labelOf(path) },
      )
      .then(
        (gltf) => {
          dropPartial(key); // the parsed scene keeps what it needs
          settle(key, true);
          return gltf;
        },
        (err) => {
          cache.delete(key);
          dropPartial(key);
          throw err;
        },
      );
    cache.set(key, p);
  }
  return cache.get(key);
}

export function loadJSON(path) {
  const key = resolveUrl(path);
  if (!cache.has(key)) {
    entryFor(key, path);
    const p = netQueue
      .run(
        () =>
          withOriginFallback(path, key, (url) =>
            withRetries(key, () => fetchVerified(key, url, (buf) => JSON.parse(new TextDecoder().decode(buf)))),
          ),
        { label: labelOf(path) },
      )
      .then(
        (json) => {
          dropPartial(key);
          settle(key, true);
          return json;
        },
        (err) => {
          cache.delete(key);
          dropPartial(key);
          throw err;
        },
      );
    cache.set(key, p);
  }
  return cache.get(key);
}

export function loadTex(path, { srgb = true, repeat = true } = {}) {
  const key = resolveUrl(path) + (srgb ? ':s' : ':l');
  if (!cache.has(key)) {
    const t = new THREE.Texture();
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    // ImageLoader instead of TextureLoader: the same texture object can be fed by a second
    // origin when the first one fails, instead of swapping a new Texture under the material.
    const candidates = originsFor(path);
    const loadAt = (i) => {
      if (i >= candidates.length) return;
      imgLoader.load(urlAt(candidates[i], path), (image) => {
        t.image = image;
        t.needsUpdate = true;
        if (candidates[i]) originByPath.set(path, candidates[i]);
      }, undefined, () => loadAt(i + 1));
    };
    loadAt(0);
    cache.set(key, t);
  }
  return cache.get(key);
}

export function loadAudioBuffer(ctx, path) {
  const key = 'audio:' + resolveUrl(path);
  if (!cache.has(key)) {
    const candidates = originsFor(path);
    const fetchAt = async (i) => {
      if (i >= candidates.length) return null;
      const url = urlAt(candidates[i], path);
      try {
        const r = await fetch(url);
        if (!r.ok) throw httpError(r, url);
        if (candidates[i]) originByPath.set(path, candidates[i]);
        return r;
      } catch {
        return fetchAt(i + 1);
      }
    };
    cache.set(key, fetchAt(0).then((r) => r.arrayBuffer()).then((b) => ctx.decodeAudioData(b)).catch(() => null));
  }
  return cache.get(key);
}
