import { ethers } from 'hardhat';
import * as dotenv from 'dotenv';

dotenv.config();

/**
 * Deploys CipherVaultV2 (many vaults per wallet, chosen loot, owner withdrawals, re-arm).
 *
 * Sepolia:  DEPLOYER_PRIVATE_KEY + SEPOLIA_RPC_URL in contracts/.env
 *           npm run deploy:v2:sepolia
 * Local:    npm run deploy:v2:local  (ephemeral hardhat network, no key required)
 *
 * The deploying account becomes the contract's immutable `game` account: it is the only
 * address that may mint mission vaults through seedMissionVault, it owns the seeded ones and
 * it is therefore the only account that can re-arm them. Deploy from the game deployer key.
 *
 * The private key is read from the environment only - never hardcode or commit it.
 */
async function main() {
  const network = await ethers.provider.getNetwork();
  const isLocal = network.chainId === 31337n;

  if (!isLocal && !process.env.DEPLOYER_PRIVATE_KEY) {
    throw new Error(
      'DEPLOYER_PRIVATE_KEY is not set. Copy contracts/.env.example to contracts/.env and fill it in (never commit .env).',
    );
  }

  const [deployer] = await ethers.getSigners();
  console.log(`Network: ${network.name} (chainId ${network.chainId})`);
  console.log(`Deployer / game account: ${deployer.address}`);

  const factory = await ethers.getContractFactory('CipherVaultV2');
  const vault = await factory.deploy();
  await vault.waitForDeployment();

  const address = await vault.getAddress();
  console.log(`CipherVaultV2 deployed to: ${address}`);
  console.log(`Set VITE_VAULT_ADDRESS=${address} for the client (it detects v2 through VERSION()).`);
  console.log(`Seed the mission vaults next: VAULT_V2_ADDRESS=${address} npm run seed:v2 -- --network sepolia`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
