// The pedestrian unit: Rapier character controller, movement, reactions and collisions. Its body and
// per-frame pose belong to the PedView (render/pedView.js). The crowd that owns and streams these people
// is systems/peds.js.
import * as THREE from 'three';
import { phys, G, groups, ALL, groundY, rayToi } from '../core/physics.js';
import { PedView, crowdTint, lookOf } from '../render/pedView.js';
import { TEST_MODE } from '../core/config.js';
import { angDiff } from '../utils/math.js';
import { FootGraph } from '../world/footgraph.js';
import { pedRegionAt, pedRegionNear } from '../world/pednav.js';
import { kerbStepMove, kerbEdgeHold, kerbWatch, KERB_STATS_EMPTY } from './kerbstep.js';

// Steering: how fast a walker can turn toward a new heading (rad/s), and the time constant of a shove's decay (s).
export const TURN_RATE = 6, PUSH_TAU = 0.2;

/**
 * The pure movement core of Ped.fixedUpdate: from (ox, oz), turn p.yaw toward (tx, tz) at most TURN_RATE rad/s,
 * easing any sidestep offset in or out, then take one walking step along the new heading plus the shove (px, pz).
 * Mutates p.yaw / p.avoidOff / p.avoidT; returns the planar move and the (avoid-adjusted) heading it was taken along.
 * allowOff(x, z): false when a mesh walker would sidestep off the mesh (the offset eases back instead).
 * No THREE, Rapier or randomness, so the headless crowd test drives it directly.
 */
export function steer(p, ox, oz, tx, tz, px, pz, dt, allowOff = null) {
  let dx = tx - ox, dz = tz - oz, d = Math.hypot(dx, dz) || 1;
  // sidestep to pass someone ahead: aim off the path to that side, eased in and out
  const wantOff = p.avoidT > 0 ? p.avoidSide * (p.avoidMag || 0.8) : 0;
  p.avoidOff = (p.avoidOff || 0) + Math.max(-1.6 * dt, Math.min(1.6 * dt, wantOff - (p.avoidOff || 0)));
  if (p.avoidT > 0) p.avoidT -= dt;
  if (Math.abs(p.avoidOff) > 0.01) {
    const rx = -dz / d, rz = dx / d;
    // a mesh walker sidesteps only onto the mesh: aimed off it (into the road, at a wall), they ease back and pass
    // on the other side. Unchecked, a 2 m sidestep round a parked bike took people into the kerb lane.
    if (allowOff && !allowOff(tx + rx * p.avoidOff, tz + rz * p.avoidOff)) {
      p.avoidOff -= Math.sign(p.avoidOff) * Math.min(Math.abs(p.avoidOff), 3 * dt);
      if (p.avoidT > 0 && p.avoidSide * p.avoidOff >= 0) p.avoidSide = -p.avoidSide;
    }
    dx += rx * p.avoidOff; dz += rz * p.avoidOff; d = Math.hypot(dx, dz) || 1;
  }
  const want = Math.atan2(dx, dz);
  p.yaw += Math.max(-TURN_RATE * dt, Math.min(TURN_RATE * dt, angDiff(p.yaw, want)));
  const speed = p.speed * (p.avoidT > 0 ? 0.85 : 1);
  const x = Math.sin(p.yaw) * speed * dt + px, z = Math.cos(p.yaw) * speed * dt + pz;
  return { x, z, speed, dx, dz, d };
}

/**
 * The shove displacement for one fixed step, then decays the shove (a stumble step: most of it in the first 0.2 s).
 * Pure apart from p.push; used by Ped.fixedUpdate and the headless crowd test.
 */
export function decayPush(p, dt) {
  if (!p.push) return { x: 0, z: 0 };
  const x = p.push.x * dt, z = p.push.z * dt, k = Math.exp(-dt / PUSH_TAU);
  p.push.x *= k; p.push.z *= k;
  if (Math.hypot(p.push.x, p.push.z) < 0.05) p.push = null;
  return { x, z };
}

