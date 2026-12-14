// Headless Rapier tests for the physics adapter. Rapier's compat build runs in Node, so the
// ground/raycast helpers and the fixed-step accumulator can be exercised without a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { initPhysics, addTrimesh, groundY, rayToi, stepPhysics, phys, groups, G, ALL } from '../../src/core/physics.js';

test('collision-group packing keeps member and filter in their halves', () => {
  const g = groups(G.PED, ALL & ~G.PED);
  assert.equal((g >>> 16) & 0xffff, G.PED);
  assert.equal(g & 0xffff, ALL & ~G.PED);
  assert.equal(groups(0x1, 0x2), (0x1 << 16) | 0x2);
});

test('the physics world, ground rays and step accumulator work headlessly', async (t) => {
  await initPhysics();
  assert.ok(phys.world, 'world exists after initPhysics');

  // A 20 x 20 m ground sheet at y = 0.
  const positions = new Float32Array([-10, 0, -10, 10, 0, -10, 10, 0, 10, -10, 0, 10]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  addTrimesh(positions, indices);
  phys.world.step(); // build the query structures

  await t.test('groundY finds the ground from above and reports nothing from below', () => {
    const y = groundY(0, 0, 10, 20);
    assert.ok(y !== null && Math.abs(y) < 1e-4, `expected ~0, got ${y}`);
    assert.equal(groundY(20, 20, 10, 20), null, 'outside the sheet');
  });

  await t.test('rayToi returns the hit distance and -1 on a miss', () => {
    const down = rayToi(0, 10, 0, 0, -1, 0, 20, G.STATIC);
    assert.ok(Math.abs(down - 10) < 1e-4, `expected 10, got ${down}`);
    const up = rayToi(0, 10, 0, 0, 1, 0, 20, G.STATIC);
    assert.equal(up, -1);
  });

  await t.test('stepPhysics accumulates fixed steps and clamps catch-up', () => {
    phys.acc = 0;
    let steps = 0;
    const pre = () => {
      steps++;
    };
    assert.equal(stepPhysics(0.001, pre), 0, 'a sub-step does not advance the world');
    assert.ok(phys.alpha > 0 && phys.alpha < 1);
    const n = stepPhysics(0.02, pre);
    assert.ok(n >= 1 && n <= 4, `expected 1-4 steps, got ${n}`);
    assert.equal(steps, n, 'preStep runs once per fixed step');
    // a huge frame is clamped rather than simulating unbounded catch-up
    phys.acc = 0;
    const capped = stepPhysics(10, pre);
    assert.ok(capped <= 4, `expected <= 4 steps, got ${capped}`);
  });
});
