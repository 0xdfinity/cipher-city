# CipherVault contracts

FHEVM (Zama Protocol) contract for Cipher City. All secret game state lives encrypted
on-chain; money movement is evaluated homomorphically and never branches on a secret.

- `src/CipherVault.sol` - the contract
- `test/CipherVault.ts` - FHEVM mock tests (9)
- `scripts/deploy.ts` - deploy script

## Pinned ABI

`hideVault`, `guess`, `stash`, `vaultOf`, `vaultInfo`, `statsOf`, `balanceHandle`,
`leaderboard` plus the events `VaultHidden`, `GuessAttempt`, `VaultCracked`, `LootStashed`.

Additive helpers (include them in the client ABI if the UI uses them):

- `carriedHandle(address) -> bytes32` - carried-loot handle for user decryption (crack/stash UI).
- `vaultHandles(uint256) -> (bytes32 codeHandle, bytes32 lootHandle)` - ciphertext handles only;
  no user is ACL-allowed on them, so they cannot be decrypted by players.
- `reportCrack(uint256)` - display-only leaderboard acknowledgement (see below).

`PENALTY_STAKE`, `STARTER_BALANCE` and `MAX_ATTEMPTS` are public constants - the client
reads them from the contract instead of hardcoding the economy.

## Design notes

- **One vault per wallet.** The pinned `vaultOf(address) -> uint256` cannot address
  multiple vaults, so the "one vault per district" product idea is a single vault whose
  `district` is metadata.
- **Code is 8-bit.** The pinned ABI types the code as `euint8` (0-255), while the UI pad is
  3 digits (000-999). The client must map the 3-digit code into one byte identically on
  hide and guess (e.g. restrict the pad to 000-255, or derive `keccak(code) % 256`).
- **Guess result.** `isEq` is ACL-granted to `msg.sender` only (`FHE.allow`), plus
  `FHE.allowThis` because FHEVM user decryption requires the dApp contract to hold ACL too.
  No other user can decrypt it.
- **Penalty.** The encrypted per-(vault, guesser) counter drives
  `penaltyDue = attempts == 3`; the stake is
  `penaltyDue ? min(balance, 100) : 0`, moved vault-ward with `FHE.select`/`FHE.sub`/`FHE.add`.
  The counter resets only when `isEq` is true, so one penalty is taken per cycle.
- **Public counters.** `statsOf`/`leaderboard` are plaintext mirrors updated by
  `reportCrack`, which a player calls after decrypting their own result. They are
  display-only: no function that moves funds reads them (tested: encrypted handles are
  unchanged by `reportCrack`). A fake report can inflate a cosmetic number but can never
  mint or steal loot. If they are later made encrypted, `leaderboard` becomes the public
  decryption path.
- **Loot is euint64.** Sums wrap modulo 2^64 (FHE arithmetic) and `FHE.randEuint64()` seeds
  a full-range value; the UI should present loot as demo units, not currency.
- **HCU.** One full guess is roughly 1.2M HCU (two euint8 eq + select/add, euint64
  ge/select/sub/add/select/add/sub), well inside the 20M per-tx and 5M depth limits.

## Setup

```bash
cd contracts
npm install
npx hardhat compile
npx hardhat test
```

Toolchain: `@fhevm/solidity@0.11.x` + `@fhevm/hardhat-plugin@0.4.x` (the plugin peers on
solidity 0.11; `0.13.x` is newest but not the pair the plugin supports), Hardhat 2,
Solidity 0.8.27 (cancun).

## Deploy (Sepolia, chain 11155111)

1. `cp .env.example .env` and fill `DEPLOYER_PRIVATE_KEY` (a throwaway key) and `SEPOLIA_RPC_URL`.
2. Fund the deployer with Sepolia ETH (faucet; >= 0.005 recommended).
3. `npm run deploy:sepolia`
4. Put the printed address into the client as `VITE_VAULT_ADDRESS`.

No API key is required for Zama's Sepolia relayer. The deployer needs no role after
deployment: the contract is permissionless.

Local smoke test without a key: `npm run deploy:local`.
