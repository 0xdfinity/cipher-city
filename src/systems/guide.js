// Wayfinding + trip stats: the route to the current objective (minimap line + chevrons on the street), the street
// you're on and which way you're heading, distance travelled on foot / at the wheel, % of the map explored, and the
// feet of the current handbrake slide. Reads game state only; nothing here steers, assists or changes gameplay.
//
// Routes use the existing graphs only, so they never cut through a building:
//   - at the wheel: A* over the street graph (RoadNet edges), from where the car is along its street to where the
//     target sits along its street (no snap to a junction behind you), driving one-way streets only along their
//     arrows (the shortest legal route; the old one-ways-ignored route only when no legal one exists);
//   - on foot: the pedestrian NavMesh (game.pedNav: sidewalks, plazas, crossings) once it has loaded, the street
//     graph until then.
// Re-planned a few times a second from the player's current position, so wandering off always re-routes.
import * as THREE from 'three';
import { groundY } from '../core/physics.js';
import { TEST_MODE } from '../core/config.js';
import { findPedPath, pedRegionAt } from '../world/pednav.js';
import { MinHeap } from '../utils/heap.js';

const CELL = 25; // exploration grid (m)
const cellKey = (ix, iz) => ix * 4096 + iz;
const SEE_R = 40; // a cell counts as explored once you've been within this distance of its centre

/** Points of edge e from distance s0 to s1 along it (either direction), endpoints included. */
function edgeSpan(net, e, s0, s1) {
  const out = [net.sample(e, s0, {})];
  if (s1 > s0) { for (let i = 0; i < e.pts.length; i++) if (e.cum[i] > s0 && e.cum[i] < s1) out.push(e.pts[i]); }
  else { for (let i = e.pts.length - 1; i >= 0; i--) if (e.cum[i] < s0 && e.cum[i] > s1) out.push(e.pts[i]); }
  out.push(net.sample(e, s1, {}));
  return out.map((p) => ({ x: p.x, z: p.z }));
}

/**
 * Shortest street-graph route between two points: from the projection of (x0, z0) on its nearest street, along the
 * streets, to the projection of (x1, z1) on its nearest street, so it never cuts through a building and never begins
 * by snapping to a junction behind you.
 *
 * `legal` (at the wheel): one-way streets are only driven from -> to, which applies to the street you are on (on a
 * one-way you leave by the junction ahead), every street in between, and the target's street (a one-way is entered
 * at its from end; a target behind you on your own one-way goes round the block). That is the shortest legal route.
 * If no legal route exists (the target is on a one-way stub only reachable against the arrows, or the graph is cut),
 * it falls back to the shortest route ignoring one-ways, as before, rather than showing nothing. On foot (`legal`
 * false) one-ways don't apply. Returns [{x, z}] starting at (x0, z0) and ending at (x1, z1), or null; `out.legal`
 * says which rule produced it.
 */
function streetRoute(net, x0, z0, x1, z1, legal = false, out = {}) {
  const a = net.nearestEdge(x0, z0, 80), b = net.nearestEdge(x1, z1, 80);
  if (!a || !b) return null;
  if (legal) {
    const p = streetSearch(net, a, b, x0, z0, x1, z1, true);
    if (p) { out.legal = true; return p; }
  }
  out.legal = false;
  return streetSearch(net, a, b, x0, z0, x1, z1, false);
}

