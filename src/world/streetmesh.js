// Lane markings (clipped outside intersection radii), curbed sidewalks with colliders, zebra crossings.
// Sidewalk tops are WALK: people stand on them, and car wheels ride up the 0.15 m kerb onto them like real ones.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { phys, groundY, addTrimesh, G } from '../core/physics.js';
import { toonMat } from '../core/toon.js';
import { loadTex } from '../core/assets.js';
import { PAL } from '../core/config.js';
import { CURB, WALK_W } from './roadnet.js';
import { laneLines, ZONE, isInner, medianStrips } from './band.js';
import { cornerKerbs, slabSpan, endKey, quadOnRoad, sidewalkPieces, offPt, lerpSt, roadJoinFans, cornerFills } from './corners.js';

class Strip {
  constructor() { this.p = []; this.c = []; this.i = []; this.n = []; this.vc = 0; }
  quad(a, b, c, d, col, up = true) {
    const base = this.vc;
    for (const v of [a, b, c, d]) { this.p.push(v[0], v[1], v[2]); this.c.push(col.r, col.g, col.b); }
    // normal from geometry
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    let flip = false;
    if (up && ny < 0) flip = true;
    if (flip) { nx = -nx; ny = -ny; nz = -nz; }
    for (let k = 0; k < 4; k++) this.n.push(nx, ny, nz);
    if (flip) this.i.push(base, base + 2, base + 1, base, base + 3, base + 2);
    else this.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
    this.vc += 4;
  }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}

// Strips bucketed into 250 m tiles so each tile's mesh frustum-culls on its own.
class TiledStrip {
  constructor() { this.tiles = new Map(); }
  quad(a, ...rest) {
    const k = Math.floor(a[0] / 250) + ':' + Math.floor(a[2] / 250);
    let t = this.tiles.get(k); if (!t) { t = new Strip(); this.tiles.set(k, t); }
    t.quad(a, ...rest);
  }
  meshes(mat) { return [...this.tiles.values()].filter((t) => t.vc).map((t) => { const m = new THREE.Mesh(t.geo(), mat); m.receiveShadow = true; return m; }); }
}

// Ground height at (x, z) from the physics ground ray, or `fallback` where the ray misses. While the streets are
// built no physics step has run yet, so the world's ray sees no collider and this is always the fallback: the street
// data's y. Slabs, kerbs, corners and the junction fill are levelled on the road ribbon where it is present (rayed
// directly through `realGround`, see buildStreets), with streets.json y only as the fallback where it is not.
const groundAt = (x, z, fallback) => groundY(x, z, 200) ?? fallback;

// Paint on the road (lane lines, edge lines, zebra crossings): pulled forward of the asphalt so it never z-fights,
// and lit a little at night (uNight) so markings read as reflective paint after dark. The 'marks' key lets every
// marking material share one compiled shader.
const marksMat = () => toonMat({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }, {
  key: 'marks', hooks: { emissive: 'totalEmissiveRadiance += diffuseColor.rgb * uNight * 0.3;' },
});

// The surface actually there within `win` m (default 1) of y, or null: ground = a list of the city's colliders (city.js
// ground.all: terrain and roads; ground.roads: the road ribbon alone), rayed one by one, as each trimesh has its own
// BVH from creation. Where a slab's back ramp or a corner's ramp meets the ground, and where the junction fill lies.
export function realGround(ground, x, z, y, win = 1, nearest = false) {
  if (!ground || !ground.length) return null;
  if (nearest) { // the surface closest to y within +-win (a down ray, then an up ray from y): not the top of a stack
    const down = realGround(ground, x, z, y, win);
    let up = null;
    const r = phys.ray; r.origin.x = x; r.origin.y = y - win; r.origin.z = z; r.dir.x = 0; r.dir.y = 1; r.dir.z = 0;
    for (const c of ground) { const toi = c.castRay(r, 2 * win, false); if (toi >= 0 && (up === null || y - win + toi < up)) up = y - win + toi; }
    if (down === null || up === null) return down ?? up;
    return Math.abs(down - y) <= Math.abs(up - y) ? down : up;
  }
  const r = phys.ray;
  r.origin.x = x; r.origin.y = y + win; r.origin.z = z;
  r.dir.x = 0; r.dir.y = -1; r.dir.z = 0;
  let best = null;
  for (const c of ground) {
    const toi = c.castRay(r, 2 * win, true);
    if (toi >= 0 && (best === null || y + win - toi > best)) best = y + win - toi;
  }
  return best;
}

