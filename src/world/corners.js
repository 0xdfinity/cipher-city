// Junction corner geometry (pure: no three.js, no physics, so tools/check can validate it offline).
// Every sidewalk end at a degree>=3 junction is joined to the neighbouring street's sidewalk end, going round the
// node, by curves through the points where their kerb / outer / ramp lines meet. buildStreets raises a kerbed
// corner slab on these curves.
import { WALK_W, LEVEL_SEP } from './dims.js';
import { isInner, isWideMedian } from './band.js';

// The along-street span [s0, s1] that gets a sidewalk slab, or null: clipped at junction radii (the corner kerb takes
// over there) and at dead ends, but run right to the node where the street just continues as another edge (a
// degree-2 node: OSM splits one street into several ways), so the sidewalk joins the next one (joinAt).
export function slabSpan(net, e) {
  const r0 = net.nodeR.get(e.from) || 0, r1 = net.nodeR.get(e.to) || 0;
  const s0 = joinAt(net, e, true) ? 0 : Math.min(e.len / 2, r0 + 1), s1 = joinAt(net, e, false) ? e.len : Math.max(e.len / 2, e.len - r1 - 1);
  return s1 - s0 < 2 ? null : [s0, s1];
}

/**
 * Where a street ends at a degree-2 node and simply continues as one other street (turning by at most ~90 deg), the
 * join: { o, tin, tout, turn } with tin the direction into the node along e and tout the direction out along o.
 * Before, every sidewalk stopped 1 m short of such a node and closed with a kerb face: a 2 m notch of bare ground
 * across the pavement at each of the city's 686 joints (6,900 m2), two of them 60 m ahead of the spawn view.
 */
export function joinAt(net, e, atFrom) {
  const n = atFrom ? e.from : e.to;
  if ((net.deg.get(n) || 0) !== 2) return null;
  const list = net.adj.get(n);
  if (!list || list.length !== 2 || list[0] === list[1]) return null;
  const o = list[0] === e ? list[1] : list[0], P = e.pts, Q = o.pts;
  const a = atFrom ? P[1] : P[P.length - 2], b = atFrom ? P[0] : P[P.length - 1];
  const c = o.from === n ? Q[0] : Q[Q.length - 1], d = o.from === n ? Q[1] : Q[Q.length - 2];
  const li = Math.hypot(b.x - a.x, b.z - a.z) || 1, lo = Math.hypot(d.x - c.x, d.z - c.z) || 1;
  const tin = [(b.x - a.x) / li, (b.z - a.z) / li], tout = [(d.x - c.x) / lo, (d.z - c.z) / lo];
  const turn = Math.acos(Math.max(-1, Math.min(1, tin[0] * tout[0] + tin[1] * tout[1])));
  return turn > 1.6 ? null : { o, tin, tout, turn };
}

// Float slack (m) when a sidewalk edge is built exactly on a carriageway edge: rounding only, not an allowance.
export const ROW_TOL = 0.005;

