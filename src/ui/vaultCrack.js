// Vault crack modal: 3 attempts, decrypt feedback, loot reveal.
//
// installVaultCrack(game) builds the modal once and wires it to the game event bus:
//   in : 'vaultCrackOpen' ({ vaultId })            - open the modal on a vault
//   out: 'vaultCracked'   ({ vaultId, loot })      - correct code; loot is the amount when known, else null
//        'vaultPenalty'   ({ vaultId })            - third wrong guess; the stake was paid into the vault
//        'uiModalOpen' / 'uiModalClose' ({ modal: 'vaultCrack', vaultId }) - so the parent can gate input
//
// The code never reaches the DOM: the slots render masked dots only, and nothing here is logged.
// The Zama user-decryption can take seconds, so a submitted guess holds the pad disabled behind a
// DECRYPTING state instead of freezing the modal: close stays available the whole time. An answer
// whose success bit never came back costs nothing (ui/vaultResult.js), and a code the contract
// cannot hold (one encrypted byte, 000-255) is refused before any transaction is sent.
import * as vaultClient from '../web3/vaultClient.js';
import { lootToCash } from '../web3/loot.js';
import { readGuess, codeInRange, MAX_ATTEMPTS } from './vaultResult.js';

const AUTO_CLOSE_MS = 2000;

const STYLE = `<style>
  .vc-overlay { position: fixed; inset: 0; z-index: 45; display: none; align-items: center; justify-content: center;
    padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
    background: rgba(12,10,22,.55); backdrop-filter: blur(4px);
    font-family: 'Rajdhani', sans-serif; font-weight: 600; color: #FFF4E0; }
  .vc-overlay.show { display: flex; }
  .vc-card { width: min(340px, 100%); max-height: 100%; overflow-y: auto; padding: 14px 16px 18px;
    background: rgba(29,27,58,.94); border: 1px solid rgba(62,230,255,.22); border-top: 4px solid #3EE6FF;
    border-radius: 5px; box-shadow: 0 16px 48px rgba(0,0,0,.55); outline: none; }
  .vc-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .vc-title { font-family: 'Bebas Neue', Impact, sans-serif; font-size: 26px; letter-spacing: 3px; line-height: 1; }
  .vc-x { min-width: 44px; min-height: 44px; margin-right: -8px; border: none; border-radius: 4px;
    background: none; color: rgba(255,244,224,.7); font: 20px 'Rajdhani', sans-serif; cursor: pointer; }
  .vc-x:hover, .vc-x:focus-visible { color: #3EE6FF; outline: none; }
  .vc-id { margin-top: 2px; font-size: 13px; letter-spacing: 2px; color: #F2C14E; text-transform: uppercase; }
  .vc-pips { display: flex; gap: 6px; margin: 10px 0 12px; }
  .vc-pips i { width: 10px; height: 10px; border-radius: 50%; background: #F2C14E;
    box-shadow: 0 0 6px rgba(242,193,78,.7); transition: background .2s, box-shadow .2s; }
  .vc-pips i.spent { background: rgba(255,244,224,.16); box-shadow: none; }
  .vc-status { min-height: 20px; margin: 0 0 8px; text-align: center; font-size: 14px; letter-spacing: 1.5px;
    color: rgba(255,244,224,.7); }
  .vc-status.pending { color: #3EE6FF; }
.vc-cipher { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 2px; opacity: .9; text-shadow: 0 0 8px rgba(62,230,255,.5); }
  .vc-status.denied { color: #FF5A5F; }
  .vc-status.ok { color: #B6F03C; }
  .vc-status.sealed { color: #F2C14E; }
  .vc-spin { display: inline-block; width: 12px; height: 12px; margin-right: 6px; vertical-align: -1px;
    border: 2px solid rgba(62,230,255,.25); border-top-color: #3EE6FF; border-radius: 50%;
    animation: vc-spin .8s linear infinite; }
  @keyframes vc-spin { to { transform: rotate(360deg); } }
  .vc-slots { display: flex; justify-content: center; gap: 12px; margin: 4px 0 12px; }
  .vc-slots span { width: 52px; height: 56px; display: flex; align-items: center; justify-content: center;
    font-size: 30px; line-height: 1; border: 1px solid rgba(62,230,255,.35); border-radius: 4px;
    background: rgba(62,230,255,.05); color: #3EE6FF; }
  .vc-slots span.filled { border-color: #3EE6FF; background: rgba(62,230,255,.14); }
  .vc-pad { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .vc-key { min-height: 48px; border: 1px solid rgba(255,244,224,.28); border-radius: 4px;
    background: rgba(255,244,224,.04); color: #FFF4E0; font: 22px 'Bebas Neue', Impact, sans-serif;
    letter-spacing: 1px; cursor: pointer; }
  .vc-key:hover, .vc-key:focus-visible { border-color: #3EE6FF; color: #3EE6FF; outline: none; }
  .vc-key:disabled { opacity: .35; cursor: default; }
  .vc-key.zero { grid-column: span 2; }
  .vc-key.del { color: #F2C14E; }
  .vc-crack { width: 100%; min-height: 48px; margin-top: 10px; border: 1px solid #F2C14E; border-radius: 4px;
    background: #F2C14E; color: #2A2638; font: 22px 'Bebas Neue', Impact, sans-serif; letter-spacing: 3px;
    cursor: pointer; }
  .vc-crack:hover:not(:disabled), .vc-crack:focus-visible:not(:disabled) { filter: brightness(1.1); outline: none; }
  .vc-crack:disabled { opacity: .4; cursor: default; }
  .vc-result { display: none; padding: 14px 0 6px; text-align: center; }
  .vc-result.show { display: block; }
  .vc-big { font-family: 'Bebas Neue', Impact, sans-serif; font-size: 44px; letter-spacing: 4px; line-height: 1;
    color: #B6F03C; text-shadow: 0 0 18px rgba(182,240,60,.45); }
  .vc-result.sealed .vc-big { font-size: 26px; line-height: 1.15; color: #FF5A5F;
    text-shadow: 0 0 14px rgba(255,90,95,.4); }
  .vc-loot { margin-top: 10px; font-size: 18px; letter-spacing: 2px; color: #F2C14E; }
  .vc-loot[hidden] { display: none; }
  .vc-card.shake { animation: vc-shake .38s cubic-bezier(.36,.07,.19,.97); }
  @keyframes vc-shake {
    10%, 90% { transform: translateX(-2px); }
    20%, 80% { transform: translateX(4px); }
    30%, 50%, 70% { transform: translateX(-6px); }
    40%, 60% { transform: translateX(6px); }
  }
  @media (prefers-reduced-motion: reduce) {
    .vc-card.shake { animation: none; }
    .vc-spin { animation: none; }
  }
</style>`;

