// Right-hand lane traffic in a ring around the player; physically live Rapier cars with a lane-following AI.
import * as THREE from 'three';
import { Vehicle } from '../entities/vehicle.js';
import { TUNE } from '../core/config.js';
import { groundY, rayToi, G } from '../core/physics.js';
import { angDiff, clamp } from '../utils/math.js';
import { DrivePath } from './drivepath.js';

const PAINTS = [
  0xE84A5F, 0xB85C38, 0xD9822B, 0xF2C14E, 0xF7F3E8, 0xC9C3B6,
  0x5B8DEF, 0x3976A8, 0x66B3C8, 0x2EC4B6, 0x247B70, 0x7FD1AE,
  0x9B6BFF, 0x76528F, 0xC65D8D, 0xFF8FA3, 0x884B45, 0x6D7748,
  0x3A3A55, 0x59616B, 0x24252D, 0xB7A1D6,
];
// Fleet mix (weights by repetition): robotaxis and SUVs stay the most common, with vans, a cab, minis, classic
// sedans and muscle cars, and the odd ambulance. Each kind on screen costs one instanced wheel draw call.
const KINDS = ['taxi', 'taxi', 'suv', 'suv', 'van', 'compact', 'mini', 'muscle', 'vintage', 'cab', 'mini', 'muscle', 'cab', 'ambulance', 'kei', 'kei', 'bus', 'fire', 'retro', 'wedge', 'gt', 'hauler'];
// Night fleet: the kinds that read as night traffic. Cabs (and the patrol sedan, added by patrolKind) carry the
// scene after dark, and the heavy service vehicles (bus, fire truck, van) thin out. Same models and the same
// one-police-car rule; only the weights change, and only for cars spawned while the night blend is up.
const NIGHT_KINDS = ['cab', 'cab', 'cab', 'cab', 'cab', 'taxi', 'taxi', 'suv', 'suv', 'compact', 'compact', 'mini', 'mini', 'mini', 'muscle', 'kei', 'kei', 'kei', 'ambulance', 'bus', 'wedge'];
// The occasional police sedan on patrol: plain traffic (lane AI, no siren), taking the place of the kind drawn for
// a car spawned out of sight (the start-up fill included), at most one in the traffic ring at a time.
const POLICE_SHARE = 1 / 10;
const POLICE_SHARE_NIGHT = 0.16;
// Share of the daytime fleet the traffic ring and the on-street crowd shed after dark (see Peds as well).
export const NIGHT_DENSITY = 0.33;

/**
 * Kind for a car spawned out of sight. At night the fleet is drawn from NIGHT_KINDS for a share of the night blend
 * (so the mix eases in with the sky rather than switching at a threshold); by day it is exactly KINDS.
 * Exported for the fixed-sample mix audit.
 */
export function fleetKindAt(night, rnd = Math.random) {
  const n = clamp(night, 0, 1);
  const pool = n > 0 && rnd() < n ? NIGHT_KINDS : KINDS;
  return pool[Math.floor(rnd() * pool.length)];
}

/** Police patrol share for the current night blend (still at most one traffic police car, see patrolKind). */
export function policeShareAt(night) {
  return POLICE_SHARE + (POLICE_SHARE_NIGHT - POLICE_SHARE) * clamp(night, 0, 1);
}
const _p = {}, _q = {}, _q2 = {}, _upv = new THREE.Vector3();
const XTRACK = 1.5; // steering back from left of the lane path: atan(1.5 * dev / (speed + 2)) rad
let nextPrio = 0; // per-car right-of-way rank for mutual blocks (lower goes first); fixed for the car's lifetime

// Long-vehicle profile (the 12 m city bus, and the 9.5 m fire truck, which shares the failure). The car numbers are
// tuned for a ~5 m body on a ~5 m lock: 7 m junction arcs, 9-12 m/s cruise, a 22-24 m look-ahead, and a stop line
// measured from the centre. A bus with a ~7 m wheelbase has a ~12-13 m lock radius, so a 7 m arc makes it run wide;
// its rear overhang then swept the inside kerb on right turns and the oncoming lane on left turns (measured: the
// body's tail sits 6 m behind the point the car logic treats as the vehicle). At 9-12 m/s it also could not stop
// inside the 9 m junction ask (v^2/5 = 16-29 m), and its centre cleared the box 6 m before its tail did.
const LONG = {
  cruiseMin: 4.8, cruiseMax: 6.2, // m/s, cable-car pace; short enough that the whole body stops at the line
  lookBase: 8, lookGain: 0.55, // straight-ahead pure-pursuit look (m): longer than a car's 4 + 0.45 v
  bendLookBase: 6, bendLookGain: 0.4, // on a bend: aim well ahead so it tracks the arc instead of cutting it
  steerGain: 1.1, // per rad of heading error (cars use 1.8): slower, smoother lock, no sawing at the wheel
  aLat: 1.1, // m/s^2 sideways: ~3.6 m/s through a 12 m arc (cars allow 2.6)
  aBrake: 2.0, // m/s^2: braking distance v^2/4, so it asks for a junction from ~20 m at cruise
  turnR: 13, // m minimum junction-arc radius (TURN_R is 7); scaled with length in the LaneAI constructor
  throttleGain: 6, throttleMax: 0.45, throttleRamp: 0.8, // gentle pull-away (cars: /4, 0.7, 1.5/s)
  brakeGain: 4.5, brakeMax: 0.75, // gentle, early brake rather than a late bite (cars: /5, 1)
  standoff: 4, // m added beyond its own half-length when judging a gap
};
// how much wider than a car (2.1 m) a vehicle is: a bus sees obstacles over a wider cone
const widthExtra = (v) => Math.max(0, ((v && v.tpl ? v.tpl.size.x : 2.1) - 2.1) / 2);

