// Persisted player settings: remappable action keys and a reduced-motion preference.
//
// The store is dependency-injected (storage and matchMedia) so the same code runs in a browser
// and in Node unit tests. Gameplay imports the module-level `settings` singleton; movement and
// the car's drive keys resolve through it, while every other key still reads
// `input.down(code)` / `input.hit(code)` directly.
//
// A player may bind one primary code per action. Arrow keys and the right-hand Shift stay as
// fixed secondary bindings, so movement and sprint/boost keep working after a remap.

/** localStorage key for the persisted settings document. */
export const STORAGE_KEY = 'gtgpu.settings.v1';

/** Actions the player may rebind, in pause-menu order. */
export const ACTIONS = Object.freeze([
  'forward',
  'back',
  'left',
  'right',
  'jump',
  'sprint',
  'drift',
  'boost',
  'interact',
  'reset',
  'camera',
]);

/** Default primaries, chosen to reproduce the original hard-coded bindings exactly. */
export const DEFAULT_KEYMAP = Object.freeze({
  forward: 'KeyW',
  back: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  jump: 'Space',
  sprint: 'ShiftLeft',
  drift: 'Space',
  boost: 'ShiftLeft',
  interact: 'KeyF',
  reset: 'KeyR',
  camera: 'KeyC',
});

/**
 * Fixed aliases that are never persisted and never remapped.
 * Arrows keep movement usable; the right-hand Shift mirrors the left one for sprint and boost.
 */
export const SECONDARY_BINDINGS = Object.freeze({
  forward: Object.freeze(['ArrowUp']),
  back: Object.freeze(['ArrowDown']),
  left: Object.freeze(['ArrowLeft']),
  right: Object.freeze(['ArrowRight']),
  sprint: Object.freeze(['ShiftRight']),
  boost: Object.freeze(['ShiftRight']),
  // E is the pre-remap interact key: ecosystem muscle memory, kept as a fixed alias of the
  // remappable interact verb so entering, talking, grabbing and riding all accept it.
  interact: Object.freeze(['KeyE']),
});

// KeyboardEvent.code values are capitalised and alphanumeric (KeyW, Digit1, ArrowUp, F12, ...).
// Escape is reserved for cancelling a rebind, so it cannot be assigned.
const CODE_RE = /^[A-Z][A-Za-z0-9]{0,31}$/;

/**
 * True when `code` looks like a KeyboardEvent.code this game can bind.
 * @param {unknown} code Candidate binding.
 * @returns {boolean}
 */
export function isPlausibleCode(code) {
  return typeof code === 'string' && code !== 'Escape' && CODE_RE.test(code);
}

/**
 * Human-readable label for a key code, used by the pause menu.
 * @param {string|null|undefined} code KeyboardEvent.code.
 * @returns {string}
 */
