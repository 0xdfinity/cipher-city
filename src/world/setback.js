// Building setbacks: pull every footprint wall back behind the carriageway + sidewalk band, using the same
// Right-of-Way measure the rest of the game trusts (RoadNet.rowClearance: distance to the nearest carriageway edge).
// Pure data, no rendering: RoadNet runs it in its constructor, so the game, tools/check and tools/navmesh.mjs all see
// the same trimmed footprints.
import { pointInPoly } from '../utils/math.js';

function area(fp) {
  let a = 0;
  for (let i = 0; i < fp.length; i++) { const p = fp[i], q = fp[(i + 1) % fp.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}

// Proper crossing of segments ab and cd (shared end points do not count).
function segCross(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}

function simple(fp) {
  const n = fp.length;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    if (segCross(fp[i], fp[(i + 1) % n], fp[j], fp[(j + 1) % n])) return false;
  }
  return true;
}

// Cut out the small loops a push can tie in a wall (two nearby vertices pushed past each other at a concave corner):
// at each crossing, keep the larger of the two rings it splits the outline into. Gives up after 20 crossings.
function unloop(fp) {
  for (let pass = 0; pass < 20; pass++) {
    const n = fp.length;
    let hit = null;
    for (let i = 0; i < n && !hit; i++) for (let j = i + 2; j < n && !hit; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segCross(fp[i], fp[(i + 1) % n], fp[j], fp[(j + 1) % n])) hit = [i, j];
    }
    if (!hit) return fp;
    const [i, j] = hit, a = fp[i], b = fp[i + 1], c = fp[j], d = fp[(j + 1) % n];
    const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
    const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den;
    const X = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const outer = [...fp.slice(0, i + 1), X, ...fp.slice(j + 1)], inner = [X, ...fp.slice(i + 1, j + 1)];
    fp = Math.abs(area(outer)) >= Math.abs(area(inner)) ? outer : inner;
    if (fp.length < 3) return fp;
  }
  return fp;
}

// Drop vertices that sit within `tol` of the line through their neighbours (repeat until none), and near-duplicates.
function simplify(fp, tol) {
  let pts = fp.slice();
  for (let changed = true; changed && pts.length > 3;) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length > 3; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length], p = pts[i], b = pts[(i + 1) % pts.length];
      const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
      const off = l < 1e-6 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs((p[0] - a[0]) * dz - (p[1] - a[1]) * dx) / l;
      const dot = (p[0] - a[0]) * dx + (p[1] - a[1]) * dz;
      if (off < tol && dot > -tol * l && dot < l * l + tol * l) { pts.splice(i, 1); changed = true; i--; }
    }
  }
  return pts;
}

// Carriageway segments near (x, z): RoadNet.rowClearance's own 20 m grid query, cached per 8 m cell (queried from
// the cell centre with the cell's half-diagonal added, so it holds every segment the point's own query would). The
// pass makes ~1M clearance lookups; the cache is dropped when the pass ends.
const CC = 8;
let segCache = null;
function segsNear(net, x, z) {
  if (!segCache) return net.grid.query(x, z, 20, net._tmp);
  const ix = Math.floor(x / CC), iz = Math.floor(z / CC), k = ix * 65536 + iz;
  let s = segCache.get(k);
  if (!s) { s = net.grid.query((ix + 0.5) * CC, (iz + 0.5) * CC, 20 + CC * 0.71, []); segCache.set(k, s); }
  return s;
}