// Distance of `o` ahead of `v` along v's lane path if o sits on it (traffic), else in v's straight cone (anything
// else: pursuers, the player); -1 when not ahead.
function onPathAhead(v, o) {
  const path = v.ai && v.ai.path;
  if (!path) return aheadIn(v, o);
  const pr = path.project(o.curP.x, o.curP.z, v.ai.ps);
  const fwd = pr.s - v.ai.ps;
  // vision starts at the nose, not the centre: a long bus must see `half` metres further to treat centre-clear as
  // clear; and its wider body counts an obstacle a little further off the lane centre
  const half = v.ai.long ? v.ai.half : 0;
  return pr.d < 1.7 + widthExtra(v) && fwd - half > 0.5 && fwd < 24 + half ? fwd - half : -1;
}

// Distance of `o` ahead of `v` if it sits in v's straight obstacle cone (22 m ahead, 2 m either side of its heading), else -1.
function aheadIn(v, o) {
  const h = v.heading(), fx = Math.sin(h), fz = Math.cos(h);
  const dx = o.curP.x - v.curP.x, dz = o.curP.z - v.curP.z;
  const fwd = dx * fx + dz * fz, lat = Math.abs(dx * -fz + dz * fx);
  const half = v.ai && v.ai.long ? v.ai.half : 0;
  return fwd - half > 0 && fwd < 22 + half && lat < 2.0 + widthExtra(v) ? fwd - half : -1;
}

export class LaneAI {
  // length: the body's measured z size (tpl.size.z). Only the two genuinely long service vehicles are driven on the
  // LONG profile above — the 12 m bus and the 9.5 m fire truck. Everything else, including the odd long-scaled car
  // model, keeps the existing car driving so its behaviour (and the traffic smoke checks) is unchanged.
  constructor(net, e, dir, lane, s, kind, length = 0) {
    this.net = net; this.e = e; this.dir = dir; this.lane = lane; this.s = s; this.kind = kind;
    this.len = length; this.half = length / 2;
    this.long = kind === 'bus' || kind === 'fire';
    this.cruise = this.long ? LONG.cruiseMin + Math.random() * (LONG.cruiseMax - LONG.cruiseMin) : 9 + Math.random() * 3;
    this.turnR = this.long ? Math.max(11, length * 1.1) : undefined; // bus 13.2 m, fire truck 11 m
    this.blockT = 0;
  }
  /**
   * The lane path ahead as a DrivePath: this lane from just behind the car to the junction box, a curve through the
   * junction (lane entry point -> where the two lanes' centrelines meet -> exit lane), then the next street's lane,
   * ~90 m in all. Steering used to aim at a point that jumped from this lane straight onto the next street's lane,
   * so every turn cut the corner: across the kerb on a right turn, across the oncoming lane on a left.
   */
  buildPath() {
    const net = this.net, pts = [];
    const leg = (e, dir, lane, s0, s1) => {
      const n = Math.max(1, Math.ceil((s1 - s0) / 3));
      for (let k = 0; k <= n; k++) { const q = net.lanePose(e, dir, lane, s0 + ((s1 - s0) * k) / n, {}); pts.push({ x: q.x, z: q.z, fx: q.fx, fz: q.fz }); }
    };
    let e = this.e, dir = this.dir, lane = this.lane, s0 = Math.max(0, this.s - 6), total = 0, hops = 0;
    // The turns this path takes, one per junction ahead. advance() takes exactly these (it used to pick its own at
    // the second junction, so the car followed the path one way while its lane state went another, and the next path
    // built from the wrong street sent it across the pavement). Turns already planned are kept.
    const old = this.plan || [];
    const plan = [];
    // the turn at the far end of street `from` travelled in direction fdir: the planned one if still valid
    const turnAt = (k, from, fdir) => {
      if (old[k] && old[k].from === from) return old[k];
      const n = net.nextEdge(fdir > 0 ? from.to : from.from, from);
      return n ? { from, ...n } : null;
    };
    let nx = turnAt(0, e, dir);
    while (true) {
      // through the next junction on the shared junction curve (RoadNet.turnCurve: an arc of >= TURN_R where the box
      // allows, the same curve turnClear and tools/check test), from sIn on this street to sOut on the next
      const nl = nx ? net.exitLane(e, dir, lane, nx.e, nx.dir) : 0;
      // a long vehicle asks for a wider arc (this.turnR) so its rear overhang stays off the inside kerb
      const cv = nx ? net.turnCurve(e, dir, lane, nx.e, nx.dir, nl, this.turnR) : null;
      const sEnd = Math.max(s0 + 0.5, cv ? cv.sIn : e.len);
      leg(e, dir, lane, s0, sEnd);
      total += sEnd - s0;
      if (!nx || total > 90 || hops > 2) break;
      for (let k = 1; k < cv.pts.length - 1; k++) { const q = cv.pts[k]; pts.push({ x: q.x, z: q.z }); total += Math.hypot(q.x - cv.pts[k - 1].x, q.z - cv.pts[k - 1].z); }
      plan.push(nx);
      e = nx.e; dir = nx.dir; lane = nl; s0 = cv.sOut; hops++;
      nx = turnAt(hops, e, dir);
    }
    this.plan = plan;
    this.next = plan[0] || null;
    this.path = new DrivePath(pts);
    this.ps = 0;
  }

