// Drivable paths along an A* route over the road graph (pursuers, and the test chase driver). Never a navmesh:
// RoadNet.routeLegs gives the streets to take; this turns them into the line a driver actually follows — each street
// in its lane (offset from the centreline), joined at junctions and smoothed so a turn is one continuous arc through
// the junction box instead of a jump from one street's centreline to the next one's.
import { DrivePath } from './drivepath.js';

/**
 * Lane-offset polyline of route legs ([{e, dir, s0, s1}], s along travel). off(e, dir) is the lateral offset to the
 * right of travel. Consecutive offset segments are joined at their lines' intersection (so a turn's corner sits where
 * the two lanes cross, not where the centrelines do); near-parallel or far-off intersections join end to start.
 * Each point carries `leg`, the index of the leg it belongs to.
 */
function legsPolyline(net, legs, off) {
  const segs = [];
  legs.forEach((L, li) => {
    const e = L.e, len = e.len, sd = (s) => (L.dir > 0 ? s : len - s);
    const s0 = Math.max(0, Math.min(len, L.s0)), s1 = Math.max(0, Math.min(len, L.s1));
    if (s1 - s0 < 0.05) return;
    const cl = [net.sample(e, sd(s0), {})];
    // interior polyline vertices in travel order
    const inner = [];
    for (let i = 1; i < e.pts.length - 1; i++) {
      const s = L.dir > 0 ? e.cum[i] : len - e.cum[i];
      if (s > s0 + 0.05 && s < s1 - 0.05) inner.push({ s, x: e.pts[i].x, z: e.pts[i].z });
    }
    inner.sort((a, b) => a.s - b.s);
    cl.push(...inner, net.sample(e, sd(s1), {}));
    const o = off(e, L.dir);
    for (let i = 0; i < cl.length - 1; i++) {
      const a = cl[i], b = cl[i + 1], dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz);
      if (l < 0.05) continue;
      const fx = dx / l, fz = dz / l, rx = -fz * o, rz = fx * o; // right of travel = (-fz, fx)
      segs.push({ ax: a.x + rx, az: a.z + rz, bx: b.x + rx, bz: b.z + rz, fx, fz, jx: b.x, jz: b.z, leg: li });
    }
  });
  if (!segs.length) return [];
  const pts = [{ x: segs[0].ax, z: segs[0].az, leg: segs[0].leg }];
  for (let i = 0; i < segs.length - 1; i++) {
    const A = segs[i], B = segs[i + 1];
    const den = A.fx * B.fz - A.fz * B.fx;
    let joined = false;
    if (Math.abs(den) > 0.03) {
      // A.b + A.f * t = B.a + B.f * u
      const t = ((B.ax - A.bx) * B.fz - (B.az - A.bz) * B.fx) / den;
      const x = A.bx + A.fx * t, z = A.bz + A.fz * t;
      if (Math.hypot(x - A.jx, z - A.jz) < 12) { pts.push({ x, z, leg: A.leg }); joined = true; }
    }
    if (!joined) {
      pts.push({ x: A.bx, z: A.bz, leg: A.leg });
      if (Math.hypot(B.ax - A.bx, B.az - A.bz) > 0.05) pts.push({ x: B.ax, z: B.az, leg: B.leg });
    }
  }
  const z = segs[segs.length - 1];
  pts.push({ x: z.bx, z: z.bz, leg: z.leg });
  return pts;
}

/**
 * Resample a polyline every metre and smooth it with a moving average of half-width W metres (narrowing
 * to zero at both ends, so the start and end stay put). A 90-degree corner becomes a near-circular arc of radius ~1.3 W
 * that passes ~0.35 W inside the lane lines' crossing point — the line a driver takes through a junction (a
 * triangular window put twice the curvature at the apex: a 5 m radius) — and short zigzags in the street data
 * (stubs of a few metres between nodes of one junction) are averaged out instead of becoming kinks.
 */
function smoothPath(pts, W) {
  const r = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.round(l));
    for (let k = 0; k < n; k++) r.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n, leg: a.leg });
  }
  const last = pts[pts.length - 1];
  r.push({ x: last.x, z: last.z, leg: last.leg });
  const n = r.length, out = new Array(n);
  for (let i = 0; i < n; i++) {
    const w = Math.min(W, i, n - 1 - i);
    let sx = 0, sz = 0, sw = 0;
    for (let k = -w; k <= w; k++) { const q = r[i + k]; sx += q.x; sz += q.z; sw++; }
    out[i] = { x: sx / sw, z: sz / sw, leg: r[i].leg };
  }
  return out;
}

/**
 * A route's DrivePath: lane-offset legs, smoothed (W m). It starts `back` metres behind the car's point on its street
 * (so the smoothing is whole where the car is) and on the lane line, not at the car: a car off its lane steers back
 * onto it by pure pursuit; a path drawn from the car sideways onto the lane had a ~1 m radius kink at its start that
 * the speed limit read as a hairpin.
 */
export function routePath(net, legs, off, W, back = 8) {
  if (!legs.length) return null;
  legs = legs.map((l, i) => (i === 0 ? { ...l, s0: Math.max(0, l.s0 - back) } : l));
  const pts = legsPolyline(net, legs, off);
  if (pts.length < 2) return null;
  const path = new DrivePath(smoothPath(pts, W));
  // curvature from the turn at each 1 m vertex is noisy (rounding of the resample): average it over +-2 m, so the
  // speed limit reads the bend, not its noise
  const k = path.k, n = k.length, ks = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) { let a = 0, c = 0; for (let j = Math.max(1, i - 2); j <= Math.min(n - 2, i + 2); j++) { a += k[j]; c++; } ks[i] = a / c; }
  path.k = ks;
  path.legs = legs;
  return path;
}