// Nearest carriageway: clearance (RoadNet.rowClearance: distance to the carriageway edge) and the unit direction away from it.
function away(net, x, z) {
  const segs = segsNear(net, x, z);
  let best = 1e9, ux = 0, uz = 0;
  for (const s of segs) {
    const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz || 1;
    let t = ((x - s.ax) * dx + (z - s.az) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = s.ax + dx * t, qz = s.az + dz * t, d = Math.hypot(x - qx, z - qz), c = d - s.e.half;
    if (c < best) {
      best = c;
      if (d > 1e-6) { ux = (x - qx) / d; uz = (z - qz) / d; } else { const l = Math.sqrt(l2); ux = -dz / l; uz = dx / l; }
    }
  }
  return { c: best, ux, uz };
}

// Margin pushed walls get beyond `need`: covers the sag of a 1 m (later 0.5 m) chord round a junction arc and the
// simplify tolerance, so the merged wall itself (not just its vertices) clears the band.
const SETBACK_MARGIN = 0.2;
const SIMPLIFY_TOL = 0.06;

// Lowest carriageway clearance along a closed footprint's walls, sampled every `step` m.
function wallClearance(net, fp, step = 0.5) {
  let worst = 1e9;
  for (let i = 0; i < fp.length; i++) {
    const a = fp[i], b = fp[(i + 1) % fp.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k <= n; k++) worst = Math.min(worst, away(net, a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n).c);
  }
  return worst;
}

/**
 * Trims each footprint in `net.footprints` (in place, `f.fp`) so no wall stands within `need` m of a carriageway
 * (RoadNet.rowClearance). Walls near a street are densified to 1 m vertices, each vertex is pushed straight away
 * from its nearest carriageway to `need + SETBACK_MARGIN` (iterated, so a corner between two streets settles behind
 * both), then straight runs are re-merged. The result is re-measured along every wall (0.5 m samples): if any of it
 * is still inside `need` (a chord cutting a junction arc, a corner that oscillated between two streets), the pass
 * runs again on the trimmed outline at 0.5 m spacing, up to three more times. A footprint that would fold over
 * itself, keep less than a third of its area, still have carriageway running through its interior (it spans the
 * street) or still not clear the band is dropped. Returns counts for docs/history/BUILD_LOG.md and tools/check.
 */
export function setbackFootprints(net, need) {
  const stats = { trimmed: 0, dropped: 0, spanning: 0, folded: 0, shrunk: 0, band: 0, kept: 0 };
  const kept = [], goal = need + SETBACK_MARGIN;
  segCache = new Map();
  for (const f of net.footprints) {
    let fp = f.fp.map((p) => [p[0], p[1]]);
    if (fp.length > 3 && fp[0][0] === fp[fp.length - 1][0] && fp[0][1] === fp[fp.length - 1][1]) fp.pop();
    const s0 = area(fp), a0 = Math.abs(s0);
    let moved = false, clear = false;
    for (let round = 0; round < 4 && !clear; round++) {
      const step = round ? 0.5 : 1;
      // densify the walls that come within reach of a street
      const dense = [];
      let near = false;
      for (let i = 0; i < fp.length; i++) {
        const a = fp[i], b = fp[(i + 1) % fp.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        dense.push(a);
        const n = Math.ceil(L / step);
        let wallNear = false;
        for (let k = 0; k <= n && !wallNear; k += Math.max(1, Math.floor(2 / step))) wallNear = away(net, a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n).c < goal + 2;
        wallNear = wallNear || away(net, b[0], b[1]).c < goal + 2;
        if (!wallNear) continue;
        near = true;
        for (let k = 1; k < n; k++) dense.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
      }
      if (!near) { clear = true; break; }
      // a vertex that was clear and has not moved stays clear: only re-test the ones the last sweep pushed
      let pushed = false, active = dense;
      for (let it = 0; it < 12 && active.length; it++) {
        const next = [];
        for (const p of active) {
          const r = away(net, p[0], p[1]);
          if (r.c < goal) { const m = goal - r.c + 0.02; p[0] += r.ux * m; p[1] += r.uz * m; next.push(p); }
        }
        if (next.length) pushed = true;
        active = next;
      }
      if (!pushed) { clear = true; break; }
      moved = true;
      fp = unloop(simplify(dense, SIMPLIFY_TOL));
      if (fp.length < 3) break;
      clear = wallClearance(net, fp) >= need;
    }
    if (!moved) { kept.push(f); continue; }
    const a1 = area(fp) * Math.sign(s0);
    let bad = null;
    if (fp.length < 3 || a1 <= 0 || !simple(fp)) bad = 'folded';
    else if (!clear) bad = 'band';
    else if (a1 < a0 / 3 || a1 < 25) bad = 'shrunk';
    else {
      // a street through the middle (both walls clear, the interior not): sample the interior on a 1.5 m grid
      let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
      for (const p of fp) { x0 = Math.min(x0, p[0]); z0 = Math.min(z0, p[1]); x1 = Math.max(x1, p[0]); z1 = Math.max(z1, p[1]); }
      for (let x = x0 + 0.75; x < x1 && !bad; x += 1.5) for (let z = z0 + 0.75; z < z1 && !bad; z += 1.5) {
        if (away(net, x, z).c < 0 && pointInPoly(x, z, fp)) bad = 'spanning';
      }
    }
    if (bad) { stats[bad]++; stats.dropped++; continue; }
    f.fp = fp;
    stats.trimmed++;
    kept.push(f);
  }
  segCache = null;
  stats.kept = kept.length;
  net.footprints = kept;
  return stats;
}

/**
 * The footprint records the game's RoadNet gets (and tools/check, tools/navmesh.mjs): buildings.json entries that are
 * not roof-only and have >= 3 points, closing point dropped, wound so (dz, -dx) points outward, with the per-building
 * seed, height band data and centroid that facades.js extrudes after the setback.
 */
export function footprintsFrom(buildings, hash) {
  const out = [];
  for (const b of buildings) {
    if (!b.footprint || b.footprint.length < 3) continue;
    if (b.type === 'roof') continue;
    const fp = b.footprint.map((p) => [p[0], p[1]]);
    const l = fp.length;
    if (fp[0][0] === fp[l - 1][0] && fp[0][1] === fp[l - 1][1]) fp.pop();
    if (area(fp) < 0) fp.reverse();
    const h = Math.max(3, b.height_m || 8), base = b.base_m ?? 0;
    out.push({ fp, base, top: base + h, h, type: b.type, cx: b.centroid ? b.centroid[0] : fp[0][0], cz: b.centroid ? b.centroid[1] : fp[0][1], seed: hash(b.osm_id || out.length) });
  }
  return out;
}
