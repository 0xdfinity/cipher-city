// Busted sequence: the capture gauge filled (systems/heat.js emits 'captured') -> stamp BUSTED,
// freeze the controls, ditch the ride and send the founder back to the garage spawn.
//
// Consumes: captured
// Emits:    none of its own; the closing HUD toast goes through the ui API (hud.toast)
//
// This module owns the sequence only. It reads the public game context (input, founder.teleport,
// player.exitCar, ride.dismount/bail, spawn, groundY, missions.addCash) and never edits heat,
// the founder or the player control. TEST_MODE keeps the automatic path off (the smoke self-test
// must not paint an overlay); handle.trigger() still runs when a test key calls it on purpose.
import { TEST_MODE } from '../core/config.js';

/** Fade-in of the stamp, matching the CSS transition. */
const FADE_MS = 400;
/** Teleport just after the stamp has landed. */
const TELEPORT_MS = 420;
/** Whole sequence: overlay out, input back, toast. */
const RELEASE_MS = 2600;
/** Bail fee, clamped to the cash on hand. */
const BAIL = 100;

const CSS = `.busted { position: fixed; inset: 0; z-index: 35; display: flex; align-items: center; justify-content: center;
  pointer-events: none; opacity: 0; visibility: hidden; transition: opacity ${FADE_MS}ms ease, visibility 0s linear ${FADE_MS}ms;
  background: radial-gradient(ellipse at 50% 45%, rgba(28,8,14,.35) 0%, rgba(10,4,8,.78) 72%);
  font-family: 'Bebas Neue', 'Rajdhani', sans-serif; color: #FFF4E0; }
.busted.on { opacity: 1; visibility: visible; transition: opacity ${FADE_MS}ms ease; }
.busted-card { text-align: center; transform: translateY(-2vh); }
.busted-kicker { margin-bottom: 18px; font-size: clamp(12px, 1.4vw, 18px); letter-spacing: .5em;
  color: rgba(255,244,224,.55); }
.busted-stamp { display: inline-block; padding: .02em .18em .06em; border: .06em solid #FF3B4A; border-radius: 10px;
  color: #FF3B4A; font-size: clamp(84px, 17vw, 220px); line-height: .92; letter-spacing: .06em;
  text-shadow: 0 0 26px rgba(255,59,74,.45);
  box-shadow: inset 0 0 40px rgba(255,59,74,.18), 0 0 40px rgba(255,59,74,.22);
  transform: rotate(-5deg); }
.busted.on .busted-stamp { animation: busted-punch .45s cubic-bezier(.2, 1.6, .4, 1) both; }
@keyframes busted-punch { from { transform: rotate(-5deg) scale(1.6); opacity: 0; }
  to { transform: rotate(-5deg) scale(1); opacity: 1; } }
.busted-rule { width: min(420px, 60vw); height: 2px; margin: 22px auto 16px;
  background: linear-gradient(90deg, transparent, rgba(255,59,74,.8), transparent); }
.busted-line { margin: 0 auto; max-width: 640px; font-family: 'Rajdhani', sans-serif; font-weight: 600;
  font-size: clamp(16px, 2vw, 24px); letter-spacing: .04em; color: #FFF4E0; }
.busted-foot { margin-top: 14px; font-size: clamp(11px, 1.2vw, 15px); letter-spacing: .35em;
  color: rgba(255,244,224,.5); }
@media (prefers-reduced-motion: reduce) { .busted.on .busted-stamp { animation: none; } }`;

/**
 * @typedef {Object} BustedHandle
 * @property {() => boolean} trigger run the busted sequence; false while one is already running
 */

/**
 * Wire the busted sequence into the game and expose it as game.busted.
 * @param {any} game the boot game context (events, input, founder, spawn, hud, ...)
 * @returns {BustedHandle}
 */
