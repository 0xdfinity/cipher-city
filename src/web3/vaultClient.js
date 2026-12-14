// CipherVault browser client.
//
// Real mode talks to the CipherVault FHEVM contract on Sepolia through viem and the Zama
// SDK (encrypted inputs + user decryption). Demo mode - no VITE_VAULT_ADDRESS configured -
// mirrors the same API against localStorage so the whole UI flow is playable without a
// deployment; every demo result carries `demo: true` and the mode is logged once on init.
//
// Every exported call resolves to a result envelope - never a rejected promise:
//   { ok: true, data } | { ok: false, error }
//
// FHE notes:
// - Encrypted inputs are created locally by the Zama SDK (WASM), bound to this contract and
//   this user, and submitted as (bytes32 handle, bytes inputProof).
// - The `ebool` returned by guess() is a handle, not part of the tx receipt: it is read from
//   a simulation of the same call, then user-decrypted with the wallet's EIP-712 permit.
// - carriedHandle() returns the euint64 handle of the player's loot balance for decryption.
// - Two contract versions are supported. v1 is the original deployment (one vault per wallet,
//   hiding mints a random loot amount). v2 (VERSION() == 2) lets a wallet hide many vaults,
//   arms them out of carried loot, lets an owner crack their own vault as a withdrawal and can
//   re-arm a vault. The version is read once on init, so pointing VITE_VAULT_ADDRESS at either
//   deployment works without a client rebuild.
import { createPublicClient, createWalletClient, custom, http, parseEventLogs } from 'viem';
import { sepolia } from 'viem/chains';
import { ZamaSDK } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import { sepolia as zamaSepolia } from '@zama-fhe/sdk/chains';
import { wallet } from './wallet.js';
import * as config from './config.js';
import { CIPHER_VAULT_ABI, CIPHER_VAULT_V2_ABI } from './abi.js';

const ENV = import.meta.env ?? {};
const STORE_PREFIX = 'ciphercity.vault.';
const ZERO_HANDLE = `0x${'0'.repeat(64)}`;
/** Sequential-probe limits for listVaults(): stop after this many id misses / total probes. */
const MISS_TOLERANCE = 10;
const MAX_PROBES = 512;
/**
 * What a v2 hideVault asks for. The contract arms the vault with min(requested, carried), so
 * asking for the whole range arms it with everything the player carries without the client
 * having to decrypt a balance first - and it can never mint.
 */
const ARM_EVERYTHING = 2n ** 64n - 1n;

/**
 * A vault as exposed to the game - never includes the code or the loot.
 * @typedef {{ vaultId: bigint, owner: string, district: number, x: number, z: number, exists: boolean }} VaultInfo
 */

/**
 * Shared result envelope.
 * @template T
 * @typedef {{ ok: true, data: T, demo: boolean } | { ok: false, error: string, demo: boolean }} VaultResult<T>
 */

const state = {
  ready: false,
  account: /** @type {string | null} */ (null),
  provider: /** @type {any} */ (null),
  publicClient: /** @type {any} */ (null),
  walletClient: /** @type {any} */ (null),
  sdk: /** @type {any} */ (null),
  demo: true,
  vaultAddress: '',
  chainId: /** @type {number | null} */ (null),
  /** Deployed contract version: 1 until VERSION() answers 2. */
  version: 1,
};

/** @type {Map<string, VaultInfo>} */
let vaultCache = new Map();
let probeHigh = 0;

// ---------------------------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------------------------

/**
 * Initialise the CipherVault client for the connected wallet (or for the local demo).
 *
 * Real mode requires an account and an EIP-1193 provider on Sepolia; demo mode works with a
 * guest account and needs neither. Safe to call again after an account/network change.
 *
 * @param {{ account?: string | null, provider?: any }} [options]
 * @returns {Promise<{ ok: boolean, demo: boolean, address: string | null, chainId: number | null, error?: string }>}
 */
