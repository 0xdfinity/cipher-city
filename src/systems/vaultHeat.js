// Vault heat: a failed guess spikes the wanted level and trips the alarm.
//
// Consumes: vaultPenalty
// Emits:    alarm (systems/feedback.js already maps it to the siren SFX)
//
// A crack pays cash on the spot, so there is no carried loot to escalate heat while walking and
// no stash to cool it down again: the alarm a sealed-out pad raises is the whole vault heat.
const PENALTY_SPIKE = 2;

/**
 * Wire the vault penalty into the heat system.
 * @param {any} game the boot game context (events, heat)
 */
export function installVaultHeat(game) {
  const events = game?.events;
  if (!events || typeof events.on !== 'function' || typeof events.emit !== 'function') {
    console.warn(
      `[vaultHeat] event bus mismatch: expected game.events.on/emit (found ${events ? `${typeof events.on}/${typeof events.emit}` : 'no game.events'}); vault heat disabled`,
    );
    return;
  }

  let warned = false;
  const warn = (msg) => {
    if (warned) return;
    warned = true;
    console.warn('[vaultHeat] ' + msg);
  };

  events.on('vaultPenalty', () => {
    const heat = game.heat;
    if (heat && typeof heat.add === 'function') {
      try {
        heat.add(PENALTY_SPIKE);
      } catch (error) {
        warn(`heat API mismatch: game.heat.add(${PENALTY_SPIKE}) threw "${error?.message ?? error}"; heat change skipped`);
      }
    } else {
      warn(
        `heat API mismatch: expected game.heat.add(n), found ${heat ? `game.heat.add is ${typeof heat.add}` : 'no game.heat'}; +${PENALTY_SPIKE} heat skipped`,
      );
    }
    events.emit('alarm');
  });
}
