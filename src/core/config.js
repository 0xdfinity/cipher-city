// Runtime configuration and backwards-compatible content exports.
//
// Content lives in src/content/; it is re-exported here as the single configuration surface for
// runtime code. This module has no browser side effects, so it can be imported by Node tests.
export { PAL, VICTORIAN, DOWNTOWN, TOWER } from '../content/palette.js';
export { TUNE } from '../content/tuning.js';

/**
 * Parse runtime flags from a URL query string.
 * @param {string} [search] Query string, with or without the leading `?`.
 * @returns {{ testMode: boolean, debug: boolean }} Runtime flags.
 */
export function createConfig(search = '') {
  const params = new URLSearchParams(search);
  return { testMode: params.get('test') === '1', debug: params.get('debug') === '1' };
}

// Test mode and debug remain module-level constants for the existing call sites. New code should
// take the flags it needs as a dependency instead of reading the URL again.
const defaultSearch = typeof location !== 'undefined' ? location.search : '';
const defaultConfig = createConfig(defaultSearch);
export const TEST_MODE = defaultConfig.testMode;
export const DEBUG = defaultConfig.debug;

// Asset origin. `VITE_ASSET_BASE` lets a deployment serve the 732 MB asset set from a CDN or a
// sibling path instead of next to index.html. Node imports fall back to the default.
const assetBase = import.meta.env?.VITE_ASSET_BASE ?? '/assets/gt-gpu/';
export const ASSET = assetBase.endsWith('/') ? assetBase : assetBase + '/';
