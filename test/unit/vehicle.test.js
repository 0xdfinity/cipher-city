// Deterministic headless tests for vehicle dynamics.
//
// The pure helpers (chassis shape/mass, suspension connection height, speed-sensitive steering and
// the engine/brake curve) are exported from src/entities/vehicle.js and used by the live Vehicle
// path. The chassis-step test rebuilds the same Rapier body the vehicle uses, on a flat trimesh,
// without loading any GLB models. No tuning constants are changed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { initPhysics, addTrimesh, phys, groups, G, ALL } from '../../src/core/physics.js';
import { TUNE } from '../../src/core/config.js';
import {
  chassisColliderShape,
  chassisMassProps,
  suspensionConnectionY,
  steeringAngleLimit,
  driveForces,
} from '../../src/entities/vehicle.js';

test('chassis collider shape derives a symmetric round cuboid from model bounds', () => {
  const size = { x: 1.9, y: 1.4, z: 4.4, beltY: 1.1 };
  const g = chassisColliderShape(size);
  assert.ok(Math.abs(g.hx - (size.x / 2 - 0.05)) < 1e-12);
  assert.ok(Math.abs(g.hz - (size.z / 2 - 0.05)) < 1e-12);
  assert.equal(g.rr, 0.12);
  assert.equal(g.y0, 0.26);
  // floor of the collider is y0 above the body origin; it clears the 0.15 m kerb
  assert.ok(Math.abs(g.offsetY - g.hy - g.y0) < 1e-12);
  assert.ok(g.y0 > 0.15);
  // a tall beltline grows the box upward, never below the minimum
  const tall = chassisColliderShape({ x: 2, y: 2, z: 5, beltY: 1.8 });
  assert.ok(tall.hy >= 0.25);
  const low = chassisColliderShape({ x: 2, y: 1, z: 5, beltY: 0.1 });
  assert.ok(Math.abs(low.hy - 0.25) < 1e-12);
});

test('chassis mass properties scale with mass and keep the planted centre of mass', () => {
  const a = chassisMassProps(1000);
  const b = chassisMassProps(2000);
  assert.deepEqual(a.centerOfMass, { x: 0, y: 0.42, z: 0.05 });
  assert.ok(Math.abs(a.centerOfMass.z - 0.05) < 1e-12, 'centre of mass sits ahead of the origin');
  for (const k of ['x', 'y', 'z']) {
    assert.ok(Math.abs(b.principalAngularInertia[k] - 2 * a.principalAngularInertia[k]) < 1e-9);
  }
  // yaw inertia is the largest axis, so the car resists spinning more than rolling/pitching
  assert.ok(a.principalAngularInertia.y > a.principalAngularInertia.x);
  assert.ok(a.principalAngularInertia.x > a.principalAngularInertia.z);
});

test('suspension connection height is wheel radius + rest length - static sag', () => {
  const sag = 9.81 / (4 * TUNE.suspStiffness);
  const { y, sag: gotSag } = suspensionConnectionY(0.3);
  assert.ok(Math.abs(gotSag - sag) < 1e-12);
  assert.ok(Math.abs(y - (0.3 + TUNE.suspRest - sag)) < 1e-12);
  // the spring compresses under load, so the connection point sits below radius + rest
  assert.ok(y > 0.3 && y < 0.3 + TUNE.suspRest);
  // and the height tracks wheel radius one-for-one
  assert.ok(Math.abs(suspensionConnectionY(0.4).y - y - 0.1) < 1e-12);
  // a stiffer spring sags less
  const stiff = suspensionConnectionY(0.3, { ...TUNE, suspStiffness: TUNE.suspStiffness * 2 });
  assert.ok(stiff.sag < sag && stiff.y > y);
});

