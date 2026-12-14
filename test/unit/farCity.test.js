// Unit tests for the Kenney far-city planner (pure layout; no assets are loaded here).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planFarCity,
  estimateTriangles,
  PLACE,
  MAX_FAR_TRIS,
  TOWER_VARIANTS,
  MID_VARIANTS,
  LOW_VARIANTS,
  VARIANT_TRIS,
} from '../../src/world/farCity.js';

const byRole = (plan, role) => plan.filter((p) => p.role === role);

test('the placement plan is deterministic for a seed', () => {
  assert.deepEqual(planFarCity(), planFarCity());
  assert.deepEqual(planFarCity({ seed: 7 }), planFarCity({ seed: 7 }));
  assert.notDeepEqual(planFarCity({ seed: 7 }), planFarCity({ seed: 8 }));
});

test('the plan has the requested role counts and known variants', () => {
  const plan = planFarCity({ towers: 5, mid: 7, low: 9 });
  assert.equal(plan.length, 21);
  assert.equal(byRole(plan, 'tower').length, 5);
  assert.equal(byRole(plan, 'mid').length, 7);
  assert.equal(byRole(plan, 'low').length, 9);
  for (const p of byRole(plan, 'tower')) assert.ok(TOWER_VARIANTS.includes(p.variant));
  for (const p of byRole(plan, 'mid')) assert.ok(MID_VARIANTS.includes(p.variant));
  for (const p of byRole(plan, 'low')) assert.ok(LOW_VARIANTS.includes(p.variant));
  for (const p of plan) assert.ok(VARIANT_TRIS[p.variant] > 0);
});

test('placements stay on the far-shore land patch and have sane dimensions', () => {
  for (const p of planFarCity()) {
    assert.ok(p.u >= -PLACE.uHalf && p.u <= PLACE.uHalf);
    assert.ok(p.v >= PLACE.vMin && p.v <= PLACE.vMax);
    assert.ok(p.height > 0);
    assert.ok(p.width >= PLACE.width[0] && p.width <= PLACE.width[1]);
    assert.ok(p.tint >= PLACE.tint[0] && p.tint <= PLACE.tint[1]);
    assert.ok(Math.abs(p.yaw) <= PLACE.yawJitter);
  }
});

test('downtown towers cluster and rise above the low-rise edge', () => {
  const plan = planFarCity();
  const dist = (p) => Math.hypot(p.u - PLACE.cluster.u, p.v - PLACE.cluster.v);
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const towers = byRole(plan, 'tower');
  const low = byRole(plan, 'low');
  assert.ok(mean(towers.map(dist)) < mean(low.map(dist)));
  assert.ok(mean(towers.map((p) => p.height)) > mean(low.map((p) => p.height)));
});

test('the default plan fits the far-city triangle budget', () => {
  const tris = estimateTriangles(planFarCity());
  assert.ok(tris <= MAX_FAR_TRIS, `${tris} > ${MAX_FAR_TRIS}`);
});
