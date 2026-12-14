import { ethers, fhevm, network } from 'hardhat';
import * as dotenv from 'dotenv';

dotenv.config();

/**
 * Seeds the mission vaults of CipherVaultV2.
 *
 * Each mission crate the story points at becomes a real on-chain vault holding the loot the
 * game chose - no randomness, so the beats always pay the documented amount. The code stays
 * inside one byte (000-255): that is all the contract can hold encrypted.
 *
 * Sepolia:  DEPLOYER_PRIVATE_KEY + SEPOLIA_RPC_URL in contracts/.env
 *           VAULT_V2_ADDRESS=<deployed v2> npm run seed:v2 -- --network sepolia
 * Local:    npx hardhat node   (deploys the FHEVM mock env on the node)
 *           VAULT_V2_ADDRESS=<deployed v2> npm run seed:v2 -- --network localhost
 *
 * The signer must be the contract's `game` account (the deployer): seedMissionVault is the
 * only mint path and it reverts with NotGame for anyone else.
 *
 * The private key is read from the environment only - never hardcode or commit it.
 */

/** Mission vaults in story order: the opening heist, then one payday per finished stage. */
const MISSION_VAULTS = [
  { label: 'VC RAND opening', code: 42, loot: 2500n },
  { label: 'SEED payday', code: 111, loot: 3000n },
  { label: 'SERIES A payday', code: 222, loot: 8000n },
  { label: 'IPO payday', code: 255, loot: 20000n },
];

/**
 * Off the street grid on purpose: gameplay/storyVault.js places the one crate the player can
 * walk up to, so the crate world must never drop a second crackable copy in the city.
 */
const DISTRICT = 0;
const X = 4000;
const Z = 4000;

// Dynamic ethers contract: method names come from the compiled ABI, not from typechain.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CipherVaultV2 = any;

/** @returns {string} */
function requireAddress(): string {
  const address = (process.env.VAULT_V2_ADDRESS ?? '').trim();
  if (!address) {
    throw new Error('VAULT_V2_ADDRESS is not set. Pass the address deployV2.ts printed.');
  }
  return address;
}

/** The vaultId of the VaultHidden event the seeding transaction emitted. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function hiddenVaultId(vault: CipherVaultV2, receipt: any): bigint {
  for (const log of receipt?.logs ?? []) {
    try {
      const parsed = vault.interface.parseLog(log);
      if (parsed?.name === 'VaultHidden') return parsed.args.vaultId as bigint;
    } catch {
      // Log emitted by another contract in the same block: not ours.
    }
  }
  throw new Error('seedMissionVault mined without a VaultHidden event.');
}

async function main() {
  if (network.name === 'hardhat') {
    throw new Error(
      'The in-process hardhat network has no FHEVM relayer. Run `npx hardhat node` and seed with --network localhost, or seed Sepolia with --network sepolia.',
    );
  }

  const address = requireAddress();
  const [deployer] = await ethers.getSigners();
  const vault: CipherVaultV2 = await ethers.getContractAt('CipherVaultV2', address);

  const version = await vault.VERSION();
  if (version !== 2n) {
    throw new Error(`${address} reports VERSION ${version}; this script seeds CipherVaultV2 only.`);
  }
  const game = await vault.game();
  if (game.toLowerCase() !== deployer.address.toLowerCase()) {
    throw new Error(
      `Signer ${deployer.address} is not the game account ${game}; seedMissionVault would revert with NotGame.`,
    );
  }

  const existing = await vault.totalVaults();
  if (existing > 0n) {
    console.warn(
      `Contract already holds ${existing} vault(s): the ids printed below are the ones this run created. Copy them verbatim, and re-arm drained mission vaults with npm run rearm:v2 instead of re-seeding.`,
    );
  }

  console.log(`Network: ${network.name}`);
  console.log(`CipherVaultV2: ${address}`);
  console.log(`Game account: ${deployer.address}`);

  // Encrypted inputs are built locally by the SDK bound to (contract, user), so the CLI API
  // must be initialised before the first createEncryptedInput call.
  await fhevm.initializeCLIApi();

  const ids: bigint[] = [];
  for (const mission of MISSION_VAULTS) {
    const input = fhevm.createEncryptedInput(address, deployer.address);
    input.add8(mission.code);
    input.add64(mission.loot);
    const enc = await input.encrypt();

    // owner = the deployer, so the game account can re-arm a drained mission vault.
    const tx = await vault.seedMissionVault(
      deployer.address,
      DISTRICT,
      X,
      Z,
      enc.handles[0],
      enc.handles[1],
      enc.inputProof,
    );
    const receipt = await tx.wait();
    const vaultId = hiddenVaultId(vault, receipt);
    ids.push(vaultId);
    console.log(
      `  vault ${vaultId}  ${mission.label.padEnd(16)} code ${String(mission.code).padStart(3, '0')}  loot ${mission.loot}`,
    );
  }

  console.log('');
  console.log('Add these to the client .env (the client resolves the story ids at module init):');
  console.log(`  VITE_VAULT_ADDRESS=${address}`);
  console.log(`  VITE_STORY_VAULT_ID=${ids[0]}`);
  console.log(`  VITE_PAYDAY_VAULT_IDS=${ids.slice(1).join(',')}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