export async function initVaultClient({ account, provider } = {}) {
  resetState();
  try {
    const nextAccount = account ?? wallet?.account ?? null;
    const nextProvider =
      provider ?? wallet?.provider ?? (typeof window !== 'undefined' ? window.ethereum : null) ?? null;
    const vaultAddress = resolveVaultAddress();

    state.account = nextAccount;
    state.provider = nextProvider;
    state.vaultAddress = vaultAddress;
    state.demo = vaultAddress === '';

    if (state.demo) {
      demoSeed();
      console.info(
        '[CipherVault] DEMO MODE - no VITE_VAULT_ADDRESS configured, using the localStorage mock.',
      );
      state.ready = true;
      return { ok: true, demo: true, address: nextAccount, chainId: null };
    }

    if (!nextAccount) {
      return {
        ok: false,
        demo: false,
        address: null,
        chainId: null,
        error: 'Connect a wallet before initialising CipherVault.',
      };
    }
    if (!nextProvider) {
      return {
        ok: false,
        demo: false,
        address: nextAccount,
        chainId: null,
        error: 'No EIP-1193 wallet provider found.',
      };
    }

    const transport = custom(nextProvider);
    const rpcUrl = resolveRpcUrl();
    state.publicClient = rpcUrl
      ? createPublicClient({ chain: sepolia, transport: http(rpcUrl) })
      : createPublicClient({ chain: sepolia, transport });
    state.walletClient = createWalletClient({ account: nextAccount, chain: sepolia, transport });

    state.chainId = await state.walletClient.getChainId();
    if (state.chainId !== sepolia.id) {
      return {
        ok: false,
        demo: false,
        address: nextAccount,
        chainId: state.chainId,
        error: `Wrong network ${state.chainId}; switch the wallet to Sepolia (${sepolia.id}).`,
      };
    }

    state.version = await detectVersion();

    state.sdk = new ZamaSDK(
      createConfig({
        chains: [zamaSepolia],
        publicClient: state.publicClient,
        walletClient: state.walletClient,
        relayers: { [zamaSepolia.id]: web() },
      }),
    );
    state.ready = true;
    return { ok: true, demo: false, address: nextAccount, chainId: state.chainId };
  } catch (error) {
    return { ok: false, demo: state.demo, address: state.account, chainId: state.chainId, error: errorMessage(error) };
  }
}

/**
 * Whether the client currently runs against the localStorage demo backend.
 * @returns {boolean}
 */
export function isDemoMode() {
  return state.demo;
}

/**
 * The contract version behind the configured address: 1 for the original deployment, 2 for
 * CipherVaultV2. Demo mode reports 1 (the mock keeps the v1 rules).
 * @returns {number}
 */
export function getVaultVersion() {
  return state.version;
}

// ---------------------------------------------------------------------------------------------
// Public API (pinned in PLAN.md)
// ---------------------------------------------------------------------------------------------

/**
 * The connected player's hidden vault, or null when they have none. On v2 a player may own
 * several: this returns the oldest one, which is what the hide modal and the missions read.
 * @returns {Promise<VaultResult<VaultInfo | null>>}
 */
export async function getMyVault() {
  try {
    requireReady();
    if (state.demo) return ok(demoGetMyVault());

    const vaultId = await readOwnVaultId();
    if (vaultId === null) return ok(null);
    const info = await readVaultInfo(vaultId);
    return ok(info.exists ? info : null);
  } catch (error) {
    return fail(error);
  }
}

/**
 * Hide a vault in a district at a world position, sealed with a 3-digit code.
 *
 * v1 mints the vault's loot (one vault per wallet). v2 arms it with loot taken out of what the
 * player already carries and lets them hide as many as they like.
 *
 * @param {{ district: number, x: number, z: number, code: number | string }} params
 * @returns {Promise<VaultResult<{ vaultId: bigint | null, txHash: string }>>}
 */
export async function hideVault({ district, x, z, code } = {}) {
  try {
    requireReady();
    const parsedDistrict = parseUint32(district, 'district');
    const parsedX = parseInt32(x, 'x');
    const parsedZ = parseInt32(z, 'z');
    const secret = parseCode(code);

    if (state.demo) {
      return ok(demoHideVault({ district: parsedDistrict, x: parsedX, z: parsedZ, code: secret }));
    }

    let args;
    if (state.version === 2) {
      // One SDK call, one proof, two handles: the code and the amount to arm the vault with.
      const { encryptedValues, proof } = await encryptValues([
        { value: BigInt(secret), type: 'euint8' },
        { value: ARM_EVERYTHING, type: 'euint64' },
      ]);
      args = [parsedDistrict, parsedX, parsedZ, encryptedValues[0], encryptedValues[1], proof];
    } else {
      const { encrypted, proof } = await encryptCode(secret);
      args = [parsedDistrict, parsedX, parsedZ, encrypted, proof];
    }

    const hash = await state.walletClient.writeContract({
      address: state.vaultAddress,
      abi: vaultAbi(),
      functionName: 'hideVault',
      args,
    });
    const receipt = await state.publicClient.waitForTransactionReceipt({ hash });
    const hidden = parseEventLogs({ abi: vaultAbi(), eventName: 'VaultHidden', logs: receipt.logs });
    const vaultId = hidden.length ? hidden[0].args.vaultId : await readOwnVaultId();
    return ok({ vaultId, txHash: hash });
  } catch (error) {
    return fail(error);
  }
}

