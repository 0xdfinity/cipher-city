// A crack only pays what the chain actually moved, and never more than the ceiling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lootToCash, MAX_VAULT_PAYOUT } from '../../src/web3/loot.js';

test('demo loot pays its dollar amount', () => {
  assert.equal(lootToCash(2500), 2500);
  assert.equal(lootToCash('8000'), 8000);
});

test('chain loot (a bigint) pays whole dollars', () => {
  assert.equal(lootToCash(1234n), 1234);
});

test('nothing to pay is zero, not NaN', () => {
  assert.equal(lootToCash(null), 0);
  assert.equal(lootToCash(undefined), 0);
  assert.equal(lootToCash(0), 0);
  assert.equal(lootToCash(-5), 0);
  assert.equal(lootToCash(''), 0);
  assert.equal(lootToCash('abc'), 0);
  assert.equal(lootToCash(true), 0);
  assert.equal(lootToCash({}), 0);
});

test('fractions pay the whole dollars below them', () => {
  assert.equal(lootToCash(2500.9), 2500);
});

test('an arbitrary 64-bit win pays the ceiling, not a 19-digit payout', () => {
  assert.equal(lootToCash(2n ** 64n - 1n), MAX_VAULT_PAYOUT);
  assert.equal(lootToCash(MAX_VAULT_PAYOUT + 1), MAX_VAULT_PAYOUT);
  assert.equal(lootToCash(MAX_VAULT_PAYOUT), MAX_VAULT_PAYOUT);
});