// The ribbon height nearest (x, z) within maxD, or null: the kerb line and corner crescent sit just off the
// carriageway edge where the ribbon can stop short, so the direct ray is retried in rings (nearest plan radius
// first, the height closest to y in that ring); the junction fill uses the same idea with a 1.5 m search.
function ribbonNear(ribbon, x, z, y, maxD = 1.5) {
  for (let d = 0.25; d <= maxD + 1e-9; d += 0.25) {
    let best = null, bestDY = Infinity;
    for (let b = 0; b < 12; b++) {
      const a = (b * Math.PI) / 6;
      const r = realGround(ribbon, x + Math.cos(a) * d, z + Math.sin(a) * d, y, 0.75, true);
      if (r === null) continue;
      const dy = Math.abs(r - y);
      if (dy < bestDY) { bestDY = dy; best = r; }
    }
    if (best !== null) return best;
  }
  return null;
}

// Resample an edge between s0..s1 every `step` m, returning points with tangent, the street polyline's y and `s`.
function resample(net, e, s0, s1, step) {
  const out = [];
  const n = Math.max(1, Math.ceil((s1 - s0) / step));
  for (let k = 0; k <= n; k++) {
    const s = s0 + ((s1 - s0) * k) / n;
    const p = net.sample(e, s, {});
    p.s = s;
    out.push(p);
  }
  return out;
}

