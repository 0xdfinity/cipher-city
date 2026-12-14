// Vehicle simulation: Rapier chassis, vehicle controller, steering/engine/brake,
// suspension and render interpolation. The model pipeline lives in render/vehicleModel.js.
import * as THREE from 'three';
import { phys, G, groups, ALL, groundY } from '../core/physics.js';
import { TUNE } from '../core/config.js';
import { clamp } from '../utils/math.js';
import { makeContactShadow, releaseContactShadow } from './shadowblob.js';
import { CAR_MODELS, carMaterial, loadTemplate, puckGeo } from '../render/vehicleModel.js';

// Collision filter shared by every vehicle controller (set on first makePhysics).
let wheelFilter = null;

// Chassis collider shape from the visual model bounds. Pure: the headless vehicle tests build the
// same round cuboid without loading GLB models.
export function chassisColliderShape(size, beltY = size.beltY) {
  const hx = size.x / 2 - 0.05, hz = size.z / 2 - 0.05;
  const y0 = 0.26, y1 = Math.max(y0 + 0.5, beltY);
  const hy = (y1 - y0) / 2, rr = 0.12;
  return { hx, hy, hz, rr, y0, offsetY: y0 + hy };
}

// Mass, centre of mass and principal inertias for the chassis. Pure so tests can reconstruct the
// same body; the z-offset centre of mass and long inertia are what keep the car planted.
export function chassisMassProps(mass) {
  return {
    centerOfMass: { x: 0, y: 0.42, z: 0.05 },
    principalAngularInertia: { x: mass * 1.1, y: mass * 1.6, z: mass * 0.55 },
    angularInertiaLocalFrame: { x: 0, y: 0, z: 0, w: 1 },
  };
}

// Suspension connection height above the chassis origin: the wheel radius plus the rest length,
// less the static sag under a quarter of the car's weight.
export function suspensionConnectionY(wheelRadius, tune = TUNE) {
  const sag = 9.81 / (4 * tune.suspStiffness);
  return { y: wheelRadius + tune.suspRest - sag, sag };
}

// Speed-sensitive steering lock: full lock when parked, tapering to the high-speed limit by 32 m/s.
export function steeringAngleLimit(speed, tune = TUNE) {
  return tune.maxSteer + (tune.maxSteerHighSpeed - tune.maxSteer) * clamp(Math.abs(speed) / 32, 0, 1);
}

// Engine and brake forces for one fixed step. Pure: no controller or body needed, so the drive
// curve (throttle taper, reverse-on-brake, coast braking, boost) can be tested directly.
// `topSpeed`/`power` are the car's per-model overrides; falsy falls back to the generic car.
export function driveForces({ speed, throttle, brake, drift, hold, boost, topSpeed, power, tune = TUNE }) {
  let eng = 0, brk = 0;
  const boostForce = boost ? tune.boostForce : 1;
  const top = (topSpeed || 42) * (boost ? tune.boostTop : 1);
  if (throttle > 0) {
    if (speed < -1) brk = tune.brakeForce * 0.6;
    else eng = tune.engineForce * boostForce * throttle * clamp(1 - speed / top, 0, 1) * (power || 1);
  }
  if (brake > 0) {
    if (speed > 1 || hold) brk = tune.brakeForce * brake;
    else eng = -tune.engineForce * 0.45 * brake * clamp(1 + speed / 12, 0, 1);
  }
  // off-throttle: engine braking + rolling resistance (~2-3 m/s^2) so a released car comes to rest.
  if (throttle === 0 && brake === 0) brk = Math.abs(speed) < 2 ? 12 : (drift ? 0.8 : 18);
  return { eng, brk };
}

// Contact-shadow (blob) air state. The CHANGELOG promised a ground-locked blob that fades when the car is airborne
// or flipped, but two things defeated it: render() re-cast the ground under the chassis every frame (so the blob
// slid along under a flying car, and could hit whatever was under the arc), and fixedUpdate cleared the air timer
// whenever any single wheel reported contact, so a launch that scraped one wheel, or a false contact, kept the blob
// at full strength. Now only a car that is upright on at least three wheels counts as grounded; two wheels on a level
// chassis (rolling off a kerb at speed, the front pair drops for a moment) pause the timer instead of advancing it.
export const BLOB_AIR_HOLD = 0.12; // s off the ground before the blob fades (a wheel unloading over a bump must not strobe it)
export const BLOB_LAND_SETTLE = 0.15; // s upright on >= 3 wheels before an airborne car's blob comes back (landing bounce)

