// Test-only telemetry (?test=1). Key 9 starts recording a row every 0.2 s; pressing 9 again flushes every row as
// ONE `TELEMETRY [...]` console.error line (the screenshot harness keeps only the first 10 console lines).
// Rows: heading vs street bearing, offset outside the carriageway edge, per-wheel contact/suspension, velocity and
// pursuit state. Logging only — it never touches tuning, assists or game state.
import { angDiff } from '../utils/math.js';
import { phys, groundY, rayToi, G } from '../core/physics.js';
import { pedRegionAt } from '../world/pednav.js';

const r2 = (v) => Math.round(v * 100) / 100;
// Percentile of arr at fraction f, rounded; null when empty.
const q = (arr, f) => { if (!arr.length) return null; const s = arr.slice().sort((x, y) => x - y); return r2(s[Math.min(s.length - 1, Math.floor(s.length * f))]); };

// Gap between two cars' footprint rectangles (m): the smallest corner-to-edge distance either way, 0 when they
// overlap (a corner inside the other rectangle)
function bodyGap(a, b) {
  const rect = (c) => {
    const h = c.heading(), fx = Math.sin(h), fz = Math.cos(h), L = (c.tpl ? c.tpl.size.z : 4.4) / 2, W = (c.tpl ? c.tpl.size.x : 2.1) / 2;
    return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([s, t]) => [c.curP.x + fx * L * s - fz * W * t, c.curP.z + fz * L * s + fx * W * t]);
  };
  const A = rect(a), B = rect(b);
  const inside = (p, R) => { let pos = 0, neg = 0; for (let i = 0; i < 4; i++) { const q = R[i], r = R[(i + 1) % 4], c = (r[0] - q[0]) * (p[1] - q[1]) - (r[1] - q[1]) * (p[0] - q[0]); if (c > 0) pos++; else if (c < 0) neg++; } return !(pos && neg); };
  const seg = (p, q, r) => { const dx = r[0] - q[0], dz = r[1] - q[1], l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((p[0] - q[0]) * dx + (p[1] - q[1]) * dz) / l2)); return Math.hypot(q[0] + dx * t - p[0], q[1] + dz * t - p[1]); };
  let m = Infinity;
  for (const [P, R] of [[A, B], [B, A]]) for (const p of P) {
    if (inside(p, R)) return 0;
    for (let i = 0; i < 4; i++) m = Math.min(m, seg(p, R[i], R[(i + 1) % 4]));
  }
  return m;
}

export class Telemetry {
  constructor(game) {
    this.g = game; this.on = false; this.t = 0; this.acc = 0; this.rows = [];
  }

  toggle() {
    if (this.on) {
      // compact first line: the hold/reverse audit plus stall means over the recording (the long lines can be cut)
      const R = this.rows, mean = (k) => r2(R.reduce((s, r) => s + r[k], 0) / (R.length || 1));
      console.error('HOLD ' + JSON.stringify({ secs: r2(this.t), traffic: mean('traffic'), stall5: mean('stall5'), stall15: mean('stall15'), stall15max: R.reduce((m, r) => Math.max(m, r.stall15), 0), ...this.holdReport() }));
      console.error('TELEMETRY ' + JSON.stringify(this.rows));
      console.error('AUDIT ' + JSON.stringify(this.auditReport()));
      this.rows = [];
    }
    this.on = !this.on; this.t = 0; this.acc = 0;
    this.aud = {
      seen: new WeakSet(), spawns: 0, skySpawn: 0, maxDrop: 0, inView: 0,
      pairs: new Map(), crashes: 0, crashLog: [],
      turn: { L: { n: 0, maxLeft: -9, left08: 0, left12: 0 }, R: { n: 0, maxLeft: -9, left08: 0, left12: 0 }, S: { n: 0, maxLeft: -9, left08: 0, left12: 0 }, spdN: 0, spdSum: 0, lastE: new WeakMap(), jPass: 0, waitN: 0, waitOver1: 0, waitMin: 99, close: new Map(), closeN: 0, closeLog: [], rDev: [], rYaw: [], rWideLog: [], same: new Map(), sameN: 0, sameLog: [], exitTrack: new WeakMap(), exit: { R: { dev: [], yaw: [] }, L: { dev: [], yaw: [] }, S: { dev: [], yaw: [] } }, gap: new Map(), gaps: { opp: [], cross: [], same: [] }, gapLog: [] },
      sideN: 0, wrongSide: 0, againstOneway: 0, wrongLog: [], offN: 0, offRoad: 0, offLog: [],
      pedN: 0, pedRoadStill: 0, stillT: new WeakMap(), pedStuck: new Set(), pedStuckLog: [],
      fHits: 0, fHitLog: [], fWatch: null,
      // AI hold/reverse audit (lane AI cars: traffic, courier and poach vans): see audit()
      hold: { n: 0, blockedN: 0, revBy: {}, revBlocked: 0, revEp: 0, revEp03: 0, maxRev: 0, revDist: 0, revBump: 0, prev: new WeakMap(), run: new WeakMap(), qT: new WeakMap(), queues: [], creepN: 0, gapN: 0, gapSum: 0, gapTight: 0, revPush: 0, ep: new WeakMap(), log: [] },
      // pursuit cornering: every cruiser sample and the player car's, with carriageway clearance (rowClearance, > 0.5
      // = centre on the pavement; > -1.0 = the car's side over the kerb line, a ~2 m wide car), and the same restricted to the junction boxes they pass through (within 30 m of a
      // degree-3+ node); deepest clearance; time in sight, closest approach
      pur: { n: 0, pave: 0, kerb: 0, maxRc: -9, jn: 0, jPave: 0, jKerb: 0, jMaxRc: -9, log: [] }, ply: { n: 0, pave: 0, kerb: 0, maxRc: -9, jn: 0, jPave: 0, jKerb: 0, jMaxRc: -9 },
    };
  }

