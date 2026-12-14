// Load sf-city.glb: terrain/roads/water become toon surfaces + static colliders; GLB walls/roofs are discarded.
// Buildings come from buildings.json: RoadNet sets their footprints back behind the sidewalk band (setback.js), then
// finishCity extrudes the trimmed footprints into facades and uses that same geometry as the building colliders.
// Elevated freeways / overpasses stay in the GLB roads mesh but are stripped here (draw + collider): RoadNet already
// refuses to drive bridge/layer/tunnel and motorway edges, yet the ribbon still showed and blocked space under decks.
// Only decks (well over the terrain) and corridor triangles spanning a street in the air go; ramps are flattened to
// grade and the streets under the viaducts stay. Then the terrain is sunk under the remaining road so its coarse faces
// never poke through the asphalt. The exception is a plain street bridge over another street (Harrison over Beale):
// gradeSep.js keeps it as a drivable deck in RoadNet and bridgeDeck.js builds it a new deck where its ribbon was.
import * as THREE from 'three';
import { loadGLTF, loadJSON, loadTex } from '../core/assets.js';
import { addTrimesh, G } from '../core/physics.js';
import { toonMat } from '../core/toon.js';
import { PAL } from '../core/config.js';
import { buildFacades } from './facades.js';
import { footprintsFrom } from './setback.js';
import { DRIVABLE, drivableEdge } from './roadnet.js';
import { markDrivableBridges } from './gradeSep.js';
import { buildBridgeDecks, deckHalf } from './bridgeDeck.js';
import { cellHash, hash01 } from '../utils/math.js';

function worldArrays(mesh) {
  mesh.updateWorldMatrix(true, false);
  const g = mesh.geometry;
  const pos = g.attributes.position;
  const out = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z;
  }
  let idx;
  if (g.index) idx = new Uint32Array(g.index.array);
  else { idx = new Uint32Array(pos.count); for (let i = 0; i < pos.count; i++) idx[i] = i; }
  return { pos: out, idx };
}

// Same tags RoadNet skips for driving, plus motorway classes (never in DRIVABLE). Layer ≤ 0 is tunnel / underpass —
// leave those; only decks above ground are removed from the roads ribbon.
function isElevatedStreetEdge(e) {
  if (e.class === 'motorway' || e.class === 'motorway_link') return true;
  if (e.bridge === true || e.bridge === 'movable') return true;
  const layer = e.layer;
  if (layer === true) return true;
  const n = typeof layer === 'number' ? layer : Number(layer);
  return Number.isFinite(n) && n > 0;
}

// Pad beyond OSM width so GLB road skirts / gore areas under ramps are caught (metres past half-width).
const ELEVATED_PAD_M = 8;
const ELEVATED_CELL_M = 40;

// The coarse street and terrain grids key their cells with the same hash.
const cellKey = cellHash;

// Segments of the streets.json edges `keep` accepts, each `halfOf(e)` wide either side, in a coarse xz grid for
// point tests. Each segment keeps its end heights (ay, by) for the street's y along it.
function segmentGrid(streets, keep, halfOf) {
  const cell = ELEVATED_CELL_M;
  const map = new Map();
  const put = (ix, iz, seg) => {
    const k = cellKey(ix, iz);
    let b = map.get(k);
    if (!b) map.set(k, (b = []));
    b.push(seg);
  };
  let nSeg = 0;
  for (const e of streets.edges) {
    if (!keep(e) || !e.polyline || e.polyline.length < 2) continue;
    const half = halfOf(e);
    for (let i = 1; i < e.polyline.length; i++) {
      const a = e.polyline[i - 1], b = e.polyline[i];
      const ax = a[0], az = a[2], bx = b[0], bz = b[2];
      const seg = { ax, az, bx, bz, ay: a[1], by: b[1], half };
      nSeg++;
      const x0 = Math.min(ax, bx) - half, x1 = Math.max(ax, bx) + half;
      const z0 = Math.min(az, bz) - half, z1 = Math.max(az, bz) + half;
      for (let ix = Math.floor(x0 / cell); ix <= Math.floor(x1 / cell); ix++)
        for (let iz = Math.floor(z0 / cell); iz <= Math.floor(z1 / cell); iz++) put(ix, iz, seg);
    }
  }
  return { map, cell, nSeg };
}

// Corridor segments for every elevated streets.json edge: authored width plus pad, so the mesh bleed around the
// centreline is caught.
const elevatedRoadGrid = (streets) => segmentGrid(streets, isElevatedStreetEdge, (e) => (e.width_m || 12) * 0.5 + ELEVATED_PAD_M);
// Carriageway segments of the streets cars drive (RoadNet's DRIVABLE, minus elevated edges), 1 m past the kerb.
const surfaceStreetGrid = (streets) => segmentGrid(streets, (e) => DRIVABLE.has(e.class) && !isElevatedStreetEdge(e), (e) => (e.width_m || 12) * 0.5 + 1);

