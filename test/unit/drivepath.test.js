// Unit tests for DrivePath, the AI traffic path geometry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DrivePath } from '../../src/systems/drivepath.js';

const straight = () =>
  new DrivePath([
    { x: 0, z: 0 },
    { x: 10, z: 0 },
  ]);
const corner = () =>
  new DrivePath([
    { x: 0, z: 0 },
    { x: 10, z: 0 },
    { x: 10, z: 10 },
  ]);

test('arc length is the sum of segment lengths', () => {
  assert.equal(straight().len, 10);
  assert.equal(corner().len, 20);
});

test('at() interpolates position and direction, clamped to the path', () => {
  const p = straight();
  const mid = p.at(5);
  assert.equal(mid.x, 5);
  assert.equal(mid.z, 0);
  assert.equal(mid.dx, 1);
  assert.equal(mid.dz, 0);

  const before = p.at(-5);
  assert.equal(before.x, 0);
  const after = p.at(99);
  assert.equal(after.x, 10);
});

test('corners carry curvature; straight runs do not', () => {
  assert.equal(straight().maxCurv(0, 10), 0);
  const k = corner().maxCurv(0, 20);
  assert.ok(k > 0, `expected a positive curvature at the corner, got ${k}`);
  assert.equal(corner().maxCurv(0, 5), 0, 'corner is outside the queried range');
});

test('project() finds the nearest arc length and distance', () => {
  const p = straight();
  const near = p.project(4, 3);
  assert.equal(near.s, 4);
  assert.equal(near.d, 3);

  // behind the start clamps to s = 0
  const behind = p.project(-5, 0);
  assert.equal(behind.s, 0);
  assert.equal(behind.d, 5);
});

test('speedLimit slows for a bend within the horizon', () => {
  const p = corner();
  const aLat = 6;
  const aBrake = 4;
  // no bend within 5 m of the start: full speed
  assert.equal(p.speedLimit(0, aLat, aBrake, 5, 40), 40);
  // the corner is 10 m ahead: it must be reachable from the current speed by braking
  const lim = p.speedLimit(0, aLat, aBrake, 30, 40);
  assert.ok(lim < 40 && lim > 0, `expected a reduced limit, got ${lim}`);
  // at the corner the limit is the bend limit itself
  const atCorner = p.speedLimit(10, aLat, aBrake, 1, 40);
  const kmax = p.maxCurv(0, 20);
  assert.ok(atCorner <= Math.sqrt(aLat / kmax) + 1e-6);
});

test('speedLimit never exceeds vMax', () => {
  assert.equal(straight().speedLimit(0, 6, 4, 30, 12), 12);
});
