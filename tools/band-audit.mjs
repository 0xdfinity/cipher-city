#!/usr/bin/env node
// Street band audit (Node, read-only): does everything that lines a street sit on the one carriageway + sidewalk band
// RoadNet defines (half-width, lane poses, rowClearance, WALK_W)? Prints BAND lines, one per check:
//   surface  what covers the ground at road level: asphalt (sf-city.glb roads + bend fans), raised slab (sidewalk +
//            corner pieces), or bare hex terrain, by zone (carriageway rc < 0, sidewalk band 0..WALK_W, junction
//            corner gap = band ground between a corner's kerb curve and the carriageway)
//   paint    lane divider lines vs the lane centres traffic drives (RoadNet.lanePose): offset error, paint under a car
//   walk     walk-line points (FootGraph) by rowClearance: in the sidewalk band or not
//   spots    named placements (spawn, opening view, HQ, release / chase spots) by rowClearance
// Usage: node tools/band-audit.mjs [--old] [--no-median]   (--old re-measures the formulas the game used before the band
// module; --no-median leaves the dual medians' asphalt out of the surface raster, as it was read before G4)
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = path.join(ROOT, 'public/assets/gt-gpu/sf-city');
const J = (f) => JSON.parse(fs.readFileSync(path.join(A, f)));
const streets = J('streets.json'), paths = J('paths.json'), buildings = J('buildings.json');
const { RoadNet, WALK_W } = await import(path.join(ROOT, 'src/world/roadnet.js'));
const { cornerKerbs, sidewalkPieces, offPt, roadJoinFans, cornerFills } = await import(path.join(ROOT, 'src/world/corners.js'));
const { footprintsFrom } = await import(path.join(ROOT, 'src/world/setback.js'));
const { hash01 } = await import(path.join(ROOT, 'src/utils/math.js'));
const { FootGraph } = await import(path.join(ROOT, 'src/world/footgraph.js'));
const band = await import(path.join(ROOT, 'src/world/band.js')).catch(() => null);
const { dualInner, isInner, medianStrips } = band || {};
const OLD = process.argv.includes('--old') || !band;
const NO_MEDIAN = process.argv.includes('--no-median');
// sections to run (default all): node tools/band-audit.mjs paint walk
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const want = (k) => !only.length || only.includes(k);
const net = new RoadNet(streets, footprintsFrom(buildings, hash01));
const out = (k, o) => console.log(`BAND ${k} ${JSON.stringify(o)}`);
const q = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2); };

// ---------- polygons in an 8 m bucket grid ----------
class PolyGrid {
  constructor() { this.m = new Map(); }
  // quads are stored as the two triangles the mesh draws (0 1 2, 0 2 3), so a bent or non-convex quad is judged as built
  add(poly, tag) {
    if (poly.length === 4) { this.add([poly[0], poly[1], poly[2]], tag); this.add([poly[0], poly[2], poly[3]], tag); return; }
    const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]);
    for (let x = Math.floor(Math.min(...xs) / 8); x <= Math.floor(Math.max(...xs) / 8); x++) for (let z = Math.floor(Math.min(...zs) / 8); z <= Math.floor(Math.max(...zs) / 8); z++) {
      const k = x * 100003 + z; if (!this.m.has(k)) this.m.set(k, []); this.m.get(k).push({ poly, tag });
    }
  }
  hit(x, z) {
    const l = this.m.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8));
    if (l) for (const it of l) if (inConvex(x, z, it.poly)) return it.tag || true;
    return false;
  }
}
function inConvex(x, z, q) {
  let pos = 0, neg = 0;
  for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length], c = (b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]); if (c > 1e-9) pos++; else if (c < -1e-9) neg++; }
  return !(pos && neg);
}

// ---------- asphalt: the city mesh's roads (GLB) + the bend fans the game appends ----------
function glbRoads() {
  const f = fs.readFileSync(path.join(A, 'sf-city.glb'));
  const jl = f.readUInt32LE(12), js = JSON.parse(f.slice(20, 20 + jl).toString());
  const bin = f.slice(20 + jl + 8);
  const mesh = js.meshes.find((m) => m.name === 'roads'), pr = mesh.primitives[0];
  const acc = (i) => js.accessors[i], view = (a) => js.bufferViews[a.bufferView];
  const pa = acc(pr.attributes.POSITION), pv = view(pa);
  const pos = new Float32Array(bin.buffer, bin.byteOffset + (pv.byteOffset || 0) + (pa.byteOffset || 0), pa.count * 3);
  const ia = acc(pr.indices), iv = view(ia);
  const idx = new Uint32Array(bin.buffer.slice(bin.byteOffset + (iv.byteOffset || 0) + (ia.byteOffset || 0), bin.byteOffset + (iv.byteOffset || 0) + (ia.byteOffset || 0) + ia.count * 4));
  const tris = [];
  for (let i = 0; i < idx.length; i += 3) tris.push([0, 1, 2].map((k) => [pos[idx[i + k] * 3], pos[idx[i + k] * 3 + 2]]));
  return tris;
}
const asphalt = new PolyGrid();
for (const t of glbRoads()) asphalt.add(t, 'glb');
for (const t of roadJoinFans(net)) asphalt.add([[t.c[0], t.c[2]], t.a, t.b], 'fan');

