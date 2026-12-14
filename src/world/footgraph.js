// Pedestrian walk graph (pure data, no rendering — testable in Node): paths.json sidewalk and crossing footways,
// plus kerbside walk lines derived from streets.json where a street has no mapped sidewalk, on the band's walk line.
import { ZONE, isInner } from './band.js';
export class FootGraph {
  constructor(paths, net) {
    const nodes = Array.isArray(paths.nodes) ? new Map(paths.nodes) : new Map(Object.entries(paths.nodes));
    this.nodes = nodes; this.edges = []; this.adj = new Map();
    for (const e of paths.edges) {
      if (e.class !== 'footway' || !e.polyline || e.polyline.length < 2) continue;
      if (e.indoor || e.tunnel || e.layer || e.bridge) continue;
      if (e.footway !== 'sidewalk' && e.footway !== 'crossing') continue;
      const pts = e.polyline.map((p) => ({ x: p[0], z: p[2] }));
      // skip footways that pass through buildings
      let bad = false;
      for (let i = 0; i < pts.length - 1 && !bad; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2, mz = (pts[i].z + pts[i + 1].z) / 2;
        if (net.insideBuilding(mx, mz, 0.3) || net.insideBuilding(pts[i].x, pts[i].z, 0.3)) bad = true;
      }
      if (bad) continue;
      let L = 0; const cum = [0];
      for (let i = 1; i < pts.length; i++) { L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z); cum.push(L); }
      const edge = { from: e.from, to: e.to, pts, cum, len: L, crossing: e.footway === 'crossing' };
      if (L < 1) continue;
      this.edges.push(edge);
      for (const n of [e.from, e.to]) { if (!this.adj.has(n)) this.adj.set(n, []); this.adj.get(n).push(edge); }
    }
    // Streets tagged with sidewalks but without a mapped footway nearby get a kerbside walk line
    // (middle of the curbed sidewalk); its ends join the nearest footway node when one is close.
    const nodeList = [...this.adj.keys()].map((k) => ({ k, p: nodes.get(k) })).filter((n) => n.p);
    const nearNode = (x, z, r) => { let b = null, bd = r; for (const n of nodeList) { const d = Math.hypot(n.p[0] - x, n.p[2] - z); if (d < bd) { bd = d; b = n.k; } } return b; };
    for (const se of net.edges) {
      if (se.len < 20 || se.cls === 'service') continue;
      for (const side of [1, -1]) {
        const pts = [];
        const n = Math.max(2, Math.ceil(se.len / 6));
        let bad = 0;
        let inMedian = 0;
        for (let k = 0; k <= n; k++) {
          const s = (se.len * k) / n, q = net.sample(se, s, {});
          const x = q.x - q.dz * side * (se.half + ZONE.walk), z = q.z + q.dx * side * (se.half + ZONE.walk);
          if (net.insideBuilding(x, z, 0.3)) bad++;
          if (isInner(net, se, side, s)) inMedian++; // the fringe of a dual carriageway's median is not a pavement
          pts.push({ x, z });
        }
        if (bad > 0 || inMedian > n / 4) continue;
        const mid = pts[Math.floor(pts.length / 2)];
        if (this.edges.some((e) => !e.crossing && e.pts.some((p) => Math.hypot(p.x - mid.x, p.z - mid.z) < 3.5))) continue;
        let L = 0; const cum = [0];
        for (let i = 1; i < pts.length; i++) { L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z); cum.push(L); }
        const a = pts[0], b = pts[pts.length - 1];
        const from = nearNode(a.x, a.z, 8) || `kerb:${se.id}:${side}:a`, to = nearNode(b.x, b.z, 8) || `kerb:${se.id}:${side}:b`;
        const edge = { from, to, pts, cum, len: L, crossing: false, kerb: true };
        this.edges.push(edge);
        for (const nn of [from, to]) { if (!this.adj.has(nn)) this.adj.set(nn, []); this.adj.get(nn).push(edge); }
      }
    }
    this.splitAtCarriageways(net);
    this.sidewalks = this.edges.filter((e) => !e.crossing && e.len > 12);
  }

  /**
   * Splits every walk line where it runs over a carriageway. Measured before: 8.3 % of non-crossing walk length was
   * on a carriageway (the kerbside lines run the full street length, straight through the next junction; some
   * mapped sidewalks cross junction mouths), and 1,158 of 2,735 sidewalk stretches used to spawn and park loiterers
   * had some — so people stood in the middle of junctions. The on-road part of a line becomes a crossing (walked
   * across, never spawned or loitered on, people wait there for cars); the pavement parts stay sidewalks.
   */
  splitAtCarriageways(net) {
    const out = [], adj = new Map();
    const link = (e) => { out.push(e); for (const n of [e.from, e.to]) { if (!adj.has(n)) adj.set(n, []); adj.get(n).push(e); } };
    const make = (from, to, pts, crossing, kerb) => {
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
      return { from, to, pts, cum, len: cum[cum.length - 1], crossing, kerb };
    };
    let uid = 0;
    for (const e of this.edges) {
      if (e.crossing) { link(e); continue; }
      // resample at ~1 m and classify each point: on a carriageway (more than 0.3 m inside its edge line) or not
      const n = Math.max(1, Math.ceil(e.len)), P = [], road = [];
      for (let k = 0; k <= n; k++) { const p = this.sample(e, (e.len * k) / n, {}); P.push(p); road.push(net.rowClearance(p.x, p.z) < -0.3); }
      // ignore flickers shorter than 2 m (a kerb corner clipped by a curve)
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i <= n;) {
          let j = i; while (j + 1 <= n && road[j + 1] === road[i]) j++;
          if (j - i + 1 < 2 && (i > 0 || j < n)) { const v = i > 0 ? road[i - 1] : road[j + 1]; for (let k = i; k <= j; k++) road[k] = v; }
          i = j + 1;
        }
      }
      if (!road.includes(true)) { link(e); continue; }
      if (!road.includes(false)) { link({ ...e, crossing: true }); continue; }
      const id = uid++;
      let start = 0, from = e.from, part = 0;
      for (let i = 1; i <= n; i++) {
        if (i < n && road[i] === road[start]) continue;
        const to = i === n ? e.to : `split:${id}:${part++}`;
        const pts = P.slice(start, i + 1).map((p) => ({ x: p.x, z: p.z }));
        if (pts.length >= 2) link(make(from, to, pts, road[start], e.kerb));
        from = to; start = i;
      }
    }
    this.edges = out; this.adj = adj;
  }
  // nearest sidewalk point (not a crossing): { e, s, d }
  nearest(x, z) {
    let best = null;
    for (const e of this.sidewalks) {
      for (let i = 0; i < e.pts.length - 1; i++) {
        const a = e.pts[i], b = e.pts[i + 1], dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2));
        const d = Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
        if (!best || d < best.d) best = { e, s: e.cum[i] + t * (e.cum[i + 1] - e.cum[i]), d };
      }
    }
    return best;
  }
  sample(e, s, out) {
    s = Math.max(0, Math.min(e.len, s));
    let i = 1; while (i < e.cum.length - 1 && e.cum[i] < s) i++;
    const a = e.pts[i - 1], b = e.pts[i]; const seg = e.cum[i] - e.cum[i - 1] || 1; const t = (s - e.cum[i - 1]) / seg;
    out.x = a.x + (b.x - a.x) * t; out.z = a.z + (b.z - a.z) * t;
    return out;
  }
}