  // Ordinary-play audit of the behaviours a player reports (counted every 0.2 s while recording, never staged):
  // cars appearing above the road, traffic crashing into other vehicles, traffic on the wrong side / against a
  // one-way, people standing still on the carriageway, and the founder being struck by a car (and what happened next).
  audit() {
    const g = this.g, a = this.aud, net = g.net;
    const byHandle = new Map(g.vehicles.map((v) => [v.collider.handle, v]));
    for (const v of g.vehicles) {
      const p = v.curP;
      if (!a.seen.has(v)) {
        a.seen.add(v); a.spawns++; v._audT = this.t;
        // appeared where the player could see it: in frame AND not behind a building (camera ray to the car).
        // Skips the first 0.5 s (the initial fill exists before the first frame anyone sees).
        const c = g.camera.position, dx = p.x - c.x, dy = p.y + 1.2 - c.y, dz = p.z - c.z, dd = Math.hypot(dx, dy, dz);
        const visible = g.isVisible(p.x, p.z) && rayToi(c.x, c.y, c.z, dx / dd, dy / dd, dz / dd, dd - 1, G.STATIC) < 0;
        if (this.t > 0.5 && visible && a.inView++ < 12) (a.inViewLog ||= []).push({ t: r2(this.t), d: Math.round(dd), role: v.role });
      }
      // height above the road surface during the first 3 s of a car's life (spawned in the air / launched up)
      if (this.t - v._audT <= 3) {
        const n = net.nearestEdge(p.x, p.z, 30);
        if (n) {
          const q = net.sample(n.e, n.s, {});
          const road = groundY(p.x, p.z, q.y + 2.5, 6) ?? q.y;
          const drop = p.y - road;
          a.maxDrop = Math.max(a.maxDrop, drop);
          if (drop > 1.0 && !v._audSky) { v._audSky = true; a.skySpawn++; }
        }
      }
      // AI cars (traffic and pursuers) with their centre on the pavement: kerbs are mountable, so this is how
      // often they actually leave the carriageway
      if ((v.role === 'traffic' && v.ai) || v.role === 'pursuer') {
        a.offN++;
        const rc = net.rowClearance(p.x, p.z);
        if (rc > 0.5) {
          a.offRoad++;
          if (a.offLog.length < 12) a.offLog.push({ t: r2(this.t), role: v.role, at: [r2(p.x), r2(p.z)], rc: r2(rc), spd: r2(Math.abs(v.speed)) });
          // where it happens: 10 m cells, samples, deepest, moving samples (> 1 m/s: driving on it, not parked there)
          const k = `${Math.round(p.x / 10) * 10},${Math.round(p.z / 10) * 10}`, c = (a.offSpots ||= {})[k] ||= { n: 0, moving: 0, maxRc: 0, role: v.role };
          c.n++; if (Math.abs(v.speed) > 1) c.moving++; c.maxRc = Math.max(c.maxRc, r2(rc));
        }
      }
      if (v.role !== 'traffic' || !v.ai) continue;
      // crashes: a traffic car in contact with another vehicle at > 2 m/s closing speed (one count per contact episode)
      const lv = v.body.linvel();
      phys.world.contactPairsWith(v.collider, (o) => {
        const w = byHandle.get(o.handle);
        if (!w) return;
        // a contact PAIR only means the bounding boxes overlap; count it only with real contact points (touching)
        let touching = false;
        phys.world.contactPair(v.collider, o, (m) => { for (let i = 0; i < m.numContacts(); i++) if (m.contactDist(i) < 0.05) touching = true; });
        if (!touching) return;
        const key = Math.min(v.collider.handle, o.handle) + ':' + Math.max(v.collider.handle, o.handle);
        const wv = w.body.linvel(), rel = Math.hypot(lv.x - wv.x, lv.z - wv.z);
        if (!a.pairs.has(key) && rel > 2) {
          a.crashes++;
          // each car's side of its street (signed so > 0 is the correct, right-hand side), speed and AI state
          const who = (c) => {
            const m = net.nearestEdge(c.curP.x, c.curP.z, 20), cv = c.body.linvel();
            const along = m ? cv.x * m.dx + cv.z * m.dz : 0;
            const pd = c.ai ? this.pathDev(c) : null;
            return { role: c.role, spd: r2(Math.abs(c.speed)), side: m ? r2(m.lat * Math.sign(along || 1)) : null, street: m ? m.e.name : '',
              ai: c.ai ? `${c.ai.e.name}|${c.ai.dir}|${r2(c.ai.s)}/${r2(c.ai.e.len)}|${c.ai.blockBy}${c.ai.deadEnd ? '|dead' : ''}` : '',
              // off its own lane path (m, + = left, toward the oncoming lane), the bend it is on (deg, + = left),
              // right-of-way rank, the junction hold it has, whom it is braking for
              dev: pd ? r2(pd.dev) : null, bend: pd ? Math.round(pd.bend) : null, yaw: pd ? Math.round(pd.yaw) : null, prio: c.prio ?? null, jh: c.ai && c.ai.hold ? 1 : 0,
              tgt: c.ai ? r2(c.ai.tgt || 0) : null, by: c.ai && c.ai.blocker ? r2(Math.hypot(c.ai.blocker.curP.x - c.curP.x, c.ai.blocker.curP.z - c.curP.z)) : null };
          };
          if (a.crashLog.length < 12) a.crashLog.push({ t: r2(this.t), at: [r2(p.x), r2(p.z)], rel: r2(rel), facing: r2(Math.cos(w.heading() - v.heading())), a: who(v), b: who(w) });
        }
        a.pairs.set(key, this.t);
      });
      this.turnAudit(v, lv);
      // side of the road, mid-block only (junction boxes have no sides)
      const n = net.nearestEdge(p.x, p.z, 20);
      if (!n) continue;
      const r0 = net.nodeR.get(n.e.from) || 0, r1 = net.nodeR.get(n.e.to) || 0;
      if (n.s < r0 + 4 || n.s > n.e.len - r1 - 4 || Math.hypot(lv.x, lv.z) < 2) continue;
      a.sideN++;
      const along = lv.x * n.dx + lv.z * n.dz; // > 0: travelling from -> to
      if (n.e.oneway) {
        if (along < -1) { a.againstOneway++; if (a.wrongLog.length < 12) a.wrongLog.push({ t: r2(this.t), at: [r2(p.x), r2(p.z)], street: n.e.name, why: 'oneway' }); }
      } else if (n.lat * Math.sign(along) < -0.5) {
        // n.lat > 0 is right of from->to; travelling to->from, right is n.lat < 0
        a.wrongSide++;
        if (a.wrongLog.length < 12) a.wrongLog.push({ t: r2(this.t), at: [r2(p.x), r2(p.z)], street: n.e.name, lat: r2(n.lat * Math.sign(along)) });
      }
    }
    for (const [k, t] of a.pairs) if (this.t - t > 1) a.pairs.delete(k);
    // pursuit cornering samples (see aud.pur)
    const inJunction = (x, z) => { const n = net.nearestEdge(x, z, 40); if (!n) return false; for (const nd of [n.e.from, n.e.to]) { const q = net.nodePos(nd); if ((net.nodeR.get(nd) || 0) > 0 && q && Math.hypot(q.x - x, q.z - z) < 30) return true; } return false; };
    const sample = (o, p, isPur) => {
      const rc = net.rowClearance(p.x, p.z), j = inJunction(p.x, p.z);
      o.n++; if (rc > 0.5) o.pave++; if (rc > -1) o.kerb++; o.maxRc = Math.max(o.maxRc, rc);
      if (j) { o.jn++; if (rc > 0.5) o.jPave++; if (rc > -1) o.jKerb++; o.jMaxRc = Math.max(o.jMaxRc, rc); }
      if (isPur && rc > 0.5 && o.log.length < 10) o.log.push({ t: r2(this.t), at: [r2(p.x), r2(p.z)], rc: r2(rc) });
    };
    for (const v of g.heat.pursuers) if (v.chase && v.chase.state !== 'COOLDOWN') sample(a.pur, v.curP, true);
    if (g.player.car) sample(a.ply, g.player.car.curP, false);
    // people standing still on the carriageway (not on a crossing, not mid hit-reaction) for > 3 s
    for (const p of g.peds.list) {
      if (!p.group.visible || p.reacting) continue;
      a.pedN++;
      // a mesh walker's path is on the carriageway only in a crossing corridor
      const inRoad = net.rowClearance(p.cur.x, p.cur.z) < -0.5 && !(p.nav && g.pedNav ? pedRegionAt(g.pedNav, p.cur.x, p.cur.z) : p.edge && p.edge.crossing && !p.loiter);
      const still = (p.planar || 0) < 0.25;
      const t = inRoad && still ? (a.stillT.get(p) || 0) + 0.2 : 0;
      a.stillT.set(p, t);
      if (t > 0) a.pedRoadStill++;
      if (t > 3 && !a.pedStuck.has(p)) { a.pedStuck.add(p); if (a.pedStuckLog.length < 12) a.pedStuckLog.push({ t: r2(this.t), at: [r2(p.cur.x), r2(p.cur.z)], loiter: !!p.loiter, crossing: !!(p.edge && p.edge.crossing) }); }
    }
    // the founder on foot struck by a moving car: log the car's speed and the founder's motion for the next 2 s
    const f = g.founder;
    if (!g.player.car && f.enabled) {
      if (a.fWatch) {
        a.fWatch.spd.push(r2(f.speed)); a.fWatch.down.push(f.reacting ? f.reacting.phase[0] : '-');
        if (a.fWatch.spd.length >= 10) { if (a.fHitLog.length < 8) a.fHitLog.push(a.fWatch); a.fWatch = null; }
      } else {
        for (const v of g.vehicles) {
          if (v === g.player.car || Math.abs(v.speed) < 2) continue;
          const h = v.heading(), fx = Math.sin(h), fz = Math.cos(h), dx = f.cur.x - v.curP.x, dz = f.cur.z - v.curP.z;
          const lon = dx * fx + dz * fz, lat = dx * -fz + dz * fx;
          if (Math.abs(lon) < v.tpl.size.z / 2 + 0.5 && Math.abs(lat) < v.tpl.size.x / 2 + 0.5 && Math.abs(f.cur.y - v.curP.y) < 2) {
            a.fHits++;
            a.fWatch = { t: r2(this.t), car: v.role, carSpd: r2(Math.abs(v.speed)), spd: [], down: [] };
            break;
          }
        }
      }
    }
  }