const cross = (ax, az, bx, bz) => ax * bz - az * bx;
const orient = (a, b, c) => cross(b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]);
function ptSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-12;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}
// Distance between segments a-b and c-d (0 where they cross).
function segSeg(a, b, c, d) {
  const d1 = orient(a, b, c), d2 = orient(a, b, d), d3 = orient(c, d, a), d4 = orient(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(ptSeg(a[0], a[1], c[0], c[1], d[0], d[1]), ptSeg(b[0], b[1], c[0], c[1], d[0], d[1]),
    ptSeg(c[0], c[1], a[0], a[1], b[0], b[1]), ptSeg(d[0], d[1], a[0], a[1], b[0], b[1]));
}
function inTri(p, t) {
  const a = orient(t[0], t[1], p), b = orient(t[1], t[2], p), c = orient(t[2], t[0], p);
  return (a >= 0 && b >= 0 && c >= 0) || (a <= 0 && b <= 0 && c <= 0);
}
const _segs = [];
/**
 * Exact Right-of-Way clearance of a flat piece of ground: the least distance from any point of `poly` (a segment
 * [[x, z], [x, z]] or a triangle / quad, quads taken as two triangles so a slightly bent one is still exact) to any
 * carriageway, i.e. min over the street segments near it of (segment-to-polygon distance - half-width). Negative
 * = that much of it lies on a carriageway. The same measure as RoadNet.rowClearance, over a whole area instead of
 * one point, so no sampling grid can miss a lane passing between its samples.
 * `lvl` ({ e, y }: the piece's own street and height): where that street or the other one is a kept bridge deck
 * (RoadNet edge.deck), the other street counts only within LEVEL_SEP of y there, so the deck's sidewalks are not cut
 * where the street beneath passes under them, nor that street's sidewalks under the deck.
 */
function polyClearance(net, poly, lvl = null) {
  let cx = 0, cz = 0;
  for (const p of poly) { cx += p[0] / poly.length; cz += p[1] / poly.length; }
  let r = 0;
  for (const p of poly) r = Math.max(r, Math.hypot(p[0] - cx, p[1] - cz));
  const tris = poly.length === 4 ? [[poly[0], poly[1], poly[2]], [poly[0], poly[2], poly[3]]] : poly.length === 3 ? [poly] : [];
  let m = 1e9;
  for (const s of net.grid.query(cx, cz, r + 0.01, _segs)) {
    if (lvl && s.e !== lvl.e && (s.e.deck || lvl.e.deck)) {
      const dx = s.bx - s.ax, dz = s.bz - s.az, t = Math.max(0, Math.min(1, ((cx - s.ax) * dx + (cz - s.az) * dz) / (dx * dx + dz * dz || 1e-12)));
      if (Math.abs(s.ay + (s.by - s.ay) * t - lvl.y) > LEVEL_SEP) continue;
    }
    const a = [s.ax, s.az], b = [s.bx, s.bz];
    let d = 1e9;
    for (let i = 0; i < poly.length && d > 0; i++) {
      if (poly.length === 2 && i === 1) break;
      d = Math.min(d, segSeg(a, b, poly[i], poly[(i + 1) % poly.length]));
    }
    for (const t of tris) if (d > 0 && (inTri(a, t) || inTri(b, t))) d = 0;
    m = Math.min(m, d - s.e.half);
  }
  return m;
}

// Does a raised piece (corners a, b, c, d as [x, y, z]) lie on any carriageway at all (beyond float slack)?
export function quadOnRoad(net, a, b, c, d) {
  return polyClearance(net, [[a[0], a[2]], [b[0], b[2]], [c[0], c[2]], [d[0], d[2]]]) < -ROW_TOL;
}

/**
 * Stations along one side of a street's sidewalk span: centreline point (x, y, z) and an offset vector (ox, oz)
 * such that (x + ox * L, z + oz * L) is the point L metres out from the centreline, for any L. Between stations
 * every offset line is a straight chord, and the stations are placed so those chords never cut into the street's
 * own carriageway (the union of round-capped segments RoadNet.rowClearance measures):
 *   - along a segment the offset is its normal, so the chord runs on the carriageway edge;
 *   - on the outside of a bend the edge is an arc round the polyline vertex: stations fan round it at
 *     <= 10 degree steps on the circumscribed polygon (offset 1 / cos(step / 2)), whose chords touch the arc;
 *   - on the inside of a bend the two edges meet at the mitre point: one station there (offset 1 / cos(turn / 2)
 *     along the bisector), and the plain stations that would fold back behind it are dropped.
 */
function sideStations(net, e, s0, s1, side, step = 4, reach = WALK_W + 1.2) {
  const P = e.pts, cum = e.cum, out = [];
  const nrm = (i) => { const a = P[i], b = P[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z) || 1; return [(-(b.z - a.z) / l) * side, ((b.x - a.x) / l) * side]; };
  const at = (s) => { const p = net.sample(e, s, {}); return { x: p.x, y: p.y, z: p.z, ox: -p.dz * side, oz: p.dx * side, s }; };
  // vertices strictly inside the span, with how far plain stations must keep off them
  const verts = [];
  for (let i = 1; i < P.length - 1; i++) {
    if (cum[i] <= s0 + 0.05 || cum[i] >= s1 - 0.05) continue;
    const n0 = nrm(i - 1), n1 = nrm(i);
    const turn = Math.acos(Math.max(-1, Math.min(1, n0[0] * n1[0] + n0[1] * n1[1])));
    if (turn < 1e-3) continue;
    const a = P[i - 1], b = P[i], c = P[i + 1];
    const d1 = [c.x - b.x, c.z - b.z];
    const convex = n0[0] * d1[0] + n0[1] * d1[1] < 0; // the next segment turns away from this side
    verts.push({ i, s: cum[i], n0, n1, turn, convex, a, b, keep: convex ? 0 : (e.half + reach) * Math.tan(Math.min(turn, 2.6) / 2) });
  }
  const plain = [];
  const n = Math.max(1, Math.ceil((s1 - s0) / step));
  for (let k = 0; k <= n; k++) plain.push(s0 + ((s1 - s0) * k) / n);
  for (const v of verts) plain.push(v.s);
  plain.sort((a, b) => a - b);
  for (const s of plain) {
    const v = verts.find((q) => Math.abs(q.s - s) < 1e-9);
    if (v) {
      const b = v.b;
      if (v.convex) {
        const m = Math.max(1, Math.ceil(v.turn / (Math.PI / 18))), dA = v.turn / m;
        const a0 = Math.atan2(v.n0[1], v.n0[0]), a1 = Math.atan2(v.n1[1], v.n1[0]);
        let dir = a1 - a0; while (dir > Math.PI) dir -= 2 * Math.PI; while (dir < -Math.PI) dir += 2 * Math.PI;
        const sg = Math.sign(dir);
        out.push({ x: b.x, y: b.y, z: b.z, ox: v.n0[0], oz: v.n0[1], s });
        for (let k = 0; k < m; k++) {
          const ang = a0 + sg * dA * (k + 0.5), f = 1 / Math.cos(dA / 2);
          out.push({ x: b.x, y: b.y, z: b.z, ox: Math.cos(ang) * f, oz: Math.sin(ang) * f, s });
        }
        out.push({ x: b.x, y: b.y, z: b.z, ox: v.n1[0], oz: v.n1[1], s });
      } else {
        const bx = v.n0[0] + v.n1[0], bz = v.n0[1] + v.n1[1], bl = Math.hypot(bx, bz) || 1, f = 1 / Math.cos(v.turn / 2);
        out.push({ x: b.x, y: b.y, z: b.z, ox: (bx / bl) * f, oz: (bz / bl) * f, s });
      }
      continue;
    }
    // a plain station inside a concave vertex's mitre zone would fold the slab back: skip (keeping the span ends)
    if (s !== s0 && s !== s1 && verts.some((q) => !q.convex && Math.abs(q.s - s) < q.keep)) continue;
    out.push(at(s));
  }
  // span ends at a degree-2 joint: meet the next street's sidewalk the way a bend inside one street does (above), each
  // street taking half: on the outside of the turn a half fan to the bisector, on the inside the shared mitre station
  for (const atFrom of [true, false]) {
    if ((atFrom ? s0 : s1) !== (atFrom ? 0 : e.len)) continue;
    const j = joinAt(net, e, atFrom);
    if (!j || j.turn < 1e-3) continue;
    const end = atFrom ? out[0] : out[out.length - 1];
    const ne = [end.ox, end.oz];
    const sg0 = Math.sign(ne[0] * -j.tin[1] + ne[1] * j.tin[0]) || 1; // this side is sg0 * right of the travel into the node
    const no = [-j.tout[1] * sg0, j.tout[0] * sg0];
    const bx = ne[0] + no[0], bz = ne[1] + no[1], bl = Math.hypot(bx, bz) || 1;
    if (ne[0] * j.tout[0] + ne[1] * j.tout[1] < 0) { // outside of the turn: circumscribed half fan, ending on the bisector
      const half = j.turn / 2, m = Math.max(1, Math.ceil(half / (Math.PI / 18))), dA = half / m;
      const a0 = Math.atan2(ne[1], ne[0]);
      let dir = Math.atan2(bz, bx) - a0; while (dir > Math.PI) dir -= 2 * Math.PI; while (dir < -Math.PI) dir += 2 * Math.PI;
      const fan = [];
      for (let k = 0; k < m; k++) { const ang = a0 + Math.sign(dir) * dA * (k + 0.5), f = 1 / Math.cos(dA / 2); fan.push({ ...end, ox: Math.cos(ang) * f, oz: Math.sin(ang) * f }); }
      fan.push({ ...end, ox: bx / bl, oz: bz / bl });
      if (atFrom) out.unshift(...fan.reverse()); else out.push(...fan);
    } else { // inside: the mitre point both kerb lines meet at; plain stations that would fold back behind it go
      const f = 1 / Math.cos(j.turn / 2), keep = (e.half + reach) * Math.tan(j.turn / 2);
      end.ox = (bx / bl) * f; end.oz = (bz / bl) * f;
      for (let k = out.length - 1; k >= 0; k--) if (out[k] !== end && Math.abs(out[k].s - end.s) < keep && out.length > 2) out.splice(k, 1);
    }
  }
  return out;
}

/**
 * The asphalt the city mesh leaves out on the outside of every bend. Its roads are one straight strip per street
 * segment, so where a street bends the strips part on the outer side and an open wedge of ground (the hex-paved
 * terrain, at road level) reaches from the kerb toward the lane centre — up to ~2 m on South Park's curves, under
 * cars in the lane. RoadNet's carriageway there is the arc round the vertex; these fans fill it, on the same
 * circumscribed stations the kerb follows (sideStations), so asphalt meets kerb with no gap. Bends between two
 * streets at a degree-2 node are filled the same way.
 *
 * Returns [{ c: [x, y, z], a: [x, z], b: [x, z] }] triangles (c = the bend's centreline vertex).
 */
export function roadJoinFans(net) {
  const tris = [];
  const fan = (c, n0, n1, R) => {
    const turn = Math.acos(Math.max(-1, Math.min(1, n0[0] * n1[0] + n0[1] * n1[1])));
    if (turn < 0.01) return;
    const m = Math.max(1, Math.ceil(turn / (Math.PI / 18))), dA = turn / m, f = R / Math.cos(dA / 2);
    const a0 = Math.atan2(n0[1], n0[0]);
    let d = Math.atan2(n1[1], n1[0]) - a0; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
    const sg = Math.sign(d);
    const pts = [[c.x + n0[0] * R, c.z + n0[1] * R]];
    for (let k = 0; k < m; k++) { const ang = a0 + sg * dA * (k + 0.5); pts.push([c.x + Math.cos(ang) * f, c.z + Math.sin(ang) * f]); }
    pts.push([c.x + n1[0] * R, c.z + n1[1] * R]);
    for (let k = 0; k < pts.length - 1; k++) tris.push({ c: [c.x, c.y, c.z], a: pts[k], b: pts[k + 1] });
  };
  // left normal of direction (dx, dz), scaled by side
  const nrm = (dx, dz, side) => { const l = Math.hypot(dx, dz) || 1; return [(-dz / l) * side, (dx / l) * side]; };
  const bend = (c, din, dout, R) => {
    for (const side of [1, -1]) {
      const n0 = nrm(din[0], din[1], side), n1 = nrm(dout[0], dout[1], side);
      if (n0[0] * dout[0] + n0[1] * dout[1] < 0) fan(c, n0, n1, R); // outside of the bend on this side
    }
  };
  for (const e of net.edges) {
    const P = e.pts;
    for (let i = 1; i < P.length - 1; i++) bend(P[i], [P[i].x - P[i - 1].x, P[i].z - P[i - 1].z], [P[i + 1].x - P[i].x, P[i + 1].z - P[i].z], e.half);
  }
  for (const [nid, list] of net.adj) {
    if ((net.deg.get(nid) || 0) !== 2 || list.length !== 2 || list[0] === list[1]) continue;
    // direction into the node along the first street, then out of it along the second
    const into = (e) => { const P = e.pts, atTo = e.to === nid; const a = atTo ? P[P.length - 2] : P[1], b = atTo ? P[P.length - 1] : P[0]; return [b.x - a.x, b.z - a.z, b]; };
    const [ix, iz, c] = into(list[0]), [ox, oz] = into(list[1]);
    bend(c, [ix, iz], [-ox, -oz], Math.max(list[0].half, list[1].half));
  }
  return tris;
}

/**
 * Asphalt up to the corner kerb. A corner's kerb is a curve inside the square corner where the two carriageways meet
 * (the apex), up to ~1 m off it; the city mesh's road strips stop at the carriageway edges, so the crescent between
 * them showed bare hex terrain at road level right where cars turn (3,240 m2 within 1 m of a lane edge at junctions).
 * Each kerb chord gets a triangle to the apex, which lies on the carriageway edge on the road side of the curve, so
 * the fill reaches exactly from the asphalt to the kerb face and never past it. Same format as roadJoinFans.
 */
export function cornerFills(net, corners) {
  const tris = [];
  for (const c of corners) {
    const A = c.apex;
    if (!A || net.rowClearance(A.x, A.z) > 0.05) continue; // a near-parallel meet: no square corner to fill
    for (let k = 0; k < c.kerb.length - 1; k++) {
      const a = c.kerb[k], b = c.kerb[k + 1];
      if (Math.abs((a.x - A.x) * (b.z - A.z) - (a.z - A.z) * (b.x - A.x)) < 1e-4) continue; // degenerate
      tris.push({ c: [A.x, A.y, A.z], a: [a.x, a.z], b: [b.x, b.z] });
    }
  }
  return tris;
}

export const lerpSt = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t, ox: a.ox + (b.ox - a.ox) * t, oz: a.oz + (b.oz - a.oz) * t });
export const offPt = (st, L) => [st.x + st.ox * L, st.z + st.oz * L];