export function buildStreets(net, scene, cityGround = null) {
  const ground = cityGround && cityGround.all; // city.js ground: terrain and roads colliders
  const ribbon = cityGround && cityGround.roads; // city.js ground: the road ribbon's collider
  const white = new THREE.Color(PAL.lane), yellow = new THREE.Color(PAL.laneYellow);
  const mk = new TiledStrip();
  const walk = new TiledStrip();
  const curbCol = new THREE.Color(PAL.curb), walkCol = new THREE.Color(PAL.sidewalk);
  const { corners, skipped: cornersSkipped } = cornerKerbs(net);
  const cornered = new Set(corners.flatMap((c) => c.keys));

  for (const e of net.edges) {
    const span = slabSpan(net, e);
    if (!span) continue;
    const pts = resample(net, e, span[0], span[1], 4);
    const ys = pts.map((p) => groundAt(p.x, p.z, p.y));
    // centre double yellow and lane dividers, at the lane centres traffic drives (band.js laneLines)
    const lines = laneLines(net, e);
    for (const L of lines) {
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k], b = pts[k + 1];
        if (L.dash && (Math.floor(a.s / 3) % 3 !== 0)) continue;
        const ya = ys[k] + 0.03, yb = ys[k + 1] + 0.03;
        const ra = [-a.dz, a.dx], rb = [-b.dz, b.dx];
        const h = L.w / 2;
        mk.quad(
          [a.x + ra[0] * (L.off - h), ya, a.z + ra[1] * (L.off - h)], [b.x + rb[0] * (L.off - h), yb, b.z + rb[1] * (L.off - h)],
          [b.x + rb[0] * (L.off + h), yb, b.z + rb[1] * (L.off + h)], [a.x + ra[0] * (L.off + h), ya, a.z + ra[1] * (L.off + h)], L.yellow ? yellow : white);
      }
    }
  }
  // Sidewalks + kerbs on both sides of every street, from the pure geometry in corners.js (sidewalkPieces): the kerb
  // line runs on the carriageway edge RoadNet.rowClearance measures, round the outside of bends and into the mitre on
  // the inside, and every piece of slab or ramp is trimmed to the parts that lie off all carriageways (other
  // streets' lanes at merges, dual carriageways, skewed crossings, short connectors) — exactly, no allowance.
  const { sides, stats: swStats } = sidewalkPieces(net);
  let kerbN = 0, kerbOn = 0, cN = 0, cOn = 0;
  const kerbDeltas = [];
  for (const S of sides) {
    const { e, side } = S, inner = e.half, outer = e.half + WALK_W;
    // ground under a station: the road ribbon at the kerb line (0.15 m inside it, for reliable coverage), else the
    // street data's y where there is no ribbon there
    const gy = (st) => {
      if (st.gy !== undefined) return st.gy;
      const p = offPt(st, inner - 0.15);
      const r = ribbon ? (realGround(ribbon, p[0], p[1], st.y, 0.75, true) ?? ribbonNear(ribbon, p[0], p[1], st.y, 5)) : null;
      st.gy = r !== null ? r : groundAt(st.x, st.z, st.y);
      kerbN++;
      if (r !== null) { kerbOn++; kerbDeltas.push(Math.abs(r - st.y)); }
      return st.gy;
    };
    const P = (st, L, y) => { const p = offPt(st, L); return [p[0], y, p[1]]; };
    // white edge line just inside the kerb (ZONE.edgeLine), on the same stations so it stays parallel to the kerb round bends
    const st = S.stations, el = inner + ZONE.edgeLine;
    for (let k = 0; k < st.length - 1; k++) {
      if (isInner(net, e, side, st[k].s) && isInner(net, e, side, st[k + 1].s)) continue; // no edge line in a dual's median
      const a = st[k], b = st[k + 1], ya = gy(a) + 0.03, yb = gy(b) + 0.03;
      mk.quad(P(a, el - 0.06, ya), P(b, el - 0.06, yb), P(b, el + 0.06, yb), P(a, el + 0.06, ya), white);
    }
    for (const run of S.runs) {
      for (const { a, b, ramp } of run) {
        const ya = gy(a), yb = gy(b);
        const ai = P(a, inner, ya + CURB), bi = P(b, inner, yb + CURB), ao = P(a, outer, ya + CURB), bo = P(b, outer, yb + CURB);
        walk.quad(ai, bi, bo, ao, walkCol);
        // curb face (vertical), facing the road
        walk.quad([ai[0], ya - 0.1, ai[2]], [bi[0], yb - 0.1, bi[2]], bi, ai, curbCol, false);
        // outer edge: blend the raised slab back down (or up) to the ground behind it with a short ramp, so a car that
        // runs wide never beaches its chassis on a hidden ledge
        // The ramp's far edge sits on the ground actually there (realGround), split in halves (down to ~1 m) where
        // that ground bends more than 4 cm away from a straight edge. On the street data's y the ramp ended 0.17-0.25 m
        // over the terrain wherever the terrain lies below the street (by spawn): a step down off its end that walkers
        // rode on the capsule's edge.
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        const edge = (u) => { const st = lerpSt(a, b, u), y = ya + (yb - ya) * u, q = P(st, outer + 1.2, 0); q[1] = (realGround(ground, q[0], q[2], y) ?? groundAt(q[0], q[2], y)) + 0.01; return { st, y, q }; };
        const piece = (u0, u1, E0, E1) => {
          const m = edge((u0 + u1) / 2);
          if (len * (u1 - u0) > 1.5 && Math.abs(m.q[1] - (E0.q[1] + E1.q[1]) / 2) > 0.04) { piece(u0, (u0 + u1) / 2, E0, m); piece((u0 + u1) / 2, u1, m, E1); return; }
          const Ao = P(E0.st, outer, E0.y + CURB), Bo = P(E1.st, outer, E1.y + CURB);
          if (Math.abs(E0.q[1] - Ao[1]) > 0.03 || Math.abs(E1.q[1] - Bo[1]) > 0.03) walk.quad(Ao, Bo, E1.q, E0.q, walkCol);
        };
        for (const [t0, t1] of ramp) piece(t0, t1, edge(t0), edge(t1));
      }
      // Where no raised corner continues the sidewalk, the slab's open end closes with a kerb face, as along the
      // street: a 0.15 m step cars bump up and down, not a ramp (also where a trimmed run stops short of another
      // street's lanes).
      for (const [p, atFrom] of [[run[0].a, true], [run[run.length - 1].b, false]]) {
        if (p.atSpan && cornered.has(endKey(e, atFrom, side))) continue;
        const y = gy(p), i0 = P(p, inner, y + CURB), o0 = P(p, outer, y + CURB);
        // (down to the ground actually there where that is lower than the street)
        const foot = (q) => Math.min(y, realGround(ground, q[0], q[2], y) ?? y) - 0.05;
        walk.quad(i0, o0, [o0[0], foot(o0), o0[2]], [i0[0], foot(i0), i0[2]], curbCol, false);
      }
    }
  }
  // Raised corner slabs: the sidewalk continues round each kerbed junction corner at kerb height, with a visible
  // kerb face along the curve, instead of flat paving at road level.
  for (const c of corners) {
    // ground under a corner point: the road ribbon there, else the street data's y (the same surface the kerb rides on)
    const cornerY = (p) => {
      if (p._ry !== undefined) return p._ry;
      cN++;
      const r = ribbon ? (realGround(ribbon, p.x, p.z, p.y, 0.75, true) ?? ribbonNear(ribbon, p.x, p.z, p.y, 5)) : null;
      p._ry = r !== null ? r : groundAt(p.x, p.z, p.y);
      if (r !== null) cOn++;
      return p._ry;
    };
    const at = (p, y, lift) => [p.x, y + lift, p.z];
    for (let k = 0; k < c.kerb.length - 1; k++) {
      const yk = cornerY(c.kerb[k]), yk1 = cornerY(c.kerb[k + 1]);
      const ki = at(c.kerb[k], yk, CURB), kj = at(c.kerb[k + 1], yk1, CURB), oi = at(c.outer[k], yk, CURB), oj = at(c.outer[k + 1], yk1, CURB);
      walk.quad(ki, kj, oj, oi, walkCol);
      walk.quad([ki[0], ki[1] - CURB - 0.1, ki[2]], [kj[0], kj[1] - CURB - 0.1, kj[2]], kj, ki, curbCol, false);
      // the corner's ramp meets the ground actually there, as the street ramps do
      const end = (p) => [p.x, (realGround(ground, p.x, p.z, p.y) ?? groundAt(p.x, p.z, p.y)) + 0.01, p.z];
      const ri = end(c.ramp[k]), rj = end(c.ramp[k + 1]);
      if ((Math.abs(ri[1] - oi[1]) > 0.03 || Math.abs(rj[1] - oj[1]) > 0.03) && !quadOnRoad(net, oi, oj, rj, ri)) walk.quad(oi, oj, rj, ri, walkCol);
    }
  }
  kerbDeltas.sort((a, b) => a - b);
  const dq = (f) => (kerbDeltas.length ? Number(kerbDeltas[Math.min(kerbDeltas.length - 1, Math.floor(kerbDeltas.length * f))].toFixed(3)) : 0);
  const kerbStats = { stations: kerbN, onRibbon: kerbOn, fallbacks: kerbN - kerbOn, deltaP50: dq(0.5), deltaP99: dq(0.99), deltaMax: dq(1), cornerSamples: cN, cornerOnRibbon: cOn, cornerFallbacks: cN - cOn };
  // Kerb faces keep their geometric winding (Strip.quad with up=false), so they may face either way: the sidewalk
  // material is double-sided rather than fixing each face (cheap: single material, DoubleSide).
  // Road paint gets a small night term: white edge lines, lane dividers and crosswalk stripes stay
  // readable where the moonlit asphalt has gone dark without turning into neon (0.3 of diffuse is
  // enough to lift the line out of the asphalt, and bloom does the rest). uNight is 0 by day, so
  // the day colour is bit-for-bit what it was.
  const mkMeshes = mk.meshes(marksMat());
  const walkTex = loadTex('polyhaven-textures/hexagonal_concrete_paving/hexagonal_concrete_paving_color_1k.jpg');
  const walkMat = toonMat({ vertexColors: true, side: THREE.DoubleSide }, {
    key: 'walk',
    hooks: {
      uniforms: { uWalkTex: { value: walkTex } },
      vertPars: 'varying vec3 vWP; varying vec3 vWN;',
      vertWorld: 'vWP = (modelMatrix * vec4(transformed, 1.0)).xyz; vWN = normalize(mat3(modelMatrix) * objectNormal);',
      fragPars: 'uniform sampler2D uWalkTex; varying vec3 vWP; varying vec3 vWN;',
      afterColor: `{ vec3 t = texture2D(uWalkTex, vWP.xz / 1.6).rgb; float l = sqrt(dot(t, vec3(0.299,0.587,0.114)));
        diffuseColor.rgb *= clamp(mix(1.0, l / 0.62, 0.55), 0.7, 1.2); }`,
      // vertical faces of the sidewalk band are kerb faces: a faint night lift so the kerb line
      // reads against the road, while the paving tops keep the moonlit look they had.
      emissive: '{ float kerbFace = 1.0 - smoothstep(0.3, 0.75, abs(vWN.y)); totalEmissiveRadiance += diffuseColor.rgb * uNight * kerbFace * 0.55; }',
    },
  });
  const walkMeshes = walk.meshes(walkMat);
  scene.add(...mkMeshes, ...walkMeshes);
  // Sidewalk tops / ramps / kerb faces: WALK membership. The car chassis ignores them; car wheels stand on them.
  for (const m of walkMeshes) {
    addTrimesh(
      new Float32Array(m.geometry.attributes.position.array),
      new Uint32Array(m.geometry.index.array),
      G.WALK,
      0.9,
      (G.PED | G.PLAYER | G.STATIC | G.WALK | G.PROP | G.BOUNDARY),
    );
  }
  console.info(`[streets] ${corners.length} raised corners (${cornersSkipped} skipped); sidewalks on WALK, ${Math.round(swStats.slabM2)} m2 of slab kept, ${Math.round(swStats.cutM2)} m2 trimmed off carriageways`);
  console.info(`[streets] kerb level: ${kerbN} stations, ${kerbOn} on the road ribbon (|ribbon - street y| p50 ${kerbStats.deltaP50.toFixed(3)} p99 ${kerbStats.deltaP99.toFixed(3)} max ${kerbStats.deltaMax.toFixed(3)} m), ${kerbN - kerbOn} street-y fallbacks; ${cN} corner samples, ${cN - cOn} fallbacks`);
  return { markings: mkMeshes, sidewalks: walkMeshes, corners: corners.length, kerbStats };
}

