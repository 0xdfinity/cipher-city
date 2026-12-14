// Unit tests for the event bus that carries cross-system signals.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Events } from '../../src/utils/events.js';

test('delivers arguments to every listener in registration order', () => {
  const bus = new Events();
  const seen = [];
  bus.on('hit', (...args) => seen.push(['a', ...args]));
  bus.on('hit', (...args) => seen.push(['b', ...args]));
  bus.emit('hit', 1, 'two', { three: 3 });
  assert.deepEqual(seen, [
    ['a', 1, 'two', { three: 3 }],
    ['b', 1, 'two', { three: 3 }],
  ]);
});

test('unknown events are a no-op', () => {
  const bus = new Events();
  assert.doesNotThrow(() => bus.emit('nobody-listens', 1));
});

test('events are independent', () => {
  const bus = new Events();
  let a = 0;
  let b = 0;
  bus.on('a', () => {
    a++;
  });
  bus.on('b', () => {
    b++;
  });
  bus.emit('a');
  assert.equal(a, 1);
  assert.equal(b, 0);
});

test('a listener that emits during dispatch does not corrupt the current dispatch', () => {
  const bus = new Events();
  const order = [];
  bus.on('outer', () => {
    order.push('outer-1');
    bus.emit('inner');
    order.push('outer-2');
  });
  bus.on('inner', () => order.push('inner'));
  bus.emit('outer');
  assert.deepEqual(order, ['outer-1', 'inner', 'outer-2']);
});