function streetSearch(net, a, b, x0, z0, x1, z1, legal) {
  const head = [{ x: x0, z: z0 }], tail = [{ x: x1, z: z1 }];
  const ok = (e, n) => !legal || !e.oneway || e.from === n; // may e be driven leaving node n?
  // same street: straight along it, if that direction is allowed
  if (a.e === b.e && (!legal || !a.e.oneway || b.s >= a.s)) return [...head, ...edgeSpan(net, a.e, a.s, b.s), ...tail];
  const g = new Map(), came = new Map(), open = new MinHeap();
  const h = (n) => { const p = net.nodes.get(n); return p ? Math.hypot(p[0] - x1, p[2] - z1) : 0; };
  // leave the start street by either end (a one-way: only its to end, the junction ahead along the arrows)
  for (const [n, c] of [[a.e.from, a.s], [a.e.to, a.e.len - a.s]]) {
    if (legal && a.e.oneway && n !== a.e.to) continue;
    if (c < (g.get(n) ?? Infinity)) { g.set(n, c); came.set(n, null); open.push(c + h(n), n); }
  }
  // enter the goal street at either end (a one-way: only at its from end)
  const goal = new Map();
  if (!legal || !b.e.oneway) goal.set(b.e.to, b.e.len - b.s);
  goal.set(b.e.from, b.s);
  let best = null, bestCost = Infinity, it = 0;
  while (open.size && it++ < 20000) {
    const cur = open.pop()[1];
    const gc = g.get(cur);
    if (gc + h(cur) >= bestCost) break;
    if (goal.has(cur) && gc + goal.get(cur) < bestCost) { bestCost = gc + goal.get(cur); best = cur; }
    for (const e of net.adj.get(cur) || []) {
      if (e === b.e || !ok(e, cur)) continue; // the goal street is entered from its end node, handled above
      const nb = e.from === cur ? e.to : e.from;
      const ng = gc + e.len;
      if (ng < (g.get(nb) ?? Infinity)) { g.set(nb, ng); came.set(nb, { n: cur, e }); open.push(ng + h(nb), nb); }
    }
  }
  if (best === null) return null;
  const mid = [];
  let n = best;
  while (came.get(n)) {
    const { n: prev, e } = came.get(n);
    const seq = e.from === prev ? e.pts : [...e.pts].reverse();
    for (let i = seq.length - 1; i >= 1; i--) mid.push({ x: seq[i].x, z: seq[i].z });
    n = prev;
  }
  mid.reverse();
  const first = edgeSpan(net, a.e, a.s, n === a.e.from ? 0 : a.e.len);
  const last = edgeSpan(net, b.e, best === b.e.from ? 0 : b.e.len, b.s);
  return [...head, ...first, ...mid, ...last, ...tail];
}

/**
 * Test-mode measurement: a route sampled every 2 m (first/last 3 m skipped: the player and the target), each sample
 * checked against the street it runs along (nearestEdge within the carriageway): `wrong` counts samples on a one-way
 * street heading against its from -> to direction (cos < -0.7, so a crossing street at a junction never counts).
 */
function routeAudit(net, path) {
  const r = { samples: 0, oneway: 0, wrong: 0, inBuilding: 0, len: 0 };
  if (!path) return r;
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z));
  r.len = cum[cum.length - 1];
  let i = 1;
  for (let s = 3; s < r.len - 3; s += 2) {
    while (i < cum.length - 1 && cum[i] < s) i++;
    const p = path[i - 1], q = path[i], L = cum[i] - cum[i - 1];
    if (L < 1e-6) continue;
    const t = (s - cum[i - 1]) / L, x = p.x + (q.x - p.x) * t, z = p.z + (q.z - p.z) * t, ux = (q.x - p.x) / L, uz = (q.z - p.z) / L;
    r.samples++;
    if (net.insideBuilding(x, z)) r.inBuilding++;
    const n = net.nearestEdge(x, z, 20);
    if (!n || n.d > n.e.half || !n.e.oneway) continue;
    r.oneway++;
    if (ux * n.dx + uz * n.dz < -0.7) r.wrong++;
  }
  return r;
}

// nearest point on the pedestrian mesh within ~10 m (the player may be standing on a carriageway)
function onMesh(nav, x, z) {
  if (pedRegionAt(nav, x, z)) return { x, z };
  for (let r = 1.5; r <= 10; r += 1.5) {
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (pedRegionAt(nav, px, pz)) return { x: px, z: pz };
    }
  }
  return null;
}

/** Walking route on the pedestrian NavMesh, or null if either end is far off it / they are not connected. */
function walkRoute(nav, x0, z0, x1, z1) {
  const a = onMesh(nav, x0, z0), b = onMesh(nav, x1, z1);
  if (!a || !b) return null;
  const p = findPedPath(nav, a.x, a.z, b.x, b.z);
  if (!p) return null;
  return [{ x: x0, z: z0 }, ...p, { x: x1, z: z1 }];
}

const CARD = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
/** Compass point for a yaw whose forward is (sin yaw, cos yaw); world x = east, z = south. */
function cardinal(yaw) {
  const deg = (Math.atan2(Math.sin(yaw), -Math.cos(yaw)) * 180) / Math.PI;
  return CARD[Math.round(((deg + 360) % 360) / 45) % 8];
}

export class Guide {
  constructor(game) {
    this.g = game;
    this.path = null; // [{x, z}] player -> objective, for the minimap
    this.routeLen = 0;
    this.mode = '';
    this.replanT = 0; this.from = null; this.to = null; this.ms = 0;
    this.footM = 0; this.driveM = 0; this.last = null;
    this.street = ''; this.streetEdge = null; this.heading = 'N';
    this.drift = { on: false, ft: 0, quiet: 0 };
    this.yCache = new Map();
    this.buildExplore();
    this.buildChevrons();
    // test mode: the one-way audit (GUIDEPROOF) runs on test key [ , not at every load — it is 60 route plans, and
    // its log line crowded the self-test out of the screenshot tool's 10-line console window
  }