/**
 * Every existing vault, for world placement. Cached per init. v1 has no enumerator, so ids are
 * probed sequentially; v2 reports totalVaults() and ids are 1..N.
 * @returns {Promise<VaultResult<VaultInfo[]>>}
 */
export async function listVaults() {
  try {
    requireReady();
    if (state.demo) return ok(demoListVaults());
    return ok(await listOnChainVaults());
  } catch (error) {
    return fail(error);
  }
}

/**
 * Submit one encrypted guess for a vault.
 *
 * Success is user-decryptable only by the guesser. The ebool handle is taken from a
 * simulation of the same call (FHEVM handles are content-addressed, so the on-chain result
 * has the same handle); the VaultCracked event remains the authoritative fallback.
 *
 * @param {bigint | number | string} vaultId
 * @param {number | string} code 3-digit code (000-255: the contract holds one encrypted byte)
 * @returns {Promise<VaultResult<{ txHash: string, success: boolean | null, attempts: number | null, handle?: string | null, loot?: bigint | null, penalty?: number }>>}
 */
export async function guess(vaultId, code) {
  try {
    requireReady();
    const id = BigInt(vaultId);
    const secret = parseCode(code);

    if (state.demo) return ok(demoGuess(Number(id), secret));

    // What the player carries before the crack: a crack adds to this balance, so the difference
    // is what this crack won. Read the handle first - it is cheap, the decrypt happens below.
    const beforeHandle = await readCarriedHandle();

    const { encrypted, proof } = await encryptCode(secret);
    const call = {
      address: state.vaultAddress,
      abi: vaultAbi(),
      functionName: 'guess',
      args: [id, encrypted, proof],
      account: state.account,
    };

    const hash = await state.walletClient.writeContract(call);
    const receipt = await state.publicClient.waitForTransactionReceipt({ hash });
    const attemptLogs = parseEventLogs({ abi: vaultAbi(), eventName: 'GuessAttempt', logs: receipt.logs });
    const attempts = attemptLogs.length ? Number(attemptLogs[0].args.publicAttemptNo) : null;

    // The isEq handle only exists after execution, so read the one the mined transaction
    // stored (lastGuessOf). A simulated handle is not the mined handle and is never
    // ACL-granted to the player, so decrypting it can only fail.
    let handle = null;
    let success = null;
    try {
      handle = await state.publicClient.readContract({
        address: state.vaultAddress,
        abi: vaultAbi(),
        functionName: 'lastGuessOf',
        args: [id, state.account],
      });
      if (!isZeroHandle(handle)) success = toBool(await decryptHandle(handle));
    } catch {
      // Decryption is an async relayer round trip; leave success null if it is unavailable.
    }
    // A correct guess moves the vault loot into the encrypted carried balance. The payout is the
    // delta, not the balance: null when either side could not be decrypted.
    let loot = null;
    if (success === true && beforeHandle !== null) {
      try {
        const after = await decryptCarried(await readCarriedHandle());
        const before = await decryptCarried(beforeHandle);
        loot = after > before ? after - before : 0n;
      } catch {
        // The loot stays encrypted on chain even if the display decrypt fails.
      }
    }
    return ok({ txHash: hash, success, attempts, handle, loot });
  } catch (error) {
    return fail(error);
  }
}

/**
 * Acknowledge a crack the caller already decrypted, so the public counters and the attempt
 * mirror follow. Display-only on chain: it cannot move loot.
 * @param {bigint | number | string} vaultId
 * @returns {Promise<VaultResult<{ txHash: string }>>}
 */
export async function reportCrack(vaultId) {
  try {
    requireReady();
    const id = BigInt(vaultId);
    if (state.demo) return ok(demoReportCrack(Number(id)));

    const hash = await state.walletClient.writeContract({
      address: state.vaultAddress,
      abi: vaultAbi(),
      functionName: 'reportCrack',
      args: [id],
    });
    await state.publicClient.waitForTransactionReceipt({ hash });
    return ok({ txHash: hash });
  } catch (error) {
    return fail(error);
  }
}

/**
 * Re-arm every vault the connected account owns: the loot it was last armed with comes back
 * and its attempt counters are wiped. This is the on-chain half of a bust - the player's own
 * vaults come back, so the city can be worked again. Mission vaults belong to the game
 * account and are re-armed by the deployer (contracts/scripts/rearmVaults.ts).
 *
 * v1 has no re-arm, so it reports an empty list rather than failing the bust.
 * @returns {Promise<VaultResult<{ rearmed: bigint[] }>>}
 */
