// Heat + wheeled pursuit (lab security cruisers) on the road network.
// States: INTERCEPT -> LAST_KNOWN_POSITION -> SEARCH -> COOLDOWN. Heat drains while unseen.
// Drones may join only at heat 3+, never alone. Capture: ~2 s gauge at close range + near-zero speed.
import * as THREE from 'three';
import { Vehicle } from '../entities/vehicle.js';
import { rayToi, G } from '../core/physics.js';
import { angDiff, clamp } from '../utils/math.js';
import { loadGLTF } from '../core/assets.js';
import { toonifyObject } from '../core/toon.js';
import { TUNE } from '../core/config.js';
import { routePath } from './routepath.js';

// pursuit line: lane paths smoothed over +-8 m through junctions (routepath.smoothPath); cornering at up to 6 m/s^2
// sideways (a 90-degree junction turn, radius ~9 m, at ~7.5 m/s: the old flat 8 m/s corner speed), braking for it at 6
const PATH_SMOOTH = 8, CORNER_ACC = 6, BRAKE_ACC = 6;

const _barA = new THREE.Color(), _barB = new THREE.Color(), _upv = new THREE.Vector3();
const barGeo = new THREE.BoxGeometry(1.1, 0.14, 0.32);
function lightBar() {
  const g = new THREE.Group();
  const mA = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x3EE6FF).multiplyScalar(3) });
  const mB = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x9B6BFF).multiplyScalar(3) });
  const a = new THREE.Mesh(barGeo, mA); a.scale.x = 0.5; a.position.x = 0.28;
  const b = new THREE.Mesh(barGeo, mB); b.scale.x = 0.5; b.position.x = -0.28;
  g.add(a, b);
  g.userData = { mA, mB };
  return g;
}

export class Heat {
  constructor(game) {
    this.g = game; this.heat = 0; this.unseenT = 0; this.pursuers = []; this.drones = [];
    this.gauge = 0; this.spawnT = 0; this.drainMul = 1; this.anySeen = false;
    this.droneSees = false; this.droneLoading = false;
    this.state = 'CALM'; this.alarmT = 0; this.contact = true; this.closeDispatch = 0;
  }
  get level() { return Math.ceil(this.heat - 0.001); }
  // a new alarm: responders are dispatched close by (out of view), and heat can't drain until one of them has
  // actually made contact (or ~20 s pass) — so a theft always produces a chase before the getaway
  add(n) {
    const fresh = this.heat <= 0;
    this.heat = clamp(Math.max(this.heat, 0) + n, 0, 5); this.unseenT = 0; this.contact = false; this.alarmT = 20;
    if (fresh) this.spawnT = 0;
    this.closeDispatch = 2;
    this.g.events.emit('heat', this.heat);
  }

  targetPos() {
    const g = this.g;
    return g.player.car ? g.player.car.curP : g.founder.cur;
  }
  targetSpeed() { const g = this.g; return g.player.car ? Math.abs(g.player.car.speed) : g.founder.speed; }
  targetVel() {
    const g = this.g;
    if (g.player.car) { const v = g.player.car.body.linvel(); return { x: v.x, z: v.z }; }
    return { x: g.founder.vel.x, z: g.founder.vel.y };
  }

  hasLOS(from, to, exclude) {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, d = Math.hypot(dx, dy, dz);
    if (d > 85) return false; // cruiser sight range: outrunning them past ~85 m also breaks contact
    const toi = rayToi(from.x, from.y + 1.3, from.z, dx / d, dy / d, dz / d, d - 2, G.STATIC, exclude);
    return toi < 0;
  }

  async spawnPursuer() {
    const g = this.g, net = g.net, t = this.targetPos();
    for (let k = 0; k < 40; k++) {
      // sample the ring around the target and snap to the nearest street
      // responders come from behind the player's direction of travel (no head-on spawns in the getaway lane)
      const tv = this.targetVel(), tl = Math.hypot(tv.x, tv.z);
      let a = Math.random() * Math.PI * 2;
      if (tl > 3) a = Math.atan2(-tv.z, -tv.x) + (Math.random() - 0.5) * 2.2;
      const close = this.closeDispatch > 0;
      const r = close ? 70 + Math.random() * 25 : tl > 3 ? 70 + Math.random() * 60 : 110 + Math.random() * 30;
      const n = net.nearestEdge(t.x + Math.cos(a) * r, t.z + Math.sin(a) * r, 30);
      if (!n || n.e.len < 15) continue;
      const dirToT = (t.x - n.qx) * n.dx + (t.z - n.qz) * n.dz >= 0 ? 1 : -1;
      const sp = { e: n.e, dir: n.e.oneway ? 1 : dirToT, s: 0 };
      sp.s = sp.dir > 0 ? n.s : n.e.len - n.s;
      const p = net.lanePose(sp.e, sp.dir, 0, sp.s, {});
      const d = Math.hypot(p.x - t.x, p.z - t.z);
      if (d < 60 || d > 140) continue;
      // never appear in plain view (in frame and not behind a building): a responder arrives round a corner
      if (g.traffic.seen(p.x, p.z)) continue;
      const look = this.nextLook();
      const v = await Vehicle.create(g.scene, look.kind, p.x, p.z, Math.atan2(p.fx, p.fz), { paint: look.paint, role: 'pursuer', y: p.y });
      if (close) this.closeDispatch--;
      this.adopt(v);
      return v;
    }
    return null;
  }