test('steering lock tapers with speed and clamps at the high-speed limit', () => {
  assert.equal(steeringAngleLimit(0), TUNE.maxSteer);
  assert.ok(Math.abs(steeringAngleLimit(32) - TUNE.maxSteerHighSpeed) < 1e-12);
  assert.ok(Math.abs(steeringAngleLimit(200) - TUNE.maxSteerHighSpeed) < 1e-12);
  assert.equal(steeringAngleLimit(-10), steeringAngleLimit(10), 'reverse uses the same lock');
  assert.ok(steeringAngleLimit(16) > TUNE.maxSteerHighSpeed && steeringAngleLimit(16) < TUNE.maxSteer);
  let prev = Infinity;
  for (let v = 0; v <= 40; v += 2) {
    const lock = steeringAngleLimit(v);
    assert.ok(lock <= prev + 1e-12, `lock must not rise with speed (v=${v})`);
    assert.ok(lock >= TUNE.maxSteerHighSpeed - 1e-12 && lock <= TUNE.maxSteer + 1e-12);
    prev = lock;
  }
});

test('engine force tapers to zero at top speed and brake doubles as reverse', () => {
  const base = { speed: 0, throttle: 0, brake: 0, drift: false, hold: false, boost: false, topSpeed: 42, power: 1 };
  // full throttle from rest
  const launch = driveForces({ ...base, throttle: 1 });
  assert.ok(Math.abs(launch.eng - TUNE.engineForce) < 1e-9);
  assert.equal(launch.brk, 0);
  // taper is linear in throttle and reaches zero at the top speed
  assert.ok(Math.abs(driveForces({ ...base, throttle: 0.5 }).eng - TUNE.engineForce / 2) < 1e-9);
  assert.equal(driveForces({ ...base, speed: 42, throttle: 1 }).eng, 0);
  assert.equal(driveForces({ ...base, speed: 60, throttle: 1 }).eng, 0, 'clamped above top speed');
  // reversing speed under throttle brakes instead of accelerating forward
  const backward = driveForces({ ...base, speed: -2, throttle: 1 });
  assert.equal(backward.eng, 0);
  assert.ok(Math.abs(backward.brk - TUNE.brakeForce * 0.6) < 1e-9);
  // brake pedal: braking above 1 m/s, reverse shove below it
  const braking = driveForces({ ...base, speed: 5, brake: 1 });
  assert.ok(Math.abs(braking.brk - TUNE.brakeForce) < 1e-9);
  assert.equal(braking.eng, 0);
  const reversing = driveForces({ ...base, speed: 0, brake: 1 });
  assert.ok(reversing.eng < 0 && reversing.eng > -TUNE.engineForce * 0.45 - 1e-9);
  assert.equal(reversing.brk, 0);
  // `hold` (lane AI stopping) brakes at any speed and never reverses
  const held = driveForces({ ...base, speed: 0.5, brake: 1, hold: true });
  assert.ok(Math.abs(held.brk - TUNE.brakeForce) < 1e-9);
  assert.equal(held.eng, 0);
});

test('coast braking, boost and per-car power act as expected', () => {
  const base = { speed: 0, throttle: 0, brake: 0, drift: false, hold: false, boost: false, topSpeed: 42, power: 1 };
  assert.equal(driveForces({ ...base, speed: 0.5 }).brk, 12, 'gentle rolling resistance at low speed');
  assert.equal(driveForces({ ...base, speed: 5 }).brk, 18, 'engine braking at speed');
  assert.equal(driveForces({ ...base, speed: 5, drift: true }).brk, 0.8, 'handbrake coast is freer');
  // boost raises both engine force and the speed at which the taper reaches zero
  const boosted = driveForces({ ...base, throttle: 1, boost: true });
  assert.ok(Math.abs(boosted.eng - TUNE.engineForce * TUNE.boostForce) < 1e-9);
  assert.ok(driveForces({ ...base, speed: 42, throttle: 1, boost: true }).eng > 0);
  // per-car power multiplier
  assert.ok(Math.abs(driveForces({ ...base, throttle: 1, power: 1.5 }).eng - TUNE.engineForce * 1.5) < 1e-9);
});

