// Street-over-street grade separations in streets.json (pure: no three.js, no physics).
//
// OSM tags a few ordinary streets as a bridge over another street. RoadNet used to drop every bridge edge, so the
// street over the top became two dead ends and the city mesh, which strips elevated decks, left a pit where the
// bridge had been (Harrison Street over Beale Street: a V of bare terrain 13 m -> 5 m -> 17 m deep between the two
// ends). Such a bridge is kept as a real, drivable deck instead: RoadNet routes over it (no junction with the street
// beneath), city.js builds the deck (world/bridgeDeck.js) and the street beneath stays an underpass.
//
// A qualifying bridge is a drivable-class street edge tagged bridge / layer > 0 (never motorway or motorway_link:
// the freeway decks stay as they are; never a tunnel) whose two ends join the drivable surface network, whose grade
// RoadNet would accept, and which passes at least MIN_CLEARANCE over a drivable surface street it crosses.
import { DRIVABLE, MAX_GRADE, drivableEdge } from './roadnet.js';
import { cellHash } from '../utils/math.js';

/** Least height (m) of the bridge's street data over the street it crosses: a bus (~3.5 m) plus a deck (~1.2 m). */
export const MIN_CLEARANCE = 5;
const CELL = 40;

const isElevatedTag = (e) => e.bridge === true || e.bridge === 'movable' || e.layer === true || Number(e.layer) > 0;

// xz closest points of segments a-b and c-d: { d, u, v } with u along a-b and v along c-d (0..1).
function closestXZ(a, b, c, d) {
  const rx = b[0] - a[0], rz = b[2] - a[2], sx = d[0] - c[0], sz = d[2] - c[2];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) > 1e-9) {
    const qx = c[0] - a[0], qz = c[2] - a[2];
    const u = (qx * sz - qz * sx) / den, v = (qx * rz - qz * rx) / den;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) return { d: 0, u, v };
  }
  const proj = (p, o, ex, ez) => {
    const l2 = ex * ex + ez * ez || 1e-12;
    return Math.max(0, Math.min(1, ((p[0] - o[0]) * ex + (p[2] - o[2]) * ez) / l2));
  };
  let best = null;
  const take = (u, v) => {
    const px = a[0] + rx * u, pz = a[2] + rz * u, qx = c[0] + sx * v, qz = c[2] + sz * v;
    const dd = Math.hypot(px - qx, pz - qz);
    if (!best || dd < best.d) best = { d: dd, u, v };
  };
  take(0, proj(a, c, sx, sz));
  take(1, proj(b, c, sx, sz));
  take(proj(c, a, rx, rz), 0);
  take(proj(d, a, rx, rz), 1);
  return best;
}

/**
 * Finds the street bridges to keep as drivable decks. Reads `streets` only (the flag set by markDrivableBridges is
 * ignored, so the result is the same before and after marking).
 *
 * Args:
 *   streets: parsed streets.json ({ edges: [{ class, from, to, polyline: [[x, y, z]...], width_m, ... }] }).
 *
 * Returns:
 *   [{ edge, crossings: [{ lower, x, z, upperY, lowerY, clearance }] }], one entry per bridge edge, in edge order.
 */
