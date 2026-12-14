// The street band (pure: no three.js, no physics, so tools/check and tools/band-audit.mjs can rebuild it in Node).
// One layout for everything that lines a street, derived from the RoadNet carriageway (half-width, lane poses,
// rowClearance) and the WALK_W sidewalk band beyond it. Lane paint, the kerb, street furniture, walk lines and
// spawn / mission spots all take their offsets from here instead of each keeping its own `half + N`.
import { WALK_W } from './dims.js';

/** Two sidewalk bands need this much room: a median narrower than this has no sidewalk in it. */
export const MEDIAN_MIN = 2 * WALK_W;

/**
 * The widest median searched for between the two one-way halves of one divided street (dividedPair). Measured on the
 * map: the widest same-name opposed pair is 32.3 m (The Embarcadero by Mission St); no same-name abreast pair of any
 * kind lies between 32.3 m and 150 m apart, so this bounds the search, it does not pick which streets qualify.
 */
export const MEDIAN_MAX = 40;

/**
 * Two same-name edges abreast with MEDIAN_MIN or more between their carriageway edges are still ONE divided street
 * (G4: The Embarcadero's 7-32 m median, King St's 12-19 m) when the data says so:
 *   - both one-way, travelling in opposite directions (`dot` of the travel directions < -0.9). 4th St's one-way ways
 *     8 m apart by the freeway ramps run the SAME way: a fork, not a median. A cross street sharing a name is never
 *     anti-parallel (nor abreast).
 *   - the other half on the driver's LEFT (`side` -1, right-hand traffic): the median of a divided road. Opposed
 *     one-ways with each other on their right would be two streets back to back across a block.
 *   - different OSM ways: South Park is ONE way (8916553) looping round the oval park, its two sides 24-25 m apart,
 *     opposed and each on the other's left; that middle is a park, and its sidewalks stay.
 *   - no building footprint in the strip between the kerb lines (k -> l, three points across it).
 * A same-name U-shaped nose (corners.js: parallel end directions at a node) is unaffected: the halves meeting there are
 * such a pair, and corners.js still drops the corner kerb between them. A through continuation (G1) runs end to end,
 * never abreast, so it is never a pair here.
 */
function dividedPair(net, a, b, side, dot, kx, kz, lx, lz) {
  if (!a.oneway || !b.oneway || dot > -0.9 || side !== -1) return false;
  if (a.osm != null && a.osm === b.osm) return false;
  for (const u of [0.25, 0.5, 0.75]) if (net.insideBuilding(kx + (lx - kx) * u, kz + (lz - kz) * u)) return false;
  return true;
}

/**
 * Depths into the sidewalk band, metres out from the carriageway edge (the kerb line, rowClearance 0):
 *   edgeLine   the white edge line, on the carriageway just inside the kerb
 *   kerb       at the kerb line: signal poles at junction corners
 *   furniture  the kerbside furniture zone: lamps, meters, hydrants, signals, street trees, news boxes, racks, scooters
 *   wide       deep furniture whose back still sits in the furniture zone (bus shelters, food carts)
 *   walk       the clear walking line people use (kerbside walk lines, the player's spawn, people set down)
 *   frontage   the strip along the back of the slab: benches, planters, trash cans, things left against shop fronts
 */
export const ZONE = { edgeLine: -0.35, kerb: 0.6, furniture: 0.8, wide: 1.4, walk: 1.9, frontage: WALK_W - 0.55 };

/**
 * Lateral distance across one street (edge half-width) from a point `depth` beyond its kerb on one side to `depth2`
 * beyond the kerb on the other: carriageway + both band depths, for a spot on the far sidewalk seen from the near one.
 */
export const acrossStreet = (half, depth, depth2) => 2 * half + depth + depth2;

