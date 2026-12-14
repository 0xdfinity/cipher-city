# Cipher City

An open-world heist game in the browser where the loot is encrypted on-chain. Steal a GPU, dodge the cruisers, and crack sealed vaults hidden across San Silicon, a cel-shaded slice of the city. Every vault code, every payout and every balance is hidden with fully homomorphic encryption (FHE) on Sepolia via [Zama](https://zama.ai).

Built with Three.js, Rapier and the Zama FHEVM. Submitted to the Zama Developer Program **Season 5 - Confidential Gaming** bounty.

> **Disclaimer:** This project is not audited, endorsed or operated by Zama. Use at your own risk.

## Why FHE

Cipher City's vaults are the reason the game needs encryption, not a gimmick bolted on:

- A vault's 3-digit code is stored as an encrypted `euint8` on-chain. Even the contract cannot read it.
- Loot, player balances and carried loot are encrypted `euint64`.
- A guess is compared homomorphically (`FHE.eq`). Only the guesser is granted ACL access to the encrypted result, and only they can decrypt it with a wallet signature.
- Payouts move with `FHE.select` and encrypted arithmetic, so a malicious caller cannot lie about a result to steal a vault.
- Three wrong guesses quietly move a penalty stake into the vault - computed on ciphertext, never revealed.

Real-time gameplay (movement, physics, driving, the crowd) stays client-side where it belongs. FHE secures the meta-state: codes, loot, balances, attempts.

## Features

- Walkable, drivable San Silicon street grid with sidewalks, storefronts, parks and landmarks.
- Third-person driving with suspension, drift and boost; bikes and scooters you can ride.
- Streaming crowd, traffic, cable car, police heat with cruisers and drones.
- A GPU heist mission ladder from garage to IPO.
- **Cipher Vaults**: seal your own vault with a 3-digit code, or find and crack other players' vaults. Three guesses. Crack it and you carry the loot - with heat on your tail until you stash it. Get caught and you drop half.
- **Wallet join**: connect on Sepolia and your character spawns automatically. Wrong network is handled for you.
- **Vault Ledger**: leaderboard of vaults cracked and times your own vault was cracked, with an encrypted balance you can decrypt yourself.
- Touch controls (virtual stick, drag-look, action buttons) and quality presets (low / med / high / auto) with dynamic resolution for phones.
- Optional demo mode: with no contract address configured, a local mock keeps the whole loop playable.

## Quickstart

Requires Node.js 22.12+.

```bash
npm ci
npm run assets:fetch -- --tier boot   # ~42 MB spawn-area set, enough to boot and play
npm run dev                          # http://localhost:5173
```

The full asset set (~732 MB) is optional and fetched with `npm run assets:fetch`. Assets are never stored in git; they come from the pinned dataset in `tools/catalog.json`.

### Environment

Copy `.env.example` to `.env.local` (never commit it):

```ini
VITE_SEPOLIA_RPC=https://ethereum-sepolia-rpc.publicnode.com
VITE_ASSET_BASE=            # optional asset CDN root; leave empty to serve /assets/gt-gpu locally
VITE_ASSET_FALLBACK=        # optional second asset origin (the full HF dataset)
VITE_VAULT_ADDRESS=         # CipherVault contract on Sepolia; empty = demo mode
VITE_STORY_VAULT_ID=        # vault id of VC RAND's opening vault (wallet mode)
VITE_PAYDAY_VAULT_IDS=      # comma-separated payday vault ids, one per stage
```

Open with `?guest=1` to play without a wallet, or `?test=1` for the developer harness.

## Controls

| Key | Action |
| --- | --- |
| WASD / arrows | move · drive |
| Mouse | look (click to capture) |
| Shift | sprint · boost |
| Space | jump · handbrake |
| F / E | interact: talk, grab, enter car, **inspect vault** |
| H | seal a vault of your own (on foot) |
| L | open the Vault Ledger |
| Esc | pause (graphics presets, key remap) |

On touch devices a virtual stick, a look area and action buttons appear automatically.

## The vault loop

1. Walk near a glowing crate. Cyan crates are other players' vaults; gold is yours.
2. Press interact. Rival vault: 3 masked guesses. Yours: seal a new vault or stash carried loot.
3. Crack a vault: the loot transfers to you encrypted, your heat rises, and police respond. Stash it in your own vault to cool off.
4. Get caught carrying: half the loot is lost.

## Deploying

The app is a static Vite build; the asset set lives on a CDN, not in the deployment.

```bash
npm run build   # -> dist/
```

- **Vercel**: import the repo, set `VITE_ASSET_BASE`, `VITE_SEPOLIA_RPC`, `VITE_VAULT_ADDRESS`. `vercel.json` pins the build, rewrites and cache headers. See [docs/DEPLOY.md](docs/DEPLOY.md).
- **Contract**: the FHEVM contract lives in [`contracts/`](contracts/README.md):

```bash
cd contracts
npm install
# .env: DEPLOYER_PRIVATE_KEY + SEPOLIA_RPC_URL
npm run deploy:v2:sepolia    # CipherVaultV2 (multi-vault, re-arm, game accounts)
VAULT_V2_ADDRESS=<address> npm run seed:v2 -- --network sepolia   # mission vaults
```

Then put the deployed address in `VITE_VAULT_ADDRESS` (the client detects the contract version itself).

## Architecture

```
src/
  boot/       composition root: build world, wire systems, start loop
  core/       render, physics, input, settings, quality presets
  world/      deterministic city builders
  entities/   player, vehicles, avatars
  systems/    traffic, crowd, missions, heat, carry, vault state, audio
  ui/         HUD, vault pads, leaderboard, pause, touch controls
  web3/       wallet, chain config, ABI, CipherVault client
  gameplay/   vault world placement
contracts/    CipherVault.sol (FHEVM), tests, deploy scripts
```

## Verification

```bash
npm test          # unit tests
npm run verify    # tests + lint + typecheck + format + invariants + build
npm run smoke     # headless boot, self-test, perf budgets, screenshot baseline
```

## Credits and licenses

- Code: MIT (see [LICENSE](LICENSE)).
- Third-party assets keep their own licenses; every attribution-required asset is listed in [ATTRIBUTION.md](ATTRIBUTION.md), generated from `tools/catalog.json`.
- Cipher City is an independent parody project built on the MIT-licensed open-source game *Grand Theft GPU*. It is not affiliated with, endorsed by, or sponsored by Rockstar Games or Take-Two Interactive; all third-party trademarks belong to their owners.