export function installBusted(game) {
  const existing = game?.busted;
  if (existing) return existing;

  let warned = false;
  const warn = (msg) => {
    if (warned) return;
    warned = true;
    console.warn('[busted] ' + msg);
  };

  /** Run one step; a missing or broken API never aborts the rest of the sequence. */
  const attempt = (label, fn) => {
    try {
      return fn();
    } catch (err) {
      warn(`${label} failed: ${err?.message ?? err}`);
      return undefined;
    }
  };

  let overlay = null;
  let busy = false;
  let savedUiOpen = null;

  function ensureStyle() {
    if (document.getElementById('busted-css')) return;
    const style = document.createElement('style');
    style.id = 'busted-css';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function showOverlay() {
    if (typeof document === 'undefined') {
      warn('no document: busted overlay skipped');
      return;
    }
    if (!overlay) {
      ensureStyle();
      overlay = document.createElement('div');
      overlay.className = 'busted';
      overlay.setAttribute('role', 'alert');
      overlay.setAttribute('aria-hidden', 'true');
      overlay.innerHTML = `<div class="busted-card">
        <div class="busted-kicker">SAN SILICON POLICE DEPARTMENT</div>
        <div class="busted-stamp">BUSTED</div>
        <div class="busted-rule"></div>
        <p class="busted-line">The SCPD impounded your ride. Back to the garage.</p>
        <div class="busted-foot">RETURNING TO THE GARAGE</div>
      </div>`;
      document.body.appendChild(overlay);
    }
    overlay.classList.add('on');
    overlay.setAttribute('aria-hidden', 'false');
  }

  function hideOverlay() {
    if (!overlay) return;
    overlay.classList.remove('on');
    overlay.setAttribute('aria-hidden', 'true');
  }

  // Leave whatever the player is on/in. exitCar() may refuse when both doors are blocked, so the
  // fallback detaches the car by hand (the fields PlayerControl itself sets) - the teleport below
  // is the destination either way.
  function leaveVehicle() {
    const ride = game.ride;
    if (ride?.item) {
      const off = typeof ride.dismount === 'function' ? ride.dismount() : false;
      if (!off && typeof ride.bail === 'function') ride.bail();
    }
    const player = game.player;
    const car = player?.car;
    if (!car) return;
    const out = typeof player.exitCar === 'function' ? player.exitCar() : false;
    if (out || player.car !== car) return;
    car.ctrl.throttle = 0;
    car.ctrl.brake = 0;
    car.ctrl.steer = 0;
    car.ctrl.drift = false;
    car.ctrl.boost = false;
    car.playerDriven = false;
    player.car = null;
    game.founder?.setEnabled?.(true);
    game.mode = 'foot';
    game.events?.emit('exitCar', car);
  }

  function teleportBack() {
    const founder = game.founder;
    const spawn = game.spawn;
    if (!founder || typeof founder.teleport !== 'function') {
      warn('no founder.teleport: player not sent back');
      return;
    }
    if (!spawn || !Number.isFinite(spawn.x) || !Number.isFinite(spawn.z)) {
      warn('no game.spawn: player not sent back');
      return;
    }
    attempt('leaving the vehicle', leaveVehicle);
    const ground = typeof game.groundY === 'function' ? game.groundY(spawn.x, spawn.z) : null;
    const y = Number.isFinite(ground) ? ground : (founder.cur?.y ?? 0);
    const yaw = Number.isFinite(spawn.fx) && Number.isFinite(spawn.fz) ? Math.atan2(spawn.fx, spawn.fz) : undefined;
    founder.teleport(spawn.x, y, spawn.z, yaw);
    if (game.rig && yaw !== undefined) game.rig.yaw = yaw;
    game.mode = 'foot';
  }

  function chargeBail() {
    const missions = game.missions;
    if (!missions || typeof missions.addCash !== 'function') return;
    const cash = Number(missions.cash);
    const bail = Number.isFinite(cash) ? Math.min(BAIL, Math.max(0, cash)) : 0;
    if (bail > 0) missions.addCash(-bail, 'Bail');
  }

  function release() {
    attempt('hiding the overlay', hideOverlay);
    const input = game.input;
    if (input && savedUiOpen !== null) {
      input.uiOpen = savedUiOpen;
      savedUiOpen = null;
      attempt('clearing input', () => input.clearHeld?.());
    }
    attempt('charging bail', chargeBail);
    const hud = game.hud;
    if (hud && typeof hud.toast === 'function') hud.toast('BUSTED', 'Bail posted - back to the garage', 3);
    else warn('no hud.toast: busted toast skipped');
    busy = false;
  }

  function trigger() {
    if (busy) return false;
    busy = true;
    const input = game.input;
    if (input) {
      savedUiOpen = input.uiOpen === true;
      attempt('clearing input', () => input.clearHeld?.());
      input.uiOpen = true;
    } else {
      warn('no game.input: controls are not gated during the busted sequence');
    }
    attempt('showing the overlay', showOverlay);
    // The fade is the overlay's CSS transition; the timers only order the teleport and the release.
    setTimeout(() => attempt('teleporting back', teleportBack), TELEPORT_MS);
    setTimeout(release, RELEASE_MS);
    return true;
  }

  /** @type {BustedHandle} */
  const handle = { trigger };
  if (game) game.busted = handle;

  const events = game?.events;
  if (events && typeof events.on === 'function') {
    if (!TEST_MODE) events.on('captured', () => trigger());
  } else {
    warn('no game.events.on: "captured" is never heard');
  }
  return handle;
}
