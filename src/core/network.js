// Network-aware boot profile.
//
// One decision, made once per visit: does this connection get the full boot payload or the
// lite one (mission-critical assets only, everything else deferred until after the loading
// screen)? The inputs are the Network Information API hints and the device's memory class;
// nothing is persisted, so a fast visit after a slow one starts clean. ?full=1 / ?lite=1
// override detection for that visit.
//
// The service worker cache is deliberately not an input: it may hold a warm copy of the
// assets, but it is quota-managed and evictable, so a slow link must not assume it.
//
// This module reads navigator/location only when called (never at import time), so Node
// tests can import it and pass their own values.

/** Effective connection types that count as slow. */
const SLOW_TYPES = new Set(['slow-2g', '2g', '3g']);
/** Downlink (Mbps) below which a connection is treated as slow. */
export const SLOW_DOWNLINK_MBPS = 1.5;
/** Device memory (GB) at or below which the lite profile is used even without a connection hint. */
export const LOW_MEMORY_GB = 2;

/**
 * Decide the boot profile from explicit inputs.
 *
 * Precedence: ?full=1, ?lite=1, Data Saver, effective connection type, downlink, device
 * memory. A missing connection object (Safari, Firefox) falls through to full unless the
 * device reports very little memory.
 *
 * @param {Object} [env]
 * @param {string} [env.search] Query string, with or without the leading `?`.
 * @param {{ effectiveType?: string, saveData?: boolean, downlink?: number }|null} [env.connection]
 *   navigator.connection (Network Information API).
 * @param {number} [env.deviceMemory] navigator.deviceMemory in GB; 0 when unknown.
 * @returns {{ profile: 'lite'|'full', reason: string }}
 */
export function decide({ search = '', connection = null, deviceMemory = 0 } = {}) {
  const params = new URLSearchParams(search);
  if (params.get('full') === '1') return { profile: 'full', reason: 'manual override ?full=1' };
  if (params.get('lite') === '1') return { profile: 'lite', reason: 'manual override ?lite=1' };
  if (connection?.saveData) return { profile: 'lite', reason: 'Data Saver is on' };
  const type = connection?.effectiveType;
  if (SLOW_TYPES.has(type)) return { profile: 'lite', reason: `effective connection type ${type}` };
  const downlink = Number(connection?.downlink) || 0;
  if (downlink > 0 && downlink < SLOW_DOWNLINK_MBPS) {
    return { profile: 'lite', reason: `downlink ${downlink} Mbps below ${SLOW_DOWNLINK_MBPS} Mbps` };
  }
  const memory = Number(deviceMemory) || 0;
  if (memory > 0 && memory <= LOW_MEMORY_GB) return { profile: 'lite', reason: `device memory ${memory} GB` };
  if (!connection && memory === 0) return { profile: 'full', reason: 'no network hints available' };
  return { profile: 'full', reason: 'fast network' };
}

let cached = null;

/**
 * The current visit's decision, read from the live navigator/location once and memoised
 * (a query string cannot change without a reload). Pass `env` to evaluate explicit values
 * instead, without touching the cache.
 * @param {Parameters<typeof decide>[0]} [env]
 * @returns {{ profile: 'lite'|'full', reason: string }}
 */
export function detect(env) {
  if (env) return decide(env);
  if (!cached) {
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    cached = decide({
      search: typeof location !== 'undefined' ? location.search : '',
      connection: nav?.connection ?? null,
      deviceMemory: Number(nav?.deviceMemory) || 0,
    });
  }
  return cached;
}

/**
 * Boot profile for this visit: 'lite' on a slow connection (or with ?lite=1), else 'full'.
 * @returns {'lite'|'full'}
 */
export function profile() {
  return detect().profile;
}

/**
 * Why the profile was chosen, for the loading card and logs.
 * @returns {string}
 */
export function profileReason() {
  return detect().reason;
}
