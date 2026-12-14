// Test-only kerb sweep for riders (?test=1, Alt+B): a repeatable set of kerb approaches on the 2nd St straight for
// each rideable kind, up off the kerbside lane onto the sidewalk and down off it, at several speeds and angles, plus
// a few things that must still stop the front wheel (a parked car, a post, a shop wall). Each run places the rider
// (mounted, at the run's speed: initial state only) a few metres from the kerb and holds W through input.sim (the
// player's own key) to keep that speed; nothing here touches tuning or the ride code. One KERBRIDE line per run and a
// KERBRIDE summary at the end (console.error, so the screenshot tool collects them).
import { input } from '../core/input.js';
import { groundY, rayToi, G } from '../core/physics.js';

const r2 = (v) => Math.round(v * 100) / 100;

export class KerbRide {
  constructor(game) { this.g = game; this.on = false; }

  start() {
    const g = this.g, net = g.net;
    const n = net.nearestEdge(130, 38, 40);
    this.edge = n.e;
    // 2nd St, travelling toward Folsom: f along the street, r toward the kerb on the kerbside lane's side
    const p0 = net.sample(n.e, n.s, {});
    const dirSign = (300 - 130) * p0.dx + (210 - 38) * p0.dz >= 0 ? 1 : -1;
    this.dirSign = dirSign;
    const runs = [];
    const SPEC = { bike: [8.5, 3.2], escooter: [7.2, 3.0], kick: [4.8, 3.0] };
    for (const kind of ['bike', 'escooter', 'kick']) {
      const [max, walk] = SPEC[kind];
      for (const v of [...new Set([2.5, 5, max].filter((x) => x <= max))]) for (const ang of [90, 60, 45, 30, 20]) runs.push({ kind, dir: 'up', v, ang });
      for (const v of [1.5, walk]) for (const ang of [90, 45, 30, 20]) runs.push({ kind, dir: 'down', v, ang });
    }
    // must still stop: a parked car in the lane at top speed, a kerbside post at top speed head-on, a shop wall
    runs.push({ kind: 'bike', dir: 'car', v: 8.5, ang: 0 }, { kind: 'escooter', dir: 'car', v: 7.2, ang: 0 }, { kind: 'bike', dir: 'car', v: 4, ang: 0 });
    runs.push({ kind: 'bike', dir: 'post', v: 8.5, ang: 90 }, { kind: 'escooter', dir: 'post', v: 7.2, ang: 90 }, { kind: 'kick', dir: 'post', v: 4.8, ang: 90 });
    runs.push({ kind: 'bike', dir: 'wall', v: 3.2, ang: 90 }, { kind: 'kick', dir: 'wall', v: 3.0, ang: 90 });
    this.runs = runs; this.i = -1; this.res = []; this.s = 30; this.on = true; this.cur = null;
    this.t0 = performance.now();
    console.error(`KERBRIDE start ${this.runs.length} runs on ${n.e.name || 'edge ' + n.e.id}`);
    this.next();
  }

  // a kerb point at along-distance s: the kerb line, street direction f (travel), r toward the kerb, road/slab heights
  kerbAt(s) {
    const net = this.g.net, e = this.edge;
    const c = net.sample(e, s, {});
    const fx = c.dx * this.dirSign, fz = c.dz * this.dirSign;
    // the kerbside lane is on the right of travel (as lanePoseToward's last lane)
    const rx = -fz, rz = fx;
    const kx = c.x + rx * e.half, kz = c.z + rz * e.half;
    const road = groundY(kx - rx * 0.6, kz - rz * 0.6, 50, 100), slab = groundY(kx + rx * 0.6, kz + rz * 0.6, 50, 100);
    return { kx, kz, fx, fz, rx, rz, road, slab };
  }

