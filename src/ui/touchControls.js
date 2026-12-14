// Touch control overlay for phones and tablets: a left virtual stick (analog move), a
// right-half drag area (look) and tap/hold action buttons. Everything routes through the
// existing input object (core/input.js) - the stick calls setMove(), the look area calls look(),
// buttons synthesize the same key edges as a keyboard via press()/release() - so no gameplay
// system needs a touch branch and the desktop path is untouched.
//
// installTouchControls() mounts nothing unless the device reports a touch screen, and stays out
// of the ?test=1 harness run unless ?touch=1 explicitly forces it (Chrome device emulation sets
// both the touch capability and the query flag, so ?test=1&touch=1 is the reproducible setup).
import { input } from '../core/input.js';
import { settings } from '../core/settings.js';
import touchCss from './touch.css?inline';

// TUNE.mouseSens (0.0025 rad/px) applies downstream; 1.6 makes a half-screen swipe on a phone
// turn the view ~90 degrees, in line with common mobile third-person games.
const LOOK_SCALE = 1.6;
// Fraction of the stick radius ignored so a resting thumb does not drift the player.
const DEAD_ZONE = 0.16;

/**
 * True when this device reports a touch screen.
 * @param {Window|null} [win] Window-like object (tests may pass a stand-in).
 * @param {Navigator|null} [nav] Navigator-like object.
 * @returns {boolean}
 */
export function hasTouchScreen(win = typeof window !== 'undefined' ? window : null, nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!win || !nav) return false;
  return 'ontouchstart' in win || (nav.maxTouchPoints ?? 0) > 0;
}

/**
 * Whether the touch layer should mount for this query string: touch hardware is required, and a
 * ?test=1 harness run is skipped unless ?touch=1 forces the overlay.
 * @param {string} [search] Query string, with or without the leading `?`.
 * @param {boolean} [touchCapable] Hardware probe result (injectable for tests).
 * @returns {boolean}
 */
export function shouldMountTouch(search = typeof location !== 'undefined' ? location.search : '', touchCapable = hasTouchScreen()) {
  if (!touchCapable) return false;
  const params = new URLSearchParams(search);
  return params.get('test') !== '1' || params.get('touch') === '1';
}

const MARKUP = `
  <div class="touch-look"></div>
  <div class="touch-stick"><div class="touch-stick-thumb"></div></div>
  <div class="touch-actions">
    <button class="touch-btn touch-pause" type="button" aria-label="Pause">II</button>
    <button class="touch-btn touch-sprint" type="button">Sprint</button>
    <button class="touch-btn touch-interact" type="button">Interact</button>
    <button class="touch-btn touch-jump" type="button">Jump</button>
  </div>`;

/**
 * Mount the touch controls. Idempotent: a second call is a no-op returning null.
 * @param {Object} [options]
 * @param {() => void} [options.pause] Pause button callback (e.g. toggle the pause menu); when
 *   absent the button dispatches a synthetic Escape keydown/keyup instead.
 * @param {string} [options.search] Query string override (tests).
 * @returns {{ root: HTMLElement, destroy: () => void } | null} Handle, or null when not mounted.
 */