export async function rearmOwnVaults() {
  try {
    requireReady();
    if (state.demo || state.version !== 2) return ok({ rearmed: [] });

    const ids = await state.publicClient.readContract({
      address: state.vaultAddress,
      abi: vaultAbi(),
      functionName: 'vaultsOf',
      args: [state.account],
    });
    // One transaction at a time: parallel writes from one account would race for the nonce.
    const rearmed = [];
    for (const id of ids) {
      const hash = await state.walletClient.writeContract({
        address: state.vaultAddress,
        abi: vaultAbi(),
        functionName: 'rearm',
        args: [id],
      });
      await state.publicClient.waitForTransactionReceipt({ hash });
      rearmed.push(id);
    }
    return ok({ rearmed });
  } catch (error) {
    return fail(error);
  }
}

/**
 * Re-arm every demo vault: emptied vaults get their loot back and the attempt counters are
 * wiped, which is what a bust does to the city. A real chain owns that state, so this is a
 * no-op there - rearmOwnVaults() is the chain half.
 * @returns {{ ok: boolean, demo: boolean, error?: string }}
 */
export function resetDemo() {
  if (!state.demo) return { ok: false, demo: false, error: 'Not in demo mode.' };
  const vaults = demoVaults();
  for (const vault of Object.values(vaults)) vault.loot = seedLootOf(vault);
  demoSaveVaults(vaults);
  writeStore(DEMO_KEYS.attempts, {});
  return { ok: true, demo: true };
}

/**
 * Public per-player counters.
 * @param {string} [account] defaults to the connected account
 * @returns {Promise<VaultResult<{ player: string, crackedTotal: number, ownVaultCracked: number }>>}
 */
export async function getStats(account) {
  try {
    requireReady();
    if (state.demo) return ok(demoGetStats(account));

    const player = resolveAccount(account);
    const [crackedTotal, ownVaultCracked] = await state.publicClient.readContract({
      address: state.vaultAddress,
      abi: vaultAbi(),
      functionName: 'statsOf',
      args: [player],
    });
    return ok({ player, crackedTotal: Number(crackedTotal), ownVaultCracked: Number(ownVaultCracked) });
  } catch (error) {
    return fail(error);
  }
}

/**
 * Top players by vaults cracked.
 * @param {number} [limit] defaults to 10, capped at 100
 * @returns {Promise<VaultResult<Array<{ player: string, cracked: number }>>>}
 */
export async function getLeaderboard(limit = 10) {
  try {
    requireReady();
    const n = parseCount(limit);
    if (state.demo) return ok(demoGetLeaderboard(n));

    const [players, cracked] = await state.publicClient.readContract({
      address: state.vaultAddress,
      abi: vaultAbi(),
      functionName: 'leaderboard',
      args: [BigInt(n)],
    });
    return ok(players.map((player, index) => ({ player, cracked: Number(cracked[index] ?? 0) })));
  } catch (error) {
    return fail(error);
  }
}

/**
 * User-decrypt the player's encrypted loot balance (euint64).
 * @returns {Promise<VaultResult<bigint>>}
 */
export async function decryptBalance() {
  try {
    requireReady();
    if (state.demo) return ok(BigInt(demoBalanceOf(demoPlayer())));

    const handle = await state.publicClient.readContract({
      address: state.vaultAddress,
      abi: vaultAbi(),
      functionName: state.version === 2 ? 'carriedHandle' : 'balanceHandle',
      args: [state.account],
    });
    if (isZeroHandle(handle)) return ok(0n);
    return ok(toBigInt(await decryptHandle(handle)));
  } catch (error) {
    return fail(error);
  }
}

// ---------------------------------------------------------------------------------------------
// Real-chain helpers
// ---------------------------------------------------------------------------------------------

/** @returns {typeof CIPHER_VAULT_ABI | typeof CIPHER_VAULT_V2_ABI} the ABI of the deployed contract */
function vaultAbi() {
  return state.version === 2 ? CIPHER_VAULT_V2_ABI : CIPHER_VAULT_ABI;
}

/**
 * Which contract version the configured address runs. v2 answers VERSION(); v1 has no such
 * function, so a failed read means the original deployment - or an unreachable RPC, which the
 * first real call then reports.
 * @returns {Promise<number>}
 */
async function detectVersion() {
  try {
    const version = await state.publicClient.readContract({
      address: state.vaultAddress,
      abi: CIPHER_VAULT_V2_ABI,
      functionName: 'VERSION',
    });
    return Number(version) === 2 ? 2 : 1;
  } catch {
    return 1;
  }
}