// The parts [t0, t1] of the band L0..L1 between stations a and b that lie off every carriageway: the whole piece if
// it is clear, else halves tried recursively down to 1/16 of it (0.25 m for a 4 m piece); touching parts merged.
function clearParts(net, a, b, L0, L1, side, depth = 4, e = null) {
  const parts = [];
  const rec = (t0, t1, d) => {
    const A = lerpSt(a, b, t0), B = lerpSt(a, b, t1);
    const q = [offPt(A, L0), offPt(B, L0), offPt(B, L1), offPt(A, L1)];
    // folded (inner edge running backwards, e.g. a mitre on a very short segment): not built
    const ok = [orient(q[0], q[1], q[2]), orient(q[0], q[2], q[3]), orient(q[0], q[1], q[3]), orient(q[1], q[2], q[3])].every((o) => o * side > 1e-6);
    if (ok && polyClearance(net, q, e && { e, y: (A.y + B.y) / 2 }) >= -ROW_TOL) {
      const last = parts[parts.length - 1];
      if (last && Math.abs(last[1] - t0) < 1e-9) last[1] = t1; else parts.push([t0, t1]);
      return;
    }
    if (!ok && d === depth) return; // a fold is a fold at any scale
    if (d === 0) return;
    const m = (t0 + t1) / 2;
    rec(t0, m, d - 1); rec(m, t1, d - 1);
  };
  rec(0, 1, depth);
  return parts;
}