  advance(dist) {
    this.s += dist;
    if (this.s > this.e.len) {
      const node = this.dir > 0 ? this.e.to : this.e.from;
      // take the planned turn (the one the path shows); with no plan, pick one and drop the path so it's rebuilt
      let nx;
      if (this.plan && this.plan[0] && this.plan[0].from === this.e) nx = this.plan.shift();
      else { nx = this.net.nextEdge(node, this.e); this.plan = null; this.path = null; }
      this.next = null;
      // a one-way with no way out: stop at the end and wait to be recycled. (It used to flip direction, sending the
      // car back down the one-way against the traffic.)
      if (!nx) { this.s = this.e.len; this.deadEnd = true; return; }
      this.s -= this.e.len;
      this.lane = this.net.exitLane(this.e, this.dir, this.lane, nx.e, nx.dir); // the lane the path's curve ends in
      this.e = nx.e; this.dir = nx.dir;
      this.next = this.plan && this.plan[0] && this.plan[0].from === this.e ? this.plan[0] : null;
    }
  }

  // Keeps the path current: rebuilt once less than 40 m of it is left ahead (never mid-junction, where the street
  // under the car is about to change), or when the car was re-attached to another street.
  ensurePath(p) {
    if (this.path) {
      this.ps = this.path.project(p.x, p.z, this.ps).s;
      const node = this.dir > 0 ? this.e.to : this.e.from;
      const inBox = this.e.len - this.s < Math.max(3, this.net.nodeR.get(node) || 0) + 2;
      if (this.path.len - this.ps > 40 || inBox) return this.path;
    }
    this.buildPath();
    this.ps = this.path.project(p.x, p.z, 0).s;
    return this.path;
  }

  // Progress from where the car actually is, not dead reckoning. Integrating speed drifted ahead of the car whenever
  // it was shoved, slowed or queued, so its target moved round the next corner early and it cut across the corner
  // through the oncoming lane. Near the end of the edge the projection clamps, so dead reckoning carries it onto the
  // next edge. Returns the distance from the car to its edge (large = lost).
  sync(p, speed, dt) {
    const pr = this.net.project(this.e, p.x, p.z);
    const s = this.dir > 0 ? pr.s : this.e.len - pr.s;
    if (pr.d < 8 && s < this.e.len - 0.5) this.s = s;
    else this.advance(Math.max(0, speed) * dt);
    return pr.d;
  }
}

export class Traffic {
  constructor(game, count = 14) {
    this.g = game; this.count = count; this.spawning = false; this.timer = 0;
    this.time = 0; // simulation clock (s) for junction waits
    this.holds = new Map(); // junction node -> traffic cars currently allowed through it
  }