/** @param {bigint | number | string} vaultId @returns {Promise<VaultInfo>} */
async function readVaultInfo(vaultId) {
  const [owner, district, x, z, exists] = await state.publicClient.readContract({
    address: state.vaultAddress,
    abi: vaultAbi(),
    functionName: 'vaultInfo',
    args: [BigInt(vaultId)],
  });
  return {
    vaultId: BigInt(vaultId),
    owner,
    district: Number(district),
    x: Number(x),
    z: Number(z),
    exists: Boolean(exists),
  };
}

/** @returns {Promise<bigint | null>} the oldest vault this account owns, null when it owns none */
async function readOwnVaultId() {
  if (state.version === 2) {
    const ids = await state.publicClient.readContract({
      address: state.vaultAddress,
      abi: vaultAbi(),
      functionName: 'vaultsOf',
      args: [state.account],
    });
    return ids.length ? ids[0] : null;
  }
  const vaultId = await state.publicClient.readContract({
    address: state.vaultAddress,
    abi: vaultAbi(),
    functionName: 'vaultOf',
    args: [state.account],
  });
  return vaultId && vaultId !== 0n ? vaultId : null;
}

/** @returns {Promise<string | null>} the carried-balance handle, or null when the read failed */
async function readCarriedHandle() {
  try {
    return await state.publicClient.readContract({
      address: state.vaultAddress,
      abi: vaultAbi(),
      functionName: 'carriedHandle',
      args: [state.account],
    });
  } catch {
    return null;
  }
}

/** @param {string | null} handle @returns {Promise<bigint>} the carried balance; 0 for an unset handle */
async function decryptCarried(handle) {
  if (handle === null || isZeroHandle(handle)) return 0n;
  return toBigInt(await decryptHandle(handle));
}

/**
 * Encrypt one or more typed values in a single input proof bound to this contract and this user.
 * The handle order matches the value order.
 * @param {Array<{ value: bigint, type: 'euint8' | 'euint64' }>} values
 * @returns {Promise<{ encryptedValues: string[], proof: string }>}
 */
async function encryptValues(values) {
  const { encryptedValues, inputProof } = await state.sdk.encrypt({
    values,
    contractAddress: state.vaultAddress,
    userAddress: state.account,
  });
  if (!encryptedValues?.length) throw new Error('Zama SDK returned no encrypted value.');
  return { encryptedValues, proof: inputProof };
}

/**
 * Encrypt a 3-digit code as an externalEuint8 bound to this contract and this user.
 * @param {number} code
 * @returns {Promise<{ encrypted: string, proof: string }>}
 */
async function encryptCode(code) {
  const { encryptedValues, proof } = await encryptValues([{ value: BigInt(code), type: 'euint8' }]);
  return { encrypted: encryptedValues[0], proof };
}

/**
 * User-decrypt one handle through the Zama SDK (EIP-712 permit signed once, then cached).
 * @param {string} handle
 * @returns {Promise<unknown>}
 */
async function decryptHandle(handle) {
  const decrypted = await state.sdk.decryption.decryptValues([
    { encryptedValue: handle, contractAddress: state.vaultAddress },
  ]);
  if (!decrypted || typeof decrypted !== 'object') return undefined;
  if (handle in decrypted) return decrypted[handle];
  const key = Object.keys(decrypted).find((candidate) => candidate.toLowerCase() === String(handle).toLowerCase());
  return key ? decrypted[key] : undefined;
}

/**
 * Read every vault into the per-init cache. v2 enumerates ids 1..totalVaults(); v1 has no
 * enumerator, so ids are probed until MISS_TOLERANCE consecutive misses (cracked vaults may
 * leave holes) or MAX_PROBES.
 * @returns {Promise<VaultInfo[]>}
 */
async function listOnChainVaults() {
  const batchSize = 5;

  if (state.version === 2) {
    const total = Number(
      await state.publicClient.readContract({
        address: state.vaultAddress,
        abi: vaultAbi(),
        functionName: 'totalVaults',
      }),
    );
    for (let from = 1; from <= total; from += batchSize) {
      const ids = [];
      for (let id = from; id < from + batchSize && id <= total; id += 1) ids.push(BigInt(id));
      const infos = await Promise.all(ids.map((vaultId) => readVaultInfo(vaultId)));
      for (const info of infos) if (info.exists) vaultCache.set(String(info.vaultId), info);
    }
    return [...vaultCache.values()].sort((a, b) => Number(a.vaultId - b.vaultId));
  }

  let id = probeHigh > MISS_TOLERANCE ? probeHigh - MISS_TOLERANCE + 1 : 1;
  let misses = 0;
  let probes = 0;

  while (misses < MISS_TOLERANCE && probes < MAX_PROBES) {
    const ids = [];
    for (let i = 0; i < batchSize && probes < MAX_PROBES; i += 1) {
      ids.push(BigInt(id));
      id += 1;
      probes += 1;
    }
    const infos = await Promise.all(ids.map((vaultId) => readVaultInfo(vaultId)));
    for (const info of infos) {
      if (info.exists) {
        vaultCache.set(String(info.vaultId), info);
        if (Number(info.vaultId) > probeHigh) probeHigh = Number(info.vaultId);
        misses = 0;
      } else {
        misses += 1;
        if (misses >= MISS_TOLERANCE) break;
      }
    }
  }
  return [...vaultCache.values()].sort((a, b) => Number(a.vaultId - b.vaultId));
}