export const PED_TYPES = [
  'female-adult-01', 'female-adult-02', 'female-adult-04', 'female-adult-05', 'female-adult-06',
  'female-adult-08', 'female-adult-12', 'female-adult-13', 'female-adult-15', 'female-adult-17',
  'business-female-03', 'business-female-04', 'sports-female-02',
  'male-adult-02', 'male-adult-05', 'male-adult-09', 'male-adult-11', 'male-adult-12',
  'male-adult-13', 'male-adult-15', 'male-adult-16', 'male-adult-18', 'male-adult-20',
  'business-male-05', 'business-male-06', 'delivery-male-01', 'sports-male-03',
];
export const IDLES = { f: 'f-idle-neutral-02', m: 'm-idle-neutral-02' };
export const sexOf = (type) => (type.includes('female') ? 'f' : 'm');
// Loiterer body types: the old fixed idle list now only deals the loiterers' bodies (its sex prefix decides each
// body's sex). Their standing clips come from the neighbourhood decks in systems/pedMood.js.
export const LOITER_IDLES = ['m-cell-phone-talk-01', 'f-gestic-talk-neutral-01', 'f-idle-neutral-02', 'm-gestic-listen-neutral-01', 'f-gestic-talk-relaxed-01', 'm-idle-neutral-02'];

/**
 * Deals crowd bodies like a shuffled deck: every type once before any repeats, reshuffled each round, and never one
 * already in `avoid` (bodies standing nearby) when another is left, so neighbours don't share a face.
 */
export class TypeDeck {
  constructor(types) { this.types = types; this.deck = []; }
  next(avoid = new Set(), sex = null) {
    if (!this.deck.length) {
      this.deck = [...this.types];
      for (let i = this.deck.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [this.deck[i], this.deck[j]] = [this.deck[j], this.deck[i]]; }
    }
    let k = this.deck.findIndex((t) => !avoid.has(t) && (!sex || sexOf(t) === sex));
    if (k < 0) k = this.deck.findIndex((t) => !sex || sexOf(t) === sex);
    if (k < 0) { this.deck = []; return this.next(avoid, sex); }
    return this.deck.splice(k, 1)[0];
  }
}
// Capsule 1.8 m tall. Radius 0.3 matches the avatars' shoulders (it was 0.2: people visibly walked through each
// other and the founder while their capsules never touched).
export const RADIUS = 0.3, HALF = 0.6, OFF = 0.02;
// Past this many metres from the camera a crowd body (~100 px tall) is drawn with its decimated body and head
// (Avatar.setFar: 40 % of the triangles, same textures, skin weights and UVs).
export const PED_FAR_D = 22;

const _t = {};
// The crowd walks the NavMesh (false: everyone stays on the FootGraph, the pre-rollout behaviour, for comparison)
export const MESH_CROWD = true;
// regions a crowd path search may expand: in Node, no 20-80 m walk that exists needed more, and a capped search
// costs <= 2 ms where an uncapped one toward an unreachable goal took 42 ms
export const PLAN_CAP = 4000;
export const spotKey = (x, z) => (Math.floor(x / 20) + 5000) * 10000 + Math.floor(z / 20) + 5000;

/**
 * A mesh walk over corners `pts`: tail[i] is the path length from corner i to the end (for the no-progress test).
 * wander: a crowd walk (the next one follows); otherwise the walker stands at the end.
 */