  /**
   * Junction right of way, one direction at a time. Approaching a junction (degree >= 3), a car asks for it: it may
   * enter when nothing crossing or oncoming is in or holding the junction box; cars heading the same way go together.
   * Otherwise it stops at the box edge and waits its turn. Before this, cars only looked straight ahead (22 m, ±2 m),
   * so crossing traffic was invisible until it was already in front of them and they ran into it.
   * Returns the distance (m) to stop at, or Infinity to go. Holds are released once past the junction or after 8 s.
   */
  junction(v, dt) {
    const ai = v.ai, net = this.g.net;
    const node = ai.dir > 0 ? ai.e.to : ai.e.from;
    // release a hold once the car is past that junction, after 8 s whatever happened, or once it has stood still
    // for 2 s short of the box (queued behind someone): a granted car stuck in a queue used to keep the junction
    // closed to every crossing direction until its 8 s ran out
    // The body, not the centre, is what leaves the box: for a 12 m bus the tail is still 6 m inside when the centre
    // is past the node, so a hold is kept until the tail has cleared (and neighbours count the whole body, below).
    const half = ai.long ? ai.half : 0;
    if (ai.hold) {
      ai.hold.t += dt;
      const hp = net.nodePos(ai.hold.node), hr = net.nodeR.get(ai.hold.node) || 6;
      const dn = hp ? Math.hypot(v.curP.x - hp.x, v.curP.z - hp.z) : Infinity;
      ai.hold.still = Math.abs(v.speed) < 0.3 && dn > hr + 1 + half ? (ai.hold.still || 0) + dt : 0;
      const past = ai.hold.node !== node && dn > hr + 3 + half;
      if (past || ai.hold.t > 8 || ai.hold.still > 2) { this.holds.get(ai.hold.node)?.delete(v); ai.hold = null; }
    }
    if ((net.deg.get(node) || 0) < 3) return Infinity;
    const R = Math.max(5, net.nodeR.get(node) || 6), toNode = ai.e.len - ai.s;
    // A car asks for the box 9 m short of it, but one arriving at cruise (9-12 m/s) can't stop in the 5.5 m left to
    // the stop line, so it ran past it (idle audit: junction waiters standing with their centre down to 0.4 m from
    // the box edge, the nose inside it, where the turning car's exit curve passes). From its braking distance out it
    // now looks ahead: a busy box slows it for the stop line; it still asks (queues, takes a hold) only within 9 m.
    // A long vehicle asks from its own braking distance (aBrake 2.0 => v^2/4) plus the length of its nose, and its
    // stop line is a half-body further back so the nose, not the centre, waits at the box edge.
    const v0 = Math.max(0, v.speed), ask = ai.long ? half + 9 : 9, far = toNode > R + ask;
    const brakeA = ai.long ? LONG.aBrake : 2.5, line = ai.long ? 3.5 + half : 4.5;
    if (far && toNode > R + line + half + (v0 * v0) / (2 * brakeA)) return Infinity;
    const set = this.holds.get(node);
    if (set && set.has(v)) return Infinity;
    const np = net.nodePos(node);
    if (!np) return Infinity;
    const h = v.heading();
    // Paths that cross. Same direction: no. Opposite directions both going straight on: no either — they pass in
    // their own lanes (counting every oncoming car as a conflict let only one direction of a street move at a time).
    // Anything else (crossing, or someone turning across the other): yes.
    const exitH = (w) => { const nx = w.ai && w.ai.next; if (!nx) return w.heading(); const q = net.lanePose(nx.e, nx.dir, 0, 1, {}); return Math.atan2(q.fx, q.fz); };
    const myExit = exitH(v);
    // the lane a car leaves the junction in: its next street, direction and lane (null when it has no planned turn)
    const exitLane = (w) => { const a = w.ai, nx = a && a.next; return nx ? `${nx.e.id}:${nx.dir}:${net.exitLane(a.e, a.dir, a.lane, nx.e, nx.dir)}` : null; };
    const myLane = exitLane(v);
    const conflict = (w) => {
      if (w === v || w.dead) return false;
      const c = Math.cos(w.heading() - h);
      // Same direction goes together, except two cars from different lanes (or streets) that leave the box different
      // ways (> 45 deg apart: their lines cross, e.g. a car halfway round a left turn onto Howard St heading the way a
      // car on Howard is about to turn off it; seen: both holding the box, in contact) or whose turns end in the same
      // exit lane (they would merge side by side in the mouth). One goes, the other waits its turn.
      if (c >= 0.7) {
        if (!w.ai || (w.ai.lane === ai.lane && w.ai.e === ai.e)) return false;
        return Math.cos(exitH(w) - myExit) < 0.7 || (!!myLane && exitLane(w) === myLane);
      }
      if (c <= -0.7 && Math.cos(myExit - h) > 0.9 && Math.cos(exitH(w) - w.heading()) > 0.9) return false;
      return true;
    };
    // anything crossing/oncoming moving through the box (player, pursuers, cars that didn't ask). A car standing
    // still in the box is an obstacle for the look-ahead cone, not a reason to wait forever here.
    // a long vehicle occupies the box with its whole body: a bus whose centre is a half-body short of the node still
    // has its nose in the box, so neighbours must count its half-length as well as the box radius
    const bodyR = (w) => R + 1 + (w.ai && w.ai.long ? w.ai.half : 0);
    let busy = this.g.vehicles.some((w) => conflict(w) && Math.abs(w.speed) > 1 && Math.hypot(w.curP.x - np.x, w.curP.z - np.z) < bodyR(w));
    if (!busy && set) for (const w of set) if (conflict(w) && this.g.vehicles.includes(w)) { busy = true; break; } else if (!this.g.vehicles.includes(w)) set.delete(w);
    // Taking turns: someone on a crossing path who has waited 3 s at this box goes next — a newly arriving car yields
    // to them instead of joining a steady flow that never lets the crossing street in (measured: junction waits and
    // the queues behind them were most of the traffic stalled > 15 s).
    const waits = this.waits || (this.waits = new Map());
    const waiting = waits.get(node);
    if (!busy && waiting) {
      const mine = waiting.get(v) ?? this.time; // only someone who has waited LONGER goes first (two long waiters
      for (const [w, since] of waiting) {      // on crossing streets must not each wait for the other)
        if (!this.g.vehicles.includes(w) || !w.ai || w.ai.hold) { waiting.delete(w); continue; }
        if (w !== v && conflict(w) && this.time - since > 3 && since < mine) { busy = true; break; }
      }
    }
    // already inside the box (spawned there, or pushed in): never stop in the middle of the junction. For a long
    // vehicle "inside" starts a half-body before the centre reaches the box, because its nose is there first.
    const stopOff = ai.long ? 3.5 + half : 3.5;
    if (busy && far) return toNode - R - stopOff;
    if (far) return Infinity;
    if (busy && toNode > R - 1 + half) {
      if (!waits.has(node)) waits.set(node, new Map());
      if (!waits.get(node).has(v)) waits.get(node).set(v, this.time);
      // Stop line 3.5 m short of the box edge (was 1 m). Measured at 2nd/Mission and Anthony/Mission: a car turning
      // out of the box at ~5 m/s swings wide into the street it enters and met the nose of the car waiting
      // there at the old line (contact at ~4 m centre to centre, ~130 deg apart), shoving it 0.2-1.2 m back into its queue.
      // A bus stops a half-body earlier still, so its nose waits at that same line rather than inside the box.
      return Math.max(0, toNode - R - stopOff);
    }
    waits.get(node)?.delete(v);
    if (!this.holds.has(node)) this.holds.set(node, new Set());
    this.holds.get(node).add(v);
    ai.hold = { node, t: 0 };
    return Infinity;
  }

  // Can the player see this spot? In the camera frustum and not behind a building. Haze only starts at 90 m, so a
  // car spawned (or deleted) in plain view at 85-175 m popped in and out: 39 of 63 spawns in a 90 s idle were in view.
  seen(x, z) {
    const g = this.g;
    if (!g.isVisible || !g.isVisible(x, z)) return false;
    const c = g.camera.position, y = (groundY(x, z, c.y + 40, 120) ?? c.y) + 1.2;
    const dx = x - c.x, dy = y - c.y, dz = z - c.z, d = Math.hypot(dx, dy, dz);
    return rayToi(c.x, c.y, c.z, dx / d, dy / d, dz / d, d - 1, G.STATIC) < 0;
  }

  async spawnOne(nearPos, minD = 40, maxD = TUNE.trafficRing) {
    const net = this.g.net;
    for (let tries = 0; tries < 40; tries++) {
      const sp = net.randomLaneSpot();
      if (!sp) continue;
      const pose = net.lanePose(sp.e, sp.dir, sp.lane, sp.s, {});
      const d = Math.hypot(pose.x - nearPos.x, pose.z - nearPos.z);
      if (d < minD || d > maxD) continue;
      if (this.seen(pose.x, pose.z)) continue;
      if (this.g.vehicles.some((v) => Math.hypot(v.curP.x - pose.x, v.curP.z - pose.z) < 9)) continue;
      return this.spawnAt(sp, pose, this.patrolKind());
    }
    return null;
  }