/**
 * One fixed step of the contact-shadow air timer and fade.
 * `s.airT` is 0 while grounded and counts up while not; `s.landT` counts time grounded again after a flight.
 * A short unload (airT still within the hold) clears at once; a real flight only clears after the landing settles,
 * so a bounce on touchdown cannot flash the blob. The fade is rate-limited so it never pops.
 * @param {{ airT: number, landT: number, blobFade: number }} s state, updated in place
 * @param {number} inContact wheels in contact this step
 * @param {number} upY world y of the chassis up axis (1 level, 0 on its side, -1 on its roof)
 * @param {number} dt step length, s
 */
export function blobAirStep(s, inContact, upY, dt) {
  const upright = upY > 0.5; // within 60 deg of vertical
  if (upright && inContact >= 3) {
    s.landT += dt;
    if (s.airT <= BLOB_AIR_HOLD || s.landT >= BLOB_LAND_SETTLE) s.airT = 0;
  } else if (inContact === 2 && upY > 0.95 && s.airT <= BLOB_AIR_HOLD) {
    // level on two wheels and not yet airborne: hold the timer. A car tipping up on two wheels is tilted past
    // ~18 deg within a few steps and goes on to fade; after a real flight two wheels never bring the blob back.
    s.landT = 0;
  } else {
    s.landT = 0;
    s.airT += dt;
  }
  s.blobFade = s.airT > BLOB_AIR_HOLD ? Math.max(0, s.blobFade - 8 * dt) : Math.min(1, s.blobFade + 6 * dt);
}

export class Vehicle {
  // y: the street height there when known (lane poses carry it). The ground ray then starts just above the street,
  // so a lane under an overhang, a roof edge or a bridge deck never puts the car on top of it.
  static async create(scene, kind, x, z, yaw, { paint = 0xE84A5F, role = 'traffic', y } = {}) {
    const tpl = await loadTemplate(kind);
    const v = new Vehicle();
    v.kind = kind; v.role = role; v.tpl = tpl;
    v.group = new THREE.Group();
    const mat = carMaterial(paint);
    v.mat = mat;
    const body = new THREE.Mesh(tpl.bodyGeo, mat);
    body.castShadow = true; body.receiveShadow = true;
    v.group.add(body);
    // The blob is world-space, not a child of the tilting chassis group: render() drops it on the street under the
    // car each frame with a yaw-only rotation, so it never rolls, pitches or rises with the body.
    v.blob = makeContactShadow(tpl.size.x * 1.25, tpl.size.z * 1.12);
    v.blob.visible = false; // placed on the first render
    scene.add(v.blob);
    v.blobFade = 1; v.airT = 0; v.landT = 0; v.contactY = null;
    v.wheels = [];
    const pos = [[tpl.halfTrack, tpl.frontZ], [-tpl.halfTrack, tpl.frontZ], [tpl.halfTrack, tpl.rearZ], [-tpl.halfTrack, tpl.rearZ]];
    for (let i = 0; i < 4; i++) {
      const piv = new THREE.Group();
      const w = new THREE.Object3D(); // drawn by the per-model instanced wheel pool
      // Right-hand wheels are the left wheel turned round (hub facing out), not mirrored: three.js flips triangle
      // winding for a mirrored object but not for a mirrored instance, so with scale.x = -1 every right-hand wheel
      // rendered inside out. The spin is on the parent, so the roll direction is unchanged.
      if (pos[i][0] < 0) w.rotation.y = Math.PI;
      const spin = new THREE.Group(); spin.add(w);
      piv.add(spin);
      v.group.add(piv);
      v.wheels.push({ piv, spin, mark: w });
    }
    if (kind === 'taxi') {
      // robotaxi: spinning roof lidar puck with a cyan ring (aKind 5), one mesh in the car's own material
      const puck = new THREE.Mesh(puckGeo(), mat);
      puck.position.set(0, tpl.size.y + 0.08, -0.2);
      v.group.add(puck); v.puck = puck;
    }
    scene.add(v.group);
    v.makePhysics(x, z, yaw, pos, y);
    v.ctrl = { throttle: 0, brake: 0, steer: 0, drift: false };
    v.steer = 0; v.sideK = TUNE.sideStiff; v.speed = 0; v.slip = 0;
    v.prevP = new THREE.Vector3(); v.curP = new THREE.Vector3(); v.prevQ = new THREE.Quaternion(); v.curQ = new THREE.Quaternion();
    v.snapshot(); v.prevP.copy(v.curP); v.prevQ.copy(v.curQ);
    v.blobY = v.curP.y; v.blobX = x; v.blobZ = z; v.blobYaw = yaw;
    return v;
  }