  // a clear path across the kerb from s on: no furniture/wall within the corridor, a real 0.08-0.3 m kerb
  findSpot(run, lead, tail, hx, hz) {
    const e = this.edge;
    for (let k = 0; k < 400; k++) {
      this.s += 2.3;
      if (this.s > e.len - 25) this.s = 25;
      const K = this.kerbAt(this.s);
      if (K.road === null || K.slab === null || K.slab - K.road < 0.08 || K.slab - K.road > 0.3) continue;
      if (this.traffic(K.kx, K.kz)) continue;
      if (run.dir === 'post' || run.dir === 'wall' || run.dir === 'car') return K;
      // the corridor the machine sweeps, from 1 m behind the start to `tail` past the kerb line
      const sx = K.kx - hx * (lead + 1), sz = K.kz - hz * (lead + 1);
      let blocked = false;
      // (the capsule's width, at heights over the slab level, so the lowest ray clears the kerb top and still meets a 0.2 m planter or base)
      for (const o of [-0.42, -0.21, 0, 0.21, 0.42]) for (const h of [0.12, 0.45, 0.75, 1.15]) {
        const ox = sx - hz * o, oz = sz + hx * o, oy = Math.max(groundY(ox, oz, 50, 100) ?? K.road, K.slab) + h;
        if (rayToi(ox, oy, oz, hx, 0, hz, lead + 1 + tail, G.PROP | G.STATIC | G.CAR | G.BOUNDARY) >= 0) blocked = true;
      }
      // and nothing under the machine at the start but the ground (a dock base, a rack, a bench foot)
      for (const u of [-0.9, 0, 0.9]) for (const o of [-0.3, 0.3]) {
        const ox = K.kx - hx * (lead - u) - hz * o, oz = K.kz - hz * (lead - u) + hx * o, gy = groundY(ox, oz, 50, 100);
        const t = rayToi(ox, (gy ?? K.road) + 1.5, oz, 0, -1, 0, 1.45, G.PROP | G.CAR);
        if (t >= 0) blocked = true;
      }
      if (!blocked) return K;
    }
    return null;
  }

  // a moving car (traffic) within 30 m of the spot, or any car but the test's own within 10 m: not a kerb test
  traffic(x, z) {
    for (const v of this.g.vehicles || []) {
      if (v === this.g.parkedCar) continue;
      const d = Math.hypot(v.curP.x - x, v.curP.z - z);
      if (d < 8 || (d < 18 && Math.abs(v.speed || 0) > 0.3)) return true;
    }
    return false;
  }

  next() {
    const g = this.g, ride = g.ride, micro = g.micro;
    input.sim.delete('KeyW');
    if (ride.item) { const it = ride.item; ride.release(); micro.park(it); g.events.emit('rideEnd', it); }
    this.i++;
    this.tries = 0;
    this.setup();
  }

  // the run's spot and the rider on it; with traffic in every spot, wait 0.5 s and look again (up to 60 s)
  setup() {
    const g = this.g, ride = g.ride, f = g.founder, micro = g.micro;
    this.wait = 0;
    if (this.i >= this.runs.length) return this.finish();
    const run = this.runs[this.i];
    const retry = () => { if (++this.tries < 30) { this.wait = 0.5; return; } this.res.push({ ...run, res: 'nospot' }); console.error('KERBRIDE nospot ' + JSON.stringify(run)); this.next(); };
    const a = (run.ang * Math.PI) / 180;
    let K, hx, hz, sx, sz;
    if (run.dir === 'up' || run.dir === 'down') {
      K = this.kerbAt(this.s);
      const sgn = run.dir === 'up' ? 1 : -1;
      // heading: along the travel direction, turned toward the kerb (up) or away from it (down)
      hx = K.fx * Math.cos(a) + K.rx * Math.sin(a) * sgn; hz = K.fz * Math.cos(a) + K.rz * Math.sin(a) * sgn;
      // start 2.6 m (up, in the lane) / 1.4 m (down, on the slab) across from the kerb line, nearer at a shallow angle
      // (at a shallow angle from nearer the kerb: the kerbside lane's centre is ~1.3 m off it)
      const lat = run.dir === 'up' ? (run.ang >= 45 ? 2.6 : 1.5) : 1.4, lead = lat / Math.max(0.3, Math.sin(a));
      // past the kerb: 1.2 m into the slab (furniture stands further back; what the rider meets after mounting is
      // logged as `after`), or 3 m into the lane (down)
      K = this.findSpot(run, lead, run.dir === 'up' ? Math.min(3, 1.2 / Math.sin(a)) : 3, hx, hz);
      if (!K) return retry();
      hx = K.fx * Math.cos(a) + K.rx * Math.sin(a) * sgn; hz = K.fz * Math.cos(a) + K.rz * Math.sin(a) * sgn;
      sx = K.kx - hx * lead; sz = K.kz - hz * lead;
    } else if (run.dir === 'car') {
      K = this.findSpot(run);
      if (!K) return retry();
      hx = K.fx; hz = K.fz;
      const lx = K.kx - K.rx * 1.6, lz = K.kz - K.rz * 1.6; // the kerbside lane
      sx = lx; sz = lz;
      if (g.player.car) g.player.exitCar();
      g.parkedCar.teleport(lx + hx * 9, lz + hz * 9, Math.atan2(hx, hz));
    } else if (run.dir === 'post') {
      // a kerbside post: furniture within 2.3 m behind the kerb line, ridden at head-on from the lane
      for (let k = 0; k < 80 && !K; k++) {
        this.s += 2; if (this.s > this.edge.len - 25) this.s = 25;
        const Q = this.kerbAt(this.s);
        if (Q.road === null || this.traffic(Q.kx, Q.kz)) continue;
        const t = rayToi(Q.kx - Q.rx * 0.2, Q.road + 0.7, Q.kz - Q.rz * 0.2, Q.rx, 0, Q.rz, 2.5, G.PROP);
        if (t >= 0) K = Q;
      }
      if (!K) return retry();
      hx = K.rx; hz = K.rz; sx = K.kx - hx * 3; sz = K.kz - hz * 3;
    } else { // wall: the shop front across the sidewalk, ridden at from 1 m behind the kerb line
      for (let k = 0; k < 80 && !K; k++) {
        this.s += 3; if (this.s > this.edge.len - 25) this.s = 25;
        const Q = this.kerbAt(this.s);
        if (Q.slab === null || this.traffic(Q.kx, Q.kz)) continue;
        const t = rayToi(Q.kx + Q.rx * 0.6, Q.slab + 1.0, Q.kz + Q.rz * 0.6, Q.rx, 0, Q.rz, 6, G.STATIC | G.BOUNDARY);
        const t2 = rayToi(Q.kx + Q.rx * 0.6, Q.slab + 0.4, Q.kz + Q.rz * 0.6, Q.rx, 0, Q.rz, 6, G.PROP | G.STATIC);
        if (t >= 2.5 && (t2 < 0 || t2 >= t - 0.1)) { K = Q; K.wall = t; }
      }
      if (!K) return retry();
      hx = K.rx; hz = K.rz; sx = K.kx + hx * 0.6; sz = K.kz + hz * 0.6;
    }
    const yaw = Math.atan2(hx, hz);
    if (!this.items) this.items = {};
    let it = this.items[run.kind];
    if (!it || it.ridden) {
      it = micro.items.filter((q) => !q.ridden && q.kind === run.kind && !q.dockRef).sort((p, q) => Math.hypot(p.x - sx, p.z - sz) - Math.hypot(q.x - sx, q.z - sz))[0];
      this.items[run.kind] = it;
    }
    f.reacting = null;
    micro.relocate(it, sx, sz, yaw);
    ride.mount(it);
    ride.yaw = yaw; ride.speed = run.v; ride.steer = 0;
    g.rig.yaw = yaw;
    micro.stream(f.cur, true);
    const y0 = groundY(sx, sz, (K.road ?? 0) + 2, 4);
    this.cur = { run, K, hx, hz, t: 0, y0, crash: null, minV: run.v, walkV: [], maxDy: 0, lastY: f.cur.y, air: 0, reach: null, slowT: 0, groups: 0, blocked0: 0, rise: 0 };
  }