const CARD = `
  <div class="vc-card" role="dialog" aria-modal="true" aria-labelledby="vc-title" tabindex="-1">
    <div class="vc-head">
      <div class="vc-title" id="vc-title">CRACK THE VAULT</div>
      <button class="vc-x" type="button" aria-label="Close">✕</button>
    </div>
    <div class="vc-id">VAULT <span></span> · PROVABLY FAIR</div>
    <div class="vc-pips" role="img" aria-label="3 attempts left"><i></i><i></i><i></i></div>
    <div class="vc-status" role="status" aria-live="polite">ENTER THE 3-DIGIT CODE</div>
    <div class="vc-entry">
      <div class="vc-slots" aria-hidden="true"><span></span><span></span><span></span></div>
      <div class="vc-pad">
        ${['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => `<button class="vc-key" type="button" data-key="${d}">${d}</button>`).join('')}
        <button class="vc-key zero" type="button" data-key="0">0</button>
        <button class="vc-key del" type="button" data-key="del" aria-label="Delete last digit">⌫</button>
      </div>
      <button class="vc-crack" type="button" disabled>CRACK</button>
    </div>
    <div class="vc-result"><div class="vc-big"></div><div class="vc-loot" hidden></div></div>
  </div>`;

/**
 * Install the vault crack modal on a game context.
 * @param {{ events: { on: Function, emit: Function } }} game
 * @returns {{ open: (vaultId: bigint | number | string) => void, close: () => void }}
 */
export function installVaultCrack(game) {
  const crack = new VaultCrack(game);
  game.events.on('vaultCrackOpen', (payload) => {
    crack.open(payload && typeof payload === 'object' ? payload.vaultId : payload);
  });
  return { open: (vaultId) => crack.open(vaultId), close: () => crack.close() };
}

class VaultCrack {
  /** @param {{ events: { emit: Function } }} game */
  constructor(game) {
    this.g = game;
    this.opened = false;
    this.vaultId = null;
    this.code = '';
    this.attemptsLeft = MAX_ATTEMPTS;
    this.busy = false;
    this.pending = false;
    this.done = false;
    this.gen = 0; // bumped on open/close so a late guess() resolution is dropped
    this.timer = null;

    this.el = document.createElement('div');
    this.el.className = 'vc-overlay';
    this.el.innerHTML = STYLE + CARD;
    document.body.appendChild(this.el);

    const q = (selector) => this.el.querySelector(selector);
    this.card = q('.vc-card');
    this.idEl = q('.vc-id span');
    this.pipsEl = q('.vc-pips');
    this.pips = [...this.el.querySelectorAll('.vc-pips i')];
    this.slots = [...this.el.querySelectorAll('.vc-slots span')];
    this.statusEl = q('.vc-status');
    this.entryEl = q('.vc-entry');
    this.keys = [...this.el.querySelectorAll('.vc-key')];
    this.crackBtn = q('.vc-crack');
    this.resultEl = q('.vc-result');
    this.bigEl = q('.vc-big');
    this.lootEl = q('.vc-loot');

    for (const key of this.keys) key.addEventListener('click', () => this.press(key.dataset.key));
    this.crackBtn.addEventListener('click', () => this.submit());
    q('.vc-x').addEventListener('click', () => this.close());
    this.el.addEventListener('click', (event) => { if (event.target === this.el) this.close(); });
    // Capture phase: while the modal owns the screen, digits and Enter must not reach gameplay or pause.
    addEventListener('keydown', (event) => this.onKey(event), true);
  }

