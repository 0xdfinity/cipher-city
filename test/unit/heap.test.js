// Unit tests for the binary min-heap used by the street-graph searches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MinHeap } from '../../src/utils/heap.js';

test('pops pairs in ascending key order', () => {
  const heap = new MinHeap();
  for (const [k, v] of [
    [5, 'e'],
    [1, 'a'],
    [3, 'c'],
    [2, 'b'],
    [4, 'd'],
  ])
    heap.push(k, v);
  assert.equal(heap.size, 5);
  assert.deepEqual(heap.pop(), [1, 'a']);
  assert.deepEqual(heap.pop(), [2, 'b']);
  assert.deepEqual(heap.pop(), [3, 'c']);
  assert.deepEqual(heap.pop(), [4, 'd']);
  assert.deepEqual(heap.pop(), [5, 'e']);
  assert.equal(heap.size, 0);
  assert.equal(heap.pop(), undefined);
});

test('handles equal keys without losing entries', () => {
  const heap = new MinHeap();
  heap.push(2, 'first');
  heap.push(2, 'second');
  heap.push(1, 'low');
  assert.equal(heap.pop()[1], 'low');
  const rest = [heap.pop()[1], heap.pop()[1]].sort();
  assert.deepEqual(rest, ['first', 'second']);
});

test('pops the current minimum through interleaved pushes', () => {
  // Later pushes may be smaller than values already popped, so the sequence of pops is not
  // globally sorted. Each pop must instead equal the minimum of the values still in the heap.
  const heap = new MinHeap();
  const live = [];
  const expectPop = () => {
    const min = Math.min(...live);
    const got = heap.pop();
    assert.equal(got[0], min, 'popped the wrong key');
    live.splice(live.indexOf(min), 1);
  };
  for (let i = 0; i < 200; i++) {
    const key = (i * 37) % 101;
    heap.push(key, i);
    live.push(key);
    if (i % 3 === 0) expectPop();
  }
  while (live.length) expectPop();
  assert.equal(heap.size, 0);
});

test('negative and floating-point keys compare correctly', () => {
  const heap = new MinHeap();
  for (const k of [0.5, -3, 1e-9, -0.25, 2]) heap.push(k, String(k));
  const order = [];
  while (heap.size) order.push(heap.pop()[0]);
  assert.deepEqual(order, [-3, -0.25, 1e-9, 0.5, 2]);
});