  /** Night blend 0..1 (the sky owns the value); 0 when the game has no sky (unit tests). */
  night() {
    return this.g.sky ? clamp(this.g.sky.state.night, 0, 1) : 0;
  }

  // kind drawn for a car spawned out of sight: the fleet mix, or now and then the one police patrol car
  patrolKind() {
    const cop = Math.random() < policeShareAt(this.night()) && !this.g.vehicles.some((v) => v.kind === 'police' && v.role === 'traffic');
    return cop ? 'police' : undefined;
  }

  async spawnAt(sp, pose = this.g.net.lanePose(sp.e, sp.dir, sp.lane, sp.s, {}), kind) {
    kind = kind || fleetKindAt(this.night());
    // The choice is async (the model load): two concurrent spawns could both have drawn the patrol car before
    // either was in game.vehicles. A pending flag, set before the await, keeps the traffic ring to one police car.
    let police = false;
    if (kind === 'police') {
      if (this.policePending || this.g.vehicles.some((v) => v.kind === 'police' && v.role === 'traffic')) kind = fleetKindAt(this.night());
      else { police = true; this.policePending = true; }
    }
    let v;
    try {
      v = await Vehicle.create(this.g.scene, kind, pose.x, pose.z, Math.atan2(pose.fx, pose.fz), { paint: PAINTS[Math.floor(Math.random() * PAINTS.length)], role: 'traffic', y: pose.y });
    } finally {
      if (police) this.policePending = false;
    }
    // pass the measured body length: a 12 m bus / 9.5 m fire truck gets the long-vehicle profile (LaneAI)
    v.ai = new LaneAI(this.g.net, sp.e, sp.dir, sp.lane, sp.s, kind, v.tpl.size.z);
    v.prio = nextPrio++;
    this.g.vehicles.push(v);
    return v;
  }

  async fill(center, n = this.count) {
    const jobs = [];
    for (let i = 0; i < n; i++) jobs.push(this.spawnOne(center, 25, 160));
    await Promise.all(jobs);
  }

  // a few cars on the spawn street ahead of the hero view, both directions
  async fillHero(n) {
    const net = this.g.net;
    let e = n.e, s0 = n.s;
    const spots = [[1, 35], [-1, 90], [1, 70], [-1, 150], [-1, 210], [1, 120], [-1, 260]];
    for (const [d, ahead] of spots) {
      // walk forward along the street (following the straightest continuation)
      let ee = e, s = s0 + ahead;
      let guard = 0;
      while (s > ee.len && guard++ < 10) {
        s -= ee.len;
        const opts = (net.adj.get(ee.to) || []).filter((x) => x !== ee && x.name === ee.name && x.from === ee.to);
        if (!opts.length) break; ee = opts[0];
      }
      if (s > ee.len) continue;
      const dir = ee.oneway ? 1 : d;
      const sp = { e: ee, dir, lane: 0, s: dir > 0 ? s : ee.len - s };
      if (this.g.vehicles.some((v) => { const p = net.lanePose(sp.e, sp.dir, 0, sp.s, {}); return Math.hypot(v.curP.x - p.x, v.curP.z - p.z) < 10; })) continue;
      await this.spawnAt(sp);
    }
  }

  // Feed the streets in front of the camera, but only from spots the player can't see (round a corner, behind a
  // building, or beside the view), so cars drive into view instead of appearing in it.
  async spawnAhead(center) {
    const g = this.g, net = g.net, cam = g.camera;
    const fx = -cam.matrixWorld.elements[8], fz = -cam.matrixWorld.elements[10];
    const l = Math.hypot(fx, fz) || 1;
    for (let k = 0; k < 10; k++) {
      const d = 70 + Math.random() * 90, side = (Math.random() - 0.5) * 120;
      const x = center.x + (fx / l) * d - (fz / l) * side, z = center.z + (fz / l) * d + (fx / l) * side;
      const n = net.nearestEdge(x, z, 25);
      if (!n || n.e.len < 20) continue;
      // oncoming direction (toward the camera) when the street allows it
      const toward = -((fx / l) * n.dx + (fz / l) * n.dz) >= 0 ? 1 : -1;
      const dir = n.e.oneway ? 1 : toward;
      const s = dir > 0 ? n.s : n.e.len - n.s;
      const sp = { e: n.e, dir, lane: Math.floor(Math.random() * net.lanesFor(n.e, dir)), s };
      if (net.traps().has(n.e.id + ':' + dir)) continue;
      const pose = net.lanePose(sp.e, sp.dir, sp.lane, sp.s, {});
      if (this.seen(pose.x, pose.z)) continue;
      if (g.vehicles.some((v) => Math.hypot(v.curP.x - pose.x, v.curP.z - pose.z) < 12)) continue;
      return this.spawnAt(sp, pose, this.patrolKind());
    }
    return this.spawnOne(center, 60, TUNE.trafficRing - 20);
  }