/**
 * Lane paint for one street, as offsets to the right of its from -> to direction: the centre double yellow on a
 * two-way street and a white dashed divider halfway between every pair of neighbouring lanes, at the lane centres
 * RoadNet.lanePose drives (laneOffset), so no divider is painted where traffic runs (the old paint used its own
 * 3.3 m lane width against laneOffset's 3.0 m one and its kerbside clamp: 243 dividers lay under the cars).
 */
export function laneLines(net, e) {
  const out = [];
  if (!e.oneway) {
    out.push({ off: -0.12, w: 0.11, yellow: true, dash: false, kind: 'centre' }, { off: 0.12, w: 0.11, yellow: true, dash: false, kind: 'centre' });
    const per = net.lanesFor(e, 1);
    for (let k = 0; k < per - 1; k++) {
      const m = (net.laneOffset(e, 1, k) + net.laneOffset(e, 1, k + 1)) / 2;
      out.push({ off: m, w: 0.12, dash: true, kind: 'lane' }, { off: -m, w: 0.12, dash: true, kind: 'lane' });
    }
  } else {
    for (let k = 0; k < e.lanes - 1; k++) {
      const a = net.laneOffset(e, 1, k), b = net.laneOffset(e, 1, k + 1);
      if (b - a > 0.5) out.push({ off: (a + b) / 2, w: 0.12, dash: true, kind: 'lane' });
    }
  }
  return out;
}

/**
 * Divided-road detection, from the RoadNet edges themselves (no OSM divider tag in the data): two edges of the same
 * street that run abreast with less than MEDIAN_MIN between their carriageway edges are one corridor - the halves of a
 * dual carriageway (Drumm, 4th, 3rd, Market, Mission, Washington...), or a fork where one street splits in two. So are
 * two up to MEDIAN_MAX apart that dividedPair finds to be the opposed one-way halves of one divided street (The
 * Embarcadero, King St). Not two streets: no sidewalk or edge line in the strip between them.
 * Returns a Map edge id -> { 1: intervals, -1: intervals } of `s` along the edge (the side facing the partner), where
 * the carriageway edge faces the other half across the median. Callers keep sidewalks and the white edge line on the
 * OUTSIDE only there, and fill the median with asphalt (medianStrips).
 */
