// Riding a parked bicycle or scooter: F walks up to it and gets on (as with a car door), W/S/A/D ride, F hops off.
// An arcade model on the founder's own character controller — no second vehicle physics: speed and heading are
// integrated here, the Rapier KCC moves the founder's capsule (walls, cars, street furniture and kerbs as on foot,
// swept, so nothing tunnels), and a ray the machine's half-length ahead stops its front wheel at whatever is there.
// Kerbs (0.05-0.35 m) are rolled up with the pedestrians' kerb step (kerbstep.js) on the same controller, and off by
// the controller's snap-to-ground.
// Street rules: full speed on the carriageway, walking pace on the sidewalk; traffic brakes for the rider as it does
// for anyone in its lane. A car striking the rider throws them off (the founder's hit reaction) and the machine falls.
import * as THREE from 'three';
import { settings, keyLabel } from '../core/settings.js';
import { rayToi, G, groundY } from '../core/physics.js';
import { HitReaction } from '../entities/hitreaction.js';
import { kerbStepMove, STEP } from '../sim/kerbstep.js';
import { camRelative } from '../utils/math.js';

// max/walkMax m/s (carriageway / sidewalk; Shift: sprintMax / walkBoost), accel/brake m/s^2, turnR: turn radius at
// walking pace (m), seat: how far the rider's feet sit above the ground (saddle / deck), back: rider offset behind
// the centre, crash: impact speed (m/s) that throws the rider off.
const RIDE_SPEC = {
  bike: { name: 'bike', max: 8.5, sprintMax: 11, walkMax: 3.2, walkBoost: 3.7, accel: 2.4, brake: 7, turnR: 2.2, seat: 0.15, back: -0.3, pose: 'm-sit-table-idle-neutral-01', hunch: 0.6, crash: 6.5 },
  escooter: { name: 'e-scooter', max: 7.2, sprintMax: 9.5, walkMax: 3.0, walkBoost: 3.5, accel: 2.8, brake: 6, turnR: 1.8, seat: 0.17, back: -0.12, pose: null, hunch: 0.32, crash: 6.0 },
  kick: { name: 'kick scooter', max: 4.8, sprintMax: 6.5, walkMax: 3.0, walkBoost: 3.5, accel: 1.6, brake: 5, turnR: 1.6, seat: 0.12, back: -0.02, pose: null, hunch: 0.8, crash: 9 },
};
const PROBE = G.STATIC | G.CAR | G.BOUNDARY | G.PROP;
const _desired = { x: 0, y: 0, z: 0 };
// Height of the ankle joint above the sole (m). The IK targets the ankle while the pedal contact is the top
// face of the plate: without this lift the toes end up buried in the pedal body.
const ANKLE_UP = 0.07;

// ---- the rider's arms hold the handlebars (temps for the little two-bone IK) ----
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3(), _v6 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _q4 = new THREE.Quaternion(), _q5 = new THREE.Quaternion(), _q6 = new THREE.Quaternion();

export class Ride {
  constructor(game, micro) {
    this.g = game; this.m = micro;
    this.item = null; this.approach = null;
    this.speed = 0; this.yaw = 0; this.steer = 0; this.lean = 0; this.onWalk = false;
    this.dockTarget = null; // the empty bike-share dock in reach (Ride.frame finds it)
    this.arm = null; this.armW = 0; // arm IK setup / blend-in weight
    this.leg = null; this.legW = 0; // leg IK setup / blend-in weight (bikes only)
    this.trip = { dist: 0, t: 0, vmax: 0, road: 0, walk: 0, sprint: 0, thr: 0, blocked: 0, stuck: 0, stuckBy: 0 }; // this trip so far (test-mode proof lines)
  }
  get spec() { return this.item ? RIDE_SPEC[this.item.kind] : null; }

  // nearest parked rideable machine to the founder: { item, d } or null
  nearest() { const f = this.g.founder.cur; return this.m.nearest(f.x, f.z); }

