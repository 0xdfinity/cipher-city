// Wallet connection for Cipher City: one EIP-1193 singleton backed by wagmi (@wagmi/core).
//
// The rest of the game (vault client, connect gate, leaderboard) only knows this object:
// account / chainId / connected / provider plus connect, disconnect, onChange and
// switchToSepolia. Three connection kinds feed it:
// - 'smart'   Coinbase Smart Wallet through the coinbaseWallet connector (passkey UX).
// - 'browser' injected extension through the injected connector.
// - 'burner'  a local viem key behind a minimal EIP-1193 provider - zero popups, testnet only.
//
// For the normal wallet kinds ('smart'/'browser') a game account rides along: after connect the
// connected wallet can fund a local game key with one transfer, and from then on `account` and
// `provider` point at that game account so every vault transaction signs silently. Until the
// game account holds enough for gas, the wallet stays the effective account/provider (popups).
// `walletAccount`/`walletProvider` always keep the connected wallet's own identity.
//
// Raw provider errors are normalised into short player-facing text so the gate can show them
// verbatim, and the last account is remembered so a returning player sees who they will
// reconnect as.
import { CHAIN_ID } from './config.js';
import { FUND_FRACTION, GAS_FLOOR, gameAccount } from './gameAccount.js';
import {
  burnerBalance,
  connectWallet,
  createBurnerProvider,
  disconnectWallet,
  listInjectedWallets,
  reconnectWallet,
  requestSessionPermission,
  storedBurnerAddress,
  switchWalletChain,
  watchWallet,
} from './wagmi.js';

const LAST_ACCOUNT_KEY = 'ciphercity.wallet.lastAccount';

// EIP-1193 / EIP-1474 error codes we can explain better than the wallet does.
const MESSAGES = {
  '4001': 'Request cancelled in the wallet.',
  '4100': 'The wallet has not authorised this site yet.',
  '4200': 'This wallet does not support the requested method.',
  '4900': 'The wallet is disconnected from the network.',
  '4901': 'The wallet is on a different network.',
  '4902': 'Sepolia is not in your wallet yet.',
  '-32002': 'A wallet request is already pending - open your wallet to finish it.',
};

const storage = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null; // Private mode or blocked storage: persistence is a nicety, not a need.
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  },
};

/**
 * Walk an error and its `cause` chain (wagmi/viem wrap provider errors several levels deep).
 * @param {unknown} err
 * @returns {any[]}
 */
function errorChain(err) {
  const chain = [];
  for (let current = err, depth = 0; current && depth < 6; current = current.cause, depth++) chain.push(current);
  return chain;
}

/**
 * Turn a provider error into one short sentence a player can act on.
 * @param {unknown} err Error thrown by the provider.
 * @returns {string}
 */
export function describeError(err) {
  for (const current of errorChain(err)) {
    const code = current?.code;
    if (code !== undefined && MESSAGES[String(code)]) return MESSAGES[String(code)];
  }
  const message = err?.shortMessage ?? err?.details ?? err?.message ?? String(err);
  return message.split('\n')[0].slice(0, 160); // stack traces have no room in the overlay
}

/**
 * True only when a provider actually rejected the request (EIP-1193 code 4001), even wrapped.
 * The gate uses it to decide whether "cancelled in wallet" is honest or a retry is offered.
 * @param {unknown} err
 * @returns {boolean}
 */
export function isCancellation(err) {
  return errorChain(err).some((current) => String(current?.code) === '4001');
}

/** The injected EIP-1193 provider, if the browser has one. */
function getProvider() {
  return typeof window !== 'undefined' ? window.ethereum : undefined;
}

/** Short display form of an address: 0x1234…abcd. */
export function shortAddress(address) {
  return address ? `${address.slice(0, 6)}…${address.slice(-4)}` : '';
}

/** Last account seen on this browser (null before the first connect). */
export function lastAccount() {
  return storage.get(LAST_ACCOUNT_KEY);
}

class Wallet {
  constructor() {
    /** @type {string | null} */
    this.account = null;
    /** @type {number | null} */
    this.chainId = null;
    this.connected = false;
    /** @type {any} EIP-1193 provider for the effective account (game account once funded). */
    this.provider = null;
    /** @type {any} EIP-1193 provider of the connected wallet itself (the one that can fund). */
    this.walletProvider = null;
    /** @type {string | null} The connected wallet's own address. */
    this.walletAccount = null;
    /** @type {{ address: string, funded: boolean, balance: bigint } | null} Local game signer state. */
    this.gameAccount = null;
    /** True while `account`/`provider` are the local game account, not the connected wallet. */
    this.gameSigning = false;
    /** @type {'smart' | 'browser' | 'burner' | null} How the current account is connected. */
    this.kind = null;
    /** @type {any} ERC-7715 permission grant, when the smart wallet supports session permissions. */
    this.sessionPermission = null;
    this.permissionTried = false;
    this.listeners = new Set();
    /** @type {(() => void) | null} wagmi account subscription. */
    this.unwatch = null;
  }

