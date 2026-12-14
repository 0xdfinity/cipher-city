// Unit tests for the pure helpers in src/utils/math.js.
// These lock down the small deterministic functions the simulation relies on, so a refactor
// can move them without changing behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hash01, clamp, damp, angDiff, seeded, pointInPoly } from '../../src/utils/math.js';

test('hash01 is deterministic and stays in [0, 1)', () => {
  for (const n of [0, 1, 2.5, -7, 1e6, 1e-3]) {
    const a = hash01(n);
    assert.equal(a, hash01(n), `hash01(${n}) must be stable`);
    assert.ok(a >= 0 && a < 1, `hash01(${n}) = ${a} outside [0, 1)`);
  }
  assert.notEqual(hash01(1), hash01(2));
});

test('clamp bounds on both sides and passes values through', () => {
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(11, 0, 10), 10);
  assert.equal(clamp(4, 0, 10), 4);
  assert.equal(clamp(0, 0, 10), 0);
  assert.equal(clamp(10, 0, 10), 10);
});

test('damp moves toward the target and is frame-rate independent', () => {
  const a = damp(0, 10, 4, 1 / 60);
  assert.ok(a > 0 && a < 10, 'one step lands between start and target');
  assert.ok(damp(0, 10, 4, 0.5) > a, 'a longer step moves further');
  assert.ok(Math.abs(damp(10, 10, 4, 1 / 60) - 10) < 1e-12, 'at target stays at target');
  // two half-steps match one full step closely enough for gameplay tuning
  const two = damp(damp(0, 10, 4, 0.5), 10, 4, 0.5);
  assert.ok(Math.abs(two - damp(0, 10, 4, 1)) < 0.2);
});

test('angDiff wraps to the shortest signed angle', () => {
  const cases = [
    [0, 0, 0],
    [0, Math.PI / 2, Math.PI / 2],
    [0, (3 * Math.PI) / 2, -Math.PI / 2],
    [Math.PI, -Math.PI, 0],
    [-0.1, 0.1, 0.2],
  ];
  for (const [a, b, expected] of cases) {
    const d = angDiff(a, b);
    assert.ok(Math.abs(d - expected) < 1e-9, `angDiff(${a}, ${b}) = ${d}, expected ${expected}`);
    assert.ok(d > -Math.PI - 1e-9 && d <= Math.PI + 1e-9, 'result stays in (-pi, pi]');
  }
});

test('seeded produces a repeatable stream in [0, 1)', () => {
  const a = seeded(42);
  const b = seeded(42);
  for (let i = 0; i < 100; i++) {
    const v = a();
    assert.equal(v, b(), `stream diverged at sample ${i}`);
    assert.ok(v >= 0 && v < 1, `sample ${v} outside [0, 1)`);
  }
  const c = seeded(43);
  assert.notEqual(seeded(42)(), c(), 'different seeds start differently');
});

test('pointInPoly handles inside, outside and concave shapes', () => {
  const square = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];
  assert.equal(pointInPoly(5, 5, square), true);
  assert.equal(pointInPoly(15, 5, square), false);
  assert.equal(pointInPoly(-1, 5, square), false);

  // U-shape: the notch between the arms is outside.
  const u = [
    [0, 0],
    [3, 0],
    [3, 2],
    [7, 2],
    [7, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];
  assert.equal(pointInPoly(5, 5, u), true, 'base of the U');
  assert.equal(pointInPoly(5, 1, u), false, 'notch is outside');
});
