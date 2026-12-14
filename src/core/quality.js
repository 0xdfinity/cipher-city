// Quality presets and dynamic resolution.
//
// One store owns every knob that trades image quality for frame time: pixel ratio, MSAA,
// shadows, bloom/outline and the crowd/traffic caps other systems read. `apply()` wires it to
// the live renderer/composer/scene, `update(frameMs)` lowers or raises the render scale from
// real frame times, and `tick()` (called once per rendered frame by core/renderer.js) keeps the
// shadow map on a budget. No three.js import: the store only pokes properties, so it also runs
// in Node unit tests.

/** localStorage key for the persisted preset choice. */
export const STORAGE_KEY = 'ciphercity.quality.v1';

/** Every selectable preset, in pause-menu order. */
export const PRESET_NAMES = Object.freeze(['low', 'med', 'high', 'auto']);

/**
 * Preset table. Concrete presets hold their own values; `auto` declares 'auto' for every field
 * and resolves through device detection in `tuning()`.
 *
 * - `dprCap` caps devicePixelRatio before `renderScale` multiplies it.
 * - `shadows` is the shadow-map edge in px, or 'off'. 2048 is the auto value reserved for
 *   flagship touch devices: phones get the med map budget with a sharper map, while desktop
 *   'high' keeps today's 3072 so nothing changes there.
 * - `crowdCap` / `trafficCap` are read by the crowd and traffic systems through `tuning()`.
 */
export const PRESETS = Object.freeze({
  low: Object.freeze({
    dprCap: 1.0,
    renderScale: 0.6,
    shadows: 'off',
    msaa: 0,
    bloom: false,
    outline: false,
    crowdCap: 8,
    trafficCap: 8,
  }),
  med: Object.freeze({
    dprCap: 1.5,
    renderScale: 0.75,
    shadows: 1024,
    msaa: 0,
    bloom: true,
    outline: true,
    crowdCap: 16,
    trafficCap: 12,
  }),
  high: Object.freeze({
    dprCap: 2,
    renderScale: 1,
    shadows: 3072,
    msaa: 4,
    bloom: true,
    outline: true,
    crowdCap: 28,
    trafficCap: 16,
  }),
  auto: Object.freeze({
    dprCap: 'auto',
    renderScale: 'auto',
    shadows: 'auto',
    msaa: 'auto',
    bloom: 'auto',
    outline: 'auto',
    crowdCap: 'auto',
    trafficCap: 'auto',
  }),
});

/** Dynamic-resolution bounds and cadence. */
const SCALE_MIN = 0.5;
const SCALE_STEP = 0.1;
const WINDOW_MS = 2000; // one decision per 2 s of real frames (hysteresis window)
const SLOW = 1.25; // slower than target * SLOW -> step down
const FAST = 0.85; // faster than target * FAST -> step up
const SHADOW_MOVE = 3; // metres the sun box may drift before the shadow map is re-rendered

/** In-memory Storage stand-in for Node and for browsers that deny localStorage. */
export function createMemoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

function browserStorage() {
  if (typeof globalThis.window === 'undefined') return createMemoryStorage();
  try {
    const storage = globalThis.localStorage;
    if (storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function') {
      return storage;
    }
  } catch {
    // Sandboxed frames and privacy modes can throw on the getter; fall through to memory.
  }
  return createMemoryStorage();
}

/**
 * True on touch-first devices (coarse primary pointer). Guarded so Node and old browsers answer false.
 * @param {((query: string) => { matches: boolean })|undefined} media matchMedia-like function.
 * @returns {boolean}
 */
export function isCoarsePointer(media = globalThis.matchMedia) {
  if (typeof media !== 'function') return false;
  try {
    return media('(pointer: coarse)')?.matches === true;
  } catch {
    return false;
  }
}

/**
 * Pick the preset 'auto' resolves to from coarse-pointer + memory/core hints.
 * Weak touch device -> low, modern touch device -> med, everything else -> high (desktop).
 * @param {{ coarse?: boolean, memory?: number, cores?: number }} [env] Test overrides.
 * @returns {'low'|'med'|'high'}
 */
export function detectPreset(env = {}) {
  const coarse = env.coarse ?? isCoarsePointer();
  if (!coarse) return 'high';
  const cores = Number(env.cores) || 4;
  const memory = Number(env.memory) || 0; // 0 = unknown (Safari exposes no deviceMemory)
  if (cores <= 4 || (memory > 0 && memory <= 4)) return 'low';
  return 'med';
}

function isFlagship(env) {
  const cores = Number(env.cores) || 0;
  const memory = Number(env.memory) || 0;
  return cores >= 8 && (memory === 0 || memory >= 8);
}