// Exactly the edges RoadNet keeps for driving (it skips tunnels, layered underpasses, bridges and private access,
// but keeps the street bridges gradeSep.js marks as drivable decks). Terrain over one of these is a reachable
// poke-through; terrain over a tunnel/overpass ribbon is the hill that is supposed to be above it. A kept deck counts
// across its whole top (sidewalks and run-on included), so no terrain shows through it anywhere.
const playableStreetGrid = (streets) => segmentGrid(streets, drivableEdge, (e) => (e.drivableBridge ? deckHalf(e) + 0.5 : (e.width_m || 8) * 0.5 + 1));

// The y of the surface street directly under a point at height y: of the drivable streets whose carriageway covers
// (x, z), the highest at or below y (+5 cm), or null. Streets at other levels overlap near the freeway ramps (Essex:
// three edges within 2 m of height); the lowest of them flattened a ramp a metre under its own street.
function surfaceStreetY(grid, x, z, y) {
  const bucket = grid.map.get(cellKey(Math.floor(x / grid.cell), Math.floor(z / grid.cell)));
  if (!bucket) return null;
  let best = null;
  for (const seg of bucket) {
    if (distToSeg2(x, z, seg) > seg.half * seg.half) continue;
    const abx = seg.bx - seg.ax, abz = seg.bz - seg.az, ab2 = abx * abx + abz * abz;
    const t = ab2 > 1e-8 ? Math.max(0, Math.min(1, ((x - seg.ax) * abx + (z - seg.az) * abz) / ab2)) : 0;
    const sy = seg.ay + (seg.by - seg.ay) * t;
    if (sy <= y + 0.05 && (best === null || sy > best)) best = sy;
  }
  return best;
}

// True when a playable street's carriageway covers (x, z) at a level within `band` metres of y. Unlike
// surfaceStreetY this ignores the ordering, so a junction whose ribbon sits 0.2 m below the street data still
// counts, while a tunnel ribbon 19 m under the surface street does not.
function playableStreetAt(grid, x, z, y, band = 2) {
  const bucket = grid.map.get(cellKey(Math.floor(x / grid.cell), Math.floor(z / grid.cell)));
  if (!bucket) return false;
  for (const seg of bucket) {
    if (distToSeg2(x, z, seg) > seg.half * seg.half) continue;
    const abx = seg.bx - seg.ax, abz = seg.bz - seg.az, ab2 = abx * abx + abz * abz;
    const t = ab2 > 1e-8 ? Math.max(0, Math.min(1, ((x - seg.ax) * abx + (z - seg.az) * abz) / ab2)) : 0;
    if (Math.abs(seg.ay + (seg.by - seg.ay) * t - y) <= band) return true;
  }
  return false;
}

function distToSeg2(px, pz, seg) {
  const abx = seg.bx - seg.ax, abz = seg.bz - seg.az;
  const apx = px - seg.ax, apz = pz - seg.az;
  const ab2 = abx * abx + abz * abz;
  const t = ab2 > 1e-8 ? Math.max(0, Math.min(1, (apx * abx + apz * abz) / ab2)) : 0;
  const dx = px - (seg.ax + abx * t), dz = pz - (seg.az + abz * t);
  return dx * dx + dz * dz;
}

// Freeway corridors: the corridor alone (the old rule) also took at-grade ramps and the surface streets beside and
// under the viaducts: the I-80 ramp starting at street level at 1st & Harrison left a 25 x 20 m hole in that junction,
// and 3.5 % of all lane length (2.1 km, mostly SoMa) had no asphalt, only the sidewalk-coloured terrain 0.13-0.21 m
// below the road around it. Now a corridor triangle goes only if it is a deck: at least DECK_MIN_M over the terrain at
// every one of its corners, edge midpoints and centre. The rest is flattened onto the ground: every ribbon vertex at a
// corridor triangle's position is lowered to the surface street there (or, off the streets, the terrain) where it
// stands higher. Dropping whole triangles instead reopened the holes (the GLB's triangles run up to 27 m, across both
// ramp and street), and keeping them as they were left a ramp climbing over 3rd or Harrison as a 1.2-1.5 m wall across
// that street: the wheels stand on the highest surface.
const DECK_MIN_M = 3.0;
const OVER_STREET_M = 0.1;

/**
 * The terrain mesh as a height lookup that needs no physics: its triangles hashed into TERRAIN_CELL_M cells by xz box.
 * Returns { pos (world xyz per vertex), idx, at(x, z) -> { t, w0, w1, w2 } | null, height(x, z) -> y | null }.
 */
