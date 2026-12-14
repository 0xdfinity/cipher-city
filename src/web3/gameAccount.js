// Game account: the zero-popup signer the player's connected wallet funds.
//
// The player connects a normal wallet once. That wallet sends ONE plain ETH transfer to this
// local game account (a viem key in localStorage), and every game transaction after that is
// signed in-page by the game account behind a minimal EIP-1193 provider - no wallet popup per
// vault action. The provider is the same shim pattern as the burner in wagmi.js (which owns the
// burner key and is not part of this module's file scope, so the pattern is repeated here,
// parameterised by the game key instead of copying a second localStorage key into wagmi.js).
//
// The key is an unencrypted hot key in localStorage: TESTNET ONLY, exactly like the burner.
// Losing the key loses the funded balance; it never leaves the browser except as signatures.
import { createPublicClient, createWalletClient, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { CHAIN_ID, RPC, SEPOLIA_HEX } from './config.js';

// Funding policy (Eth amounts in wei). One funding transfer tops the game account up with a
// slice of the connected wallet so the player keeps most of their testnet ETH:
// - FUND_FRACTION: share of the wallet balance moved per funding transaction (25%).
// - FUND_MIN/FUND_MAX: clamp that slice so dust wallets still get a usable amount and whales
//   never over-fund a local hot key.
// - GAS_FLOOR: game-account balance at which silent signing is considered safe; below it the
//   gate shows the funding card instead of entering the game.
// - WALLET_WARN: connected-wallet balance below which the gate tells the player to add ETH.
/** Share of the connected wallet balance moved into the game account per funding transfer. */
export const FUND_FRACTION = 0.25;
/** Smallest funding transfer, in wei (0.002 ETH). */
export const FUND_MIN = 2_000_000_000_000_000n;
/** Largest funding transfer, in wei (0.05 ETH). */
export const FUND_MAX = 50_000_000_000_000_000n;
/** Game-account balance needed before it signs silently, in wei (0.004 ETH). */
export const GAS_FLOOR = 4_000_000_000_000_000n;
/** Connected-wallet balance below which the gate asks for more Sepolia ETH, in wei (0.01 ETH). */
export const WALLET_WARN = 10_000_000_000_000_000n;
/** Wei the wallet must keep after the funding transfer to pay for that transfer itself. */
const FUND_GAS_RESERVE = 500_000_000_000_000n;

const GAME_KEY = 'ciphercity.gameKey';

const storage = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null; // Private mode or blocked storage: the game account just does not persist.
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  },
};

/** @param {string | null} key @returns {key is `0x${string}`} */
function isPrivateKey(key) {
  return Boolean(key) && /^0x[0-9a-fA-F]{64}$/.test(String(key));
}

/** @returns {any} Sepolia public client over the configured RPC. */
function sepoliaClient() {
  return createPublicClient({ chain: sepolia, transport: http(RPC) });
}

/**
 * Sepolia balance of any address in wei, read over the RPC (no wallet prompt).
 * @param {string} address
 * @returns {Promise<bigint>}
 */
export async function sepoliaBalance(address) {
  return sepoliaClient().getBalance({ address: /** @type {`0x${string}`} */ (address) });
}

/**
 * The game account: a viem private key generated once and kept in localStorage under
 * `ciphercity.gameKey`, reused across reloads so the funded balance survives.
 * @returns {import('viem').LocalAccount}
 */
export function gameKeyAccount() {
  let key = storage.get(GAME_KEY);
  if (!isPrivateKey(key)) {
    key = generatePrivateKey();
    storage.set(GAME_KEY, key);
  }
  return privateKeyToAccount(/** @type {`0x${string}`} */ (key));
}

/** @param {any} value @returns {bigint | undefined} */
function toBigInt(value) {
  return value == null ? undefined : BigInt(value);
}

/** @param {Record<string, any>} types @returns {string} */
function guessPrimaryType(types) {
  const names = Object.keys(types);
  if (names.length <= 1) return names[0];
  const referenced = new Set();
  for (const name of names) for (const field of types[name] ?? []) if (types[field.type]) referenced.add(field.type);
  return names.find((name) => !referenced.has(name)) ?? names[0];
}

/**
 * Minimal EIP-1193 provider backed by the game key: it signs transactions, typed data and
 * messages locally, and forwards every read to the Sepolia RPC. Same surface as the burner
 * provider in wagmi.js so vaultClient cannot tell them apart.
 * @param {import('viem').LocalAccount} account
 * @returns {any}
 */
