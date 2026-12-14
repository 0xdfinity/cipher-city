// A drivable path for AI traffic: a polyline in world x/z with arc length, the turn at each vertex, and the two
// things a driver needs from it — where to aim (a point some metres further along) and how fast it may go now so
// every bend ahead can still be taken (curvature speed limit + braking distance). Built from RoadNet lanes (see
// LaneAI.buildPath), never a navmesh.

export class DrivePath {
  /** pts: [{x, z}, ...] (at least two). */
  constructor(pts) {
    this.pts = pts;
    const n = pts.length;
    this.cum = new Float64Array(n);
    for (let i = 1; i < n; i++) this.cum[i] = this.cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    this.len = this.cum[n - 1];
    // curvature at each vertex: turn angle over the mean of the two segments around it (1/m)
    this.k = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      const ux = b.x - a.x, uz = b.z - a.z, vx = c.x - b.x, vz = c.z - b.z;
      const lu = Math.hypot(ux, uz), lv = Math.hypot(vx, vz);
      if (lu < 1e-6 || lv < 1e-6) continue;
      const ang = Math.acos(Math.max(-1, Math.min(1, (ux * vx + uz * vz) / (lu * lv))));
      this.k[i] = ang / Math.max(0.5, (lu + lv) / 2);
    }
  }

  /** Point at arc length s (clamped to the path). */
  at(s, out = {}) {
    const { pts, cum } = this;
    s = Math.max(0, Math.min(this.len, s));
    let i = 1; while (i < pts.length - 1 && cum[i] < s) i++;
    const a = pts[i - 1], b = pts[i], seg = cum[i] - cum[i - 1] || 1, t = (s - cum[i - 1]) / seg;
    out.x = a.x + (b.x - a.x) * t; out.z = a.z + (b.z - a.z) * t;
    out.dx = (b.x - a.x) / seg; out.dz = (b.z - a.z) / seg;
    return out;
  }

  /** Arc length of the nearest point to (x, z) and the distance to it. hint: search from this s onward (forward). */
  project(x, z, hint = 0) {
    const { pts, cum } = this;
    let best = { s: 0, d: Infinity };
    let i0 = 0;
    while (i0 < pts.length - 2 && cum[i0 + 1] < hint - 5) i0++;
    for (let i = i0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2));
      const d = Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
      if (d < best.d) best = { s: cum[i] + t * (cum[i + 1] - cum[i]), d };
      if (cum[i] > hint + 60) break;
    }
    return best;
  }

  /** Largest curvature (1/m) at the vertices between arc lengths s0 and s1. */
  maxCurv(s0, s1) {
    const { cum, k } = this;
    let m = 0;
    for (let i = 1; i < k.length - 1; i++) {
      if (cum[i] < s0) continue;
      if (cum[i] > s1) break;
      if (k[i] > m) m = k[i];
    }
    return m;
  }

  /**
   * Fastest speed (m/s) a car at arc length s may carry now so it can brake to every bend's limit within `horizon`
   * metres ahead: bend limit sqrt(aLat / k), reachable from here at decel aBrake over the distance to it.
   */
  speedLimit(s, aLat, aBrake, horizon, vMax) {
    let lim = vMax;
    const { cum, k } = this;
    for (let i = 1; i < k.length - 1; i++) {
      const d = cum[i] - s;
      if (d < -2) continue;
      if (d > horizon) break;
      if (k[i] < 1e-4) continue;
      const vb = Math.sqrt(aLat / k[i]);
      lim = Math.min(lim, Math.sqrt(vb * vb + 2 * aBrake * Math.max(0, d)));
    }
    return lim;
  }
}