  /** True when the connected wallet is on Sepolia (the game account always is). */
  isSepolia() {
    return this.gameSigning || this.chainId === CHAIN_ID;
  }

  /** True when a browser wallet is available (legacy window.ethereum or an EIP-6963 announcement). */
  hasBrowserWallet() {
    return listInjectedWallets().some((entry) => entry.connector.type === 'injected');
  }

  /**
   * Connect a wallet. Kept as the generic entry point; the gate uses the named methods.
   * @param {'smart' | 'browser' | 'burner'} [kind]
   * @param {string} [connectorId] Exact connector id when the player picked a wallet.
   * @returns {Promise<string>}
   */
  async connect(kind = 'browser', connectorId) {
    if (kind === 'burner') return this.connectBurner();
    if (kind === 'smart') return this.connectSmartWallet();
    return this.connectBrowserWallet(connectorId);
  }

  /**
   * Coinbase Smart Wallet (passkey-based, smart-wallet-only connector).
   * @returns {Promise<string>}
   */
  async connectSmartWallet() {
    const { account, chainId, provider } = await connectWallet('coinbase');
    const address = await this.adopt({ account, chainId, provider, kind: 'smart' });
    // The game account first: when it already holds gas money no permission prompt is needed.
    await this.prepareGameAccount();
    if (!this.gameSigning) {
      // Best effort: ask for a scoped ERC-7715 permission right after connecting. It is not
      // awaited so the gate never waits on a permission prompt, and unsupported wallets just
      // reject (logged once) while per-transaction confirmation keeps working.
      void this.requestPermission();
    }
    return address;
  }

  /**
   * Injected browser wallet extension.
   * @param {string} [connectorId] Exact connector id from the wallet picker.
   * @returns {Promise<string>}
   */
  async connectBrowserWallet(connectorId) {
    if (!connectorId && !this.hasBrowserWallet()) throw new Error('No browser wallet found.');
    const { account, chainId, provider } = await connectWallet('injected', connectorId);
    const address = await this.adopt({ account, chainId, provider, kind: 'browser' });
    await this.prepareGameAccount();
    return address;
  }

  /**
   * Restore the connection wagmi kept from the last visit (no wallet popup). The gate calls
   * this on mount so a refresh lands on the funding card or in the game instead of CONNECT.
   * @returns {Promise<string | null>} The restored account, or null when nothing came back.
   */
  async reconnect() {
    if (this.kind) return null; // A click already connected something; never override it.
    let restored;
    try {
      restored = await reconnectWallet();
    } catch {
      return null;
    }
    if (!restored || this.kind) return null;
    // The gate only auto-advances on Sepolia; any other chain keeps the normal CONNECT flow.
    if (restored.chainId !== CHAIN_ID) return null;
    const address = await this.adopt({
      account: restored.account,
      chainId: restored.chainId,
      provider: restored.provider,
      kind: restored.kind,
    });
    await this.prepareGameAccount();
    return address;
  }

  /**
   * Zero-popup local burner for testnet play and end-to-end transaction testing.
   * @returns {Promise<string>}
   */
  async connectBurner() {
    this.unwatchAccount();
    if (this.kind && this.kind !== 'burner') {
      try {
        await disconnectWallet();
      } catch {} // Nothing connected: nothing to disconnect.
    }
    const { provider, account } = createBurnerProvider();
    this.kind = 'burner';
    this.provider = provider;
    this.walletProvider = provider;
    this.walletAccount = account;
    this.gameAccount = null; // the burner already signs silently; no game account on top
    this.gameSigning = false;
    this.setAccount(account);
    this.setChain(CHAIN_ID);
    this.emit();
    console.info(`[wallet] burner ${account} - TESTNET ONLY, no wallet popups.`);
    return this.account;
  }

  /** Forget the connected account locally (the wallet keeps its own authorisation). */
  disconnect() {
    this.unwatchAccount();
    const kind = this.kind;
    this.kind = null;
    this.account = null;
    this.chainId = null;
    this.connected = false;
    this.provider = null;
    this.walletProvider = null;
    this.walletAccount = null;
    this.gameAccount = null;
    this.gameSigning = false;
    this.sessionPermission = null;
    this.permissionTried = false;
    this.emit();
    if (kind && kind !== 'burner') disconnectWallet().catch(() => {});
  }

  /**
   * Subscribe to account/chain changes.
   * @param {(w: Wallet) => void} fn Called after every change.
   * @returns {() => void} Unsubscribe.
   */
  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Move the wallet to Sepolia, adding the chain first when the wallet does not know it.
   * @returns {Promise<number>} The chain id after the switch.
   */
  async switchToSepolia() {
    if (this.kind === 'burner') {
      this.setChain(CHAIN_ID);
      this.emit();
      return this.chainId;
    }
    const provider = this.walletProvider ?? this.provider ?? getProvider();
    if (!provider) throw new Error('No browser wallet found.');
    this.provider = provider;
    this.setChain(await switchWalletChain(provider));
    this.emit();
    return this.chainId;
  }

