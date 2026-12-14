// Vault state keeper: keeps the on-chain vault mirror, the player's counters and the set of
// pending FHE decryptions reconciled with the running game across account switches, reconnects
// and reloads.
//
// Consumes: decryptPending { vaultId } | decryptSettled { vaultId }   from the crack UI
// Emits:    vaultRefresh | leaderboardRefresh                          after a resync
//           walletWrongChain { chainId, expected }                     on a non-Sepolia wallet
//
// The last good vault list and stats are cached in localStorage under one versioned,
// address-scoped key, so a reload renders known state before the first chain read. The cache
// never expires (chain data is only stale, never invalid); a version bump discards it.
//
// Everything here is defensive: RPC hiccups, a missing wallet, malformed cache JSON or a
// listener that throws must never take the game down. Demo mode (no contract address) keeps
// the same loop running against the local mock - nothing leaves the browser.
import { CHAIN_ID } from '../web3/config.js';
import { wallet } from '../web3/wallet.js';
import { getStats, initVaultClient, isDemoMode, listVaults } from '../web3/vaultClient.js';

/** Versioned, address-scoped cache of the last good chain mirror. */
const CACHE_KEY = 'ciphercity.state.v1';
const CACHE_VERSION = 1;
/** Soft resync cadence while the page is visible. */
const REFRESH_MS = 30_000;
/** A pending FHE decryption older than this is dropped: the relayer answer is not coming back. */
const PENDING_TTL_MS = 5 * 60_000;

/**
 * @typedef {Object} VaultStateHandle
 * @property {() => Promise<void>} refresh Re-read stats + vault list now (coalesced, never rejects).
 * @property {() => { account: string | null, vaults: any[], stats: any | null }} lastKnown Last good chain mirror.
 * @property {() => Record<string, number>} pending FHE decryptions still in flight: vaultId -> since (ms).
 * @property {() => void} dispose Stop the timer, the wallet subscription and the visibility hook.
 */

/**
 * A detached handle: same shape, no state, no events.
 * @returns {VaultStateHandle}
 */
function noopVaultState() {
  return {
    refresh: () => Promise.resolve(),
    lastKnown: () => ({ account: null, vaults: [], stats: null }),
    pending: () => ({}),
    dispose: () => {},
  };
}

/**
 * Account scope of the cache: the connected address, lowercased, or 'guest' when no wallet is
 * connected (the demo backend also runs under 'guest').
 * @param {string | null | undefined} account
 * @returns {string}
 */
function accountKey(account) {
  const value = typeof account === 'string' ? account.trim().toLowerCase() : '';
  return value || 'guest';
}

/** @param {any} raw @returns {{ player: string, crackedTotal: number, ownVaultCracked: number } | null} */
function cleanStats(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    player: typeof raw.player === 'string' ? raw.player : '',
    crackedTotal: Number(raw.crackedTotal) || 0,
    ownVaultCracked: Number(raw.ownVaultCracked) || 0,
  };
}

/**
 * JSON-safe form of a vault list (vaultId is a bigint on chain and JSON cannot hold one).
 * @param {any[]} vaults
 * @returns {any[]}
 */
function dehydrateVaults(vaults) {
  const out = [];
  for (const vault of vaults || []) {
    try {
      if (!vault) continue;
      out.push({
        vaultId: String(vault.vaultId),
        owner: String(vault.owner ?? ''),
        district: Number(vault.district) || 0,
        x: Number(vault.x) || 0,
        z: Number(vault.z) || 0,
        exists: vault.exists !== false,
      });
    } catch {
      // one malformed vault must not lose the rest of the list
    }
  }
  return out;
}

/**
 * The reverse of dehydrateVaults: vaultId comes back as a bigint when it parses, so downstream
 * code (world placement, crack UI) sees the same shape as a live listVaults() result.
 * @param {unknown} raw
 * @returns {any[]}
 */