  // A responder's look, chosen at spawn only (behaviour, pace and routing are the same for both): every other one is
  // a black-and-white police sedan, the rest the dark lab-security SUV, so a chase always shows a mix.
  nextLook() {
    this.looks = (this.looks || 0) + 1;
    return this.looks % 2 ? { kind: 'police', paint: 0x2E2A44 } : { kind: 'suv', paint: 0x2E2A44 };
  }

  // turn a vehicle into a pursuer (light bar + chase state); pace scales with heat
  adopt(v) {
    const bar = lightBar(); bar.position.set(0, v.tpl.size.y + 0.05, -0.1); v.group.add(bar); v.bar = bar;
    v.role = 'pursuer'; v.ai = null;
    // responders are dispatched to the last reported sighting, not the player's live position
    const t = this.lastReport || this.targetPos();
    v.chase = { state: 'INTERCEPT', path: null, ps: 0, pathD: 0, routeT: 0, stuckT: 0, searchT: 0, last: { x: t.x, z: t.z } };
    // pace rises with heat: clearly slower than the player's car at low heat (a clean corner then opens a gap on the
    // next straight), parity only by heat 4-5. Engine power is what matters in city blocks: nobody reaches top speed.
    // Was 0.91x power at heat 2 (0.82 + 0.045 * heat): measured, a cruiser starting 10 m behind could never be
    // outdriven — a 9 % power gap opens ~3 m over a 5 s straight.
    v.topSpeed = 42 * (0.72 + 0.06 * this.heat); // heat 2: 35 m/s, heat 4: 40, heat 5: 43
    v.power = 0.62 + this.heat * 0.075; // heat 2: 0.77, heat 4: 0.92, heat 5: 1.0
    if (!this.g.vehicles.includes(v)) this.g.vehicles.push(v);
    this.pursuers.push(v);
  }

