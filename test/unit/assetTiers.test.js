// The `boot` asset tier (tools/asset-tiers.json) must match what boot actually prefetches.
// src/core/prefetch.js is the source of truth; this test fails when the two drift apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { bootAssetUrls } from '../../src/core/prefetch.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tiers = JSON.parse(readFileSync(path.join(ROOT, 'tools/asset-tiers.json'), 'utf8'));
const boot = tiers.tiers?.boot;

test('asset-tier manifest defines a boot tier', () => {
  assert.ok(boot, 'tools/asset-tiers.json must define tiers.boot');
  assert.ok(Array.isArray(boot.city) && boot.city.length > 0, 'boot.city must be a non-empty array');
  assert.ok(Array.isArray(boot.rest) && boot.rest.length > 0, 'boot.rest must be a non-empty array');
});

test('boot tier city files match bootAssetUrls().city', () => {
  assert.deepEqual(
    [...boot.city].sort(),
    [...bootAssetUrls().city].sort(),
    'tools/asset-tiers.json boot.city and src/core/prefetch.js bootAssetUrls().city disagree',
  );
});

test('boot tier rest files match bootAssetUrls().rest', () => {
  assert.deepEqual(
    [...boot.rest].sort(),
    [...bootAssetUrls().rest].sort(),
    'tools/asset-tiers.json boot.rest and src/core/prefetch.js bootAssetUrls().rest disagree',
  );
});

test('boot tier has no duplicate files', () => {
  const files = [...boot.city, ...boot.rest];
  assert.equal(new Set(files).size, files.length, 'a boot file is listed more than once');
});

test('the pages tier serves every asset the HUD stylesheet asks the origin for', () => {
  // hud.css references /assets/gt-gpu/... by absolute path, so those files must exist on the Pages
  // origin; everything else goes through VITE_ASSET_BASE. This catches a new @font-face without a
  // matching tier entry (the Pages build would silently fall back to a system font).
  const css = readFileSync(path.join(ROOT, 'src/ui/hud.css'), 'utf8');
  const listed = new Set(tiers.tiers?.pages?.rest ?? []);
  const refs = [...css.matchAll(/url\('\/(assets\/gt-gpu\/[^']+)'\)/g)].map((m) => m[1].replace('assets/gt-gpu/', ''));
  assert.ok(refs.length > 0, 'no asset URLs found in hud.css; update this test if the stylesheet changed');
  for (const ref of refs) assert.ok(listed.has(ref), `hud.css references ${ref}, missing from the pages tier`);
});