const TERRAIN_CELL_M = 10;
function terrainSampler(terrain) {
  const { pos, idx } = worldArrays(terrain);
  const cell = TERRAIN_CELL_M, map = new Map();
  const nt = idx.length / 3;
  for (let t = 0; t < nt; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const x0 = Math.min(pos[a], pos[b], pos[c]), x1 = Math.max(pos[a], pos[b], pos[c]);
    const z0 = Math.min(pos[a + 2], pos[b + 2], pos[c + 2]), z1 = Math.max(pos[a + 2], pos[b + 2], pos[c + 2]);
    for (let ix = Math.floor(x0 / cell); ix <= Math.floor(x1 / cell); ix++)
      for (let iz = Math.floor(z0 / cell); iz <= Math.floor(z1 / cell); iz++) {
        const k = cellKey(ix, iz); let bk = map.get(k); if (!bk) map.set(k, (bk = [])); bk.push(t);
      }
  }
  const hit = { t: 0, w0: 0, w1: 0, w2: 0 };
  const at = (x, z) => {
    const bk = map.get(cellKey(Math.floor(x / cell), Math.floor(z / cell)));
    if (!bk) return null;
    for (const t of bk) {
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
      const ax = pos[a], az = pos[a + 2], bx = pos[b], bz = pos[b + 2], cx = pos[c], cz = pos[c + 2];
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-9) continue;
      const w0 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d, w1 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d, w2 = 1 - w0 - w1;
      if (w0 >= -1e-6 && w1 >= -1e-6 && w2 >= -1e-6) { hit.t = t; hit.w0 = w0; hit.w1 = w1; hit.w2 = w2; return hit; }
    }
    return null;
  };
  const height = (x, z) => {
    const h = at(x, z);
    if (!h) return null;
    const t = h.t;
    return h.w0 * pos[idx[t * 3] * 3 + 1] + h.w1 * pos[idx[t * 3 + 1] * 3 + 1] + h.w2 * pos[idx[t * 3 + 2] * 3 + 1];
  };
  return { pos, idx, at, height };
}