/**
 * The raised sidewalk along every street, as pure geometry (no three.js / physics, so tools/check can rebuild and
 * re-measure exactly what the game builds). Each side of each slab span is cut into pieces between stations
 * (sideStations); every piece of slab (kerb line e.half .. e.half + WALK_W) and of the ramp behind it (.. + 1.2 m)
 * is kept only where it lies off every carriageway (polyClearance >= -ROW_TOL): a piece that runs onto another
 * street's lanes is trimmed to the parts that don't, not dropped whole and not kept with an allowance.
 *
 * Returns { sides: [{ e, side, stations, runs: [[{ a, b, ramp: [[t0, t1]...] }...]...] }], stats }
 * where a and b are stations (interpolated where a piece was trimmed) and runs are unbroken stretches of slab.
 */
export function sidewalkPieces(net) {
  const sides = [];
  const stats = { pieces: 0, slabM2: 0, cutM2: 0, rampM2: 0 };
  const area = (a, b, L0, L1) => { const q = [offPt(a, L0), offPt(b, L0), offPt(b, L1), offPt(a, L1)]; return Math.abs(orient(q[0], q[1], q[2]) + orient(q[0], q[2], q[3])) / 2; };
  for (const e of net.edges) {
    const span = slabSpan(net, e);
    if (!span) continue;
    for (const side of [1, -1]) {
      const st = sideStations(net, e, span[0], span[1], side);
      const inner = e.half, outer = e.half + WALK_W;
      const runs = [];
      let run = null;
      for (let k = 0; k < st.length - 1; k++) {
        const a = st[k], b = st[k + 1];
        const full = area(a, b, inner, outer);
        const parts = clearParts(net, a, b, inner, outer, side, 4, e);
        let kept = 0;
        for (const [t0, t1] of parts) {
          const A = lerpSt(a, b, t0), B = lerpSt(a, b, t1);
          // no sidewalk in a dual carriageway's median: the two halves are one corridor, sidewalks outside only
          if (isInner(net, e, side, net.project(e, (A.x + B.x) / 2, (A.z + B.z) / 2).s)) { if (run) run.joinable = false; stats.cutM2 += area(A, B, inner, outer); stats.medianM2 = (stats.medianM2 || 0) + area(A, B, inner, outer); continue; }
          A.atSpan = k === 0 && t0 === 0 ? 'start' : null; B.atSpan = k === st.length - 2 && t1 === 1 ? 'end' : null;
          const ramp = clearParts(net, A, B, outer, outer + 1.2, side, 3, e);
          const piece = { a: A, b: B, ramp };
          if (run && t0 === 0 && run.joinable) run.list.push(piece);
          else { run = { list: [piece] }; runs.push(run); }
          run.joinable = t1 === 1;
          kept += area(A, B, inner, outer);
          for (const [r0, r1] of ramp) stats.rampM2 += area(lerpSt(A, B, r0), lerpSt(A, B, r1), outer, outer + 1.2);
          stats.pieces++;
        }
        if (!parts.length || parts[parts.length - 1][1] !== 1) { if (run) run.joinable = false; }
        stats.slabM2 += kept; stats.cutM2 += Math.max(0, full - kept);
      }
      sides.push({ e, side, stations: st, runs: runs.map((r) => r.list) });
    }
  }
  return { sides, stats };
}

