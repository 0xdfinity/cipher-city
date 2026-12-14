// The run-over beat: a fast, dead-on car strike scoops and skids instead of cleanly launching someone.
import test from 'node:test';
import assert from 'node:assert/strict';

import { HitReaction, isRunoverHit, RUNOVER_MIN_SPEED } from '../../src/entities/hitreaction.js';

const DT = 1 / 60;
const dummy = { vx: 0, vy: 0, vz: 0 };

function simulate(speed) {
  const hr = new HitReaction(dummy, 0, 0, false, { runover: true, speed, dirX: 1, dirZ: 0 });
  const pos = { x: 0, y: 0, z: 0 };
  const phases = [hr.phase];
  let t = 0;
  while (!hr.done && t < 20) {
    hr.step(
      DT,
      pos,
      () => 0,
      () => false,
    );
    t += DT;
    if (hr.phase !== phases[phases.length - 1]) phases.push(hr.phase);
  }
  return { hr, pos, t, phases };
}

test('run-over needs speed and a near-centre hit; a side clip and a slow nudge do not qualify', () => {
  const hw = 1.38; // a muscle car's half width plus the body radius
  assert.equal(isRunoverHit(8, 0, hw), true);
  assert.equal(isRunoverHit(20, hw * 0.5, hw), true);
  assert.equal(isRunoverHit(8, hw * 0.8, hw), false, 'a glancing side clip keeps the launch');
  assert.equal(isRunoverHit(RUNOVER_MIN_SPEED - 0.1, 0, hw), false, 'a slow nudge is not a run-over');
});

test('run-over phase order is scoop -> air -> scrape -> down -> up -> done', () => {
  const { phases, hr } = simulate(8);
  for (const phase of ['scoop', 'air', 'scrape', 'down', 'up', 'done'])
    assert.ok(phases.includes(phase), `missing ${phase}`);
  assert.ok(phases.indexOf('scoop') < phases.indexOf('air'));
  assert.ok(phases.indexOf('air') < phases.indexOf('scrape'));
  assert.ok(phases.indexOf('scrape') < phases.indexOf('down'));
  assert.ok(phases.indexOf('down') < phases.indexOf('up'));
  assert.equal(hr.phase, 'done');
});

test('a faster strike travels further, lies longer and still stays a low arc', () => {
  const slow = simulate(8);
  const fast = simulate(20);
  assert.ok(fast.hr.downT > slow.hr.downT, 'down time scales with speed');
  assert.ok(fast.hr.dist > slow.hr.dist, 'a 20 m/s strike skids further than 8 m/s');
  assert.ok(fast.hr.peakY - fast.hr.originY > slow.hr.peakY - slow.hr.originY, 'peak rises with speed');
  // both are far below the ~3.4 m peak of the old launch at 8 m/s, let alone the 45 m arc at 15 m/s
  assert.ok(slow.hr.peakY - slow.hr.originY < 1.2, '8 m/s run-over stays low');
  assert.ok(fast.hr.peakY - fast.hr.originY < 2.0, '20 m/s run-over stays low');
});

test('the get-up is shakier and longer than a clean landing, and pose rolls only during the skid/get-up', () => {
  const { hr } = simulate(8);
  assert.ok(hr.upT > 0.45, 'run-over get-up is longer than the 0.45 s launch get-up');
  // replay and sample the roll while in scrape/up
  const r = new HitReaction(dummy, 0, 0, false, { runover: true, speed: 8, dirX: 1, dirZ: 0 });
  const pos = { x: 0, y: 0, z: 0 };
  let rolled = false;
  for (let i = 0; i < 900 && !r.done; i++) {
    r.step(
      DT,
      pos,
      () => 0,
      () => false,
    );
    if ((r.phase === 'scrape' || r.phase === 'up') && Math.abs(r.roll()) > 1e-6) rolled = true;
    if (r.phase === 'down') assert.equal(r.roll(), 0);
  }
  assert.equal(rolled, true, 'the skid / get-up shows a light roll');
});
