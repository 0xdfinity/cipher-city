// Cipher City vault world: on-chain vaults as cipher crates in the street.
//
// The chain is the only authority on which vaults exist and where they stand. This module
// mirrors listVaults() into a single InstancedMesh (one draw call for every crate), snaps each
// vault position onto the sidewalk band so a crate never blocks a carriageway, and publishes the
// crate in reach as an interact candidate (verb()) for the arbiter in systems/interact.js:
//
//   emits  vaultCrackOpen   { vaultId }                                on vaultInteract near a rival crate
//   emits  vaultHideOpen    { vaultId }                                on vaultInteract near your own crate
//   listens vaultInteract   { vaultId? }                               the arbiter picked this crate
//   listens vaultRefresh                                              after a hide/crack/bust reset
//
// A vault this player already emptied (systems/vaultLedger.js) is not mirrored at all: it is
// empty on chain, so the pad must never reopen on it.
//
// It never opens a UI by itself and never paints a prompt: the UI modules own the modals, the
// arbiter owns the prompt and the key, this module only routes.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { toonMat } from '../core/toon.js';
import { settings, keyLabel } from '../core/settings.js';
import { hash01 } from '../utils/math.js';
import { ZONE } from '../world/band.js';
import { wallet } from '../web3/wallet.js';
import { initVaultClient, listVaults, getMyVault } from '../web3/vaultClient.js';

/** Cross-module event names, so the UI modules and the parent wire the same strings. */
export const VAULT_EVENTS = Object.freeze({
  interact: 'vaultInteract',
  crackOpen: 'vaultCrackOpen',
  hideOpen: 'vaultHideOpen',
  refresh: 'vaultRefresh',
});

/** How close (horizontal metres) a player must stand for a prompt or an interaction. */
export const VAULT_INTERACT_RANGE = 5.5;

const CRATE_SIZE = 1.2;
const EDGE_THICK = 0.05;
const EDGE_OTHER = 0x36e6ff; // cyan: a rival's sealed vault
const EDGE_OWN = 0xffc94d; // gold: your own vault, the one you stash into

/**
 * One crate in the world, mirrored from a VaultInfo.
 * @typedef {Object} VaultCrate
 * @property {bigint} vaultId
 * @property {string} owner
 * @property {number} district
 * @property {number} x
 * @property {number} z
 * @property {number} y Ground height under the crate.
 * @property {number} yaw Deterministic per vault id.
 * @property {'own' | 'other'} kind
 */

/**
 * Nearest-crate answer.
 * @typedef {Object} VaultHit
 * @property {bigint} vaultId
 * @property {'own' | 'other'} kind
 * @property {string} owner
 * @property {number} x
 * @property {number} z
 * @property {number} dist Horizontal metres from the queried point.
 */

/**
 * What installVaultWorld() hands back.
 * @typedef {Object} VaultWorld
 * @property {() => Promise<void>} refresh Re-read listVaults() and rebuild the crates.
 * @property {(pos: { x: number, z: number }) => VaultHit | null} nearest Nearest crate to a point.
 * @property {() => ({ kind: 'vault', dist: number, prompt: string, hit: VaultHit } | null)} verb Interact candidate for the crate in reach.
 * @property {VaultCrate[]} crates Live crate list; contents mirror the last listVaults().
 * @property {() => void} dispose Stop probing, drop the crates and their GPU resources.
 */

// ---------------------------------------------------------------------------------------------
// Crate geometry and material
// ---------------------------------------------------------------------------------------------

const _paint = new THREE.Color();

/**
 * Bake one flat colour into a geometry's `color` attribute. The toon material multiplies this
 * by the per-instance colour, so the shell tints dark and the edge frame takes the full hue.
 * @param {THREE.BufferGeometry} geo
 * @param {number} hex
 * @returns {THREE.BufferGeometry} the same geometry
 */
