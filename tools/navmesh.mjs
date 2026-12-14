#!/usr/bin/env node
// Builds the city-wide pedestrian NavMesh (public/assets/nav/ped-navmesh.json) from the same map data the game
// uses for streets and sidewalks — streets.json, paths.json, buildings.json — never from the visual sf-city.glb (its
// painted asphalt/terrain would put walkers on roads and through walls). Run after changing any of those, or the
// rules below: `node tools/navmesh.mjs`. tools/check verifies the committed mesh against the same rules.
//
// Walkable ground, on a 1 m grid in world units (x, z), judged at each cell centre with the rules the game already
// trusts for people:
//   - off every carriageway by >= 0.3 m (RoadNet.rowClearance; Peds.pickSpot never places anyone closer), or
//   - inside a crossing corridor: 1.2 m either side of a paths.json footway=crossing, or of an on-road stretch of
//     the game's own FootGraph (its kerbside lines across a junction mouth, which people already walk), and
//   - >= 0.3 m from any building footprint (RoadNet.insideBuilding with FootGraph's 0.3 m pad), and the cell's four
//     corners outside every footprint (and, outside a crossing, off the carriageway), and
//   - within 20 m of a carriageway edge (the sidewalk and plaza band), or within 3 m of a mapped footway /
//     pedestrian path further in (yards, plazas, the waterfront). This keeps out open ground the data says nothing
//     about, such as the bay.
// Then: 4-connected regions under 300 m2 are dropped (courtyards walled in by buildings, slivers), and the rest is
// merged greedily into axis-aligned rectangles of up to 24 x 24 m. src/world/pednav.js turns them into a Yuka
// NavMesh (it inserts the T-junction vertices so neighbours share whole portal edges).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = path.join(ROOT, 'public/assets/gt-gpu/sf-city');
const OUT = path.join(ROOT, 'public/assets/nav/ped-navmesh.json');
const t0 = Date.now();

const { RoadNet } = await import(path.join(ROOT, 'src/world/roadnet.js'));
const { FootGraph } = await import(path.join(ROOT, 'src/world/footgraph.js'));
const streets = JSON.parse(fs.readFileSync(path.join(A, 'streets.json')));
const paths = JSON.parse(fs.readFileSync(path.join(A, 'paths.json')));
const buildings = JSON.parse(fs.readFileSync(path.join(A, 'buildings.json')));
// the same footprint set the game's RoadNet gets (setback.js footprintsFrom; RoadNet then sets them back from the streets)
const { footprintsFrom } = await import(path.join(ROOT, 'src/world/setback.js'));
const { hash01 } = await import(path.join(ROOT, 'src/utils/math.js'));
const net = new RoadNet(streets, footprintsFrom(buildings, hash01));
const fg = new FootGraph(paths, net);

const RULES = { cell: 1, roadClear: 0.3, buildingPad: 0.3, crossHalf: 1.2, bandMax: 20, footNear: 3, minRegion: 300, maxRect: 24, medianClear: 1 };
const R = RULES;
// The median of a divided street (band.js medianStrips: the asphalt between its two halves' kerb lines) is part of
// the carriageway corridor, not a pavement: no walking there outside a crossing corridor (medianClear).
const { inMedian: inMedianOf } = await import(path.join(ROOT, 'src/world/band.js'));
const inMedian = (x, z) => inMedianOf(net, x, z);

// grid over the streets' extent plus a margin
let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
for (const e of streets.edges) for (const p of e.polyline) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2]); }
const x0 = Math.floor(minX - 10), z0 = Math.floor(minZ - 10);
const nx = Math.ceil(maxX + 10 - x0), nz = Math.ceil(maxZ + 10 - z0);
const idx = (i, j) => j * nx + i;
const cx = (i) => x0 + (i + 0.5) * R.cell, cz = (j) => z0 + (j + 0.5) * R.cell;

// mark cells within `half` m of a polyline ({x, z} points) in `mask`
function stamp(mask, pts, half) {
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k], b = pts[k + 1];
    const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - half - x0) / R.cell)), i1 = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x) + half - x0) / R.cell));
    const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - half - z0) / R.cell)), j1 = Math.min(nz - 1, Math.floor((Math.max(a.z, b.z) + half - z0) / R.cell));
    const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = cx(i), pz = cz(j);
      const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / l2));
      if (Math.hypot(a.x + dx * t - px, a.z + dz * t - pz) <= half) mask[idx(i, j)] = 1;
    }
  }
}
const asPts = (poly) => poly.map((p) => ({ x: p[0], z: p[2] }));
const usable = (e) => !e.indoor && !e.tunnel && !e.layer && !e.bridge && e.polyline && e.polyline.length >= 2;