export function keyLabel(code) {
  if (!code) return '—';
  const named = {
    Space: 'SPACE',
    ShiftLeft: 'SHIFT',
    ShiftRight: 'SHIFT',
    ControlLeft: 'CTRL',
    ControlRight: 'CTRL',
    AltLeft: 'ALT',
    AltRight: 'ALT',
    Enter: 'ENTER',
    Escape: 'ESC',
    Backspace: 'BACKSPACE',
    Tab: 'TAB',
    CapsLock: 'CAPS',
    ArrowUp: 'UP',
    ArrowDown: 'DOWN',
    ArrowLeft: 'LEFT',
    ArrowRight: 'RIGHT',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backslash: '\\',
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
  };
  if (named[code]) return named[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return `NUM ${code.slice(6)}`;
  if (/^F\d{1,2}$/.test(code)) return code;
  return code.replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase();
}

/**
 * Derive the reduced-motion default from a matchMedia-like function.
 * @param {((query: string) => { matches: boolean })|undefined} matchMedia
 * @returns {boolean} True when the OS asks for reduced motion; false when unavailable or throwing.
 */
export function prefersReducedMotion(matchMedia = globalThis.matchMedia) {
  if (typeof matchMedia !== 'function') return false;
  try {
    return matchMedia('(prefers-reduced-motion: reduce)')?.matches === true;
  } catch {
    return false;
  }
}

/**
 * In-memory Storage stand-in for Node (and for browsers that deny localStorage).
 * @returns {{ getItem: (key: string) => string|null, setItem: (key: string, value: string) => void, removeItem: (key: string) => void }}
 */
export function createMemoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

function browserStorage() {
  // Check for a window before touching localStorage: Node exposes a warning-emitting stub,
  // and unit tests must stay quiet and DOM-free.
  if (typeof globalThis.window === 'undefined') return createMemoryStorage();
  try {
    const storage = globalThis.localStorage;
    if (storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function') return storage;
  } catch {
    // Sandboxed frames and privacy modes can throw on the getter; fall through to memory.
  }
  return createMemoryStorage();
}

function readStored(storage, fallbackReducedMotion) {
  const defaults = { keymap: { ...DEFAULT_KEYMAP }, reducedMotion: fallbackReducedMotion };
  let raw;
  try {
    raw = storage?.getItem?.(STORAGE_KEY) ?? null;
  } catch {
    return defaults;
  }
  if (!raw) return defaults;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaults;
  }

  const keymap = { ...DEFAULT_KEYMAP };
  if (parsed && parsed.keymap && typeof parsed.keymap === 'object') {
    for (const action of ACTIONS) {
      const code = parsed.keymap[action];
      if (isPlausibleCode(code)) keymap[action] = code;
    }
  }
  const reducedMotion = typeof parsed?.reducedMotion === 'boolean' ? parsed.reducedMotion : fallbackReducedMotion;
  return { keymap, reducedMotion };
}

function duplicateOf(keymap, action, code) {
  for (const other of ACTIONS) {
    if (other === action) continue;
    // A primary already in use, or a fixed alias of another action, would fire two verbs at once.
    if (keymap[other] === code) return true;
    if (SECONDARY_BINDINGS[other]?.includes(code)) return true;
  }
  return false;
}

/**
 * Create a settings store.
 * @param {Object} [options]
 * @param {{ getItem: Function, setItem: Function }} [options.storage] Storage to persist to; memory when absent.
 * @param {Function} [options.matchMedia] matchMedia-like function for the reduced-motion default.
 * @param {Object} [options.input] Input source with down()/hit(); may also be bound later with bindInput().
 * @returns {Object} Settings API.
 */
export function createSettings(options = {}) {
  const storage = options.storage ?? browserStorage();
  const matchMedia = options.matchMedia ?? globalThis.matchMedia;
  let state = readStored(storage, prefersReducedMotion(matchMedia));
  let inputSource = options.input ?? null;
  const listeners = new Set();

  const snapshot = () => ({ keymap: { ...state.keymap }, reducedMotion: state.reducedMotion });

  function persist() {
    try {
      storage.setItem?.(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Private mode or quota: keep the change in memory for this session.
    }
  }

  function notify() {
    for (const fn of listeners) {
      try {
        fn(snapshot());
      } catch {
        // A UI subscriber must never break the gameplay read path.
      }
    }
  }

  function set(patch = {}) {
    const next = snapshot();
    let changed = false;

    if (patch && typeof patch.keymap === 'object' && patch.keymap) {
      for (const action of ACTIONS) {
        if (!Object.prototype.hasOwnProperty.call(patch.keymap, action)) continue;
        const code = patch.keymap[action];
        if (!isPlausibleCode(code)) continue;
        if (next.keymap[action] === code) continue;
        if (duplicateOf(next.keymap, action, code)) continue; // reject duplicates rather than shadow a verb
        next.keymap[action] = code;
        changed = true;
      }
    }

    if (typeof patch?.reducedMotion === 'boolean' && patch.reducedMotion !== next.reducedMotion) {
      next.reducedMotion = patch.reducedMotion;
      changed = true;
    }

    if (!changed) return snapshot();
    state = next;
    persist();
    notify();
    return snapshot();
  }

  function reset() {
    state = { keymap: { ...DEFAULT_KEYMAP }, reducedMotion: prefersReducedMotion(matchMedia) };
    persist();
    notify();
    return snapshot();
  }

  function actionCode(action) {
    return state.keymap[action] ?? null;
  }

  function actionDown(action) {
    const code = state.keymap[action];
    if (!code || !inputSource) return false;
    if (inputSource.down?.(code)) return true;
    for (const alias of SECONDARY_BINDINGS[action] ?? []) if (inputSource.down?.(alias)) return true;
    return false;
  }

  function actionHit(action) {
    const code = state.keymap[action];
    if (!code || !inputSource) return false;
    // input.hit() only sees real key edges; input.sim is a held set the test harness injects
    // into, so a simulated code counts as an action input (it has no edge to observe).
    const hit = (c) => (inputSource.hit ? inputSource.hit(c) : inputSource.pressed?.has(c)) || inputSource.sim?.has(c);
    if (hit(code)) return true;
    for (const alias of SECONDARY_BINDINGS[action] ?? []) if (hit(alias)) return true;
    return false;
  }

  function bindInput(source) {
    inputSource = source;
    return api;
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  const api = {
    get: snapshot,
    set,
    reset,
    actionCode,
    actionDown,
    actionHit,
    bindInput,
    subscribe,
    /** Cheap frame-loop read: avoids allocating a snapshot every frame. */
    get reducedMotion() {
      return state.reducedMotion;
    },
  };
  return api;
}

/** The singleton gameplay and the pause menu use. */
export const settings = createSettings();
