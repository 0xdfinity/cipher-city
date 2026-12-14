// Story vaults: sealed crates the mission ladder points at, not chain vaults.
//
// The opening heist's crate (VC RAND's, by the GPU dock) and one payday crate per finished
// stage (at HQ) share this class. The crate never mints loot by itself: cracking it emits the
// same 'vaultCrackOpen' event the generic crate world uses, so the existing crack modal owns
// the pad (there is no second pad UI). In demo mode the vault records seeded in
// web3/vaultClient.js supply the codes and the loot; on a real chain with no such vault,
// open() reports false and the mission lets the player slip away instead of soft-locking.
import * as THREE from 'three';
import { makeMarker } from '../entities/npc.js';
import { settings } from '../core/settings.js';

/**
 * Fixed id of the opening story vault. The demo record in web3/vaultClient.js is seeded
 * under this same id: change one and the demo pad stops accepting the hinted code.
 */
export const STORY_VAULT_ID = 9001;
/** The opening vault's identity: the code is the one VC RAND hints in the opening dialogue. */
export const STORY_VAULT = Object.freeze({ id: STORY_VAULT_ID, code: '042', loot: 2500 });
/**
 * The vault id the opening mission actually cracks. Only a deployed contract has the real
 * VC RAND house vault (id from VITE_STORY_VAULT_ID); demo mode always uses the seeded demo
 * record (STORY_VAULT_ID), or the opening would point at an unrelated rival vault.
 * @returns {number}
 */
export const storyVaultId = () =>
  import.meta.env?.VITE_VAULT_ADDRESS
    ? Number(import.meta.env?.VITE_STORY_VAULT_ID) || STORY_VAULT_ID
    : STORY_VAULT_ID;
/**
 * Stage payday vaults, keyed by the stage index advanceStage() lands on (1 = SEED,
 * 2 = SERIES A, 3 = IPO). Codes stay inside one byte (000-255): that is all the contract can
 * hold. The ids are the demo seed ids in web3/vaultClient.js; with a contract configured they
 * are the ids contracts/scripts/seedVaults.ts printed (VITE_PAYDAY_VAULT_IDS, stage order).
 */
const deployed = Boolean(import.meta.env?.VITE_VAULT_ADDRESS);
const seededPaydayIds = String(import.meta.env?.VITE_PAYDAY_VAULT_IDS ?? '')
  .split(',')
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isInteger(value) && value > 0);
/** @param {number} index stage order in the seed script @param {number} demoId the demo record's id */
const paydayId = (index, demoId) => (deployed && seededPaydayIds[index]) || demoId;

export const PAYDAY_VAULTS = Object.freeze({
  1: Object.freeze({ id: paydayId(0, 9002), code: '111', loot: 3000 }),
  2: Object.freeze({ id: paydayId(1, 9003), code: '222', loot: 8000 }),
  3: Object.freeze({ id: paydayId(2, 9004), code: '255', loot: 20000 }),
});
/** How close (horizontal metres) the founder must stand, matching the generic vault crate. */
export const STORY_VAULT_RANGE = 4.2;

/** '0-4-2' for '042': the hint style used by the dialogue and the objective line. */
export function storyCodeHint(code) {
  return String(code).padStart(3, '0').split('').join('-');
}

const CRATE = 1.15;

/**
 * A sealed story crate: dark shell, glowing edge frame, lock plate, ground ring and a marker
 * that only shows while the mission step points at it.
 */
export class StoryVault {
  /**
   * @param {any} game the boot game context (scene, groundY, vaults, events, uiModalOpen)
   * @param {{ x: number, z: number }} spot where the crate stands
   * @param {{ id?: number, color?: number, demoFallback?: boolean }} [options]
   *   demoFallback: treat demo mode as "record present" when the crate world has not listed
   *   the vault. The opening keeps true so its beat can never be skipped; paydays pass false
   *   because slipping away is the safe failure for a bonus.
   */
  constructor(game, spot, { id = STORY_VAULT_ID, color = 0xf2c14e, demoFallback = true } = {}) {
    this.g = game;
    this.id = id;
    this.demoFallback = demoFallback;
    this.group = new THREE.Group();
    const y = typeof game.groundY === 'function' ? (game.groundY(spot.x, spot.z) ?? 0) : 0;
    this.group.position.set(spot.x, y, spot.z);
    this.group.rotation.y = 0.4;

    const shell = new THREE.Mesh(
      new THREE.BoxGeometry(CRATE, CRATE, CRATE),
      new THREE.MeshLambertMaterial({ color: 0x14161c }),
    );
    shell.castShadow = true;
    const frame = new THREE.LineSegments(
      new THREE.EdgesGeometry(shell.geometry),
      new THREE.LineBasicMaterial({ color: new THREE.Color(0x36e6ff).multiplyScalar(1.6) }),
    );
    const lock = new THREE.Mesh(
      new THREE.BoxGeometry(0.34, 0.34, 0.06),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(1.4) }),
    );
    lock.position.set(0, 0.05, CRATE / 2 + 0.03);
    // Ground ring so the crate reads from across the street, not just up close.
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.15, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(1.2), transparent: true, opacity: 0.8, depthWrite: false }),
    );
    ring.position.y = 0.06;
    this.marker = makeMarker(color);
    this.marker.position.y = CRATE + 0.8;
    this.marker.scale.multiplyScalar(1.4);
    this.marker.visible = false;
    this.group.add(shell, frame, lock, ring, this.marker);
    game.scene.add(this.group);
    this.t = 0;
  }

  /** World position of the crate (also the mission's objective target). */
  get pos() {
    return this.group.position;
  }

  /** The seeded chain/demo record for this vault, when the crate world has one. */
  record() {
    const crates = this.g.vaults?.crates;
    if (!crates) return null;
    return crates.find((c) => String(c.vaultId) === String(this.id)) ?? null;
  }

  /** Whether a crackable record exists (the demo seed, or a real vault with the same id). */
  present() {
    if (this.record()) return true;
    return this.demoFallback && this.g.vaultClient?.demo === true;
  }

  /**
   * Is the founder within interaction range of the story crate?
   * @param {{ x: number, z: number } | null} here
   * @param {number} [r]
   * @returns {boolean}
   */
  near(here, r = STORY_VAULT_RANGE) {
    return !!here && Math.hypot(this.pos.x - here.x, this.pos.z - here.z) < r;
  }

  /**
   * Open the shared crack pad on the story vault.
   * @returns {boolean} false when there is no vault record to crack (the mission slips away)
   */
  open() {
    if (!this.present()) return false;
    // The generic crate route (vaultInteract) may already have opened the pad this frame:
    // re-emitting would close and reopen it, wiping the digits the player just entered.
    if (this.g.uiModalOpen) return true;
    this.g.events?.emit('vaultCrackOpen', { vaultId: this.id });
    return true;
  }

  /**
   * Marker bob/spin. Occlusion stays with the mission code, which already owns the net and
   * camera plumbing for every other marker.
   * @param {number} dt
   */
  update(dt) {
    this.t += dt;
    if (settings.reducedMotion) return;
    this.marker.position.y = CRATE + 0.8 + Math.sin(this.t * 3) * 0.07;
    this.marker.rotation.y += dt * 2;
  }
}