  update(dt) {
    if (this.on && this.wait > 0 && (this.wait -= dt) <= 0) return this.setup();
    if (!this.on || !this.cur) return;
    const g = this.g, ride = g.ride, f = g.founder, net = g.net, c = this.cur, run = c.run;
    c.t += Math.min(dt, 0.05);
    if (c.t < 0.05) return; // let the mount settle a frame
    if (!ride.item) {
      // what threw them: the ride's own crash rule (riding into something) or a car striking the rider
      let car = null;
      for (const v of g.vehicles || []) { const d = Math.hypot(v.curP.x - f.cur.x, v.curP.z - f.cur.z); if (!car || d < car.d) car = { d: r2(d), v: r2(Math.abs(v.speed || 0)), parked: v === g.parkedCar }; }
      return this.end(c.crash ? 'thrown' : f.reacting ? 'thrown' : 'off', { by: c.crash ? 'crash rule' : 'struck', car, face: f.faceGroups || 0, across: r2((f.cur.x - c.K.kx) * c.K.rx + (f.cur.z - c.K.kz) * c.K.rz) });
    }
    // hold W to keep the run's speed (the sidewalk cap still applies: the ride code eases down to it)
    if (ride.speed < run.v - 0.15) input.sim.add('KeyW'); else input.sim.delete('KeyW');
    const x = f.cur.x, z = f.cur.z, feet = f.cur.y;
    const dy = feet - c.lastY; c.lastY = feet; c.maxDy = Math.max(c.maxDy, Math.abs(dy));
    // the drawn rider and machine (Founder.render smooths the kerb lift): largest height change in one frame
    const vy = f.group.position.y;
    if (c.lastVis !== undefined && dt < 0.05) c.visDy = Math.max(c.visDy || 0, Math.abs(vy - c.lastVis));
    c.lastVis = vy;
    if (!f.grounded) c.air++;
    c.groups |= f.hitGroups || 0;
    const rc = net.rowClearance(x, z), gc = groundY(x, z, feet + 0.5, 1);
    const sp = Math.abs(ride.speed);
    if (c.reach === null) c.minV = Math.min(c.minV, sp);
    c.slowT = sp < 0.3 ? c.slowT + dt : 0;
    const across = (x - c.K.kx) * c.K.rx + (z - c.K.kz) * c.K.rz; // past the kerb line (+ = over the slab)
    // the two levels beside the rider, across the kerb line from where they are (the street has a grade)
    const px = x - c.K.rx * across, pz = z - c.K.rz * across;
    const roadRef = groundY(px - c.K.rx * 0.7, pz - c.K.rz * 0.7, feet + 1, 2), slabRef = groundY(px + c.K.rx * 0.7, pz + c.K.rz * 0.7, feet + 1, 2);
    const level = f.grounded && gc !== null && Math.abs(feet - gc) < 0.04;
    if (run.dir === 'up' && c.reach === null && rc > 0.3 && level && roadRef !== null && gc - roadRef > 0.07) c.reach = c.t;
    if (run.dir === 'down' && c.reach === null && rc < -0.3 && level && slabRef !== null && slabRef - gc > 0.07) c.reach = c.t;
    if (c.reach !== null && run.dir === 'up') c.walkV.push(sp);
    if (c.reach !== null && (c.t - c.reach > 1.0 || c.slowT > 0.3)) return this.end('ok', { across: r2(across), after: c.slowT > 0.3 ? 'stopped on the slab' : null });
    if (c.slowT > 0.6) return this.end('stopped', { across: r2(across), face: f.faceGroups || 0, at: [r2(x), r2(z)], hits: this.hits() });
    if (c.t > 6) return this.end(run.dir === 'up' || run.dir === 'down' ? 'timeout' : 'rolling', { across: r2(across) });
  }