export function findStreetOverpasses(streets) {
  const edges = streets.edges || [];
  // RoadNet's drivable surface streets, as they stand without any bridge kept
  const surface = edges.filter((e) => drivableEdge(e) && !e.tunnel && !e.layer && !e.bridge && e.polyline && e.polyline.length >= 2);
  const atNode = new Set();
  for (const e of surface) { atNode.add(e.from); atNode.add(e.to); }
  const grid = new Map();
  for (const e of surface) {
    const half = (e.width_m || 8) / 2;
    for (let i = 1; i < e.polyline.length; i++) {
      const a = e.polyline[i - 1], b = e.polyline[i], seg = { e, a, b, half };
      for (let ix = Math.floor((Math.min(a[0], b[0]) - half) / CELL); ix <= Math.floor((Math.max(a[0], b[0]) + half) / CELL); ix++)
        for (let iz = Math.floor((Math.min(a[2], b[2]) - half) / CELL); iz <= Math.floor((Math.max(a[2], b[2]) + half) / CELL); iz++) {
          const k = cellHash(ix, iz);
          let l = grid.get(k);
          if (!l) grid.set(k, (l = []));
          l.push(seg);
        }
    }
  }
  const out = [];
  for (const u of edges) {
    if (!DRIVABLE.has(u.class) || !isElevatedTag(u) || u.tunnel || u.access === false || u.access === 'private') continue;
    const P = u.polyline;
    if (!P || P.length < 2 || !atNode.has(u.from) || !atNode.has(u.to)) continue;
    // RoadNet would drop a bridge steeper than MAX_GRADE anywhere along it, so don't keep one
    const steep = P.some((p, i) => i > 0 && Math.abs(p[1] - P[i - 1][1]) > Math.hypot(p[0] - P[i - 1][0], p[2] - P[i - 1][2]) * MAX_GRADE);
    if (steep) continue;
    const halfU = (u.width_m || 8) / 2;
    const best = new Map(); // lower edge -> its crossing with the least clearance
    for (let i = 1; i < P.length; i++) {
      // search reach: this bridge's half width + the 2 m margin + 12 m headroom for the half width of a street
      // beneath (the exact halfU + s.half + 2 test below decides)
      const a = P[i - 1], b = P[i], reach = halfU + 2 + 12;
      const seen = new Set();
      for (let ix = Math.floor((Math.min(a[0], b[0]) - reach) / CELL); ix <= Math.floor((Math.max(a[0], b[0]) + reach) / CELL); ix++)
        for (let iz = Math.floor((Math.min(a[2], b[2]) - reach) / CELL); iz <= Math.floor((Math.max(a[2], b[2]) + reach) / CELL); iz++) {
          for (const s of grid.get(cellHash(ix, iz)) || []) {
            if (seen.has(s)) continue;
            seen.add(s);
            const l = s.e;
            if (l.from === u.from || l.from === u.to || l.to === u.from || l.to === u.to) continue; // joins it: not under it
            const c = closestXZ(a, b, s.a, s.b);
            if (c.d > halfU + s.half + 2) continue;
            const upperY = a[1] + (b[1] - a[1]) * c.u, lowerY = s.a[1] + (s.b[1] - s.a[1]) * c.v;
            const clearance = upperY - lowerY;
            if (clearance < MIN_CLEARANCE) continue;
            const prev = best.get(l);
            if (!prev || clearance < prev.clearance) best.set(l, { lower: l, x: a[0] + (b[0] - a[0]) * c.u, z: a[2] + (b[2] - a[2]) * c.u, upperY, lowerY, clearance });
          }
        }
    }
    if (best.size) out.push({ edge: u, crossings: [...best.values()] });
  }
  return out;
}

/**
 * Marks every bridge findStreetOverpasses finds with `drivableBridge = true`, in place, so every consumer of the one
 * shared streets.json object (city.js, RoadNet, props, the district index) sees the same edges. Idempotent: a
 * second call finds and marks the same edges and changes nothing.
 *
 * Returns { bridges, crossings, examples, found }: counts and examples like "Harrison Street over Beale Street
 * (10.0 m)" for the boot log, and `found` (findStreetOverpasses' result) for city.js to build the decks from.
 */
export function markDrivableBridges(streets) {
  const found = findStreetOverpasses(streets);
  const examples = [];
  let crossings = 0;
  for (const { edge, crossings: cs } of found) {
    edge.drivableBridge = true;
    crossings += cs.length;
    for (const c of cs) examples.push(`${edge.name || 'unnamed'} over ${c.lower.name || 'unnamed'} (${c.clearance.toFixed(1)} m)`);
  }
  return { bridges: found.length, crossings, examples, found };
}
