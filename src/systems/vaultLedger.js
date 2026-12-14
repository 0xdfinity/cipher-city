// Which vaults this player has already emptied.
//
// A cracked vault is empty on chain, so it leaves the world and the pad must never reopen on
// it: a second crack could only ever pay zero. The set survives a reload (the chain cannot tell
// the client which rival vaults it already drained - only the player knows), and a bust clears
// it: the city resets and every vault can be worked again.
//
// Storage and the account are injected so the same code runs in a browser and in Node tests.

/** localStorage key for the persisted ledger document. */
export const LEDGER_KEY = 'ciphercity.looted.v1';

/**
 * In-memory Storage stand-in for Node (and for browsers that deny localStorage).
 * @returns {{ getItem: (key: string) => string|null, setItem: (key: string, value: string) => void }}
 */
function memoryStorage() {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => void data.set(k, String(v)) };
}

/** @returns {{ getItem: Function, setItem: Function }} */
function browserStorage() {
  if (typeof globalThis.window === 'undefined') return memoryStorage();
  try {
    const storage = globalThis.localStorage;
    if (storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function') return storage;
  } catch {
    // Sandboxed frames and privacy modes can throw on the getter; fall through to memory.
  }
  return memoryStorage();
}

/**
 * @typedef {Object} VaultLedger
 * @property {(vaultId: bigint | number | string) => boolean} has True when this player already emptied the vault.
 * @property {(vaultId: bigint | number | string) => void} add Record a crack.
 * @property {() => void} clear Forget every crack (a bust resets the city).
 * @property {() => string[]} list The recorded vault ids, as strings.
 * @property {number} size How many vaults are recorded.
 */

/**
 * A per-account set of emptied vault ids.
 * @param {{ getItem: Function, setItem: Function }} [storage] Where to persist; memory when absent.
 * @param {string | null | (() => string | null)} [account] Whose cracks these are, read again on
 *   every call so a wallet that connects after boot still gets its own slot; a shared slot when absent.
 * @returns {VaultLedger}
 */
export function createLedger(storage = browserStorage(), account = null) {
  const slotOf = () => {
    const value = typeof account === 'function' ? account() : account;
    return value ? String(value).toLowerCase() : 'shared';
  };

  /** @returns {Record<string, string[]>} the whole document, so other accounts' slots survive a write */
  function readDoc() {
    try {
      const parsed = JSON.parse(storage?.getItem?.(LEDGER_KEY) ?? 'null');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {}; // unreadable or corrupt: start empty rather than lock the player out of every vault
    }
  }

  function writeDoc(doc) {
    try {
      storage?.setItem?.(LEDGER_KEY, JSON.stringify(doc));
    } catch {
      // Private mode or quota: the ledger still works for this page load.
    }
  }

  let slot = slotOf();
  /** @type {Set<string>} */
  let ids = new Set((readDoc()[slot] ?? []).map(String));

  /** Follow an account change: the new address starts from its own recorded cracks. */
  function sync() {
    const next = slotOf();
    if (next === slot) return;
    slot = next;
    ids = new Set((readDoc()[slot] ?? []).map(String));
  }

  return {
    has(vaultId) {
      sync();
      return ids.has(String(vaultId));
    },
    add(vaultId) {
      sync();
      const id = String(vaultId);
      if (ids.has(id)) return;
      ids.add(id);
      writeDoc({ ...readDoc(), [slot]: [...ids] });
    },
    clear() {
      sync();
      if (!ids.size) return;
      ids = new Set();
      writeDoc({ ...readDoc(), [slot]: [] });
    },
    list() {
      sync();
      return [...ids];
    },
    get size() {
      sync();
      return ids.size;
    },
  };
}

/**
 * Install the ledger on a game context and wire the two events that change it: a crack records
 * the vault, a bust clears the record.
 * @param {any} game The boot game context (events).
 * @param {{ account?: string | null | (() => string | null), onReset?: () => void }} [options]
 *   account: whose cracks these are (read again on every call); onReset: runs after a bust has
 *   cleared the ledger, before the crate world is asked to re-read the chain.
 * @returns {VaultLedger}
 */
export function installVaultLedger(game, { account = null, onReset = null } = {}) {
  const ledger = createLedger(browserStorage(), account);
  game.vaultLedger = ledger;
  const events = game?.events;
  events?.on?.('vaultCracked', (payload) => {
    const id = payload?.vaultId;
    if (id !== undefined && id !== null) ledger.add(id);
  });
  events?.on?.('captured', () => {
    ledger.clear();
    onReset?.();
  });
  return ledger;
}