  async spawnDrone() {
    const g = await loadGLTF('usdcraft-props/quadcopter-drone.glb').catch(() => null);
    const obj = g ? g.scene.clone(true) : new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.1, 0.3));
    toonifyObject(obj);
    const grp = new THREE.Group(); obj.scale.setScalar(4); grp.add(obj);
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xFF5A5F).multiplyScalar(4) }));
    led.position.y = -0.2; grp.add(led);
    const t = this.targetPos();
    grp.position.set(t.x + 60, t.y + 30, t.z + 60);
    this.g.scene.add(grp);
    this.drones.push({ grp, led, phase: Math.random() * 6 });
  }

  removePursuer(v) {
    v.dispose(this.g.scene);
    this.g.vehicles.splice(this.g.vehicles.indexOf(v), 1);
    this.pursuers.splice(this.pursuers.indexOf(v), 1);
  }

  // is this cruiser behind the target relative to the target's travel direction?
  behindTarget(v) {
    const tv = this.targetVel(), l = Math.hypot(tv.x, tv.z);
    if (l < 3) return true;
    const t = this.targetPos();
    return ((v.curP.x - t.x) * tv.x + (v.curP.z - t.z) * tv.z) / l < 4;
  }

  // does the straight line a->b stay on carriageway? (sampled every 3 m). A cruiser may only aim straight at the
  // target along such a line; otherwise it follows the road like the player has to.
  onRoadLine(a, b) {
    const net = this.g.net, d = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(d / 3));
    for (let k = 1; k < n; k++) {
      const t = k / n;
      if (net.rowClearance(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t) > 0.3) return false;
    }
    return true;
  }

  /**
   * (Re)plan the cruiser's line: the A* route over the street graph to `goal` (RoadNet.routeLegs, from where the
   * cruiser is in the direction it's going), each street in its lane, smoothed through every junction (routePath).
   * While the cruiser is on its current line, the street it's on comes from that line, not the nearest street (inside
   * a junction box that flips between the two it joins). A moving target's street is followed on past it the way the
   * target is going, so the line doesn't end at where the target was 1 s ago.
   */
  planPath(v, goal, seen) {
    const c = v.chase, p = v.curP, net = this.g.net, h = v.heading();
    let start = null;
    if (c.path && c.pathD < 4) {
      const pts = c.path.pts, cum = c.path.cum;
      let i = 0; while (i < pts.length - 1 && cum[i + 1] <= c.ps) i++;
      const leg = c.path.legs[pts[i].leg];
      if (leg) start = { e: leg.e, dir: leg.dir };
    }
    let ext = 0;
    if (seen) {
      const tv = this.targetVel(), tn = net.nearestEdge(goal.x, goal.z, 80);
      if (tn) ext = (e, dir) => (e === tn.e && (tv.x * tn.dx + tv.z * tn.dz) * dir > 2 ? 50 : 0);
    }
    const r = net.routeLegs(p.x, p.z, Math.sin(h), Math.cos(h), goal.x, goal.z, start, ext);
    // the right-hand lane nearest the centre line on a two-way street (most room on either turn), mid one-way
    const path = r && routePath(net, r.legs, (e, dir) => (e.oneway ? 0 : net.laneOffset(e, dir, 0)), PATH_SMOOTH);
    if (!path) return;
    c.path = path; c.ps = 0; c.pathD = 0;
  }

  // fixed step: drive pursuers
  drive(v, dt) {
    const c = v.chase, t = this.targetPos(), p = v.curP;
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    const seen = v.seen;
    // responding to a report (no sight yet) is brisk but not flat-out; full pace only once they've seen you
    const cruise = c.state === 'COOLDOWN' ? 10 : c.state === 'SEARCH' ? 14 : seen ? 45 : 17;
    // where it's going: the target in sight, else the last sighting; cooling down, an aimless drive on along lanes
    let goal = seen ? t : c.last;
    if (c.state === 'COOLDOWN') {
      if (!c.calm) c.calm = { x: p.x + (Math.random() - 0.5) * 600, z: p.z + (Math.random() - 0.5) * 600 };
      goal = c.calm;
    } else c.calm = null;
    if (c.path) {
      const pr = c.path.project(p.x, p.z, c.ps);
      c.ps = pr.s; c.pathD = pr.d;
    }
    // re-plan every 1 s with the target in sight (3 s otherwise), at once when knocked off the line or near its end
    c.routeT -= dt;
    if (goal && (!c.path || c.routeT <= 0 || c.pathD > 5 || (c.path.len - c.ps < 15 && Math.hypot(goal.x - p.x, goal.z - p.z) > 20))) {
      this.planPath(v, goal, seen);
      c.routeT = seen ? 1 : 3;
      if (c.state === 'COOLDOWN' && c.path && c.path.len < 30) c.calm = null;
    }
    const path = c.path;
    const sp = v.speed, as = Math.abs(sp);
    // close and behind the target on open road with no bend between: close in directly with a short lead (boxing in
    // from behind). Never round a corner: there the cruiser keeps to its lane line through the junction.
    let aim = null;
    c.mode = 'r';
    if (seen && d < 45 && c.state !== 'COOLDOWN' && this.behindTarget(v) && this.onRoadLine(p, t) && (!path || path.maxCurv(c.ps, c.ps + d + 6) < 0.035)) {
      const tv = this.targetVel();
      const lead = clamp(d / 30, 0, 0.6);
      aim = { x: t.x + tv.x * lead, z: t.z + tv.z * lead };
      if (!this.onRoadLine(p, aim)) aim = { x: t.x, z: t.z };
      c.mode = 'd';
    }
    // otherwise pure pursuit along the line: a point a speed-dependent distance ahead by arc length
    if (!aim && path) aim = path.at(c.ps + clamp(4 + as * 0.35, 5, 14), {});
    if (!aim) aim = t;
    const dx = aim.x - p.x, dz = aim.z - p.z, ld = Math.hypot(dx, dz) || 1;
    const err = angDiff(v.heading(), Math.atan2(dx, dz));
    const reversing = c.reverseT > 0;
    if (reversing) { c.reverseT -= dt; v.ctrl.steer = -clamp(err * 2, -1, 1); v.ctrl.throttle = 0; v.ctrl.brake = 1; return; }
    // steer the arc that reaches the aim point (pure pursuit: curvature 2 sin(err) / distance), as a share of the
    // steering lock the car has at this speed — the lock narrows with speed, so a fixed gain on the angle error
    // under-steered every fast bend and over-steered slow ones
    const wb = Math.abs(v.tpl.frontZ - v.tpl.rearZ) || 2.6;
    const lock = TUNE.maxSteer + (TUNE.maxSteerHighSpeed - TUNE.maxSteer) * clamp(as / 32, 0, 1);
    v.ctrl.steer = clamp(Math.atan((2 * Math.sin(err) * wb) / ld) / lock, -1, 1);
    // speed: what every bend on the line ahead allows (sideways grip, and braking in time to reach it), instead of a
    // flat 8 m/s whenever the next route point turned > 60 deg; facing well away from the line (turning round) slowly
    let tgtSpeed = path ? path.speedLimit(c.ps, CORNER_ACC, BRAKE_ACC, 70, cruise) : cruise;
    if (Math.abs(err) > 1.2) tgtSpeed = Math.min(tgtSpeed, 6);
    if (path && c.mode === 'r' && path.len - c.ps < 3) tgtSpeed = 0; // at the end of the line (searching): wait there
    // braking envelope: never arrive faster than can stop ~9 m short (6 m/s^2), so cruisers box in instead of
    // ramming. The target's speed only helps when it moves AWAY from the cruiser: its velocity along the
    // cruiser->target line is negative for a player driving head-on at an oncoming cruiser, which then stops short
    // as a roadblock instead of driving into the getaway lane at the player's own speed.
    if (d < 50) {
      const tv = this.targetVel();
      const away = ((t.x - p.x) * tv.x + (t.z - p.z) * tv.z) / (d || 1);
      tgtSpeed = Math.min(tgtSpeed, Math.max(0, away + Math.sqrt(2 * 6 * Math.max(0, d - 9))));
    }
    if (d < 8.5) tgtSpeed = 0; // box in, never shove
    // graded pedals (was on/off: full throttle and full brake in turn, which pitched the car through every bend), and
    // no handbrake: the old 'sharp' turns flicked the handbrake on above 14 m/s, and the slide skated the apex
    const dv = tgtSpeed - sp;
    v.ctrl.throttle = dv > 0.3 ? clamp(dv / 3, 0.3, 1) : 0;
    v.ctrl.brake = dv < -0.8 ? clamp(-dv / 3, 0.3, 1) : 0;
    v.ctrl.drift = false;
    // stuck -> reverse briefly
    if (Math.abs(sp) < 0.8 && v.ctrl.throttle) c.stuckT += dt; else c.stuckT = Math.max(0, c.stuckT - dt);
    if (c.stuckT > 1.6) { c.reverseT = 1.1; c.stuckT = 0; c.stuckCount = (c.stuckCount || 0) + 1; }
  }

  update(dt) {
    const g = this.g;
    const t = this.targetPos();
    const tp = { x: t.x, y: t.y, z: t.z };
    this.anySeen = false;
    for (const v of this.pursuers) {
      v.seen = this.heat > 0 && this.hasLOS(v.curP, tp, v.collider);
      if (v.seen) { this.anySeen = true; v.chase.last = { x: tp.x, z: tp.z }; v.chase.state = 'INTERCEPT'; v.chase.searchT = 0; }
      else if (v.chase.state === 'INTERCEPT') { v.chase.state = 'LAST_KNOWN_POSITION'; v.chase.routeT = 0; }
      else if (v.chase.state === 'LAST_KNOWN_POSITION' && v.chase.last && Math.hypot(v.curP.x - v.chase.last.x, v.curP.z - v.chase.last.z) < 18) { v.chase.state = 'SEARCH'; v.chase.searchT = 0; }
      else if (v.chase.state === 'SEARCH') { v.chase.searchT += dt; if (v.chase.searchT > 2.5 && Math.random() < dt) { const a = Math.random() * 6.28; v.chase.last = { x: v.chase.last.x + Math.cos(a) * 60, z: v.chase.last.z + Math.sin(a) * 60 }; v.chase.routeT = 0; v.chase.state = 'LAST_KNOWN_POSITION'; } }
      if (this.heat <= 0) v.chase.state = 'COOLDOWN';
      // light bar strobe
      if (v.bar) { const on = Math.sin(performance.now() * 0.018) > 0; v.bar.userData.mA.color.copy(_barA.setHex(0x3EE6FF).multiplyScalar(on ? 1.7 : 0.3)); v.bar.userData.mB.color.copy(_barB.setHex(0x9B6BFF).multiplyScalar(on ? 0.3 : 1.7)); }
    }
    this.droneSees = false;
    for (const dr of this.drones) {
      dr.phase += dt;
      const tx = tp.x + Math.cos(dr.phase * 0.5) * 12, tz = tp.z + Math.sin(dr.phase * 0.5) * 12;
      dr.grp.position.x += (tx - dr.grp.position.x) * Math.min(1, dt * 0.9);
      dr.grp.position.z += (tz - dr.grp.position.z) * Math.min(1, dt * 0.9);
      dr.grp.position.y += (tp.y + 16 - dr.grp.position.y) * Math.min(1, dt);
      dr.led.visible = Math.sin(dr.phase * 9) > 0;
      // a drone is the eye in the sky, not a gun: overhead it keeps the pursuit's last report live wherever the
      // target goes, but it does not keep heat alive. Counting it as sight pinned anySeen true from overhead (it
      // always has line of sight down), so at heat 3+ heat could never drain after a clean corner — the chase was
      // unwinnable. Only a cruiser's line of sight holds heat now; the drone just keeps responders aimed at you.
      if (this.hasLOS({ x: dr.grp.position.x, y: dr.grp.position.y - 1.3, z: dr.grp.position.z }, tp)) this.droneSees = true;
    }
    if (this.anySeen || this.droneSees || !this.lastReport) this.lastReport = { x: tp.x, z: tp.z };
    if (this.heat <= 0) this.lastReport = null;
    this.state = this.heat <= 0 ? 'CALM' : this.anySeen ? 'INTERCEPT' : 'EVADING';
    if (this.heat > 0) {
      if (this.anySeen) this.unseenT = 0; else this.unseenT += dt;
      if (this.anySeen) this.contact = true;
      this.alarmT -= dt;
      if (this.unseenT > 1.2 && (this.contact || this.alarmT < 0)) this.heat = Math.max(0, this.heat - dt * 0.42 * this.drainMul);
      if (this.heat <= 0) { this.heat = 0; g.events.emit('heatLost'); }
    }
    // wanted pursuer count
    const want = this.heat > 0 ? Math.min(4, Math.ceil(this.heat)) : 0;
    const active = this.pursuers.filter((v) => v.chase.state !== 'COOLDOWN').length;
    this.spawnT -= dt;
    if (active < want && this.spawnT <= 0 && this.pursuers.length < 5) { this.spawnT = this.closeDispatch > 0 ? 0.8 : 2.5; this.spawnPursuer(); }
    // one spawn in flight at a time: spawnDrone awaits the GLTF load, so without the flag a burst of frames at
    // heat 3+ could queue several and launch two drones over the same chase
    if (this.heat >= 3 && this.drones.length < 1 && !this.droneLoading) { this.droneLoading = true; this.spawnDrone().finally(() => { this.droneLoading = false; }); }
    if (this.heat < 1 && this.drones.length) { for (const d of this.drones) g.scene.remove(d.grp); this.drones = []; }
    // recycle: cooled-down, far or stuck pursuers once out of sight
    for (const v of [...this.pursuers]) {
      const d = Math.hypot(v.curP.x - tp.x, v.curP.z - tp.z);
      const vis = g.isVisible(v.curP.x, v.curP.z);
      const stuck = (v.chase.stuckCount || 0) > 3;
      if ((v.chase.state === 'COOLDOWN' && (d > 90 || !vis)) || (d > 260) || (stuck && !vis) || (_upv.set(0, 1, 0).applyQuaternion(v.curQ).y < 0.3 && !vis)) this.removePursuer(v);
      else if (stuck && vis && d > 60) { v.chase.stuckCount = 0; }
    }
    // capture gauge: close range and near-zero speed
    let close = false;
    if (this.heat > 0) for (const v of this.pursuers) if (Math.hypot(v.curP.x - tp.x, v.curP.z - tp.z) < (g.player.car ? 10.5 : 11) && v.chase.state !== 'COOLDOWN') close = true;
    // no capture in the first seconds of a fresh alarm (time to reach the car); then ~2.5 s boxed in at a standstill
    if (close && this.targetSpeed() < 1.6 && this.alarmT < 14) this.gauge = Math.min(1, this.gauge + dt / 2.5);
    else this.gauge = Math.max(0, this.gauge - dt * 0.8);
    if (this.gauge >= 1) { this.gauge = 0; g.events.emit('captured'); this.heat = 0; for (const v of this.pursuers) v.chase.state = 'COOLDOWN'; }
  }
}
