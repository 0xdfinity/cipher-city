// Vertex-cluster decimation for far geometry (crowd bodies and heads) that keeps authored vertex attributes.
// Every output vertex is a copy of a real source vertex, so its skin indices/weights, normal and UV are authored
// values, never blends: a cluster of nearby vertices collapses onto the member nearest the cluster's mean (position
// and skinning from that member, so the whole cluster moves as one under any pose: no cracks), split by UV chart
// (members whose UVs are more than UV_TOL apart keep their own UV/normal at the shared position, so texture seams
// stay sharp). Vertices on an open edge (the neck where head meets body, cuffs, collars) are kept as they are, so
// the separately decimated head and body still meet. Morph targets are left out (the game never drives the
// Rocketbox face blendshapes).
import * as THREE from 'three';

const UV_TOL = 0.025;

// Per vertex: 1 if it lies on an open edge (an edge of one triangle only, counted over position-welded vertices,
// so UV seams, where vertices are split but the surface is closed, don't count).
function openEdgeVerts(geo) {
  const pos = geo.attributes.position, n = pos.count, index = geo.index.array;
  const weld = new Int32Array(n), ids = new Map();
  for (let v = 0; v < n; v++) {
    const k = `${pos.getX(v)},${pos.getY(v)},${pos.getZ(v)}`;
    let w = ids.get(k);
    if (w === undefined) { w = ids.size; ids.set(k, w); }
    weld[v] = w;
  }
  const edges = new Map();
  for (let t = 0; t < index.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = weld[index[t + k]], b = weld[index[t + ((k + 1) % 3)]];
      const e = a < b ? a * 1e7 + b : b * 1e7 + a;
      edges.set(e, (edges.get(e) || 0) + 1);
    }
  }
  const openW = new Uint8Array(ids.size);
  for (const [e, c] of edges) if (c === 1) { openW[Math.floor(e / 1e7)] = 1; openW[e % 1e7] = 1; }
  const open = new Uint8Array(n);
  for (let v = 0; v < n; v++) open[v] = openW[weld[v]];
  return { open, weld };
}

function clusterPass(geo, cell, wantTris, border, apart) {
  const pos = geo.attributes.position, n = pos.count;
  const index = geo.index.array, T = index.length / 3;
  const cid = new Int32Array(n), keys = new Map(), sums = [];
  for (let v = 0; v < n; v++) {
    const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v);
    const k = border && border.open[v] ? `L${border.weld[v]}` : `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    let c = keys.get(k);
    if (c === undefined) { c = sums.length / 4; keys.set(k, c); sums.push(0, 0, 0, 0); }
    sums[c * 4] += x; sums[c * 4 + 1] += y; sums[c * 4 + 2] += z; sums[c * 4 + 3]++;
    cid[v] = c;
  }
  const nc = sums.length / 4;
  // representative: the member nearest the cluster mean
  const rep = new Int32Array(nc).fill(-1), best = new Float64Array(nc).fill(Infinity);
  for (let v = 0; v < n; v++) {
    const c = cid[v], m = sums[c * 4 + 3];
    const d = (pos.getX(v) - sums[c * 4] / m) ** 2 + (pos.getY(v) - sums[c * 4 + 1] / m) ** 2 + (pos.getZ(v) - sums[c * 4 + 2] / m) ** 2;
    if (d < best[c]) { best[c] = d; rep[c] = v; }
  }
  // split inside each cluster (UV chart, hard edge, material class): output vertex = (cluster, seed vertex)
  const subs = new Map(), outOf = new Int32Array(n), seedOf = [], repOf = [];
  for (let v = 0; v < n; v++) {
    const c = cid[v];
    let l = subs.get(c);
    if (!l) subs.set(c, (l = []));
    let o = -1;
    for (const s of l) if (!apart(v, seedOf[s])) { o = s; break; }
    if (o < 0) { o = seedOf.length; seedOf.push(v); repOf.push(rep[c]); l.push(o); }
    outOf[v] = o;
  }
  const tris = [], seen = new Set();
  for (let t = 0; t < T; t++) {
    const a = index[t * 3], b = index[t * 3 + 1], c = index[t * 3 + 2];
    if (cid[a] === cid[b] || cid[b] === cid[c] || cid[a] === cid[c]) continue;
    const A = outOf[a], B = outOf[b], C = outOf[c];
    const key = A < B ? (A < C ? `${A},${B},${C}` : `${C},${A},${B}`) : (B < C ? `${B},${C},${A}` : `${C},${A},${B}`); // rotation keeps winding
    if (seen.has(key)) continue;
    seen.add(key); tris.push(A, B, C);
  }
  return wantTris ? { tris, seedOf, repOf } : tris.length / 3;
}

/**
 * Decimated copy of an indexed geometry with about `ratio` of its triangles.
 *
 * Args:
 *   geo: indexed BufferGeometry with position and any other attributes.
 *   ratio: target triangle share (0..1).
 *   opts.apart(v, seed): true if vertex v may not share seed's output vertex (other UV chart, hard edge...).
 *   opts.fromRep: attribute names taken from the cluster representative (the rest come from the split's seed).
 *   opts.lockOpen: keep vertices on open edges as they are.
 * Returns: a new indexed BufferGeometry with the same attribute names, types and normalisation.
 */
export function decimate(geo, ratio, { apart, fromRep = ['position'], lockOpen = false }) {
  if (!geo.index) return geo;
  if (!geo.boundingBox) geo.computeBoundingBox();
  if (!geo.boundingSphere) geo.computeBoundingSphere();
  const diag = geo.boundingBox.getSize(new THREE.Vector3()).length();
  const want = (geo.index.count / 3) * ratio;
  // the largest cell that still keeps >= the wanted triangle count (count falls as cells grow)
  let lo = diag / 1000, hi = diag / 6;
  const border = lockOpen ? openEdgeVerts(geo) : null;
  for (let i = 0; i < 12; i++) { const mid = Math.sqrt(lo * hi); if (clusterPass(geo, mid, false, border, apart) >= want) lo = mid; else hi = mid; }
  const { tris, seedOf, repOf } = clusterPass(geo, lo, true, border, apart);
  const out = new THREE.BufferGeometry();
  const rep = new Set(fromRep);
  for (const [name, a] of Object.entries(geo.attributes)) {
    // get/setComponent: source attributes may be interleaved and are quantized (normalised ints)
    const s = a.itemSize, b = new THREE.BufferAttribute(new a.array.constructor(seedOf.length * s), s, a.normalized);
    for (let o = 0; o < seedOf.length; o++) {
      const src = rep.has(name) ? repOf[o] : seedOf[o];
      for (let k = 0; k < s; k++) b.setComponent(o, k, a.getComponent(src, k));
    }
    out.setAttribute(name, b);
  }
  out.setIndex(tris);
  out.boundingBox = geo.boundingBox; out.boundingSphere = geo.boundingSphere;
  return out;
}

// A skinned crowd body/head: position and skin from the representative (the cluster moves as one), UV charts kept.
export function decimateSkinned(geo, ratio) {
  const uv = geo.attributes.uv;
  const apart = uv ? (v, s) => Math.abs(uv.getX(v) - uv.getX(s)) >= UV_TOL || Math.abs(uv.getY(v) - uv.getY(s)) >= UV_TOL : () => false;
  return decimate(geo, ratio, { apart, fromRep: ['position', 'skinIndex', 'skinWeight'], lockOpen: true });
}