  /** @param {KeyboardEvent} event */
  onKey(event) {
    if (!this.opened) return;
    const key = event.key;
    let handled = true;
    if (/^[0-9]$/.test(key)) this.press(key);
    else if (key === 'Backspace') this.press('del');
    else if (key === 'Enter') this.submit();
    else if (key === 'Escape') this.close();
    else handled = false;
    if (handled) { event.preventDefault(); event.stopPropagation(); }
  }

  /** @param {bigint | number | string} vaultId */
  open(vaultId) {
    if (vaultId === undefined || vaultId === null) return;
    if (this.opened) this.close();
    this.vaultId = vaultId;
    this.code = '';
    this.attemptsLeft = MAX_ATTEMPTS;
    this.busy = false;
    this.pending = false;
    this.done = false;
    this.opened = true;
    this.gen += 1;
    this.idEl.textContent = shortId(vaultId);
    this.resultEl.className = 'vc-result';
    this.card.classList.remove('shake');
    this.entryEl.hidden = false;
    this.pipsEl.hidden = false;
    this.setStatus('ENTER THE 3-DIGIT CODE', '');
    this.render();
    this.el.classList.add('show');
    this.card.focus({ preventScroll: true });
    this.g.events?.emit('uiModalOpen', { modal: 'vaultCrack', vaultId });
  }

  close() {
    if (!this.opened) return;
    this.opened = false;
    this.gen += 1;
    clearTimeout(this.timer);
    this.timer = null;
    clearInterval(this.cipherTimer);
    this.cipherTimer = null;
    this.el.classList.remove('show');
    this.g.events?.emit('uiModalClose', { modal: 'vaultCrack', vaultId: this.vaultId });
  }

  /** @param {string} key digit or 'del' */
  press(key) {
    if (!this.opened || this.busy || this.pending || this.done) return;
    if (key === 'del') this.code = this.code.slice(0, -1);
    else if (this.code.length < 3 && /^[0-9]$/.test(key)) this.code += key;
    this.render();
  }

  async submit() {
    if (!this.opened || this.busy || this.pending || this.done || this.code.length !== 3) return;
    if (!codeInRange(this.code)) {
      // One encrypted byte holds 000-255: refuse locally so no attempt is spent on chain.
      this.setStatus('CODE OUT OF RANGE · 000-255', 'denied');
      return;
    }
    const gen = this.gen;
    const vaultId = this.vaultId;
    this.busy = true;
    this.setStatus('DECRYPTING…', 'pending', true);
    this.render();

    let result;
    try {
      result = await vaultClient.guess(vaultId, this.code);
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : 'Vault link failed.' };
    }
    if (!this.opened || gen !== this.gen) return; // closed or reopened while the relayer was answering
    this.busy = false;

    if (!result || !result.ok) {
      this.setStatus(`LINK ERROR · ${shortError(result?.error)}`, 'denied');
      this.render();
      return;
    }
    const data = result.data ?? {};
    if (data.pending) {
      // A client variant that resolves before the decrypt finishes: stay locked until it is closed.
      this.pending = true;
      this.setStatus('DECRYPTING…', 'pending', true);
      this.render();
      return;
    }

    const outcome = readGuess(data, this.attemptsLeft);
    if (outcome.kind === 'unknown') {
      // The success bit never came back: the guess may or may not have landed, so nothing is
      // spent and nothing is claimed. The player can try again.
      this.setStatus('DECRYPT UNAVAILABLE · NOTHING SPENT', 'denied');
      this.render();
      return;
    }
    if (outcome.kind === 'cracked') {
      this.finishCracked(vaultId, outcome.loot);
      return;
    }
    this.attemptsLeft = outcome.attemptsLeft;
    if (outcome.kind === 'sealed') {
      this.finishSealed(vaultId, outcome.penalty);
      return;
    }

