// Drivable decks for the street bridges gradeSep.js keeps (Harrison Street over Beale Street). The city mesh's own
// bridge ribbon is stripped with the freeway decks (city.js), which left a pit; this lays a new deck along the
// bridge edge at its street-data height instead:
//   - the deck top (carriageway + sidewalk band + the sidewalk's back ramp) is appended to the city's roads mesh, so
//     it is asphalt, the same draw call and part of the road collider that kerbs, fills and wheels stand on;
//   - parapets, fascia, underside, abutments and piers are one concrete mesh with its own static collider.
// The deck runs a few metres past each end onto the street it continues, easing from the ribbon height found there
// to the street data, so there is no lip where the bridge starts. Nothing is built on or over the carriageway or
// sidewalk of a street below: piers and abutments keep clear of them.
import * as THREE from 'three';
import { WALK_W, LEVEL_SEP } from './dims.js';
import { drivableEdge } from './roadnet.js';

/** Deck thickness under the road surface (m). */
const DECK_T = 1.2;
/** Parapet height above the deck and thickness (m). */
const PARAPET_H = 1.0, PARAPET_W = 0.35;
/** How far the deck runs on past each end of the bridge edge (m), and its station spacing. */
const EXT = 3, STEP = 3;
/** Pier spacing along the deck and square size (m). */
const PIER_EVERY = 12, PIER_W = 1.0;

/** Half-width of a street's band: carriageway, sidewalk slab and the slab's 1.2 m back ramp. */
const bandHalf = (e) => (e.width_m || 8) / 2 + WALK_W + 1.2;
/** Half-width of the deck top: the street band plus a 0.5 m margin to the parapet. */
export const deckHalf = (e) => bandHalf(e) + 0.5;

// Height of the road ribbon (world triangles) at (x, z) closest to y within win, or null.
function ribbonAt(pos, idx, x, z, y, win = 1.5) {
  let best = null;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ax = pos[a], az = pos[a + 2], bx = pos[b], bz = pos[b + 2], cx = pos[c], cz = pos[c + 2];
    if (x < Math.min(ax, bx, cx) || x > Math.max(ax, bx, cx) || z < Math.min(az, bz, cz) || z > Math.max(az, bz, cz)) continue;
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(d) < 1e-9) continue;
    const w0 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d, w1 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d, w2 = 1 - w0 - w1;
    if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
    const h = w0 * pos[a + 1] + w1 * pos[b + 1] + w2 * pos[c + 1];
    if (Math.abs(h - y) <= win && (best === null || Math.abs(h - y) < Math.abs(best - y))) best = h;
  }
  return best;
}

// Stations along a bridge edge from -EXT to len + EXT: centre (x, y, z), unit tangent (dx, dz), s, and the deck
// half-width there (tapering to the carriageway's on the run-on past each end).
function stations(e, ribbonY, W) {
  const P = e.polyline, half = (e.width_m || 8) / 2;
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][2] - P[i - 1][2]));
  const L = cum[cum.length - 1];
  const at = (s) => {
    const sc = Math.max(0, Math.min(L, s));
    let i = 1;
    while (i < cum.length - 1 && cum[i] < sc) i++;
    const a = P[i - 1], b = P[i], l = cum[i] - cum[i - 1] || 1, t = (sc - cum[i - 1]) / l;
    const dx = (b[0] - a[0]) / l, dz = (b[2] - a[2]) / l;
    const over = s - sc; // past an end: straight on along the end segment
    return { x: a[0] + (b[0] - a[0]) * t + dx * over, y: a[1] + (b[1] - a[1]) * t, z: a[2] + (b[2] - a[2]) * t + dz * over, dx, dz, s };
  };
  const ss = [];
  for (let s = -EXT; s < L + EXT - 0.5; s += STEP) ss.push(s);
  for (const s of [0, L]) if (!ss.some((q) => Math.abs(q - s) < 0.5)) ss.push(s);
  ss.push(L + EXT);
  ss.sort((a, b) => a - b);
  const tip = [at(-EXT), at(L + EXT)];
  const tipY = tip.map((p, k) => ribbonY(p.x, p.z, k ? P[P.length - 1][1] : P[0][1]));
  return {
    L,
    list: ss.map((s) => {
      const p = at(s);
      if (s < 0 || s > L) {
        const k = s < 0 ? 0 : 1, u = (s < 0 ? -s : s - L) / EXT; // 0 at the bridge end, 1 at the tip
        const y0 = k ? P[P.length - 1][1] : P[0][1];
        p.y = y0 + ((tipY[k] ?? y0) - 0.01 - y0) * u;
        p.w = W + (half - W) * u;
      } else p.w = W;
      return p;
    }),
  };
}