/**
 * Closes the city mesh's asphalt round the outside of every bend (roadJoinFans): the fans are appended to the
 * existing roads mesh's geometry (same mesh, material and draw call; no second ground surface), at ground height.
 * The fans and the junction fills are also one static collider (see below); the medians are drawing only.
 * cityGround: city.js ground ({ all, roads } colliders, see realGround).
 */
// a median vertex is lifted onto the terrain where it stands over the street's Y, by at most this much
const MED_LIFT_MAX = 1.0;

export function fillRoadJoins(net, roads, cityGround = null) {
  const ribbon = cityGround && cityGround.roads; // city.js ground: the road ribbon's collider
  const tris = [...roadJoinFans(net), ...cornerFills(net, cornerKerbs(net).corners)];
  const nSolid = tris.length; // the fans and junction fills (not the medians below) are solid ground too
  // the median of every dual carriageway: asphalt between the two kerb lines (band.js medianStrips), not hex ground.
  // Each corner carries its street's Y ([x, z, y]). Until G4 the medians took groundY's fallback, 0: the physics query
  // pipeline is not built yet when this runs, so every median vertex lay at y = 0, under the city's terrain (~3 m up
  // along The Embarcadero) and never drawn. Now: the street's Y, or the terrain where that stands higher (below).
  // Each quad is cut into strips at most 4 m across, so a wide median (The Embarcadero's 32 m) follows the terrain
  // under it instead of spanning it with one flat triangle the terrain's crown pokes through.
  // the terrain collider alone: the road ribbon and other city meshes in ground.all could sit within the search window
  // above the street (ramps, the Bay Bridge approach) and lift a median sheet onto them
  const terrain = cityGround && cityGround.terrain;
  const lerp3 = (p, q, u) => [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
  for (const q of medianStrips(net)) {
    const n = Math.max(1, Math.ceil(Math.max(Math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1]), Math.hypot(q[2][0] - q[1][0], q[2][1] - q[1][1])) / 4));
    for (let i = 0; i < n; i++) {
      const a0 = lerp3(q[0], q[3], i / n), a1 = lerp3(q[0], q[3], (i + 1) / n), b0 = lerp3(q[1], q[2], i / n), b1 = lerp3(q[1], q[2], (i + 1) / n);
      tris.push({ c: [a0[0], a0[2], a0[1]], a: b0, b: b1 }, { c: [a0[0], a0[2], a0[1]], a: b1, b: a1 });
    }
  }
  if (!tris.length || !roads) return { fillStats: { vertices: 0, lowered: 0, maxShift: 0, bridged: 0, unresolved: 0 } };
  const g = roads.geometry;
  roads.updateWorldMatrix(true, false);
  const inv = roads.matrixWorld.clone().invert(), v = new THREE.Vector3();
  const nv = tris.length * 3, base = g.attributes.position.count;
  const add = new Float32Array(nv * 3), solid = new Float32Array(nSolid * 9);
  let o = 0;
  const gap = []; // fill height (street data) - the road ribbon it now lies on, per vertex (console line below)
  // Junction-fill stats and the bridge for vertices with no ribbon within 5 m: the resolved vertices' final heights
  // on a 2 m grid, so a stranded vertex can take the median of its neighbours' heights (never from over 3 m away).
  const cells = new Map(), pending = []; // pending: { i (vertex index), x, z } with no ribbon found
  let vertices = 0, maxShift = 0, bridged = 0;
  const cellKey = (x, z) => `${Math.floor(x / 2)},${Math.floor(z / 2)}`;
  const medGap = []; let medNoGround = 0; // median vertices: ground - street Y (within 2.5 m of it); no ground there
  // Median vertex heights first: the city ground (city.js ground.all, rayed one collider at a time as realGround does:
  // that needs no query pipeline) within 2.5 m of the street's Y; the fill lies on whichever is higher, so it does not
  // sink below the street where the terrain dips. Between its corners a flat triangle still cuts under a terrain that
  // bulges (the terrain showed through in a zigzag): each triangle's bulge is how far the terrain rises above it at
  // its centre and edge midpoints, and every corner is raised by the largest bulge of the triangles it is a corner of
  // (+1 cm; shared corners by position, so neighbouring triangles stay joined), capped at 25 cm.
  const medY = new Map(), bulge = [], lifts = new Map(), vk = (x, z) => `${Math.round(x * 100)},${Math.round(z * 100)}`;
  for (let k = nSolid; k < tris.length; k++) {
    const t = tris[k], P = [[t.c[0], t.c[2], t.c[1]], t.a, t.b];
    const ys = P.map(([x, z, fy]) => {
      const sy = fy ?? t.c[1], tg = realGround(terrain, x, z, sy, 2.5, true);
      if (tg === null) medNoGround++; else medGap.push(tg - sy);
      // never more than MED_LIFT_MAX over the street's own Y: anything higher is not this median's ground
      return tg === null ? sy : Math.max(sy, Math.min(tg, sy + MED_LIFT_MAX));
    });
    medY.set(k, ys);
    let b = 0;
    for (const w of [[1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]]) {
      const x = w[0] * P[0][0] + w[1] * P[1][0] + w[2] * P[2][0], z = w[0] * P[0][1] + w[1] * P[1][1] + w[2] * P[2][1];
      const py = w[0] * ys[0] + w[1] * ys[1] + w[2] * ys[2], tg = realGround(terrain, x, z, py, 2.5, true);
      if (tg !== null) b = Math.max(b, tg - py);
    }
    bulge.push(b);
    for (const [x, z] of P) lifts.set(vk(x, z), Math.max(lifts.get(vk(x, z)) || 0, Math.min(0.25, b + 0.01)));
  }
  bulge.sort((a, b) => a - b);
  const bq = (f) => (bulge.length ? bulge[Math.min(bulge.length - 1, Math.floor(bulge.length * f))] : 0);
  for (let k = 0; k < tris.length; k++) {
    const t = tris[k];
    let vi = 0;
    for (const [x, z] of [[t.c[0], t.c[2]], t.a, t.b]) {
      let y = k >= nSolid ? medY.get(k)[vi] + lifts.get(vk(x, z)) : groundAt(x, z, t.c[1]);
      vi++;
      if (k < nSolid) {
        // On the road ribbon: its height under the vertex, or at the nearest point of it within 5 m (rings 0.25 m
        // apart, 12 bearings): the ribbon stops 0.25-0.75 m short of the corner kerb, and there the fill bridges the
        // gap at the ribbon's edge height. Levelled on the street data's y it lay up to 0.1 m over the ribbon in places
        // (a ledge in front of the kerb) and, where the junction slopes, 0.3 m over the road toward the kerb.
        vertices++;
        let r = realGround(ribbon, x, z, y, 0.5);
        for (let d = 0.25; r === null && d <= 5; d += 0.25) {
          for (let b = 0; b < 12 && r === null; b++) r = realGround(ribbon, x + Math.cos((b * Math.PI) / 6) * d, z + Math.sin((b * Math.PI) / 6) * d, y, 0.5);
        }
        // (2 cm under it: where fill and ribbon overlap the ribbon stays the surface, as the fill's flat triangles
        // would otherwise poke out over a crowned or curving ribbon)
        const y0 = y; // street-data height before the ribbon snap
        if (r !== null) {
          gap.push(y - r);
          y = r - 0.02;
          const key = cellKey(x, z);
          const cell = cells.get(key);
          if (cell) cell.push({ x, z, y }); else cells.set(key, [{ x, z, y }]);
        } else {
          // no ribbon within 5 m: keep the street y for now, bridge it from neighbours' resolved heights below
          pending.push({ i: o / 3, x, z, y: y0 });
        }
        if (Math.abs(y - y0) > maxShift) maxShift = Math.abs(y - y0);
        solid[o] = x; solid[o + 1] = y; solid[o + 2] = z;
      }
      v.set(x, y, z).applyMatrix4(inv);
      add[o++] = v.x; add[o++] = v.y; add[o++] = v.z;
    }
  }
  // No ribbon within 5 m: bridge each such vertex from the median final height of resolved vertices within 6 m and
  // 0.5 m vertically (via the 2 m grid), so a neighbouring street's grade cannot be inherited. The resolved heights already carry the fill's -0.02 m offset, so the bridged vertex does too. A vertex
  // with no resolved neighbour inside 6 m keeps the street y and stays unresolved (and therefore unmeasurable).
  for (const p of pending) {
    const hs = [], cx = Math.floor(p.x / 2), cz = Math.floor(p.z / 2);
    for (let ax = cx - 3; ax <= cx + 3; ax++) {
      for (let az = cz - 3; az <= cz + 3; az++) {
        const cell = cells.get(`${ax},${az}`);
        if (!cell) continue;
        for (const c of cell) if (Math.hypot(c.x - p.x, c.z - p.z) <= 6 && Math.abs(c.y - p.y) <= 0.75) hs.push(c.y);
      }
    }
    if (!hs.length) continue;
    hs.sort((a, b) => a - b);
    const y = hs.length % 2 ? hs[(hs.length - 1) / 2] : (hs[hs.length / 2 - 1] + hs[hs.length / 2]) / 2;
    const vi = p.i * 3;
    solid[vi + 1] = y;
    v.set(p.x, y, p.z).applyMatrix4(inv); // add[] is in the roads mesh's local space
    add[vi] = v.x; add[vi + 1] = v.y; add[vi + 2] = v.z;
    if (Math.abs(y - p.y) > maxShift) maxShift = Math.abs(y - p.y);
    bridged++;
  }
  const fillStats = { vertices, lowered: gap.filter((d) => d > 0.05).length, maxShift: Math.round(maxShift * 1000) / 1000, bridged, unresolved: pending.length - bridged };
  // The asphalt drawn round bends and into each junction corner up to the corner kerb is also a collider (STATIC, as
  // the roads). It was drawing only: under it lay whatever the city mesh has there, and where the road ribbon stops
  // short of the corner kerb and the terrain lies below the street (by spawn, 0.23-0.26 m) that left a trench along the
  // kerb face, 0.3-0.5 m wide. A walker's capsule bridged it, resting on the kerb corner and the ribbon edge with the
  // ground under its centre 0.3-0.4 m down: the "kerb corner riding" and the ped_sole misses at (-25, -128).
  if (nSolid) addTrimesh(solid, Uint32Array.from({ length: nSolid * 3 }, (_, i) => i), G.STATIC, 1.0);
  if (gap.length) {
    gap.sort((a, b) => a - b);
    const q = (f) => gap[Math.min(gap.length - 1, Math.floor(gap.length * f))].toFixed(3);
    console.info(`[streets] junction fill: ${nSolid} triangles solid, on the road ribbon (street y - ribbon p01 ${q(0.01)} p50 ${q(0.5)} p99 ${q(0.99)} m, ${fillStats.lowered} of ${gap.length} vertices lowered > 5 cm, ${fillStats.vertices - gap.length} with no ribbon within 5 m, maxShift ${fillStats.maxShift.toFixed(3)} m, bridged ${bridged}, unresolved ${fillStats.unresolved})`);
  }
  if (medGap.length || medNoGround) {
    medGap.sort((a, b) => a - b);
    const q = (f) => (medGap.length ? medGap[Math.min(medGap.length - 1, Math.floor(medGap.length * f))].toFixed(3) : 'n/a');
    console.info(`[streets] median fill: ${tris.length - nSolid} triangles on street y or the terrain above it (terrain - street y p01 ${q(0.01)} p50 ${q(0.5)} p99 ${q(0.99)} m, ${medGap.filter((d) => d > 0).length} of ${medGap.length} vertices raised to the terrain, ${medNoGround} with no ground within 2.5 m; terrain over a flat triangle p50 ${bq(0.5).toFixed(3)} p90 ${bq(0.9).toFixed(3)} p99 ${bq(0.99).toFixed(3)} max ${bq(1).toFixed(3)} m, corners lifted by it + 1 cm)`);
  }
  const grown = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(g.attributes)) {
    const arr = new Float32Array((base + nv) * attr.itemSize);
    for (let i = 0; i < base; i++) for (let c = 0; c < attr.itemSize; c++) arr[i * attr.itemSize + c] = attr.getComponent(i, c);
    if (name === 'position') arr.set(add, base * 3);
    if (name === 'normal') for (let i = base; i < base + nv; i++) arr[i * 3 + 1] = 1;
    grown.setAttribute(name, new THREE.BufferAttribute(arr, attr.itemSize));
  }
  const idx = [];
  if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(g.index.getX(i)); else for (let i = 0; i < base; i++) idx.push(i);
  // keep the fans' winding facing up, like the road strips
  for (let k = 0; k < tris.length; k++) {
    const i = base + k * 3, a = add.subarray(k * 9, k * 9 + 9);
    const up = (a[3] - a[0]) * (a[8] - a[2]) - (a[5] - a[2]) * (a[6] - a[0]) < 0;
    if (up) idx.push(i, i + 1, i + 2); else idx.push(i, i + 2, i + 1);
  }
  grown.setIndex(idx);
  grown.computeBoundingSphere(); grown.computeBoundingBox();
  g.dispose();
  roads.geometry = grown;
  return { fillStats };
}