// Drop the freeway deck triangles and flatten the rest of each corridor onto the ground (see DECK_MIN_M), so decks are
// neither drawn nor solid and ramps lie at grade. Mutates `roads` geometry in place; returns counts for the load log.
function stripElevatedRoadGeometry(roads, streets, ts) {
  const { map, cell, nSeg } = elevatedRoadGrid(streets);
  if (!nSeg) return { kept: 0, dropped: 0, overStreet: 0, atGrade: 0, flattened: 0, nSeg: 0, seamCount: 0, seamMax: 0 };
  const surf = surfaceStreetGrid(streets);
  roads.updateWorldMatrix(true, false);
  const g = roads.geometry;
  const pos = g.attributes.position;
  const mw = roads.matrixWorld, inv = mw.clone().invert();
  const v = new THREE.Vector3();
  const srcIdx = g.index ? g.index.array : null;
  const triCount = srcIdx ? srcIdx.length / 3 : pos.count / 3;
  const keptIdx = [];
  let dropped = 0, atGrade = 0, overStreet = 0;
  const nearElevated = (x, z) => {
    const ix = Math.floor(x / cell), iz = Math.floor(z / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const bucket = map.get(cellKey(ix + dx, iz + dz));
      if (!bucket) continue;
      for (const seg of bucket) if (distToSeg2(x, z, seg) <= seg.half * seg.half) return true;
    }
    return false;
  };
  const vkey = (x, z) => `${Math.round(x * 100)},${Math.round(z * 100)}`;
  const flat = new Map(); // vertex position key -> ground y it is flattened onto
  const corridor = []; // kept corridor triangles: [vertex indices], [world corners], ...
  for (let t = 0; t < triCount; t++) {
    const i0 = srcIdx ? srcIdx[t * 3] : t * 3;
    const i1 = srcIdx ? srcIdx[t * 3 + 1] : t * 3 + 1;
    const i2 = srcIdx ? srcIdx[t * 3 + 2] : t * 3 + 2;
    v.fromBufferAttribute(pos, i0).applyMatrix4(mw);
    const x0 = v.x, y0 = v.y, z0 = v.z;
    v.fromBufferAttribute(pos, i1).applyMatrix4(mw);
    const x1 = v.x, y1 = v.y, z1 = v.z;
    v.fromBufferAttribute(pos, i2).applyMatrix4(mw);
    const cx = (x0 + x1 + v.x) / 3, cy = (y0 + y1 + v.y) / 3, cz = (z0 + z1 + v.z) / 3;
    if (nearElevated(cx, cz)) {
      const P = [[x0, y0, z0], [x1, y1, z1], [v.x, v.y, v.z]];
      P.push(...[[0, 1], [1, 2], [2, 0]].map(([i, j]) => [(P[i][0] + P[j][0]) / 2, (P[i][1] + P[j][1]) / 2, (P[i][2] + P[j][2]) / 2]), [cx, cy, cz]);
      const deck = P.every(([x, y, z]) => { const ty = ts.height(x, z); return ty === null || y - ty >= DECK_MIN_M; });
      if (deck) { dropped++; continue; }
      corridor.push([i0, i1, i2], P.slice(0, 3));
      for (const [x, y, z] of P.slice(0, 3)) {
        const sy = surfaceStreetY(surf, x, z, y), gy = sy ?? ts.height(x, z);
        if (gy !== null && y > gy) flat.set(vkey(x, z), Math.min(flat.get(vkey(x, z)) ?? Infinity, gy));
      }
      continue;
    }
    keptIdx.push(i0, i1, i2);
  }
  // A corridor triangle whose corners stand on raised ground either side of a street spans it in the air even once
  // its corners are flattened (I-80 over 3rd and Rincon: 1.3-1.6 m): with its corners at their flattened heights, it
  // goes if any point of a lattice over it (~2 m apart) stands more than OVER_STREET_M over a surface street there.
  const fy = ([x, y, z]) => Math.min(y, flat.get(vkey(x, z)) ?? Infinity);
  for (let k = 0; k < corridor.length; k += 2) {
    const C = corridor[k + 1], Y = C.map(fy);
    // lattice points ~2 m apart: some GLB triangles are 250 m slivers that cross a street in a few metres
    const n = Math.max(2, Math.ceil(Math.max(...[[0, 1], [1, 2], [2, 0]].map(([i, j]) => Math.hypot(C[i][0] - C[j][0], C[i][2] - C[j][2]))) / 2));
    let spans = false;
    for (let i = 0; i <= n && !spans; i++) for (let j = 0; j <= n - i && !spans; j++) {
      const u = i / n, w = j / n, r = 1 - u - w;
      const x = r * C[0][0] + u * C[1][0] + w * C[2][0], z = r * C[0][2] + u * C[1][2] + w * C[2][2];
      const py = r * Y[0] + u * Y[1] + w * Y[2], sy = surfaceStreetY(surf, x, z, py);
      spans = sy !== null && py - sy > OVER_STREET_M;
    }
    if (spans) { overStreet++; continue; }
    atGrade++;
    keptIdx.push(...corridor[k]);
  }
  // every ribbon vertex at a flattened position, corridor or not, so neighbouring triangles stay joined
  let flattened = 0;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mw);
    const gy = flat.get(vkey(v.x, v.z));
    if (gy === undefined || v.y <= gy) continue;
    v.y = gy; v.applyMatrix4(inv); pos.setXYZ(i, v.x, v.y, v.z); flattened++;
  }
  pos.needsUpdate = true;
  // Seam audit (measurement only): a kept-triangle edge with a short horizontal run but a vertical step is a residual
  // tear left by flattening. Vertices are keyed by world x/z so coincident-but-distinct indices share an edge key (and
  // both indexed and non-indexed sources go through keptIdx the same way); degenerate edges are skipped. This catches
  // vertical lips, not graded slopes on long edges or T-junction vertices sitting on another triangle's edge.
  let seamCount = 0, seamMax = 0;
  const seenEdge = new Set(), worldAt = new Map();
  const worldPos = (i) => {
    let w = worldAt.get(i);
    if (!w) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mw);
      w = [v.x, v.y, v.z];
      worldAt.set(i, w);
    }
    return w;
  };
  for (let t = 0; t < keptIdx.length; t += 3) {
    const tri = [keptIdx[t], keptIdx[t + 1], keptIdx[t + 2]];
    const W = tri.map(worldPos), K = W.map(([x, , z]) => vkey(x, z));
    for (let e = 0; e < 3; e++) {
      const n = (e + 1) % 3;
      const ek = K[e] < K[n] ? `${K[e]}|${K[n]}` : `${K[n]}|${K[e]}`;
      if (seenEdge.has(ek)) continue;
      seenEdge.add(ek);
      const [ax, ay, az] = W[e], [bx, by, bz] = W[n];
      const hlen = Math.hypot(bx - ax, bz - az);
      if (hlen < 1e-6 || hlen >= 0.5) continue;
      const dy = Math.abs(by - ay);
      if (dy <= 0.05) continue;
      seamCount++;
      seamMax = Math.max(seamMax, dy);
    }
  }
  seamMax = Math.round(seamMax * 100) / 100;
  // New index only — positions stay; unused verts are harmless for a static ribbon.
  g.setIndex(keptIdx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return { kept: keptIdx.length / 3, dropped, overStreet, atGrade, flattened, nSeg, seamCount, seamMax };
}