// ---------- raised slab, exactly as buildStreets builds it ----------
const slab = new PolyGrid();
const asphaltWithMedian = new PolyGrid();
for (const q of medianStrips(net)) asphaltWithMedian.add([[q[0][0], q[0][1]], [q[1][0], q[1][1]], [q[2][0], q[2][1]], [q[3][0], q[3][1]]], 'median');
const { sides } = sidewalkPieces(net);
for (const S of sides) for (const run of S.runs) for (const p of run) slab.add([offPt(p.a, S.e.half), offPt(p.b, S.e.half), offPt(p.b, S.e.half + WALK_W), offPt(p.a, S.e.half + WALK_W)]);
const { corners } = cornerKerbs(net);
if (!process.argv.includes('--old')) for (const t of cornerFills(net, corners)) asphalt.add([[t.c[0], t.c[2]], t.a, t.b], 'corner');
const asphaltBase = asphalt; // before the median strips: what the mesh covers without them
for (const c of corners) for (let k = 0; k < c.kerb.length - 1; k++) {
  const qd = [c.kerb[k], c.kerb[k + 1], c.outer[k + 1], c.outer[k]].map((p) => [p.x, p.z]);
  slab.add(qd);
}
// junction mouths: near a degree >= 3 node
const junc = [];
for (const [n, r] of net.nodeR) if (r > 0) { const p = net.nodes.get(n); if (p) junc.push([p[0], p[2], r + WALK_W + 2]); }
const jgrid = new PolyGrid();
for (const [x, z, r] of junc) jgrid.add([[x - r, z - r], [x + r, z - r], [x + r, z + r], [x - r, z + r]], [x, z, r]);
const nearJunction = (x, z) => { const l = jgrid.m.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8)); return !!l && l.some((it) => Math.hypot(x - it.tag[0], z - it.tag[1]) < it.tag[2]); };

// ---------- surface raster ----------
if (want('surface')) {
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (const e of net.edges) for (const p of e.pts) { x0 = Math.min(x0, p.x); z0 = Math.min(z0, p.z); x1 = Math.max(x1, p.x); z1 = Math.max(z1, p.z); }
  const step = 0.5, cell = 4, A2 = step * step;
  const S = { lane: { asphalt: 0, slab: 0, hex: 0 }, laneDeep: { hex: 0, n: 0 }, band: { asphalt: 0, slab: 0, hex: 0 }, bandJ: { asphalt: 0, slab: 0, hex: 0 }, bandS: { asphalt: 0, slab: 0, hex: 0 } };
  const hexLaneAt = [], hexBandJAt = [];
  // where a bare-hex sample is: map edge, a dead end, a degree-2 node (two streets meet end to end), a junction, mid-street
  let mx0 = 1e9, mx1 = -1e9, mz0 = 1e9, mz1 = -1e9;
  for (const e of net.edges) for (const p of e.pts) { mx0 = Math.min(mx0, p.x); mx1 = Math.max(mx1, p.x); mz0 = Math.min(mz0, p.z); mz1 = Math.max(mz1, p.z); }
  const where = (x, z) => {
    if (x < mx0 + 25 || x > mx1 - 25 || z < mz0 + 25 || z > mz1 - 25) return 'mapEdge';
    const n = net.nearestEdge(x, z, 30); if (!n) return 'none';
    const e = n.e, atFrom = n.s < e.len / 2, d = atFrom ? n.s : e.len - n.s, node = atFrom ? e.from : e.to, deg = net.deg.get(node) || 0;
    if (deg >= 3 && d < (net.nodeR.get(node) || 0) + WALK_W + 2) return 'junction';
    if (deg === 1 && d < 6) return 'deadEnd';
    if (deg === 2 && d < 4) return 'deg2node';
    if (e.len < 12) return 'shortEdge';
    return 'midStreet';
  };
  const W = { lane: {}, band: {} };
  for (let cx = x0 - 10; cx < x1 + 10; cx += cell) for (let cz = z0 - 10; cz < z1 + 10; cz += cell) {
    if (net.rowClearance(cx + cell / 2, cz + cell / 2) > WALK_W + 3) continue;
    for (let i = 0; i < cell / step; i++) for (let j = 0; j < cell / step; j++) {
      const x = cx + (i + 0.5) * step, z = cz + (j + 0.5) * step, rc = net.rowClearance(x, z);
      if (rc >= WALK_W) continue;
      // the median strips are asphalt the game draws too (streetmesh.js fillRoadJoins appends them to the roads mesh);
      // until G4 this raster left them out, so a dual's median band read as hex (--no-median: the old reading)
      const kind = slab.hit(x, z) ? 'slab' : asphalt.hit(x, z) || (!NO_MEDIAN && asphaltWithMedian.hit(x, z)) ? 'asphalt' : 'hex';
      if (kind === 'hex') { const w = W[rc < 0 ? 'lane' : 'band'], k = where(x, z); w[k] = (w[k] || 0) + A2; }
      if (rc < 0) {
        S.lane[kind] += A2;
        if (rc < -1) { S.laneDeep.n += A2; if (kind === 'hex') { S.laneDeep.hex += A2; if (hexLaneAt.length < 4000) hexLaneAt.push([x, z]); } }
      } else {
        S.band[kind] += A2;
        const J2 = nearJunction(x, z) ? S.bandJ : S.bandS;
        J2[kind] += A2;
        if (kind === 'hex' && J2 === S.bandJ && rc < 1.0 && hexBandJAt.length < 20000) hexBandJAt.push([x, z]);
      }
    }
  }
  const r = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
  out('surface', { m2: { carriageway: r(S.lane), carriagewayDeeperThan1m: r(S.laneDeep), band: r(S.band), bandAtJunctions: r(S.bandJ), bandAlongStreets: r(S.bandS) } });
  // hex right at the kerb in junction mouths (the crescent between a corner's kerb curve and the lane edge)
  if (process.env.BAND_DUMP) fs.writeFileSync(process.env.BAND_DUMP, JSON.stringify({ cornerGap: hexBandJAt, lane: hexLaneAt }));
  out('hexwhere', { m2: { carriageway: r(W.lane), band: r(W.band) } });
  out('cornergap', { hexWithin1mOfLaneEdgeAtJunctions_m2: Math.round(hexBandJAt.length * A2), sample: hexBandJAt.filter((_, i) => i % 997 === 0).slice(0, 6).map((p) => p.map((v) => +v.toFixed(1))) });
  out('hexlane', { sample: hexLaneAt.filter((_, i) => i % 211 === 0).slice(0, 8).map((p) => p.map((v) => +v.toFixed(1))) });
}

