// The pad's reading of a guess: a crack, a denial, a seal-out, or an answer that says nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readGuess, codeInRange, MAX_ATTEMPTS } from '../../src/ui/vaultResult.js';

test('a correct guess is a crack and carries its loot', () => {
  const out = readGuess({ success: true, loot: 2500, attempts: 1 });
  assert.equal(out.kind, 'cracked');
  assert.equal(out.loot, 2500);
});

test('a crack whose loot could not be decrypted still counts as a crack', () => {
  const out = readGuess({ success: true, loot: null });
  assert.equal(out.kind, 'cracked');
  assert.equal(out.loot, null);
});

test('a bigint loot (chain) reads as a number', () => {
  assert.equal(readGuess({ success: true, loot: 1234n }).loot, 1234);
});

test('an undecrypted answer costs nothing', () => {
  for (const data of [{ success: null }, {}, null, undefined, { success: undefined }]) {
    const out = readGuess(data, 2);
    assert.equal(out.kind, 'unknown');
    assert.equal(out.attemptsLeft, 2);
  }
});

test('a wrong guess leaves the remaining attempts', () => {
  const out = readGuess({ success: false, attempts: 1 }, MAX_ATTEMPTS);
  assert.equal(out.kind, 'denied');
  assert.equal(out.attemptsLeft, 2);
});

test('without an attempt count the pad counts down itself', () => {
  assert.equal(readGuess({ success: false }, 3).attemptsLeft, 2);
  assert.equal(readGuess({ success: false }, 1).kind, 'sealed');
});

test('the third wrong guess seals the player out and reports the stake', () => {
  const out = readGuess({ success: false, attempts: 3, penalty: 100 });
  assert.equal(out.kind, 'sealed');
  assert.equal(out.penalty, 100);
  assert.equal(out.attemptsLeft, 0);
});

test('a penalty in the answer seals the player out even without a count', () => {
  const out = readGuess({ success: false, penalty: 0 });
  assert.equal(out.kind, 'sealed');
  assert.equal(out.penalty, 0);
});

test('a zero success bit is a wrong guess, not an unknown', () => {
  assert.equal(readGuess({ success: 0 }).kind, 'denied');
  assert.equal(readGuess({ correct: 'false' }).kind, 'denied');
});

test('codes live in one byte', () => {
  assert.equal(codeInRange('042'), true);
  assert.equal(codeInRange('255'), true);
  assert.equal(codeInRange('000'), true);
  assert.equal(codeInRange('256'), false);
  assert.equal(codeInRange('999'), false);
  assert.equal(codeInRange('12a'), false);
  assert.equal(codeInRange(''), false);
});