function hydrateVaults(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const vault of raw) {
    try {
      if (!vault || typeof vault !== 'object') continue;
      if (vault.vaultId === undefined || vault.vaultId === null || vault.vaultId === '') continue;
      let vaultId = vault.vaultId;
      try {
        vaultId = typeof vaultId === 'bigint' ? vaultId : BigInt(String(vaultId));
      } catch {
        vaultId = String(vaultId); // keep the row; consumers stringify anyway
      }
      out.push({
        vaultId,
        owner: String(vault.owner ?? ''),
        district: Number(vault.district) || 0,
        x: Number(vault.x) || 0,
        z: Number(vault.z) || 0,
        exists: vault.exists !== false,
      });
    } catch {
      // skip the malformed row
    }
  }
  return out;
}

/**
 * The whole cache document, or a fresh one when storage is missing, malformed or from an older
 * schema version.
 * @returns {{ version: number, accounts: Record<string, any> }}
 */
function readCacheRoot() {
  const empty = { version: CACHE_VERSION, accounts: {} };
  try {
    if (typeof localStorage === 'undefined') return empty;
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== CACHE_VERSION) return empty;
    if (!parsed.accounts || typeof parsed.accounts !== 'object' || Array.isArray(parsed.accounts)) return empty;
    return parsed;
  } catch {
    return empty;
  }
}

/**
 * One account's cached mirror, normalised; null when nothing usable is stored.
 * @param {string | null} account
 * @returns {{ vaults: any[], stats: any | null, savedAt: number } | null}
 */
function readCache(account) {
  try {
    const entry = readCacheRoot().accounts[accountKey(account)];
    if (!entry || typeof entry !== 'object') return null;
    return {
      vaults: hydrateVaults(entry.vaults),
      stats: cleanStats(entry.stats),
      savedAt: Number(entry.savedAt) || 0,
    };
  } catch {
    return null;
  }
}

/**
 * Store one account's mirror. Quota / private-mode failures are ignored: the cache is a
 * convenience, the chain stays authoritative.
 * @param {string | null} account
 * @param {any[]} vaults
 * @param {any | null} stats
 */
function writeCache(account, vaults, stats) {
  try {
    if (typeof localStorage === 'undefined') return;
    const root = readCacheRoot();
    root.accounts[accountKey(account)] = {
      vaults: dehydrateVaults(vaults),
      stats: stats ?? null,
      savedAt: Date.now(),
    };
    localStorage.setItem(CACHE_KEY, JSON.stringify(root));
  } catch {
    // quota / private mode: keep playing without persistence
  }
}

/**
 * Stable identity of a vault list: changes when a vault appears, disappears, moves or changes
 * owner, ignores ordering. Used to decide whether a resync is worth a vaultRefresh.
 * @param {any[]} vaults
 * @returns {string}
 */
function vaultSignature(vaults) {
  try {
    return (vaults || [])
      .map(
        (v) =>
          `${String(v?.vaultId)}:${String(v?.owner ?? '').toLowerCase()}:${v?.exists === false ? 0 : 1}:${Number(v?.district) || 0}:${Number(v?.x) || 0}:${Number(v?.z) || 0}`,
      )
      .sort()
      .join('|');
  } catch {
    return '';
  }
}

/** @param {any | null} stats @returns {string} */
function statsSignature(stats) {
  try {
    return stats ? JSON.stringify([stats.player, stats.crackedTotal, stats.ownVaultCracked]) : '';
  } catch {
    return '';
  }
}

/**
 * Pull a vault id out of a decrypt event payload: { vaultId } or the bare id.
 * @param {unknown} payload
 * @returns {string | null}
 */
function pendingId(payload) {
  const raw = payload && typeof payload === 'object' ? payload.vaultId : payload;
  if (raw === undefined || raw === null || raw === '') return null;
  try {
    return String(raw);
  } catch {
    return null;
  }
}

/** Previous install on this page; a second install on a new game context retires it. */
let active = null;

/**
 * Install the vault state keeper on a game context. Boot calls this after the vault world
 * exists (it emits vaultRefresh at install time).
 * @param {any} game The boot game context (needs events; vaults is refreshed via events).
 * @returns {VaultStateHandle}
 */
