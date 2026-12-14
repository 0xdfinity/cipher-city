import { ethers } from 'hardhat';
import * as dotenv from 'dotenv';

dotenv.config();

/**
 * Deploys CipherVault.
 *
 * Sepolia:  DEPLOYER_PRIVATE_KEY + SEPOLIA_RPC_URL in contracts/.env
 *           npm run deploy:sepolia
 * Local:    npm run deploy:local  (ephemeral hardhat network, no key required)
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
  console.log(`Deployer: ${deployer.address}`);

  const factory = await ethers.getContractFactory('CipherVault');
  const vault = await factory.deploy();
  await vault.waitForDeployment();

  const address = await vault.getAddress();
  console.log(`CipherVault deployed to: ${address}`);
  console.log(`Set VITE_VAULT_ADDRESS=${address} for the client.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