// Terrain corners under the road are lowered to this far below it, so no terrain face reaches the asphalt.
const CONFORM_MARGIN_M = 0.05;
// ...but never by more than this from any one corner in total: a guard against a pathological dig, not the tunnel
// case. Terrain over a tunnel/overpass ribbon is not lowered at all now (see `playableStreetGrid` below), so the only
// samples this applies to are reachable pavement. The deepest reachable case on this map is Beale Street under the
// elevated Harrison approach, 3.2 m of embankment; 2.0 m left it poking through the road.
const CONFORM_MAX_M = 6.0;
// road ribbon sample spacing (the terrain grid is 10 m, the ribbon's triangles up to ~27 m long)
const CONFORM_STEP_M = 1.5;

/**
 * Lowers terrain corners so the terrain stays under the road ribbon everywhere. The terrain is a 10 m grid laid
 * independently of the 12 m wide roads, so between its corners its flat faces bulged through the asphalt: 2.3 km of
 * lane had terrain over the road, at 160 spots by more than 10 cm (up to 0.6 m) — invisible kerbs that bottomed the
 * 0.25 m suspension and threw the car. The ribbon is sampled every CONFORM_STEP_M; wherever the terrain face under a
 * sample is above (road - CONFORM_MARGIN_M), that face's three corners go down by the excess (all copies of a corner,
 * by position, so the mesh stays closed), repeated (up to 6 passes) until nothing pokes through. Mutates the terrain
 * geometry before its collider is built, so the drawn and the solid ground agree.
 */