// Build the same chassis body makePhysics creates, minus the wheel controller and models.
function makeChassis(x, size) {
  const R = phys.R;
  const g = chassisColliderShape(size);
  const mp = chassisMassProps(TUNE.carMass);
  const body = phys.world.createRigidBody(
    R.RigidBodyDesc.dynamic()
      .setTranslation(x, 3, 0)
      .setCcdEnabled(true)
      .setLinearDamping(0.05)
      .setAngularDamping(0.6)
      .setCanSleep(false),
  );
  const cd = R.ColliderDesc.roundCuboid(g.hx - g.rr, g.hy - g.rr, g.hz - g.rr, g.rr)
    .setTranslation(0, g.offsetY, 0)
    .setFriction(0.04)
    .setFrictionCombineRule(R.CoefficientCombineRule.Min)
    .setRestitution(0.15)
    .setCollisionGroups(groups(G.CAR, ALL & ~G.WALK))
    .setMassProperties(TUNE.carMass, mp.centerOfMass, mp.principalAngularInertia, mp.angularInertiaLocalFrame);
  phys.world.createCollider(cd, body);
  body.recomputeMassPropertiesFromColliders();
  return { body, bottomLocal: g.offsetY - g.hy };
}

test('the chassis falls, settles at rest on flat ground and never tunnels through it', async () => {
  const size = { x: 1.9, y: 1.4, z: 4.4, beltY: 1.1 };
  // set up a fresh world and a 60 x 60 m ground sheet at y = 0
  await initPhysics();
  addTrimesh(new Float32Array([-30, 0, -30, 30, 0, -30, 30, 0, 30, -30, 0, 30]), new Uint32Array([0, 1, 2, 0, 2, 3]));
  phys.world.step();

  const { body, bottomLocal } = makeChassis(0, size);
  assert.ok(Math.abs(body.mass() - TUNE.carMass) < 1e-6, 'body carries the tuned car mass');

  let lowest = Infinity;
  let yAt150 = 0;
  for (let i = 0; i < 180; i++) {
    phys.world.step();
    const t = body.translation();
    lowest = Math.min(lowest, t.y + bottomLocal);
    if (i === 149) yAt150 = t.y;
  }

  const t = body.translation();
  const v = body.linvel();
  const av = body.angvel();
  const speed = Math.hypot(v.x, v.y, v.z);
  const spin = Math.hypot(av.x, av.y, av.z);

  // it fell from y = 3 and now rests with its floor on the ground (collider floor is 0.26 above origin)
  assert.ok(t.y < 3, 'body actually fell');
  assert.ok(t.y > -0.4 && t.y < -0.2, `expected rest near -0.26, got ${t.y}`);
  // no sinking or tunnelling: the collider floor never passes meaningfully below the sheet
  assert.ok(lowest >= -0.05, `collider floor tunnelled to ${lowest}`);
  assert.ok(Math.abs(t.y + bottomLocal) < 0.01, 'collider floor ends on the ground');
  // settled: no residual linear or angular motion, and the last 30 ticks do not move it
  assert.ok(speed < 1e-4, `expected rest, speed ${speed}`);
  assert.ok(spin < 1e-4, `expected rest, spin ${spin}`);
  assert.ok(Math.abs(t.y - yAt150) < 1e-4, 'position is stable over the final half-second');

  phys.world.removeRigidBody(body);
});

test('the chassis step is deterministic across fresh worlds', async () => {
  const size = { x: 1.9, y: 1.4, z: 4.4, beltY: 1.1 };
  async function run() {
    await initPhysics();
    addTrimesh(new Float32Array([-30, 0, -30, 30, 0, -30, 30, 0, 30, -30, 0, 30]), new Uint32Array([0, 1, 2, 0, 2, 3]));
    phys.world.step();
    const { body } = makeChassis(0, size);
    for (let i = 0; i < 180; i++) phys.world.step();
    const t = body.translation();
    return { x: t.x, y: t.y, z: t.z };
  }
  const a = await run();
  const b = await run();
  assert.deepEqual(a, b, 'identical setup and tick count must produce identical state');
});