/** @param {string} [account] @returns {string} */
function resolveAccount(account) {
  const value = account ?? state.account;
  if (!value) throw new Error('No wallet account available.');
  return value;
}

/** @param {unknown} handle @returns {boolean} */
function isZeroHandle(handle) {
  return !handle || String(handle).toLowerCase() === ZERO_HANDLE;
}

// ---------------------------------------------------------------------------------------------
// Demo backend - same API shape, localStorage state, clearly tagged with `demo: true`.
// Seeded rival vaults use codes 123 / 234 / 199 so the crack loop is playtestable.
// ---------------------------------------------------------------------------------------------

const DEMO_KEYS = {
  vaults: `${STORE_PREFIX}demo.vaults`,
  balances: `${STORE_PREFIX}demo.balances`,
  stats: `${STORE_PREFIX}demo.stats`,
  attempts: `${STORE_PREFIX}demo.attempts`,
  sequence: `${STORE_PREFIX}demo.sequence`,
};
const DEMO_STARTER_LOOT = 0; // every player starts broke: the first loot must be cracked, not minted
const DEMO_PENALTY = 100;
const DEMO_SEED_LOOT = 500;
/** Fixed id of the opening story vault; gameplay/storyVault.js points the mission at it. */
export const STORY_VAULT_ID = 9001;
/**
 * Story vault records: the opening heist plus one payday per stage. The ids/codes mirror
 * STORY_VAULT / PAYDAY_VAULTS in gameplay/storyVault.js. They are story props, not banks:
 * demoSeed resets them on every boot so the beats always pay.
 */
const STORY_SEEDS = [
  { id: STORY_VAULT_ID, code: 42, loot: 2500 }, // VC RAND's vault: his birthday, 0-4-2
  { id: 9002, code: 111, loot: 3000 }, // SEED payday
  { id: 9003, code: 222, loot: 8000 }, // SERIES A payday
  { id: 9004, code: 255, loot: 20000 }, // IPO payday
];
const STORY_OWNER = `0x${'d4'.repeat(20)}`;

/** @param {string} key @param {any} fallback */
function readStore(key, fallback) {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

/** @param {string} key @param {any} value */
function writeStore(key, value) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota / private mode: the demo keeps working for this page load without persistence.
  }
}

/** @param {string} [account] */
function demoPlayer(account) {
  return String(account ?? state.account ?? 'guest').toLowerCase();
}

/** @param {any} vault @returns {number} the loot a re-armed vault holds */
function seedLootOf(vault) {
  return Number.isFinite(vault?.seedLoot) ? vault.seedLoot : DEMO_SEED_LOOT + Number(vault?.vaultId ?? 0) * 25;
}

function demoSeed() {
  const vaults = readStore(DEMO_KEYS.vaults, {});
  if (Object.keys(vaults).length === 0) {
    const rivals = [
      { owner: `0x${'a1'.repeat(20)}`, district: 0, x: -40, z: 12, code: 123 },
      { owner: `0x${'b2'.repeat(20)}`, district: 1, x: 55, z: -30, code: 234 },
      { owner: `0x${'c3'.repeat(20)}`, district: 2, x: 120, z: 80, code: 199 },
    ];
    let sequence = 0;
    for (const rival of rivals) {
      sequence += 1;
      const loot = DEMO_SEED_LOOT + sequence * 25;
      vaults[String(sequence)] = { vaultId: sequence, loot, seedLoot: loot, ...rival };
    }
    writeStore(DEMO_KEYS.sequence, sequence);
    console.info('[CipherVault demo] seeded rival vaults use codes 123 / 234 / 199.');
  }
  // Story vaults are story props, not banks: they are reset on every boot so the beats always
  // have loot and the pad always accepts the hinted codes, even after an earlier session
  // emptied them. Their records sit off the street grid on purpose - gameplay/storyVault.js
  // places the one crate the player can walk up to - so the crate world never drops a second
  // crackable copy in the city.
  for (const seed of STORY_SEEDS) {
    vaults[String(seed.id)] = {
      vaultId: seed.id,
      owner: STORY_OWNER,
      district: 0,
      x: 4000,
      z: 4000,
      code: seed.code,
      loot: seed.loot,
      seedLoot: seed.loot,
    };
  }
  writeStore(DEMO_KEYS.vaults, vaults);
  // A sealed-out pad from an earlier session must not carry over either.
  const attempts = readStore(DEMO_KEYS.attempts, {});
  for (const key of Object.keys(attempts)) if (STORY_SEEDS.some((seed) => key.startsWith(`${seed.id}:`))) delete attempts[key];
  writeStore(DEMO_KEYS.attempts, attempts);
}

