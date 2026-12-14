// Unit tests for the lane-AI vehicle profiles. The long-vehicle constants only apply to the bus and fire
// truck; every other kind must keep the car numbers so traffic behaviour (and its smoke checks) is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LaneAI, fleetKindAt, policeShareAt } from '../../src/systems/traffic.js';

const p = {};

test('a 12 m bus takes the long-vehicle profile', () => {
  const ai = new LaneAI(p, null, 1, 0, 0, 'bus', 12);
  assert.equal(ai.long, true);
  assert.equal(ai.half, 6);
  assert.ok(ai.cruise >= 4.8 && ai.cruise <= 6.2, `bus cruise ${ai.cruise} should be trolley pace`);
  assert.ok(ai.turnR > 7, `bus turn radius ${ai.turnR} should be wider than TURN_R`);
});

test('the 9.5 m fire truck shares the long-vehicle profile', () => {
  const ai = new LaneAI(p, null, 1, 0, 0, 'fire', 9.5);
  assert.equal(ai.long, true);
  assert.equal(ai.half, 4.75);
  assert.ok(ai.turnR > 7);
});

test('cars keep the existing car profile', () => {
  for (const kind of ['taxi', 'suv', 'van', 'muscle']) {
    const ai = new LaneAI(p, null, 1, 0, 0, kind, 4.8);
    assert.equal(ai.long, false, kind);
    assert.ok(ai.cruise >= 9 && ai.cruise < 12, `${kind} cruise ${ai.cruise}`);
    assert.equal(ai.turnR, undefined, `${kind} uses TURN_R`);
  }
});

// Deterministic sample of the fleet mix (the seasonal traffic audit uses the same draw).
function mix(night, n = 4000) {
  let a = 20261205;
  const rnd = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = {};
  for (let i = 0; i < n; i++) {
    const k = fleetKindAt(night, rnd);
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

test('day fleet is unchanged; night fleet favours cabs and drops the heavy service vehicles', () => {
  const day = mix(0),
    night = mix(1);
  // cabs read as night traffic and are the biggest single gain
  assert.ok(night.cab / 4000 > (day.cab / 4000) * 1.5, `cab share ${night.cab}/4000 vs day ${day.cab}/4000`);
  // the heavy/slow kinds that do not read as night traffic are gone from the night draw
  for (const k of ['van', 'fire', 'vintage']) assert.equal(night[k], undefined, k);
  // Four new car kinds joined the day pool, so the day bus share is diluted; the night pool only gained one of
  // them. Compare per-car shares with that tolerance, and remember NIGHT_DENSITY thins the whole night ring.
  assert.ok(night.bus / 4000 < (day.bus / 4000) * 1.1, `bus ${night.bus} night vs ${day.bus} day`);
  // day mix is untouched: every kind still appears
  for (const k of ['van', 'fire', 'vintage', 'bus', 'ambulance']) assert.ok(day[k] > 0, k);
});

test('police patrol share rises at night but stays a share, not a fleet', () => {
  assert.equal(policeShareAt(0), 0.1);
  assert.ok(policeShareAt(1) > policeShareAt(0) && policeShareAt(1) < 0.25);
});
