// What a crack pays in game cash.
//
// The loot a crack wins is whatever the chain moved into the player's carried balance (see
// guess() in web3/vaultClient.js): demo mode pays plain dollars, the deployed contract pays raw
// euint64 units. The contract seeds a vault with FHE.randEuint64(), so a chain crack wins an
// arbitrary 64-bit number; without a ceiling one crack would print a 19-digit payout. The cap
// is the payout until the contract seeds vaults with a chosen encrypted amount.

/** Most a single crack can pay, in game dollars. */
export const MAX_VAULT_PAYOUT = 250_000;

/**
 * Convert a crack's loot into the cash it adds to the player's money.
 * @param {unknown} loot number, bigint or numeric string; null when the decrypt did not come back
 * @returns {number} whole dollars, 0 when there is nothing to pay
 */
export function lootToCash(loot) {
  if (loot === null || loot === undefined || typeof loot === 'boolean') return 0;
  let amount;
  try {
    amount = Number(loot);
  } catch {
    return 0; // a bigint beyond Number's range throws rather than returning Infinity
  }
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.min(MAX_VAULT_PAYOUT, Math.floor(amount));
}