function conformTerrainToRoads(terrain, roads, ts, streets) {
  const t0 = performance.now();
  const { pos, idx } = ts;
  const rib = worldArrays(roads);
  // the ribbon samples, built once: vertices plus a barycentric lattice CONFORM_STEP_M apart over each triangle
  const S = [];
  const ri = rib.idx, rp = rib.pos;
  for (let t = 0; t < ri.length / 3; t++) {
    const a = ri[t * 3] * 3, b = ri[t * 3 + 1] * 3, c = ri[t * 3 + 2] * 3;
    const e = Math.max(Math.hypot(rp[a] - rp[b], rp[a + 2] - rp[b + 2]), Math.hypot(rp[b] - rp[c], rp[b + 2] - rp[c + 2]), Math.hypot(rp[c] - rp[a], rp[c + 2] - rp[a + 2]));
    const n = Math.max(1, Math.ceil(e / CONFORM_STEP_M));
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
      const u = i / n, w = j / n, r = 1 - u - w;
      S.push(r * rp[a] + u * rp[b] + w * rp[c], r * rp[a + 1] + u * rp[b + 1] + w * rp[c + 1], r * rp[a + 2] + u * rp[b + 2] + w * rp[c + 2]);
    }
  }
  // Samples over a playable street are the ones conformance lowers terrain for. Terrain over a tunnel, an overpass
  // underside or off-network ribbon is the hill/bridge the ribbon is meant to sit under: lowering it would carve a
  // trench through scenery. Classified once; the pass loop then only visits reachable pavement.
  const surf = playableStreetGrid(streets);
  const over = new Uint8Array(S.length / 3);
  for (let q = 0; q < over.length; q++) over[q] = playableStreetAt(surf, S[q * 3], S[q * 3 + 2], S[q * 3 + 1]) ? 1 : 0;
  // every copy of a terrain corner, by position
  const copies = new Map(), vkey = (i) => `${Math.round(pos[i * 3] * 100)},${Math.round(pos[i * 3 + 2] * 100)}`;
  for (let i = 0; i < pos.length / 3; i++) { const k = vkey(i); let l = copies.get(k); if (!l) copies.set(k, (l = [])); l.push(i); }
  const lowered = new Map(); // corner key -> total metres lowered
  let pass = 0, worst = 0, poking = 0;
  const cappedSamples = new Map(); // sample offset -> worst excess seen over the cap (dedupe: one entry per sample)
  // lowering only ever drops the terrain, so a sample clear of it stays clear: after the first pass only the samples
  // that were still under it are re-checked (the full set is ~2.3 M)
  let live = null;
  for (; pass < 6; pass++) {
    const need = new Map(); // corner key -> metres to lower this pass
    const next = [];
    poking = 0;
    const n = live ? live.length : S.length / 3;
    for (let q = 0; q < n; q++) {
      const k = live ? live[q] : q * 3;
      if (!over[k / 3]) continue;
      const h = ts.at(S[k], S[k + 2]);
      if (!h) continue;
      const t = h.t, ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
      const ty = h.w0 * pos[ia * 3 + 1] + h.w1 * pos[ib * 3 + 1] + h.w2 * pos[ic * 3 + 1];
      const excess = ty - (S[k + 1] - CONFORM_MARGIN_M);
      if (excess <= 1e-4) continue;
      next.push(k);
      if (excess > CONFORM_MAX_M) {
        // the cap leaves these samples where they stand: record them so the report is not blind to them
        if (!(cappedSamples.get(k) >= excess)) cappedSamples.set(k, excess);
        continue;
      }
      poking++;
      if (pass === 0) worst = Math.max(worst, excess);
      for (const i of [ia, ib, ic]) { const vk = vkey(i); if ((need.get(vk) || 0) < excess) need.set(vk, excess); }
    }
    live = next;
    if (!need.size) break;
    for (const [vk, d] of need) {
      const done = lowered.get(vk) || 0, dd = Math.min(d, CONFORM_MAX_M - done);
      if (dd <= 0) continue;
      for (const i of copies.get(vk)) pos[i * 3 + 1] -= dd;
      lowered.set(vk, done + dd);
    }
  }
  // One final sweep over every ribbon sample against the terrain as it now stands: unlike `poking` (samples left that
  // were within the cap), this also counts the capped samples the pass loop skipped. Samples over a playable street
  // (`playableStreetGrid`, RoadNet's exact edge filter) are the ones a player can reach: `surfaceLeft` is the
  // acceptance count. Everything else is ribbon the terrain is meant to cover — the Stockton Tunnel under Nob Hill,
  // overpass undersides, elevated decks — where lowering terrain would dig a trench through the hill or bridge.
  let verifyLeft = 0, verifyWorst = 0, verifyAt = null;
  let surfaceLeft = 0, surfaceWorst = 0, surfaceAt = null, covered = 0;
  for (let k = 0; k < S.length; k += 3) {
    const h = ts.at(S[k], S[k + 2]);
    if (!h) continue;
    const t = h.t, ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
    const ty = h.w0 * pos[ia * 3 + 1] + h.w1 * pos[ib * 3 + 1] + h.w2 * pos[ic * 3 + 1];
    const excess = ty - (S[k + 1] - CONFORM_MARGIN_M);
    if (excess <= 0.05) continue;
    verifyLeft++;
    if (excess > CONFORM_MAX_M) covered++;
    if (excess > verifyWorst) { verifyWorst = excess; verifyAt = { x: +S[k].toFixed(2), z: +S[k + 2].toFixed(2) }; }
    if (playableStreetAt(surf, S[k], S[k + 2], S[k + 1])) {
      surfaceLeft++;
      if (excess > surfaceWorst) { surfaceWorst = excess; surfaceAt = { x: +S[k].toFixed(2), z: +S[k + 2].toFixed(2) }; }
    }
  }
  // write the lowered heights back into the terrain geometry (its local frame)
  terrain.updateWorldMatrix(true, false);
  const inv = terrain.matrixWorld.clone().invert(), p = terrain.geometry.attributes.position, v = new THREE.Vector3();
  for (const vk of lowered.keys()) for (const i of copies.get(vk)) { v.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).applyMatrix4(inv); p.setXYZ(i, v.x, v.y, v.z); }
  p.needsUpdate = true;
  terrain.geometry.computeVertexNormals();
  terrain.geometry.computeBoundingBox(); terrain.geometry.computeBoundingSphere();
  const d = [...lowered.values()].sort((a, b) => a - b), q = (f) => (d.length ? d[Math.min(d.length - 1, Math.floor(d.length * f))].toFixed(2) : '0');
  const cappedAt = [...cappedSamples.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([k, e]) => ({ x: +S[k].toFixed(2), z: +S[k + 2].toFixed(2), excess: +e.toFixed(2) }));
  return { corners: d.length, p50: q(0.5), max: q(1), worst: worst.toFixed(2), samples: S.length / 3, passes: pass, left: poking, capped: cappedSamples.size, cappedAt, verifyLeft, verifyWorst: verifyWorst.toFixed(2), verifyAt, surfaceLeft, surfaceWorst: surfaceWorst.toFixed(2), surfaceAt, covered, offNetworkLeft: verifyLeft - surfaceLeft, ms: Math.round(performance.now() - t0) };
}