function createGameProvider(account) {
  const publicClient = sepoliaClient();
  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(RPC) });
  const listeners = new Map();

  const provider = {
    /** Marker so the app/UI can tell the local signer from a real wallet. */
    isGameAccount: true,
    async request({ method, params = [] }) {
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts':
          return [account.address];
        case 'eth_chainId':
          return SEPOLIA_HEX;
        case 'net_version':
          return String(CHAIN_ID);
        case 'wallet_switchEthereumChain':
        case 'wallet_addEthereumChain':
          return null; // Always Sepolia; nothing to switch.
        case 'eth_sendTransaction':
        case 'wallet_sendTransaction': {
          const [tx = {}] = params;
          return walletClient.sendTransaction({
            account,
            chain: sepolia,
            to: tx.to ?? undefined,
            data: tx.data ?? tx.input ?? undefined,
            value: toBigInt(tx.value),
            gas: toBigInt(tx.gas),
            nonce: tx.nonce == null ? undefined : Number(BigInt(tx.nonce)),
            gasPrice: toBigInt(tx.gasPrice),
            maxFeePerGas: toBigInt(tx.maxFeePerGas),
            maxPriorityFeePerGas: toBigInt(tx.maxPriorityFeePerGas),
          });
        }
        case 'eth_signTypedData':
        case 'eth_signTypedData_v3':
        case 'eth_signTypedData_v4': {
          const [first, second] = params;
          const typed =
            typeof first === 'object' ? first : typeof second === 'object' ? second : JSON.parse(String(second ?? first));
          const types = { ...(typed.types ?? {}) };
          delete types.EIP712Domain;
          return walletClient.signTypedData({
            account,
            domain: typed.domain ?? {},
            types,
            primaryType: typed.primaryType ?? guessPrimaryType(types),
            message: typed.message ?? {},
          });
        }
        case 'personal_sign': {
          // Callers disagree on the order; the address is the 20-byte hex argument.
          const [first, second] = params;
          const isAddress = (value) => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
          const message = isAddress(first) && !isAddress(second) ? second : first;
          return walletClient.signMessage({ account, message: { raw: message } });
        }
        case 'wallet_grantPermissions':
          throw Object.assign(new Error('The game account does not support session permissions.'), { code: 4200 });
        default:
          // Reads and anything else go straight to the Sepolia node.
          return publicClient.request({ method, params });
      }
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return provider;
    },
    removeListener(event, fn) {
      listeners.get(event)?.delete(fn);
    },
  };
  provider.off = provider.removeListener;
  return provider;
}

/**
 * Clamp the funding slice: fraction of the wallet balance, bounded by FUND_MIN/FUND_MAX.
 * @param {bigint} walletBalance Connected wallet balance in wei.
 * @param {number} [fraction]
 * @returns {bigint} Amount to transfer, in wei.
 */
export function fundAmount(walletBalance, fraction = FUND_FRACTION) {
  const basisPoints = BigInt(Math.round(fraction * 10_000));
  const slice = (walletBalance * basisPoints) / 10_000n;
  if (slice < FUND_MIN) return FUND_MIN;
  if (slice > FUND_MAX) return FUND_MAX;
  return slice;
}

/**
 * Send ONE plain ETH transfer from the connected wallet to the game account and wait for it.
 * This is the only wallet popup in the flow. Deploys nothing: the game account is an EOA.
 * @param {any} walletProvider EIP-1193 provider of the connected wallet.
 * @param {number} [fraction]
 * @returns {Promise<{ hash: string, amount: bigint, balance: bigint, funded: boolean, walletBalance: bigint }>}
 */
export async function topUpFrom(walletProvider, fraction = FUND_FRACTION) {
  if (!walletProvider?.request) throw new Error('Connect a wallet before funding the game account.');
  const game = gameAccount();
  const [walletAddress] = await walletProvider.request({ method: 'eth_accounts' });
  if (!walletAddress) throw new Error('Your wallet returned no account.');

  const chainId = parseInt(await walletProvider.request({ method: 'eth_chainId' }), 16);
  if (chainId !== CHAIN_ID) throw new Error('Switch your wallet to Sepolia first.');

  const publicClient = sepoliaClient();
  const walletBalance = await publicClient.getBalance({ address: walletAddress });
  const amount = fundAmount(walletBalance, fraction);
  if (walletBalance < amount + FUND_GAS_RESERVE) {
    throw new Error('Add more Sepolia ETH to your wallet - not enough to fund the game account and pay gas.');
  }

  const before = await publicClient.getBalance({ address: game.address });
  const hash = await walletProvider.request({
    method: 'eth_sendTransaction',
    params: [{ from: walletAddress, to: game.address, value: `0x${amount.toString(16)}` }],
  });

  // Some smart-wallet providers return a user-operation hash that the RPC never sees as a
  // transaction; the balance read below is the authority, the receipt is only for revert info.
  let receipt = null;
  try {
    receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  } catch {}
  if (receipt?.status === 'reverted') throw new Error('The funding transaction failed - try again.');

  const balance = await publicClient.getBalance({ address: game.address });
  if (balance <= before) throw new Error('Funding is still pending - check your wallet, then retry.');
  return { hash, amount, balance, funded: balance >= GAS_FLOOR, walletBalance };
}

/** @type {{ address: string, provider: any, balance: () => Promise<bigint>, topUpFrom: (walletProvider: any, fraction?: number) => Promise<any> } | null} */
let cached = null;

/**
 * The shared game account: stable address/provider for the page lifetime, plus helpers.
 * balance() is the Sepolia balance in wei; topUpFrom(walletProvider, fraction) funds it once.
 * @returns {{ address: string, provider: any, balance: () => Promise<bigint>, topUpFrom: (walletProvider: any, fraction?: number) => Promise<any> }}
 */
export function gameAccount() {
  const account = gameKeyAccount();
  if (cached?.address !== account.address) {
    cached = {
      address: account.address,
      provider: createGameProvider(account),
      balance: () => sepoliaBalance(account.address),
      topUpFrom: (walletProvider, fraction = FUND_FRACTION) => topUpFrom(walletProvider, fraction),
    };
  }
  return cached;
}
