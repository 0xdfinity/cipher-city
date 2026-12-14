// Micromobility street dressing: bicycles, e-scooters, kick scooters and bike-share docks from the usdcraft pack,
// baked to low-poly vertex-colour toon geometry and parked along the sidewalks (locked at bike racks, docked at
// bike-share stations, dockless scooters dumped at the kerb or against shop fronts). Everything near the player is
// drawn by ONE BatchedMesh (one draw call for all four models); a pool of instances is re-assigned as the player moves.
// Rideable items are handed to systems/ride.js, which moves the ridden one's instance with the founder.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadGLTF } from '../core/assets.js';
import { toonMat } from '../core/toon.js';
import { groundY, G, phys, groups, ALL } from '../core/physics.js';
import { CURB, WALK_W } from './roadnet.js';
import { ZONE, isInner } from './band.js';
import { TEST_MODE } from '../core/config.js';
import { hash01, seeded, floatGeometry } from '../utils/math.js';
import { makeContactShadow } from '../entities/shadowblob.js';

// fwdX: the bicycle is authored along +x (the rest along +z); tris: baked triangle budget per model.
// paint: materials recoloured per instance (frame / deck / post); everything else gets a fixed toon colour.
// hub: the kick scooter's wheel cores are /hub/ parts, not rims.
export const MODELS = {
  bike: { url: 'usdcraft-props/bicycle.glb', fwdX: true, paint: /frame/i, rim: 'torus', tris: 2000 },
  escooter: { url: 'usdcraft-props/electric-scooter.glb', paint: /deck_black|stem_grey/i, rim: 'disc', tris: 1100 },
  kick: { url: 'usdcraft-props/kick-scooter.glb', paint: /aluminium/i, rim: 'disc', hub: true, tris: 800 },
  dock: { url: 'usdcraft-props/bike-share-dock.glb', paint: /post_dark_blue/i, rim: 'disc', tris: 450 },
};
// Sub-parts with a life of their own while ridden: the crank arms and pedals spin with the rider's feet, and the
// handlebar grips are where a rider's hands go (Ride.poseArms). The chainring stays static in the body — a thin
// disc edge-on to its own spin axis shows nothing.
const SPIN = { crank: /^crank_arm|^pedal|^reflector/i, arm: /^crank_arm/i, grip: /grip_rubber|rubber_grip/i, gripParent: /^grip_(left|right)$/i };
const RIDEABLE = new Set(['bike', 'escooter', 'kick']);
// streamed instance caps (nearest first) and radius: bounded triangles whatever the density
const CAP = { bike: 10, escooter: 10, kick: 6, dock: 10 };
const RADIUS = 95;
const SHARE = 0x22B3A6; // the bike-share fleet's livery (docks + docked bikes)
const COLS = {
  bike: [0xE0524F, 0x3F7FC4, 0xF2C14E, 0x9B6BFF, 0x2E9C7A, 0xFF8A4C, 0xF4ECDD, 0x3A3A55],
  escooter: [0xB6F03C, 0xFF5A5F, 0x9B6BFF, 0xF2C14E, 0x3EE6FF],
  kick: [0xE87FA1, 0x3EE6FF, 0xF2C14E, 0xF4ECDD],
};

function matColor(name, paintRe) {
  const n = name || '';
  if (paintRe.test(n)) return { c: 0xffffff, p: 1 };
  if (/tyre|tire|rubber|grip/i.test(n)) return { c: 0x2A2638, p: 0 };
  if (/saddle/i.test(n)) return { c: 0x3B302C, p: 0 };
  if (/reflector/i.test(n)) return { c: 0xFF9A3C, p: 0 };
  if (/screen|display/i.test(n)) return { c: 0x7FE7FF, p: 0 };
  if (/red/i.test(n)) return { c: 0xE0524F, p: 0 };
  if (/polished|rim|alumin|bare_steel|^steel$|polyurethane|stem_grey/i.test(n)) return { c: 0xC4C8D4, p: 0 };
  return { c: 0x3A3A55, p: 0 };
}

/**
 * Vertex-clustering decimation of one part: vertices snap to a grid of `cell` metres, each cluster at the mean of
 * its vertices; collapsed and duplicate triangles are dropped. Returns a non-indexed geometry with crease normals
 * (faces within 45 deg of each other share a smoothed normal) — the source parts are smooth CAD tessellations
 * (64-segment tubes, 4000-triangle tyres) far finer than the toon ramp can show.
 */
function cluster(geo, cell) {
  const P = geo.attributes.position.array, n = P.length / 3;
  const ids = new Map(), sum = [], idx = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
    const k = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    let id = ids.get(k);
    if (id === undefined) { id = sum.length / 4; ids.set(k, id); sum.push(0, 0, 0, 0); }
    sum[id * 4] += x; sum[id * 4 + 1] += y; sum[id * 4 + 2] += z; sum[id * 4 + 3]++;
    idx[i] = id;
  }
  const V = new Float32Array(sum.length / 4 * 3);
  for (let i = 0; i < sum.length / 4; i++) { const c = sum[i * 4 + 3]; V[i * 3] = sum[i * 4] / c; V[i * 3 + 1] = sum[i * 4 + 1] / c; V[i * 3 + 2] = sum[i * 4 + 2] / c; }
  const tris = [], seen = new Set();
  for (let t = 0; t < n / 3; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    if (a === b || b === c || a === c) continue;
    const key = [a, b, c].sort((u, v) => u - v).join(',');
    if (seen.has(key)) continue;
    seen.add(key); tris.push(a, b, c);
  }
  return creased(V, tris);
}

