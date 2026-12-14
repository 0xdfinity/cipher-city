// Unit tests for the drift / hangtime readout state (src/systems/stunts.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { HangTimer, Readout, Stunts, HANG_MIN, SETTLE_HOLD } from '../../src/systems/stunts.js';

const DT = 1 / 60;
const fly = { wheels: 0, speed: 12, upright: true };
const ground = { wheels: 4, speed: 12, upright: true };

/** Run `n` steps of one sample; return every non-null landing result. */
function run(timer, n, sample) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = timer.step(DT, sample);
    if (r !== null) out.push(r);
  }
  return out;
}

test('a jump reports the time from takeoff to first lasting contact', () => {
  const t = new HangTimer();
  run(t, 10, ground);
  assert.deepEqual(run(t, 72, fly), []); // 1.2 s in the air
  assert.ok(Math.abs(t.live - 1.2) < 1e-9);
  const landed = run(t, 10, ground);
  assert.equal(landed.length, 1);
  assert.ok(Math.abs(landed[0] - 1.2) < 1e-9, `landed ${landed[0]}`);
  assert.equal(t.live, null);
});

test('curb hops under the threshold never show or land', () => {
  const t = new HangTimer();
  const n = Math.floor(HANG_MIN / DT) - 2;
  for (let k = 0; k < 5; k++) {
    for (let i = 0; i < n; i++) {
      t.step(DT, fly);
      assert.equal(t.live, null);
    }
    assert.deepEqual(run(t, 10, ground), []);
  }
});

test('a brief graze mid-air does not end the jump', () => {
  const t = new HangTimer();
  run(t, 40, fly);
  assert.deepEqual(run(t, 2, { ...fly, wheels: 1 }), []); // 33 ms touch < HANG_TOUCH
  run(t, 20, fly);
  const landed = run(t, 5, ground);
  assert.equal(landed.length, 1);
  assert.ok(Math.abs(landed[0] - 62 * DT) < 1e-9);
});

test('a car resting on its body or tumbling is not airborne', () => {
  const still = new HangTimer();
  run(still, 120, { wheels: 0, speed: 0, upright: false });
  assert.equal(still.live, null);
  assert.deepEqual(run(still, 5, ground), []);
  const roll = new HangTimer();
  run(roll, 30, fly);
  run(roll, 60, { ...fly, upright: false });
  assert.equal(roll.live, null);
  assert.deepEqual(run(roll, 5, ground), []);
});

test('readout settles, holds, and only calls a beaten earlier result a best', () => {
  const r = new Readout();
  r.settle(1.0);
  assert.equal(r.view().best, false); // first result is not a record
  r.tick(SETTLE_HOLD + 0.01);
  assert.equal(r.view().mode, 'off');
  r.settle(0.8);
  assert.equal(r.view().best, false);
  r.settle(1.5);
  assert.deepEqual(r.view(), { mode: 'settle', value: 1.5, best: true });
  assert.equal(r.records, 1);
});

test('drift holds a worthwhile slide and drops a scrap or a mid-slide exit', () => {
  const car = {
    curP: { x: 0, y: 0, z: 0 },
    curQ: { x: 0, z: 0 },
    body: { linvel: () => ({ x: 10, y: 0, z: 0 }) },
    wheelsInContact: () => 4,
  };
  const s = new Stunts();
  s.step(DT, car);
  s.frame(DT, 80);
  assert.equal(s.drift.view().mode, 'live');
  s.frame(DT, null);
  assert.deepEqual(s.drift.view(), { mode: 'settle', value: 80, best: false });
  s.frame(DT, 10);
  s.frame(DT, null);
  assert.equal(s.drift.view().mode, 'off');
  s.frame(DT, 90);
  s.step(DT, null); // got out mid-slide
  s.frame(DT, null);
  assert.equal(s.drift.view().mode, 'off');
});

test('a teleport mid-air cancels the jump', () => {
  const p = { x: 0, y: 5, z: 0 };
  let wheels = 0;
  const car = {
    curP: p,
    curQ: { x: 0, z: 0 },
    body: { linvel: () => ({ x: 10, y: 0, z: 0 }) },
    wheelsInContact: () => wheels,
  };
  const s = new Stunts();
  for (let i = 0; i < 60; i++) s.step(DT, car);
  assert.equal(s.hang.view().mode, 'live');
  p.x = 200;
  wheels = 4;
  for (let i = 0; i < 10; i++) s.step(DT, car);
  assert.equal(s.hang.view().mode, 'off');
});
