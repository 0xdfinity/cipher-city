// wagmi (vanilla @wagmi/core) connection layer for Cipher City.
//
// Three doors into the game, all behind the wallet singleton in wallet.js:
// - Coinbase Smart Wallet: coinbaseWallet connector in smart-wallet-only mode (passkey UX).
// - Browser wallet: one connector per EIP-6963 wallet (MetaMask, OKX, Rabby, ...). With several
//   extensions installed window.ethereum is contested (the last injected provider wins), so the
//   gate lists every announced wallet and connects the exact one the player picks.
// - Burner: a local viem key in localStorage behind a minimal EIP-1193 provider - no popups at
//   all, used for testnet play and for testing every vault transaction end to end.
//
// Session permissions (ERC-7715): after a smart-wallet connect we ask the wallet to grant a
// scoped native-token permission to an ephemeral session key. Wallets that do not implement
// wallet_grantPermissions answer 4200 / method-not-found; wallet.js logs that once and the send
// path keeps the ordinary per-transaction confirmation. Redeeming a granted permission
// (ERC-7710) is a follow-up: the grant is cached on the wallet singleton so a later send path
// can redeem it, but the current vault client still sends through the wallet provider.
import { connect, createConfig, disconnect, getAccount, reconnect, switchChain, watchAccount } from '@wagmi/core';
import { coinbaseWallet, injected } from '@wagmi/connectors';
import { createPublicClient, createWalletClient, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { CHAIN_ID, RPC, SEPOLIA_ADD_PARAMS, SEPOLIA_HEX } from './config.js';

const BURNER_KEY = 'ciphercity.burnerKey';
const SESSION_KEY = 'ciphercity.sessionKey';

const storage = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null; // Private mode or blocked storage: the burner just does not persist.
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  },
};

/** True when a browser wallet extension injected window.ethereum (legacy or EIP-6963). */
export function hasInjectedWallet() {
  return typeof window !== 'undefined' && Boolean(window.ethereum);
}

/**
 * The shared wagmi config: Sepolia only, one HTTP transport, smart-wallet + injected connectors.
 * multiInjectedProviderDiscovery is @wagmi/core's default (true); it turns every EIP-6963
 * announcement into its own injected connector, so MetaMask, OKX Wallet and Rabby never share
 * one contested window.ethereum.
 */
export const wagmiConfig = createConfig({
  chains: [sepolia],
  transports: { [sepolia.id]: http(RPC, { batch: true }) },
  connectors: [
    coinbaseWallet({ appName: 'Cipher City', preference: 'smartWalletOnly' }),
    ...(hasInjectedWallet() ? [injected()] : []),
  ],
});

/**
 * Every injected wallet wagmi discovered, one entry per installed extension. EIP-6963 wallets
 * announce their own provider, so with several extensions installed each gets its own row
 * instead of fighting over window.ethereum. The generic `injected` connector is only listed
 * when no announcing wallet exists (a legacy extension): offering it next to the real ones is
 * exactly how a player ends up in a wallet they never chose.
 * @returns {{ id: string, name: string, icon?: string, connector: any }[]}
 */
export function listInjectedWallets() {
  const connectors = wagmiConfig.connectors.filter(
    (connector) => connector.type === 'injected' || connector.type === 'coinbaseWallet',
  );
  const announced = connectors.filter(
    (connector) => connector.type === 'injected' && connector.id !== 'injected',
  );
  return connectors
    .filter((connector) => connector.id !== 'injected' || announced.length === 0)
    .map((connector) => ({
      id: connector.id,
      name: connector.id === 'injected' ? 'Browser wallet' : connector.name,
      icon: connector.icon ?? undefined,
      connector,
    }));
}

/**
 * Find the connector behind one of the gate's buttons.
 * @param {'coinbase' | 'injected'} kind
 * @param {string} [connectorId] Exact connector id (EIP-6963 rdns) from the wallet picker.
 * @returns {any}
 */
function findConnector(kind, connectorId) {
  const connectors = wagmiConfig.connectors;
  if (connectorId) {
    const exact =
      connectors.find((connector) => connector.id === connectorId) ??
      connectors.find((connector) => connector.id.toLowerCase() === String(connectorId).toLowerCase());
    if (!exact) throw new Error('That wallet is no longer available. Pick another one.');
    return exact;
  }
  if (kind === 'coinbase') {
    const found = connectors.find((connector) => connector.id.toLowerCase().includes('coinbase'));
    if (!found) throw new Error('Smart wallet connector unavailable.');
    return found;
  }
  const found = connectors.find((connector) => connector.type === 'injected' || connector.id === 'injected');
  if (!found) throw new Error('No browser wallet found.');
  return found;
}

/**
 * True when an error (or one of its causes) reports that the connector is already connected.
 * wagmi throws ConnectorAlreadyConnectedError when the connector it is asked to connect is
 * already the current one - a state a refresh or a second click can produce.
 * @param {unknown} err
 * @returns {boolean}
 */