export function dualInner(net) {
  if (net._dualInner) return net._dualInner;
  const byName = new Map();
  // (unnamed ways are not one street because they share no name: freeway ramps beside each other kept their own
  // sidewalk ends, and a corner by the Bay Bridge approach (node 293625602) went when one ramp's end read as a median)
  for (const e of net.edges) if (e.len >= 8 && e.name) {
    if (!byName.has(e.name)) byName.set(e.name, []);
    byName.get(e.name).push(e);
  }
  const out = new Map();
  const last = new Map(); // edge id -> the previous accepted sample, for the median strip between them
  const quads = [];
  // intervals [s0, s1, wide]: wide where the median is MEDIAN_MIN or more across (a dividedPair)
  const add = (e, side, s0, s1, wide) => {
    let m = out.get(e.id); if (!m) { m = { 1: [], [-1]: [] }; out.set(e.id, m); }
    const list = m[side], last = list[list.length - 1];
    if (last && Math.abs(last[1] - s0) < 1e-6 && last[2] === wide) last[1] = s1; else list.push([s0, s1, wide]);
  };
  const tmp = [];
  for (const [name, list] of byName) {
    if (list.length < 2) continue;
    for (const a of list) {
      // every 4 m from s = 2, plus the two ends (fill only: the median asphalt runs on to the node, where the slab and
      // corner rules already take over, instead of stopping up to 2-6 m short and leaving a hex wedge at the nose)
      const ss = [0.05];
      for (let s = 2; s <= a.len - 2; s += 4) ss.push(s);
      ss.push(a.len - 0.05);
      for (const s of ss) {
        const end = s === ss[0] || s === ss[ss.length - 1];
        const p = net.sample(a, s, {});
        // the nearest point abreast on another edge of the same name (same-segment normal, not round a bend)
        let best = null;
        for (const g of net.grid.query(p.x, p.z, MEDIAN_MAX + a.half + 10, tmp)) {
          const b = g.e;
          if (b === a || b.name !== name) continue;
          const dx = g.bx - g.ax, dz = g.bz - g.az, l2 = dx * dx + dz * dz || 1;
          // up to 2.5 m past a segment's end too, onto its end point: where the other half's polyline bends outward
          // (or passes from one OSM way to the next) the foot point of a sample falls between two segments, and that
          // left one 4 m sidewalk piece standing alone in the median (Embarcadero s 130 of way 283512618, King St)
          const tRaw = ((p.x - g.ax) * dx + (p.z - g.az) * dz) / l2, slack = 2.5 / Math.sqrt(l2);
          if (tRaw < -slack || tRaw > 1 + slack) continue;
          const t = Math.max(0, Math.min(1, tRaw));
          const qx = g.ax + dx * t, qz = g.az + dz * t, d = Math.hypot(qx - p.x, qz - p.z);
          const ux = dx / Math.sqrt(l2), uz = dz / Math.sqrt(l2);
          if (Math.abs((p.dx * (qx - p.x) + p.dz * (qz - p.z)) / (d || 1)) > 0.3) continue; // not abreast
          const gap = d - a.half - b.half;
          if ((best && d >= best.d) || gap > MEDIAN_MAX) continue;
          if (gap >= MEDIAN_MIN) { // room for a median: only the two halves of one divided street
            const sd = Math.sign((qx - p.x) * -p.dz + (qz - p.z) * p.dx) || 1;
            const kx = p.x - p.dz * sd * a.half, kz = p.z + p.dx * sd * a.half; // a's kerb line, facing b
            const lx = qx + ((p.x - qx) / d) * b.half, lz = qz + ((p.z - qz) / d) * b.half; // b's kerb line, facing a
            if (!dividedPair(net, a, b, sd, p.dx * ux + p.dz * uz, kx, kz, lx, lz)) continue;
          }
          // the street's own Y under the partner's foot point (streets.json polyline), for the median fill
          best = { d, qx, qz, qy: b.pts[g.i].y + (b.pts[g.i + 1].y - b.pts[g.i].y) * t, gap, b, ux, uz };
        }
        if (!best) continue;
        const side = Math.sign((best.qx - p.x) * -p.dz + (best.qz - p.z) * p.dx) || 1; // partner on a's right (+1) or left
        if (!end) add(a, side, s, Math.min(a.len, s + 4), best.gap >= MEDIAN_MIN); // the other half marks its own side
        // the strip between this kerb line and the other half's kerb line, for the asphalt that fills the median; each
        // corner carries its street's Y from streets.json ([x, z, y]), so the fill never falls back to y = 0
        const pK = [p.x - p.dz * side * a.half, p.z + p.dx * side * a.half, p.y];
        const qK = [best.qx + ((p.x - best.qx) / best.d) * best.b.half, best.qz + ((p.z - best.qz) / best.d) * best.b.half, best.qy];
        const prev = last.get(a.id);
        // only where there is room: two overlapping carriageways (gap < 0) have no median to fill. Both halves walk the
        // same strip, so each quad is tagged with whether its edge owns the pair (the lower edge id); dedupeMedian
        // below keeps the owner's copy and only the other side's quads that fill where the owner has none
        if (prev && prev.side === side && s > prev.s && s - prev.s <= 6 && best.gap > 0.05
          && net.rowClearance((pK[0] + qK[0]) / 2, (pK[1] + qK[1]) / 2) > -0.005
          && net.rowClearance((prev.pK[0] + prev.qK[0]) / 2, (prev.pK[1] + prev.qK[1]) / 2) > -0.005) {
          const q = [prev.pK, pK, qK, prev.qK]; q.owner = a.id < best.b.id; quads.push(q);
        }
        last.set(a.id, { side, s, pK, qK });
      }
    }
  }
  net._dualInner = out;
  net._medianQuads = dedupeMedian(quads);
  return out;
}

