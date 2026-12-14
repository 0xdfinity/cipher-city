// The interact key has exactly one owner per frame.
//
// Every system that wants the key publishes a candidate - { kind, dist, prompt } - and the
// nearest one in reach wins; the rest stay silent. The arbiter runs at the top of the frame,
// before any system acts, so a modal opened by the winner can never swallow another system's
// press in the same frame (the bug that made every F at the GPU dock open the vault pad).
//
// Systems publish through their own verb() accessor, so each one keeps its own range, prompt
// text and gating. The arbiter only picks, paints the winner's prompt and dispatches the
// non-mission verbs; missions fires its own verb from its update, gated on the same decision.
import { settings } from '../core/settings.js';
import { input } from '../core/input.js';

/** Tie-break order when two candidates are exactly as close. Mission verbs win over props. */
const PRIORITY = ['mission', 'vault', 'ride', 'car'];

/**
 * @typedef {Object} VerbCandidate
 * @property {string} kind Which system wants the key ('mission' | 'vault' | 'ride' | 'car').
 * @property {number} dist Horizontal metres from the player to the thing that wants the key.
 * @property {string} prompt HUD prompt HTML, already carrying the bound key label.
 */

/** @param {string} kind @returns {number} */
function rank(kind) {
  const i = PRIORITY.indexOf(kind);
  return i === -1 ? PRIORITY.length : i;
}

/**
 * The candidate that owns the interact key this frame: the nearest one, ties broken by
 * PRIORITY. Candidates without a finite distance are ignored, so a system that has nothing in
 * reach can publish null (or nothing at all).
 * @param {Array<VerbCandidate | null | undefined>} candidates
 * @returns {VerbCandidate | null}
 */
export function pickVerb(candidates) {
  let best = null;
  for (const c of candidates) {
    if (!c || !Number.isFinite(c.dist)) continue;
    if (!best || c.dist < best.dist || (c.dist === best.dist && rank(c.kind) < rank(best.kind))) best = c;
  }
  return best;
}

/**
 * Install the interact arbiter on a game context. Call frame() at the top of every frame,
 * before any system reads the key.
 * @param {any} game The boot game context (player, ride, missions, vaults, hud, founder).
 * @returns {{ frame: () => void }}
 */
export function installInteract(game) {
  /** Every system that wants the key right now, in no particular order. */
  function collect() {
    const g = game;
    // Nothing competes while a dialogue, a modal, a ride or a car owns the player.
    if (g.mode !== 'foot' || g.player?.car || g.player?.entering || g.ride?.item || g.ride?.approach) return [];
    if (g.founder?.reacting) return [];
    const out = [];
    const mission = g.missions?.verb;
    if (mission) out.push(mission);
    const vault = g.vaults?.verb?.();
    if (vault) out.push(vault);
    const ride = g.ride?.verb?.();
    if (ride) out.push(ride);
    const car = g.player?.verb?.();
    if (car) out.push(car);
    return out;
  }

  function frame() {
    const g = game;
    // The intro owns the keyboard: no verbs, no prompts, and a clean slate for the systems below.
    const live = !g.intro?.active;
    // One read of the key per frame: every system acts on this same decision.
    g.verbPressed = live && (settings.actionHit('interact') || input.hit('Enter'));
    const verb = (g.verb = live ? pickVerb(collect()) : null);
    if (verb && !g.uiModalOpen) g.hud?.prompt(verb.prompt);
    if (!verb || !g.verbPressed) return;
    if (verb.kind === 'vault') g.events?.emit('vaultInteract', verb.hit);
    else if (verb.kind === 'ride') g.ride.start(verb.item);
    else if (verb.kind === 'car') g.player.beginEnter(verb.car);
  }

  return { frame };
}