  // Test mode only (measurement, no state): driving routes between 60 seeded street spots, planned the old way
  // (one-ways ignored) and the new way, each audited against the one-way direction of the streets it runs along.
  // Logs one GUIDEPROOF line: totals (legalWrong must be 0; fallback routes, where no legal route exists, may still
  // run against the arrows), and the first route that used to run the wrong way down a one-way.
  proveOneways() {
    const net = this.g.net;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const tot = { routes: 0, oldWrongRoutes: 0, oldWrong: 0, newWrongRoutes: 0, newWrong: 0, legalWrong: 0, fallback: 0, fallbackWrong: 0, newInBuilding: 0, oldM: 0, newM: 0, ms: 0 };
    let example = null;
    const r1 = (v) => Math.round(v * 10) / 10;
    for (let k = 0; k < 60; k++) {
      const A = net.randomLaneSpot(rnd), B = net.randomLaneSpot(rnd);
      if (!A || !B) continue;
      const a = net.sample(A.e, A.s, {}), b = net.sample(B.e, B.s, {});
      const t0 = performance.now(), info = {};
      const pNew = streetRoute(net, a.x, a.z, b.x, b.z, true, info);
      tot.ms = Math.max(tot.ms, performance.now() - t0);
      const pOld = streetRoute(net, a.x, a.z, b.x, b.z, false);
      if (!pNew || !pOld) continue;
      const o = routeAudit(net, pOld), n = routeAudit(net, pNew);
      tot.routes++; tot.oldM += o.len; tot.newM += n.len; tot.newInBuilding += n.inBuilding;
      if (!info.legal) tot.fallback++;
      if (o.wrong) { tot.oldWrongRoutes++; tot.oldWrong += o.wrong; }
      if (n.wrong) { tot.newWrongRoutes++; tot.newWrong += n.wrong; if (info.legal) tot.legalWrong += n.wrong; else tot.fallbackWrong += n.wrong; }
      if (!example && o.wrong && info.legal) example = { from: [r1(a.x), r1(a.z)], to: [r1(b.x), r1(b.z)], fromStreet: A.e.name, toStreet: B.e.name, old: { m: r1(o.len), samples: o.samples, onOneway: o.oneway, wrongWay: o.wrong }, now: { m: r1(n.len), samples: n.samples, onOneway: n.oneway, wrongWay: n.wrong, inBuilding: n.inBuilding } };
    }
    tot.oldM = Math.round(tot.oldM); tot.newM = Math.round(tot.newM); tot.ms = r1(tot.ms);
    console.error('GUIDEPROOF ' + JSON.stringify({ ...tot, example }));
  }

  // Playable cells: every 25 m cell a street or its sidewalks touch. Explored = cells seen / playable cells.
  buildExplore() {
    const net = this.g.net, cells = new Set();
    const key = (x, z) => cellKey(Math.floor(x / CELL), Math.floor(z / CELL));
    for (const e of net.edges) {
      for (let s = 0; s <= e.len; s += 6) {
        const p = net.sample(e, s, {});
        for (const off of [0, e.half + 2, -(e.half + 2)]) cells.add(key(p.x - p.dz * off, p.z + p.dx * off));
      }
    }
    this.cells = cells; this.seen = new Set();
  }

  explored() { return this.cells.size ? this.seen.size / this.cells.size : 0; }