// ---------- corner kerb curve: how far the kerb stands back from the carriageway edge ----------
if (want('cornerkerb')) {
  const gaps = [];
  for (const c of corners) for (const p of c.kerb) gaps.push(net.rowClearance(p.x, p.z));
  out('cornerkerb', { samples: gaps.length, rc_p50: q(gaps, 0.5), rc_p90: q(gaps, 0.9), rc_max: q(gaps, 0.999), over0_3m: gaps.filter((g) => g > 0.3).length });
}

// ---------- lane paint vs lane poses ----------
if (want('paint')) {
  // painted divider offsets (right of from->to) per edge
  const oldLines = (e) => {
    const L = [];
    if (!e.oneway) {
      const per = Math.max(1, Math.floor(e.lanes / 2)), lw = Math.min(3.3, e.half / per);
      for (let k = 1; k < per; k++) L.push(k * lw, -k * lw);
    } else {
      const lw = Math.min(3.3, e.width / e.lanes);
      for (let k = 1; k < e.lanes; k++) L.push((k - e.lanes / 2) * lw);
    }
    return L;
  };
  const lines = OLD ? oldLines : (e) => band.laneLines(net, e).filter((l) => l.kind === 'lane').map((l) => l.off);
  let n = 0, under = 0, deep = 0, narrow = 0, errs = [], clr = [], len = 0, lenUnder = 0;
  const streetsUnder = new Set();
  for (const e of net.edges) {
    // lane centre offsets right of from->to, from lanePose at mid-edge
    const s = e.len / 2, c = net.sample(e, s, {}), cents = [];
    for (const dir of e.oneway ? [1] : [1, -1]) for (let k = 0; k < net.lanesFor(e, dir); k++) {
      const p = net.lanePose(e, dir, k, dir > 0 ? s : e.len - s, {});
      cents.push((p.x - c.x) * -c.dz + (p.z - c.z) * c.dx);
    }
    cents.sort((a, b) => a - b);
    const want = [];
    for (let i = 0; i < cents.length - 1; i++) if (!(!e.oneway && Math.sign(cents[i]) !== Math.sign(cents[i + 1]))) want.push((cents[i] + cents[i + 1]) / 2);
    for (const o of lines(e)) {
      n++; len += e.len;
      const err = want.length ? Math.min(...want.map((w) => Math.abs(w - o))) : 9;
      errs.push(err);
      // a 2.1 m car centred in a lane covers +-1.05; the line is 0.12 wide: clearance from the line to the nearest car side
      const c0 = Math.min(...cents.map((cc) => Math.abs(cc - o))) - 1.05 - 0.06;
      clr.push(c0);
      if (c0 < 0) { under++; lenUnder += e.len; streetsUnder.add(e.name || e.id); }
      if (c0 < -0.2) deep++;
    }
    for (let i = 0; i < cents.length - 1; i++) if (!(!e.oneway && Math.sign(cents[i]) !== Math.sign(cents[i + 1])) && cents[i + 1] - cents[i] < 2.22) narrow++;
  }
  out('paint', { formula: OLD ? 'old' : 'band', dividers: n, offsetErr_p50: q(errs, 0.5), offsetErr_p90: q(errs, 0.9), offsetErr_max: q(errs, 1), carClear_p10: q(clr, 0.1), underACar: under, underACarBy20cm: deep, lanePairsNarrowerThan2_22m: narrow, underACar_km: +(lenUnder / 1000).toFixed(2), of_km: +(len / 1000).toFixed(2), streets: [...streetsUnder].slice(0, 8) });
}