function lumDetailHook(texName, size, keep = 0.25, gain = 0.5, extra = '') {
  const tex = loadTex(texName);
  return {
    uniforms: { uDetail: { value: tex }, uDetailSize: { value: size } },
    vertPars: 'varying vec3 vWPos;',
    vertWorld: 'vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
    fragPars: 'uniform sampler2D uDetail; uniform float uDetailSize; varying vec3 vWPos;',
    afterColor: `{
      vec3 t = texture2D(uDetail, vWPos.xz / uDetailSize).rgb;
      float l = sqrt(dot(t, vec3(0.299,0.587,0.114)));
      vec3 d = mix(vec3(l), sqrt(t), ${keep.toFixed(2)}) / ${gain.toFixed(2)};
      diffuseColor.rgb *= clamp(mix(vec3(1.0), d, 0.6), 0.6, 1.3);
      ${extra}
    }`,
  };
}

export async function buildCity(scene) {
  // streets.json is loaded here to mask elevated roads out of the GLB and to mark the kept street bridges; RoadNet
  // builds from boot/game.js's load, which is the same cached object (core/assets.js loadJSON).
  const [gltf, buildings, streets] = await Promise.all([
    loadGLTF('sf-city/sf-city.glb'), loadJSON('sf-city/buildings.json'), loadJSON('sf-city/streets.json'),
  ]);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const meshes = {};
  root.traverse((o) => { if (o.isMesh) meshes[o.material.name] = o; });
  // Drop freeway / overpass tris before colliders are built so draw and physics match (Bay landmark bridge is separate).
  // Street bridges kept as drivable decks (gradeSep.js): marked once on the shared streets.json object (loadJSON
  // caches it), so RoadNet, props and the district index built from boot's copy see the same edges.
  const grade = markDrivableBridges(streets);
  const ts = terrainSampler(meshes.terrain);
  const elev = stripElevatedRoadGeometry(meshes.roads, streets, ts);
  console.info(`[city] elevated roads stripped: ${elev.dropped} deck tris and ${elev.overStreet} spanning a street removed, ${elev.atGrade} corridor tris kept at grade (${elev.flattened} vertices flattened onto the street or ground), ${elev.kept} kept (${elev.nSeg} corridor segs), seams ${elev.seamCount} (max ${elev.seamMax} m)`);
  // ...and their new decks, on what the strip left (the city mesh's own bridge ribbon went with the freeway decks)
  const decks = buildBridgeDecks(grade.found, meshes.roads, ts, streets);
  console.info(`[city] street bridges kept as drivable decks: ${grade.bridges} over ${grade.crossings} streets (${grade.examples.join('; ') || 'none'}); ${decks.stats.deckTris} deck tris, ${decks.stats.piers} piers (${decks.stats.piersSkipped} skipped over streets or ground), ${decks.stats.abutments} abutments, run-on eased ${decks.stats.runOnEase.toFixed(3)} m onto the ribbon`);
  // then sink the terrain under what's left of the road, before either becomes a collider
  const conf = conformTerrainToRoads(meshes.terrain, meshes.roads, ts, streets);
  console.info(`[city] terrain under roads: ${conf.corners} corners lowered (p50 ${conf.p50} max ${conf.max} m; worst poke-through ${conf.worst} m) in ${conf.passes} passes, ${conf.left} of ${conf.samples} road samples still under terrain, capped ${conf.capped} (top: ${conf.cappedAt.map((c) => `${c.x},${c.z} +${c.excess} m`).join('; ') || 'none'}), verifyLeft ${conf.verifyLeft} (surface ${conf.surfaceLeft}, off-network ${conf.offNetworkLeft}; surface worst ${conf.surfaceWorst} m at ${conf.surfaceAt ? `${conf.surfaceAt.x},${conf.surfaceAt.z}` : 'none'}), covered ${conf.covered}, ${conf.ms} ms`);
  // ground: the terrain / roads colliders (all), the road ribbon's alone (roads) and the terrain's alone (terrain),
  // which streetmesh.js rays one by one while it builds (the world's ground ray sees no collider until the first
  // physics step)
  const out = { meshes, bounds: null, ground: { all: [], roads: [], terrain: [] } };
  out.terrainStats = conf; // conformance report, read by the self-test (game.city.terrainStats)
  out.roadStats = elev; // elevated-road strip + seam audit, read by the self-test (game.city.roadStats)
  out.bridgeStats = { ...decks.stats, examples: grade.examples }; // kept street bridges (gradeSep.js, bridgeDeck.js)
  if (decks.geometry) { // parapets, fascia, abutments and piers: drawn, and solid so a car stays on the deck
    const deck = new THREE.Mesh(decks.geometry, toonMat({ color: PAL.curb, side: THREE.DoubleSide }, { key: 'bridgeDeck' }));
    deck.name = 'bridgeDecks';
    deck.castShadow = deck.receiveShadow = true;
    scene.add(deck);
    addTrimesh(decks.positions, decks.indices, G.STATIC, 0.9);
  }

  for (const [name, m] of Object.entries(meshes)) {
    if (name === 'water' || name.startsWith('walls_') || name.startsWith('roofs_')) continue;
    const { pos, idx } = worldArrays(m);
    const c = addTrimesh(pos, idx, G.STATIC, name === 'roads' ? 1.0 : 0.9);
    out.ground.all.push(c);
    if (name === 'roads') out.ground.roads.push(c);
    if (name === 'terrain') out.ground.terrain.push(c);
  }
  const terrain = meshes.terrain;
  terrain.geometry.computeBoundingBox();
  out.bounds = terrain.geometry.boundingBox.clone().applyMatrix4(terrain.matrixWorld);

  // Terrain: warm concrete ground with paver detail; dry-gold tint on steep/high ground.
  terrain.material = toonMat({ color: PAL.sidewalk }, {
    key: 'terrain',
    hooks: lumDetailHook('polyhaven-textures/hexagonal_concrete_paving/hexagonal_concrete_paving_color_1k.jpg', 1.6, 0.2, 0.62,
      `float hill = smoothstep(26.0, 40.0, vWPos.y);
       diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.79, 0.66, 0.36) * 0.95, hill * 0.8);
       float shore = smoothstep(1.6, 0.4, vWPos.y);
       diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55, 0.5, 0.45), shore);`),
  });
  terrain.receiveShadow = true;

  // Roads: violet-tinted asphalt with aggregate detail.
  const roads = meshes.roads;
  roads.material = toonMat({ color: PAL.asphalt, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }, {
    key: 'roads',
    hooks: Object.assign(lumDetailHook('polyhaven-textures/asphalt_02/asphalt_02_color_1k.jpg', 3.0, 0.15, 0.5), {
      // night: faked damp sheen — grazing-angle warm streaks, no mirror reflections
      beforeOutput: `{
        float fres = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 4.0);
        float streak = 0.55 + 0.45 * sin(vWPos.x * 0.21 + vWPos.z * 0.17) * sin(vWPos.z * 0.05 - vWPos.x * 0.03);
        outgoingLight += vec3(1.0, 0.62, 0.28) * fres * streak * uNight * 0.35;
      }`,
    }),
  });
  roads.receiveShadow = true;

  // Water: slate-teal bay with stepped toon ripples.
  const water = meshes.water;
  water.material = toonMat({ color: PAL.bay }, {
    key: 'water',
    hooks: {
      vertPars: 'varying vec3 vWPos;',
      vertWorld: 'vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      fragPars: 'varying vec3 vWPos;',
      afterColor: `{
        float w = sin(vWPos.x * 0.09 + uTime * 0.6) + sin(vWPos.z * 0.13 - uTime * 0.45) + sin((vWPos.x + vWPos.z) * 0.31 + uTime * 1.1) * 0.5;
        float band = step(1.55, w);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.35 + vec3(0.04,0.05,0.06), band * 0.6);
      }`,
    },
  });
  water.receiveShadow = true;

  // The imported Bay tile ends at +/-792 m, well before the landmark bridge towers. Continue the
  // same water beyond the playable map so distant foundations meet the sea, not the sky background.
  const farWater = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), water.material);
  farWater.name = 'bayFar';
  farWater.rotation.x = -Math.PI / 2;
  farWater.position.y = -0.04; // below the detailed tile: no coplanar overlap or z-fighting
  scene.add(farWater);

  for (const name of Object.keys(meshes)) {
    if (name.startsWith('walls_') || name.startsWith('roofs_')) {
      const m = meshes[name];
      m.parent.remove(m);
      m.geometry.dispose();
      delete meshes[name];
    }
  }
  scene.add(terrain, roads, water);
  out.footprints = footprintsFrom(buildings, hash01); // RoadNet trims these in place, then finishCity builds them
  return out;
}

// After `new RoadNet(streets, city.footprints)`: the kept, set-back footprints become facades and colliders (the
// collider is the facade mesh itself, so a wall you see is the wall you hit — the GLB walls stood in the street).
export function finishCity(city, net, scene) {
  city.footprints = net.footprints;
  const fac = buildFacades(city.footprints, scene);
  city.buildingColliders = new Set(); // handles, so a pavement ray can skip walls and cornices (harness/frontage.js)
  for (const m of fac.group.children) {
    const g = m.geometry;
    const c = addTrimesh(new Float32Array(g.attributes.position.array), new Uint32Array(g.index.array), G.STATIC, 0.9);
    city.buildingColliders.add(c.handle);
  }
  net.buildingColliders = city.buildingColliders; // props.js: pavement rays under awnings and signs
}