// Zebra crossings from paths.json footway=crossing edges.
export function buildCrossings(paths, net, scene) {
  const s = new TiledStrip();
  const col = new THREE.Color(PAL.lane);
  let count = 0;
  for (const e of paths.edges) {
    if (e.footway !== 'crossing' || !e.polyline || e.polyline.length < 2) continue;
    if (e['crossing:markings'] === false || e.crossing === 'unmarked') continue;
    const a = e.polyline[0], b = e.polyline[e.polyline.length - 1];
    const dx = b[0] - a[0], dz = b[2] - a[2]; const L = Math.hypot(dx, dz);
    if (L < 4 || L > 40) continue;
    const fx = dx / L, fz = dz / L; const rx = -fz, rz = fx;
    for (let t = 0.6; t < L - 0.4; t += 1.0) {
      const cx = a[0] + fx * t, cz = a[2] + fz * t;
      if (net.rowClearance(cx, cz) > 0.2) continue; // stripes only on the carriageway
      const y = groundY(cx, cz, 200); if (y === null) continue;
      const hw = 1.6, hl = 0.25, yy = y + 0.03;
      s.quad([cx - rx * hw - fx * hl, yy, cz - rz * hw - fz * hl], [cx + rx * hw - fx * hl, yy, cz + rz * hw - fz * hl],
        [cx + rx * hw + fx * hl, yy, cz + rz * hw + fz * hl], [cx - rx * hw + fx * hl, yy, cz - rz * hw + fz * hl], col);
      count++;
    }
  }
  let ms = s.meshes(marksMat());
  // One draw for every zebra stripe in the city. The tiled strip splits by 250 m cell, which is
  // ~40 draws for a set that is only ~15k triangles in total; culling it as a whole is cheaper.
  if (ms.length > 1) {
    const merged = mergeGeometries(ms.map((m) => m.geometry), false);
    if (merged) { for (const m of ms) m.geometry.dispose(); const one = new THREE.Mesh(merged, ms[0].material); one.receiveShadow = true; ms = [one]; }
  }
  if (ms.length) scene.add(...ms);
  return { meshes: ms, count };
}