  makePhysics(x, z, yaw, pos, y) {
    const R = phys.R, tpl = this.tpl;
    const gy = (y !== undefined ? groundY(x, z, y + 3, 8) : null) ?? groundY(x, z, 300) ?? 5;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body = phys.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, gy, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setCcdEnabled(true).setLinearDamping(0.05).setAngularDamping(0.6).setCanSleep(false));
    const { hx, hy, hz, rr, offsetY } = chassisColliderShape(tpl.size, tpl.beltY);
    const mass = TUNE.carMass * (CAR_MODELS[this.kind].mass || 1);
    const mp = chassisMassProps(mass);
    const cd = R.ColliderDesc.roundCuboid(hx - rr, hy - rr, hz - rr, rr).setTranslation(0, offsetY, 0)
      .setFriction(0.04).setFrictionCombineRule(R.CoefficientCombineRule.Min).setRestitution(0.15) // bodywork glances off walls instead of sticking
      // Chassis ignores WALK sidewalk tops (the wheels carry the car; its floor at 0.26 m clears the 0.15 m kerb).
      .setCollisionGroups(groups(G.CAR, ALL & ~G.WALK))
      .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS)
      .setMassProperties(mass, mp.centerOfMass, mp.principalAngularInertia, mp.angularInertiaLocalFrame);
    this.collider = phys.world.createCollider(cd, this.body);
    this.body.recomputeMassPropertiesFromColliders();
    this.mass = mass;
    const vc = phys.world.createVehicleController(this.body);
    vc.indexUpAxis = 1;
    vc.setIndexForwardAxis = 2;
    const k = TUNE.suspStiffness;
    const rest = TUNE.suspRest, r = tpl.r;
    const connY = suspensionConnectionY(r, TUNE).y;
    for (let i = 0; i < 4; i++) {
      vc.addWheel({ x: pos[i][0], y: connY, z: pos[i][1] }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, rest, r);
      vc.setWheelSuspensionStiffness(i, k);
      vc.setWheelSuspensionCompression(i, TUNE.suspCompression);
      vc.setWheelSuspensionRelaxation(i, TUNE.suspRelax);
      vc.setWheelMaxSuspensionTravel(i, TUNE.suspTravel);
      vc.setWheelMaxSuspensionForce(i, 60000);
      vc.setWheelFrictionSlip(i, TUNE.frictionSlip);
      vc.setWheelSideFrictionStiffness(i, TUNE.sideStiff);
    }
    this.vc = vc;
    // wheels stand on roads, other cars and sidewalk tops: a wheel reaching the 0.15 m kerb finds the slab top and
    // the suspension takes the step (travel 0.25 m), so any car rolls up onto the pavement with a bump.
    if (!wheelFilter) wheelFilter = groups(ALL, G.STATIC | G.CAR | G.WALK);
  }

  snapshot() {
    const t = this.body.translation(), r = this.body.rotation();
    this.curP.set(t.x, t.y, t.z); this.curQ.set(r.x, r.y, r.z, r.w);
  }

  heading() { const q = this.curQ; return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)); }

  fixedUpdate(dt) {
    this.prevP.copy(this.curP); this.prevQ.copy(this.curQ);
    const vc = this.vc, c = this.ctrl;
    const fwdSpeed = vc.currentVehicleSpeed();
    this.speed = fwdSpeed;
    let maxSteer = steeringAngleLimit(fwdSpeed, TUNE);
    if (c.drift || this.slip > 0.2) maxSteer = Math.max(maxSteer, 0.42); // countersteer authority while sliding
    let target = c.steer * maxSteer;
    // while sliding, the front wheels can't steer past the direction of travel by more than ~9 deg:
    // full-lock countersteer then holds the arc (front tyre near zero slip) instead of flicking into a spin
    // (only while the player is actively steering or holding the handbrake: hands-off means wheels straight)
    if ((c.drift || Math.abs(c.steer) > 0.05) && Math.abs(this.slipSigned || 0) > 0.1 && Math.abs(fwdSpeed) > 5) {
      const beta = this.slipSigned;
      target = clamp(target, beta - 0.16, beta + 0.16);
    }
    const rate = (c.drift ? 4.5 : 3.0) * dt;
    this.steer += clamp(target - this.steer, -rate, rate);
    vc.setWheelSteering(0, this.steer); vc.setWheelSteering(1, this.steer);
    // engine/brake. Shift held by the player (PlayerControl sets ctrl.boost; the AI never does): more engine force
    // and a higher top speed while it is held — physics only, nothing else changes.
    // Below 1 m/s the brake pedal doubles as reverse (how the player and a stuck pursuer back up). A lane-AI car
    // stopping for a queue/junction/person sets `hold` instead: brake only, at any speed, so it settles and stays
    // put rather than getting a reverse shove on the step it crosses 1 m/s. `hold` is per step (drive() sets it
    // every step), so a car the player or a pursuer takes over drives normally from the next step.
    this.held = !!c.hold;
    const { eng, brk } = driveForces({
      speed: fwdSpeed, throttle: c.throttle, brake: c.brake, drift: c.drift, hold: this.held,
      boost: c.boost, topSpeed: this.topSpeed, power: this.power, tune: TUNE,
    });
    c.hold = false;
    for (let i = 0; i < 4; i++) vc.setWheelBrake(i, brk * (i < 2 ? 0.6 : 0.4));
    vc.setWheelEngineForce(2, eng / 2); vc.setWheelEngineForce(3, eng / 2);
    // handbrake drift: rear side friction to ~1/3, restore over ~0.3 s
    const wantK = c.drift ? TUNE.sideStiff * TUNE.driftRearSide : TUNE.sideStiff;
    if (c.drift) this.sideK = wantK; else this.sideK = Math.min(wantK, this.sideK + (TUNE.sideStiff * (1 - TUNE.driftRearSide) * dt) / TUNE.gripRestore);
    vc.setWheelSideFrictionStiffness(2, this.sideK); vc.setWheelSideFrictionStiffness(3, this.sideK);
    // rear grip limit follows the same 1/3 cut so the tail actually steps out
    // tyre curve: past ~30 deg of slip the rear bites back, so a held slide settles into an arc instead of a spin
    const cut = (this.sideK / TUNE.sideStiff - TUNE.driftRearSide) / (1 - TUNE.driftRearSide);
    const bite = clamp((this.slip - 0.5) / 0.35, 0, 1);
    // handbrake: rear grip limit drops to 30 % (was 50 %, too much to break traction at 15+ m/s); bites back past ~30 deg
    const gripK = Math.max(0.3 + 0.7 * cut, 0.3 + 0.55 * bite);
    vc.setWheelFrictionSlip(2, TUNE.frictionSlip * gripK); vc.setWheelFrictionSlip(3, TUNE.frictionSlip * gripK);
    // handbrake pull: the locked rear unloads and the tail kicks toward the steer for ~0.35 s
    if (c.drift && !this.wasDrift) this.kickT = 0.35;
    this.wasDrift = c.drift;
    const yawRate = this.body.angvel().y;
    if (this.kickT > 0 && c.drift && Math.abs(c.steer) > 0.1 && fwdSpeed > 6 && this.slip < 0.33 && Math.abs(yawRate) < 1.1) {
      this.kickT -= dt;
      const up = _up.set(0, 1, 0).applyQuaternion(_q.copy(this.body.rotation()));
      const k = c.steer * this.mass * 1.6 * (5.0 + 0.25 * Math.max(0, fwdSpeed - 10)) * dt;
      this.body.applyTorqueImpulse({ x: up.x * k, y: up.y * k, z: up.z * k }, true);
    }
    // tyre yaw damping (off the handbrake only): grippy tyres resist rotating faster than the steering geometry asks
    // for (yaw = v * tan(steer) / wheelbase), so a braking turn stops rotating when the keys come up instead of
    // carrying ~40 deg of leftover yaw into the kerb. Handbrake slides are untouched.
    if (!c.drift && this.sideK > TUNE.sideStiff * 0.95 && this.wheelsInContact() >= 3) {
      const wb = Math.abs(this.tpl.frontZ - this.tpl.rearZ) || 2.6;
      const want = (fwdSpeed * Math.tan(this.steer)) / wb;
      const yr = this.body.angvel().y;
      const excess = yr - want;
      const k = -excess * this.mass * 1.6 * 6.0 * dt;
      this.body.applyTorqueImpulse({ x: 0, y: k, z: 0 }, true);
    }
    vc.updateVehicle(dt, undefined, wheelFilter);
    // anti-roll / anti-pitch torque + aero drag
    const b = this.body, rot = b.rotation(), av = b.angvel(), lv = b.linvel();
    const q = _q.set(rot.x, rot.y, rot.z, rot.w);
    const fw = _fw.set(0, 0, 1).applyQuaternion(q), rt = _rt.set(1, 0, 0).applyQuaternion(q);
    const roll = Math.asin(clamp(rt.y, -1, 1));
    const rollRate = av.x * fw.x + av.y * fw.y + av.z * fw.z;
    const pitchRate = av.x * rt.x + av.y * rt.y + av.z * rt.z;
    const m = this.mass;
    const kr = m * 9, cr = m * 1.6;
    const inContact = this.wheelsInContact();
    if (inContact >= 2) {
      const tRoll = (-roll * kr - rollRate * cr) * dt; // torque about fw restores rt.y -> 0
      const tPitch = -pitchRate * cr * 0.6 * dt; // pitch: damping only (no spring)
      b.applyTorqueImpulse({ x: fw.x * tRoll + rt.x * tPitch, y: fw.y * tRoll + rt.y * tPitch, z: fw.z * tRoll + rt.z * tPitch }, true);
      // drift yaw assist from countersteer is physical; only a little downforce for stability
      b.applyImpulse({ x: 0, y: -m * 0.0015 * (lv.x * lv.x + lv.z * lv.z) * dt * 10, z: 0 }, true);
    }
    const sp = Math.hypot(lv.x, lv.y, lv.z);
    const drag = 0.42 * sp * dt;
    b.applyImpulse({ x: -lv.x * drag, y: 0, z: -lv.z * drag }, true);
    // slip angle for drift feedback
    const lat = lv.x * rt.x + lv.z * rt.z, lon = lv.x * fw.x + lv.z * fw.z;
    this.slip = Math.abs(lon) > 2 ? Math.atan2(Math.abs(lat), Math.abs(lon)) : 0;
    this.slipSigned = Math.abs(lon) > 2 ? Math.atan2(lat, Math.abs(lon)) : 0;
    // Contact shadow stays only while the car is genuinely on its wheels and upright (see blobAirStep: one wheel
    // touching used to reset the timer, so a launch that scraped a wheel never faded).
    blobAirStep(this, inContact, 1 - 2 * (rot.x * rot.x + rot.z * rot.z), dt);
    // street height where the tyres actually touch: render() casts the blob's ray from just above this, never from
    // the chassis, so a bouncing or tilted body can't move the origin and a deck or roof over the car is never hit
    if (this.airT === 0) {
      let sy = 0, n = 0;
      for (let i = 0; i < 4; i++) if (vc.wheelIsInContact(i)) { sy += vc.wheelContactPoint(i).y; n++; }
      if (n) this.contactY = sy / n;
    }
  }

  wheelsInContact() { let n = 0; for (let i = 0; i < 4; i++) if (this.vc.wheelIsInContact(i)) n++; return n; }

  postStep() { this.snapshot(); }

  teleport(x, z, yaw) {
    const gy = groundY(x, z, 300) ?? this.curP.y;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body.setTranslation({ x, y: gy, z }, true);
    this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.snapshot(); this.prevP.copy(this.curP); this.prevQ.copy(this.curQ);
    this.steer = 0;
  }

  render(alpha, night) {
    this.group.position.lerpVectors(this.prevP, this.curP, alpha);
    this.group.quaternion.slerpQuaternions(this.prevQ, this.curQ, alpha);
    const vc = this.vc;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const cp = vc.wheelChassisConnectionPointCs(i);
      const len = vc.wheelSuspensionLength(i) ?? TUNE.suspRest;
      w.piv.position.set(cp.x, cp.y - len, cp.z);
      w.piv.rotation.y = vc.wheelSteering(i) || 0;
      w.spin.rotation.x = vc.wheelRotation(i) || 0;
    }
    if (this.puck) this.puck.rotation.y += 0.25;
    // night headlight beams and taillight halos are one batched draw for the whole fleet
    // (syncVehicleLights, called by the frame loop), not a mesh per car.
    // flat contact shadow on the street under the car, yaw only, no pitch/roll. The old comment here promised the
    // y was "frozen while airborne", but the code re-cast from chassis + 2 m every frame and always followed the
    // chassis XZ, so the blob slid along under a flying car. Now, by the air timer from fixedUpdate:
    //   airT === 0 (grounded, see blobAirStep): follow the chassis XZ/yaw and re-cast the street y from just above the
    //     tyre contact height (stable whatever the body does);
    //   0 < airT <= hold (a wheel unloading over a bump or kerb): follow XZ/yaw, keep the last street y;
    //   airT > hold (airborne or flipped): freeze XZ, y and yaw where the car left the ground; it fades out there.
    const b = this.blob;
    if (this.group.visible && this.blobFade > 0.002) {
      if (this.airT <= BLOB_AIR_HOLD) {
        const px = this.group.position.x, pz = this.group.position.z;
        if (this.airT === 0) {
          const cy = this.contactY ?? this.curP.y;
          this.blobY = groundY(px, pz, cy + 1.5, 3) ?? this.contactY ?? this.blobY;
        }
        const q = this.group.quaternion;
        this.blobX = px; this.blobZ = pz;
        this.blobYaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
      }
      b.position.set(this.blobX, this.blobY + 0.03, this.blobZ);
      b.rotation.set(0, this.blobYaw, 0);
      b.scale.set(this.tpl.size.x * 1.25 * this.blobFade, 1, this.tpl.size.z * 1.12 * this.blobFade);
      b.visible = true;
    } else b.visible = false;
    this.mat.userData.uBrake.value = this.ctrl.brake > 0 && (this.speed > 0.5 || this.held) ? 1 : 0;
  }

  // world-space tyre bottom gap for wheel i (for the self-test)
  tyreGap(i) {
    const cp = this.vc.wheelChassisConnectionPointCs(i);
    const len = this.vc.wheelSuspensionLength(i);
    const p = new THREE.Vector3(cp.x, cp.y - len - this.tpl.r, cp.z).applyQuaternion(this.curQ).add(this.curP);
    const gy = groundY(p.x, p.z, p.y + 1.5, 4);
    return gy === null ? null : p.y - gy;
  }

  // body ground line vs the plane through the four tyre contact points (the road under the car)
  floorGapContact() {
    let sum = 0, n = 0;
    for (let i = 0; i < 4; i++) {
      if (!this.vc.wheelIsInContact(i)) return null;
      const cp = this.vc.wheelContactPoint(i);
      const local = new THREE.Vector3(cp.x, cp.y, cp.z).sub(this.curP).applyQuaternion(this.curQ.clone().invert());
      sum += local.y; n++;
    }
    return n ? -(sum / n) : null;
  }

  dispose(scene) {
    scene.remove(this.group);
    scene.remove(this.blob);
    releaseContactShadow(this.blob);
    phys.world.removeVehicleController(this.vc);
    phys.world.removeRigidBody(this.body);
  }
}
const _q = new THREE.Quaternion(), _up = new THREE.Vector3(), _fw = new THREE.Vector3(), _rt = new THREE.Vector3();