export function makeNav(pts, wander, ms) {
  const tail = new Array(pts.length).fill(0);
  for (let i = pts.length - 2; i >= 0; i--) tail[i] = tail[i + 1] + Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
  const len = tail[0];
  return { pts, tail, i: 1, len, ms, wander, next: null, t: 0, walked: 0, stuckT: 0, win: 0, winRem: len, noProg: 0, sidesteps: 0, hit: 0, done: false, failed: false };
}
// the point `ahead` m along a mesh path from the walker's nearest point on its current leg (pts[i-1] -> pts[i])
function navCarrot(nav, x, z, ahead, out) {
  const P = nav.pts;
  let a = P[nav.i - 1], b = P[nav.i], k = nav.i;
  let sx = b.x - a.x, sz = b.z - a.z, L = Math.hypot(sx, sz) || 1e-6;
  let u = Math.max(0, Math.min(L, ((x - a.x) * sx + (z - a.z) * sz) / L)) + ahead;
  while (u > L && k < P.length - 1) {
    u -= L; a = P[k]; b = P[++k];
    sx = b.x - a.x; sz = b.z - a.z; L = Math.hypot(sx, sz) || 1e-6;
  }
  u = Math.min(u, L);
  out.x = a.x + (sx / L) * u; out.z = a.z + (sz / L) * u;
  return out;
}
// distance left along a walker's mesh path
export function navLeft(p) {
  const n = p.nav, w = n.pts[n.i];
  return Math.hypot(w.x - p.cur.x, w.z - p.cur.z) + n.tail[n.i];
}

// KERB telemetry (test mode, see kerbstep.js): kerb events since the last key ; dump
let kerbS = null;
export const kerbStats = () => (kerbS ||= KERB_STATS_EMPTY());

export class Ped {
  // The body, contact shadow and animation belong to the view. These read through for the crowd/harness, which
  // still inspect a person's rig (root visibility, bones, sole height); the simulation itself never styles them.
  get avatar() { return this.view.avatar; }
  get group() { return this.view.group; }