  end(res, extra = {}) {
    const c = this.cur, run = c.run, ride = this.g.ride;
    const wv = c.walkV.slice(Math.floor(c.walkV.length * 0.5)); // the second half of the 1.5 s after reaching the slab
    const o = { kind: run.kind, dir: run.dir, v: run.v, ang: run.ang, res, t: r2(c.t), reachT: c.reach === null ? null : r2(c.reach), minV: r2(c.minV), walkV: wv.length ? r2(wv.reduce((a, b) => a + b, 0) / wv.length) : null, maxDy: r2(c.maxDy), visDy: r2(c.visDy || 0), air: c.air, groups: c.groups, crashV: c.crash, blocked: r2(ride.trip.blocked), stuck: r2(ride.trip.stuck), ...extra };
    this.res.push(o);
    console.error('KERBRIDE ' + JSON.stringify(o));
    this.cur = null;
    this.next();
  }

  // what the controller touched on its last step: group, contact normal, and a parked machine's kind if it is one
  hits() {
    const f = this.g.founder, out = [];
    for (let i = 0; i < f.kcc.numComputedCollisions(); i++) {
      const h = f.kcc.computedCollision(i);
      if (!h || !h.collider) continue;
      const it = this.g.micro.items.find((q) => q.collider && q.collider.handle === h.collider.handle);
      const t = h.collider.translation(), he = h.collider.halfExtents ? h.collider.halfExtents() : null;
      out.push({ g: h.collider.collisionGroups() >>> 16, n: [r2(h.normal1.x), r2(h.normal1.y), r2(h.normal1.z)], it: it ? it.kind + '@' + r2(it.x) + ',' + r2(it.z) : null, c: [r2(t.x), r2(t.y), r2(t.z)], he: he ? [r2(he.x), r2(he.y), r2(he.z)] : null, shape: h.collider.shapeType(), f: [r2(f.cur.x), r2(f.cur.y), r2(f.cur.z)] });
    }
    return out;
  }

  onCrash(sp) { if (this.cur) this.cur.crash = r2(sp); }

  finish() {
    this.on = false; input.sim.delete('KeyW');
    const sum = {};
    for (const r of this.res) {
      const k = `${r.kind}/${r.dir}`;
      const s = (sum[k] = sum[k] || { n: 0, ok: 0, stopped: 0, thrown: 0, other: 0, walkV: [] });
      s.n++;
      if (r.res === 'ok') s.ok++; else if (r.res === 'stopped') s.stopped++; else if (r.res === 'thrown') s.thrown++; else s.other++;
      if (r.walkV !== null && r.walkV !== undefined) s.walkV.push(r.walkV);
    }
    for (const s of Object.values(sum)) s.walkV = s.walkV.length ? [Math.min(...s.walkV), Math.max(...s.walkV)] : null;
    console.error('KERBRIDE summary ' + JSON.stringify({ secs: Math.round((performance.now() - this.t0) / 1000), sum }));
  }
}