  // A lane-AI car's signed offset from its own lane path (+ = left of it, toward the oncoming lane) and the bend of
  // the path around it (deg over the 8 m behind to 4 m ahead, + = left turn).
  pathDev(v) {
    const ai = v.ai, path = ai.path;
    if (!path) return null;
    const p = v.curP, pr = path.project(p.x, p.z, Math.max(0, ai.ps - 3));
    const q = path.at(pr.s, {}), fl = Math.hypot(q.dx, q.dz) || 1, fx = q.dx / fl, fz = q.dz / fl;
    const dev = (p.x - q.x) * fz + (p.z - q.z) * -fx;
    const b0 = path.at(pr.s - 8, {}), b1 = path.at(pr.s + 4, {});
    const bend = Math.atan2(b1.dx * b0.dz - b1.dz * b0.dx, b1.dx * b0.dx + b1.dz * b0.dz) * 180 / Math.PI;
    // heading against the path tangent (deg, + = pointing left of it)
    const yaw = angDiff(Math.atan2(fx, fz), v.heading()) * 180 / Math.PI;
    return { dev, bend, yaw };
  }

  // Turning traffic (logging only): how far each car runs off its lane path toward the oncoming lane on left and
  // right turns, near-misses between opposing cars (centres < 5 m apart, overlapping sideways), junction passes
  // (throughput) and mean speed.
  turnAudit(v, lv) {
    const T = this.aud.turn, pd = this.pathDev(v);
    const spd = Math.hypot(lv.x, lv.z);
    T.spdN++; T.spdSum += spd;
    if (pd) {
      const k = pd.bend > 20 ? 'L' : pd.bend < -20 ? 'R' : 'S';
      const b = T[k]; b.n++; b.maxLeft = Math.max(b.maxLeft, r2(pd.dev)); if (pd.dev > 0.8) b.left08++; if (pd.dev > 1.2) b.left12++;
      b.devSum = r2((b.devSum || 0) + pd.dev); if (pd.dev < -0.8) b.right08 = (b.right08 || 0) + 1; if (Math.abs(pd.yaw) > 15) b.yaw15 = (b.yaw15 || 0) + 1;
      // right turns: the whole distribution of how wide (+ = left of the path, i.e. outside a right turn) and how
      // yawed against the path, moving samples only (a car halted on the curve isn't swinging), and where the widest were
      if (k === 'R' && spd > 1 && T.rDev.length < 60000) {
        T.rDev.push(pd.dev); T.rYaw.push(Math.abs(pd.yaw));
        if (pd.dev > 1.2 && T.rWideLog.length < 10) T.rWideLog.push({ t: r2(this.t), at: [Math.round(v.curP.x), Math.round(v.curP.z)], dev: r2(pd.dev), yaw: Math.round(pd.yaw), bend: Math.round(pd.bend), spd: r2(spd), st: v.ai.e.name });
      }
    }
    // where junction waiters stand: centre distance past their box edge (the stop line is 3.5 m short of it)
    if (v.ai.blockBy === 'junction' && Math.abs(v.speed) < 0.3) {
      const node = v.ai.dir > 0 ? v.ai.e.to : v.ai.e.from, R = Math.max(5, this.g.net.nodeR.get(node) || 6);
      const gap = v.ai.e.len - v.ai.s - R;
      T.waitN++; if (gap < 2.5) T.waitOver1++; T.waitMin = Math.min(T.waitMin, r2(gap));
    }
    const prevE = T.lastE.get(v), net = this.g.net;
    if (prevE && prevE !== v.ai.e) {
      const node = prevE.to === v.ai.e.from || prevE.to === v.ai.e.to ? prevE.to : prevE.from;
      if ((net.deg.get(node) || 0) >= 3) {
        T.jPass++;
        // which way it turned: travel direction at the end of the old street against the start of the new one
        const a = net.sample(prevE, prevE.to === node ? prevE.len - 0.5 : 0.5, {}), sa = prevE.to === node ? 1 : -1;
        const q0 = net.lanePose(v.ai.e, v.ai.dir, 0, 1, {});
        const cr = a.dx * sa * q0.fz - a.dz * sa * q0.fx, dot = a.dx * sa * q0.fx + a.dz * sa * q0.fz;
        const type = dot > 0.7 ? 'S' : cr > 0 ? 'R' : 'L';
        T.exitTrack.set(v, { e: v.ai.e, type, R: Math.max(5, net.nodeR.get(node) || 6), maxLeft: -9, maxYaw: 0 });
      }
    }
    // Lane-referenced exit audit (independent of the path the car follows): from the box edge to 8 m into the new
    // street (where the first car waiting at its stop line stands), how far left of its own lane line the car runs
    // (+ = toward that waiting car) and its yaw against the lane
    const xt = T.exitTrack.get(v);
    if (xt) {
      if (xt.e !== v.ai.e) T.exitTrack.delete(v);
      else if (v.ai.s > xt.R + 8) { T.exit[xt.type].dev.push(xt.maxLeft); T.exit[xt.type].yaw.push(xt.maxYaw); T.exitTrack.delete(v); }
      else if (v.ai.s >= xt.R - 1) {
        const q = net.lanePose(v.ai.e, v.ai.dir, v.ai.lane, v.ai.s, {});
        xt.maxLeft = Math.max(xt.maxLeft, (v.curP.x - q.x) * q.fz - (v.curP.z - q.z) * q.fx);
        xt.maxYaw = Math.max(xt.maxYaw, Math.abs(angDiff(Math.atan2(q.fx, q.fz), v.heading())) * 180 / Math.PI);
      }
    }
    T.lastE.set(v, v.ai.e);
    const h = v.heading(), fx = Math.sin(h), fz = Math.cos(h);
    for (const w of this.g.vehicles) {
      if (w === v || w.role !== 'traffic' || !w.ai || w.collider.handle < v.collider.handle) continue;
      const dx = w.curP.x - v.curP.x, dz = w.curP.z - v.curP.z;
      if (Math.abs(dx) > 6 || Math.abs(dz) > 6) continue;
      const lon = dx * fx + dz * fz, lat = dx * -fz + dz * fx;
      const key = v.collider.handle + ':' + w.collider.handle;
      // Body clearance (m, footprint rectangle to rectangle, 0 = touching) for every pair passing within 6 m that is
      // not one car queued behind the other: the smallest over each pass is kept, by kind (opposing / crossing / same
      // way), so a near-miss is measured by the gap between the bodies, not by centre offsets
      const cw = Math.cos(w.heading() - h);
      if (!(cw > 0.77 && Math.abs(lat) < 1.2)) {
        const g = bodyGap(v, w), ep = T.gap.get(key);
        if (ep) { ep.min = Math.min(ep.min, g); ep.t = this.t; } else T.gap.set(key, { min: g, t: this.t, kind: cw < -0.5 ? 'opp' : cw > 0.77 ? 'same' : 'cross', at: [Math.round(v.curP.x), Math.round(v.curP.z)], who: [v.ai.e.name, w.ai.e.name] });
      }
      // same way within 40 deg, side by side with the bodies overlapping (|lon| < 4 m, |lat| < 1.9 m): two cars
      // squeezing into one lane (both turning into the same exit lane), not a queue (a queue is >= 4.4 m nose to tail)
      if (Math.cos(w.heading() - h) > 0.77) {
        if (Math.abs(lon) < 4 && Math.abs(lat) < 1.9) {
          if (!T.same.has(key)) { T.sameN++; if (T.sameLog.length < 10) T.sameLog.push({ t: r2(this.t), at: [Math.round(v.curP.x), Math.round(v.curP.z)], lat: r2(lat), lon: r2(lon), a: [v.ai.e.name, v.ai.lane, r2(Math.abs(v.speed)), v.ai.hold ? 1 : 0, v.ai.blockBy], b: [w.ai.e.name, w.ai.lane, r2(Math.abs(w.speed)), w.ai.hold ? 1 : 0, w.ai.blockBy] }); }
          T.same.set(key, this.t);
        }
        continue;
      }
      if (Math.cos(w.heading() - h) > -0.5) continue;
      if (Math.abs(lon) < 5 && Math.abs(lat) < 2.0) {
        if (!T.close.has(key)) {
          T.closeN++;
          if (T.closeLog.length < 12) { const pv = this.pathDev(v), pw = this.pathDev(w); T.closeLog.push({ t: r2(this.t), at: [Math.round(v.curP.x), Math.round(v.curP.z)], lat: r2(lat), lon: r2(lon), a: [v.ai.e.name, r2(Math.abs(v.speed)), pv ? r2(pv.dev) : null, pv ? Math.round(pv.bend) : null, pv ? Math.round(pv.yaw) : null, v.ai.blockBy], b: [w.ai.e.name, r2(Math.abs(w.speed)), pw ? r2(pw.dev) : null, pw ? Math.round(pw.bend) : null, pw ? Math.round(pw.yaw) : null, w.ai.blockBy] }); }
        }
        T.close.set(key, this.t);
      }
    }
    for (const [k, t] of T.close) if (this.t - t > 3) T.close.delete(k);
    for (const [k, t] of T.same) if (this.t - t > 3) T.same.delete(k);
    for (const [k, ep] of T.gap) if (this.t - ep.t > 1) { this.gapDone(ep); T.gap.delete(k); }
  }

