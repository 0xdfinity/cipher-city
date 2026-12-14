// Unit tests for runtime config parsing and the content re-exports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfig, ASSET, TUNE, PAL } from '../../src/core/config.js';

test('createConfig reads the test flag from a query string', () => {
  assert.equal(createConfig('').testMode, false);
  assert.equal(createConfig('?test=1').testMode, true);
  assert.equal(createConfig('test=1').testMode, true);
  assert.equal(createConfig('?foo=1&test=1').testMode, true);
  assert.equal(createConfig('?test=0').testMode, false);
  assert.equal(createConfig('?test=true').testMode, false);
});

test('config imports cleanly in Node (no browser globals)', () => {
  assert.equal(typeof ASSET, 'string');
  assert.ok(ASSET.endsWith('/'));
  assert.equal(typeof TUNE.walkSpeed, 'number');
  assert.equal(typeof PAL.asphalt, 'number');
});