// ---------- dual carriageways ----------
if (want('dual')) {
  const inner = dualInner(net);
  let innerM = 0;
  for (const m of inner.values()) for (const side of [1, -1]) for (const [a, b] of m[side]) { innerM += b - a; }
  const edges = inner.size;
  // slab pieces the sidewalk builder keeps on a facing (median) side, and the white edge line it paints there
  let pieces = 0, m2 = 0, paintM = 0;
  const area4 = (q) => Math.abs((q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1])) / 2 + Math.abs((q[2][0] - q[0][0]) * (q[3][1] - q[0][1]) - (q[3][0] - q[0][0]) * (q[2][1] - q[0][1])) / 2;
  for (const S of sides) {
    for (const run of S.runs) for (const p of run) {
      if (!isInner(net, S.e, S.side, net.project(S.e, (p.a.x + p.b.x) / 2, (p.a.z + p.b.z) / 2).s, inner)) continue;
      pieces++; m2 += area4([offPt(p.a, S.e.half), offPt(p.b, S.e.half), offPt(p.b, S.e.half + WALK_W), offPt(p.a, S.e.half + WALK_W)]);
    }
    const st = S.stations;
    for (let k = 0; k < st.length - 1; k++) if (isInner(net, S.e, S.side, st[k].s, inner) && isInner(net, S.e, S.side, st[k + 1].s, inner) && OLD) paintM += Math.hypot(st[k + 1].x - st[k].x, st[k + 1].z - st[k].z);
  }
  // the median ground: hex before the median strips are appended, none after
  const qs = medianStrips(net);
  let hexBase = 0, hexAfter = 0, area = 0;
  for (const q of qs) for (let i = 1; i <= 3; i++) for (let j = 1; j <= 3; j++) {
    const u = i / 4, v = j / 4;
    const x0 = q[0][0] + (q[1][0] - q[0][0]) * u, z0 = q[0][1] + (q[1][1] - q[0][1]) * u;
    const x1 = q[3][0] + (q[2][0] - q[3][0]) * u, z1 = q[3][1] + (q[2][1] - q[3][1]) * u;
    const x = x0 + (x1 - x0) * v, z = z0 + (z1 - z0) * v;
    area += area4(q) / 9;
    if (!asphaltBase.hit(x, z)) hexBase += area4(q) / 9;
    if (!asphaltWithMedian.hit(x, z)) hexAfter += area4(q) / 9;
  }
  out('dual', { edgeLineRule: OLD ? 'both sides' : 'outside only', innerEdges: edges, innerEdgeLength_m: Math.round(innerM), medianQuads: qs.length, medianArea_m2: Math.round(area), innerSlabPieces: pieces, innerSlab_m2: Math.round(m2), innerEdgeLine_m: Math.round(paintM), medianHexBefore_m2: Math.round(hexBase), medianHexAfter_m2: Math.round(hexAfter) });
}

// ---------- walk lines ----------
if (want('walk')) {
  const fg = new FootGraph(paths, net);
  const by = { mapped: [], kerb: [] };
  for (const e of fg.edges) {
    if (e.crossing) continue;
    for (let s = 0; s <= e.len; s += 2) { const p = fg.sample(e, s, {}); by[e.kerb ? 'kerb' : 'mapped'].push(net.rowClearance(p.x, p.z)); }
  }
  for (const [k, a] of Object.entries(by)) out('walk', { lines: k, samples: a.length, rc_p10: q(a, 0.1), rc_p50: q(a, 0.5), rc_p90: q(a, 0.9), inBand: +(a.filter((r) => r >= 0.3 && r <= WALK_W).length / a.length).toFixed(3), onRoad: +(a.filter((r) => r < 0).length / a.length).toFixed(3), offSlab: +(a.filter((r) => r > WALK_W).length / a.length).toFixed(3) });
}