  gapDone(ep) {
    const G = this.aud.turn.gaps[ep.kind];
    G.push(r2(ep.min));
    if (ep.min < 0.3 && this.aud.turn.gapLog.length < 12) this.aud.turn.gapLog.push({ kind: ep.kind, min: r2(ep.min), at: ep.at, who: ep.who });
  }

  // Does a lane-AI car that wants to stand still actually stand still? Per car every 0.2 s: signed travel along its
  // own heading since the last sample (< 0 = rolling backwards), its speed sign against what it is waiting for
  // (blockBy: car/junction/ped/...), how far each backward roll goes, backward rolls while touching another vehicle
  // (the accordion), and how long each in-view queue stop lasts (stopped + blocked + in the camera frustum).
  holdAudit(v, dt) {
    const H = this.aud.hold, p = v.curP, h = v.heading(), by = v.ai.blockBy || 'none';
    const last = H.prev.get(v); H.prev.set(v, { x: p.x, z: p.z });
    H.n++;
    // the last physics step's controls against the speed that step saw: brake pressed at <= 1 m/s is the
    // brake-becomes-reverse branch of Vehicle.fixedUpdate (unless the car asked for a hold)
    if (v.ctrl.brake > 0 && v.speed <= 1 && !v.held) H.revPush++;
    const blocked = by !== 'none';
    if (blocked) H.blockedN++;
    if (v.speed < -0.02) H.creepN++;
    if (v.speed < -0.1) {
      H.revBy[by] = (H.revBy[by] || 0) + 1;
      if (blocked) H.revBlocked++;
      let touching = false;
      phys.world.contactPairsWith(v.collider, (o) => {
        if (touching || !this.g.vehicles.some((w) => w !== v && w.collider.handle === o.handle)) return;
        phys.world.contactPair(v.collider, o, (m) => { for (let i = 0; i < m.numContacts(); i++) if (m.contactDist(i) < 0.05) touching = true; });
      });
      if (touching) H.revBump++;
    }
    if (last) {
      const along = (p.x - last.x) * Math.sin(h) + (p.z - last.z) * Math.cos(h);
      let run = H.run.get(v) || 0;
      if (along < -0.0005) {
        if (run === 0) H.ep.set(v, { t: r2(this.t), at: [Math.round(p.x), Math.round(p.z)], by, role: v.role, thr: r2(v.ctrl.throttle), brk: r2(v.ctrl.brake), vmin: 0, touch: 0, vis: this.g.isVisible(p.x, p.z) ? 1 : 0 });
        const ep = H.ep.get(v); ep.vmin = Math.min(ep.vmin, r2(v.speed));
        // who touches it (real contact points): role, where (lon > 0 ahead of it), facing (cos), its speed and AI wait
        if (!ep.touch) phys.world.contactPairsWith(v.collider, (o) => {
          const w = this.g.vehicles.find((x) => x !== v && x.collider.handle === o.handle);
          if (!w || ep.touch) return;
          let real = false;
          phys.world.contactPair(v.collider, o, (m) => { for (let i = 0; i < m.numContacts(); i++) if (m.contactDist(i) < 0.05) real = true; });
          if (!real) return;
          const dx = w.curP.x - p.x, dz = w.curP.z - p.z;
          ep.touch = { role: w.role, lon: r2(dx * Math.sin(h) + dz * Math.cos(h)), lat: r2(dx * -Math.cos(h) + dz * Math.sin(h)), face: r2(Math.cos(w.heading() - h)), spd: r2(w.speed), by: w.ai ? w.ai.blockBy : '-', thr: r2(w.ctrl.throttle) };
        });
        run -= along; H.revDist -= along;
      } else if (run > 0) {
        if (run > 0.05) H.revEp++; if (run > 0.3) H.revEp03++; H.maxRev = Math.max(H.maxRev, run);
        if (run > 0.1 && H.log.length < 12) H.log.push({ ...H.ep.get(v), m: r2(run) });
        run = 0;
      }
      H.run.set(v, run);
    }
    const stopped = Math.abs(v.speed) < 0.3 && blocked && this.g.isVisible(p.x, p.z);
    // bumper gap to the car it queues behind, while stopped (packed solid = gaps near zero)
    const b = v.ai.blocker;
    if (stopped && b) {
      const gap = Math.hypot(b.curP.x - p.x, b.curP.z - p.z) - (v.tpl.size.z + b.tpl.size.z) / 2;
      H.gapN++; H.gapSum += gap; if (gap < 0.5) H.gapTight++;
    }
    const q = H.qT.get(v) || 0;
    if (stopped) H.qT.set(v, q + dt);
    else if (q > 0) { H.queues.push(r2(q)); H.qT.set(v, 0); }
  }

