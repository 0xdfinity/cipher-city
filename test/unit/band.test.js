// Unit tests for the pure street cross-section helpers in world/band.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { acrossStreet, ZONE, MEDIAN_MIN, MEDIAN_MAX } from '../../src/world/band.js';
import { WALK_W } from '../../src/world/dims.js';

test('acrossStreet spans both walks and the street body', () => {
  assert.equal(acrossStreet(10, 2, 3), 25);
  assert.equal(acrossStreet(0, 0, 0), 0);
  assert.ok(Math.abs(acrossStreet(5.5, 1.2, 1.2) - 13.4) < 1e-9);
});

test('the band zones are ordered from edge line to frontage', () => {
  const order = [ZONE.edgeLine, ZONE.kerb, ZONE.furniture, ZONE.wide, ZONE.walk, ZONE.frontage];
  for (let i = 1; i < order.length; i++) assert.ok(order[i - 1] < order[i], `zone ${i} out of order`);
  assert.equal(ZONE.frontage, WALK_W - 0.55);
});

test('median limits are sane', () => {
  assert.ok(MEDIAN_MIN > 0);
  assert.ok(MEDIAN_MAX > MEDIAN_MIN);
  assert.equal(MEDIAN_MIN, 2 * WALK_W);
});