  // The interact candidate for a parked machine in reach, or null. The arbiter
  // (systems/interact.js) ranks it against mission verbs, vault crates and car doors.
  verb() {
    const n = this.nearest();
    if (!n) return null;
    return { kind: 'ride', dist: n.d, prompt: `<b>${keyLabel(settings.actionCode('interact'))}</b> Ride the ${RIDE_SPEC[n.item.kind].name}`, item: n.item };
  }

  start(item) { this.approach = { item, t: 0 }; }

  // Fixed step while walking up to the machine: a camera-relative move override, as PlayerControl.entering does.
  approachStep(dt) {
    const a = this.approach, f = this.g.founder, it = a.item;
    a.t += dt;
    const dx = it.x - f.cur.x, dz = it.z - f.cur.z, d = Math.hypot(dx, dz);
    // its collider stops the founder ~0.5 m short, so arriving is "close enough or out of time"
    if (d < 0.8 || a.t > 0.8) { this.approach = null; if (!it.ridden && d < 2.8) this.mount(it); return null; }
    f.yaw = Math.atan2(dx, dz);
    return camRelative(dx, dz, this.g.rig.yaw);
  }

  mount(it) {
    const g = this.g, f = g.founder;
    this.m.take(it);
    const gy = groundY(it.x, it.z, it.y + 2, 6) ?? it.y;
    f.teleport(it.x, gy, it.z, it.yaw); // the capsule takes the machine's spot (its collider is gone)
    f.kerbPress = null; f.kstep = null; f.rideT = 0; f.visY = undefined;
    this.item = it; this.yaw = it.yaw; this.speed = 0; this.steer = 0; this.lean = 0; this.armW = 0; this.legW = 0; this.dockTarget = null;
    this.trip = { dist: 0, t: 0, vmax: 0, road: 0, walk: 0, sprint: 0, thr: 0, blocked: 0, stuck: 0, stuckBy: 0 };
    f.ride = this;
    const sp = RIDE_SPEC[it.kind];
    if (sp.pose) f.avatar.playGesture(sp.pose);
    if (it.wasShare) g.events.emit('toast', 'UNLOCKED', '$3.49 + $0.39/min · billed to the burn rate');
    g.events.emit('rideStart', it);
  }