function paint(geo, hex) {
  _paint.setHex(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = _paint.r;
    arr[i * 3 + 1] = _paint.g;
    arr[i * 3 + 2] = _paint.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

/**
 * One merged crate: a dark metal shell, a bright edge frame, a lock plate and keypad on the
 * front, a carry handle on top. Built once and shared by every instance; the edge frame is
 * white here so the per-crate instance colour decides cyan (rival) or gold (own).
 * @returns {THREE.BufferGeometry}
 */
function crateGeometry() {
  const h = CRATE_SIZE / 2;
  const t = EDGE_THICK;
  const parts = [paint(new THREE.BoxGeometry(CRATE_SIZE - t, CRATE_SIZE - t, CRATE_SIZE - t), 0x14161c)];
  const bar = (w, hh, d, x, y, z) => {
    const g = new THREE.BoxGeometry(w, hh, d);
    g.translate(x, y, z);
    parts.push(paint(g, 0xffffff));
  };
  // 12 edge bars, proud of the shell so the glow reads from every angle
  for (const y of [-h, h]) for (const z of [-h, h]) bar(CRATE_SIZE + t, t, t, 0, y, z);
  for (const y of [-h, h]) for (const x of [-h, h]) bar(t, t, CRATE_SIZE + t, x, y, 0);
  for (const x of [-h, h]) for (const z of [-h, h]) bar(t, CRATE_SIZE + t, t, x, 0, z);
  // front lock: plate, glowing ring, dark centre, three keypad studs
  parts.push(paint(new THREE.BoxGeometry(0.44, 0.44, 0.05).translate(0, 0.02, h + 0.01), 0x3a4152));
  parts.push(paint(new THREE.BoxGeometry(0.26, 0.26, 0.045).translate(0, 0.02, h + 0.045), 0xffffff));
  parts.push(paint(new THREE.BoxGeometry(0.14, 0.14, 0.05).translate(0, 0.02, h + 0.06), 0x0a0b0e));
  for (let i = 0; i < 3; i++) {
    parts.push(paint(new THREE.BoxGeometry(0.055, 0.055, 0.03).translate(-0.09 + i * 0.09, -0.19, h + 0.035), 0xffffff));
  }
  parts.push(paint(new THREE.BoxGeometry(0.42, 0.07, 0.14).translate(0, h + 0.02, 0), 0x6a7386));
  const geo = mergeGeometries(parts, false);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Toon material for the crates. The bespoke emissive hook squares the interpolated vertex
 * colour (already multiplied by the instance colour): the white edge frame glows in its
 * crate's hue while the near-black shell stays dark metal.
 * @returns {THREE.MeshLambertMaterial}
 */
function crateMaterial() {
  return toonMat(
    { vertexColors: true, color: 0xffffff },
    {
      key: 'vaultCrate',
      hooks: {
        emissive: 'totalEmissiveRadiance += vColor.rgb * vColor.rgb * 1.8;',
      },
    },
  );
}

// ---------------------------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------------------------

/**
 * A stable pseudo-random yaw for a vault, so a crate keeps its face across refreshes.
 * @param {bigint | number | string} vaultId
 * @returns {number} radians
 */
function vaultYaw(vaultId) {
  let seed;
  try {
    seed = Number(BigInt(vaultId) % 100003n);
  } catch {
    seed = String(vaultId).length * 31;
  }
  return hash01(seed * 13.7 + 4.2) * Math.PI * 2;
}

/**
 * Snap a chain position onto walkable ground: if it lands on a carriageway (or inside a
 * building) it moves out to the sidewalk band of the nearest street, preferring the side it
 * already fell on and the clear walking line. Off-street positions (plazas, parks) are kept.
 * @param {any} net RoadNet
 * @param {number} x
 * @param {number} z
 * @returns {{ x: number, z: number, edge: any | null }}
 */
function snapToWalkable(net, x, z) {
  if (!net || typeof net.nearestEdge !== 'function' || !Number.isFinite(x) || !Number.isFinite(z)) {
    return { x: Number.isFinite(x) ? x : 0, z: Number.isFinite(z) ? z : 0, edge: null };
  }
  const edge = net.nearestEdge(x, z, 40);
  if (!edge) return { x, z, edge: null };
  const half = edge.e.half;
  const lat = edge.lat ?? 0;
  const onRoad = Math.abs(lat) <= half + 0.4;
  const blocked = net.insideBuilding(x, z, 0.3);
  if (!onRoad && !blocked) return { x, z, edge };
  const side = lat >= 0 ? 1 : -1;
  const rx = -edge.dz;
  const rz = edge.dx; // right of the edge's from -> to direction
  for (const off of [ZONE.walk, ZONE.frontage, ZONE.furniture, ZONE.kerb]) {
    for (const sd of [side, -side]) {
      const sx = edge.qx + rx * (half + off) * sd;
      const sz = edge.qz + rz * (half + off) * sd;
      if (!net.insideBuilding(sx, sz, 0.15)) return { x: sx, z: sz, edge };
    }
  }
  return { x: edge.qx + rx * (half + ZONE.walk) * side, z: edge.qz + rz * (half + ZONE.walk) * side, edge };
}

/**
 * Ground height for a crate, tolerating a physics world that has not stepped yet: falls back
 * to the street sample's height, then to 0.
 * @param {any} game
 * @param {number} x
 * @param {number} z
 * @param {any | null} edge
 * @returns {number}
 */
function groundAt(game, x, z, edge) {
  let y = null;
  try {
    y = game.groundY ? game.groundY(x, z) : null;
  } catch {
    // no physics yet: the street height is close enough
  }
  if (!Number.isFinite(y) && edge) y = game.net.sample(edge.e, edge.s, {}).y;
  return Number.isFinite(y) ? y : 0;
}

// ---------------------------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------------------------

/** Previous install on this page, disposed when a new one takes over (hot reload / rejoin). */
let active = null;

/**
 * Install the vault world on a game context. Resolves once the first vault list is in the
 * world; later updates come from the `vaultRefresh` event.
 * @param {any} game The boot game context (net, scene, groundY, founder, events, pause).
 * @returns {Promise<VaultWorld>}
 */
export async function installVaultWorld(game) {
  if (active) active.dispose();
  const events = game.events;
  const group = new THREE.Group();
  group.name = 'vaultCrates';
  game.scene.add(group);

  const geometry = crateGeometry();
  const material = crateMaterial();
  /** @type {VaultCrate[]} */
  const crates = [];
  /** @type {THREE.InstancedMesh | null} */
  let mesh = null;
  let disposed = false;
  /** @type {Promise<void> | null} */
  let inFlight = null;
  let queued = false;

  /**
   * Nearest crate to a point, by horizontal distance (the player walks on the sidewalk the
   * crate stands on; vertical offsets are kerb-sized and must not gate the prompt).
   * @param {{ x: number, z: number }} pos
   * @returns {VaultHit | null}
   */
  function nearest(pos) {
    if (!pos) return null;
    let best = null;
    let bd = Infinity;
    for (const c of crates) {
      const d = Math.hypot(c.x - pos.x, c.z - pos.z);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    if (!best) return null;
    return { vaultId: best.vaultId, kind: best.kind, owner: best.owner, x: best.x, z: best.z, dist: bd };
  }

  /**
   * The interact candidate for the crate in reach, or null. The arbiter (systems/interact.js)
   * ranks it against mission verbs, car doors and parked bikes, and dispatches the winner by
   * emitting vaultInteract with the hit.
   * @returns {{ kind: 'vault', dist: number, prompt: string, hit: VaultHit } | null}
   */
  function verb() {
    const hit = nearest(game.founder?.cur);
    if (!hit || hit.dist > VAULT_INTERACT_RANGE) return null;
    const key = keyLabel(settings.actionCode('interact'));
    return { kind: 'vault', dist: hit.dist, prompt: `${hit.kind === 'own' ? 'YOUR VAULT' : 'INSPECT VAULT'} <b>${key}</b>`, hit };
  }

  /** Rebuild the single InstancedMesh from the current crate list. */
  function buildMesh() {
    if (mesh) {
      group.remove(mesh);
      mesh.dispose();
      mesh = null;
    }
    if (!crates.length) return;
    mesh = new THREE.InstancedMesh(geometry, material, crates.length);
    mesh.name = 'cipherCrates';
    mesh.frustumCulled = false; // instance transforms are not in the geometry bounds
    mesh.receiveShadow = true;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const p = new THREE.Vector3();
    const s = new THREE.Vector3(1, 1, 1);
    const col = new THREE.Color();
    crates.forEach((c, i) => {
      p.set(c.x, c.y + CRATE_SIZE / 2, c.z);
      q.setFromAxisAngle(up, c.yaw);
      m.compose(p, q, s);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, col.setHex(c.kind === 'own' ? EDGE_OWN : EDGE_OTHER));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }

  /**
   * Replace the crate list in place (the returned array stays valid) and rebuild the mesh.
   * @param {Array<{ vaultId: bigint, owner: string, district: number, x: number, z: number, exists?: boolean }>} vaults
   * @param {bigint | null} ownId
   */
  function rebuild(vaults, ownId) {
    const me = wallet?.account ? String(wallet.account).toLowerCase() : null;
    const looted = game.vaultLedger ?? null;
    /** @type {VaultCrate[]} */
    const next = [];
    for (const v of vaults) {
      if (!v || v.exists === false) continue;
      if (looted?.has(v.vaultId)) continue;
      const spot = snapToWalkable(game.net, Number(v.x), Number(v.z));
      const owner = String(v.owner ?? '');
      const own = (ownId !== null && ownId !== undefined && String(v.vaultId) === String(ownId)) || (!!me && owner.toLowerCase() === me);
      next.push({
        vaultId: v.vaultId,
        owner,
        district: Number(v.district) || 0,
        x: spot.x,
        z: spot.z,
        y: groundAt(game, spot.x, spot.z, spot.edge),
        yaw: vaultYaw(v.vaultId),
        kind: own ? 'own' : 'other',
      });
    }
    crates.length = 0;
    crates.push(...next);
    buildMesh();
  }

  /** Read the chain mirror and rebuild. Never rejects: a failed read keeps the last crates. */
  async function fetchVaults() {
    let res = await listVaults();
    if (!res.ok) {
      // The parent wires the client before this system; retry once after an init so a boot-order
      // slip leaves the world empty instead of permanently empty.
      const init = await initVaultClient();
      if (init.ok) res = await listVaults();
    }
    if (!res.ok) {
      console.warn(`[vaults] listVaults failed: ${res.error}`);
      return;
    }
    const mine = await getMyVault();
    if (disposed) return;
    rebuild(res.data, mine.ok && mine.data ? mine.data.vaultId : null);
  }

  /**
   * Re-read the vault list. Calls coalesce: one read runs at a time and a request that arrives
   * while it runs queues exactly one follow-up, so a burst of vaultRefresh events costs two
   * reads at most.
   * @returns {Promise<void>}
   */
  function refresh() {
    if (disposed) return Promise.resolve();
    if (inFlight) {
      queued = true;
      return inFlight;
    }
    const run = () =>
      fetchVaults()
        .catch((err) => console.warn('[vaults] refresh failed', err))
        .finally(() => {
          inFlight = null;
          if (queued) {
            queued = false;
            refresh();
          }
        });
    inFlight = run();
    return inFlight;
  }

  /**
   * Route an interaction to the right UI event. A vaultId in the payload is honoured when it
   * names a known crate (as an object property or as the payload itself), otherwise the crate
   * nearest the player is used; nothing is emitted when the player is out of range.
   * @param {{ vaultId?: bigint | number | string } | bigint | number | string | undefined} payload
   */
  function onInteract(payload) {
    if (disposed) return;
    const pos = game.founder?.cur;
    if (!pos) return;
    let hit = null;
    const wanted = payload && typeof payload === 'object' ? payload.vaultId : payload;
    if (wanted !== undefined && wanted !== null) {
      const crate = crates.find((c) => String(c.vaultId) === String(wanted));
      if (crate) hit = { ...crate, dist: Math.hypot(crate.x - pos.x, crate.z - pos.z) };
    }
    if (!hit) hit = nearest(pos);
    if (!hit || hit.dist > VAULT_INTERACT_RANGE) return;
    events?.emit?.(hit.kind === 'own' ? VAULT_EVENTS.hideOpen : VAULT_EVENTS.crackOpen, { vaultId: hit.vaultId });
  }

  function onRefresh() {
    refresh();
  }

  /** @type {VaultWorld} */
  const api = {
    refresh,
    nearest,
    verb,
    crates,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (mesh) {
        group.remove(mesh);
        mesh.dispose();
        mesh = null;
      }
      group.removeFromParent();
      geometry.dispose();
      material.dispose();
      if (active === api) active = null;
    },
  };

  if (events?.on) {
    events.on(VAULT_EVENTS.interact, onInteract);
    events.on(VAULT_EVENTS.refresh, onRefresh);
    // A cracked vault is emptied on chain: the ledger (systems/vaultLedger.js) records it and the
    // crate leaves the world right now.
    events.on('vaultCracked', (payload) => {
      const id = String(payload?.vaultId ?? '');
      if (!id) return;
      const i = crates.findIndex((c) => String(c.vaultId) === id);
      if (i >= 0) { crates.splice(i, 1); buildMesh(); }
    });
  }
  active = api;
  await refresh();
  return api;
}