  holdReport() {
    const H = this.aud.hold;
    const qs = H.queues.slice().sort((x, y) => x - y);
    const pct = (k) => (qs.length ? qs[Math.min(qs.length - 1, Math.floor(qs.length * k))] : 0);
    return {
      frames: H.n, revEnginePush: H.revPush, blockedSamples: H.blockedN, revSamples: Object.values(H.revBy).reduce((s, x) => s + x, 0), revBlocked: H.revBlocked, revBy: H.revBy,
      revEpisodes: H.revEp, revEpOver30cm: H.revEp03, maxRev: r2(H.maxRev), revDistTotal: r2(H.revDist), revWhileTouching: H.revBump, creepSamples: H.creepN,
      queueGapMean: r2(H.gapSum / (H.gapN || 1)), queueGapUnder50cm: H.gapTight, queueGapSamples: H.gapN,
      revLog: H.log, queueStops: qs.length, queueMean: r2(qs.reduce((s, x) => s + x, 0) / (qs.length || 1)), queueP50: pct(0.5), queueP90: pct(0.9), queueMax: qs.length ? qs[qs.length - 1] : 0,
    };
  }

  auditReport() {
    const a = this.aud;
    return {
      hold: this.holdReport(),
      secs: r2(this.t), spawns: a.spawns, skySpawn: a.skySpawn, maxDrop: r2(a.maxDrop), spawnedInView: a.inView, inViewLog: a.inViewLog || [],
      crashes: a.crashes, crashLog: a.crashLog,
      // opposing traffic pairs closer than 5 m with their bodies overlapping sideways (near-misses, incl. crashes),
      // junction passes and mean traffic speed (throughput), off-path toward the oncoming lane by bend
      closeOpp: a.turn.closeN, closeLog: a.turn.closeLog, jPass: a.turn.jPass, meanSpd: r2(a.turn.spdSum / (a.turn.spdN || 1)),
      turnDev: { L: a.turn.L, R: a.turn.R, S: a.turn.S },
      // right turns, moving samples: offset outside the path (m, + = left = wide) and |yaw| against it (deg)
      rTurn: (() => {
        const d = a.turn.rDev, y = a.turn.rYaw;
        return { n: d.length, devP50: q(d, 0.5), devP95: q(d, 0.95), devMax: q(d, 1), wide08: d.filter((x) => x > 0.8).length, wide12: d.filter((x) => x > 1.2).length, inP05: q(d, 0.05), yawP50: q(y, 0.5), yawP95: q(y, 0.95), yawMax: q(y, 1), yaw20: y.filter((x) => x > 20).length, log: a.turn.rWideLog };
      })(),
      sameLane: a.turn.sameN, sameLog: a.turn.sameLog,
      // closest body-to-body gap (m) per pass of two traffic cars within 6 m (not queueing), by kind; under 0.3 m logged
      bodyGap: (() => {
        for (const ep of a.turn.gap.values()) this.gapDone(ep);
        a.turn.gap.clear();
        return { ...Object.fromEntries(Object.entries(a.turn.gaps).map(([k, arr]) => [k, arr])), log: a.turn.gapLog };
      })(),
      // per junction pass, by turn: the most it ran left of its lane line (m) and its largest |yaw| to the lane (deg)
      // from the box edge to 8 m into the street it entered
      exit: Object.fromEntries(['R', 'L', 'S'].map((k) => {
        const E = a.turn.exit[k];
        return [k, { n: E.dev.length, devP50: q(E.dev, 0.5), devP95: q(E.dev, 0.95), devMax: q(E.dev, 1), over1: E.dev.filter((x) => x > 1).length, yawP50: q(E.yaw, 0.5), yawP95: q(E.yaw, 0.95), yawMax: q(E.yaw, 1), dev: E.dev.map(r2), yaw: E.yaw.map(Math.round) }];
      })),
      jWait: { n: a.turn.waitN, past1m: a.turn.waitOver1, minGap: a.turn.waitMin },
      sideSamples: a.sideN, wrongSide: a.wrongSide, againstOneway: a.againstOneway, wrongLog: a.wrongLog,
      pursuit: { ...a.pur, maxRc: r2(a.pur.maxRc), jMaxRc: r2(a.pur.jMaxRc) }, player: { ...a.ply, maxRc: r2(a.ply.maxRc), jMaxRc: r2(a.ply.jMaxRc) },
      aiSamples: a.offN, aiOnPavement: a.offRoad, aiOnPavementLog: a.offLog,
      aiOnPavementMoving: Object.values(a.offSpots || {}).reduce((s, c) => s + c.moving, 0),
      aiOnPavementSpots: Object.entries(a.offSpots || {}).sort((x, y) => y[1].n - x[1].n).slice(0, 8).map(([k, c]) => ({ at: k, ...c })),
      pedSamples: a.pedN, pedRoadStillSamples: a.pedRoadStill, pedStuckOver3s: a.pedStuck.size, pedStuckLog: a.pedStuckLog,
      founderHits: a.fHits, founderHitLog: a.fHitLog,
      // cars vs people since the game started (Peds.hitCheck): launches, near-miss reactions, and each event's gap
      // (m, car side to body; < 0 overlapping) and pavement clearance (m, > 0 on the sidewalk)
      peds: this.g.peds.stats || null,
      // street lines said so far (Chatter): total and by kind
      chatter: this.g.chatter ? this.g.chatter.stats : null,
      // car footprints (m): width and length per model, against the lane spacing they must fit
      sizes: Object.fromEntries(this.g.vehicles.map((v) => [v.kind, [r2(v.tpl.size.x), r2(v.tpl.size.z)]])),
    };
  }

