// Street graph from streets.json: drivable edges, right-hand lanes, intersection radii,
// spatial queries (nearest lane, Right-of-Way keep-out) and building footprint lookup.
import { cellHash, pointInPoly } from '../utils/math.js';
import { setbackFootprints } from './setback.js';
import { CURB, WALK_W, LEVEL_SEP } from './dims.js';
import { cornerKerbs, cornerFills } from './corners.js';

export { CURB, WALK_W };
export const DRIVABLE = new Set(['primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'primary_link', 'secondary_link', 'tertiary_link']);
/**
 * The streets.json edges RoadNet drives: a drivable class with public access, at street level (no tunnel, layered
 * underpass or bridge) unless it is a street bridge kept as a drivable deck (gradeSep.js markDrivableBridges).
 */
export const drivableEdge = (e) =>
  DRIVABLE.has(e.class) && e.access !== false && e.access !== 'private' && (!!e.drivableBridge || !(e.tunnel || e.layer || e.bridge));
const LANE_W = 3.3;
export const MAX_GRADE = 0.28;
/** Smallest junction-curve radius traffic is given where the box allows (m): a car's steering lock is ~5 m. */
export const TURN_R = 7;
/** How far a junction curve may start before the lane entry point / end past the exit point (m). */
const TURN_EXT = 3.5;
/** A right turn ends up to this far right of its exit lane's centre (m), easing back over TURN_RET (m). */
const TURN_SHIFT = 1.0, TURN_RET = 8;

class Grid {
  constructor(cell) { this.cell = cell; this.map = new Map(); }
  key(ix, iz) { return cellHash(ix, iz); }
  insertBox(x0, z0, x1, z1, item) {
    const c = this.cell;
    for (let ix = Math.floor(x0 / c); ix <= Math.floor(x1 / c); ix++)
      for (let iz = Math.floor(z0 / c); iz <= Math.floor(z1 / c); iz++) {
        const k = this.key(ix, iz);
        let a = this.map.get(k); if (!a) { a = []; this.map.set(k, a); } a.push(item);
      }
  }
  query(x, z, r, out) {
    const c = this.cell; out.length = 0;
    const seen = new Set();
    for (let ix = Math.floor((x - r) / c); ix <= Math.floor((x + r) / c); ix++)
      for (let iz = Math.floor((z - r) / c); iz <= Math.floor((z + r) / c); iz++) {
        const a = this.map.get(this.key(ix, iz));
        if (a) for (const it of a) if (!seen.has(it)) { seen.add(it); out.push(it); }
      }
    return out;
  }
}

/**
 * Where a bore opens onto a street at a different level: a tunnel endpoint with a drivable surface
 * street endpoint within `maxDist` metres lying at least `minDrop` above it (the bore is underground
 * there). Returns the mouth point plus the surface point that stands above it. Shared by the
 * de-duplication below and the tunnel-mouth barricades in world/props.js.
 */
function tunnelMouths(edges, { minDrop = 1.5, maxDist = 22 } = {}) {
  const surface = [];
  for (const e of edges) {
    // surface streets only: a kept street bridge (drivableBridge) is a deck, not the ground a tunnel opens below
    if (!drivableEdge(e) || e.drivableBridge) continue;
    if (!e.polyline || e.polyline.length < 2) continue;
    surface.push([e.polyline[0], e.polyline[e.polyline.length - 1]]);
  }
  const out = [];
  for (const e of edges) {
    if (!e.tunnel || !e.polyline || e.polyline.length < 2) continue;
    for (const q of [e.polyline[0], e.polyline[e.polyline.length - 1]]) {
      let best = null;
      for (const ends of surface) for (const p of ends) {
        // skip only the duplicate that shares the mouth point at the same height; a street directly above counts
        if (Math.abs(p[0] - q[0]) < 0.1 && Math.abs(p[2] - q[2]) < 0.1 && Math.abs(p[1] - q[1]) < 1) continue;
        const d = Math.hypot(p[0] - q[0], p[2] - q[2]);
        if (d > maxDist) continue;
        const dy = p[1] - q[1];
        if (dy < minDrop || (best !== null && dy <= best.dy)) continue;
        best = { dy, p, d };
      }
      if (best) out.push({ q, y: q[1], p: best.p, d: best.d, width: e.width_m || 10 });
    }
  }
  return out;
}

/**
 * Tunnel mouths a car or player could fall into, with a barricade pose on the lip: 2 m off the
 * surface street's last point toward the bore mouth. A duplicated bore stub at the same point is
 * ignored.
 * @returns {{x:number,z:number,y:number,dx:number,dz:number,width:number,drop:number}[]}
 */
export function tunnelPortals(edges, opts = {}) {
  const seen = [];
  return tunnelMouths(edges, opts).filter((m) => {
    if (seen.some((s) => Math.hypot(s[0] - m.q[0], s[2] - m.q[2]) < 1.5)) return false;
    seen.push(m.q);
    return true;
  }).map((m) => {
    let ux = m.q[0] - m.p[0], uz = m.q[2] - m.p[2];
    const ul = Math.hypot(ux, uz) || 1;
    ux /= ul; uz /= ul;
    return {
      x: m.p[0] + ux * Math.min(2, m.d * 0.2),
      z: m.p[2] + uz * Math.min(2, m.d * 0.2),
      y: m.p[1], dx: ux, dz: uz, width: m.width, drop: +(m.p[1] - m.y).toFixed(1),
    };
  });
}

function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az; const l2 = dx * dx + dz * dz || 1;
  let t = ((px - ax) * dx + (pz - az) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ax + dx * t, qz = az + dz * t;
  return { d: Math.hypot(px - qx, pz - qz), t, qx, qz };
}

export class RoadNet {
  constructor(streets, footprints) {
    const nodes = Array.isArray(streets.nodes) ? new Map(streets.nodes) : new Map(Object.entries(streets.nodes));
    this.nodes = nodes;
    this.edges = [];
    this.adj = new Map();
    const deg = new Map();
    this.gradeStats = { clamped: 0, dropped: 0 };
    // kept bridge decks (gradeSep.js) go last, so every other street keeps the edge id it had without them: the
    // seeded street furniture, signs and traffic picks that walk the edge list stay where they were
    const ordered = [...streets.edges.filter((e) => !e.drivableBridge), ...streets.edges.filter((e) => e.drivableBridge)];
    for (const e of ordered) {
      if (!drivableEdge(e)) continue;
      if (!e.polyline || e.polyline.length < 2) continue;
      const width = e.width_m || 8;
      const nl = Math.max(1, e.lanes || Math.round(width / LANE_W));
      const pts = e.polyline.map((p) => ({ x: p[0], y: p[1], z: p[2] }));
      let over = false;
      const total = pts.reduce((s, p, i) => i ? s + Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) : 0, 0), short = total < 25;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], horizontal = Math.hypot(b.x - a.x, b.z - a.z);
        if (Math.abs(b.y - a.y) > horizontal * MAX_GRADE) {
          over = true;
          b.y = a.y + Math.sign(b.y - a.y) * horizontal * MAX_GRADE;
          this.gradeStats.clamped++;
        }
      }
      // A short unnamed/service connector with no plausible drivable slope is map noise, not a road to invent.
      if (over && short && !e.name) { this.gradeStats.dropped++; continue; }
      const edge = { id: this.edges.length, from: e.from, to: e.to, oneway: !!e.oneway, width, half: width / 2, lanes: nl, pts, name: e.name || '', cls: e.class, osm: e.osm_way, len: 0, deck: !!e.drivableBridge };
      // cumulative length
      let L = 0; edge.cum = [0];
      for (let i = 1; i < pts.length; i++) { L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z); edge.cum.push(L); }
      edge.len = L;
      this.edges.push(edge);
      for (const n of [e.from, e.to]) deg.set(n, (deg.get(n) || 0) + 1);
      if (!this.adj.has(e.from)) this.adj.set(e.from, []);
      if (!this.adj.has(e.to)) this.adj.set(e.to, []);
      this.adj.get(e.from).push(edge); this.adj.get(e.to).push(edge);
    }
    this.deg = deg;
    this.computeNodeR();
    // spatial grid of segments
    this.grid = new Grid(40);
    for (const e of this.edges) {
      for (let i = 0; i < e.pts.length - 1; i++) {
        const a = e.pts[i], b = e.pts[i + 1];
        const seg = { e, i, ax: a.x, az: a.z, bx: b.x, bz: b.z, ay: a.y, by: b.y };
        this.grid.insertBox(Math.min(a.x, b.x) - e.half, Math.min(a.z, b.z) - e.half, Math.max(a.x, b.x) + e.half, Math.max(a.z, b.z) + e.half, seg);
      }
    }
    this.footprints = footprints || [];
    this.indexFootprints();
    this._tmp = [];
    this.narrowed = this.fitToBuildings();
    if (this.narrowed) this.computeNodeR();
    // then pull every wall back behind the carriageway + sidewalk band (WALK_W) the streets were just fitted to:
    // footprints are trimmed in place, and ones that span a street or would fold away are dropped (setback.js)
    if (this.footprints.length) { this.setback = setbackFootprints(this, WALK_W); this.indexFootprints(); }
  }

  indexFootprints() {
    this.fpGrid = new Grid(40);
    for (const f of this.footprints) {
      let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
      for (const p of f.fp) { x0 = Math.min(x0, p[0]); z0 = Math.min(z0, p[1]); x1 = Math.max(x1, p[0]); z1 = Math.max(z1, p[1]); }
      f.box = [x0, z0, x1, z1];
      this.fpGrid.insertBox(x0, z0, x1, z1, f);
    }
  }

  // intersection radius per node: max half width of incident edges (+ margin) where degree >= 3
  computeNodeR() {
    this.nodeR = new Map();
    for (const [n, list] of this.adj) {
      if ((this.deg.get(n) || 0) < 3) { this.nodeR.set(n, 0); continue; }
      let r = 0; for (const e of list) r = Math.max(r, e.half);
      this.nodeR.set(n, r + 1.5);
    }
  }

  /**
   * Fits each street's carriageway between the buildings that actually line it (L5). Streets without width data
   * default to 8 m, which is too wide for SoMa/FiDi alleys: their carriageway and sidewalks ran into the buildings
   * (measured: 3.1 km of building wall stood on a carriageway, up to 6 m in, mostly in such alleys).
   *
   * For the middle 80 % of each edge, a ray is cast from the centreline to each side to the first building wall;
   * the 15th percentile of the hits per side (sides with hits on < 30 % of samples are open, e.g. a plaza) is the
   * clearance. Where less than 1 m would be left beside the carriageway, the half-width shrinks to fit, but never
   * below one 3.5 m lane (half 1.75). Returns how many edges were narrowed.
   */
  fitToBuildings() {
    if (!this.footprints.length) return 0;
    const near = [];
    let narrowed = 0;
    for (const e of this.edges) {
      const n = Math.max(3, Math.ceil((e.len * 0.8) / 3));
      const hits = { 1: [], [-1]: [] };
      for (let k = 0; k <= n; k++) {
        const p = this.sample(e, e.len * (0.1 + (0.8 * k) / n), {});
        for (const side of [1, -1]) {
          const nx = -p.dz * side, nz = p.dx * side; // right of from->to for side +1 (matches nearestEdge's lat)
          const d = this.rayToWall(p.x, p.z, nx, nz, e.half + 6, near);
          if (d !== null) hits[side].push(d);
        }
      }
      let clear = Infinity;
      for (const side of [1, -1]) {
        const h = hits[side].sort((a, b) => a - b);
        if (h.length < 0.3 * (n + 1)) continue;
        clear = Math.min(clear, h[Math.floor(h.length * 0.15)]);
      }
      if (clear < e.half + 1.0) {
        e.half = Math.max(1.75, clear - 1.0);
        e.width = e.half * 2;
        e.lanes = Math.max(1, Math.min(e.lanes, Math.round(e.width / LANE_W)));
        narrowed++;
      }
    }
    return narrowed;
  }

  // Distance along the ray (x, z) + t*(dx, dz), t in [0, maxD], to the first building wall, or null.
  rayToWall(x, z, dx, dz, maxD, tmp) {
    const fs = this.fpGrid.query(x + dx * maxD * 0.5, z + dz * maxD * 0.5, maxD * 0.5 + 1, tmp);
    let best = null;
    for (const f of fs) {
      const fp = f.fp;
      for (let i = 0; i < fp.length; i++) {
        const a = fp[i], c = fp[(i + 1) % fp.length];
        const ex = c[0] - a[0], ez = c[1] - a[1];
        const den = dx * ez - dz * ex;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((a[0] - x) * ez - (a[1] - z) * ex) / den; // along the ray
        const u = ((a[0] - x) * dz - (a[1] - z) * dx) / den; // along the wall segment
        if (t >= 0 && t <= maxD && u >= 0 && u <= 1 && (best === null || t < best)) best = t;
      }
    }
    return best;
  }

  // Distance along an edge (and lateral distance from it) for a point: nearest of the polyline segments, clamped to
  // the edge ends. LaneAI.sync uses it to re-project a car's progress from where the car actually is.
  project(e, x, z) {
    let best = { s: 0, d: Infinity };
    for (let i = 0; i < e.pts.length - 1; i++) {
      const a = e.pts[i], b = e.pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2));
      const d = Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
      if (d < best.d) best = { s: e.cum[i] + t * (e.cum[i + 1] - e.cum[i]), d };
    }
    return best;
  }

  // Point + tangent along an edge at distance s (from 'from' node)
  sample(e, s, out = {}) {
    s = Math.max(0, Math.min(e.len, s));
    let i = 1; while (i < e.cum.length - 1 && e.cum[i] < s) i++;
    const a = e.pts[i - 1], b = e.pts[i];
    const seg = e.cum[i] - e.cum[i - 1] || 1;
    const t = (s - e.cum[i - 1]) / seg;
    out.x = a.x + (b.x - a.x) * t; out.y = a.y + (b.y - a.y) * t; out.z = a.z + (b.z - a.z) * t;
    const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
    out.dx = dx / l; out.dz = dz / l;
    return out;
  }

  // Lane lateral offset (to the right of travel direction) for lane k in direction dir (+1 from->to, -1 to->from)
  laneOffset(e, dir, k) {
    if (e.oneway) { const lw = Math.min(LANE_W, e.width / e.lanes); const o = (k + 0.5 - e.lanes / 2) * lw; return Math.max(-(e.half - 1.7), Math.min(e.half - 1.7, o)) * dir; }
    const per = Math.max(1, Math.floor(e.lanes / 2));
    const lw = Math.min(3.0, e.half / per);
    // keep the kerbside lane's car edge >= ~0.6 m off the kerb (a 2.1 m car in a 2.5 m lane left 0.2 m), but never
    // push it over the centreline: the floor is the lane centre, at most 1.15 m out (car half-width 1.05 + 0.1), so
    // on a narrowed street (half 2.3-3.4) the car keeps to its own side. A bare `max(0.2, half - 1.7)` put lane
    // centres 0.85 m out on half-2.55 streets (Mission, 2nd): the cars overlapped the centreline by 0.2 m and
    // oncoming traffic clipped head-on (idle audit: 0 -> 1-2 crashes a minute). Below half 2.3 two cars can't pass
    // anyway: the lane centre splits the margin, and RoadNet.turnClear withholds the turns that would cut a kerb.
    return Math.min((k + 0.5) * lw, Math.max(Math.min(lw * 0.5, 1.15), e.half - 1.7));
  }
  lanesFor(e, dir) { if (e.oneway) return dir > 0 ? e.lanes : 0; return Math.max(1, Math.floor(e.lanes / 2)); }

  // world pose for a car on (edge, dir, lane, s along travel)
  lanePose(e, dir, k, s, out = {}) {
    const sd = dir > 0 ? s : e.len - s;
    this.sample(e, sd, out);
    let fx = out.dx * dir, fz = out.dz * dir;
    if (e.oneway) { fx = out.dx; fz = out.dz; }
    const off = e.oneway ? this.laneOffset(e, 1, k) : this.laneOffset(e, dir, k);
    // right vector = (-fz, fx)
    out.x += -fz * off; out.z += fx * off;
    out.fx = fx; out.fz = fz;
    return out;
  }

  /**
   * The street nearest (x, z) within maxD. With `y`, a street more than LEVEL_SEP above or below y there is skipped:
   * a car on the street under a kept bridge deck (gradeSep.js) must not re-attach to the deck over its roof.
   */
  nearestEdge(x, z, maxD = 30, y = null) {
    const segs = this.grid.query(x, z, maxD, this._tmp);
    let best = null, bd = maxD;
    for (const s of segs) {
      const r = segDist(x, z, s.ax, s.az, s.bx, s.bz);
      if (y !== null && Math.abs(s.ay + (s.by - s.ay) * r.t - y) > LEVEL_SEP) continue;
      if (r.d < bd) { bd = r.d; best = { e: s.e, seg: s.i, d: r.d, t: r.t, qx: r.qx, qz: r.qz }; }
    }
    if (best) {
      const e = best.e; best.s = e.cum[best.seg] + (e.cum[best.seg + 1] - e.cum[best.seg]) * best.t;
      const a = e.pts[best.seg], b = e.pts[best.seg + 1];
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      best.dx = (b.x - a.x) / l; best.dz = (b.z - a.z) / l;
      // signed lateral offset: + = right of from->to direction
      best.lat = (x - best.qx) * -best.dz + (z - best.qz) * best.dx;
    }
    return best;
  }

  // Right-of-Way: distance from point to the nearest carriageway edge (negative = inside the road)
  rowClearance(x, z) {
    const segs = this.grid.query(x, z, 20, this._tmp);
    let m = 1e9;
    for (const s of segs) { const r = segDist(x, z, s.ax, s.az, s.bx, s.bz); m = Math.min(m, r.d - s.e.half); }
    return m;
  }

  /**
   * Is (x, z) road surface a car may drive on: on a carriageway (2 cm in: slabs may lap 5 mm onto it), or on the
   * asphalt crescent between a junction's square carriageway corner and its rounded corner kerb (corners.js
   * cornerFills)? Off it is the raised sidewalk band, or open paving where a corner slab was dropped.
   */
  onAsphalt(x, z) {
    if (this.rowClearance(x, z) <= -0.02) return true;
    if (!this._fillGrid) {
      this._fillGrid = new Grid(8);
      for (const t of cornerFills(this, cornerKerbs(this).corners)) {
        const P = [[t.c[0], t.c[2]], t.a, t.b];
        this._fillGrid.insertBox(Math.min(P[0][0], P[1][0], P[2][0]), Math.min(P[0][1], P[1][1], P[2][1]), Math.max(P[0][0], P[1][0], P[2][0]), Math.max(P[0][1], P[1][1], P[2][1]), P);
      }
    }
    for (const P of this._fillGrid.query(x, z, 0, this._tmpF || (this._tmpF = []))) {
      let pos = 0, neg = 0;
      for (let i = 0; i < 3; i++) {
        const a = P[i], b = P[(i + 1) % 3], c = (b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]);
        if (c > 1e-9) pos++; else if (c < -1e-9) neg++;
      }
      if (!(pos && neg)) return true;
    }
    return false;
  }

  insideBuilding(x, z, pad = 0) {
    const fs = this.fpGrid.query(x, z, pad + 1, this._tmp);
    for (const f of fs) {
      const b = f.box; if (x < b[0] - pad || x > b[2] + pad || z < b[1] - pad || z > b[3] + pad) continue;
      if (pointInPoly(x, z, f.fp)) return true;
      if (pad > 0) {
        for (let i = 0; i < f.fp.length; i++) {
          const a = f.fp[i], c = f.fp[(i + 1) % f.fp.length];
          if (segDist(x, z, a[0], a[1], c[0], c[1]).d < pad) return true;
        }
      }
    }
    return false;
  }

  // Nearest building wall (distance) from a point, for storefront dressing
  nearestWall(x, z, maxD = 12) {
    const fs = this.fpGrid.query(x, z, maxD, []);
    let best = null, bd = maxD;
    for (const f of fs) {
      for (let i = 0; i < f.fp.length; i++) {
        const a = f.fp[i], c = f.fp[(i + 1) % f.fp.length];
        const r = segDist(x, z, a[0], a[1], c[0], c[1]);
        if (r.d < bd) { bd = r.d; best = { f, i, d: r.d, qx: r.qx, qz: r.qz, ax: a[0], az: a[1], bx: c[0], bz: c[1] }; }
      }
    }
    return best;
  }

  /**
   * The curve a car drives through a junction from lane ka of `ea` (travelled in dirA, arriving at its far node) into
   * lane kb of `eb` (leaving that node in dirB). The ONE definition of the junction curve: LaneAI.buildPath drives
   * it, RoadNet.turnClear withholds turns whose curve rides the raised sidewalk, and tools/check re-samples it against
   * the built slab / corner polygons, so the three can't disagree.
   *
   * Entry point A on the lane max(3, nodeR) short of the node, exit point B as far into `eb`; the lane lines through
   * them meet at C. The join is a circular arc tangent to both lane lines (straight from A to the arc, straight from
   * the arc to B). It was meant to be a quadratic Bezier A -> C -> B, but the test for C had a sign flipped, so 988
   * of 1,009 turning lane pairs fell back to the straight chord A -> B: a kink of half the turn angle at each end
   * (a right-turner slewed round the far one 1.5-2 m out into the street it entered, yawed ~30 deg past the car
   * waiting there), and turnClear / tools/check skipped every one of those turns.
   * Radius: at least TURN_R (a car's steering lock is ~5 m); on wide turns (left turns, big boxes) 0.85 of the
   * largest arc that fits between A and B (apex ~0.35 of the tangent length inside C, so a left turn keeps clear of
   * the oncoming lane it passes). Where TURN_R needs more room than A..B gives, the arc starts up to TURN_EXT before A
   * and ends up to TURN_EXT past B (never in the first or last half of either street). A larger arc sits deeper in the
   * corner: the largest radius whose wheel track (+-0.95 m) stays on asphalt (RoadNet.onAsphalt) is taken, down to
   * 0.7 of the fitting arc; below that the turn is not clear. Near-straight joins (and joins with no corner in front
   * of both lanes) are the straight line A -> B, held to the same test. A right turn ends up to TURN_SHIFT toward
   * the kerb and eases back into its lane over TURN_RET (see below).
   * `minR` lets a long vehicle ask for a wider arc than TURN_R (LaneAI passes the bus/fire-truck lock radius). It is
   * still capped by the arc that fits between the lane lines, so it takes the widest arc the box allows, never a
   * tighter one than the vehicle can physically follow.
   * Returns { pts: [{x, z, tx, tz}] from the point at sIn on `ea` to the point at sOut on `eb` (s along travel),
   * sIn, sOut, r (arc radius, 0 = straight join), clear } — cached.
   */
  turnCurve(ea, dirA, ka, eb, dirB, kb, minR = TURN_R) {
    this._curve = this._curve || new Map();
    const key = `${ea.id}:${dirA}:${ka}:${eb.id}:${dirB}:${kb}:${minR}`;
    let c = this._curve.get(key);
    if (c) return c;
    const n = dirA > 0 ? ea.to : ea.from;
    const r0 = Math.max(3, this.nodeR.get(n) || 0);
    const rIn = Math.min(r0, ea.len * 0.45), rOut = Math.min(r0, eb.len * 0.45);
    const sA = Math.max(0.5, ea.len - rIn);
    const A = this.lanePose(ea, dirA, ka, sA, {}), B0 = this.lanePose(eb, dirB, kb, rOut, {});
    // wheel track on asphalt; a centre more than 0.97 m inside a carriageway has both tracks on it (rowClearance
    // changes by at most the distance moved), which spares most of the samples in the box
    const clearOf = (cv) => cv.pts.every((p) => this.rowClearance(p.x, p.z) <= -0.97 || [-0.95, 0, 0.95].every((off) => this.onAsphalt(p.x - p.tz * off, p.z + p.tx * off)));
    // A right turn (> 30 deg) finishes toward the kerbside of its exit lane, up to TURN_SHIFT right of the lane centre
    // while the car keeps 0.7 m to the kerb, then eases back to the lane centre over TURN_RET: it passes the first
    // car waiting in the street's opposing lane at the stop line that much further off. A car can't be fully straight
    // yet when it passes that car's nose (a 7 m arc ends ~8 m into the street, the nose stands at ~8 m): measured,
    // with the arc ending on the lane centre the turner's corner came to 0-0.2 m of the waiter at Anthony/Mission.
    const den0 = A.fx * B0.fz - A.fz * B0.fx;
    const room = eb.half - (eb.oneway ? this.laneOffset(eb, 1, kb) : this.laneOffset(eb, dirB, kb));
    const shift0 = den0 > 0.5 ? Math.max(0, Math.min(TURN_SHIFT, room - 1.05 - 0.7)) : 0;
    c = this.turnArc(ea, sA, A, eb, dirB, kb, rOut, B0, shift0, clearOf, minR);
    // no room to ease back within the first half of the street (short blocks), or off the asphalt: on the lane line
    if (shift0 > 0 && (!c.clear || c.sOut > eb.len * 0.5 + 1e-6)) c = this.turnArc(ea, sA, A, eb, dirB, kb, rOut, B0, 0, clearOf, minR);
    this._curve.set(key, c);
    return c;
  }

  // turnCurve's arc with the exit line `shift` m right of the exit lane (see there)
  turnArc(ea, sA, A, eb, dirB, kb, rOut, B0, shift, clearOf, minR = TURN_R) {
    let c;
    const B = { x: B0.x - B0.fz * shift, z: B0.z + B0.fx * shift, fx: B0.fx, fz: B0.fz };
    // after the curve: ease back from the shifted line to the lane centre (smoothstep over TURN_RET, shortened to
    // >= 4 m on a short block)
    const ret = (pts, s0) => {
      if (!shift) return s0;
      const len = Math.max(4, Math.min(TURN_RET, eb.len * 0.5 - s0)), m = Math.ceil(len);
      for (let j = 1; j <= m; j++) {
        const w = j / m, o = shift * (1 - w * w * (3 - 2 * w)), q = this.lanePose(eb, dirB, kb, s0 + (len * j) / m, {});
        pts.push({ x: q.x - q.fz * o, z: q.z + q.fx * o, tx: q.fx, tz: q.fz });
      }
      return s0 + len;
    };
    // C = A + A.f t = B - B.f u (t, u > 0 for a real corner in front of both lanes)
    const den = A.fx * B.fz - A.fz * B.fx; // > 0: a right turn
    const t = Math.abs(den) < 0.08 ? 0 : ((B.x - A.x) * B.fz - (B.z - A.z) * B.fx) / den;
    const u = Math.abs(den) < 0.08 ? 0 : -((B.x - A.x) * A.fz - (B.z - A.z) * A.fx) / den;
    if (!(t > 0 && u > 0 && t < 30 && u < 30)) {
      const dx = B.x - A.x, dz = B.z - A.z, l = Math.hypot(dx, dz) || 1, m = Math.max(2, Math.ceil(l / 0.75)), pts = [];
      for (let k = 0; k <= m; k++) pts.push({ x: A.x + (dx * k) / m, z: A.z + (dz * k) / m, tx: dx / l, tz: dz / l });
      c = { pts, sIn: sA, sOut: ret(pts, rOut), r: 0, shift, clear: true };
      c.clear = clearOf(c);
      return c;
    }
    const cx = A.x + A.fx * t, cz = A.z + A.fz * t;
    const th = Math.acos(Math.max(-1, Math.min(1, A.fx * B.fx + A.fz * B.fz))), tanH = Math.tan(th / 2);
    const sg = Math.sign(den), nx = -A.fz * sg, nz = A.fx * sg; // toward the inside of the turn
    const rFit = Math.min(t, u) / tanH;
    const eIn = Math.max(0, Math.min(TURN_EXT, sA - ea.len * 0.5)), eOut = Math.max(0, Math.min(TURN_EXT, eb.len * 0.5 - rOut));
    // a long vehicle asks for minR; the arc still cannot exceed what fits between A and B (then it is the widest
    // possible, which is the best a long body can do in that box)
    const rTop = Math.min(Math.max(minR, 0.85 * rFit), Math.min(t + eIn, u + eOut) / tanH);
    const build = (r) => {
      const L = r * tanH, pts = [];
      const T1 = { x: cx - A.fx * L, z: cz - A.fz * L };
      if (L < t - 0.05) pts.push({ x: A.x, z: A.z, tx: A.fx, tz: A.fz });
      const ox = T1.x + nx * r, oz = T1.z + nz * r, m = Math.max(2, Math.ceil((r * th) / 0.75));
      for (let k = 0; k <= m; k++) {
        const ph = (th * k) / m, cs = Math.cos(ph), sn = Math.sin(ph);
        pts.push({ x: ox + r * (-nx * cs + A.fx * sn), z: oz + r * (-nz * cs + A.fz * sn), tx: nx * sn + A.fx * cs, tz: nz * sn + A.fz * cs });
      }
      if (L < u - 0.05) pts.push({ x: B.x, z: B.z, tx: B.fx, tz: B.fz });
      return { pts, sIn: sA - Math.max(0, L - t), sOut: ret(pts, rOut + Math.max(0, L - u)), r, shift, clear: true };
    };
    const floor = 0.7 * rFit; // rTop >= 0.85 rFit
    for (let r = rTop; ; r = Math.max(floor, r * 0.92)) {
      c = build(r);
      if (clearOf(c)) break;
      if (r <= floor) { c.clear = false; break; }
    }
    return c;
  }

  /**
   * The lane a car in lane ka of `ea` (dirA) takes on `eb` (dirB): lanes count from the left (k = 0 is the inner
   * lane of a two-way street, the leftmost of a one-way). Straight on and left turns keep their place from the left;
   * a right turn keeps its place from the right, so it ends in the kerbside lane. It used to keep its place from the
   * left on every turn: a right-turner from a one-lane street ended in the far-left lane of a 3-lane one-way, sweeping
   * across it and into the lane the left-turner from the other side was entering (seen: two cars merging onto Howard
   * St side by side, in contact).
   */
  exitLane(ea, dirA, ka, eb, dirB) {
    const C = this._exitLane || (this._exitLane = new Map()), key = `${ea.id}:${dirA}:${ka}:${eb.id}:${dirB}`;
    let k = C.get(key);
    if (k !== undefined) return k;
    const nOut = this.lanesFor(eb, dirB), nIn = this.lanesFor(ea, dirA);
    const a = this.lanePose(ea, dirA, 0, Math.max(0, ea.len - 0.5), {});
    const b = this.lanePose(eb, dirB, 0, Math.min(eb.len, 0.5), {});
    const right = a.fx * b.fz - a.fz * b.fx > 0.5; // turning more than 30 deg right
    k = Math.max(0, Math.min(nOut - 1, right ? nOut - nIn + ka : ka));
    C.set(key, k);
    return k;
  }

  /**
   * Can a car drive from `ea` round the node into `eb` without a wheel leaving the carriageway? Every lane-to-lane
   * junction curve (RoadNet.turnCurve, what traffic drives) must keep its wheel track off the raised sidewalk band.
   * Cached per edge pair: 63 of 3,168 exit pairs city-wide had a lane join cut across a corner kerb (forks of one
   * street, narrow one-lane-per-way ramps); a phantom kerb in the junction throat.
   */
  turnClear(ea, eb, n) {
    this._turn = this._turn || new Map();
    const key = `${ea.id}:${eb.id}:${n}`;
    if (this._turn.has(key)) return this._turn.get(key);
    let ok = true;
    for (const dirA of ea.oneway ? [ea.to === n ? 1 : -1] : [1, -1]) {
      if ((dirA > 0 ? ea.to : ea.from) !== n) continue;
      for (const dirB of eb.oneway ? [eb.from === n ? 1 : -1] : [1, -1]) {
        if ((dirB > 0 ? eb.from : eb.to) !== n) continue;
        for (let ka = 0; ka < this.lanesFor(ea, dirA) && ok; ka++)
          for (let kb = 0; kb < this.lanesFor(eb, dirB) && ok; kb++) if (!this.turnCurve(ea, dirA, ka, eb, dirB, kb).clear) ok = false;
      }
    }
    this._turn.set(key, ok);
    return ok;
  }

  // Edges leaving node n other than `cur`, respecting oneway (an edge may also be a short stub: see nextEdge). A turn
  // whose lane join would leave the carriageway is not offered unless it is the only way on (then traffic keeps it:
  // a stranded car is worse than a wide one).
  exits(n, cur) {
    const all = (this.adj.get(n) || []).filter((e) => e !== cur && (!e.oneway || e.from === n));
    const ok = all.filter((e) => this.turnClear(cur, e, n));
    return ok.length ? ok : all;
  }

  // Dead ends for traffic ('edgeId:dir'): a street travelled in a direction whose far node has no way on (a cul-de-sac
  // or a one-way into a corner), and anything from which only such streets lead on. Traffic never turns into one when
  // there's another way and is never spawned heading into one: there it could only stop, or U-turn — and a U-turn at
  // the end of a narrow alley ran up onto the plaza behind it (measured: cars parked 5-14 m off Natoma's dead end).
  // Fixed point, because the trap of a trap is a trap.
  traps() {
    if (this._traps) return this._traps;
    const set = new Set();
    for (let changed = true; changed;) {
      changed = false;
      for (const e of this.edges) for (const dir of e.oneway ? [1] : [1, -1]) {
        const id = `${e.id}:${dir}`;
        if (set.has(id)) continue;
        const node = dir > 0 ? e.to : e.from;
        const out = this.exits(node, e);
        if (out.every((o) => set.has(`${o.id}:${o.from === node ? 1 : -1}`))) { set.add(id); changed = true; }
      }
    }
    return (this._traps = set);
  }

  // Pick a next edge at node n, not going back along `cur`; respects oneway. Short stubs are valid choices (the
  // junction search walks past them); a dead end (traps) is not, unless it is the only way on. At a dead end itself
  // there is no next edge: null (traffic stops there and is recycled out of view, see LaneAI.advance).
  nextEdge(n, cur, rnd = Math.random()) {
    const traps = this.traps();
    const list = this.exits(n, cur);
    const open = list.filter((e) => !traps.has(`${e.id}:${e.from === n ? 1 : -1}`));
    const pick = open.length ? open : list;
    if (!pick.length) return null;
    const e = pick[Math.floor(rnd * pick.length) % pick.length];
    return { e, dir: e.from === n ? 1 : -1 };
  }

  nodePos(n) { const p = this.nodes.get(n); return p ? { x: p[0], y: p[1], z: p[2] } : null; }

  /**
   * A* route as street legs [{e, dir, s0, s1}] (s along the direction of travel), for a car at (x0, z0) heading
   * (hx, hz) to the point (x1, z1). It starts from where the car is on its street, in the direction
   * it is going: the first leg runs from the car to the junction ahead (or, with a 25 m penalty, back the other way —
   * a turn-round), not from whichever end of the street is nearer, which could be behind the car. `start` ({e, dir})
   * pins the street the car is on (a car crossing a junction box is nearest to whichever street, which flips). The last
   * leg runs on `ext(e, dir)` metres past the target along its street (a number, or a function of the last street and
   * the direction it is driven: so it only runs on the way a moving target is going). One-way rules are
   * ignored (pursuers). Returns { legs, key } or null.
   */
  routeLegs(x0, z0, hx, hz, x1, z1, start = null, ext = 0, maxIter = 4000) {
    let a;
    if (start) {
      const pr = this.project(start.e, x0, z0);
      a = { e: start.e, dir: start.dir, s: start.dir > 0 ? pr.s : start.e.len - pr.s };
    } else {
      const n = this.nearestEdge(x0, z0, 80);
      if (!n) return null;
      const dir = hx * n.dx + hz * n.dz >= 0 ? 1 : -1;
      a = { e: n.e, dir, s: dir > 0 ? n.s : n.e.len - n.s };
    }
    const b = this.nearestEdge(x1, z1, 80);
    if (!b) return null;
    const UTURN = 25, ea = a.e, eb = b.e, extOf = typeof ext === 'function' ? ext : () => ext;
    const nodeAhead = a.dir > 0 ? ea.to : ea.from, nodeBehind = a.dir > 0 ? ea.from : ea.to;
    const goalOf = new Map([[eb.from, { extra: b.s, dir: 1 }], [eb.to, { extra: eb.len - b.s, dir: -1 }]]);
    if (eb.from === eb.to) goalOf.set(eb.from, { extra: b.s, dir: 1 });
    let best = null; // { cost, legs }
    const consider = (cost, legs) => { if (!best || cost < best.cost) best = { cost, legs }; };
    // target on the car's own street: straight ahead, or behind (turn round)
    if (ea === eb) {
      const tS = a.dir > 0 ? b.s : eb.len - b.s;
      if (tS >= a.s) consider(tS - a.s, [{ e: ea, dir: a.dir, s0: a.s, s1: tS + extOf(ea, a.dir) }]);
      else consider(a.s - tS + UTURN, [{ e: ea, dir: -a.dir, s0: ea.len - a.s, s1: ea.len - tS + extOf(ea, -a.dir) }]);
    }
    // through the graph from the junction ahead (or behind, turning round first)
    const g = new Map(), came = new Map(), open = new Map(), first = new Map();
    const h = (n) => { const p = this.nodePos(n); return p ? Math.hypot(p.x - x1, p.z - z1) : 0; };
    const seed = (n, cost, leg) => { if (cost < (g.get(n) ?? Infinity)) { g.set(n, cost); first.set(n, leg); open.set(n, cost + h(n)); } };
    seed(nodeAhead, ea.len - a.s, { e: ea, dir: a.dir, s0: a.s, s1: ea.len });
    seed(nodeBehind, a.s + UTURN, { e: ea, dir: -a.dir, s0: ea.len - a.s, s1: ea.len });
    let it = 0;
    while (open.size && it++ < maxIter) {
      let cur = null, f = Infinity;
      for (const [n, v] of open) if (v < f) { f = v; cur = n; }
      if (best && f >= best.cost) break;
      open.delete(cur);
      const gl = goalOf.get(cur);
      if (gl) {
        const legs = [];
        let n = cur;
        while (came.has(n)) { const c = came.get(n); legs.push({ e: c.e, dir: c.e.from === c.n ? 1 : -1, s0: 0, s1: c.e.len }); n = c.n; }
        legs.push(first.get(n));
        legs.reverse();
        legs.push({ e: eb, dir: gl.dir, s0: 0, s1: gl.extra + extOf(eb, gl.dir) });
        consider(g.get(cur) + gl.extra, legs);
      }
      for (const e of this.adj.get(cur) || []) {
        const nb = e.from === cur ? e.to : e.from;
        const ng = g.get(cur) + e.len;
        if (ng < (g.get(nb) ?? Infinity)) { g.set(nb, ng); came.set(nb, { n: cur, e }); first.delete(nb); open.set(nb, ng + h(nb)); }
      }
    }
    if (!best) return null;
    return { legs: best.legs, key: best.legs.map((l) => `${l.e.id}:${l.dir}`).join(',') };
  }

  randomLaneSpot(rnd = Math.random) {
    const traps = this.traps();
    for (let k = 0; k < 50; k++) {
      const e = this.edges[Math.floor(rnd() * this.edges.length)];
      if (e.len < 30) continue;
      const dir = e.oneway ? 1 : rnd() < 0.5 ? 1 : -1;
      if (traps.has(`${e.id}:${dir}`)) continue; // never spawn a car that can only run into a dead end
      return { e, dir, lane: Math.floor(rnd() * this.lanesFor(e, dir)), s: 10 + rnd() * (e.len - 20) };
    }
    return null;
  }
}