// Non-indexed geometry from shared vertices V and triangle list, with normals smoothed across faces within 45 deg.
function creased(V, tris) {
  const nt = tris.length / 3, fn = new Float32Array(nt * 3), at = new Map();
  for (let t = 0; t < nt; t++) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2];
    const vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
    fn[t * 3] = uy * vz - uz * vy; fn[t * 3 + 1] = uz * vx - ux * vz; fn[t * 3 + 2] = ux * vy - uy * vx;
    for (let k = 0; k < 3; k++) { const v = tris[t * 3 + k]; let l = at.get(v); if (!l) at.set(v, (l = [])); l.push(t); }
  }
  const pos = new Float32Array(nt * 9), nor = new Float32Array(nt * 9), cos = Math.cos(Math.PI / 4);
  for (let t = 0; t < nt; t++) {
    const fx = fn[t * 3], fy = fn[t * 3 + 1], fz = fn[t * 3 + 2], fl = Math.hypot(fx, fy, fz) || 1;
    for (let k = 0; k < 3; k++) {
      const v = tris[t * 3 + k], o = t * 9 + k * 3;
      pos[o] = V[v * 3]; pos[o + 1] = V[v * 3 + 1]; pos[o + 2] = V[v * 3 + 2];
      let sx = 0, sy = 0, sz = 0;
      for (const u of at.get(v)) {
        const gx = fn[u * 3], gy = fn[u * 3 + 1], gz = fn[u * 3 + 2], gl = Math.hypot(gx, gy, gz) || 1;
        // double-sided parts (thin plates collapse to one layer): faces pointing the opposite way still smooth
        const d = (fx * gx + fy * gy + fz * gz) / (fl * gl);
        if (Math.abs(d) < cos) continue;
        const s = d < 0 ? -1 : 1;
        sx += gx * s; sy += gy * s; sz += gz * s;
      }
      const l = Math.hypot(sx, sy, sz) || 1;
      nor[o] = sx / l; nor[o + 1] = sy / l; nor[o + 2] = sz / l;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return g;
}

// A low-poly stand-in for a wheel part (tyre ring or rim/disc) fitted to its world-space box.
function wheelPart(box, kind) {
  const s = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const ax = s.x <= s.y && s.x <= s.z ? 'x' : s.y <= s.z ? 'y' : 'z';
  const big = Math.max(...['x', 'y', 'z'].filter((k) => k !== ax).map((k) => s[k])), small = s[ax];
  let g;
  if (kind === 'torus') { const r = Math.max(0.008, small / 2); g = new THREE.TorusGeometry(big / 2 - r, r, 4, 18); } // axis z
  else { g = new THREE.CylinderGeometry(big / 2, big / 2, Math.max(small, 0.01), 12, 1); g.rotateX(Math.PI / 2); } // axis y -> z
  if (ax === 'x') g.rotateY(Math.PI / 2); else if (ax === 'y') g.rotateX(Math.PI / 2);
  g.translate(c.x, c.y, c.z);
  return g.toNonIndexed();
}

async function bakeModel(kind) {
  const def = MODELS[kind];
  const gltf = await loadGLTF(def.url);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const src = [];
  let srcTris = 0;
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (let p = o; p; p = p.parent) if (/^Collisions/.test(p.name)) return; // physics proxies, not visuals
    const m = [].concat(o.material)[0];
    const pn = o.parent?.name || '';
    if (/^spokes/i.test(pn)) return; // read as the rim ring at street distance
    const g = floatGeometry(o.geometry).applyMatrix4(o.matrixWorld);
    srcTris += g.attributes.position.count / 3;
    g.computeBoundingBox();
    const s = g.boundingBox.getSize(new THREE.Vector3()), ext = [s.x, s.y, s.z].sort((a, b) => a - b);
    const wheel = /tire|tyre/i.test(o.name + pn + (m.name || '')) ? 'torus'
      : /^rim/i.test(pn) || /rim_alloy/i.test(m.name || '') || (def.hub && /^hub/i.test(pn)) ? def.rim : null;
    // cluster cell: about a third of the part's thickness (planar parts: a tenth of their width)
    src.push({
      g, wheel, pn,
      crank: SPIN.crank.test(pn),
      grip: SPIN.grip.test(m.name || '') || SPIN.gripParent.test(pn),
      cell: ext[0] > 0.004 ? ext[0] / 2.6 : ext[1] / 10, ...matColor(m.name, def.paint),
    });
  });
  // coarsen the cells until the model fits its triangle budget (it is drawn up to CAP times)
  let geo = null, parts = [];
  for (let mul = 1; mul < 8; mul *= 1.25) {
    parts = [];
    for (const q of src) {
      const g = q.wheel ? wheelPart(q.g.boundingBox, q.wheel) : cluster(q.g, Math.min(0.045, Math.max(0.007, q.cell) * mul));
      const n = g.attributes.position.count;
      if (!n) continue;
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      const col = new Float32Array(n * 3), paint = new Float32Array(n), cc = new THREE.Color(q.c);
      for (let i = 0; i < n; i++) { col[i * 3] = cc.r; col[i * 3 + 1] = cc.g; col[i * 3 + 2] = cc.b; paint[i] = q.p; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setAttribute('aPaint', new THREE.BufferAttribute(paint, 1));
      g._spin = !!(q.wheel || q.crank); // pulled out of the ridden machine's batched instance (its rig draws them)
      parts.push(g);
    }
    geo = mergeGeometries(parts, false);
    if (geo.attributes.position.count / 3 <= def.tris) break;
  }
  if (def.fwdX) geo.rotateY(-Math.PI / 2); // +x forward -> +z forward
  geo.computeBoundingBox();
  const b = geo.boundingBox, cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
  geo.translate(-cx, -b.min.y, -cz); // centred on its footprint, standing on y = 0
  geo.computeBoundingBox(); geo.computeBoundingSphere();
  const size = geo.boundingBox.getSize(new THREE.Vector3());
  // The same centring as one matrix, for the body-only geometry (wheels/crank/pedals pulled out of it) and for
  // reading off where the spin parts and grips sit in the model's final local space.
  const M = new THREE.Matrix4().makeTranslation(-cx, -b.min.y, -cz);
  if (def.fwdX) M.multiply(new THREE.Matrix4().makeRotationY(-Math.PI / 2));
  const place = (box) => {
    const p = box.clone().applyMatrix4(M);
    return { x: (p.min.x + p.max.x) / 2, y: (p.min.y + p.max.y) / 2, z: (p.min.z + p.max.z) / 2, sx: p.max.x - p.min.x, sy: p.max.y - p.min.y, sz: p.max.z - p.min.z };
  };
  // wheels: the tyre ring and the rim/disc parts of the same wheel merge (nearest centres)
  const wheels = [];
  for (const q of src) {
    if (!q.wheel) continue;
    const at = place(q.g.boundingBox), r = Math.max(at.sx, at.sy, at.sz) / 2;
    const w = wheels.find((u) => Math.hypot(u.x - at.x, u.y - at.y, u.z - at.z) < 0.1);
    if (w) { w.r = Math.max(w.r, r); if (q.wheel === 'torus') w.tube = Math.min(at.sx, at.sy, at.sz) / 2; }
    else wheels.push({ ...at, r, tube: q.wheel === 'torus' ? Math.min(at.sx, at.sy, at.sz) / 2 : 0.015 });
  }
  // crank + pedals (bike only): the bottom bracket at the crank arms' centre, arms their half-height, pedals the
  // plate sizes and how far outboard of the bracket they sit (pedal parts split by which side of the bracket)
  let crank = null;
  const armBox = new THREE.Box3();
  const pedalSides = [new THREE.Box3(), new THREE.Box3()]; // [+x side, -x side] pedal plates
  let hasArm = false;
  for (const q of src) {
    if (!q.crank) continue;
    if (SPIN.arm.test(q.pn)) { armBox.union(q.g.boundingBox); hasArm = true; continue; }
    const c = q.g.boundingBox.getCenter(new THREE.Vector3());
    pedalSides[c.x >= (armBox.min.x + armBox.max.x) / 2 ? 0 : 1].union(q.g.boundingBox);
  }
  if (hasArm) {
    const bb = place(armBox);
    const pds = pedalSides.map((pbox) => (pbox.isEmpty() ? null : place(pbox)));
    const pd = pds[0] || pds[1];
    crank = {
      x: bb.x, y: bb.y, z: bb.z, // the bottom bracket (crank arms rotate about it, along local x)
      arm: Math.max(0.08, bb.sy / 2 + 0.02), // arm length: half the arms' box height (arms start opposed)
      lat: pd ? Math.max(0.05, Math.abs(pd.x - bb.x)) : 0.1, // how far outboard of the bracket the pedal sits
      w: pd ? Math.max(0.06, Math.min(pd.sx, 0.12)) : 0.09, d: pd ? Math.max(0.06, pd.sz) : 0.09, // pedal plate
    };
  }
  // handlebar grips: the two grip parts (or pairs), one per side, for the rider's hands
  const grips = [];
  for (const q of src) {
    if (!q.grip) continue;
    const at = place(q.g.boundingBox);
    const g = grips.find((u) => Math.sign(u.x) === Math.sign(at.x) && Math.hypot(u.x - at.x, u.z - at.z) < 0.12);
    if (g) { g.x = (g.x + at.x) / 2; g.y = (g.y + at.y) / 2; g.z = (g.z + at.z) / 2; }
    else grips.push({ x: at.x, y: at.y, z: at.z });
  }
  grips.sort((a, b2) => b2.x - a.x); // [left (+x), right (-x)]: the founder's left hand is the machine's +x side
  // the body without its spin parts: what the ridden machine's batched instance draws while its rig turns the rest
  const body = mergeGeometries(parts.filter((g) => !g._spin), false);
  if (body) { body.applyMatrix4(M); body.computeBoundingBox(); body.computeBoundingSphere(); }
  return { kind, geo, size, body, wheels, crank, grips, srcTris, tris: geo.attributes.position.count / 3 };
}