  /**
   * Take over a freshly connected provider and sync the singleton from it.
   * @param {{ account: string | null, chainId: number | null, provider: any, kind: 'smart' | 'browser' }} params
   * @returns {Promise<string>}
   */
  async adopt({ account, chainId, provider, kind }) {
    this.kind = kind;
    this.provider = provider;
    this.walletProvider = provider;
    this.walletAccount = account ?? null;
    this.gameSigning = false;
    this.gameAccount = null;
    this.setAccount(account ?? null);
    try {
      // The provider is the source of truth: wagmi may not know a chain that is not configured.
      this.setChain(await provider.request({ method: 'eth_chainId' }));
    } catch {
      this.setChain(chainId ?? null);
    }
    this.watch();
    this.emit();
    if (!this.account) throw new Error('The wallet returned no account.');
    return this.account;
  }

  /**
   * Read the game account's Sepolia balance and, when it already holds gas money, make it the
   * effective signer. Called right after a normal wallet connects; costs no popup.
   * @returns {Promise<{ address: string, funded: boolean, balance: bigint } | null>}
   */
  async prepareGameAccount() {
    if (this.kind === 'burner' || !this.walletProvider) return null;
    const game = gameAccount();
    let balance = 0n;
    try {
      balance = await game.balance();
    } catch {
      // RPC hiccup: treat it as unfunded so the gate offers a top-up instead of guessing.
    }
    this.gameAccount = { address: game.address, funded: balance >= GAS_FLOOR, balance };
    if (this.gameAccount.funded) this.useGameAccount();
    return this.gameAccount;
  }

  /**
   * Send ONE funding transfer from the connected wallet (the single wallet popup) and switch
   * to the game account when the result clears GAS_FLOOR.
   * @param {number} [fraction]
   * @returns {Promise<{ hash: string, amount: bigint, balance: bigint, funded: boolean, walletBalance: bigint }>}
   */
  async fundGameAccount(fraction = FUND_FRACTION) {
    if (this.kind === 'burner') throw new Error('The burner wallet already signs without popups.');
    const walletProvider = this.walletProvider ?? this.provider;
    const result = await gameAccount().topUpFrom(walletProvider, fraction);
    this.gameAccount = { address: gameAccount().address, funded: result.funded, balance: result.balance };
    if (result.funded) this.useGameAccount();
    else this.emit();
    return result;
  }

  /**
   * Point account/provider at the game account so vaultClient signs silently. The connected
   * wallet stays reachable through walletAccount/walletProvider (funding, chain switch).
   * @returns {boolean} Whether the switch happened.
   */
  useGameAccount() {
    if (!this.gameAccount?.funded) return false;
    this.provider = gameAccount().provider;
    this.account = this.gameAccount.address;
    this.connected = true;
    this.gameSigning = true;
    this.emit();
    return true;
  }

  /**
   * Request (once) an ERC-7715 session permission so later sends could skip confirmations.
   * Unsupported wallets log one line and continue with per-transaction confirmation.
   * @returns {Promise<void>}
   */
  async requestPermission() {
    if (this.permissionTried || this.kind !== 'smart' || !this.provider) return;
    this.permissionTried = true;
    try {
      this.sessionPermission = await requestSessionPermission(this.provider);
      console.info('[wallet] ERC-7715 session permission granted; cached for the redeeming send path.');
      this.emit();
    } catch (err) {
      console.info(
        `[wallet] smart-wallet session permissions unavailable (${describeError(err)}) - keeping per-transaction confirmation.`,
      );
    }
  }

  /** True when the smart wallet granted a session permission this session. */
  hasSessionPermission() {
    return Boolean(this.sessionPermission);
  }

  /** The stored burner address, or null before a burner key exists (does not create one). */
  burnerAddress() {
    return storedBurnerAddress();
  }

  /** Sepolia balance of the burner in wei, for the gate hint. */
  burnerBalance() {
    return burnerBalance();
  }

  setAccount(account) {
    this.account = account;
    this.connected = Boolean(account);
    if (account) storage.set(LAST_ACCOUNT_KEY, account);
  }

  setChain(chain) {
    if (chain == null) this.chainId = null;
    else this.chainId = typeof chain === 'number' ? chain : parseInt(chain, 16);
  }

  // wagmi's account store is fed by the connector's own provider events (accountsChanged,
  // chainChanged), so one subscription covers lock/unlock, account and network switches.
  watch() {
    if (this.unwatch) return;
    this.unwatch = watchWallet(({ account, chainId }) => {
      if (this.kind === 'burner') return; // the burner is outside wagmi and never changes
      this.walletAccount = account ?? null;
      this.setChain(chainId ?? null);
      // While the game account signs, wallet events update the connected-wallet side only:
      // the effective account/provider must keep matching or vaultClient encrypts for one
      // address and sends from another.
      if (!this.gameSigning) this.setAccount(account ?? null);
      this.emit();
    });
  }

  unwatchAccount() {
    this.unwatch?.();
    this.unwatch = null;
  }

  emit() {
    for (const fn of this.listeners) fn(this);
  }
}

/** The one wallet connection the app shares. */
export const wallet = new Wallet();