// crossing corridors: mapped crossings, and the FootGraph's on-road stretches (junction mouths, <= 35 m)
const cross = new Uint8Array(nx * nz);
let nCross = 0;
for (const e of paths.edges) if (usable(e) && e.footway === 'crossing') { stamp(cross, asPts(e.polyline), R.crossHalf); nCross++; }
for (const e of fg.edges) if (e.crossing && e.len <= 35) { stamp(cross, e.pts, R.crossHalf); nCross++; }
// mapped footways / pedestrian ways, for ground deeper than the sidewalk band (plazas, yards, promenades)
const foot = new Uint8Array(nx * nz);
for (const e of paths.edges) if (usable(e) && (e.class === 'footway' || e.class === 'pedestrian') && e.footway !== 'crossing') stamp(foot, asPts(e.polyline), R.footNear);

// classify every cell
const walk = new Uint8Array(nx * nz);
for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
  const k = idx(i, j), x = cx(i), z = cz(j);
  const rc = net.rowClearance(x, z);
  const ok = cross[k] || (rc >= R.roadClear && (rc <= R.bandMax || foot[k]));
  if (!ok || net.insideBuilding(x, z, R.buildingPad)) continue;
  if (!cross[k] && inMedian(x, z)) continue;
  // the cell's corners too: walkers' paths run straight between mesh corners, so a corner poking into a building
  // (or, outside a crossing, onto the road or a dual's median) would let a path clip it
  const h = R.cell / 2;
  let bad = false;
  for (const [ox, oz] of [[-h, -h], [h, -h], [-h, h], [h, h]]) {
    if (net.insideBuilding(x + ox, z + oz, 0) || (!cross[k] && (net.rowClearance(x + ox, z + oz) < 0 || inMedian(x + ox, z + oz)))) { bad = true; break; }
  }
  if (bad) continue;
  walk[k] = 1;
}
const tClassify = Date.now() - t0;

// drop small 4-connected islands
const comp = new Int32Array(nx * nz).fill(-1);
const stack = new Int32Array(nx * nz);
let kept = 0, dropped = 0, droppedCells = 0;
for (let s = 0; s < nx * nz; s++) {
  if (!walk[s] || comp[s] !== -1) continue;
  let top = 0, size = 0; stack[top++] = s; comp[s] = s;
  const members = [];
  while (top) {
    const c = stack[--top]; size++; members.push(c);
    const i = c % nx, j = (c / nx) | 0;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
      const n = idx(a, b);
      if (walk[n] && comp[n] === -1) { comp[n] = s; stack[top++] = n; }
    }
  }
  if (size < R.minRegion) { for (const c of members) walk[c] = 0; dropped++; droppedCells += size; } else kept++;
}

// greedy rectangles (rows first, then grown down while the whole span stays free)
const used = new Uint8Array(nx * nz);
const rects = [];
for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
  const k = idx(i, j);
  if (!walk[k] || used[k]) continue;
  let w = 1; while (i + w < nx && w < R.maxRect && walk[idx(i + w, j)] && !used[idx(i + w, j)]) w++;
  let h = 1;
  grow: while (j + h < nz && h < R.maxRect) {
    for (let a = i; a < i + w; a++) { const n = idx(a, j + h); if (!walk[n] || used[n]) break grow; }
    h++;
  }
  for (let b = j; b < j + h; b++) for (let a = i; a < i + w; a++) used[idx(a, b)] = 1;
  rects.push(i, j, w, h);
}

// coverage of the people's current walk graph (sidewalk lines, sampled every 2 m): how much of where people walk
// today the mesh covers
let fgN = 0, fgIn = 0;
for (const e of fg.edges) {
  if (e.crossing) continue;
  for (let s = 0; s <= e.len; s += 2) {
    const p = fg.sample(e, s, {});
    const i = Math.floor((p.x - x0) / R.cell), j = Math.floor((p.z - z0) / R.cell);
    if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
    fgN++;
    // within one cell of walkable ground (the line may run along a cell border)
    let hit = false;
    for (let b = -1; b <= 1 && !hit; b++) for (let a = -1; a <= 1 && !hit; a++) { const ii = i + a, jj = j + b; if (ii >= 0 && jj >= 0 && ii < nx && jj < nz && walk[idx(ii, jj)]) hit = true; }
    if (hit) fgIn++;
  }
}
const area = rects.reduce((s, v, k) => (k % 4 === 2 ? s + v * rects[k + 1] : s), 0);
const stats = {
  walkableM2: area, rects: rects.length / 4, regionsKept: kept, islandsDropped: dropped, islandM2: droppedCells,
  crossings: nCross, footGraphCoverage: +(fgIn / fgN).toFixed(4), classifyMs: tClassify, totalMs: Date.now() - t0,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ version: 1, rules: R, cell: R.cell, x0, z0, nx, nz, stats, rects }));
console.log(`navmesh: ${OUT.replace(ROOT + '/', '')} ${(fs.statSync(OUT).size / 1e6).toFixed(2)} MB ` + JSON.stringify(stats));