export function installTouchControls({ pause, search } = {}) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  if (!shouldMountTouch(search ?? location.search)) return null;
  if (document.querySelector('.touch-ui')) return null; // already installed (HMR / double wire)

  const style = document.createElement('style');
  style.id = 'touch-controls-css';
  style.textContent = touchCss;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.className = 'touch-ui';
  root.innerHTML = MARKUP;
  document.body.appendChild(root);
  document.body.classList.add('touch');

  // --- Virtual stick: one tracked pointer, dead zone, unit-disc output, snaps home on release.
  const stick = root.querySelector('.touch-stick');
  const thumb = root.querySelector('.touch-stick-thumb');
  let stickId = null, stickX = 0, stickY = 0, stickR = 1;

  function stickReset() {
    stickId = null;
    stick.classList.remove('on');
    thumb.style.transform = '';
    input.setMove(0, 0);
  }
  function stickMove(e) {
    if (e.pointerId !== stickId) return;
    e.preventDefault();
    let dx = e.clientX - stickX, dy = e.clientY - stickY;
    const d = Math.hypot(dx, dy);
    if (d > stickR) { dx *= stickR / d; dy *= stickR / d; }
    const nx = dx / stickR, ny = dy / stickR, len = Math.hypot(nx, ny);
    // Dead zone, then rescale the remainder back to 0..1 so full tilt still reaches 1.
    const mag = len <= DEAD_ZONE ? 0 : (len - DEAD_ZONE) / (1 - DEAD_ZONE) / len;
    input.setMove(nx * mag, -ny * mag); // screen y grows down; game forward is +y
    thumb.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
  }
  stick.addEventListener('pointerdown', (e) => {
    if (stickId !== null || e.button > 0) return;
    e.preventDefault();
    stickId = e.pointerId;
    stick.setPointerCapture(e.pointerId);
    const r = stick.getBoundingClientRect();
    stickX = r.left + r.width / 2;
    stickY = r.top + r.height / 2;
    stickR = Math.max(20, Math.min(r.width, r.height) / 2);
    stick.classList.add('on');
    stickMove(e);
  });
  stick.addEventListener('pointermove', stickMove);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    stick.addEventListener(type, (e) => { if (e.pointerId === stickId) stickReset(); });
  }

  // --- Look area: right half of the screen. Drag deltas feed input.look(); one pointer at a time
  // so the stick and the look can be used simultaneously (multi-touch by pointerId).
  const look = root.querySelector('.touch-look');
  let lookId = null, lookX = 0, lookY = 0;
  look.addEventListener('pointerdown', (e) => {
    if (lookId !== null || e.button > 0) return;
    e.preventDefault();
    lookId = e.pointerId;
    look.setPointerCapture(e.pointerId);
    lookX = e.clientX;
    lookY = e.clientY;
  });
  look.addEventListener('pointermove', (e) => {
    if (e.pointerId !== lookId) return;
    e.preventDefault();
    input.look((e.clientX - lookX) * LOOK_SCALE, (e.clientY - lookY) * LOOK_SCALE);
    lookX = e.clientX;
    lookY = e.clientY;
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    look.addEventListener(type, (e) => { if (e.pointerId === lookId) lookId = null; });
  }

  // --- Action buttons: hold presses the action's current key code, release lifts it. Reading the
  // code at press time means a remap in the pause menu is honoured without re-wiring the buttons.
  const holds = [];
  function bindHold(el, action) {
    const state = { pointerId: null, code: null };
    const up = (e) => {
      if (e.pointerId !== state.pointerId) return;
      state.pointerId = null;
      el.classList.remove('on');
      if (state.code) input.release(state.code);
      state.code = null;
    };
    el.addEventListener('pointerdown', (e) => {
      if (state.pointerId !== null || e.button > 0) return;
      e.preventDefault();
      state.pointerId = e.pointerId;
      el.setPointerCapture(e.pointerId);
      el.classList.add('on');
      state.code = settings.actionCode(action);
      if (state.code) input.press(state.code);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(type, up);
    // Belt and braces: a cancelled pointerdown already suppresses the compatibility click, but the
    // buttons must never reach the canvas click handler (pointer lock) either way.
    el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
    state.el = el;
    holds.push(state);
  }
  bindHold(root.querySelector('.touch-interact'), 'interact');
  bindHold(root.querySelector('.touch-jump'), 'jump');
  bindHold(root.querySelector('.touch-sprint'), 'sprint');

  // --- Pause: use the provided callback, else synthesize the Escape key the pause menu listens for.
  function pressEscape() {
    const opts = { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true };
    window.dispatchEvent(new KeyboardEvent('keydown', opts));
    window.dispatchEvent(new KeyboardEvent('keyup', opts));
  }
  const pauseBtn = root.querySelector('.touch-pause');
  pauseBtn.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    e.stopPropagation();
    stickReset();
    input.clearHeld();
    for (const s of holds) { s.code = null; s.el.classList.remove('on'); } // their pointerup must not lift a future press
    if (typeof pause === 'function') pause();
    else pressEscape();
  });
  pauseBtn.addEventListener('click', (e) => e.preventDefault());

  // --- Glue: a touch tap must never reach the canvas click handler (pointer lock).
  const canvas = document.querySelector('canvas');
  let lastPointerType = '';
  const onPointerDown = (e) => { lastPointerType = e.pointerType; };
  const onClickCapture = (e) => {
    if (!canvas || e.target !== canvas) return;
    const fromTouch = e.pointerType === 'touch' || lastPointerType === 'touch' || e.sourceCapabilities?.firesTouchEvents === true;
    if (!fromTouch) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onGesture = (e) => e.preventDefault(); // iOS pinch, in case touch-action is not enough
  window.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('click', onClickCapture, true);
  document.addEventListener('gesturestart', onGesture);
  root.addEventListener('contextmenu', (e) => e.preventDefault());

  return {
    root,
    destroy() {
      stickReset();
      for (const s of holds) { if (s.code) input.release(s.code); s.code = null; }
      window.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('click', onClickCapture, true);
      document.removeEventListener('gesturestart', onGesture);
      root.remove();
      style.remove();
      document.body.classList.remove('touch');
    },
  };
}