export function installVaultState(game) {
  try {
    if (game?.vaultState) return game.vaultState;
    const events = game?.events;
    if (!events || typeof events.on !== 'function' || typeof events.emit !== 'function') {
      console.warn(
        `[vaultState] event bus mismatch: expected game.events.on/emit (found ${events ? `${typeof events.on}/${typeof events.emit}` : 'no game.events'}); vault state keeper disabled`,
      );
      return noopVaultState();
    }
    if (active) active.dispose();

    let disposed = false;
    /** Bumped on every account/chain change so a late RPC answer cannot repaint the new account. */
    let epoch = 0;
    /** The single in-flight soft refresh, if any (requests never overlap). */
    /** @type {Promise<void> | null} */
    let inFlight = null;
    let timer = /** @type {any} */ (0);
    /** @type {(() => void) | null} */
    let unsubscribe = null;

    /** @type {any[]} */
    let vaults = [];
    /** @type {any | null} */
    let stats = null;
    let vaultSig = '';
    let statsSig = '';

    /** @type {Map<string, number>} vaultId -> since (ms), fed by the crack UI. */
    const pendingMap = new Map();

    let lastAccount = wallet?.account ?? null;
    let lastChain = wallet?.chainId ?? null;

    // Hydrate from the previous page load before anything async runs.
    const cached = readCache(lastAccount);
    if (cached) {
      vaults = cached.vaults;
      stats = cached.stats;
      vaultSig = vaultSignature(vaults);
      statsSig = statsSignature(stats);
    }

    /** @param {string} name @param {any} [payload] */
    function emit(name, payload) {
      try {
        events.emit(name, payload);
      } catch {
        // a listener threw; the keeper must survive it
      }
    }

    /** Drop pending decryptions whose relayer answer will never arrive. */
    function prunePending() {
      const now = Date.now();
      for (const [id, since] of pendingMap) {
        if (!Number.isFinite(since) || now - since > PENDING_TTL_MS) pendingMap.delete(id);
      }
    }

    /**
     * FHE decryptions still in flight, oldest first insertion. Entries older than five
     * minutes are dropped on read.
     * @returns {Record<string, number>}
     */
    function pending() {
      try {
        prunePending();
        /** @type {Record<string, number>} */
        const out = {};
        for (const [id, since] of pendingMap) out[id] = since;
        return out;
      } catch {
        return {};
      }
    }

    /** @returns {boolean} whether the page is visible (true outside the browser) */
    function visible() {
      return typeof document === 'undefined' || document.visibilityState !== 'hidden';
    }

    /**
     * One soft resync of stats + vault list. Coalesced: a call while one runs returns the same
     * promise. Never rejects, never emits when nothing changed.
     * @returns {Promise<void>}
     */
    function refresh() {
      try {
        if (disposed) return Promise.resolve();
        if (inFlight) return inFlight;
        const epochAt = epoch;
        const account = wallet?.account ?? null;
        const run = (async () => {
          let vaultsRes = null;
          let statsRes = null;
          try {
            [vaultsRes, statsRes] = await Promise.allSettled([listVaults(), getStats(account ?? undefined)]);
          } catch {
            // allSettled does not reject; belt and braces
          }
          try {
            if (disposed || epoch !== epochAt) return; // an account switch happened meanwhile
            let vaultsChanged = false;
            let statsChanged = false;
            if (vaultsRes?.status === 'fulfilled' && vaultsRes.value?.ok) {
              vaults = Array.isArray(vaultsRes.value.data) ? vaultsRes.value.data : [];
              const next = vaultSignature(vaults);
              vaultsChanged = next !== vaultSig;
              vaultSig = next;
            }
            if (statsRes?.status === 'fulfilled' && statsRes.value?.ok) {
              stats = cleanStats(statsRes.value.data);
              const next = statsSignature(stats);
              statsChanged = next !== statsSig;
              statsSig = next;
            }
            if (vaultsChanged || statsChanged) writeCache(account, vaults, stats);
            if (vaultsChanged) emit('vaultRefresh');
            if (statsChanged) emit('leaderboardRefresh');
          } catch {
            // keep the last known mirror
          }
        })();
        inFlight = run
          .catch(() => {})
          .finally(() => {
            inFlight = null;
          });
        return inFlight;
      } catch {
        return Promise.resolve();
      }
    }

    function startTimer() {
      try {
        if (timer || disposed) return;
        if (typeof document === 'undefined' || typeof setInterval !== 'function') return;
        if (!visible()) return; // nothing ticks while the page is hidden
        timer = setInterval(() => {
          if (visible()) void refresh();
        }, REFRESH_MS);
      } catch {
        timer = 0;
      }
    }

    function stopTimer() {
      try {
        if (!timer) return;
        clearInterval(timer);
      } catch {
        // ignore
      }
      timer = 0;
    }

    function onVisibility() {
      try {
        if (disposed) return;
        if (visible()) {
          startTimer();
          void refresh(); // catch up on whatever changed while hidden
        } else {
          stopTimer();
        }
      } catch {
        // ignore
      }
    }

    /**
     * Move the keeper to another account (or reconnect): re-init the vault client, drop the
     * stale mirror and pending decryptions of the previous account, hydrate the new account's
     * cache and ask every vault UI to re-read.
     * @param {string | null} account
     * @returns {Promise<void>}
     */
    async function reattach(account) {
      const epochAt = ++epoch;
      pendingMap.clear();
      vaults = [];
      stats = null;
      vaultSig = '';
      statsSig = '';
      const entry = readCache(account);
      if (entry) {
        vaults = entry.vaults;
        stats = entry.stats;
        vaultSig = vaultSignature(vaults);
        statsSig = statsSignature(stats);
      }
      try {
        await initVaultClient({ account, provider: wallet?.provider ?? null });
      } catch {
        // initVaultClient resolves an envelope; this is belt and braces
      }
      if (disposed || epoch !== epochAt) return;
      emit('vaultRefresh');
      emit('leaderboardRefresh');
      void refresh();
    }

    /**
     * Wallet singleton changed: account switch, chain switch, connect or disconnect.
     * @param {any} w the wallet (has account and chainId)
     */
    function onWalletChange(w) {
      try {
        if (disposed) return;
        const account = w?.account ?? null;
        const chainId = w?.chainId ?? null;
        const changed = account !== lastAccount || chainId !== lastChain;
        lastAccount = account;
        lastChain = chainId;
        if (!changed) return;
        if (!isDemoMode() && chainId !== null && chainId !== CHAIN_ID) {
          stopTimer();
          emit('walletWrongChain', { chainId, expected: CHAIN_ID });
          return;
        }
        startTimer();
        void reattach(account);
      } catch {
        // never throw out of a wallet callback
      }
    }

    // Register the crack UI's decrypt bookkeeping before anything else can emit.
    events.on('decryptPending', (payload) => {
      try {
        const id = pendingId(payload);
        if (id === null) return;
        pendingMap.set(id, Date.now());
        prunePending();
      } catch {
        // ignore
      }
    });
    events.on('decryptSettled', (payload) => {
      try {
        const id = pendingId(payload);
        if (id !== null) pendingMap.delete(id);
      } catch {
        // ignore
      }
    });

    if (typeof wallet?.onChange === 'function') unsubscribe = wallet.onChange(onWalletChange);
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    startTimer();

    // Hydrate the running game from the cache right away; vaults already exists at install.
    emit('vaultRefresh');
    // Then take one real read so the cache holds the current list + stats even if the player
    // never interacts and the page is closed before the first 30 s tick.
    void refresh();

    /** @type {VaultStateHandle} */
    const handle = {
      refresh,
      lastKnown() {
        try {
          return {
            account: wallet?.account ?? null,
            vaults: vaults.map((v) => ({ ...v })),
            stats: stats ? { ...stats } : null,
          };
        } catch {
          return { account: null, vaults: [], stats: null };
        }
      },
      pending,
      dispose() {
        if (disposed) return;
        disposed = true;
        stopTimer();
        try {
          unsubscribe?.();
        } catch {
          // ignore
        }
        unsubscribe = null;
        try {
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
        } catch {
          // ignore
        }
        if (active === handle) active = null;
      },
    };
    active = handle;
    game.vaultState = handle;
    return handle;
  } catch (error) {
    console.warn('[vaultState] install failed; vault state keeper disabled', error);
    return noopVaultState();
  }
}
