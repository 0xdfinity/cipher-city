// The vehicle contact-shadow air timer (blobAirStep in src/entities/vehicle.js): the blob fades once a car is
// airborne or flipped, a single wheel touching mid-flight does not bring it back, short bumps never strobe it,
// and it returns only after the car has settled upright on its wheels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { blobAirStep, BLOB_AIR_HOLD, BLOB_LAND_SETTLE } from '../../src/entities/vehicle.js';

const DT = 1 / 60;
// world y of the chassis up axis
const LEVEL = 1;
const TILTED = 0.85;
const ROOF = -1;
const fresh = () => ({ airT: 0, landT: 0, blobFade: 1 });
const run = (s, steps, inContact, upY = LEVEL) => {
  for (let i = 0; i < steps; i++) blobAirStep(s, inContact, upY, DT);
  return s;
};

test('a short unload within the hold never dims the blob', () => {
  const s = fresh();
  for (let k = 0; k < 20; k++) {
    run(s, 5, 1); // ~0.08 s on one wheel over a kerb or bump
    assert.equal(s.blobFade, 1);
    run(s, 10, 4);
    assert.equal(s.airT, 0);
  }
});

test('a level car on two wheels (rolling off a kerb) holds the blob', () => {
  const s = run(fresh(), 30, 2);
  assert.equal(s.airT, 0);
  assert.equal(s.blobFade, 1);
});

test('an airborne car fades out within 0.3 s even if one wheel keeps flickering contact', () => {
  const s = fresh();
  for (let i = 0; i < 18; i++) blobAirStep(s, i % 3 === 0 ? 1 : 0, LEVEL, DT); // 0.3 s, a wheel touching every 3rd step
  assert.ok(s.airT > BLOB_AIR_HOLD, 'one wheel must not reset the air timer');
  assert.equal(s.blobFade, 0);
});

test('a car tipped up on two wheels fades', () => {
  const s = run(fresh(), 18, 2, TILTED);
  assert.equal(s.blobFade, 0);
});

test('two wheels after a flight do not bring the blob back', () => {
  const s = run(fresh(), 30, 0);
  run(s, 60, 2);
  assert.equal(s.blobFade, 0);
});

test('a flipped car keeps the blob off even with wheels reporting contact', () => {
  const s = run(fresh(), 120, 4, ROOF);
  assert.equal(s.blobFade, 0);
  assert.ok(s.airT > 1.9);
});

test('after a flight the blob returns only once the landing has settled, then fades in', () => {
  const s = run(fresh(), 60, 0);
  assert.equal(s.blobFade, 0);
  // touchdown bounce: grounded for less than the settle time, then airborne again
  run(s, Math.floor(BLOB_LAND_SETTLE / DT) - 2, 4);
  assert.ok(s.airT > 0, 'still airborne during the settle');
  run(s, 3, 0);
  assert.equal(s.blobFade, 0);
  // settled landing
  run(s, Math.ceil(BLOB_LAND_SETTLE / DT) + 1, 4);
  assert.equal(s.airT, 0);
  run(s, 12, 4);
  assert.equal(s.blobFade, 1);
});