  // Ground chevrons: one instanced mesh (1 draw call, no texture), flat unlit like the mission rings.
  buildChevrons() {
    const s = new THREE.Shape();
    s.moveTo(0, 0.55); s.lineTo(0.7, -0.15); s.lineTo(0.7, -0.5); s.lineTo(0, 0.2); s.lineTo(-0.7, -0.5); s.lineTo(-0.7, -0.15); s.closePath();
    const geo = new THREE.ShapeGeometry(s).rotateX(-Math.PI / 2); // shape +y -> world -z; rotated per instance below
    geo.rotateY(Math.PI); // tip along +z (the instance's forward)
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x3EE6FF).multiplyScalar(1.15), transparent: true, opacity: 0.72, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.MAX = 40;
    const m = new THREE.InstancedMesh(geo, mat, this.MAX);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.count = 0; m.frustumCulled = false; m.renderOrder = 2; m.name = 'routeChevrons';
    this.chev = m; this.scroll = 0;
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._p = new THREE.Vector3(); this._s = new THREE.Vector3(); this._up = new THREE.Vector3(0, 1, 0);
    this.g.scene.add(m);
  }

  replan(here, t, driving) {
    const g = this.g, t0 = performance.now();
    let p = null, mode = 'street';
    if (!driving && g.pedNav) { p = walkRoute(g.pedNav, here.x, here.z, t.x, t.z); if (p) mode = 'walk'; }
    const info = {};
    if (!p) p = streetRoute(g.net, here.x, here.z, t.x, t.z, driving, info);
    this.legal = mode === 'street' ? !!info.legal : null;
    this.ms = performance.now() - t0;
    this.mode = mode;
    this.setPath(p);
    this.maxMs = Math.max(this.maxMs || 0, this.ms); this.plans = (this.plans || 0) + 1;
  }

  setPath(p) {
    this.path = p;
    if (!p) { this.routeLen = 0; return; }
    const cum = [0];
    for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z));
    this.cum = cum; this.routeLen = cum[cum.length - 1];
  }

  // point along the current path at distance s, with heading
  at(s, out) {
    const p = this.path, c = this.cum;
    let i = 1; while (i < c.length - 1 && c[i] < s) i++;
    const seg = c[i] - c[i - 1] || 1, t = Math.max(0, Math.min(1, (s - c[i - 1]) / seg));
    out.x = p[i - 1].x + (p[i].x - p[i - 1].x) * t; out.z = p[i - 1].z + (p[i].z - p[i - 1].z) * t;
    out.yaw = Math.atan2(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z);
    return out;
  }

  // ground height on a 1 m grid, cached (one ray per new cell the chevrons pass over)
  groundAt(x, z, hintY) {
    const k = Math.round(x) * 8192 + Math.round(z);
    let y = this.yCache.get(k);
    if (y === undefined) {
      if (this.yCache.size > 6000) this.yCache.clear();
      y = groundY(x, z, hintY + 8, 24) ?? hintY; this.yCache.set(k, y);
    }
    return y;
  }

  update(dt) {
    const g = this.g, car = g.player.car, f = g.founder;
    const here = car ? car.curP : f.cur;
    const driving = !!car;
    // trip meter (a jump of > 15 m in one frame is a teleport/reset, not travel)
    if (this.last) {
      const d = Math.hypot(here.x - this.last.x, here.z - this.last.z);
      if (d < 15) { if (driving) this.driveM += d; else if (!g.player.entering) this.footM += d; }
    }
    this.last = { x: here.x, z: here.z };
    // exploration: cells within SEE_R of the player
    for (let ix = Math.floor((here.x - SEE_R) / CELL); ix <= Math.floor((here.x + SEE_R) / CELL); ix++)
      for (let iz = Math.floor((here.z - SEE_R) / CELL); iz <= Math.floor((here.z + SEE_R) / CELL); iz++) {
        const k = cellKey(ix, iz);
        if (this.seen.has(k) || !this.cells.has(k)) continue;
        if (Math.hypot((ix + 0.5) * CELL - here.x, (iz + 0.5) * CELL - here.z) < SEE_R) this.seen.add(k);
      }
    // street name, with hysteresis so it doesn't flicker at junctions
    const n = g.net.nearestEdge(here.x, here.z, 40);
    if (n) {
      const curD = this.streetEdge ? g.net.project(this.streetEdge, here.x, here.z).d : Infinity;
      if (n.e !== this.streetEdge && (curD > n.d + 3 || curD > this.streetEdge.half + 6)) { this.streetEdge = n.e; }
      if (this.streetEdge) this.street = this.streetEdge.name || this.street;
    }
    this.heading = cardinal(car ? car.heading() : f.yaw);
    this.updateDrift(dt, car);
    // test mode: a periodic log line for tools/screenshot (measurement only), while telemetry is recording (key 9):
    // logged every 4 s unconditionally it filled the screenshot tool's 10-line console window and hid the self-test
    if (TEST_MODE && this.g.telemetry && this.g.telemetry.on && (this.logT = (this.logT ?? 3) - dt) < 0) {
      this.logT = 4;
      const r = (v) => Math.round(v * 10) / 10;
      // route samples every metre that fall inside a building footprint (the first/last 3 m are the player/target)
      let inBuilding = 0, samples = 0;
      if (this.path) for (let s = 3; s < this.routeLen - 3; s += 1) { const q = this.at(s, {}); samples++; if (g.net.insideBuilding(q.x, q.z)) inBuilding++; }
      // at the wheel: samples of the live route running the wrong way down a one-way (0 unless legal is false)
      const wrongWay = this.path && this.mode === 'street' ? routeAudit(g.net, this.path).wrong : null;
      console.error('GUIDE ' + JSON.stringify({ mode: this.mode, legal: this.legal, wrongWay, routeM: r(this.routeLen), pts: this.path ? this.path.length : 0, samples, inBuilding, lastMs: r(this.ms), maxMs: r(this.maxMs || 0), plans: this.plans || 0,
        chevrons: this.chev.count, street: this.street, heading: this.heading, footM: r(this.footM), driveM: r(this.driveM), explored: +(this.explored() * 100).toFixed(2), cells: this.cells.size, drift: this.drift.on ? Math.round(this.drift.ft) : null, pos: [r(here.x), r(here.z)] }));
    }
    // route to the objective
    const t = g.missions.target;
    if (!t || g.mode === 'talk') { this.path = null; this.chev.count = 0; this.to = null; return; }
    this.replanT -= dt; this.sinceT = (this.sinceT || 0) + dt;
    const moved = !this.from || Math.hypot(here.x - this.from.x, here.z - this.from.z) > (driving ? 4 : 2.5);
    const tMoved = !this.to || Math.hypot(t.x - this.to.x, t.z - this.to.z) > 3;
    const modeChanged = this.driving !== driving || (!driving && g.pedNav && this.mode !== 'walk' && !this.triedWalk);
    // a moving target (the courier van) re-plans as it goes, but no more than 5x a second
    if ((tMoved && this.sinceT > 0.2) || modeChanged || (this.replanT <= 0 && moved)) {
      this.sinceT = 0;
      this.replan(here, t, driving);
      this.triedWalk = !driving && !!g.pedNav;
      this.from = { x: here.x, z: here.z }; this.to = { x: t.x, z: t.z }; this.driving = driving;
      this.replanT = driving ? 0.35 : 0.6;
    } else if (this.path) {
      this.path[0] = { x: here.x, z: here.z }; // keep the line attached to the player between re-plans
      this.cum[1] = Math.hypot(this.path[1].x - here.x, this.path[1].z - here.z);
      for (let i = 2; i < this.path.length; i++) this.cum[i] = this.cum[i - 1] + Math.hypot(this.path[i].x - this.path[i - 1].x, this.path[i].z - this.path[i - 1].z);
      this.routeLen = this.cum[this.cum.length - 1];
    }
    this.placeChevrons(dt, here, driving);
  }

  // chevrons every few metres over the next stretch of the route, drifting forward so they read as "this way"
  placeChevrons(dt, here, driving) {
    const m = this.chev;
    if (!this.path || this.routeLen < 6) { m.count = 0; return; }
    const gap = driving ? 7 : 3.2, range = Math.min(this.routeLen - 3, driving ? 90 : 42), size = driving ? 1.9 : 1.0;
    this.scroll = (this.scroll + dt * (driving ? 6 : 2.2)) % gap;
    const pt = {};
    let k = 0;
    const start = driving ? 9 : 2.5;
    for (let s = start + this.scroll; s < range && k < this.MAX; s += gap) {
      this.at(s, pt);
      const y = this.groundAt(pt.x, pt.z, here.y) + 0.07;
      // shrink in at the near end and out at the far end
      const fade = Math.min(1, (s - start) / gap, (range - s) / (gap * 1.5));
      const sc = size * Math.max(0.05, fade);
      this._q.setFromAxisAngle(this._up, pt.yaw);
      this._m.compose(this._p.set(pt.x, y, pt.z), this._q, this._s.set(sc, 1, sc));
      m.setMatrixAt(k++, this._m);
    }
    m.count = k;
    m.instanceMatrix.needsUpdate = true;
  }

  // Feet of the current slide: starts when the handbrake breaks the rear loose, lasts while the car is still
  // sliding (handbrake held or not), ends 0.25 s after the slide settles.
  updateDrift(dt, car) {
    const d = this.drift;
    if (!car) { d.on = false; d.ft = 0; return; }
    const sp = Math.abs(car.speed);
    const sliding = car.slip > 0.14 && sp > 3;
    if (!d.on && car.ctrl.drift && car.slip > 0.2 && sp > 6) { d.on = true; d.ft = 0; d.quiet = 0; d.lx = car.curP.x; d.lz = car.curP.z; }
    if (!d.on) return;
    const step = Math.hypot(car.curP.x - d.lx, car.curP.z - d.lz);
    d.lx = car.curP.x; d.lz = car.curP.z;
    if (step < 15) d.ft += step * 3.28084;
    d.quiet = sliding ? 0 : d.quiet + dt;
    if (d.quiet > 0.25) { d.on = false; d.ft = 0; }
  }
}