// Identifies one sidewalk end: street, which end, which side.
export const endKey = (e, atFrom, side) => `${e.id}:${atFrom ? 'f' : 't'}:${side}`;

// Quadratic bezier p -> q through control point c, sampled at n+1 points (t = 0..1).
function bez(p, c, q, n) {
  const out = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n, u = 1 - t;
    out.push({ x: u * u * p.x + 2 * u * t * c.x + t * t * q.x, z: u * u * p.z + 2 * u * t * c.z + t * t * q.z, t });
  }
  return out;
}

// Where line (p + s*dp) meets line (q + s*dq); the midpoint for near-parallel or far-off meets (straight run).
function meet(p, dp, q, dq) {
  const den = dp.x * dq.z - dp.z * dq.x;
  if (Math.abs(den) > 0.08) {
    const t = ((q.x - p.x) * dq.z - (q.z - p.z) * dq.x) / den;
    if (t >= 0 && t <= 25) return { x: p.x + dp.x * t, z: p.z + dp.z * t };
  }
  return { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 };
}

/**
 * Builds the corner kerbs for every junction.
 *
 * A corner is kept only where no part of its raised slab — sampled across its whole area, not just its edges —
 * sits on any carriageway (a slab there would be a step across another street's lanes). When part of a corner runs
 * onto another street's lanes (skewed junctions, merges, short connectors) only that part is dropped: the rest is
 * kept as one or more pieces that run on from the sidewalk ends, so the kerb goes round the corner wherever it
 * fits. A corner with no usable stretch at all is skipped (open paving).
 *
 * Args:
 *   net: RoadNet (edges, nodes, deg, nodeR, sample, rowClearance).
 *
 * Returns:
 *   { corners: [{ kerb, outer, ramp, keys }], skipped } — each curve a list of {x, z, y, t} with the same
 *   sample count; keys are the endKey()s of the sidewalk ends this piece runs on from (one or both).
 */
