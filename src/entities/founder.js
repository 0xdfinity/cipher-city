// The founder: Rapier kinematic character controller + Rocketbox avatar.
import * as THREE from 'three';
import { phys, G, groups, ALL, groundY, rayToi } from '../core/physics.js';
import { HitReaction } from './hitreaction.js';
import { TUNE, PAL } from '../core/config.js';
import { moveVector } from '../core/input.js';
import { settings } from '../core/settings.js';
import { Avatar } from './avatar.js';
import { angDiff } from '../utils/math.js';
import { makeContactShadow } from './shadowblob.js';

const RADIUS = 0.3, HALF = 0.6, OFFSET = 0.02;
const _mv = { x: 0, y: 0 };
// On-foot jump (Space; in a car Space stays the handbrake, systems/player.js). Real gravity, no float: a held press
// leaves the ground at 3.76 m/s (0.72 m ballistic; the controller's skin and first step take ~9 cm, so the feet
// measure ~0.63 m); letting go while still rising faster than 2.62 m/s cuts to it, so a tap measures ~0.38 m.
// Coyote time after walking off an edge and a short buffer for a press just before landing.
const JUMP_V = Math.sqrt(2 * 9.81 * 0.72), TAP_V = Math.sqrt(2 * 9.81 * 0.35);
const COYOTE = 0.11, BUFFER = 0.1;
const AIR_CTRL = 0.5; // share of ground acceleration in the air; with no input the take-off speed is kept
// Mantle: airborne and pushing into a static face (planter, low wall, bench, pallet) whose top is 0.2-1.2 m above the
// feet, pull up onto it in 0.15 s. Never onto a car: a kinematic capsule riding a moving car's hood glitches and reads
// as a teleport, so cars are neither a face to mantle from nor a top to land on. Every step of the pull-up is a
// character-controller move (the same call and filter as walking); if it can't reach the top it lets go and falls.
const MANTLE_UP = 1.2, MANTLE_T = 0.15, MANTLE_IN = 0.7;
const MANTLE_CROWN = 0.12; // a top this much higher within the capsule's footprint is the same surface (a crowned cap)
const MANTLE_CATCH = 0.1; // after MANTLE_T, time allowed to close the last few cm (a slide along the lip) before giving up
const MANTLE_MASK = G.STATIC | G.WALK | G.PROP;
const _capRot = { x: 0, y: 0, z: 0, w: 1 };