  update(dt) {
    if (!this.on) return;
    // the hold audit runs every frame: a reverse pulse lasts a few physics steps, far shorter than the 0.2 s rows
    for (const v of this.g.vehicles) if (v.ai) this.holdAudit(v, dt);
    this.acc += dt;
    if (this.acc < 0.2) return;
    this.acc = 0;
    this.t += 0.2;
    this.audit();
    const g = this.g, heat = g.heat, car = g.player.car, tp = heat.targetPos();
    const row = {
      t: r2(this.t), heat: r2(heat.heat), state: heat.state, gauge: r2(heat.gauge),
      // eyes on the target right now: a cruiser with line of sight, and a drone overhead with line of sight
      drone: heat.drones.length, dseen: heat.droneSees ? 1 : 0,
      // escape nav: the turn the objective arrow points at ('right Folsom Street'), empty outside the escape step
      turn: g.missions.escapePick ? `${g.missions.escapePick.dir} ${g.missions.escapePick.street}` : '',
      // traffic cars making no progress for > 5 s / > 15 s (deadlock indicator), and the traffic count
      stall5: g.vehicles.filter((v) => v.ai && (v.ai.stallT || 0) > 5).length,
      stall15: g.vehicles.filter((v) => v.ai && (v.ai.stallT || 0) > 15).length,
      traffic: g.vehicles.filter((v) => v.ai).length,
      // people mid hit-reaction right now (launch or dive) and cumulative car strikes on people
      reacting: g.peds.list.filter((p) => p.reacting).length, pedHits: g.pedHits || 0,
      // Vance's state: 'air'/'down'/'up' mid-reaction, else his distance (m) from his post
      vance: g.missions.npcs.vc ? (g.missions.npcs.vc.reacting ? g.missions.npcs.vc.reacting.phase : r2(Math.hypot(g.missions.npcs.vc.pos.x - g.missions.npcs.vc.home.x, g.missions.npcs.vc.pos.z - g.missions.npcs.vc.home.z))) : '',
      // farthest landing (m from launch) and highest rise (m) among people currently in a launch reaction
      flight: g.peds.list.concat(Object.values(g.missions.npcs)).reduce((m, p) => { const r = p.reacting; return r && !r.dive ? Math.max(m, r.dist || 0) : m; }, 0),
      rise: g.peds.list.reduce((m, p) => { const r = p.reacting; return r && !r.dive && r.peakY !== undefined ? Math.max(m, r.peakY - r.originY) : m; }, 0),
      // why each car stalled > 15 s is waiting: what is ahead of it, and (for a car ahead) whether that one is
      // itself stalled ('q' queue) or facing back at it ('m' mutual/head-on); 'n' nothing ahead (stuck on geometry)
      why: g.vehicles.filter((v) => v.ai && (v.ai.stallT || 0) > 15).map((v) => {
        const a = v.ai, b = a.blocker;
        if (a.blockBy === 'none') return 'n';
        if (!b) return a.blockBy[0];
        const facing = Math.cos(b.heading() - v.heading());
        return facing < -0.3 ? 'm' : facing < 0.5 ? 'x' : (b.ai && (b.ai.stallT || 0) > 5) ? 'q' : 'c';
      }).join(''),
      // cars stalled > 15 s with nothing ahead ('n'): where, how far onto the pavement, what speed they aim for
      stallN: g.vehicles.filter((v) => v.ai && (v.ai.stallT || 0) > 15 && v.ai.blockBy === 'none').map((v) => ({ at: [Math.round(v.curP.x), Math.round(v.curP.z)], rc: r2(g.net.rowClearance(v.curP.x, v.curP.z)), tgt: r2(v.ai.tgt || 0), thr: r2(v.ctrl.throttle), steer: r2(v.ctrl.steer), w: [0, 1, 2, 3].map((i) => (v.vc.wheelIsInContact(i) ? 1 : 0)).join(''), dead: v.ai.deadEnd ? 1 : 0, ps: r2(v.ai.ps), plen: v.ai.path ? r2(v.ai.path.len) : 0 })),
      // per cruiser: distance to target, in sight, state, speed, then position, carriageway clearance and drive mode
      purs: heat.pursuers.map((v) => [Math.round(Math.hypot(v.curP.x - tp.x, v.curP.z - tp.z)), v.seen ? 1 : 0, v.chase ? v.chase.state.slice(0, 3) : '-', r2(Math.abs(v.speed)),
        Math.round(v.curP.x * 10) / 10, Math.round(v.curP.z * 10) / 10, r2(g.net.rowClearance(v.curP.x, v.curP.z)), v.chase ? (v.chase.mode || (v.chase.direct ? 'd' : 'r')) : '-']),
    };
    if (car) {
      const p = car.curP, n = g.net.nearestEdge(p.x, p.z, 40), lv = car.body.linvel();
      row.car = {
        x: r2(p.x), z: r2(p.z), spd: r2(Math.hypot(lv.x, lv.z)), steer: r2(car.steer), yawRate: r2(car.body.angvel().y),
        street: n ? (n.e.name || '?') : null,
        // heading vs the street's bearing, folded to [-90°, 90°] so either travel direction reads as aligned
        dH: n ? r2(((angDiff(car.heading(), Math.atan2(n.dx, n.dz)) + Math.PI * 1.5) % Math.PI) - Math.PI / 2) : null,
        // > 0: the car centre is outside the carriageway edge line (on the pavement or a plaza)
        off: n ? r2(Math.abs(n.lat) - n.e.half) : null,
        w: [0, 1, 2, 3].map((i) => (car.vc.wheelIsInContact(i) ? 1 : 0)).join(''),
        // collision-group member bits the chassis is in active contact with (WALK 64, PROP 32, PED 8, CAR 4, STATIC 1)
        touch: (() => { let m = 0; phys.world.contactPairsWith(car.collider, (o) => { if (o) m |= o.collisionGroups() >>> 16; }); return m; })(),
        susp: [0, 1, 2, 3].map((i) => r2(car.vc.wheelSuspensionLength(i) ?? -1)),
        // drawn tyre bottom above (+) or below (-) the ground under it, per wheel: < 0 reads as sinking into the road
        tg: [0, 1, 2, 3].map((i) => { const g = car.tyreGap(i); return g === null ? null : r2(g); }),
      };
    } else {
      const f = g.founder;
      // want: input speed; slide: angle (rad) between input direction and actual motion; hit: groups touched
      // nearest pedestrian, centre to centre (capsule radii 0.3 + 0.2: under 0.5 m means the capsules interpenetrate)
      let ped = 1e9, np = null;
      for (const p of g.peds.list) if (p.group.visible) { const d = Math.hypot(p.cur.x - f.cur.x, p.cur.z - f.cur.z); if (d < ped) { ped = d; np = p; } }
      // the nearest person's bump state: push (m/s), whether paused, their position
      if (np) row.near = { push: np.push ? r2(Math.hypot(np.push.x, np.push.z)) : 0, pause: r2(np.pauseT || 0), x: r2(np.cur.x), z: r2(np.cur.z), loiter: !!np.loiter };
      // nearest mission character too (Vance & co.), centre to centre
      let npc = 1e9;
      for (const c of Object.values(g.missions.npcs)) if (c.group.visible) npc = Math.min(npc, Math.hypot(c.pos.x - f.cur.x, c.pos.z - f.cur.z));
      row.walk = { x: r2(f.cur.x), z: r2(f.cur.z), spd: r2(f.speed), want: r2(f.wantSpd || 0), slide: r2(f.slideAng || 0), hit: f.hitGroups || 0, ped: r2(ped), npc: r2(npc) };
    }
    // the ped NavMesh walker (test key .): corner i of n, distance left along the path, time and distance walked,
    // time stuck, what it touches (collision-group bits), sidesteps round obstacles, done / failed (gave up and
    // rejoined the walk graph); position, height, and clearance from the nearest carriageway edge (< 0 = in the road)
    const nw = g.peds.proof; // the key-N walker (the whole crowd walks mesh paths now)
    if (nw) {
      const nv = nw.nav || nw.lastNav;
      let rem = nv.done ? 0 : Math.hypot(nv.pts[nv.i].x - nw.cur.x, nv.pts[nv.i].z - nw.cur.z);
      if (!nv.done) for (let i = nv.i + 1; i < nv.pts.length; i++) rem += Math.hypot(nv.pts[i].x - nv.pts[i - 1].x, nv.pts[i].z - nv.pts[i - 1].z);
      // height of whatever is 0.6 m ahead of them above the ground under them (a kerb they face: > 0.35 m can't be stepped)
      const hx = nw.cur.x + Math.sin(nw.yaw) * 0.6, hz = nw.cur.z + Math.cos(nw.yaw) * 0.6;
      const g0 = groundY(nw.cur.x, nw.cur.z, nw.cur.y + 1.5, 4), g1 = groundY(hx, hz, nw.cur.y + 1.5, 4);
      row.nav = { step: g0 !== null && g1 !== null ? r2(g1 - g0) : null, i: nv.i, n: nv.pts.length, rem: r2(rem), t: r2(nv.t), walked: r2(nv.walked), stuck: r2(nv.stuckT), hit: nv.hit || 0, side: nv.sidesteps, done: nv.done ? 1 : 0, failed: nv.failed ? 1 : 0, y: r2(nw.cur.y), yaw: r2(nw.yaw), tx: r2(nv.pts[nv.i].x), tz: r2(nv.pts[nv.i].z), x: r2(nw.cur.x), z: r2(nw.cur.z), rc: r2(g.net.rowClearance(nw.cur.x, nw.cur.z)) };
    }
    this.rows.push(row);
  }
}
