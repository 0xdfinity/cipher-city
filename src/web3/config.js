// Cipher City chain configuration.
//
// Sepolia is the only supported network: the vault contract and the FHE coprocessor live
// there, so a wallet on another chain cannot join a district. Values come from Vite env vars
// (see .env.example); the RPC falls back to a public node so a dev build works without an
// .env file. In plain Node `import.meta.env` is undefined, hence the optional chaining.
/** Sepolia chain id (decimal). */
export const CHAIN_ID = 11155111;

/** Sepolia chain id as the hex string EIP-1193 wallets expect. */
export const SEPOLIA_HEX = '0xaa36a7';

/** Chain metadata used by the connect gate and the vault client. */
export const CHAIN = {
  id: CHAIN_ID,
  hexId: SEPOLIA_HEX,
  name: 'Sepolia',
  rpc: import.meta.env?.VITE_SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com',
  explorer: 'https://sepolia.etherscan.io',
  /** CipherVault address; empty until the contract is deployed. */
  vaultAddress: import.meta.env?.VITE_VAULT_ADDRESS ?? '',
};

/** CipherVault contract address on Sepolia (may be empty before deployment). */
export const VAULT_ADDRESS = CHAIN.vaultAddress;

/** Sepolia RPC endpoint (public node fallback), for clients that import it directly. */
export const RPC = CHAIN.rpc;

// EIP-3085 parameters for wallets that do not know Sepolia yet (wallet_addEthereumChain).
export const SEPOLIA_ADD_PARAMS = {
  chainId: SEPOLIA_HEX,
  chainName: 'Sepolia',
  nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: [CHAIN.rpc],
  blockExplorerUrls: [CHAIN.explorer],
};