/** @param {any} vault @returns {VaultInfo | null} */
function demoPublicVault(vault) {
  if (!vault) return null;
  return {
    vaultId: BigInt(vault.vaultId),
    owner: vault.owner,
    district: vault.district,
    x: vault.x,
    z: vault.z,
    exists: true,
  };
}

function demoVaults() {
  return readStore(DEMO_KEYS.vaults, {});
}

/** @param {Record<string, any>} vaults */
function demoSaveVaults(vaults) {
  writeStore(DEMO_KEYS.vaults, vaults);
}

/** @param {string} player */
function demoFindOwnVault(player) {
  return (
    Object.values(demoVaults())
      .filter((vault) => vault.owner === player)
      .sort((a, b) => a.vaultId - b.vaultId)[0] ?? null
  );
}

/** @param {string} player */
function demoBalanceOf(player) {
  const balances = readStore(DEMO_KEYS.balances, {});
  return Number.isFinite(balances[player]) ? balances[player] : DEMO_STARTER_LOOT;
}

/** @param {string} player @param {number} amount */
function demoSetBalance(player, amount) {
  const balances = readStore(DEMO_KEYS.balances, {});
  balances[player] = Math.max(0, Math.round(amount));
  writeStore(DEMO_KEYS.balances, balances);
  return balances[player];
}

/** @param {string} player @param {'crackedTotal' | 'ownVaultCracked'} key */
function demoBumpStat(player, key) {
  const stats = readStore(DEMO_KEYS.stats, {});
  const entry = stats[player] ?? { crackedTotal: 0, ownVaultCracked: 0 };
  entry[key] = (entry[key] ?? 0) + 1;
  stats[player] = entry;
  writeStore(DEMO_KEYS.stats, stats);
}

/** @returns {VaultInfo | null} */
function demoGetMyVault() {
  return demoPublicVault(demoFindOwnVault(demoPlayer()));
}

/** @returns {VaultInfo[]} */
function demoListVaults() {
  return Object.values(demoVaults())
    .sort((a, b) => a.vaultId - b.vaultId)
    .map((vault) => demoPublicVault(vault))
    .filter(Boolean);
}

/** @param {{ district: number, x: number, z: number, code: number }} params */
function demoHideVault({ district, x, z, code }) {
  const player = demoPlayer();
  const vaults = demoVaults();
  const existing = Object.values(vaults).find((vault) => vault.owner === player && vault.district === district);
  if (existing) throw new Error(`You already hid a vault in district ${district}.`);

  const sequence = readStore(DEMO_KEYS.sequence, 0) + 1;
  writeStore(DEMO_KEYS.sequence, sequence);
  const loot = DEMO_SEED_LOOT + sequence * 25;
  vaults[String(sequence)] = {
    vaultId: sequence,
    owner: player,
    district,
    x,
    z,
    code,
    loot,
    seedLoot: loot,
  };
  demoSaveVaults(vaults);
  return { vaultId: BigInt(sequence), txHash: `demo:hide:${sequence}` };
}

/** @param {number} vaultId @param {number} code */
function demoGuess(vaultId, code) {
  const player = demoPlayer();
  const vaults = demoVaults();
  const vault = vaults[String(vaultId)];
  if (!vault) throw new Error(`Vault ${vaultId} does not exist.`);
  if (vault.owner === player) throw new Error('You cannot crack your own vault.');

  const attempts = readStore(DEMO_KEYS.attempts, {});
  const attemptKey = `${vaultId}:${player}`;
  const txHash = `demo:guess:${vaultId}:${Date.now()}`;

  if (code === vault.code) {
    const loot = vault.loot;
    vault.loot = 0;
    vaults[String(vaultId)] = vault;
    demoSaveVaults(vaults);
    delete attempts[attemptKey];
    writeStore(DEMO_KEYS.attempts, attempts);
    return { txHash, success: true, attempts: 0, loot };
  }

  const wrong = (attempts[attemptKey] ?? 0) + 1;
  if (wrong >= 3) {
    delete attempts[attemptKey];
    const balance = demoBalanceOf(player);
    const penalty = Math.min(DEMO_PENALTY, balance);
    demoSetBalance(player, balance - penalty);
    vault.loot += penalty;
    vaults[String(vaultId)] = vault;
    demoSaveVaults(vaults);
    writeStore(DEMO_KEYS.attempts, attempts);
    return { txHash, success: false, attempts: 3, penalty };
  }
  attempts[attemptKey] = wrong;
  writeStore(DEMO_KEYS.attempts, attempts);
  return { txHash, success: false, attempts: wrong };
}

