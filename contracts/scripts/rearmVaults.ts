import { ethers, network } from 'hardhat';
import * as dotenv from 'dotenv';

dotenv.config();

/**
 * Re-arms every mission vault of CipherVaultV2 that the signer owns.
 *
 * A bust resets the city: emptied vaults get their seed loot back, the epoch moves on and every
 * attempt mirror on the vault is wiped. Players re-arm their own vaults from the game; the
 * mission vaults are owned by the game account, so the deployer runs this to reset them.
 *
 * Sepolia:  DEPLOYER_PRIVATE_KEY + SEPOLIA_RPC_URL in contracts/.env
 *           VAULT_V2_ADDRESS=<deployed v2> npm run rearm:v2 -- --network sepolia
 * Local:    VAULT_V2_ADDRESS=<deployed v2> npm run rearm:v2 -- --network localhost
 *
 * The private key is read from the environment only - never hardcode or commit it.
 */

// Dynamic ethers contract: method names come from the compiled ABI, not from typechain.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CipherVaultV2 = any;

async function main() {
  const address = (process.env.VAULT_V2_ADDRESS ?? '').trim();
  if (!address) {
    throw new Error('VAULT_V2_ADDRESS is not set. Pass the address deployV2.ts printed.');
  }

  const [signer] = await ethers.getSigners();
  const vault: CipherVaultV2 = await ethers.getContractAt('CipherVaultV2', address);

  const version = await vault.VERSION();
  if (version !== 2n) {
    throw new Error(`${address} reports VERSION ${version}; this script re-arms CipherVaultV2 only.`);
  }

  const ids: bigint[] = await vault.vaultsOf(signer.address);
  console.log(`Network: ${network.name}`);
  console.log(`CipherVaultV2: ${address}`);
  console.log(`Signer: ${signer.address} owns ${ids.length} vault(s)`);

  for (const vaultId of ids) {
    const receipt = await (await vault.rearm(vaultId)).wait();
    let epoch: bigint | null = null;
    for (const log of receipt?.logs ?? []) {
      try {
        const parsed = vault.interface.parseLog(log);
        if (parsed?.name === 'VaultRearmed') epoch = parsed.args.epoch as bigint;
      } catch {
        // Log emitted by another contract in the same block: not ours.
      }
    }
    console.log(`  vault ${vaultId} re-armed${epoch === null ? '' : ` (epoch ${epoch})`}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