export function cornerKerbs(net) {
  if (net._cornerKerbs) return net._cornerKerbs; // built once per RoadNet: the street mesh and the asphalt fill share it
  const ends = new Map(); // node id -> sidewalk ends at that node
  for (const e of net.edges) {
    const span = slabSpan(net, e);
    if (!span) continue;
    for (const [atFrom, s] of [[true, span[0]], [false, span[1]]]) {
      const a = net.sample(e, s, {});
      const nid = atFrom ? e.from : e.to;
      const d = atFrom ? { x: -a.dx, z: -a.dz } : { x: a.dx, z: a.dz }; // along the road, toward the node
      for (const side of [1, -1]) {
        // dual carriageway: this edge faces its other half across the median; a wide median keeps its nose corner
        if (isInner(net, e, side, s) && !isWideMedian(net, e, side, s)) continue;
        const nx = -a.dz * side, nz = a.dx * side; // outward normal for this side
        const at = (L) => ({ x: a.x + nx * L, z: a.z + nz * L, y: a.y });
        if (!ends.has(nid)) ends.set(nid, []);
        ends.get(nid).push({
          e, d, key: endKey(e, atFrom, side),
          kerb: at(e.half), outer: at(e.half + WALK_W), ramp: at(e.half + WALK_W + 1.2),
        });
      }
    }
  }
  const corners = [];
  let skipped = 0;
  for (const [nid, list] of ends) {
    if ((net.deg.get(nid) || 0) < 3 || list.length < 4) continue;
    const node = net.nodes.get(nid);
    if (!node) continue;
    // order sidewalk ends by angle round the node: the two ends of one street are adjacent (its carriageway lies
    // between them); the gaps between different streets are the corners
    const ang = (p) => Math.atan2(p.kerb.x - node[0], p.kerb.z - node[2]);
    const sorted = [...list].sort((p, q) => ang(p) - ang(q));
    for (let i = 0; i < sorted.length; i++) {
      const p = sorted[i], q = sorted[(i + 1) % sorted.length];
      if (p.e === q.e) continue;
      // A fork where one way splits in two, or the two halves of a divided street, has no street corner between its
      // own carriageways: a raised triangle there is what a car turning across the fork hits. A same-name THROUGH
      // continuation at a degree-3 junction is different: its outside kerbs still need the ordinary corner and fill.
      // Both end directions point toward the node, so an entering / leaving through pair has end directions opposed
      // within ~45 deg of straight (dot < -0.7); a divided street's U-shaped nose has parallel ones.
      const enterLeave = (p.e.to === nid && q.e.from === nid) || (q.e.to === nid && p.e.from === nid);
      const through = enterLeave && p.d.x * q.d.x + p.d.z * q.d.z < -0.7;
      if (!through && p.e.name && p.e.name === q.e.name && Math.abs(p.e.half - q.e.half) < 0.05) continue;
      let span = ang(q) - ang(p); if (span <= 0) span += Math.PI * 2;
      if (span > Math.PI * 1.6) { skipped++; continue; }
      const kc = meet(p.kerb, p.d, q.kerb, q.d);
      const len = Math.hypot(kc.x - p.kerb.x, kc.z - p.kerb.z) + Math.hypot(q.kerb.x - kc.x, q.kerb.z - kc.z);
      const n = Math.max(2, Math.ceil(len / 1.5));
      const curve = (k) => bez(p[k], meet(p[k], p.d, q[k], q.d), q[k], n).map((c) => ({ ...c, y: (1 - c.t) * p[k].y + c.t * q[k].y }));
      const kerb = curve('kerb'), outer = curve('outer'), ramp = curve('ramp');
      fitKerb(net, kerb, outer);
      // per-cell clearance: a cell either fits or not, so a corner half on another street keeps the half that fits
      const ok = [];
      for (let k = 0; k < n; k++) ok.push(cellClear(net, kerb, outer, k));
      const apex = { x: kc.x, z: kc.z, y: (p.kerb.y + q.kerb.y) / 2 }; // where the two kerb lines meet: the carriageway's corner
      if (ok.every(Boolean)) { corners.push({ kerb, outer, ramp, keys: [p.key, q.key], apex }); continue; }
      // keep only runs of clear cells that run on from a sidewalk end; a mid-corner island joins neither
      // sidewalk, so it is dropped rather than left standing in the junction mouth
      let kept = 0;
      for (let k = 0; k < n;) {
        let j = k; while (j + 1 < n && ok[j + 1] === ok[k]) j++;
        if (ok[k]) {
          const keys = [];
          if (k === 0) keys.push(p.key);
          if (j === n - 1) keys.push(q.key);
          if (keys.length) {
            const cut = (c) => c.slice(k, j + 2);
            corners.push({ kerb: cut(kerb), outer: cut(outer), ramp: cut(ramp), keys, apex });
            kept++;
          }
        }
        k = j + 1;
      }
      if (!kept) skipped++;
    }
  }
  return (net._cornerKerbs = { corners, skipped });
}