/** @param {number} vaultId */
function demoReportCrack(vaultId) {
  const player = demoPlayer();
  const vault = demoVaults()[String(vaultId)];
  if (!vault) throw new Error(`Vault ${vaultId} does not exist.`);
  if (vault.owner === player) throw new Error('You cannot crack your own vault.');
  demoBumpStat(player, 'crackedTotal');
  demoBumpStat(vault.owner, 'ownVaultCracked');
  return { txHash: `demo:report:${vaultId}:${Date.now()}` };
}

/** @param {string} [account] */
function demoGetStats(account) {
  const player = demoPlayer(account);
  const stats = readStore(DEMO_KEYS.stats, {});
  const entry = stats[player] ?? {};
  return { player, crackedTotal: entry.crackedTotal ?? 0, ownVaultCracked: entry.ownVaultCracked ?? 0 };
}

/** @param {number} limit */
function demoGetLeaderboard(limit) {
  const stats = readStore(DEMO_KEYS.stats, {});
  const rows = Object.entries(stats)
    .map(([player, entry]) => ({ player, cracked: entry.crackedTotal ?? 0 }))
    .filter((row) => row.cracked > 0)
    .sort((a, b) => b.cracked - a.cracked);
  const me = demoPlayer();
  if (!rows.some((row) => row.player === me)) rows.push({ player: me, cracked: 0 });
  return rows.slice(0, limit);
}

// ---------------------------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------------------------

/** @param {string} value @returns {string} */
function asString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @returns {string} */
function resolveVaultAddress() {
  return asString(config.VAULT_ADDRESS) || asString(ENV.VITE_VAULT_ADDRESS);
}

/** @returns {string} */
function resolveRpcUrl() {
  return asString(config.RPC) || asString(config.CHAIN?.rpc) || asString(ENV.VITE_SEPOLIA_RPC);
}

function resetState() {
  state.ready = false;
  state.account = null;
  state.provider = null;
  state.publicClient = null;
  state.walletClient = null;
  state.sdk = null;
  state.demo = true;
  state.vaultAddress = '';
  state.chainId = null;
  state.version = 1;
  vaultCache = new Map();
  probeHigh = 0;
}

function requireReady() {
  if (!state.ready) throw new Error('CipherVault client is not initialised. Call initVaultClient() first.');
  if (!state.demo && (!state.sdk || !state.walletClient || !state.account)) {
    throw new Error('CipherVault client lost its wallet or SDK context. Re-run initVaultClient().');
  }
}

/** @template T @param {T} data @returns {VaultResult<T>} */
function ok(data) {
  return { ok: true, data, demo: state.demo };
}

/** @param {unknown} error @returns {{ ok: false, error: string, demo: boolean }} */
function fail(error) {
  return { ok: false, error: errorMessage(error), demo: state.demo };
}

/** @param {unknown} error @returns {string} */
function errorMessage(error) {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'Unknown CipherVault error';
}

/** @param {number | string} code @returns {number} */
function parseCode(code) {
  const value = Number(code);
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new Error('Vault code must be an integer from 000 to 255.');
  }
  return value;
}

/** @param {unknown} value @param {string} label @returns {number} */
function parseUint32(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 4294967295) {
    throw new Error(`${label} must be a uint32.`);
  }
  return number;
}

/** @param {unknown} value @param {string} label @returns {number} */
function parseInt32(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < -2147483648 || number > 2147483647) {
    throw new Error(`${label} must be an int32.`);
  }
  return number;
}

/** @param {unknown} value @returns {number} */
function parseCount(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) return 10;
  return Math.min(number, 100);
}

/** @param {unknown} value @returns {bigint} */
function toBigInt(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(Math.trunc(value));
  if (typeof value === 'boolean') return value ? 1n : 0n;
  if (typeof value === 'string' && value.trim() !== '') {
    try {
      return BigInt(value);
    } catch {
      return 0n;
    }
  }
  return 0n;
}

/** @param {unknown} value @returns {boolean} */
function toBool(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value !== 0n;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return value !== '' && value !== '0' && value.toLowerCase() !== 'false';
  return Boolean(value);
}
