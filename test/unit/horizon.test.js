// Unit tests for the distant horizon band's pure, deterministic height helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hillHeight, skylineHeight, FOG, HAZE, LAND } from '../../src/world/horizon.js';

test('fog and haze constants are sane and day/night ordered', () => {
  assert.ok(FOG.dayNear > 0 && FOG.dayFar > FOG.dayNear);
  assert.ok(FOG.nightNear > 0 && FOG.nightFar > FOG.nightNear);
  assert.equal(typeof HAZE.day, 'number');
  assert.equal(typeof HAZE.night, 'number');
});

test('hillHeight is finite and deterministic across the land patch', () => {
  for (let i = 0; i <= 20; i++) {
    for (let j = 0; j <= 10; j++) {
      const u = (i / 20 - 0.5) * LAND.width;
      const v = (j / 10 - 0.5) * LAND.depth;
      const h = hillHeight(u, v);
      assert.ok(Number.isFinite(h));
      assert.ok(h >= 0);
      assert.equal(h, hillHeight(u, v));
    }
  }
});

test('the far shoreline is at water level and the headland rises at the bridge cut', () => {
  // v = -depth/2 is the near (player-facing) waterline.
  assert.equal(hillHeight(0, -LAND.depth / 2), 0);
  // The bridge cut sits 260 m inland of the land centre: hills there are far above the deck (34 m).
  assert.ok(hillHeight(0, -260) > 60);
  // The headland buries the last stretch of deck (the cut itself would be at v = -260).
  assert.ok(hillHeight(0, -260) > 34);
  assert.ok(hillHeight(0, -350) > 34);
});

test('skyline peaks at its clustered downtown and falls away from it', () => {
  const peak = skylineHeight(140, 170);
  assert.ok(peak > skylineHeight(-900, 170));
  assert.ok(peak > skylineHeight(140, -300));
  assert.ok(skylineHeight(0, 0) > 0);
});