// The corner's kerb curve is a bezier between two kerb lines; where a junction's round end caps or a skewed street
// bulge past it, it dips onto the carriageway (up to 0.3 m). Each kerb sample is moved out toward its outer sample
// just far enough to stand on the carriageway edge (at most 1 m, keeping >= 2.6 m of slab), then any chord that
// still cuts in is moved out by its own depth: the kerb follows the edge of the road instead of crossing it.
function fitKerb(net, kerb, outer) {
  const left = kerb.map(() => 1.0); // metres each sample may still move
  const push = (k, d) => {
    const p = kerb[k], o = outer[k], L = Math.hypot(o.x - p.x, o.z - p.z) || 1;
    const m = Math.min(d, left[k]);
    if (m <= 1e-6) return false;
    p.x += ((o.x - p.x) / L) * m; p.z += ((o.z - p.z) / L) * m; left[k] -= m;
    return true;
  };
  for (let k = 0; k < kerb.length; k++) {
    for (let it = 0; it < 6; it++) {
      const r = net.rowClearance(kerb[k].x, kerb[k].z);
      if (r >= 0 || !push(k, -r + 0.002)) break;
    }
  }
  for (let it = 0; it < 4; it++) {
    let any = false;
    for (let k = 0; k < kerb.length - 1; k++) {
      const r = polyClearance(net, [[kerb[k].x, kerb[k].z], [kerb[k + 1].x, kerb[k + 1].z]]);
      if (r < -ROW_TOL) { push(k, -r + 0.002); push(k + 1, -r + 0.002); any = true; }
    }
    if (!any) break;
  }
}

// One cell (samples k..k+1) of a corner: the slab between the kerb and outer curves, as built (straight chords
// between the samples), may not lie on any carriageway at all (exact polyClearance, float slack only).
function cellClear(net, kerb, outer, k) {
  return polyClearance(net, [[kerb[k].x, kerb[k].z], [kerb[k + 1].x, kerb[k + 1].z], [outer[k + 1].x, outer[k + 1].z], [outer[k].x, outer[k].z]]) >= -ROW_TOL;
}