    this.code = '';
    this.replayShake();
    this.setStatus(`ACCESS DENIED · ${this.attemptsLeft} ATTEMPT${this.attemptsLeft === 1 ? '' : 'S'} LEFT`, 'denied');
    this.render();
  }

  /** @param {bigint | number | string} vaultId @param {number | null} loot */
  finishCracked(vaultId, loot) {
    this.done = true;
    this.resultEl.className = 'vc-result show';
    this.bigEl.textContent = 'CRACKED';
    // Show the money this crack actually adds: the same conversion the mission pays out with.
    this.setLoot(loot === null ? 'LOOT STILL ENCRYPTED' : `LOOT +$${formatAmount(lootToCash(loot))}`);
    this.entryEl.hidden = true;
    this.pipsEl.hidden = true;
    this.setStatus('', '');
    this.g.events?.emit('vaultCracked', { vaultId, loot });
    // The counters behind the leaderboard are display-only on chain and move through their own
    // call; the payout above does not wait for it.
    vaultClient.reportCrack(vaultId);
    this.scheduleClose();
  }

  /** @param {bigint | number | string} vaultId @param {number | null} penalty */
  finishSealed(vaultId, penalty) {
    this.done = true;
    this.attemptsLeft = 0;
    this.resultEl.className = 'vc-result show sealed';
    this.bigEl.textContent = 'VAULT SEALED YOU OUT - PENALTY PAID';
    this.setLoot(penalty === null ? '' : `STAKE ${formatAmount(penalty)} LOCKED IN THE VAULT`);
    this.entryEl.hidden = true;
    this.pipsEl.hidden = true;
    this.setStatus('', 'sealed');
    this.g.events?.emit('vaultPenalty', { vaultId });
    this.scheduleClose();
  }

  scheduleClose() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(), AUTO_CLOSE_MS);
  }

  render() {
    const locked = this.busy || this.pending || this.done;
    for (const key of this.keys) key.disabled = locked;
    this.crackBtn.disabled = locked || this.code.length !== 3;
    this.slots.forEach((slot, index) => {
      const filled = index < this.code.length;
      slot.classList.toggle('filled', filled);
      slot.textContent = filled ? '•' : '';
    });
    this.pips.forEach((pip, index) => pip.classList.toggle('spent', index >= this.attemptsLeft));
    this.pipsEl.setAttribute('aria-label', `${this.attemptsLeft} attempt${this.attemptsLeft === 1 ? '' : 's'} left`);
  }

  /** @param {string} text @param {string} [kind] @param {boolean} [spinner] */
  setStatus(text, kind = '', spinner = false) {
    clearInterval(this.cipherTimer);
    this.cipherTimer = null;
    this.statusEl.className = `vc-status${kind ? ` ${kind}` : ''}`;
    this.statusEl.textContent = '';
    if (spinner) {
      const dot = document.createElement('span');
      dot.className = 'vc-spin';
      dot.setAttribute('aria-hidden', 'true');
      this.statusEl.appendChild(dot);
      // Rolling ciphertext while the FHE relayer decrypts: the pad should read as a thief
      // working a cipher, not a frozen modal. The real message replaces it via this same call.
      const noise = document.createElement('span');
      noise.className = 'vc-cipher';
      this.statusEl.appendChild(noise);
      const hex = () => Array.from({ length: 4 }, () => '0123456789ABCDEF'[Math.floor(Math.random() * 16)]).join('');
      const tick = () => { noise.textContent = `DECRYPTING ${hex()}·${hex()}·${hex()}`; };
      tick();
      this.cipherTimer = setInterval(tick, 90);
      return;
    }
    if (text) this.statusEl.appendChild(document.createTextNode(text));
  }

  /** @param {string} text */
  setLoot(text) {
    this.lootEl.textContent = text;
    this.lootEl.hidden = !text;
  }

  replayShake() {
    this.card.classList.remove('shake');
    void this.card.offsetWidth;
    this.card.classList.add('shake');
  }
}

/** @param {bigint | number | string} vaultId @returns {string} */
function shortId(vaultId) {
  const text = String(vaultId);
  return text.length > 10 ? `#${text.slice(0, 6)}…${text.slice(-4)}` : `#${text}`;
}

/** @param {number} amount @returns {string} */
/**
 * Format an encrypted loot amount for the payout line. On-chain euint64 amounts are
 * 18-decimal base units (wei-style), so they are shown as ETH with 4 decimals - a payout,
 * not a wall of digits. Small demo amounts stay plain integers.
 * @param {number} amount
 * @returns {string}
 */
function formatAmount(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return String(amount ?? '');
  if (Math.abs(n) >= 1e6) return `${(n / 1e18).toFixed(4)} ETH`;
  return Math.round(n).toLocaleString('en-US');
}

/** @param {unknown} error @returns {string} */
function shortError(error) {
  const text = typeof error === 'string' && error ? error : 'Vault link failed.';
  return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}
