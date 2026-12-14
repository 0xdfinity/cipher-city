// Keyboard + mouse input. Mouse look uses raw movementX/Y (never scaled by dt).
// Movement resolves through the remappable keymap in core/settings.js; every other verb keeps
// reading input.down(code) / input.hit(code) directly.
// Touch (ui/touchControls.js) feeds this same object: analog move via setMove(), look deltas via
// look(), and buttons as synthetic key edges via press()/release() - no gameplay verb branches.
import { settings } from './settings.js';

export const input = {
  keys: new Set(), pressed: new Set(), mouseDX: 0, mouseDY: 0, locked: false, sim: new Set(),
  // A DOM modal (vault pad, connect gate) owns the input while true: gameplay verbs go quiet
  // without unmounting the controls. Toggled by boot/game.js on uiModalOpen / uiModalClose.
  uiOpen: false,
  // Analog move from the touch stick, clamped to the unit disc. moveVector() adds it to the keyboard.
  moveX: 0, moveY: 0,
  down(code) { return !this.uiOpen && (this.keys.has(code) || this.sim.has(code)); },
  hit(code) { return !this.uiOpen && this.pressed.has(code); },
  endFrame() { this.pressed.clear(); this.mouseDX = 0; this.mouseDY = 0; },
  listeners: [],
  onKey(fn) { this.listeners.push(fn); },
  /** Set the analog move vector (touch stick): x = right, y = forward. Clamped to length <= 1. */
  setMove(x, y) {
    if (this.uiOpen) { this.moveX = 0; this.moveY = 0; return; }
    const l = Math.hypot(x, y), s = l > 1 ? 1 / l : 1;
    this.moveX = x * s; this.moveY = y * s;
  },
  /** Add a look delta in mouse-movement units (pixels); camera sensitivity applies downstream. */
  look(dx, dy) { if (this.uiOpen) return; this.mouseDX += dx; this.mouseDY += dy; },
  /**
   * Synthesize a keydown for a non-keyboard control (touch buttons). A fresh press fires the
   * pressed edge and the listeners exactly like a non-repeat keydown; holding adds no new edge.
   */
  press(code) {
    if (this.keys.has(code)) return; // auto-repeat: a held key fires no new edge
    this.keys.add(code);
    this.pressed.add(code);
    for (const fn of this.listeners) fn(code);
  },
  /** Synthesize the matching keyup. The pressed edge stays until endFrame(), like a real key. */
  release(code) { this.keys.delete(code); },
  /** Drop every held key plus the analog move (pause, blur, touch cancel). */
  clearHeld() { this.keys.clear(); this.moveX = 0; this.moveY = 0; },
};

// The settings store owns the keymap; let its action helpers read this input source.
settings.bindInput(input);

export function initInput(canvas) {
  window.addEventListener('keydown', (e) => {
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
    if (!e.repeat) { input.pressed.add(e.code); for (const fn of input.listeners) fn(e.code); }
    input.keys.add(e.code);
  });
  window.addEventListener('keyup', (e) => input.keys.delete(e.code));
  window.addEventListener('blur', () => input.clearHeld());
  document.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement === canvas || !e.isTrusted) {
      input.mouseDX += e.movementX || 0;
      input.mouseDY += e.movementY || 0;
    }
  });
  canvas.addEventListener('click', () => {
    if (document.pointerLockElement !== canvas && canvas.requestPointerLock) {
      try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
    }
  });
  document.addEventListener('pointerlockchange', () => { input.locked = document.pointerLockElement === canvas; });
}

// Normalized WASD/arrow move vector (length <= 1). x = right, y = forward.
// actionDown adds the fixed arrow aliases and reads input.sim as well as real keys.
// The touch stick contributes an analog vector; the sum is clamped back to the unit disc.
export function moveVector(out) {
  let x = input.moveX, y = input.moveY;
  if (settings.actionDown('forward')) y += 1;
  if (settings.actionDown('back')) y -= 1;
  if (settings.actionDown('right')) x += 1;
  if (settings.actionDown('left')) x -= 1;
  const l = Math.hypot(x, y);
  if (l > 1) { x /= l; y /= l; }
  out.x = x; out.y = y;
  return out;
}