/**
 * Builds the decks for the kept bridges.
 *
 * Args:
 *   bridges: gradeSep.js findStreetOverpasses() entries ({ edge, crossings }).
 *   roads: the city's roads mesh, after the elevated strip (the deck top is appended to its geometry).
 *   ts: city.js terrain sampler ({ height(x, z) }), for pier and abutment feet.
 *   streets: streets.json, for the surface streets piers and abutments keep off.
 *
 * Returns { geometry (the structure, world space; null without bridges), positions, indices (its collider), stats }.
 */
export function buildBridgeDecks(bridges, roads, ts, streets) {
  const stats = { decks: 0, deckTris: 0, piers: 0, piersSkipped: 0, abutments: 0, runOnEase: 0 };
  if (!bridges.length) return { geometry: null, positions: null, indices: null, stats };
  roads.updateWorldMatrix(true, false);
  const g = roads.geometry, gp = g.attributes.position, mw = roads.matrixWorld, v = new THREE.Vector3();
  const wpos = new Float32Array(gp.count * 3);
  for (let i = 0; i < gp.count; i++) { v.fromBufferAttribute(gp, i).applyMatrix4(mw); wpos[i * 3] = v.x; wpos[i * 3 + 1] = v.y; wpos[i * 3 + 2] = v.z; }
  const widx = g.index ? g.index.array : Uint32Array.from({ length: gp.count }, (_, i) => i);
  const ribbonY = (x, z, y) => ribbonAt(wpos, widx, x, z, y);
  // surface streets (RoadNet's, no decks) passing under the deck (more than LEVEL_SEP below deckY there): a pier or
  // abutment may not stand on their carriageway or sidewalk band. The street the deck continues is at deck level.
  const surface = streets.edges.filter((e) => drivableEdge(e) && !e.drivableBridge && e.polyline && e.polyline.length >= 2);
  const onStreet = (x, z, pad, deckY) => surface.some((e) => {
    const keep = bandHalf(e) + pad;
    for (let i = 1; i < e.polyline.length; i++) {
      const a = e.polyline[i - 1], b = e.polyline[i], dx = b[0] - a[0], dz = b[2] - a[2];
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1e-12)));
      if (a[1] + (b[1] - a[1]) * t > deckY - LEVEL_SEP) continue;
      if (Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z) < keep) return true;
    }
    return false;
  });
  const top = []; // deck-top triangles, world [x, y, z] x 3
  const S = []; // structure triangles
  const tri = (out, a, b, c) => out.push(a, b, c);
  const quad = (out, a, b, c, d) => { tri(out, a, b, c); tri(out, a, c, d); };
  for (const { edge: e } of bridges) {
    const W = deckHalf(e), { L, list } = stations(e, ribbonY, W);
    stats.decks++;
    const rgt = (p, off, y) => [p.x - p.dz * off, y, p.z + p.dx * off]; // + = right of from->to
    // how far the run-on eases from the ribbon at its tip to the street data at the bridge end
    for (const end of [list[0], list[list.length - 1]]) {
      const y0 = end.s < 0 ? e.polyline[0][1] : e.polyline[e.polyline.length - 1][1];
      stats.runOnEase = Math.max(stats.runOnEase, Math.abs(end.y + 0.01 - y0));
    }
    for (let k = 0; k < list.length - 1; k++) {
      const a = list[k], b = list[k + 1];
      // deck top, wound to face up
      quad(top, rgt(a, -a.w, a.y), rgt(a, a.w, a.y), rgt(b, b.w, b.y), rgt(b, -b.w, b.y));
      if (a.s < -1e-6 || b.s > L + 1e-6) continue; // run-on: ground under it, no structure
      for (const sd of [-1, 1]) {
        const iA = rgt(a, sd * W, a.y), iB = rgt(b, sd * W, b.y);
        const oA = rgt(a, sd * (W + PARAPET_W), a.y), oB = rgt(b, sd * (W + PARAPET_W), b.y);
        const up = (p) => [p[0], p[1] + PARAPET_H, p[2]], dn = (p) => [p[0], p[1] - DECK_T, p[2]];
        quad(S, iA, iB, up(iB), up(iA)); // parapet inner face
        quad(S, up(iA), up(iB), up(oB), up(oA)); // parapet top
        quad(S, up(oA), up(oB), dn(oB), dn(oA)); // parapet outer face + deck fascia
      }
      // underside
      quad(S, rgt(a, -(W + PARAPET_W), a.y - DECK_T), rgt(b, -(W + PARAPET_W), b.y - DECK_T), rgt(b, W + PARAPET_W, b.y - DECK_T), rgt(a, W + PARAPET_W, a.y - DECK_T));
    }
    // parapet end caps, and an abutment wall under each end down to the ground in front of it, where that ground drops
    const ends = [list.find((p) => Math.abs(p.s) < 1e-6), list.find((p) => Math.abs(p.s - L) < 1e-6)];
    for (const [k, p] of ends.entries()) {
      const into = k ? -1 : 1; // toward the span
      for (const sd of [-1, 1]) {
        const i0 = rgt(p, sd * W, p.y), o0 = rgt(p, sd * (W + PARAPET_W), p.y);
        quad(S, i0, o0, [o0[0], o0[1] + PARAPET_H, o0[2]], [i0[0], i0[1] + PARAPET_H, i0[2]]);
      }
      let low = Infinity;
      for (let off = -(W + PARAPET_W); off <= W + PARAPET_W + 1e-6; off += (W + PARAPET_W) / 4) {
        const q = rgt({ x: p.x + p.dx * into * 2, z: p.z + p.dz * into * 2, dx: p.dx, dz: p.dz }, off, 0);
        const h = ts.height(q[0], q[2]);
        if (h !== null) low = Math.min(low, h);
      }
      const yb = low - 0.5, yt = p.y - DECK_T;
      const A = rgt(p, -(W + PARAPET_W), 0), B = rgt(p, W + PARAPET_W, 0);
      if (!(yb < yt - 0.3) || [A, B, [p.x, 0, p.z]].some((q) => onStreet(q[0], q[2], 0.5, p.y))) continue;
      quad(S, [A[0], yt, A[2]], [B[0], yt, B[2]], [B[0], yb, B[2]], [A[0], yb, A[2]]);
      // a 0.8 m thick wall: back face too, so it reads solid from either side
      const bx = p.dx * -into * 0.8, bz = p.dz * -into * 0.8;
      quad(S, [A[0] + bx, yt, A[2] + bz], [B[0] + bx, yt, B[2] + bz], [B[0] + bx, yb, B[2] + bz], [A[0] + bx, yb, A[2] + bz]);
      stats.abutments++;
    }
    // piers: pairs under the deck edges, every PIER_EVERY m, where there is room and no street below
    const n = Math.floor(L / PIER_EVERY);
    for (let j = 1; j <= n; j++) {
      const s = (j * L) / (n + 1), p = list.reduce((best, q) => (Math.abs(q.s - s) < Math.abs(best.s - s) ? q : best));
      for (const sd of [-1, 1]) {
        const c = rgt(p, sd * (W - 1.5), 0), foot = ts.height(c[0], c[2]), yt = p.y - DECK_T;
        if (foot === null || foot > yt - 1 || onStreet(c[0], c[2], PIER_W, p.y)) { stats.piersSkipped++; continue; }
        const h = PIER_W / 2, yb = foot - 0.3;
        const C = [[c[0] - h, c[2] - h], [c[0] + h, c[2] - h], [c[0] + h, c[2] + h], [c[0] - h, c[2] + h]];
        for (let i = 0; i < 4; i++) {
          const u = C[i], w = C[(i + 1) % 4];
          quad(S, [u[0], yb, u[1]], [w[0], yb, w[1]], [w[0], yt, w[1]], [u[0], yt, u[1]]);
        }
        stats.piers++;
      }
    }
  }
  stats.deckTris = top.length / 3;
  appendToRoads(roads, top);
  const positions = new Float32Array(S.length * 3);
  S.forEach((p, i) => positions.set(p, i * 3));
  const indices = Uint32Array.from({ length: S.length }, (_, i) => i);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return { geometry: geo, positions, indices, stats };
}

