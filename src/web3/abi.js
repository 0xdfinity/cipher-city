// CipherVault contract ABI (FHEVM on Sepolia).
//
// Mirrors the pinned interface in PLAN.md / contracts/src/CipherVault.sol.
// FHEVM user-defined value types are bytes32 handles on the wire, so `externalEuint8`
// inputs and `ebool` outputs are declared as `bytes32` here - that is exactly how viem
// must encode and decode them.
//
// Consumers: src/web3/vaultClient.js. Regenerate by hand only - no codegen in this repo.

/** @type {const} */
export const CIPHER_VAULT_ABI = [
  // ---------------------------------------------------------------------------------------
  // Writes
  // ---------------------------------------------------------------------------------------
  {
    type: 'function',
    name: 'hideVault',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'district', type: 'uint32' },
      { name: 'x', type: 'int32' },
      { name: 'z', type: 'int32' },
      { name: 'encCode', type: 'bytes32' }, // externalEuint8
      { name: 'proof', type: 'bytes' },
    ],
    outputs: [{ name: 'vaultId', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'guess',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'vaultId', type: 'uint256' },
      { name: 'encGuess', type: 'bytes32' }, // externalEuint8
      { name: 'proof', type: 'bytes' },
    ],
    outputs: [{ name: '', type: 'bytes32' }], // ebool, decryptable by msg.sender only
  },
  {
    type: 'function',
    name: 'lastGuessOf',
    stateMutability: 'view',
    inputs: [
      { name: 'vaultId', type: 'uint256' },
      { name: 'player', type: 'address' },
    ],
    outputs: [{ name: '', type: 'bytes32' }], // the ebool handle the mined guess produced
  },
  {
    type: 'function',
    name: 'carriedHandle',
    stateMutability: 'view',
    inputs: [{ name: 'player', type: 'address' }],
    outputs: [{ name: '', type: 'bytes32' }], // euint64 handle of loot carried (user-decryptable)
  },
  {
    type: 'function',
    name: 'stash',
    stateMutability: 'nonpayable',
    inputs: [],
    outputs: [],
  },
  {
    type: 'function',
    name: 'reportCrack',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'vaultId', type: 'uint256' }],
    outputs: [],
  },

  // ---------------------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------------------
  {
    type: 'function',
    name: 'vaultOf',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }],
    outputs: [{ name: 'vaultId', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'vaultInfo',
    stateMutability: 'view',
    inputs: [{ name: 'vaultId', type: 'uint256' }],
    outputs: [
      { name: 'owner', type: 'address' },
      { name: 'district', type: 'uint32' },
      { name: 'x', type: 'int32' },
      { name: 'z', type: 'int32' },
      { name: 'exists', type: 'bool' },
    ],
  },
  {
    type: 'function',
    name: 'statsOf',
    stateMutability: 'view',
    inputs: [{ name: 'player', type: 'address' }],
    outputs: [
      { name: 'crackedTotal', type: 'uint32' },
      { name: 'ownVaultCracked', type: 'uint32' },
    ],
  },
  {
    type: 'function',
    name: 'balanceHandle',
    stateMutability: 'view',
    inputs: [{ name: 'player', type: 'address' }],
    outputs: [{ name: '', type: 'bytes32' }], // euint64 handle for user decryption
  },
  {
    type: 'function',
    name: 'leaderboard',
    stateMutability: 'view',
    inputs: [{ name: 'n', type: 'uint256' }],
    outputs: [
      { name: 'players', type: 'address[]' },
      { name: 'cracked', type: 'uint32[]' },
    ],
  },

  // ---------------------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------------------
  {
    type: 'event',
    name: 'VaultHidden',
    anonymous: false,
    inputs: [
      { name: 'vaultId', type: 'uint256', indexed: true },
      { name: 'owner', type: 'address', indexed: true },
      { name: 'district', type: 'uint32', indexed: false },
      { name: 'x', type: 'int32', indexed: false },
      { name: 'z', type: 'int32', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'GuessAttempt',
    anonymous: false,
    inputs: [
      { name: 'vaultId', type: 'uint256', indexed: true },
      { name: 'guesser', type: 'address', indexed: true },
      { name: 'publicAttemptNo', type: 'uint8', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'VaultCracked',
    anonymous: false,
    inputs: [
      { name: 'vaultId', type: 'uint256', indexed: true },
      { name: 'cracker', type: 'address', indexed: true },
    ],
  },
  {
    type: 'event',
    name: 'LootStashed',
    anonymous: false,
    inputs: [
      { name: 'owner', type: 'address', indexed: true },
      { name: 'vaultId', type: 'uint256', indexed: true },
    ],
  },
];

/**
 * CipherVaultV2: the same handles on the wire, a different contract shape.
 *
 * What changed against v1: a wallet may hide many vaults (vaultsOf), hiding arms the vault out
 * of carried loot instead of minting, an owner may crack their own vault as a withdrawal,
 * rearm puts the seed loot back and wipes every attempt, and vaultInfo also returns the epoch.
 * `VERSION()` is how the client tells the two apart - see vaultClient.js.
 *
 * Consumers: src/web3/vaultClient.js. Regenerate by hand only - no codegen in this repo.
 *
 * @type {const}
 */
export const CIPHER_VAULT_V2_ABI = [
  // ---------------------------------------------------------------------------------------
  // Writes
  // ---------------------------------------------------------------------------------------
  {
    type: 'function',
    name: 'hideVault',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'district', type: 'uint32' },
      { name: 'x', type: 'int32' },
      { name: 'z', type: 'int32' },
      { name: 'encCode', type: 'bytes32' }, // externalEuint8
      { name: 'encLoot', type: 'bytes32' }, // externalEuint64, one proof covers both handles
      { name: 'proof', type: 'bytes' },
    ],
    outputs: [{ name: 'vaultId', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'guess',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'vaultId', type: 'uint256' },
      { name: 'encGuess', type: 'bytes32' }, // externalEuint8
      { name: 'proof', type: 'bytes' },
    ],
    outputs: [{ name: '', type: 'bytes32' }], // ebool, decryptable by msg.sender only
  },
  {
    type: 'function',
    name: 'rearm',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'vaultId', type: 'uint256' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'reportCrack',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'vaultId', type: 'uint256' }],
    outputs: [],
  },

  // ---------------------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------------------
  {
    type: 'function',
    name: 'VERSION',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'totalVaults',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'vaultsOf',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }],
    outputs: [{ name: '', type: 'uint256[]' }],
  },
  {
    type: 'function',
    name: 'vaultInfo',
    stateMutability: 'view',
    inputs: [{ name: 'vaultId', type: 'uint256' }],
    outputs: [
      { name: 'owner', type: 'address' },
      { name: 'district', type: 'uint32' },
      { name: 'x', type: 'int32' },
      { name: 'z', type: 'int32' },
      { name: 'exists', type: 'bool' },
      { name: 'epoch', type: 'uint32' },
    ],
  },
  {
    type: 'function',
    name: 'statsOf',
    stateMutability: 'view',
    inputs: [{ name: 'player', type: 'address' }],
    outputs: [
      { name: 'crackedTotal', type: 'uint32' },
      { name: 'ownVaultCracked', type: 'uint32' },
    ],
  },
  {
    type: 'function',
    name: 'carriedHandle',
    stateMutability: 'view',
    inputs: [{ name: 'player', type: 'address' }],
    outputs: [{ name: '', type: 'bytes32' }], // euint64 handle of loot carried (user-decryptable)
  },
  {
    type: 'function',
    name: 'lastGuessOf',
    stateMutability: 'view',
    inputs: [
      { name: 'vaultId', type: 'uint256' },
      { name: 'player', type: 'address' },
    ],
    outputs: [{ name: '', type: 'bytes32' }], // the ebool handle the mined guess produced
  },
  {
    type: 'function',
    name: 'leaderboard',
    stateMutability: 'view',
    inputs: [{ name: 'n', type: 'uint256' }],
    outputs: [
      { name: 'players', type: 'address[]' },
      { name: 'cracked', type: 'uint32[]' },
    ],
  },

  // ---------------------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------------------
  {
    type: 'event',
    name: 'VaultHidden',
    anonymous: false,
    inputs: [
      { name: 'vaultId', type: 'uint256', indexed: true },
      { name: 'owner', type: 'address', indexed: true },
      { name: 'district', type: 'uint32', indexed: false },
      { name: 'x', type: 'int32', indexed: false },
      { name: 'z', type: 'int32', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'GuessAttempt',
    anonymous: false,
    inputs: [
      { name: 'vaultId', type: 'uint256', indexed: true },
      { name: 'guesser', type: 'address', indexed: true },
      { name: 'publicAttemptNo', type: 'uint8', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'VaultCracked',
    anonymous: false,
    inputs: [
      { name: 'vaultId', type: 'uint256', indexed: true },
      { name: 'cracker', type: 'address', indexed: true },
    ],
  },
  {
    type: 'event',
    name: 'VaultRearmed',
    anonymous: false,
    inputs: [
      { name: 'vaultId', type: 'uint256', indexed: true },
      { name: 'by', type: 'address', indexed: true },
      { name: 'epoch', type: 'uint32', indexed: false },
    ],
  },
];