  // per fixed step
  drive(v, dt, vehicles, founderPos) {
    const ai = v.ai;
    if (!ai) return;
    if (v === vehicles.find((w) => w.ai)) this.time += dt; // one tick per step (on the first AI car)
    const p = v.curP;
    const speed = v.speed;
    // progress along the lane from the car's real position (see LaneAI.sync)
    const off = ai.sync(p, speed, dt);
    // lost (knocked well off its street): re-attach to the nearest street, in the direction it faces
    if (off > 12) {
      const n = ai.net.nearestEdge(p.x, p.z, 30, p.y); // its own level: not a deck overhead (gradeSep.js)
      if (n) {
        const fwd = Math.sin(v.heading()) * n.dx + Math.cos(v.heading()) * n.dz >= 0 ? 1 : -1;
        // facing against a one-way: it has to be recycled, never drive the wrong way down it
        if (n.e.oneway && fwd < 0) ai.deadEnd = true;
        ai.e = n.e; ai.dir = n.e.oneway ? 1 : fwd; ai.s = ai.dir > 0 ? n.s : n.e.len - n.s; ai.next = null; ai.plan = null; ai.path = null;
        // the lane it is actually in (was lane 0 always: on a 3-lane one-way a car re-attached from the kerbside lane
        // steered 7 m across the other two to reach it, into the car beside it)
        let bestD = Infinity;
        for (let k = 0; k < ai.net.lanesFor(ai.e, ai.dir); k++) {
          const lp = ai.net.lanePose(ai.e, ai.dir, k, ai.s, {}), d = Math.hypot(lp.x - p.x, lp.z - p.z);
          if (d < bestD) { bestD = d; ai.lane = k; }
        }
        if (!(bestD < Infinity)) ai.lane = 0;
      }
    }
    // steer for a point ahead along the lane path (lane, junction curve, next lane): pure pursuit by arc length.
    // Left turns: pure pursuit cuts every bend toward its inside, and the inside of a left turn is the oncoming lane
    // of the street being entered, right where its first car waits at the stop line. Measured (idle audit, 6 x 100 s):
    // 17 % of left-turn samples ran > 0.8 m left of the path, up to 1.6 m, and every traffic-vs-traffic crash was a
    // left-turner clipping the opposing car at the mouth (dev +0.4..+1.0 m). So on a left bend the aim point comes in
    // (2.6 + 0.3 v instead of 4 + 0.45 v) and any drift left of the path is steered back (cross-track term).
    const path = ai.ensurePath(p);
    const as = Math.abs(speed);
    const q = path.at(ai.ps, _q), q2 = path.at(ai.ps + 8, _q2);
    // Right turns now get the same treatment: their junction curve used to be a straight chord with a kink at each
    // end (RoadNet.turnCurve), which only the long look could round off; it is an arc of TURN_R (7 m) where the box
    // allows now (a car's lock is ~5 m), and the long look cut it 0.7 m (median) toward the kerb corner, where the
    // arc already runs closest.
    const bendX = q2.dx * q.dz - q2.dz * q.dx; // > 0.2: the path 8 m on points > ~12 deg left of here; < -0.2 right
    const kAhead = Math.abs(bendX) > 0.2 ? path.maxCurv(ai.ps - 1, ai.ps + 6 + as * 0.5) : 0;
    const wBend = clamp((kAhead - 0.03) / 0.07, 0, 1);
    // a long vehicle looks further ahead in both cases and steers with a lower gain: a short car look flicks a 12 m
    // body at the arc and its tail whips wide, while the longer look lets it round the arc on a steady lock
    const look = ai.long
      ? (LONG.lookBase + as * LONG.lookGain) * (1 - wBend) + (LONG.bendLookBase + as * LONG.bendLookGain) * wBend
      : (4 + as * 0.45) * (1 - wBend) + (2.6 + as * 0.3) * wBend;
    const t = path.at(ai.ps + look, _p);
    const want = Math.atan2(t.x - p.x, t.z - p.z);
    const dev = (p.x - q.x) * q.dz - (p.z - q.z) * q.dx; // + = left of the path (toward the oncoming lane)
    // drift left of the path is always steered back; drift right of it (the inside of a right bend) on a right bend
    const xt = dev > 0 ? dev : bendX < -0.2 ? dev * wBend : 0;
    const err = angDiff(v.heading(), want) - Math.atan(XTRACK * xt / (as + 2));
    v.ctrl.steer = clamp(err * (ai.long ? LONG.steerGain : 1.8), -1, 1);
    // obstacle check ahead: other cars ON this path within 24 m (their centre within 1.7 m of it). The old straight
    // 22 m cone swept the oncoming lane on every curve, so cars stopped for traffic that was never in their way and
    // pairs of them stood nose to nose ('m' in telemetry, rooting queues that froze for 15 s+).
    const h = v.heading(), fx = Math.sin(h), fz = Math.cos(h);
    // long vehicle: see a half-body further ahead and count the whole body as already advanced (gap measured from
    // the nose, not the centre), and use a slightly wider lane test because a bus is ~0.75 m wider than a car
    // nose: how far ahead of its centre the vehicle's nose is (a half-body for a long vehicle, 0 for a car)
    const nose = ai.long ? ai.half : 0;
    const vision = 24 + nose, laneTol = 1.7 + widthExtra(v), oncTol = 1.0 + widthExtra(v);
    let blockD = 1e9;
    ai.blocker = null; ai.blockBy = 'none';
    for (const o of vehicles) {
      if (o === v) continue;
      const ox = o.curP.x - p.x, oz = o.curP.z - p.z;
      if (Math.abs(ox) > 30 + nose || Math.abs(oz) > 30 + nose) continue;
      // its nose, centre and tail: a long car crossing at an angle can have its centre 2 m off our path and its
      // nose on it (measured: pairs nudging each other over and over in the same junction mouths)
      // An oncoming car only counts when it's really in our lane (centre within 1.0 m of our path): on a narrow
      // two-way street the two lanes are ~1.8 m apart, and with the 1.7 m test both cars stopped for each other
      // nose to nose ('m' in telemetry, the largest cause of long stalls left).
      const oh = o.heading(), hl = (o.tpl ? o.tpl.size.z : 4.2) * 0.45, ofx = Math.sin(oh) * hl, ofz = Math.cos(oh) * hl;
      const oncoming = Math.cos(oh - v.heading()) < -0.7;
      let fwd = Infinity;
      for (const k of oncoming ? [0] : [-1, 0, 1]) {
        const pr = path.project(o.curP.x + ofx * k, o.curP.z + ofz * k, ai.ps);
        if (pr.d < (oncoming ? oncTol : laneTol)) {
          fwd = Math.min(fwd, pr.s - ai.ps);
        } else if (oncoming && pr.s - ai.ps > 0.5 && pr.s - ai.ps < vision) {
          // An oncoming car standing or moving crooked (> 15 deg off our lane, e.g. halted mid-turn for someone on
          // the crossing at the mouth) sweeps its nose or tail into our lane while its centre stays in its own:
          // measured, a car driving into the box passed such a car and hit its tail corner. Its four corners count
          // when one is within our half-width + 0.15 m of the path. An aligned car in its lane keeps the centre test.
          const tq = path.at(pr.s, _q2);
          if (-(Math.sin(oh) * tq.dx + Math.cos(oh) * tq.dz) < 0.966) {
            const L = (o.tpl ? o.tpl.size.z : 4.2) * 0.5, W = (o.tpl ? o.tpl.size.x : 2.1) * 0.5;
            const mine = (v.tpl ? v.tpl.size.x : 2.1) * 0.5 + 0.15;
            const fx2 = Math.sin(oh), fz2 = Math.cos(oh); // its forward; its right is (-fz2, fx2)
            for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
              const pc = path.project(o.curP.x + fx2 * L * a - fz2 * W * b, o.curP.z + fz2 * L * a + fx2 * W * b, ai.ps);
              if (pc.d < mine && pc.s - ai.ps > 0.5) fwd = Math.min(fwd, pc.s - ai.ps);
            }
          }
        }
      }
      // gap from the nose for a long vehicle: its centre is half a body behind the point that must stop
      const gap = fwd - nose;
      if (gap <= 0.5 || gap > vision || gap >= blockD) continue;
      // Right of way. Always yield to a car we follow (same direction). A crossing or oncoming car that ALSO has us
      // in its cone is a mutual block: without a rule both wait forever and the queues behind them freeze (measured:
      // 11-13 of ~21 traffic cars stalled > 15 s after 90 s, all rooted in crossing/head-on pairs at junctions), so
      // only the lower-priority car of the pair yields early. The priority car still never drives INTO it: closer
      // than 10 m it brakes like for anything else (the old rule ignored the other car outright, and rammed it).
      const following = Math.cos(o.heading() - v.heading()) >= 0.5;
      if (!following && gap > 10 && onPathAhead(o, v) >= 0 && (v.prio ?? 0) < (o.prio ?? 0)) continue;
      blockD = gap; ai.blocker = o; ai.blockBy = o.role;
    }
    // people in the lane ahead (walking a crossing, or standing in the road): stop for them. Traffic used to brake
    // only for the founder, so it drove through people on crossings and launched them into the junction.
    for (const q of this.g.peds ? this.g.peds.list : []) {
      if (q.reacting || !q.group.visible) continue;
      const dx = q.cur.x - p.x, dz = q.cur.z - p.z;
      const reach = 16 + nose;
      if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
      const fwd = dx * fx + dz * fz, lat = Math.abs(dx * -fz + dz * fx);
      const gap = fwd - nose; // from the nose: a bus brakes while the person is still ahead of its centre
      if (gap > 0 && fwd < 14 + nose && lat < 1.9 + widthExtra(v) && gap < blockD) { blockD = gap; ai.blocker = null; ai.blockBy = 'ped'; }
    }
    // junction right of way: wait at the box edge for crossing/oncoming traffic to clear (see junction). Its stop
    // line already sits a half-body back for a long vehicle, and stopAt is how far the whole vehicle must still
    // travel, so it is already in the same nose-gap units as blockD.
    const stand = ai.long ? LONG.standoff : 7;
    const stopAt = this.junction(v, dt);
    if (stopAt < 1e8 && stopAt + stand < blockD) { blockD = Math.max(0, stopAt + stand); ai.blocker = null; ai.blockBy = 'junction'; }
    // a one-way dead end: stop at its end (recycled out of view)
    if (ai.deadEnd) { blockD = Math.min(blockD, stand + Math.max(0, ai.e.len - ai.s - 2 - nose)); ai.blockBy = 'deadend'; }
    const tram = this.g.tram;
    if (tram) {
      const dx = tram.curP.x - p.x, dz = tram.curP.z - p.z;
      const fwd = dx * fx + dz * fz, lat = Math.abs(dx * -fz + dz * fx);
      const gap = fwd - nose - 3;
      if (fwd > 0 && fwd < 26 + nose && lat < 2.3 + widthExtra(v) && gap < blockD) { blockD = Math.max(0, gap); ai.blocker = null; ai.blockBy = 'tram'; }
    }
    if (founderPos) {
      const dx = founderPos.x - p.x, dz = founderPos.z - p.z;
      const fwd = dx * fx + dz * fz, lat = Math.abs(dx * -fz + dz * fx);
      const gap = fwd - nose;
      if (gap > 0 && fwd < 14 + nose && lat < 2.0 + widthExtra(v) && gap < blockD) { blockD = gap; ai.blocker = null; ai.blockBy = 'founder'; }
    }
    // speed: what every bend in the next 50 m allows (2.6 m/s^2 sideways, braking at 3 m/s^2 to reach it), instead of
    // slowing only once the steering error was already large — mid-corner, too late: cars ran wide onto the pavement.
    // A long vehicle corners at 1.1 m/s^2 sideways and brakes at 2 m/s^2: ~3.6 m/s on a 12 m arc.
    let target = path.speedLimit(ai.ps, ai.long ? LONG.aLat : 2.6, ai.long ? LONG.aBrake : 3, 50, ai.cruise);
    if (blockD < 22 + nose) target = Math.min(target, Math.max(0, (blockD - stand) * 0.7));
    ai.tgt = target; // telemetry: the speed it's aiming for
    const dv = target - speed;
    // Stopped (or stopping) for something: settle and stay put on a holding brake. Hysteresis: once held, it moves
    // again only when the gap ahead has opened ~1.4 m (target > 1 m/s), so a queue inches up in steps instead of
    // twitching on every few centimetres the leader rolls.
    ai.holding = ai.holding ? target < 1 : target < 0.4 && speed < 1.5;
    if (ai.holding) {
      v.ctrl.throttle = 0;
      // gentle while still rolling (a hard bite at 1 m/s pitches the body and rocks it back), firm once at rest
      v.ctrl.brake = speed > 0.3 ? (ai.long ? 0.08 : 0.12) : (ai.long ? 0.22 : 0.3);
    } else if (ai.long) {
      // bus/fire: a long, heavy body pulls away softly (accelerate ~1.2 m/s^2) and brakes early at ~2 m/s^2 instead
      // of the car's short, hard bite that pitched the body and ran the tail wide
      const thr = dv > 0.2 ? clamp(dv / LONG.throttleGain, 0.1, LONG.throttleMax) : 0;
      v.ctrl.throttle = Math.min(thr, v.ctrl.throttle + LONG.throttleRamp * dt);
      v.ctrl.brake = dv < -0.5 ? clamp(-dv / LONG.brakeGain, 0.12, LONG.brakeMax) : 0;
    } else {
      // pulling away from rest (the leader cleared): throttle ramps in over ~0.4 s, no lurch into the gap
      const thr = dv > 0.3 ? clamp(dv / 4, 0.15, 0.7) : 0;
      v.ctrl.throttle = Math.min(thr, v.ctrl.throttle + 1.5 * dt);
      v.ctrl.brake = dv < -1 ? clamp(-dv / 5, 0.2, 1) : 0;
    }
    v.ctrl.hold = true; // traffic never reverses: the brake is a brake at any speed (see Vehicle.fixedUpdate)
    v.ctrl.drift = false;
    ai.blockT = speed < 0.3 && blockD > 22 + nose ? ai.blockT + dt : 0;
    // stall clock: time without progress for ANY reason (stuck leader, queued behind one, mutual block at a junction)
    ai.stallT = Math.abs(speed) < 0.3 ? (ai.stallT || 0) + dt : 0;
  }

  // recycle far cars (out of view) to the ring around the player
  async manage(dt, center) {
    this.timer -= dt;
    if (this.timer > 0 || this.spawning) return;
    this.timer = 0.5;
    const g = this.g;
    const traffic = g.vehicles.filter((v) => v.role === 'traffic');
    // Night density: the ring keeps roughly two thirds of its daytime cars (NIGHT_DENSITY). At day dens = 1,
    // so the old cap and thresholds are untouched; after dark, surplus cars are recycled only from out of view
    // (seen() below), the same rule that already governs distance recycling.
    const dens = 1 - NIGHT_DENSITY * this.night();
    const cap = Math.round((this.count + 6) * dens);
    let surplus = traffic.length - cap;
    for (const v of traffic) {
      const d = Math.hypot(v.curP.x - center.x, v.curP.z - center.z);
      const flipped = _upv.set(0, 1, 0).applyQuaternion(v.curQ).y < 0.3;
      // recycle when far, stuck on geometry for 8 s, stalled for any reason for 20 s, at a one-way dead end, or
      // flipped — only where the player can't see it vanish
      const stuck = v.ai && (v.ai.blockT > 8 || (v.ai.stallT || 0) > 20 || v.ai.deadEnd);
      const unseen = !this.seen(v.curP.x, v.curP.z);
      // a surplus night car goes once it is out of view and clear of the spawn area, so thinning never pops
      const surplusCull = dens < 1 && surplus > 0 && d > 35 && unseen;
      if ((d > TUNE.trafficRing || stuck || flipped || surplusCull) && unseen) {
        if (v.ai && v.ai.hold) this.holds.get(v.ai.hold.node)?.delete(v);
        v.dispose(g.scene);
        g.vehicles.splice(g.vehicles.indexOf(v), 1);
        if (surplusCull) surplus--;
      }
    }
    const n = g.vehicles.filter((v) => v.role === 'traffic').length;
    // keep the street in front of the camera moving: top up when fewer than 5 cars are ahead within 100 m
    const cam = g.camera, fx = -cam.matrixWorld.elements[8], fz = -cam.matrixWorld.elements[10];
    const ahead = traffic.filter((v) => { const dx = v.curP.x - center.x, dz = v.curP.z - center.z, d = Math.hypot(dx, dz); return d < 100 && (dx * fx + dz * fz) / (d || 1) > 0.6; }).length;
    if (ahead < Math.max(3, Math.round(5 * dens)) && n < cap) {
      this.spawning = true;
      try { await this.spawnAhead(center); } finally { this.spawning = false; }
      return;
    }
    if (n < Math.round(this.count * dens)) {
      this.spawning = true;
      this.flip = !this.flip;
      try {
        // every other respawn feeds the street in front of the camera (far, in haze) so the view stays lively
        if (this.flip) await this.spawnAhead(center); else await this.spawnOne(center, 60, TUNE.trafficRing - 20);
      } finally { this.spawning = false; }
    }
  }
}