function isAlreadyConnected(err) {
  for (let current = err, depth = 0; current && depth < 6; current = current.cause, depth++) {
    if (current?.name === 'ConnectorAlreadyConnectedError') return true;
    if (/already connected/i.test(String(current?.message ?? ''))) return true;
  }
  return false;
}

/**
 * Read account and chain straight from a connector that wagmi already considers connected,
 * without going through connect() again.
 * @param {any} connector
 * @returns {Promise<{ accounts: string[], chainId: number | null }>}
 */
async function readConnectorAccounts(connector) {
  const accounts = await connector.getAccounts().catch(() => []);
  const chainId = await connector.getChainId().catch(() => null);
  return { accounts: [...accounts], chainId };
}

/**
 * Connect one of the wagmi connectors and hand back the EIP-1193 provider the vault client needs.
 * @param {'coinbase' | 'injected'} kind
 * @param {string} [connectorId] Exact connector id when the player picked a wallet.
 * @returns {Promise<{ account: string | null, chainId: number | null, provider: any, connectorId: string }>}
 */
export async function connectWallet(kind = 'injected', connectorId) {
  const connector = findConnector(kind, connectorId);
  // Checked before connect() so a locked or removed extension gets a plain explanation instead
  // of a provider-not-found error from deep inside wagmi.
  const provider = await connector.getProvider();
  if (!provider) throw new Error(`${connector.name} is not ready. Open the wallet extension, then retry.`);

  let accounts;
  let chainId;
  // If wagmi already tracks this connector as connected (another click, another tab, or a
  // restored session), connect() would answer ConnectorAlreadyConnectedError. Reuse the
  // connection and read the account from the wallet instead.
  const existing = getAccount(wagmiConfig);
  if (existing.status === 'connected' && existing.connector?.id === connector.id) {
    ({ accounts, chainId } = await readConnectorAccounts(connector));
    chainId = chainId ?? existing.chainId ?? null;
  } else {
    try {
      ({ accounts, chainId } = await connect(wagmiConfig, { connector }));
    } catch (err) {
      // The connector is authorized but wagmi refused to connect it again. Recover the live
      // account so the gate proceeds instead of dead-ending on "Connector already connected."
      if (!isAlreadyConnected(err) || !(await connector.isAuthorized().catch(() => false))) throw err;
      ({ accounts, chainId } = await readConnectorAccounts(connector));
    }
  }

  if (!accounts?.length) {
    // OKX (and some other extensions) resolve connect() before the account is readable. Ask
    // that connector's own provider once, directly, then re-read.
    await provider.request({ method: 'eth_requestAccounts' }).catch(() => {});
    accounts = await connector.getAccounts().catch(() => []);
    chainId = chainId ?? (await connector.getChainId().catch(() => null));
  }
  if (!accounts?.length) throw new Error(`${connector.name} returned no account. Unlock it and retry.`);

  // connector.getProvider() is the same EIP-1193 surface window.ethereum exposes, so
  // vaultClient (custom(provider)) works unchanged for both smart and browser wallets.
  return { account: accounts[0], chainId: chainId ?? null, provider, connectorId: connector.id };
}

/**
 * Connect the injected wallet the player picked in the gate.
 * @param {string} id Connector id from listInjectedWallets (EIP-6963 rdns, or 'injected').
 * @returns {ReturnType<typeof connectWallet>}
 */
export async function connectInjected(id) {
  return connectWallet('injected', id);
}

/**
 * Restore the connection wagmi persisted from an earlier visit - no wallet popup. Only runs
 * when wagmi actually has a stored connection, so a first visit never pokes every extension.
 * @returns {Promise<{ account: string, chainId: number | null, provider: any, connectorId: string, kind: 'smart' | 'browser' } | null>}
 */
export async function reconnectWallet() {
  if (!wagmiConfig.state.connections.size) return null;
  try {
    await reconnect(wagmiConfig);
  } catch {
    return null;
  }
  const account = getAccount(wagmiConfig);
  if (account.status !== 'connected' || !account.address || !account.connector) return null;
  const provider = await account.connector.getProvider().catch(() => null);
  if (!provider) return null;
  return {
    account: account.address,
    chainId: account.chainId ?? null,
    provider,
    connectorId: account.connector.id,
    kind: account.connector.id.toLowerCase().includes('coinbase') ? 'smart' : 'browser',
  };
}

/** Disconnect the current wagmi connection (the wallet keeps its own authorisation). */
export async function disconnectWallet() {
  await disconnect(wagmiConfig);
}

/**
 * Watch the wagmi account store (backed by its subscribe mechanism) for account/chain changes.
 * @param {(update: { account: string | null, chainId: number | null, connected: boolean, connectorId: string | null }) => void} listener
 * @returns {() => void} Unsubscribe.
 */