/**
 * The ridden machine's spinning parts, drawn separately from the parked fleet's one batched mesh: two wheels in
 * one InstancedMesh (spokes so the turn reads), and for the bike a second one holding both crank arms and pedal
 * plates as boxes (the pedals counter-rotate to stay level). Two draw calls while riding a bike, one on a scooter.
 */
function spinWheelGeo(r, tube) {
  const RUBBER = new THREE.Color(0x2A2638), METAL = new THREE.Color(0xC4C8D4);
  const paint = (g, c) => {
    g.deleteAttribute('uv');
    const n = g.attributes.position.count, col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g.toNonIndexed();
  };
  // built with the axle along z (the torus's own axis), turned to x at the end
  const hubR = r * 0.22;
  const parts = [
    paint(new THREE.TorusGeometry(r - tube, tube, 4, 16), RUBBER),
    paint(new THREE.CylinderGeometry(hubR, hubR, Math.max(0.03, tube * 1.6), 10).rotateX(Math.PI / 2), METAL),
  ];
  for (let i = 0; i < 3; i++) { // spokes, radial in the wheel plane: the turn itself is what reads at speed
    const len = r - tube - hubR * 0.5;
    const g = new THREE.BoxGeometry(Math.max(0.012, r * 0.06), len, 0.012);
    g.translate(0, hubR * 0.5 + len / 2, 0); g.rotateZ((i * Math.PI * 2) / 3);
    parts.push(paint(g, METAL));
  }
  const geo = mergeGeometries(parts, false).rotateY(Math.PI / 2); // spin axis +x (lateral, machine faces +z)
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds the parked fleet. props: buildProps() result (its placements are the furniture to keep clear of);
 * avoid: mission keep-out zones ({x, z, r, all}); spawn: the founder's spawn frame, for a few machines in view.
 */
export async function buildMicromobility(net, scene, props, { avoid = [], spawn = null } = {}) {
  const tpl = {};
  await Promise.all(Object.keys(MODELS).map(async (k) => { tpl[k] = await bakeModel(k); }));

  // ---- furniture clearance grid (every prop placement) ----
  const grid = new Map();
  const key = (x, z) => Math.floor(x / 4) + ':' + Math.floor(z / 4);
  const addPt = (x, z, r) => { const k = key(x, z); if (!grid.has(k)) grid.set(k, []); grid.get(k).push({ x, z, r }); };
  for (const [k, list] of Object.entries(props.P)) {
    if (k === 'awning') continue;
    const r = k === 'shelter' ? 2.0 : k === 'cart' || k === 'bench' || k === 'bikerack' ? 0.9 : 0.45;
    for (const it of list) addPt(it.x, it.z, r);
  }
  const clearOf = (x, z, r) => {
    const ix = Math.floor(x / 4), iz = Math.floor(z / 4);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const l = grid.get((ix + dx) + ':' + (iz + dz)); if (!l) continue;
      for (const q of l) if (Math.hypot(q.x - x, q.z - z) < r + q.r) return false;
    }
    return true;
  };
  const okSpot = (x, z) => net.rowClearance(x, z) > CURB + 0.15 && !net.insideBuilding(x, z, 0.45) && !avoid.some((a) => a.all && Math.hypot(x - a.x, z - a.z) < a.r);
  const items = [];
  // a machine of `kind` centred at (x, z) facing (fx, fz): both ends and the middle on clear sidewalk
  const fits = (kind, x, z, fx, fz) => {
    const h = tpl[kind].size.z / 2 - 0.1;
    for (const t of [-h, 0, h]) {
      const px = x + fx * t, pz = z + fz * t;
      if (!okSpot(px, pz) || !clearOf(px, pz, 0.35)) return false;
    }
    return true;
  };
  const place = (kind, x, z, yaw, col, extra = {}) => {
    const it = { kind, x, z, yaw, col, y: groundY(x, z, 200) ?? 0, ...extra };
    items.push(it);
    const h = tpl[kind].size.z / 2 - 0.1, fx = Math.sin(yaw), fz = Math.cos(yaw);
    for (const t of [-h, 0, h]) addPt(x + fx * t, z + fz * t, 0.3);
    return it;
  };
  const rnd = seeded(4242);
  const pick = (list, h) => list[Math.floor(h * 997) % list.length];

  // Lateral distance (from the street centreline, on `side`) to the building wall behind the sidewalk, or null when
  // the sidewalk is open (plaza, lot): dumped scooters and bike-share stations stand against shop fronts, out of
  // the walking line in the middle of the sidewalk.
  const wallLat = (e, p, rx, rz) => {
    // from the walk line out to the shop front behind the band
    for (let lat = e.half + Math.min(ZONE.walk + 0.2, WALK_W); lat < e.half + Math.max(WALK_W, 9); lat += 0.2) if (net.insideBuilding(p.x + rx * lat, p.z + rz * lat, 0)) return lat;
    return null;
  };
  // Bike-share station against the wall: 5 docks 0.9 m apart, bikes angled 30 deg off the wall with the front wheel
  // in the dock's jaw. (sx, sz): along the street; (rx, rz): toward the wall; wl: wall offset from (px, pz).
  const SPACING = 0.9, NDOCK = 5;
  let stations = 0;
  const station = (px, pz, sx, sz, rx, rz, wl, seed) => {
    const fx = sx * 0.866 + rx * 0.5, fz = sz * 0.866 + rz * 0.5, yaw = Math.atan2(fx, fz);
    const spots = [];
    for (let k = 0; k < NDOCK; k++) {
      const dl = wl - 0.6; // dock 0.6 m off the wall
      const dx = px + sx * k * SPACING + rx * dl, dz = pz + sz * k * SPACING + rz * dl;
      const x = dx - fx * 0.52, z = dz - fz * 0.52; // bike centre: its front axle at the dock
      if (!okSpot(dx, dz) || !clearOf(dx, dz, 0.35) || !fits('bike', x, z, fx, fz)) return false;
      spots.push({ x, z, dx, dz });
    }
    const empty = Math.floor(hash01(seed) * 8); // that dock is empty (5-7 of 8: none, a full station)
    spots.forEach((q, k) => {
      const d = place('dock', q.dx, q.dz, yaw, SHARE, { fixed: true, out: { x: -rx, z: -rz } }); // out: toward the street
      if (k !== empty) { const bk = place('bike', q.x, q.z, yaw, SHARE, { share: true }); bk.dockRef = d; d.occupied = true; }
    });
    stations++;
    return true;
  };

  // ---- in the opening view: a bike-share station on the spawn sidewalk's shop fronts, scooters at the kerb ----
  if (spawn) {
    const sp = { x: spawn.x - spawn.rx * (spawn.half + ZONE.walk), z: spawn.z - spawn.rz * (spawn.half + ZONE.walk) }; // street centre under the spawn point
    for (let a = 7; a < 16; a += 0.5) {
      const p = { x: sp.x + spawn.fx * a, z: sp.z + spawn.fz * a };
      const wl = wallLat(spawn, p, spawn.rx, spawn.rz);
      if (wl !== null && station(p.x, p.z, spawn.fx, spawn.fz, spawn.rx, spawn.rz, wl, 7)) break;
    }
    const want = [['escooter', 3.5, 0.12, COLS.escooter[0]], ['kick', 6, -0.2, COLS.kick[0]]];
    let a = 3;
    for (const [kind, a0, jit, col] of want) {
      for (a = Math.max(a, a0); a < a0 + 12; a += 0.5) {
        const lat = ZONE.furniture - ZONE.walk; // spawn stands on the walk line; a dockless scooter sits in the furniture zone
        const x = spawn.x + spawn.fx * a + spawn.rx * lat, z = spawn.z + spawn.fz * a + spawn.rz * lat;
        const yaw = Math.atan2(spawn.fx, spawn.fz) + jit;
        if (!fits(kind, x, z, Math.sin(yaw), Math.cos(yaw))) continue;
        place(kind, x, z, yaw, col); a += tpl[kind].size.z + 0.4; break;
      }
    }
  }

  // ---- bikes locked at the existing bike racks (hoops run across the sidewalk; bikes stand beside them) ----
  for (const r of props.P.bikerack || []) {
    const h = hash01(r.x * 13.1 + r.z * 7.7);
    if (h > 0.6) continue;
    const ax = Math.cos(r.yaw), az = -Math.sin(r.yaw); // the rack's local x: across the sidewalk
    const sx = Math.sin(r.yaw), sz = Math.cos(r.yaw); // local z: along the street
    for (const side of h < 0.22 ? [1, -1] : [h < 0.41 ? 1 : -1]) {
      const flip = hash01(h * 31 + side) < 0.5 ? 1 : -1;
      const yaw = Math.atan2(ax * flip, az * flip);
      // the rack reaches the kerb edge: slide the bike along its hoops toward whichever end is clear sidewalk
      for (const shift of [0, 0.25, -0.25]) {
        const x = r.x + sx * 0.45 * side + ax * shift, z = r.z + sz * 0.45 * side + az * shift;
        if (!okSpot(x + ax * 0.75, z + az * 0.75) || !okSpot(x - ax * 0.75, z - az * 0.75)) continue;
        place('bike', x, z, yaw, pick(COLS.bike, hash01(h * 77 + side)), { locked: true });
        break;
      }
    }
  }

  // ---- along every street side: a bike-share station on some blocks, dockless scooters, a few free bikes ----
  for (const e of net.edges) {
    if (e.len < 24) continue;
    const r0 = (net.nodeR.get(e.from) || 0) + 4, r1 = (net.nodeR.get(e.to) || 0) + 4;
    for (const side of [1, -1]) {
      const frame = (s) => { const p = net.sample(e, s, {}); return { p, rx: -p.dz * side, rz: p.dx * side }; };
      if (e.len > 50 && hash01(e.id * 3.7 + side * 1.3) < 0.3) {
        for (let s = r0 + 2; s < e.len - r1 - NDOCK * SPACING; s += 1.5) {
          const { p, rx, rz } = frame(s);
          if (isInner(net, e, side, s)) continue;
          const wl = wallLat(e, p, rx, rz);
          if (wl !== null && station(p.x, p.z, p.dx, p.dz, rx, rz, wl, e.id + s)) break;
        }
      }
      for (let s0 = r0 + rnd() * 6; s0 < e.len - r1; s0 += 6 + rnd() * 6) {
        const h = hash01(e.id * 91.3 + s0 * 3.1 + side * 17);
        if (h > 0.3) continue;
        const kind = h < 0.05 ? 'bike' : h < 0.19 ? 'escooter' : 'kick';
        // a third of the scooters are dumped against a shop front instead of at the kerb
        const atWall = kind !== 'bike' && hash01(h * 51) < 0.35;
        // the kerb band is busy with meters and lamps: look for a gap a little either side
        for (const s of [s0, s0 + 1.6, s0 - 1.6, s0 + 3.2]) {
          if (s < r0 || s > e.len - r1 || isInner(net, e, side, s)) continue; // never in a dual carriageway's median
          const { p, rx, rz } = frame(s);
          const wl = atWall ? wallLat(e, p, rx, rz) : null;
          const lat = wl !== null ? wl - 0.55 : e.half + ZONE.furniture;
          const along = Math.atan2(p.dx, p.dz) + (hash01(h * 13) < 0.5 ? 0 : Math.PI);
          const yaw = along + (hash01(h * 71) - 0.5) * (wl !== null ? 0.8 : 0.5);
          const x = p.x + rx * lat, z = p.z + rz * lat;
          if (!fits(kind, x, z, Math.sin(yaw), Math.cos(yaw))) continue;
          place(kind, x, z, yaw, pick(COLS[kind], hash01(h * 191)));
          break;
        }
      }
    }
  }

  // test mode: where each machine stands relative to the carriageway edge (BANDMICRO line)
  if (TEST_MODE) {
    const pct = (a, p) => { const x = [...a].sort((u, v) => u - v); return +x[Math.min(x.length - 1, Math.floor(p * x.length))].toFixed(2); };
    const by = {};
    for (const it of items) {
      const rc = net.rowClearance(it.x, it.z), o = (by[it.kind] ??= { n: 0, rc: [], onAsphalt: 0, pastBand: 0 });
      o.n++; o.rc.push(rc); if (rc < 0) o.onAsphalt++; if (rc > 3.6) o.pastBand++;
    }
    console.error('BANDMICRO ' + JSON.stringify(Object.fromEntries(Object.entries(by).map(([k, o]) => [k, { n: o.n, p10: pct(o.rc, 0.1), p50: pct(o.rc, 0.5), p90: pct(o.rc, 0.9), onAsphalt: o.onAsphalt, pastBand: o.pastBand }]))));
  }

  // ---- colliders: people walk round parked machines; cars don't stop on them (they knock them over) ----
  const grp = groups(G.PROP, ALL & ~G.CAR);
  const addCollider = (it) => {
    const s = tpl[it.kind].size, hx = Math.max(0.1, s.x * 0.4), hz = Math.max(0.1, s.z * 0.42), hy = Math.min(0.6, s.y / 2);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), it.yaw);
    it.collider = phys.world.createCollider(phys.R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(it.x, it.y + hy, it.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setCollisionGroups(grp));
  };
  const dropCollider = (it) => { if (it.collider) { phys.world.removeCollider(it.collider, false); it.collider = null; } };
  for (const it of items) addCollider(it);

  // ---- one BatchedMesh: all four models, a pool of instances re-pointed at the nearest machines ----
  const POOL = Object.values(CAP).reduce((a, b) => a + b, 0) + 2;
  // vertex budget: the four models plus the rideables' body-only variants (the ridden machine's instance switches
  // to one while its wheels/pedals spin in the ride rig)
  let nv = 0;
  for (const k in tpl) nv += tpl[k].geo.attributes.position.count + (RIDEABLE.has(k) && tpl[k].body ? tpl[k].body.attributes.position.count : 0);
  const mat = toonMat({ vertexColors: true, side: THREE.DoubleSide }, {
    key: 'micro',
    // per-instance livery on the painted parts only (frame, deck, post); trim keeps its own colour
    hooks: { vertPars: 'attribute float aPaint;', vertBegin: '#if defined(USE_INSTANCING_COLOR) || defined(USE_BATCHING_COLOR)\nvColor.rgb = mix(color.rgb, vColor.rgb, aPaint);\n#endif' },
  });
  const mesh = new THREE.BatchedMesh(POOL, nv, 0, mat);
  mesh.frustumCulled = false; // per-instance culling still runs (perObjectFrustumCulled)
  mesh.castShadow = false; mesh.receiveShadow = true;
  const gid = {}, gidBody = {};
  for (const k in tpl) {
    gid[k] = mesh.addGeometry(tpl[k].geo);
    if (RIDEABLE.has(k) && tpl[k].body) gidBody[k] = mesh.addGeometry(tpl[k].body);
  }

  // ---- the ride rig (wheels and pedals of the one machine being ridden) ----
  const spinMat = toonMat({ vertexColors: true, side: THREE.DoubleSide }, { key: 'microSpin' });
  const rigs = new Map(); // kind -> { group, wheels, crank, phase, r } (only one machine is ridden at a time)
  function makeRig(kind) {
    const t = tpl[kind];
    if (!t.wheels.length) return null; // (every rideable has its tyres read off; none has ever failed)
    const group = new THREE.Group();
    const wheels = new THREE.InstancedMesh(spinWheelGeo(t.wheels[0].r, t.wheels[0].tube || 0.015), spinMat, t.wheels.length);
    wheels.frustumCulled = false; wheels.castShadow = false; wheels.receiveShadow = true;
    group.add(wheels);
    let crank = null;
    if (t.crank) {
      const box = new THREE.BoxGeometry(1, 1, 1);
      const n = box.attributes.position.count, col = new Float32Array(n * 3), c = new THREE.Color(0x9EA3B0);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      box.setAttribute('color', new THREE.BufferAttribute(col, 3));
      box.deleteAttribute('uv');
      crank = new THREE.InstancedMesh(box, spinMat, 4); // arm L, arm R, pedal L, pedal R
      crank.frustumCulled = false; crank.castShadow = false; crank.receiveShadow = true;
      group.add(crank);
    }
    group.visible = false;
    scene.add(group);
    const rig = { group, wheels, crank, phase: 0, r: t.wheels[0].r };
    rigs.set(kind, rig);
    return rig;
  }
  const slots = [];
  const shadowRoot = new THREE.Group(); scene.add(shadowRoot);
  const white = new THREE.Color(1, 1, 1);
  for (let i = 0; i < POOL; i++) {
    const id = mesh.addInstance(gid.dock);
    mesh.setVisibleAt(id, false); mesh.setColorAt(id, white);
    const blob = makeContactShadow(1, 1); blob.visible = false; shadowRoot.add(blob);
    slots.push({ id, item: null, blob });
  }
  scene.add(mesh);

  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1), _c = new THREE.Color(), UP = new THREE.Vector3(0, 1, 0);
  const _q2 = new THREE.Quaternion(), _m2 = new THREE.Matrix4(), _m3 = new THREE.Matrix4(), FWD = new THREE.Vector3(0, 0, 1), _ps = new THREE.Vector3(); // _ps: rig part scale (_s stays unit)
  const itemMatrix = (it, out) => {
    _q.setFromAxisAngle(UP, it.yaw);
    if (it.tilt) _q.premultiply(it.tilt);
    return out.compose(_p.set(it.x, it.y, it.z), _q, _s);
  };
  function writeSlot(sl, it) {
    sl.item = it; it.slot = sl;
    mesh.setGeometryIdAt(sl.id, gid[it.kind]);
    mesh.setMatrixAt(sl.id, itemMatrix(it, _m));
    mesh.setColorAt(sl.id, _c.set(it.col));
    mesh.setVisibleAt(sl.id, true);
    const b = sl.blob;
    if (it.kind !== 'dock' && !it.tilt && !it.ridden) {
      const s = tpl[it.kind].size;
      b.visible = true; b.position.set(it.x, it.y + 0.03, it.z); b.rotation.set(0, it.yaw, 0); b.scale.set(s.x * 1.3 + 0.2, 1, s.z * 1.05);
    } else b.visible = false;
  }
  let lastC = null, near = [];
  function stream(center, force = false) {
    if (!force && lastC && Math.hypot(center.x - lastC.x, center.z - lastC.z) < 20) return;
    lastC = { x: center.x, z: center.z };
    const cand = items.filter((it) => !it.ridden && Math.abs(it.x - center.x) < RADIUS && Math.abs(it.z - center.z) < RADIUS)
      .map((it) => ({ it, d: Math.hypot(it.x - center.x, it.z - center.z) })).filter((q) => q.d < RADIUS).sort((a, b) => a.d - b.d);
    const n = {}; near = [];
    for (const { it } of cand) { if ((n[it.kind] = (n[it.kind] || 0) + 1) <= CAP[it.kind]) near.push(it); }
    for (const sl of slots) if (sl.item && !sl.item.ridden) { sl.item.slot = null; sl.item = null; }
    let i = 0;
    for (const it of near) {
      while (i < slots.length && slots[i].item) i++; // the ridden machine keeps its slot
      if (i >= slots.length) break;
      writeSlot(slots[i], it);
    }
    for (const sl of slots) if (!sl.item) { mesh.setVisibleAt(sl.id, false); sl.blob.visible = false; }
    stats.shown = near.length;
  }

  // Cars clip parked machines over like other furniture (no collider for them): topple away along their travel.
  function knockCheck(vehicles) {
    for (const v of vehicles) {
      const sp = Math.abs(v.speed);
      if (sp < 2.5) continue;
      const p = v.curP, h = v.heading(), fx = Math.sin(h), fz = Math.cos(h);
      const hl = v.tpl.size.z / 2 + 0.3, hw = v.tpl.size.x / 2 + 0.25;
      for (const it of near) {
        if (it.tilt || it.fixed || it.ridden) continue;
        const rx = it.x - p.x, rz = it.z - p.z;
        if (Math.abs(rx) > 6 || Math.abs(rz) > 6 || Math.abs(it.y - p.y) > 2) continue;
        if (Math.abs(rx * fx + rz * fz) < hl && Math.abs(rx * -fz + rz * fx) < hw) {
          const lv = v.body.linvel(), l = Math.hypot(lv.x, lv.z) || 1;
          it.tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(lv.z / l, 0, -lv.x / l), 1.45);
          it.x += (lv.x / l) * 0.6; it.z += (lv.z / l) * 0.6;
          dropCollider(it);
          if (it.dockRef) { it.dockRef.occupied = false; it.dockRef = null; } // knocked out of its dock's jaw
          if (it.slot) writeSlot(it.slot, it);
        }
      }
    }
  }

  // nearest rideable machine to (x, z) within maxD of its footprint
  function nearest(x, z, maxD = 2.2) {
    let best = null, bd = maxD;
    for (const it of near) {
      if (!RIDEABLE.has(it.kind) || it.ridden) continue;
      const d = Math.hypot(it.x - x, it.z - z) - 0.35;
      if (d < bd) { bd = d; best = it; }
    }
    return best ? { item: best, d: bd } : null;
  }
  // Ride handover: the ridden machine leaves the parked set (no collider, no shadow blob) and follows the rider.
  // Its batched instance switches to the body-only geometry; the ride rig draws its wheels and pedals, spinning.
  function take(it) {
    dropCollider(it);
    it.wasShare = !!it.share;
    it.ridden = true; it.tilt = null; it.locked = false; it.share = false;
    if (it.dockRef) { it.dockRef.occupied = false; it.dockRef = null; } // the dock's jaw is free again
    if (!it.slot) { const sl = slots.find((s) => !s.item) || slots[slots.length - 1]; if (sl.item) sl.item.slot = null; writeSlot(sl, it); }
    if (gidBody[it.kind] && it.slot) mesh.setGeometryIdAt(it.slot.id, gidBody[it.kind]);
    it.slot.blob.visible = false;
    const rig = rigs.get(it.kind) || makeRig(it.kind);
    if (rig) { rig.group.visible = true; rig.phase = 0; }
    return it;
  }
  function moveRidden(it, x, y, z, yaw, roll) {
    it.x = x; it.y = y; it.z = z; it.yaw = yaw;
    const rig = rigs.get(it.kind);
    _q.setFromAxisAngle(UP, yaw);
    _q.multiply(_q2.setFromAxisAngle(FWD, roll || 0));
    if (rig) { rig.group.position.set(x, y, z); rig.group.quaternion.copy(_q); }
    if (!it.slot) return;
    mesh.setMatrixAt(it.slot.id, _m.compose(_p.set(x, y, z), _q, _s));
  }
  // Per frame while ridden: wheels (and the crank, geared down 2.4:1) turn with travel.
  function spinRidden(it, v, dt) {
    const rig = rigs.get(it.kind);
    if (!rig || !rig.group.visible) return;
    const t = tpl[it.kind];
    rig.phase += (v / rig.r) * dt;
    const ph = rig.phase;
    for (let i = 0; i < t.wheels.length; i++) {
      const w = t.wheels[i];
      rig.wheels.setMatrixAt(i, _m.makeRotationX(ph).setPosition(w.x, w.y, w.z));
    }
    rig.wheels.instanceMatrix.needsUpdate = true;
    const c = rig.crank, k = t.crank;
    if (c && k) {
      const a = ph / 2.4; // the crank turns with the wheel, geared down
      // every part: about the bottom bracket (k.x, k.y, k.z), turned by its crank angle
      const at = (ang) => _m.makeTranslation(k.x, k.y, k.z).multiply(_m3.makeRotationX(ang));
      for (const [i, side, ang] of [[0, 1, a], [1, -1, a + Math.PI]]) { // the two arms, opposed
        at(ang).multiply(_m2.makeTranslation(side * k.lat * 0.8, k.arm / 2, 0)).scale(_ps.set(0.024, k.arm, 0.04));
        c.setMatrixAt(i, _m);
      }
      for (const [i, side, ang] of [[2, 1, a], [3, -1, a + Math.PI]]) { // pedals at the arm ends, kept level
        at(ang).multiply(_m2.makeTranslation(side * k.lat, k.arm, 0)).multiply(_m3.makeRotationX(-ang)).scale(_ps.set(k.w, 0.02, k.d));
        c.setMatrixAt(i, _m);
      }
      c.instanceMatrix.needsUpdate = true;
    }
  }
  // left where the rider got off (or fell off: tilt), parked like the rest — its rig stops drawing and the
  // batched instance goes back to the full model (static wheels and pedals, as parked)
  function park(it, tilt = null) {
    it.ridden = false; it.tilt = tilt;
    it.y = groundY(it.x, it.z, it.y + 2, 6) ?? it.y;
    if (!tilt) addCollider(it);
    const rig = rigs.get(it.kind);
    if (rig) rig.group.visible = false;
    if (it.slot) writeSlot(it.slot, it);
    lastC = null;
  }

  // ---- bike-share docks: an empty dock near the rider, and docking a machine back into one ----
  // nearest unoccupied dock centre to (x, z) within maxD (docks stream in `near` like everything else)
  function nearestDock(x, z, maxD = 2.6) {
    let best = null, bd = maxD;
    for (const it of near) {
      if (it.kind !== 'dock' || it.occupied || it.tilt) continue;
      const d = Math.hypot(it.x - x, it.z - z);
      if (d < bd) { bd = d; best = it; }
    }
    return best;
  }
  // the machine goes back into the dock's jaw, posed as the station places them (angled 30 deg off the wall, front
  // axle in the jaw): one empty dock fills, the machine rejoins the share fleet, the founder steps off beside it
  function redock(it, dock) {
    dropCollider(it);
    const fx = Math.sin(dock.yaw), fz = Math.cos(dock.yaw);
    it.x = dock.x - fx * 0.52; it.z = dock.z - fz * 0.52; it.yaw = dock.yaw;
    it.y = groundY(it.x, it.z, dock.y + 2, 6) ?? dock.y;
    it.ridden = false; it.tilt = null; it.share = true; it.locked = false;
    it.dockRef = dock; dock.occupied = true;
    park(it);
    return it;
  }

  // handlebar grip positions in world space (for the rider's hands, Ride.poseArms): [left, right] or null
  const _g = [new THREE.Vector3(), new THREE.Vector3()];
  function rigGrips(it) {
    const rig = rigs.get(it.kind), t = tpl[it.kind];
    if (!rig || !rig.group.visible || t.grips.length < 2) return null;
    rig.group.updateMatrixWorld();
    _g[0].set(t.grips[0].x, t.grips[0].y, t.grips[0].z).applyMatrix4(rig.group.matrixWorld);
    _g[1].set(t.grips[1].x, t.grips[1].y, t.grips[1].z).applyMatrix4(rig.group.matrixWorld);
    return _g;
  }

  // pedal top-face positions in world space (for the rider's feet, Ride.poseLegs): [left, right] or null.
  // Exactly the transform spinRidden draws the plates with - the bottom bracket, the arm turned by its
  // crank angle (ph/2.4, the two arms opposed) and the plate kept level by -ang - so the contact patch
  // matches the visible pedal; +0.01 is the plate's half-thickness. Call after spinRidden.
  const _pd = [new THREE.Vector3(), new THREE.Vector3()];
  function rigPedals(it) {
    const rig = rigs.get(it.kind), t = tpl[it.kind];
    if (!rig || !rig.group.visible || !t.crank) return null;
    rig.group.updateMatrixWorld();
    const k = t.crank, a = rig.phase / 2.4;
    for (const [i, side, ang] of [[0, 1, a], [1, -1, a + Math.PI]]) {
      _pd[i].set(k.x + side * k.lat, k.y + Math.cos(ang) * k.arm + 0.01, k.z + Math.sin(ang) * k.arm).applyMatrix4(rig.group.matrixWorld);
    }
    return _pd;
  }

  // test placement (key B): move a parked machine to (x, z, yaw)
  function relocate(it, x, z, yaw) {
    dropCollider(it);
    it.x = x; it.z = z; it.yaw = yaw; it.tilt = null;
    park(it);
  }

  const stats = {
    items: items.length, stations, shown: 0,
    byKind: items.reduce((o, it) => ((o[it.kind] = (o[it.kind] || 0) + 1), o), {}),
    tris: Object.fromEntries(Object.entries(tpl).map(([k, t]) => [k, `${t.srcTris}->${t.tris}`])),
    // the ride rig read off each rideable model (m, model space): size, grips, wheel centres/radii, crank
    rig: Object.fromEntries(Object.entries(tpl).filter(([k]) => RIDEABLE.has(k)).map(([k, t]) => {
      const r2 = (v) => Math.round(v * 100) / 100;
      // tris: full model / the body-only variant the ridden instance draws / the rig's own wheels (+ crank)
      const rigTris = t.wheels.length * spinWheelGeo(t.wheels[0].r, t.wheels[0].tube || 0.015).attributes.position.count / 3 + (t.crank ? 48 : 0);
      return [k, { tris: [t.tris, t.body.attributes.position.count / 3, rigTris], size: [r2(t.size.x), r2(t.size.y), r2(t.size.z)], grips: t.grips.map((g) => [r2(g.x), r2(g.y), r2(g.z)]),
        wheels: t.wheels.map((w) => [r2(w.y), r2(w.z), r2(w.r)]), crank: t.crank ? [r2(t.crank.y), r2(t.crank.z), r2(t.crank.arm), r2(t.crank.lat)] : null }];
    })),
  };
  // wheel turns the ride rig of `kind` has drawn since the last mount (test-mode proof lines)
  const rigTurns = (kind) => { const r = rigs.get(kind); return r ? r.phase / (Math.PI * 2) : 0; };
  return { items, tpl, mesh, stream, nearest, take, moveRidden, spinRidden, rigGrips, rigPedals, rigTurns, park, relocate, nearestDock, redock, knockCheck, stats, get near() { return near; } };
}