function readStored(storage) {
  try {
    const raw = storage?.getItem?.(STORAGE_KEY) ?? null;
    if (!raw) return 'auto';
    const parsed = JSON.parse(raw);
    const name = typeof parsed === 'string' ? parsed : parsed?.preset;
    return PRESET_NAMES.includes(name) ? name : 'auto';
  } catch {
    return 'auto';
  }
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Create a quality store. Dependency-injected like the settings store so it runs in Node.
 * @param {Object} [options]
 * @param {{ getItem: Function, setItem: Function }} [options.storage] Persistence; memory when absent.
 * @param {Window} [options.win] Window-like source of devicePixelRatio/matchMedia/navigator.
 * @param {Function} [options.matchMedia] Override for the pointer media query.
 * @returns {Object} Quality API (see the `quality` singleton for the exported surface).
 */
export function createQuality(options = {}) {
  const storage = options.storage ?? browserStorage();
  const win = options.win ?? (typeof window !== 'undefined' ? window : null);
  const nav = win?.navigator ?? (typeof navigator !== 'undefined' ? navigator : null);
  const media = options.matchMedia ?? win?.matchMedia ?? globalThis.matchMedia;

  let selected = readStored(storage);
  let renderScale = 0;
  let cached = null;
  let refs = { renderer: null, composer: null, scene: null };
  let sun = null;
  let shadowFrame = 0;
  let lastSun = { x: 0, z: 0, valid: false };
  let viewport = { w: 0, h: 0 };
  let acc = { ms: 0, frames: 0 };
  const listeners = new Set();

  function resolve(name = selected) {
    if (name !== 'auto') return { ...PRESETS[name] };
    const env = { memory: nav?.deviceMemory, cores: nav?.hardwareConcurrency };
    const base = detectPreset({ ...env, coarse: isCoarsePointer(media) });
    const tuning = { ...PRESETS[base] };
    // Flagship phones: keep med's 0-MSAA composer and 1.5 DPR cap, but spend the extra
    // headroom on a sharper shadow map and a higher render scale (mobile.md's 60 fps tier).
    if (base === 'med' && isFlagship(env)) {
      tuning.renderScale = 0.85;
      tuning.shadows = 2048;
    }
    return tuning;
  }

  /** Resolved numeric fields for the current preset (cached; frozen). */
  function tuning() {
    if (!cached) cached = Object.freeze(resolve());
    return cached;
  }

  /** Preset name the player selected, including 'auto'. */
  function current() {
    return selected;
  }

  /** Preset 'auto' resolves to right now ('low'|'med'|'high'). */
  function effective() {
    return selected === 'auto' ? detectPreset({ coarse: isCoarsePointer(media), memory: nav?.deviceMemory, cores: nav?.hardwareConcurrency }) : selected;
  }

  /** Device pixel ratio handed to the renderer and composer: min(dpr, dprCap) * renderScale. */
  function pixelRatio() {
    const dpr = Number(win?.devicePixelRatio) || 1;
    return Math.min(dpr, tuning().dprCap) * renderScale;
  }

  function notify() {
    for (const fn of listeners) {
      try {
        fn(selected);
      } catch {
        // A UI subscriber must never break rendering.
      }
    }
  }

  function persist() {
    try {
      storage.setItem?.(STORAGE_KEY, JSON.stringify({ preset: selected }));
    } catch {
      // Private mode or quota: keep the choice in memory for this session.
    }
  }

  function resetWindow() {
    acc = { ms: 0, frames: 0 };
  }

  /**
   * Resize the renderer and composer to the current pixel ratio. Also called on
   * resize/orientationchange by core/renderer.js.
   * @param {number} w CSS width.
   * @param {number} h CSS height.
   */
  function resize(w, h) {
    viewport = { w: Math.max(1, Math.round(w || 1)), h: Math.max(1, Math.round(h || 1)) };
    const { renderer, composer } = refs;
    if (!renderer) return;
    const pr = pixelRatio();
    renderer.setPixelRatio?.(pr);
    renderer.setSize?.(viewport.w, viewport.h);
    if (composer?.setSize) {
      composer.setSize(viewport.w, viewport.h);
      composer.setPixelRatio?.(pr);
    }
  }

  // Changing `samples` on a live target needs a full framebuffer reallocation; dispose() is how
  // three is told to rebuild it with the new sample count on the next bind.
  function setSamples(composer, samples) {
    for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
      if (!rt || rt.samples === samples) continue;
      rt.samples = samples;
      rt.dispose();
    }
  }

  function findSun() {
    if (sun || !refs.scene?.traverse) return sun;
    refs.scene.traverse((o) => {
      if (!sun && o.isDirectionalLight && o.castShadow) sun = o;
    });
    return sun;
  }

  function ensureShadowSize(size) {
    if (size === 'off') return;
    const light = findSun();
    if (!light) return; // sky is built after the renderer; tick() retries every frame
    if (light.shadow.mapSize.x === size && light.shadow.mapSize.y === size) return;
    light.shadow.mapSize.set(size, size);
    light.shadow.map?.dispose();
    light.shadow.map = null; // three reallocates at the new size on the next shadow render
    if (refs.renderer.shadowMap) refs.renderer.shadowMap.needsUpdate = true;
  }

  function applyAll() {
    const { renderer, composer } = refs;
    if (!renderer) return;
    const t = tuning();
    if (renderer.shadowMap) {
      renderer.shadowMap.enabled = t.shadows !== 'off';
      renderer.shadowMap.needsUpdate = t.shadows !== 'off';
    }
    if (composer) {
      setSamples(composer, t.msaa);
      const passes = composer.quality ?? composer.userData?.quality;
      if (passes?.bloom) passes.bloom.enabled = t.bloom;
      if (passes?.outline) passes.outline.enabled = t.outline;
    }
    ensureShadowSize(t.shadows);
    resize(viewport.w || win?.innerWidth || 1, viewport.h || win?.innerHeight || 1);
    resetWindow();
  }

  /**
   * Wire the store to the live render objects and apply the current preset.
   * @param {Object} renderer three WebGLRenderer.
   * @param {Object} [composer] three EffectComposer (with a `quality` pass handle bag).
   * @param {Object} [scene] three Scene; used to find the shadow-casting sun.
   */
  function apply(renderer, composer, scene) {
    refs = { renderer, composer: composer ?? null, scene: scene ?? null };
    sun = null;
    lastSun = { x: 0, z: 0, valid: false };
    renderScale = resolve().renderScale;
    cached = null;
    applyAll();
  }

  /**
   * Select a preset, persist it and apply it live.
   * @param {'low'|'med'|'high'|'auto'} name
   * @returns {string} The selected name.
   */
  function set(name) {
    if (!PRESET_NAMES.includes(name)) return selected;
    if (name !== selected) {
      selected = name;
      persist();
      notify();
    }
    renderScale = resolve().renderScale;
    cached = null;
    applyAll();
    return selected;
  }

  /**
   * Feed one frame's duration for dynamic resolution. Averages 2 s windows and steps the render
   * scale by 0.1 between 0.5 and the preset's capped pixel budget, with a 0.85-1.25 dead band.
   * @param {number} frameMs Milliseconds since the previous frame.
   */
  function update(frameMs) {
    if (!refs.renderer || typeof frameMs !== 'number' || !Number.isFinite(frameMs)) return;
    if (frameMs <= 0 || frameMs > 250) return; // tab switches and debugger pauses are not performance
    if (win?.document?.hidden) return;
    acc.ms += frameMs;
    acc.frames += 1;
    if (acc.ms < WINDOW_MS) return;
    const avg = acc.ms / acc.frames;
    resetWindow();
    const target = isCoarsePointer(media) ? 1000 / 30 : 1000 / 60;
    // renderScale is a fraction of the capped DPR, so 1.0 is native: dprCap bounds it below
    // 1 only when the preset itself renders below native.
    const max = Math.max(SCALE_MIN, Math.min(1, tuning().dprCap));
    let next = renderScale;
    if (avg > target * SLOW) next = Math.max(SCALE_MIN, round1(renderScale - SCALE_STEP));
    else if (avg < target * FAST) next = Math.min(max, round1(renderScale + SCALE_STEP));
    if (next === renderScale) return;
    renderScale = next;
    resize(viewport.w, viewport.h);
  }

  /**
   * Per-frame shadow budget: the map follows the sun box, so re-render it immediately when the
   * box jumps more than SHADOW_MOVE metres and otherwise at 1/3 rate (moving casters still animate).
   */
  function tick() {
    const shadowMap = refs.renderer?.shadowMap;
    if (!shadowMap?.enabled) return;
    const t = tuning();
    if (t.shadows === 'off') return;
    const light = findSun();
    if (!light) return;
    ensureShadowSize(t.shadows);
    shadowMap.autoUpdate = false;
    const p = light.target.position;
    const moved = lastSun.valid && (p.x - lastSun.x) ** 2 + (p.z - lastSun.z) ** 2 > SHADOW_MOVE ** 2;
    shadowFrame = (shadowFrame + 1) % 3;
    if (!lastSun.valid || moved || shadowFrame === 0) {
      lastSun = { x: p.x, z: p.z, valid: true };
      shadowMap.needsUpdate = true;
    }
  }

  /**
   * Subscribe to preset changes (pause menu repaint).
   * @param {(name: string) => void} fn
   * @returns {() => void} Unsubscribe.
   */
  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  renderScale = resolve().renderScale;

  return { current, effective, tuning, pixelRatio, set, apply, update, tick, resize, subscribe };
}

/** The singleton the renderer, loop and pause menu share. */
export const quality = createQuality();

/** Named shortcuts so callers can import the verb directly. */
export const apply = (renderer, composer, scene) => quality.apply(renderer, composer, scene);
export const current = () => quality.current();
export const set = (name) => quality.set(name);
export const update = (frameMs) => quality.update(frameMs);