export function watchWallet(listener) {
  return watchAccount(wagmiConfig, {
    onChange(account) {
      listener({
        account: account.address ?? null,
        chainId: account.chainId ?? null,
        connected: account.isConnected,
        connectorId: account.connector?.id ?? null,
      });
    },
  });
}

/**
 * Move a connected wallet to Sepolia, adding the chain first when the wallet does not know it.
 * Uses the raw provider (same flow as before wagmi) so injected wallets and smart wallets share it.
 * @param {any} provider EIP-1193 provider.
 * @returns {Promise<number>} The chain id after the switch.
 */
export async function switchWalletChain(provider) {
  if (!provider?.request) throw new Error('No browser wallet found.');
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_HEX }] });
  } catch (err) {
    if (String(err?.code) !== '4902') throw err;
    await provider.request({ method: 'wallet_addEthereumChain', params: [SEPOLIA_ADD_PARAMS] });
  }
  // Keep wagmi's own chain state in step when this provider belongs to a wagmi connection.
  try {
    await switchChain(wagmiConfig, { chainId: sepolia.id });
  } catch {
    // Already on Sepolia (or not a wagmi connection): the provider is the source of truth.
  }
  return parseInt(await provider.request({ method: 'eth_chainId' }), 16);
}

// ---------------------------------------------------------------------------------------------
// Burner wallet - zero popups
// ---------------------------------------------------------------------------------------------

/** @param {string | null} key @returns {key is `0x${string}`} */
function isPrivateKey(key) {
  return Boolean(key) && /^0x[0-9a-fA-F]{64}$/.test(String(key));
}

/**
 * The burner account: a viem private key generated once and kept in localStorage. Reused across
 * reloads so test funds survive; never sent anywhere except as signed transactions. It is an
 * unencrypted hot key - testnet only, as the gate says.
 * @returns {import('viem').LocalAccount}
 */
export function burnerAccount() {
  let key = storage.get(BURNER_KEY);
  if (!isPrivateKey(key)) {
    key = generatePrivateKey();
    storage.set(BURNER_KEY, key);
  }
  return privateKeyToAccount(/** @type {`0x${string}`} */ (key));
}

/**
 * The burner address when a key already exists, without generating one. The connect gate uses
 * it to show who the quick-play wallet is (and whether it needs testnet funds).
 * @returns {string | null}
 */
export function storedBurnerAddress() {
  const key = storage.get(BURNER_KEY);
  return isPrivateKey(key) ? privateKeyToAccount(/** @type {`0x${string}`} */ (key)).address : null;
}

/** Sepolia balance of the burner, in wei. */
export async function burnerBalance() {
  const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC) });
  return publicClient.getBalance({ address: burnerAccount().address });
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
 * Minimal EIP-1193 provider backed by viem: a local account signs transactions, typed data and
 * messages in-page, and every read is forwarded to the Sepolia RPC. This is what makes the
 * burner path popup-free - vaultClient talks to it exactly like it talks to a real wallet.
 * @returns {{ provider: any, account: string }}
 */
export function createBurnerProvider() {
  const account = burnerAccount();
  const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC) });
  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(RPC) });
  const listeners = new Map();

  const provider = {
    /** Marker so the app/UI can tell a burner from a real wallet. */
    isBurner: true,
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
          // Callers disagree on the order; the address is the 20-byte hex argument, the rest is
          // the message (viem sends [message, address]).
          const [first, second] = params;
          const isAddress = (value) => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
          const message = isAddress(first) && !isAddress(second) ? second : first;
          return walletClient.signMessage({ account, message: { raw: message } });
        }
        case 'wallet_grantPermissions':
          throw Object.assign(new Error('The burner wallet does not support session permissions.'), { code: 4200 });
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
  return { provider, account: account.address };
}

// ---------------------------------------------------------------------------------------------
// ERC-7715 session permissions (best effort)
// ---------------------------------------------------------------------------------------------

/** Ephemeral session key used for the permission request; persisted so a redeem path can reuse it. */
export function sessionSigner() {
  let key = storage.get(SESSION_KEY);
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    key = generatePrivateKey();
    storage.set(SESSION_KEY, key);
  }
  return privateKeyToAccount(/** @type {`0x${string}`} */ (key));
}

/**
 * Ask the connected smart wallet for a scoped native-token permission for the session key.
 * Callers treat this as best effort: unsupported wallets throw and keep per-tx confirmation.
 * @param {any} provider EIP-1193 provider.
 * @returns {Promise<any>} The wallet's permission response.
 */
export async function requestSessionPermission(provider) {
  const signer = sessionSigner();
  const now = Math.floor(Date.now() / 1000);
  return provider.request({
    method: 'wallet_grantPermissions',
    params: [
      {
        chainId: SEPOLIA_HEX,
        expiry: now + 24 * 60 * 60,
        signer: { type: 'account', data: { address: signer.address } },
        permissions: [
          {
            type: 'native-token-transfer',
            data: { allowance: `0x${(10n ** 15n).toString(16)}`, startTime: now },
          },
        ],
      },
    ],
  });
}
