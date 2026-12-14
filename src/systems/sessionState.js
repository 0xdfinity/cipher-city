// Opt-in session-state sampler for the Hugging Face Space's dataset recorder.
//
// The Space injects a logger into the page that records the game canvas as video and every
// input as events (see san-silicon/space/session.py). This module gives that recorder the
// other half: what the game world was doing at the same moment, once a second.
//
// It is compiled in only when the build is made with VITE_SESSION_STATE=1, which the Space
// build sets; the GitHub Pages build leaves it out and exposes nothing. When it is enabled
// it sets `window.__gtgpuSample()`, which returns a plain JSON-safe snapshot of the player,
// their car, the mission, the heat, and every visible pedestrian and vehicle in range, plus
// the game events emitted since the previous call.
import { clamp } from '../utils/math.js';

/** Cap on entities per sample and on the events buffered between two calls. */
const MAX_PEDS = 250, MAX_VEHICLES = 80, MAX_EVENTS = 200;
const PED_RANGE = 150, VEH_RANGE = 220;
/** Schema version of the sampler's payload; bump when fields change meaning. */
export const SESSION_STATE_SCHEMA = 1;

/**
 * True when this build was compiled for the Space's session recorder.
 *
 * Written so Vite can substitute it at build time: `typeof import.meta.env` and
 * `import.meta.env.VITE_SESSION_STATE` are both replaced by literals, the expression folds to
 * a constant, and in a normal build `installSessionState`'s body (and the global's name) is
 * stripped entirely. The space packager relies on that to tell the two builds apart. Under the
 * plain-Node test runner `import.meta.env` is undefined, which the `typeof` check covers.
 * @type {boolean}
 */
export const SESSION_STATE_ENABLED =
  typeof import.meta.env !== 'undefined' && import.meta.env.VITE_SESSION_STATE === '1';

/**
 * One event argument reduced to something JSON-safe and small.
 * @param {unknown} a Event argument.
 * @returns {unknown}
 */
function brief(a) {
  if (a === null || a === undefined) return null;
  const t = typeof a;
  if (t === 'number' || t === 'boolean') return a;
  if (t === 'string') return a.length > 60 ? a.slice(0, 60) : a;
  if (t !== 'object') return null;
  // Game objects passed to events (a car, a pedestrian, a loot crate): keep the identity the
  // dataset needs, drop the Three.js guts.
  const o = /** @type {Record<string, unknown>} */ (a);
  if (typeof o.kind === 'string') return { kind: o.kind };
  if (typeof o.step === 'string') return { step: o.step };
  if (typeof o.x === 'number' && typeof o.z === 'number') return { x: +o.x.toFixed(1), z: +o.z.toFixed(1) };
  return null;
}

/**
 * Pushes one emitted game event onto the sampling queue.
 * @param {Array<{e: string, a: unknown[]}>} queue Buffered events.
 * @param {string} name Event name.
 * @param {unknown[]} args Arguments the game passed to `emit`.
 */
function pushEvent(queue, name, args) {
  if (queue.length >= MAX_EVENTS) return;
  queue.push({ e: name, a: args.slice(0, 4).map(brief) });
}

/**
 * Extracts the state snapshot from the live game.
 *
 * Pure reads only: it never mutates simulation state, so it is safe to call from outside the
 * fixed-step loop (and cheap: it walks the crowd list once).
 *
 * @param {Object} game The boot game object.
 * @param {Array<{e: string, a: unknown[]}>} [events] Events emitted since the last sample.
 * @returns {Object} JSON-safe state for one sample, stamped by the caller with the page clock.
 */
export function sampleState(game, events = []) {
  const car = game.player?.car || null;
  const ref = car ? car.group.position : game.founder.cur;
  const foot = game.founder.cur;
  const peds = [];
  for (const p of game.peds?.list || []) {
    if (!p.group?.visible || !p.cur) continue;
    const dx = p.cur.x - ref.x, dz = p.cur.z - ref.z;
    if (dx * dx + dz * dz > PED_RANGE * PED_RANGE) continue;
    const r = p.reacting;
    const s = r ? (r.runover ? 'runover' : 'hit')
      : p.loiter ? 'loiter'
        : p.planar > 4.5 ? 'run'
          : p.planar > 0.15 ? 'walk' : 'idle';
    peds.push({
      x: +p.cur.x.toFixed(1), y: +p.cur.y.toFixed(1), z: +p.cur.z.toFixed(1),
      yaw: +(p.yaw || 0).toFixed(2), v: +(p.planar || 0).toFixed(1), s,
      tags: p.tags && p.tags.length ? p.tags[0] : null,
    });
    if (peds.length >= MAX_PEDS) break;
  }
  const vehicles = [];
  for (const v of game.vehicles || []) {
    if (!v.group?.visible) continue;
    const dx = v.group.position.x - ref.x, dz = v.group.position.z - ref.z;
    if (dx * dx + dz * dz > VEH_RANGE * VEH_RANGE) continue;
    vehicles.push({
      kind: v.kind || 'car',
      x: +v.group.position.x.toFixed(1), y: +v.group.position.y.toFixed(1), z: +v.group.position.z.toFixed(1),
      speed: +Math.abs(v.speed || 0).toFixed(1),
      heading: +v.heading().toFixed(2),
      player: v === car,
    });
    if (vehicles.length >= MAX_VEHICLES) break;
  }
  const mission = game.missions;
  return {
    schema: SESSION_STATE_SCHEMA,
    mode: game.mode || 'foot',
    night: +clamp(game.sky?.state?.night || 0, 0, 1).toFixed(2),
    heat: +clamp(game.heat?.heat || 0, 0, 5).toFixed(2),
    foot: { x: +foot.x.toFixed(1), y: +foot.y.toFixed(1), z: +foot.z.toFixed(1) },
    car: car
      ? {
        kind: car.kind || 'car', x: +car.group.position.x.toFixed(1), y: +car.group.position.y.toFixed(1),
        z: +car.group.position.z.toFixed(1), speed: +Math.abs(car.speed || 0).toFixed(1),
        heading: +car.heading().toFixed(2),
      }
      : null,
    mission: mission
      ? {
        step: mission.step || null,
        objective: String(mission.objText || '').replace(/<[^>]*>/g, ''),
        sub: String(mission.objSub || '').replace(/<[^>]*>/g, ''),
      }
      : null,
    peds,
    vehicles,
    events,
  };
}

/**
 * Wraps the game's event emitter and exposes `window.__gtgpuSample` when the build enables it.
 *
 * Call once, after `game.peds`, `game.missions` and `game.heat` exist.
 *
 * @param {Object} game The boot game object.
 * @returns {boolean} Whether the sampler was installed.
 */
export function installSessionState(game) {
  if (!SESSION_STATE_ENABLED) return false;
  const queue = [];
  const emit = game.events.emit.bind(game.events);
  game.events.emit = (name, ...args) => {
    pushEvent(queue, name, args);
    emit(name, ...args);
  };
  window.__gtgpuSample = () => sampleState(game, queue.splice(0));
  return true;
}
