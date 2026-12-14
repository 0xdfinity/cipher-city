// How the crack pad reads one guess() answer.
//
// The pad must never invent a result: an answer whose success bit could not be decrypted is
// reported as unknown and costs the player nothing, because a wrong guess is a real on-chain
// attempt and a timeout is not.

/** Wrong guesses that seal the player out of a vault (the contract's MAX_ATTEMPTS). */
export const MAX_ATTEMPTS = 3;
/** The contract stores the code in one encrypted byte, so a 3-digit pad only reaches 000-255. */
export const MAX_CODE = 255;

/**
 * @typedef {{ kind: 'unknown', attemptsLeft: number }
 *   | { kind: 'cracked', loot: number | null, attemptsLeft: number }
 *   | { kind: 'sealed', penalty: number | null, attemptsLeft: number }
 *   | { kind: 'denied', attemptsLeft: number }} GuessOutcome
 */

/**
 * Classify the `data` of a vaultClient.guess() envelope.
 * @param {any} data
 * @param {number} [attemptsLeft] attempts the pad believed were left before this guess
 * @returns {GuessOutcome}
 */
export function readGuess(data, attemptsLeft = MAX_ATTEMPTS) {
  const d = data && typeof data === 'object' ? data : {};
  const correct = asBool(d.correct ?? d.success);
  if (correct === null) return { kind: 'unknown', attemptsLeft };
  if (correct) return { kind: 'cracked', loot: toAmount(d.loot), attemptsLeft: 0 };

  const attempts = Number(d.attempts);
  const left =
    Number.isFinite(attempts) && attempts > 0
      ? Math.max(0, MAX_ATTEMPTS - attempts)
      : Math.max(0, attemptsLeft - 1);
  const penalty = toAmount(d.penalty);
  if (left === 0 || penalty !== null || attempts === MAX_ATTEMPTS) {
    return { kind: 'sealed', penalty, attemptsLeft: 0 };
  }
  return { kind: 'denied', attemptsLeft: left };
}

/**
 * Whether a code can exist on chain (one encrypted byte).
 * @param {string | number} code
 * @returns {boolean}
 */
export function codeInRange(code) {
  if (typeof code === 'string' ? !/^[0-9]{1,3}$/.test(code) : typeof code !== 'number') return false;
  const value = Number(code);
  return Number.isInteger(value) && value >= 0 && value <= MAX_CODE;
}

/** @param {unknown} value @returns {boolean | null} null when the value says nothing about success */
function asBool(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint' || typeof value === 'number') return value !== 0 && value !== 0n;
  if (typeof value === 'string') return value !== '' && value !== '0' && value.toLowerCase() !== 'false';
  return null;
}

/** @param {unknown} value @returns {number | null} */
function toAmount(value) {
  if (value === null || value === undefined) return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}