  // Off to whichever side has room (as exitCar); the machine stays parked where it stopped.
  dismount() {
    const g = this.g, f = g.founder, it = this.item;
    if (!it) return false;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw), rx = -fz, rz = fx;
    for (const side of [-1, 1]) {
      const px = f.cur.x + rx * side * 0.85, pz = f.cur.z + rz * side * 0.85;
      if (rayToi(f.cur.x, f.cur.y + 0.9, f.cur.z, rx * side, 0, rz * side, 1.2, PROBE, f.collider) >= 0) continue;
      const gy = groundY(px, pz, f.cur.y + 2, 4);
      if (gy === null) continue;
      this.release();
      f.teleport(px, gy, pz, this.yaw);
      this.m.park(it);
      g.events.emit('rideEnd', it);
      return true;
    }
    g.events.emit('toast', 'No room to get off');
    return false;
  }

  // F at an empty bike-share dock: the machine goes back into its jaw (posed as the stations place them), one
  // empty dock fills, and the founder steps off beside the station. Returns false when no dock is in reach (the
  // F verb falls through to a normal hop-off).
  tryDock() {
    const g = this.g, f = g.founder, it = this.item, d = this.dockTarget;
    if (!it || !d) return false;
    const yaw = d.yaw, fx = Math.sin(yaw), fz = Math.cos(yaw), rx = -fz, rz = fx;
    const mx = d.x - fx * 0.52, mz = d.z - fz * 0.52; // where the machine will stand
    // a clear spot to step off: either side of the docked machine, or back toward the street (the machine itself
    // has no collider until redock; the docks and the wall are what the ray is watching for)
    let off = null;
    for (const [ox, oz, len] of [[rx, rz, 1.3], [-rx, -rz, 1.3], [-fx, -fz, 1.2]]) {
      const px = mx + ox * (len - 0.2), pz = mz + oz * (len - 0.2);
      if (rayToi(mx, d.y + 0.9, mz, ox, 0, oz, len, PROBE, f.collider) >= 0) continue;
      const gy = groundY(px, pz, d.y + 2, 4);
      if (gy === null) continue;
      off = { px, pz, gy };
      break;
    }
    if (!off) { g.events.emit('toast', 'No room at the dock'); return false; }
    this.release();
    f.teleport(off.px, off.gy, off.pz, yaw);
    this.m.redock(it, d);
    g.events.emit('rideEnd', it);
    g.events.emit('rideDock', it, d);
    const bill = 3.49 + 0.39 * (this.trip.t / 60);
    g.events.emit('toast', 'DOCKED', `$${bill.toFixed(2)} billed to the burn rate`);
    return true;
  }

  // Thrown off (a car strike, or riding into something fast): the machine falls over where it is.
  bail() {
    const it = this.item;
    if (!it) return;
    this.release();
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    this.m.park(it, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(fx, 0, fz), Math.random() < 0.5 ? 1.45 : -1.45));
    this.g.events.emit('rideEnd', it);
  }

  release() {
    const f = this.g.founder;
    f.ride = null;
    // off mid-kerb-step: back to gravity and the walking snap-to-ground
    f.kstep = null; f.rideT = 0;
    if (this.snapOff) { this.snapOff = false; f.kcc.enableSnapToGround(0.45); }
    if (this.spec.pose) f.avatar.playGesture(null, false);
    f.vel.set(0, 0);
    this.item = null; this.speed = 0; this.lean = 0;
  }

  // Fixed step, from Founder.fixedUpdate while riding.
  step(dt, f) {
    const g = this.g, sp = RIDE_SPEC[this.item.kind];
    const ctl = g.mode !== 'talk';
    const thr = ctl && settings.actionDown('forward');
    const brk = ctl && settings.actionDown('back');
    const st = ctl ? (settings.actionDown('left') ? 1 : 0) - (settings.actionDown('right') ? 1 : 0) : 0;
    // Shift rides harder, as it sprints on foot (no stamina): a higher cap on the carriageway and a modestly
    // higher walking-pace cap on the sidewalk — the street rules themselves are unchanged
    const sprint = ctl && settings.actionDown('sprint');
    // street rules: the carriageway is for riding; on the sidewalk it's walking pace
    this.onWalk = g.net.rowClearance(f.cur.x, f.cur.z) > 0.25;
    const vmax = this.onWalk ? (sprint ? sp.walkBoost : sp.walkMax) : (sprint ? sp.sprintMax : sp.max);
    let v = this.speed;
    if (thr && v >= 0) v = Math.min(Math.max(v, vmax), v + sp.accel * dt);
    else if (brk) v = v > 0.05 ? Math.max(0, v - sp.brake * dt) : Math.max(-1.2, v - 2 * dt); // stopped: walk it back
    else { const drag = (0.3 + 0.012 * v * v) * dt; v = Math.abs(v) <= drag ? 0 : v - Math.sign(v) * drag; }
    if (v > vmax) v = Math.max(vmax, v - 3.5 * dt); // rolled up onto the sidewalk: ease down to walking pace
    // steering: tight at walking pace, wide at speed; at a standstill the rider shuffles it round
    const av = Math.abs(v);
    const rate = av < 0.4 ? 1.5 : Math.min(2.4, av / (sp.turnR + 0.06 * av * av));
    this.steer += (st - this.steer) * (1 - Math.exp(-10 * dt));
    this.yaw += this.steer * rate * dt * (v < -0.05 ? -1 : 1);
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw), dir = v >= 0 ? 1 : -1;
    // the machine's front (or rear) wheel: stop at whatever is there, or come off if it was hit hard
    const half = this.m.tpl[this.item.kind].size.z / 2;
    const toi = av > 0.01 ? rayToi(f.cur.x, f.cur.y + 0.45, f.cur.z, fx * dir, 0, fz * dir, half + av * dt + 0.05, PROBE, f.collider) : -1;
    if (toi >= 0 && toi < half + av * dt) {
      if (av > sp.crash) return this.crash(f, fx * dir, fz * dir, av);
      v = 0;
      this.trip.blocked += dt;
    }
    if (thr) this.trip.thr += dt;
    // Kerbs: the walkers' step-up (kerbstep.js) on this same controller. A 0.05-0.35 m abrupt rise seen ahead (or
    // a kerb face pressed against) lifts the capsule to the kerb top in one move and holds it there, gravity and
    // snap-to-ground off, while the ride carries it over the edge; it is set down on the slab once its centre is
    // over it. Without it the capsule's round foot met the kerb corner 0.26 m short of the face, and the head-on
    // rule below stopped the rider dead there or, above the crash speed, threw them off.
    const wasStep = !!f.kstep;
    // (rolling off a kerb at a shallow angle the capsule rides its corner for a moment: that is the way down, not a
    // kerb to step back up onto)
    const ks = kerbStepMove(f, f.cur.x, f.cur.z, fx * v * dt, fz * v * dt, dt, groundY, -0.05);
    if (!!f.kstep !== !!this.snapOff) { this.snapOff = !!f.kstep; this.snapOff ? f.kcc.disableSnapToGround() : f.kcc.enableSnapToGround(0.45); }
    // the bump of rolling up a kerb costs speed: onto the slab at no more than a brisk walking pace (the sidewalk
    // rule then eases it to walking pace)
    if (f.kstep && !wasStep) v = Math.sign(v) * Math.min(Math.abs(v), sp.walkBoost + 1);
    this.speed = v;
    if (ks) { _desired.x = ks.mx; _desired.y = ks.y; _desired.z = ks.mz; }
    else { f.vy = f.grounded ? -1 : f.vy - 9.81 * dt; _desired.x = fx * v * dt; _desired.y = f.vy * dt; _desired.z = fz * v * dt; }
    const m = f.moveBy(_desired, dt);
    // brushing a wall or car at an angle: the controller slides along it; keep only the speed actually made good
    const want = av * dt;
    if (want > 1e-4) {
      const made = (m.x * fx + m.z * fz) * dir;
      // pressed on nothing but a kerb face low enough to step (WALK: kerb faces and slab edges): not a crash and not
      // a dead stop; next step's kerb test (felt) lifts the capsule onto it
      if (made < want * 0.5 && f.kerbPress && !(f.faceGroups & ~G.WALK) && this.kerbClimbable(f)) this.speed *= 0.9;
      else if (made < want * 0.5 && av > sp.crash) return this.crash(f, fx * dir, fz * dir, av);
      // head-on (most of the step lost): down to what was made; a glancing slide along a kerb or wall only scrubs
      // Only above a crawl: pulling away from a standstill the first steps ask the controller for under a millimetre,
      // which it returns as no movement at all against the ground, and cutting speed to "made" then held the
      // rider at 0 for the whole ride (measured: throttle 4.4 s, 0.0 m, the only contact the road below).
      else if (made < want * 0.5 && av > 0.3) { this.speed = dir * Math.max(0, made / dt); this.trip.stuck += dt; this.trip.stuckBy |= f.hitGroups; }
      else if (made < want * 0.9) this.speed *= 0.985;
    }
    const tr = this.trip;
    tr.dist += Math.hypot(m.x, m.z); tr.t += dt; tr.vmax = Math.max(tr.vmax, Math.abs(this.speed));
    if (sprint && thr) tr.sprint += dt;
    if (this.onWalk) tr.walk += dt; else tr.road += dt;
    f.yaw = this.yaw;
    f.vel.set(fx * this.speed, fz * this.speed); // people part for the rider as for someone walking (Peds.crowd)
  }

  // the kerb face the capsule pressed this step (Founder.moveBy's kerbPress) has a top a step can reach
  kerbClimbable(f) {
    const k = f.kerbPress, a = groundY(f.cur.x + k.x * 0.5, f.cur.z + k.z * 0.5, f.cur.y + 1, 2);
    return a !== null && a - f.cur.y > STEP.min && a - f.cur.y <= STEP.max;
  }

  crash(f, fx, fz, sp) {
    this.speed = 0;
    this.bail();
    // bounced back off whatever it was, a short tumble (the shared cartoon flight)
    f.react(new HitReaction({ vx: -fx * sp * 0.35, vy: 3.0, vz: -fz * sp * 0.35 }, 6, 0.6), Math.atan2(fx, fz));
    this.g.events.emit('rideCrash', sp);
  }

  // Per frame: the prompts only a rider sees (nothing else competes for the key while riding),
  // the ridden machine following the (interpolated) rider, its wheels/pedals turning with
  // travel, the rider's arms on the handlebars, and the lean into turns.
  frame() {
    const g = this.g, f = g.founder, hud = g.hud;
    if (this.item && (f.reacting || !f.enabled)) { this.bail(); return; } // struck off it, or put in a car by a test key
    if (this.item) {
      // bike-share docks take bicycles (scooters are dockless: their prompt stays "Hop off")
      this.dockTarget = this.item.kind === 'bike' ? this.m.nearestDock(f.cur.x, f.cur.z) : null;
      const key = `<b>${keyLabel(settings.actionCode('interact'))}</b>`;
      if (this.dockTarget) hud.prompt(`${key} Return the ${this.spec.name} to the dock`);
      else hud.prompt(`${key} Hop off${this.onWalk ? ' · sidewalk: walking pace' : ''}`);
      return;
    }
    this.dockTarget = null;
  }

  render(dt) {
    if (!this.item) return;
    const f = this.g.founder, av = Math.abs(this.speed);
    const want = -this.steer * Math.min(1, av / 6) * 0.32; // lean into the turn
    this.lean += (want - this.lean) * (1 - Math.exp(-6 * dt));
    const p = f.group.position;
    this.m.moveRidden(this.item, p.x, p.y, p.z, f.yaw, this.lean);
    this.m.spinRidden(this.item, this.speed, dt);
    this.poseArms(f, dt);
    this.poseLegs(f, dt);
  }

  // ---- the rider's arms hold the handlebars: two-bone IK from each shoulder to the grip the bake captured,
  // applied after the mixer's own write each frame (Founder.render runs just before this). Blends in over ~0.25 s
  // at mount; letting go (hop off, crash) simply stops overriding the mixer. ----
  armSetup(av) {
    const L = av.bones.Bip01_L_UpperArm, LF = av.bones.Bip01_L_Forearm, LH = av.bones.Bip01_L_Hand;
    // segment lengths in world metres (the skeleton sits under a scaled root, so local offsets are not metres;
    // bones never translate, so these are fixed)
    const wp = (b) => b.getWorldPosition(new THREE.Vector3());
    this.arm = {
      lU: wp(L).distanceTo(wp(LF)), lF: wp(LF).distanceTo(wp(LH)),
      dU: LF.position.clone().normalize(), // the bone's own direction (to its child), in its local space
      dF: LH.position.clone().normalize(),
      up: [L, av.bones.Bip01_R_UpperArm], fo: [LF, av.bones.Bip01_R_Forearm], hand: [LH, av.bones.Bip01_R_Hand],
      spine: [av.bones.Bip01_Spine, av.bones.Bip01_Spine1, av.bones.Bip01_Spine2],
    };
  }

  poseArms(f, dt) {
    const grips = this.m.rigGrips(this.item);
    if (!grips) return;
    if (!this.arm) this.armSetup(f.avatar);
    this.armW = Math.min(1, this.armW + dt * 4);
    const a = this.arm, w = this.armW;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    // lean the torso over the bars first (the clips stand or sit upright): the three spine bones each pitch a
    // third of the hunch forward, so the bend comes from the hips up
    const h = this.spec.hunch / a.spine.length;
    _v4.set(fx * Math.sin(h), Math.cos(h), fz * Math.sin(h));
    _q2.setFromUnitVectors(_v3.set(0, 1, 0), _v4); // one third of the lean, in world space
    for (const sb of a.spine) {
      sb.parent.getWorldQuaternion(_q3);
      _q1.copy(_q2).multiply(_q5.copy(_q3).multiply(sb.quaternion));
      sb.quaternion.slerp(_q4.copy(_q3).invert().multiply(_q1), w);
    }
    for (let i = 0; i < 2; i++) { // i = 0 the founder's left (+x of the machine), 1 the right
      const s = i === 0 ? 1 : -1;
      const upper = a.up[i], fore = a.fo[i];
      _v1.copy(grips[i]).sub(upper.getWorldPosition(_v5)); // shoulder -> grip
      let d = _v1.length();
      const reach = (a.lU + a.lF) * 0.99;
      if (w >= 1 && this.trip.t > 1 && d - reach > (this.trip.short || 0)) { // > 0: the grip is out of reach (and by which way, rider frame)
        this.trip.short = d - reach;
        this.trip.shortV = [_v1.x * fx + _v1.z * fz, _v1.y, s * (_v1.x * fz - _v1.z * fx)].map((v) => +v.toFixed(2)); // fwd, up, out
      }
      if (d > reach) { _v1.multiplyScalar(reach / d); d = reach; }
      if (d < 0.05) continue;
      _v2.copy(_v1).multiplyScalar(1 / d); // u: shoulder -> grip, unit
      // the elbow bends outboard and a little down (outboard = the founder's left/right at the riding yaw)
      _v3.set(s * fz * 0.55 + fx * 0.1, -0.8, -s * fx * 0.55 + fz * 0.1).normalize();
      _v4.crossVectors(_v2, _v3);
      if (_v4.lengthSq() < 1e-6) _v4.set(1, 0, 0); else _v4.normalize();
      const c1 = Math.min(1, Math.max(-1, (a.lU * a.lU + d * d - a.lF * a.lF) / (2 * a.lU * d)));
      _v2.applyAxisAngle(_v4, Math.acos(c1)); // now shoulder -> elbow, unit
      _v6.copy(grips[i]).sub(_v5.addScaledVector(_v2, a.lU)).normalize(); // elbow -> grip, unit
      // Each bone: the smallest turn that swings its current (animated) direction onto the new one, on top of its
      // animated world rotation, so the arm keeps its natural twist; then back into bone-local space.
      upper.parent.getWorldQuaternion(_q3); // the clavicle: untouched by us
      _q5.copy(_q3).multiply(upper.quaternion); // the upper arm's animated world rotation
      _q1.setFromUnitVectors(_v3.copy(a.dU).applyQuaternion(_q5), _v2).multiply(_q5);
      upper.quaternion.slerp(_q4.copy(_q3).invert().multiply(_q1), w);
      _q5.copy(_q3).multiply(upper.quaternion); // the upper arm's world rotation as blended
      _q6.copy(_q5).multiply(fore.quaternion); // the forearm's world rotation under it
      _q2.setFromUnitVectors(_v3.copy(a.dF).applyQuaternion(_q6), _v6).multiply(_q6);
      fore.quaternion.slerp(_q6.copy(_q5).invert().multiply(_q2), w);
      // proof: how far the wrist ended up from its grip once fully blended (worst over the trip, metres)
      if (w >= 1 && this.trip.t > 1) this.trip.grip = Math.max(this.trip.grip || 0, a.hand[i].getWorldPosition(_v3).distanceTo(grips[i]));
    }
  }

  // ---- the rider's feet follow the pedals: two-bone IK from each hip to the pedal top the crank draws this
  // frame (hip -> knee -> ankle), then the foot is levelled onto the plate. Same contract as poseArms: it runs
  // after the mixer write, blends in over ~0.25 s at mount, and hop-off/crash simply stops overriding. Only the
  // bike has a crank; scooters keep their standing clips. ----
  legSetup(av) {
    const T = av.bones.Bip01_L_Thigh, C = av.bones.Bip01_L_Calf, F = av.bones.Bip01_L_Foot, Toe = av.bones.Bip01_L_Toe0;
    // segment lengths in world metres (the skeleton sits under a scaled root, so local offsets are not metres;
    // bones never translate, so these are fixed)
    const wp = (b) => b.getWorldPosition(new THREE.Vector3());
    this.leg = {
      lT: wp(T).distanceTo(wp(C)), lC: wp(C).distanceTo(wp(F)),
      dT: C.position.clone().normalize(), // the bone's own direction (to its child), in its local space
      dC: F.position.clone().normalize(),
      dF: Toe.position.clone().normalize(),
      th: [T, av.bones.Bip01_R_Thigh], ca: [C, av.bones.Bip01_R_Calf], fo: [F, av.bones.Bip01_R_Foot],
    };
  }

  poseLegs(f, dt) {
    if (this.item.kind !== 'bike') return;
    // pedal tops from the rig, after spinRidden has advanced the crank, so the feet ride the drawn pedals
    const pedals = this.m.rigPedals(this.item);
    if (!pedals) return;
    if (!this.leg) this.legSetup(f.avatar);
    this.legW = Math.min(1, this.legW + dt * 4);
    const a = this.leg, w = this.legW;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw), rx = -fz, rz = fx;
    for (let i = 0; i < 2; i++) { // i = 0 the founder's left (+x of the machine), 1 the right
      const s = i === 0 ? 1 : -1;
      const th = a.th[i], ca = a.ca[i], fo = a.fo[i];
      th.getWorldPosition(_v5); // hip (the thigh's own rotation does not move it)
      // ankle target: the sole rests on the plate, so the joint sits a foot-height above the pedal top
      _v1.copy(pedals[i]).sub(_v5); _v1.y += ANKLE_UP;
      let d = _v1.length();
      const reach = (a.lT + a.lC) * 0.995;
      if (d > reach) { _v1.multiplyScalar(reach / d); d = reach; }
      if (d < 0.05) continue;
      _v2.copy(_v1).multiplyScalar(1 / d); // hip -> ankle, unit
      // the knee tracks forward over the pedal and a touch outboard; it must never splay sideways
      _v3.set(fx - s * rx * 0.18, 0.12, fz - s * rz * 0.18).normalize();
      _v4.crossVectors(_v2, _v3);
      if (_v4.lengthSq() < 1e-6) _v4.set(1, 0, 0); else _v4.normalize();
      const c1 = Math.min(1, Math.max(-1, (a.lT * a.lT + d * d - a.lC * a.lC) / (2 * a.lT * d)));
      _v6.copy(_v2).applyAxisAngle(_v4, Math.acos(c1)); // hip -> knee, unit
      _v3.copy(_v5).addScaledVector(_v6, a.lT); // knee
      _v5.add(_v1); // ankle target (hip + hip -> ankle)
      _v2.copy(_v5).sub(_v3).normalize(); // knee -> ankle, unit
      // Each bone: the smallest turn from its animated direction onto the IK one, on top of its animated world
      // rotation (keeps the natural twist), then back into bone-local space - as poseArms does for the arms.
      th.parent.getWorldQuaternion(_q3); // the pelvis: untouched by us
      _q5.copy(_q3).multiply(th.quaternion); // the thigh's animated world rotation
      _q1.setFromUnitVectors(_v4.copy(a.dT).applyQuaternion(_q5), _v6).multiply(_q5);
      th.quaternion.slerp(_q4.copy(_q3).invert().multiply(_q1), w);
      _q5.copy(_q3).multiply(th.quaternion); // the thigh's world rotation as blended
      _q6.copy(_q5).multiply(ca.quaternion); // the calf's world rotation under it
      _q2.setFromUnitVectors(_v4.copy(a.dC).applyQuaternion(_q6), _v2).multiply(_q6);
      ca.quaternion.slerp(_q4.copy(_q5).invert().multiply(_q2), w);
      // level the foot: swing the toe direction onto the bike's forward on top of the blended calf, so the sole
      // lies on the (level) plate instead of pointing wherever the calf left it
      _q6.copy(_q5).multiply(ca.quaternion); // the calf's world rotation as blended
      _q1.copy(_q6).multiply(fo.quaternion); // the foot's animated world rotation
      _v4.copy(a.dF).applyQuaternion(_q1);
      _q2.setFromUnitVectors(_v4, _v3.set(fx, -0.05, fz).normalize()).multiply(_q1);
      fo.quaternion.slerp(_q4.copy(_q6).invert().multiply(_q2), w);
      // proof: how far the ankle ended up from its pedal target once fully blended (worst over the trip, metres)
      if (w >= 1 && this.trip.t > 1) this.trip.pedal = Math.max(this.trip.pedal || 0, fo.getWorldPosition(_v3).distanceTo(_v5));
    }
  }
}