// Point in triangle (inclusive of the edges): the three cross products agree in sign.
const pointInTri = (x, z, a, b, c) => {
  const d1 = (x - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (z - b[1]);
  const d2 = (x - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (z - c[1]);
  const d3 = (x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (z - a[1]);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};

/**
 * One sheet of median asphalt, not two: each pair's halves both emit quads over the same strip, from their own sample
 * stations, and lifted separately onto the terrain the two copies lay mm-cm apart and z-fought. Keeps every quad of
 * the owning half (lower edge id) and a non-owner quad only where its centre lies in no owner quad, so the strip
 * the owner's samples miss (ends, bends, where only the other half is abreast) stays covered.
 */
function dedupeMedian(quads) {
  const grid = new Map(), C = 8, key = (i, j) => i * 100003 + j;
  const own = quads.filter((q) => q.owner);
  for (const q of own) {
    const xs = q.map((p) => p[0]), zs = q.map((p) => p[1]);
    for (let i = Math.floor(Math.min(...xs) / C); i <= Math.floor(Math.max(...xs) / C); i++) {
      for (let j = Math.floor(Math.min(...zs) / C); j <= Math.floor(Math.max(...zs) / C); j++) {
        const k = key(i, j); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(q);
      }
    }
  }
  const covered = (x, z) => (grid.get(key(Math.floor(x / C), Math.floor(z / C))) || [])
    .some((q) => pointInTri(x, z, q[0], q[1], q[2]) || pointInTri(x, z, q[0], q[2], q[3]));
  const out = [...own];
  for (const q of quads) {
    if (q.owner) continue;
    const x = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, z = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    if (!covered(x, z)) out.push(q);
  }
  return out;
}

/** The median asphalt of every dual carriageway: quads [[x, z, streetY] x 4] between the two kerb lines (dualInner). */
export function medianStrips(net) {
  dualInner(net);
  return net._medianQuads;
}

/** Is `s` on side `side` of edge `e` inside a dual-carriageway median (dualInner)? */
export function isInner(net, e, side, s, inner = dualInner(net)) {
  const m = inner.get(e.id);
  if (!m) return false;
  const list = m[side];
  for (const [a, b] of list) if (s >= a - 0.01 && s <= b + 0.01) return true;
  return false;
}

/**
 * Is `s` on side `side` of edge `e` facing a WIDE median (MEDIAN_MIN or more across, dualInner via dividedPair)? Such a
 * median has room for a raised nose where it meets a cross street: corners.js keeps that junction corner kerb, which
 * a narrow median (no room for two sidewalk bands) does not get.
 */
export function isWideMedian(net, e, side, s, inner = dualInner(net)) {
  const m = inner.get(e.id);
  if (!m) return false;
  for (const [a, b, wide] of m[side]) if (wide && s >= a - 0.01 && s <= b + 0.01) return true;
  return false;
}

/**
 * Is ground point (x, z) on a dual carriageway's median asphalt (medianStrips, judged as the two triangles each quad
 * is drawn as)? The median is part of the street, not a pavement: the ped navmesh keeps off it outside crossings.
 */
export function inMedian(net, x, z) {
  if (!net._medianGrid) {
    const m = new Map();
    for (const q of medianStrips(net)) {
      const xs = q.map((p) => p[0]), zs = q.map((p) => p[1]);
      for (let i = Math.floor(Math.min(...xs) / 8); i <= Math.floor(Math.max(...xs) / 8); i++) {
        for (let j = Math.floor(Math.min(...zs) / 8); j <= Math.floor(Math.max(...zs) / 8); j++) {
          const k = i * 100003 + j;
          if (!m.has(k)) m.set(k, []);
          m.get(k).push(q);
        }
      }
    }
    net._medianGrid = m;
  }
  const list = net._medianGrid.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8));
  return !!list && list.some((q) => pointInTri(x, z, q[0], q[1], q[2]) || pointInTri(x, z, q[0], q[2], q[3]));
}