  static async create(scene, type, edge, s, dir) {
    const p = new Ped();
    p.type = type;
    p.sex = sexOf(type);
    p.tags = ['default']; // world/district.js tags, filled in by the crowd (systems/peds.js) for the person's spot
    const tint = crowdTint();
    p.look = lookOf(type, tint); // body + clothing colour: what a player reads as "someone else"
    p.view = await PedView.create(scene, type, { tint, idle: IDLES[p.sex], sex: p.sex });
    p.edge = edge; p.s = s; p.dir = dir; p.speed = 1.1 + Math.random() * 0.3; p.blockT = 0; p.yaw = 0; p.vy = 0;
    edge && p.place();
    return p;
  }
  place(at) {
    const pt = at || FootGraph.prototype.sample.call(null, this.edge, this.s, _t);
    const gy = groundY(pt.x, pt.z, 300) ?? 5;
    const R = phys.R;
    if (!this.body) {
      this.body = phys.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(pt.x, gy + HALF + RADIUS + OFF + 0.03, pt.z));
      // Not solid to car chassis: a kinematic capsule is infinite mass, so a car touching a person stopped dead.
      // Cars hitting people go through Peds.hitCheck (launch / dive) instead. People still avoid cars: their own
      // controller's query mask includes CAR.
      this.collider = phys.world.createCollider(R.ColliderDesc.capsule(HALF, RADIUS).setCollisionGroups(groups(G.PED, ALL & ~G.PED & ~G.CAR)), this.body);
      this.kcc = phys.world.createCharacterController(OFF);
      this.kcc.enableSnapToGround(0.4);
      this.kcc.enableAutostep(0.35, 0.2, false);
      this.kcc.setMaxSlopeClimbAngle(1.0);
      // as the founder's: with Rapier's default 30 deg slide angle, the capsule's rounded foot meeting a 0.16 m kerb
      // edge (a ~62 deg contact) slid back off it every step instead of stepping up, so people walking off a crossing
      // stood pressed against the kerb (measured: 37 s at 0.22 m/s against a 0.16 m kerb, never climbing it)
      this.kcc.setMinSlopeSlideAngle((60 * Math.PI) / 180);
    } else {
      this.body.setTranslation({ x: pt.x, y: gy + HALF + RADIUS + OFF + 0.03, z: pt.z }, true);
    }
    this.cur = new THREE.Vector3(pt.x, gy, pt.z); this.prev = this.cur.clone();
    this.vy = 0; this.blockT = 0; this.visY = undefined;
    if (this.kstep) { this.kstep = null; this.snapOff = false; this.kcc.enableSnapToGround(0.4); }
    // a teleport: any mesh path they were on starts somewhere else now (the crowd planner gives them a new one)
    this.nav = null; this.waitPlan = false;
  }
  // A bump from the founder: a push (m/s) that moves this person away and decays over ~0.4 s.
  shove(x, z) {
    this.push = this.push || { x: 0, z: 0 };
    this.pushFree = true; // a car nudge or a mission shove may move them off the mesh (see the border clamp)
    this.push.x += x; this.push.z += z;
    const l = Math.hypot(this.push.x, this.push.z);
    if (l > 4) { this.push.x *= 4 / l; this.push.z *= 4 / l; } // a hard shove, not a launch
  }

  /**
   * Bumped into by someone on foot: one stagger, not a slide. A single push of `strength` m/s along (dx, dz) that
   * dies away over ~0.2 s (one stumble step, strength x 0.2 m), the upper body leaning with the hit and springing back, then they stop for a
   * beat and look at whoever bumped them (from x, z) — sometimes with an annoyed gesture — and carry on.
   * quiet: a light brush between two pedestrians (no pause, no look). Ignored within 0.8 s of the last bump.
   * Returns whether the bump landed.
   */
  bump(dx, dz, strength, fromX, fromZ, quiet = false) {
    const now = performance.now() / 1000;
    if (this.reacting || now - (this.bumpAt || -9) < 0.8) return false;
    this.bumpAt = now;
    this.push = { x: dx * strength, z: dz * strength }; this.pushFree = false; // a stumble stays on the mesh
    // lean: the hit direction in body axes (forward = +pitch, the avatar's right = +roll)
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    this.lean = { t: 0, pitch: (dx * fx + dz * fz) * 0.22 * Math.min(1.6, strength), roll: (dx * -fz + dz * fx) * 0.22 * Math.min(1.6, strength) };
    if (quiet) return true;
    this.restYaw ??= this.yaw;
    this.lookAt = { x: fromX, z: fromZ };
    const annoyed = Math.random() < 0.45;
    this.pauseT = annoyed ? 1.7 : 0.7;
    if (annoyed) this.view.emote('annoyed', 1.5, this.tags);
    return true;
  }

  /**
   * A car about to pass through where they stand (Peds.hitCheck near-miss), so they get out of its way on their feet:
   * one quick sidestep of `dist` m along (dx, dz) with a small hop (0.12 m, visual), or, with dist 0, a flinch where
   * they stand. Either way they then stand for a beat facing the car (from x, z) with a nervous gesture. Nobody
   * leaves the ground: the airborne HitReaction is for people a car actually strikes.
   */
  dodge(dx, dz, dist, fromX, fromZ) {
    if (this.reacting) return false;
    this.dodges = (this.dodges || 0) + 1;
    // the push dies away with a 0.2 s time constant: total displacement = initial speed x 0.2
    if (dist > 0) { this.push = { x: (dx * dist) / 0.2, z: (dz * dist) / 0.2 }; this.pushFree = true; this.hop = { t: 0 }; this.recoverUntil = performance.now() / 1000 + 5; }
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw), bx = this.cur.x - fromX, bz = this.cur.z - fromZ, bl = Math.hypot(bx, bz) || 1;
    // lean away from the car (startled), springing back as after a bump
    this.lean = { t: 0, pitch: ((bx * fx + bz * fz) / bl) * 0.3, roll: ((bx * -fz + bz * fx) / bl) * 0.3 };
    this.restYaw ??= this.yaw;
    this.lookAt = { x: fromX, z: fromZ };
    this.pauseT = dist > 0 ? 1.9 : 1.5;
    this.view.emote('nervous', this.pauseT + 0.3, this.tags);
    return true;
  }

  // Cartoon hit reaction (see HitReaction): launched by a car, or diving clear of one.
  react(hr, yaw) {
    if (this.reacting) return;
    this.reacting = hr; this.yaw = yaw; this.push = null;
    this.reactions = (this.reactions || 0) + 1;
  }

  // Advances a running hit reaction; true while it owns this person's motion. net: for the building splat test.
  // Back on their feet: a recovery gesture (dusting off, shaking it out, rolling the head) while they stand a beat.
  stepReaction(dt, net) {
    const r = this.reacting;
    if (!r) return false;
    const t = this.body.translation();
    const pos = { x: t.x, y: t.y - HALF - RADIUS - OFF, z: t.z };
    this.yaw += r.step(dt, pos, (x, z, y) => groundY(x, z, y + 3, 40), (x, z) => net.insideBuilding(x, z, 0.2));
    this.body.setNextKinematicTranslation({ x: pos.x, y: pos.y + HALF + RADIUS + OFF, z: pos.z });
    this.prev.copy(this.cur); this.cur.set(pos.x, pos.y, pos.z);
    if (r.done) {
      this.reacting = null; this.vy = 0; this.rejoin = true;
      this.recoverUntil = performance.now() / 1000 + 10; // walking back from wherever they landed (crowd audit)
      this.gotUp = r.runover ? 'runover' : r.kind || 'shove';
      this.pauseT = r.runover ? 2.8 : 2.2; this.lookAt = null;
      this.view.emote(r.kind === 'car' ? 'recover' : 'annoyed', r.runover ? 2.8 : 2.2, this.tags);
    }
    // not walking, not grounded: the self-test's sole and stride monitors skip people mid-reaction
    this.grounded = false; this.planar = 0;
    return true;
  }

  fixedUpdate(dt, graph, filter, net, mesh) {
    if (this.stepReaction(dt, net)) return;
    // back on their feet after a hit: walk to the nearest sidewalk and carry on from there. They used to resume
    // their old path from wherever they landed (often 30-50 m away, in a junction), and a loiterer stood in the road
    // for good.
    if (this.rejoin) {
      this.rejoin = false;
      const n = graph.nearest(this.cur.x, this.cur.z);
      if (n) { this.edge = n.e; this.s = n.s; this.dir = Math.random() < 0.5 ? 1 : -1; this.loiter = false; }
      // a crowd walker's mesh path started where they were before the hit: the planner gives them a new one from
      // here (meanwhile, and if they are too far off the mesh, the walk graph takes them to the sidewalk)
      if (this.nav && this.nav.wander) this.nav = null;
      this.waitPlan = false;
    }
    const e = this.edge;
    // current shove displacement this step, then decay it
    const shove = decayPush(this, dt), px = shove.x, pz = shove.z;
    if (this.lean) { this.lean.t += dt; if (this.lean.t > 0.8) this.lean = null; }
    if (this.hop && (this.hop.t += dt) > 0.3) this.hop = null;
    // after a bump: stand for a beat, turned toward whoever did it (loiterers then turn back to what they were doing)
    let paused = false;
    if (this.pauseT > 0) {
      this.pauseT -= dt; paused = true;
      if (this.lookAt) this.yaw += Math.max(-5 * dt, Math.min(5 * dt, angDiff(this.yaw, Math.atan2(this.lookAt.x - this.cur.x, this.lookAt.z - this.cur.z))));
    } else if (this.loiter && this.restYaw !== undefined) {
      const d = angDiff(this.yaw, this.restYaw);
      this.yaw += Math.max(-2 * dt, Math.min(2 * dt, d));
      if (Math.abs(d) < 0.02) this.restYaw = undefined;
    }
    // waitPlan: at the end of a mesh walk with the next one not planned yet (the crowd planner does one search per
    // frame, most urgent first, so this is a frame or two): stand
    if (this.loiter || paused || this.waitPlan) {
      if (this.kstep) { this.kstep = null; this.vy = 0; this.snapOff = false; this.kcc.enableSnapToGround(0.4); } // stopped mid-step: back down under gravity
      const t = this.body.translation();
      this.vy = this.grounded ? -1 : this.vy - 9.81 * dt;
      this.kcc.computeColliderMovement(this.collider, { x: px, y: this.vy * dt, z: pz }, undefined, filter);
      const m = this.kcc.computedMovement(); this.grounded = this.kcc.computedGrounded();
      this.body.setNextKinematicTranslation({ x: t.x + m.x, y: t.y + m.y, z: t.z + m.z });
      this.prev.copy(this.cur); this.cur.set(t.x + m.x, t.y + m.y - HALF - RADIUS - OFF, t.z + m.z); this.planar = 0;
      if (this.hop) this.grounded = false; // feet off the ground for the hop: the self-test's sole check skips them
      return;
    }
    const t = this.body.translation();
    // A Yuka NavMesh walker heads for the next corner of its path instead of following the walk graph. A crowd
    // walker (nav.wander, Peds.planCrowd) carries straight on into the next path, planned before they arrive; a
    // one-off walker (Peds.navTo, test key .) stands still at the end. Without a path: the FootGraph.
    let nav = this.nav;
    let target;
    if (nav) {
      let w = nav.pts[nav.i];
      // next corner: within 0.6 m of this one, or past it (following the path 1.5 m ahead, they turn before it)
      const past = (k) => { const a = nav.pts[k - 1], b = nav.pts[k]; return (t.x - b.x) * (b.x - a.x) + (t.z - b.z) * (b.z - a.z) > 0; };
      while (nav.i < nav.pts.length - 1 && (Math.hypot(w.x - t.x, w.z - t.z) < 0.6 || past(nav.i))) w = nav.pts[++nav.i];
      nav.t += dt;
      if (nav.i === nav.pts.length - 1 && Math.hypot(w.x - t.x, w.z - t.z) < (nav.wander ? 0.8 : 0.5)) {
        nav.done = true; this.lastNav = nav;
        if (nav.wander && nav.next) {
          nav = this.nav = nav.next; w = nav.pts[nav.i];
        } else {
          this.nav = null; this.planar = 0; this.prev.copy(this.cur);
          if (nav.wander) this.waitPlan = true; else this.loiter = true;
          return;
        }
      }
      // The mesh knows streets, crossings and buildings, not street furniture or a terrain step over the 0.35 m a
      // person can step up. Progress is judged per 1 s window (distance left must drop 0.3 m), not against the best
      // ever: a walker knocked flying by a car (measured: thrown 16 m) is making progress again as soon as it walks
      // back. No progress for 2 s: sidestep round it (the same sidestep people use to pass each other), alternating
      // sides, each wider than the last (0.8, 1.4, 2.0 m). None for 4 s (a crowd walker): turn back the way they
      // came, on a new path planned away from here, as a walk-graph walker turns round. None for 12 s: give up and
      // rejoin the walk graph.
      const rem = Math.hypot(w.x - t.x, w.z - t.z) + nav.tail[nav.i];
      nav.win += dt;
      if (nav.win >= 1) {
        nav.noProg = rem > nav.winRem - 0.3 ? nav.noProg + nav.win : 0;
        nav.winRem = rem; nav.win = 0;
      }
      if (nav.noProg >= 2 && !(this.avoidT > 0)) { nav.side = -(nav.side || -1); this.avoidSide = nav.side; this.avoidMag = Math.min(2, 0.8 + 0.6 * nav.sidesteps); this.avoidT = 1.5; nav.sidesteps++; }
      if (nav.noProg >= 4 && nav.wander) nav.stale = true;
      if (nav.noProg >= 12) {
        nav.failed = true; this.nav = null; this.lastNav = nav; this.rejoin = true; this.giveUps = (this.giveUps || 0) + 1;
        this.meshAfter = performance.now() / 1000 + 4; // the walk graph for a few seconds before the next mesh path
        return;
      }
      // Aim 1.5 m ahead along the path from the nearest point of the current leg, as walk-graph walkers aim 1.2 m
      // along their line. Aimed at the corner itself (up to 40 m off), a sidestep's 0.8 m offset turned them by a
      // degree or two, so they never got round a post; and someone pushed off the path walked a straight line to
      // the corner, cutting across whatever was in between, instead of back onto the path.
      target = navCarrot(nav, t.x, t.z, 1.5, _t);
      // Street furniture and parked machines (the mesh doesn't know them): every 0.15 s rays 2 m ahead at the
      // centre and both shoulders, at knee height and just above the kerb (0.2 m: a scooter deck or a dock's base,
      // which the controller's 0.35 m autostep otherwise climbs onto); something there and not already stepping
      // aside: step to the clearer side.
      if ((this.probeT = (this.probeT || Math.random() * 0.15) - dt) <= 0) {
        this.probeT = 0.15;
        if (!(this.avoidT > 0.2)) {
          const hx = target.x - t.x, hz = target.z - t.z, hl = Math.hypot(hx, hz) || 1, fx = hx / hl, fz = hz / hl, rx = -fz, rz = fx;
          const cast = (o, len, h) => rayToi(t.x + rx * o, this.cur.y + h, t.z + rz * o, fx, 0, fz, len, G.PROP | G.STATIC | G.CAR, this.collider) >= 0;
          const ray = (o, len) => cast(o, len, 0.45) || cast(o, len, 0.2);
          const hc = ray(0, 2), hr = ray(0.32, 2), hl2 = ray(-0.32, 2);
          if (hc || hr || hl2) {
            // the side whose wider ray (1 m out) is clear; else away from the shoulder that hit
            const freeR = !ray(1.0, 2.2), freeL = !ray(-1.0, 2.2);
            this.avoidSide = freeR && !freeL ? 1 : freeL && !freeR ? -1 : hr && !hl2 ? -1 : hl2 && !hr ? 1 : (this.avoidSide || 1);
            this.avoidT = 0.9; this.avoidMag = 1.0; nav.dodgedProps = (nav.dodgedProps || 0) + 1;
          }
        }
      }
    } else target = graph.sample(e, this.s + this.dir * 1.2, _t);
    // steering and the walking step (pure: see steer). A mesh walker only sidesteps onto the mesh.
    const move = steer(this, t.x, t.z, target.x, target.z, px, pz, dt, nav && mesh ? (x, z) => pedRegionAt(mesh, x, z) : null);
    const sp = move.speed, dx = move.dx, dz = move.dz, d = move.d;
    let mx = move.x, mz = move.z;
    // Kerb step-up (kerbstep.js). Rapier's autostep doesn't climb at walking pace (an isolated Rapier test with the
    // game's kerb geometry: a capsule at 0.9-1.1 m/s never got up a 0.15 m kerb, at 3.6 m/s it always did). A kerb
    // seen ahead or pressed against: up to its top in one move, held there (gravity and snap-to-ground off) until
    // the body is over the slab, then set down on it.
    const step = kerbStepMove(this, t.x, t.z, mx, mz, dt, groundY);
    let vyMove;
    if (step) { vyMove = step.y; mx = step.mx; mz = step.mz; } else { this.vy = this.grounded ? -1 : this.vy - 9.81 * dt; vyMove = this.vy * dt; }
    if (!!this.kstep !== !!this.snapOff) { this.snapOff = !!this.kstep; this.snapOff ? this.kcc.disableSnapToGround() : this.kcc.enableSnapToGround(0.4); }
    this.kcc.computeColliderMovement(this.collider, { x: mx, y: vyMove, z: mz }, undefined, filter);
    const m = this.kcc.computedMovement();
    this.grounded = this.kcc.computedGrounded();
    // a near-vertical face touched this step (not the ground under the feet): the direction toward it, oriented
    // with the walk, for next step's kerb test
    this.kerbPress = null;
    for (let i = 0; i < this.kcc.numComputedCollisions(); i++) {
      const c = this.kcc.computedCollision(i);
      if (!c || !c.collider || Math.abs(c.normal1.y) >= 0.9) continue;
      let nx = c.normal1.x, nz = c.normal1.z; const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
      if (nx * mx + nz * mz < 0) { nx = -nx; nz = -nz; }
      this.kerbPress = { x: nx, z: nz };
    }
    // along a kerb's edge, not off it at a glancing angle (kerbstep.js): the capsule would ride the kerb corner
    if (!(this.push && this.pushFree)) kerbEdgeHold(this, t.x, t.z, m, groundY, this.groundUnder);
    // A mesh walker on the mesh never walks off it: a step that would leave it slides along the border (the regions
    // are axis-aligned rectangles, so along x or z) or is dropped. Steering alone let them out (the controller slid
    // people round kerbside furniture into the kerb lane), and so did the stumble of a bump (a crowd brushing past
    // at a crossing kerb put one walker 2-3 m into the road for 25 s). A car dodge, nudge or hit still moves them
    // anywhere (pushFree), and off the mesh (walking back onto it) steps are free.
    if (nav && mesh) {
      const here = (this.meshRegion = pedRegionNear(mesh, t.x, t.z, this.meshRegion));
      if (here && !(this.push && this.pushFree) && !pedRegionNear(mesh, t.x + m.x, t.z + m.z, here)) {
        if (pedRegionNear(mesh, t.x + m.x, t.z, here)) m.z = 0;
        else if (pedRegionNear(mesh, t.x, t.z + m.z, here)) m.x = 0;
        else { m.x = 0; m.z = 0; }
        this.clamps = (this.clamps || 0) + 1; // PEDNAV: steps held at the border
      }
    }
    this.body.setNextKinematicTranslation({ x: t.x + m.x, y: t.y + m.y, z: t.z + m.z });
    this.prev.copy(this.cur);
    this.cur.set(t.x + m.x, t.y + m.y - HALF - RADIUS - OFF, t.z + m.z);
    const walked = Math.hypot(m.x, m.z);
    if (TEST_MODE) kerbWatch(this, dt, groundY, kerbStats()); // KERB telemetry (key ;)
    // legs follow their own walking, not a stagger (a push sideways is a stumble, not steps)
    this.planar = Math.max(0, m.x * Math.sin(this.yaw) + m.z * Math.cos(this.yaw) - px * Math.sin(this.yaw) - pz * Math.cos(this.yaw)) / dt;
    if (nav) {
      // no walk-graph progress for a NavMesh walker; time spent stuck and what it is touching (collision-group
      // bits: STATIC 1, CAR 4, PROP 32, WALK 64) are kept for telemetry
      nav.walked += walked;
      nav.stuckT = walked < sp * dt * 0.25 ? nav.stuckT + dt : 0;
      nav.hit = 0;
      for (let i = 0; i < this.kcc.numComputedCollisions(); i++) { const c = this.kcc.computedCollision(i); if (c && c.collider) nav.hit |= c.collider.collisionGroups() >>> 16; }
      return;
    }
    // progress by distance actually walked along the path direction
    const along = (m.x * dx + m.z * dz) / d;
    this.s += this.dir * Math.max(0, along);
    if (walked < sp * dt * 0.25) this.blockT += dt; else this.blockT = 0;
    // blocked: turn round — except on a crossing, where the blocker is a car in the road: wait for it (up to 5 s)
    // instead of dithering back and forth in the middle of the junction
    if (this.blockT > (e.crossing ? 5 : 0.6)) { this.dir = -this.dir; this.blockT = 0; }
    // how long they've been well away from their path (knocked off it and can't get back): recycled out of view
    const on = graph.sample(e, this.s, _t);
    this.lostT = Math.hypot(on.x - this.cur.x, on.z - this.cur.z) > 3 ? (this.lostT || 0) + dt : 0;
    if (this.s > e.len || this.s < 0) {
      const node = this.s > e.len ? e.to : e.from;
      const opts = (graph.adj.get(node) || []).filter((x) => x !== e);
      if (opts.length) {
        const n = opts[Math.floor(Math.random() * opts.length)];
        this.edge = n; this.dir = n.from === node ? 1 : -1; this.s = this.dir > 0 ? 0 : n.len;
      } else { this.dir = -this.dir; this.s = Math.max(0, Math.min(e.len, this.s)); }
    }
  }
}

/** Clear the accumulated kerb-statistics samples. */
export function resetKerbStats() {
  kerbS = null;
}
