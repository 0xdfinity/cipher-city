// The looted ledger: a cracked vault is remembered across reloads, per account, and a bust
// clears it so the city can be worked again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedger, installVaultLedger, LEDGER_KEY } from '../../src/systems/vaultLedger.js';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => void data.set(k, String(v)),
    data,
  };
}

/** Minimal event bus with the two methods installVaultLedger uses. */
function bus() {
  const listeners = new Map();
  return {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    emit(name, payload) {
      for (const fn of listeners.get(name) ?? []) fn(payload);
    },
  };
}

test('a recorded crack is remembered, whatever the id type', () => {
  const ledger = createLedger(memoryStorage());
  assert.equal(ledger.has(7), false);
  ledger.add(7);
  ledger.add(7n);
  assert.equal(ledger.has(7), true);
  assert.equal(ledger.has('7'), true);
  assert.equal(ledger.size, 1);
  assert.deepEqual(ledger.list(), ['7']);
});

test('the record survives a reload', () => {
  const storage = memoryStorage();
  createLedger(storage).add(42);
  assert.equal(createLedger(storage).has(42), true);
});

test('a bust clears the record', () => {
  const storage = memoryStorage();
  const ledger = createLedger(storage);
  ledger.add(1);
  ledger.add(2);
  ledger.clear();
  assert.equal(ledger.size, 0);
  assert.equal(createLedger(storage).has(1), false);
});

test('each account keeps its own cracks', () => {
  const storage = memoryStorage();
  const mine = createLedger(storage, '0xAAA');
  const theirs = createLedger(storage, '0xbbb');
  mine.add(5);
  assert.equal(mine.has(5), true);
  assert.equal(theirs.has(5), false);
  assert.equal(createLedger(storage, '0xaaa').has(5), true);
});

test('an account that connects later switches slot without losing either record', () => {
  const storage = memoryStorage();
  let account = null;
  const ledger = createLedger(storage, () => account);
  ledger.add(1); // shared slot
  account = '0xABC';
  assert.equal(ledger.has(1), false);
  ledger.add(2);
  account = null;
  assert.equal(ledger.has(1), true);
  assert.equal(ledger.has(2), false);
});

test('corrupt storage starts empty instead of locking every vault', () => {
  const storage = memoryStorage();
  storage.setItem(LEDGER_KEY, '{not json');
  const ledger = createLedger(storage);
  assert.equal(ledger.size, 0);
  ledger.add(3);
  assert.equal(ledger.has(3), true);
});

test('a storage that throws still works for the page load', () => {
  const broken = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('denied');
    },
  };
  const ledger = createLedger(broken);
  ledger.add(9);
  assert.equal(ledger.has(9), true);
});

test('install records cracks and runs the reset hook on a bust', () => {
  const events = bus();
  const game = { events };
  let resets = 0;
  const ledger = installVaultLedger(game, { onReset: () => (resets += 1) });
  assert.equal(game.vaultLedger, ledger);
  events.emit('vaultCracked', { vaultId: 9001 });
  events.emit('vaultCracked', { vaultId: null });
  assert.deepEqual(ledger.list(), ['9001']);
  events.emit('captured');
  assert.equal(ledger.size, 0);
  assert.equal(resets, 1);
});