// Append world-space triangles to the roads mesh geometry (its local frame), facing up; other attributes zero, normal up.
function appendToRoads(roads, tris) {
  if (!tris.length) return;
  const g = roads.geometry, inv = roads.matrixWorld.clone().invert(), v = new THREE.Vector3();
  const base = g.attributes.position.count, nv = tris.length;
  const grown = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(g.attributes)) {
    const arr = new Float32Array((base + nv) * attr.itemSize);
    for (let i = 0; i < base; i++) for (let c = 0; c < attr.itemSize; c++) arr[i * attr.itemSize + c] = attr.getComponent(i, c);
    if (name === 'position') tris.forEach((p, i) => { v.set(p[0], p[1], p[2]).applyMatrix4(inv); arr[(base + i) * 3] = v.x; arr[(base + i) * 3 + 1] = v.y; arr[(base + i) * 3 + 2] = v.z; });
    if (name === 'normal') for (let i = base; i < base + nv; i++) arr[i * 3 + 1] = 1;
    grown.setAttribute(name, new THREE.BufferAttribute(arr, attr.itemSize));
  }
  const idx = [];
  if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(g.index.getX(i)); else for (let i = 0; i < base; i++) idx.push(i);
  for (let k = 0; k < nv; k += 3) {
    const a = tris[k], b = tris[k + 1], c = tris[k + 2];
    const up = (b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]) < 0; // y of (b - a) x (c - a) > 0
    if (up) idx.push(base + k, base + k + 1, base + k + 2); else idx.push(base + k, base + k + 2, base + k + 1);
  }
  grown.setIndex(idx);
  grown.computeBoundingSphere(); grown.computeBoundingBox();
  g.dispose();
  roads.geometry = grown;
}
