// Pure tests for the interact arbiter's pick: the nearest available verb owns the key, a mission
// verb wins an exact tie, and anything without a finite distance is not a candidate at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickVerb } from '../../src/systems/interact.js';

const c = (kind, dist, extra = {}) => ({ kind, dist, prompt: `${kind} prompt`, ...extra });

test('no candidates means nobody owns the key', () => {
  assert.equal(pickVerb([]), null);
  assert.equal(pickVerb([null, undefined]), null);
});

test('the nearest candidate wins', () => {
  const car = c('car', 3.2),
    vault = c('vault', 1.4),
    ride = c('ride', 2.0);
  assert.equal(pickVerb([car, vault, ride]), vault);
  assert.equal(pickVerb([vault, ride, car]), vault);
});

test('a mission verb wins an exact tie, whatever the order', () => {
  const mission = c('mission', 2),
    vault = c('vault', 2);
  assert.equal(pickVerb([vault, mission]), mission);
  assert.equal(pickVerb([mission, vault]), mission);
});

test('a nearer vault still beats a mission verb', () => {
  assert.equal(pickVerb([c('mission', 3.9), c('vault', 1.2)]).kind, 'vault');
});

test('ties inside the prop kinds follow mission > vault > ride > car', () => {
  assert.equal(pickVerb([c('car', 2), c('ride', 2)]).kind, 'ride');
  assert.equal(pickVerb([c('ride', 2), c('vault', 2)]).kind, 'vault');
});

test('a candidate without a finite distance is ignored', () => {
  assert.equal(pickVerb([c('mission', NaN), c('car', Infinity)]), null);
  assert.equal(pickVerb([c('vault', undefined), c('car', 2.5)]).kind, 'car');
});

test('an unknown kind still competes on distance but never wins a tie', () => {
  assert.equal(pickVerb([c('mystery', 1), c('vault', 2)]).kind, 'mystery');
  assert.equal(pickVerb([c('mystery', 2), c('vault', 2)]).kind, 'vault');
});

test('the winner keeps its payload so the arbiter can dispatch it', () => {
  const hit = { vaultId: 7n };
  const verb = pickVerb([c('vault', 1, { hit })]);
  assert.equal(verb.hit, hit);
  assert.equal(verb.prompt, 'vault prompt');
});