export class Founder {
  static async create(scene, x, y, z, yaw) {
    const f = new Founder();
    f.avatar = await Avatar.create('male-adult-06', { tint: { from: 0.0, width: 0.06, to: PAL.founder, sat: 0.78, gain: 1.15 } });
    await f.avatar.setIdle('m-idle-neutral-01');
    f.group = new THREE.Group();
    f.group.add(f.avatar.root);
    f.group.add(makeContactShadow(0.9, 0.9));
    scene.add(f.group);
    const R = phys.R;
    f.body = phys.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y + HALF + RADIUS + OFFSET + 0.05, z));
    // Not solid to car chassis: a kinematic capsule is infinite mass, so a car touching the founder stopped dead
    // against them and kept pressing them along. A car striking the founder goes through Peds.hitCheck -> knock /
    // react instead. The founder still can't walk through cars: the controller's query filter includes CAR.
    f.collider = phys.world.createCollider(R.ColliderDesc.capsule(HALF, RADIUS).setCollisionGroups(groups(G.PLAYER, ALL & ~G.CAR)), f.body);
    f.kcc = phys.world.createCharacterController(OFFSET);
    f.kcc.enableSnapToGround(0.45);
    f.kcc.enableAutostep(0.4, 0.2, true);
    f.kcc.setMaxSlopeClimbAngle((55 * Math.PI) / 180);
    f.kcc.setMinSlopeSlideAngle((60 * Math.PI) / 180);
    f.kcc.setApplyImpulsesToDynamicBodies(false);
    f.kcc.setCharacterMass(70);
    f.yaw = yaw; f.vel = new THREE.Vector2(); f.vy = 0; f.speed = 0;
    f.prev = new THREE.Vector3(x, y, z); f.cur = new THREE.Vector3(x, y, z);
    f.walkMode = false; f.enabled = true;
    // WALK = raised sidewalk tops. People (PED) are not in it: a person's capsule is kinematic (immovable), so as a solid the founder ground to a halt against them
    // (measured: ~0.4 s at under 1 m/s per person). Contact is Peds.crowd instead — it fires just before shoulders
    // meet, the person stumbles a step aside and the founder shoulder-brushes past, losing a little pace.
    f.filter = groups(ALL, G.STATIC | G.WALK | G.BOUNDARY | G.CAR | G.PROP);
    f.grounded = true;
    // jump state: buffered press time left, time since last grounded, rising from a jump, a mantle in progress
    f.jumpBuf = 0; f.airT = 0; f.jumping = false; f.mantle = null; f.mantleSpent = false; f.mantleResult = null; f.spaceWas = false; f.takeoffSpd = 0; f.takeoffY = y;
    f.jumpLock = false; // set each frame by core/loop.js: not on foot, entering a car, talking, intro
    f.events = null; // game.events, for the landing thud / camera settle (systems/feedback.js)
    return f;
  }

  // camera-relative world direction for a stick vector (x = right, y = forward)
  static moveDir(mv, camYaw) {
    const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
    const rx = -fz, rz = fx; // screen-right
    return { dx: fx * mv.y + rx * mv.x, dz: fz * mv.y + rz * mv.x };
  }

  get isPlayer() { return true; }

  // Struck by a car fast (Peds.hitCheck, >= 4 m/s): the same cartoon flight as everyone else, a bit shorter so the
  // player is back on their feet in ~2 s. Controls are off until they're up.
  react(hr, yaw) {
    if (this.reacting) return;
    hr.vx *= 0.6; hr.vz *= 0.6; hr.vy *= 0.7; hr.downT = 0.7;
    this.reacting = hr; this.yaw = yaw; this.vel.set(0, 0);
  }

  // Touched by a slow car (< 4 m/s): knocked out of its path — a stumble sideways, or a fall over at walking
  // pace and up — never pushed along in front of the bumper. lv: car velocity; (fx, fz): its heading; lat: our
  // offset from its centreline along (-fz, fx), so the push goes out the side we're already on.
  knock(lv, lat, fx, fz, sp) {
    if (this.reacting) return;
    const side = lat >= 0 ? 1 : -1, sx = -fz * side, sz = fx * side;
    if (sp < 1.5) { this.vel.set(sx * 3, sz * 3); return; } // creeping car: step aside
    this.reacting = new HitReaction({ vx: sx * 3.2 + lv.x * 0.5, vy: 2.6, vz: sz * 3.2 + lv.z * 0.5 }, 6, 0.6);
    this.yaw = Math.atan2(-lv.x, -lv.z); this.vel.set(0, 0);
  }

  // camYaw: camera heading; dt fixed step
  fixedUpdate(dt, camYaw, moveOverride) {
    // Space edge, tracked even while disabled so a key held from the car seat doesn't fire a jump on exit
    const space = settings.actionDown('jump'), press = space && !this.spaceWas;
    this.spaceWas = space;
    if (!this.enabled) return;
    if (this.reacting) {
      const r = this.reacting, t = this.body.translation();
      const pos = { x: t.x, y: t.y - HALF - RADIUS - OFFSET, z: t.z };
      const net = Founder.net;
      this.yaw += r.step(dt, pos, (x, z, y) => groundY(x, z, y + 3, 40), (x, z) => !!net && net.insideBuilding(x, z, 0.2));
      this.body.setNextKinematicTranslation({ x: pos.x, y: pos.y + HALF + RADIUS + OFFSET, z: pos.z });
      this.prev.copy(this.cur); this.cur.set(pos.x, pos.y, pos.z);
      this.speed = 0; this.vy = 0; this.grounded = r.done;
      if (r.done) this.reacting = null;
      return;
    }
    if (this.ride) { this.ride.step(dt, this); return; } // on a bike/scooter: systems/ride.js steers the capsule
    if (this.mantle) { this.stepMantle(dt); return; }
    const mv = moveOverride || moveVector(_mv);
    const sprint = settings.actionDown('sprint');
    const air = !this.grounded;
    // in the air the top speed is at least the take-off speed: a sprint jump carries its pace across the gap
    const max = Math.max(this.walkMode ? TUNE.walkSpeed : sprint ? TUNE.sprintSpeed : TUNE.runSpeed, air ? this.takeoffSpd : 0);
    // camera-relative direction: forward = (sin yaw, cos yaw); right = (-cos yaw, sin yaw)... in three: camera looks along -Z local
    const { dx, dz } = Founder.moveDir(mv, camYaw);
    const l = Math.hypot(dx, dz);
    const tx = l > 0 ? (dx / l) * max * Math.min(1, l) : 0, tz = l > 0 ? (dz / l) * max * Math.min(1, l) : 0;
    const accel = (l > 0 ? max / TUNE.accelTime : max / TUNE.stopTime) * (air ? AIR_CTRL : 1);
    const ddx = tx - this.vel.x, ddz = tz - this.vel.y;
    const dl = Math.hypot(ddx, ddz), step = accel * dt;
    if (air && l === 0) { /* no input in the air: momentum is kept, nothing brakes a jump */ }
    else if (dl <= step) this.vel.set(tx, tz); else { this.vel.x += (ddx / dl) * step; this.vel.y += (ddz / dl) * step; }
    if (l > 0.01) {
      const want = Math.atan2(dx, dz);
      const d = angDiff(this.yaw, want);
      const mx = TUNE.turnRate * dt;
      this.yaw += Math.max(-mx, Math.min(mx, d));
    }
    // jump: a fresh press (or one buffered just before landing) while grounded or within coyote time of leaving it
    this.jumpBuf = press && !this.jumpLock ? BUFFER : Math.max(0, this.jumpBuf - dt);
    this.airT = this.grounded ? 0 : this.airT + dt;
    if (this.jumpBuf > 0 && !this.jumpLock && !this.jumping && this.airT < COYOTE) {
      this.vy = JUMP_V; this.jumping = true; this.jumpBuf = 0; this.grounded = false;
      this.takeoffSpd = Math.hypot(this.vel.x, this.vel.y); this.takeoffY = this.cur.y;
    } else if (this.jumping && this.vy > TAP_V && !space) this.vy = TAP_V; // released early: short hop
    const fallV = this.vy;
    this.vy = this.grounded ? -1 : this.vy - 9.81 * dt;
    const desired = { x: this.vel.x * dt, y: this.vy * dt, z: this.vel.y * dt };
    this.kcc.computeColliderMovement(this.collider, desired, undefined, this.filter);
    const m = this.kcc.computedMovement();
    const wasAir = !this.grounded;
    // rising out of a jump is never grounded (the controller can still report the kerb the capsule just left)
    // Falling but held up (most of the drop blocked) is standing too: the controller doesn't call every top it rests
    // on ground (a parked bike's collider), and a founder left "airborne" there never brakes or jumps again.
    const heldUp = this.vy < 0 && desired.y < -1e-4 && m.y > desired.y * 0.25;
    this.grounded = (this.kcc.computedGrounded() || heldUp) && !(this.jumping && this.vy > 0);
    if (this.grounded) this.mantleSpent = false;
    if (this.vy > 0 && m.y < desired.y * 0.5) this.vy = 0; // head hit something: start falling
    if (this.grounded && wasAir) {
      // landing: thud and camera settle scale with the fall speed (feedback.js); no assist, no soft-landing
      if (this.jumping || this.airT > 0.25) this.events?.emit('founderLand', -Math.min(0, fallV));
      this.jumping = false; this.takeoffSpd = 0;
    }
    // Contacts. The character controller alone slides along anything it touches at the projected speed, so brushing
    // a car read as ice-skating along it (measured: 2.47 of 3.6 m/s gliding along a car's side); a car contact kills
    // the glide. Walls/props keep the slide. People are handled by Peds.crowd, not here.
    // hitGroups (collision-group member bits touched this step) is also read by telemetry.
    this.hitGroups = 0;
    let bumpCar = false;
    for (let i = 0; i < this.kcc.numComputedCollisions(); i++) {
      const c = this.kcc.computedCollision(i);
      if (!c || !c.collider) continue;
      const member = c.collider.collisionGroups() >>> 16;
      this.hitGroups |= member;
      if (member & G.CAR) bumpCar = true;
    }
    // per contact step; with the 0.15 s acceleration this settles at ~0.6 m/s along a car (a shuffle along the panel)
    if (bumpCar) this.vel.multiplyScalar(0.6);
    this.wantSpd = Math.hypot(this.vel.x, this.vel.y);
    // angle between where the player is pushing and where the capsule actually went (slide), in radians
    const ml = Math.hypot(m.x, m.z);
    this.slideAng = ml > 1e-4 && this.wantSpd > 0.1 ? Math.acos(Math.max(-1, Math.min(1, (m.x * this.vel.x + m.z * this.vel.y) / (ml * this.wantSpd)))) : 0;
    const t = this.body.translation();
    this.prev.copy(this.cur);
    const nt = { x: t.x + m.x, y: t.y + m.y, z: t.z + m.z };
    this.body.setNextKinematicTranslation(nt);
    this.cur.set(nt.x, nt.y - HALF - RADIUS - OFFSET, nt.z);
    this.speed = Math.hypot(m.x, m.z) / dt;
    if (!this.grounded && l > 0.1) this.tryMantle(dx / l, dz / l);
  }

  // Airborne and pushing into a face (a contact whose normal opposes the move, not a car): look for a top within
  // MANTLE_UP of the feet just past it where the whole standing capsule fits (nothing overlapping it, cars included),
  // and start the pull-up. One try per airtime: a pull-up that let go doesn't retry until the founder lands.
  tryMantle(ux, uz) {
    if (this.mantleSpent) return;
    let face = false;
    for (let i = 0; i < this.kcc.numComputedCollisions(); i++) {
      const c = this.kcc.computedCollision(i), n = c && c.normal1;
      if (!n || !c.collider || ((c.collider.collisionGroups() >>> 16) & G.CAR)) continue;
      if (Math.abs(n.y) < 0.5 && n.x * ux + n.z * uz < -0.5) { face = true; break; }
    }
    if (!face) return;
    const px = this.cur.x + ux * MANTLE_IN, pz = this.cur.z + uz * MANTLE_IN, from = this.cur.y + MANTLE_UP + 0.1;
    const toi = rayToi(px, from, pz, 0, -1, 0, MANTLE_UP + 0.1, MANTLE_MASK, this.collider);
    if (toi < 0) return;
    let top = from - toi;
    // the top under the whole capsule footprint, not one ray: a crowned planter cap or a top that rises a few cm across
    // the capsule's width would otherwise put the test capsule into the ledge itself and refuse it. Samples within
    // MANTLE_CROWN of the centre's top are the same surface (the highest of them sets the stand height); anything
    // higher (a bench's back rail) is an obstacle and the free-space test below still refuses it
    for (let a = 0; a < 6; a++) {
      const sx = px + Math.cos((a * Math.PI) / 3) * RADIUS * 0.9, sz = pz + Math.sin((a * Math.PI) / 3) * RADIUS * 0.9;
      const t2 = rayToi(sx, from, sz, 0, -1, 0, MANTLE_UP + 0.1, MANTLE_MASK, this.collider);
      if (t2 >= 0 && from - t2 > top && from - t2 - (from - toi) <= MANTLE_CROWN) top = from - t2;
    }
    const rise = top - this.cur.y;
    if (rise < 0.2 || rise > MANTLE_UP || top - this.takeoffY > MANTLE_UP + 0.05) return;
    // the standing capsule on the top must be free: headroom, and no wall, prop or car just past the lip
    const y1 = top + HALF + RADIUS + OFFSET + 0.02;
    let blocked = false;
    phys.world.intersectionsWithShape({ x: px, y: y1, z: pz }, _capRot, this.collider.shape, () => { blocked = true; return false; },
      undefined, this.filter, this.collider);
    if (blocked) return;
    const t = this.body.translation();
    this.mantle = { t: 0, x0: t.x, y0: t.y, z0: t.z, x1: px, y1, z1: pz };
    this.mantleResult = null;
    this.vy = 0; this.jumping = false;
  }

  // The pull-up: height first (ease-out over the first 55 %), then the step forward onto the top (ease-in-out over the
  // second half). Each step asks the character controller for the move toward the eased point, so the capsule slides
  // along the face and lip and never passes into anything. If the climb is cut short (a head-high overhang) or the top
  // isn't reached in MANTLE_T + MANTLE_CATCH, the founder lets go: airborne, falling from where the controller left them.
  stepMantle(dt) {
    const mt = this.mantle;
    mt.t += dt;
    const k = Math.min(1, mt.t / MANTLE_T);
    const a = Math.min(1, k / 0.55), b = Math.max(0, (k - 0.5) / 0.5);
    const ky = 1 - (1 - a) * (1 - a), kx = b * b * (3 - 2 * b);
    const t = this.body.translation();
    const desired = { x: mt.x0 + (mt.x1 - mt.x0) * kx - t.x, y: mt.y0 + (mt.y1 - mt.y0) * ky - t.y, z: mt.z0 + (mt.z1 - mt.z0) * kx - t.z };
    // closing a lag (the lip held the capsule back a step): at most 0.12 m a step (7 m/s), never a pop
    const dh = Math.hypot(desired.x, desired.z);
    if (dh > 0.12) { desired.x *= 0.12 / dh; desired.z *= 0.12 / dh; }
    this.kcc.computeColliderMovement(this.collider, desired, undefined, this.filter);
    const m = this.kcc.computedMovement();
    const nt = { x: t.x + m.x, y: t.y + m.y, z: t.z + m.z };
    this.body.setNextKinematicTranslation(nt);
    this.prev.copy(this.cur);
    this.cur.set(nt.x, nt.y - HALF - RADIUS - OFFSET, nt.z);
    this.speed = 0;
    const left = Math.hypot(mt.x1 - nt.x, mt.z1 - nt.z), below = mt.y1 - nt.y;
    // head blocked: only while the pull-up is still purely vertical (b = 0). Once the step forward starts, the capsule
    // pressing into the lip corner can trade rise for slide without anything overhead; the MANTLE_CATCH timeout below
    // still lets go if it never makes the top
    if (b === 0 && desired.y > 0.005 && m.y < desired.y * 0.5) return this.letGo('head blocked');
    if (k >= 1 && left < 0.05 && below < 0.06) {
      this.mantle = null; this.grounded = true; this.vy = -1; this.airT = 0; this.takeoffSpd = 0;
      this.vel.multiplyScalar(0.3);
      this.mantleResult = 'up';
      this.events?.emit('founderLand', 1.5);
    } else if (mt.t >= MANTLE_T + MANTLE_CATCH) this.letGo(`short by ${left.toFixed(2)} m`);
  }

  // A pull-up the controller wouldn't allow: airborne where it stopped, falling, no coyote jump, no second try
  letGo(why) {
    this.mantle = null; this.grounded = false; this.vy = 0; this.jumping = false;
    this.airT = Math.max(this.airT, COYOTE); this.mantleSpent = true;
    this.vel.multiplyScalar(0.3);
    this.mantleResult = 'let go: ' + why;
  }

  // One character-controller step by `desired` (world metres) for an outside mover (riding): the same capsule,
  // filter, kerb autostep and snap as walking. Updates prev/cur/speed/grounded; returns the movement made.
  moveBy(desired, dt) {
    this.kcc.computeColliderMovement(this.collider, desired, undefined, this.filter);
    const m = this.kcc.computedMovement();
    this.grounded = this.kcc.computedGrounded();
    const t = this.body.translation();
    this.prev.copy(this.cur);
    const nt = { x: t.x + m.x, y: t.y + m.y, z: t.z + m.z };
    this.body.setNextKinematicTranslation(nt);
    this.cur.set(nt.x, nt.y - HALF - RADIUS - OFFSET, nt.z);
    this.speed = Math.hypot(m.x, m.z) / dt;
    this.slideAng = 0;
    this.hitGroups = 0; // collision-group member bits touched this step (as fixedUpdate; ride proof lines read it)
    // faceGroups: the groups of near-vertical faces touched (not the ground under the wheels); kerbPress: the
    // direction toward such a face, oriented with the move (as Ped.fixedUpdate, for the kerb step's "felt" test)
    this.faceGroups = 0; this.kerbPress = null;
    for (let i = 0; i < this.kcc.numComputedCollisions(); i++) {
      const c = this.kcc.computedCollision(i);
      if (!c || !c.collider) continue;
      const member = c.collider.collisionGroups() >>> 16;
      this.hitGroups |= member;
      if (Math.abs(c.normal1.y) >= 0.9) continue;
      this.faceGroups |= member;
      let nx = c.normal1.x, nz = c.normal1.z; const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
      if (nx * desired.x + nz * desired.z < 0) { nx = -nx; nz = -nz; }
      if (member & G.WALK) this.kerbPress = { x: nx, z: nz };
    }
    return m;
  }

  teleport(x, y, z, yaw) {
    this.reacting = null;
    this.body.setTranslation({ x, y: y + HALF + RADIUS + OFFSET + 0.02, z }, true);
    this.cur.set(x, y, z); this.prev.copy(this.cur);
    if (yaw !== undefined) this.yaw = yaw;
    this.vel.set(0, 0); this.vy = 0;
    this.mantle = null; this.mantleSpent = false; this.jumping = false; this.jumpBuf = 0; this.takeoffY = y;
  }

  setEnabled(on) {
    this.enabled = on;
    this.collider.setEnabled(on);
    this.group.visible = on;
  }

  render(alpha, dt) {
    this.group.position.lerpVectors(this.prev, this.cur, alpha);
    // riding: the kerb step lifts the capsule onto the kerb top in one move and snap-to-ground drops it off one;
    // the drawn rider and machine follow at <= 3 m/s (0.05 s for a 0.15 m kerb), so the lip reads as a bump, not a pop
    if (this.ride) {
      const y = this.group.position.y;
      if (this.visY === undefined || Math.abs(y - this.visY) > 0.5) this.visY = y;
      else this.visY += Math.max(-3 * dt, Math.min(3 * dt, y - this.visY));
      this.group.position.y = this.visY;
    } else this.visY = undefined;
    this.group.rotation.y = this.yaw;
    // knocked down: pitch the body only (the contact shadow in the group stays flat on the ground)
    this.avatar.root.rotation.x = this.reacting ? this.reacting.pitch() : 0;
    // riding: raised onto the saddle/deck, leaning into turns about the wheels' contact line, legs still
    const r = this.ride, sp = r && r.spec;
    const lean = r ? r.lean : 0, seat = sp ? sp.seat : 0;
    this.avatar.root.rotation.z = lean;
    this.avatar.root.position.set(-seat * Math.sin(lean), seat * Math.cos(lean), sp ? sp.back : 0);
    this.avatar.tickGesture(dt);
    this.avatar.updateLoco(r ? 0 : this.speed, dt);
  }
}
