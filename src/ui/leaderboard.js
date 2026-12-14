// Cipher City leaderboard panel: your ledger row, your encrypted loot balance and the top-10
// operatives by vaults cracked.
//
// installLeaderboard(game) injects the panel once and wires it to the game event bus:
//   in : 'leaderboardOpen'              - open the panel
//        'vaultRefresh'                - re-read the ledger while the panel is open
//        'uiModalOpen' / 'uiModalClose' - foreign modals; tracked, never re-emitted here
//   out: 'uiModalOpen' / 'uiModalClose' ({ modal: 'leaderboard' }) - only for its own open/close
//
// The parent already flips game.uiModalOpen from those events, so a leaderboard that re-emitted
// them (or that closed itself with a uiModalClose while another modal is open) would fight the
// parent's state. This panel therefore tracks foreign modals and hides quietly when one opens.
//
// All vault data comes from vaultClient result envelopes ({ ok, data } | { ok: false, error }):
// a failed read shows the envelope error in place, an empty board says so, and every async
// reply is dropped when the panel was closed or reopened while the read was in flight.
import * as vaultClient from '../web3/vaultClient.js';
import { wallet, shortAddress } from '../web3/wallet.js';

const TOP_N = 10;
const MASK = '•••';

const STYLE = `<style>
  .lb-overlay { position: fixed; inset: 0; z-index: 45; display: none; align-items: center; justify-content: center;
    padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
    background: rgba(12,10,22,.6); backdrop-filter: blur(4px);
    font-family: 'Rajdhani', sans-serif; font-weight: 600; color: #FFF4E0; }
  .lb-overlay.show { display: flex; }
  .lb-card { display: flex; flex-direction: column; width: min(440px, 100%); max-height: 100%; overflow: hidden;
    background: linear-gradient(180deg, rgba(29,27,58,.97), rgba(22,20,36,.97));
    border: 1px solid rgba(62,230,255,.25); border-top: 4px solid #3EE6FF; border-radius: 5px;
    box-shadow: 0 18px 60px rgba(0,0,0,.6); outline: none; }
  .lb-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;
    padding: 14px 10px 0 16px; }
  .lb-kicker { font: 12px 'Bebas Neue', Impact, sans-serif; letter-spacing: 3px; color: #3EE6FF; }
  .lb-title { margin: 0; font: 30px 'Bebas Neue', Impact, sans-serif; font-weight: 400; letter-spacing: 4px;
    line-height: 1; }
  .lb-tools { display: flex; gap: 2px; margin-top: -6px; }
  .lb-btn { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px;
    border: none; border-radius: 4px; background: none; color: rgba(255,244,224,.7);
    font: 20px 'Rajdhani', sans-serif; cursor: pointer; touch-action: manipulation; }
  .lb-btn:hover, .lb-btn:focus-visible { color: #3EE6FF; outline: none; }
  .lb-btn:disabled { opacity: .4; cursor: default; }
  .lb-refresh.spin { color: #3EE6FF; animation: lb-spin 1s linear infinite; }
  @keyframes lb-spin { to { transform: rotate(360deg); } }
  .lb-me { margin: 12px 16px 0; padding: 10px 12px; border: 1px solid rgba(242,193,78,.25);
    border-left: 3px solid #F2C14E; background: rgba(242,193,78,.05); }
  .lb-me-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .lb-addr { font: 20px 'Bebas Neue', Impact, sans-serif; letter-spacing: 2px; color: #F2C14E; }
  .lb-addr.guest { color: rgba(255,244,224,.6); }
  .lb-you { font: 11px 'Bebas Neue', Impact, sans-serif; letter-spacing: 2px; color: #3EE6FF; }
  .lb-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
  .lb-stat { display: flex; flex-direction: column; min-width: 0; }
  .lb-stat b { font: 24px 'Bebas Neue', Impact, sans-serif; font-weight: 400; line-height: 1;
    color: #FFF4E0; font-variant-numeric: tabular-nums; }
  .lb-stat span { margin-top: 2px; font-size: 11px; letter-spacing: 1.5px; text-transform: uppercase;
    color: rgba(255,244,224,.55); }
  .lb-loot { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 6px 8px;
    margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(255,244,224,.12); }
  .lb-loot-label { grid-column: 1 / -1; font: 12px 'Bebas Neue', Impact, sans-serif; letter-spacing: 2px;
    color: rgba(255,244,224,.6); }
  .lb-loot-val { font: 18px 'Bebas Neue', Impact, sans-serif; letter-spacing: 2px; color: #B6F03C;
    font-variant-numeric: tabular-nums; }
  .lb-loot-val.pending { color: #3EE6FF; }
  .lb-loot-val.err { color: #FF5A5F; }
  .lb-decrypt { min-height: 44px; padding: 0 10px; border: 1px solid rgba(62,230,255,.4); border-radius: 4px;
    background: rgba(62,230,255,.08); color: #3EE6FF; font: 13px 'Bebas Neue', Impact, sans-serif;
    letter-spacing: 2px; cursor: pointer; touch-action: manipulation; }
  .lb-decrypt:hover:not(:disabled), .lb-decrypt:focus-visible { background: rgba(62,230,255,.18); outline: none; }
  .lb-decrypt:disabled { opacity: .45; cursor: default; }
  .lb-scroll { flex: 1 1 auto; min-height: 96px; max-height: 46vh; overflow-y: auto; overscroll-behavior: contain;
    margin: 12px 16px 0; border-top: 1px solid rgba(255,244,224,.12); }
  .lb-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  .lb-table th { position: sticky; top: 0; z-index: 1; padding: 6px 0; background: #211F3E; text-align: left;
    font: 12px 'Bebas Neue', Impact, sans-serif; letter-spacing: 2px; color: rgba(255,244,224,.5); }
  .lb-table td { padding: 7px 0; border-top: 1px solid rgba(255,244,224,.06); font-size: 15px;
    letter-spacing: .5px; }
  .lb-table th:first-child, .lb-table td:first-child { width: 34px; padding-left: 4px; }
  .lb-table th:last-child, .lb-table td:last-child { width: 64px; padding-right: 4px; text-align: right; }
  .lb-rank { color: rgba(255,244,224,.4); font-variant-numeric: tabular-nums; }
  .lb-player { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .lb-player em { font-style: normal; font-size: 10px; letter-spacing: 1px; color: #3EE6FF; }
  .lb-count { text-align: right; color: #F2C14E; font-variant-numeric: tabular-nums; }
  .lb-table tr.me td { background: rgba(242,193,78,.09); color: #F2C14E; }
  .lb-table tr.me td:first-child { box-shadow: inset 3px 0 0 #F2C14E; }
  .lb-table tr.me .lb-player em { color: #F2C14E; }
  .lb-sk i { display: block; height: 10px; border-radius: 2px;
    background: linear-gradient(90deg, rgba(255,244,224,.08) 25%, rgba(255,244,224,.18) 45%, rgba(255,244,224,.08) 65%);
    background-size: 220% 100%; animation: lb-shimmer 1.2s ease-in-out infinite; }
  .lb-sk td:nth-child(2) i { width: 72%; }
  .lb-sk td:nth-child(3) i { width: 40%; margin-left: auto; }
  @keyframes lb-shimmer { from { background-position: 120% 0; } to { background-position: -120% 0; } }
  .lb-empty, .lb-error { padding: 18px 4px; text-align: center; }
  .lb-empty { font: 14px 'Bebas Neue', Impact, sans-serif; letter-spacing: 2px; color: rgba(255,244,224,.45); }
  .lb-error { font-size: 14px; letter-spacing: .5px; color: #FF5A5F; word-break: break-word; }
  .lb-note { min-height: 16px; margin: 6px 16px 12px;
    font: 11px 'Bebas Neue', Impact, sans-serif; letter-spacing: 2px; color: rgba(255,244,224,.35); }
  .lb-note.err { color: #FF5A5F; }
  .lb-note.demo { color: #F2C14E; }
  @media (max-width: 340px) {
    .lb-head { padding: 12px 8px 0 12px; }
    .lb-title { font-size: 25px; letter-spacing: 3px; }
    .lb-me { margin: 10px 12px 0; padding: 8px 10px; }
    .lb-scroll { margin: 10px 12px 0; }
    .lb-note { margin: 6px 12px 10px; }
    .lb-stat b { font-size: 21px; }
    .lb-decrypt { padding: 0 8px; letter-spacing: 1px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .lb-refresh.spin, .lb-sk i { animation: none; }
  }
</style>`;

const PANEL = `
  <div class="lb-card" role="dialog" aria-modal="true" aria-labelledby="lb-title" aria-describedby="lb-note" tabindex="-1">
    <header class="lb-head" aria-label="Cipher City / Vault Ledger">
      <div>
        <div class="lb-kicker">ZAMA CIPHER CITY /</div>
        <h2 class="lb-title" id="lb-title">VAULT LEDGER</h2>
      </div>
      <div class="lb-tools">
        <button class="lb-btn lb-refresh" type="button" aria-label="Refresh leaderboard">↻</button>
        <button class="lb-btn lb-x" type="button" aria-label="Close leaderboard">✕</button>
      </div>
    </header>
    <section class="lb-me" aria-label="Your ledger">
      <div class="lb-me-head">
        <span class="lb-addr guest">GUEST OPERATIVE</span>
        <span class="lb-you">YOU</span>
      </div>
      <div class="lb-stats">
        <div class="lb-stat"><b class="lb-cracked">–</b><span>Vaults cracked</span></div>
        <div class="lb-stat"><b class="lb-own">–</b><span>Own vault cracked</span></div>
      </div>
      <div class="lb-loot">
        <span class="lb-loot-label">YOUR LOOT - ENCRYPTED</span>
        <span class="lb-loot-val">•••</span>
        <button class="lb-decrypt" type="button" aria-label="Decrypt your loot balance">[DECRYPT]</button>
      </div>
    </section>
    <div class="lb-scroll">
      <table class="lb-table">
        <thead>
          <tr><th scope="col">#</th><th scope="col">OPERATIVE</th><th scope="col">CRACKED</th></tr>
        </thead>
        <tbody></tbody>
      </table>
    </div>
    <div class="lb-note" id="lb-note" role="status" aria-live="polite"></div>
  </div>`;

/**
 * Install the leaderboard panel on a game context.
 *
 * @param {{ events: { on: Function, emit: Function } }} game
 * @returns {{ open: () => void, close: () => void, refresh: () => void }}
 */
export function installLeaderboard(game) {
  const panel = new Leaderboard(game);
  game.events.on('leaderboardOpen', () => panel.open());
  game.events.on('vaultRefresh', () => panel.refresh());
  game.events.on('uiModalOpen', (payload) => panel.trackModal(payload, true));
  game.events.on('uiModalClose', (payload) => panel.trackModal(payload, false));
  // A wallet switch changes every address in the panel; re-read it if it is on screen.
  wallet.onChange(() => panel.refresh());
  return {
    open: () => panel.open(),
    close: () => panel.close(),
    refresh: () => panel.refresh(),
  };
}

class Leaderboard {
  /** @param {{ events: { on: Function, emit: Function } }} game */
  constructor(game) {
    this.g = game;
    this.opened = false;
    this.foreign = false; // another modal owns the screen
    this.busy = false;
    this.queued = false;
    this.decrypting = false;
    this.gen = 0; // bumped on open/close so late async replies are dropped
    this.rows = null;
    this.stats = null;
    this.demo = false;
    this.boardError = '';
    this.statsError = '';
    this.lastFocus = null;

    this.el = document.createElement('div');
    this.el.className = 'lb-overlay';
    this.el.innerHTML = STYLE + PANEL;
    document.body.appendChild(this.el);

    const q = (selector) => this.el.querySelector(selector);
    this.card = q('.lb-card');
    this.addrEl = q('.lb-addr');
    this.crackedEl = q('.lb-cracked');
    this.ownEl = q('.lb-own');
    this.lootValEl = q('.lb-loot-val');
    this.decryptBtn = q('.lb-decrypt');
    this.refreshBtn = q('.lb-refresh');
    this.scrollEl = q('.lb-scroll');
    this.tbody = q('.lb-table tbody');
    this.noteEl = q('.lb-note');

    q('.lb-x').addEventListener('click', () => this.close());
    this.refreshBtn.addEventListener('click', () => this.refresh());
    this.decryptBtn.addEventListener('click', () => this.decryptLoot());
    this.el.addEventListener('click', (event) => {
      if (event.target === this.el) this.close();
    });
    // Capture phase: while the panel is up, Escape closes it and must not reach gameplay or pause.
    addEventListener('keydown', (event) => this.onKey(event), true);
    this.renderMe();
    this.paintNote();
  }

  /** @returns {boolean} */
  isOpen() {
    return this.opened;
  }

  /** @param {KeyboardEvent} event */
  onKey(event) {
    if (!this.opened || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.close();
  }

  /**
   * Track a uiModalOpen/uiModalClose from another modal without re-emitting it.
   * @param {unknown} payload string tag or `{ modal }`
   * @param {boolean} isOpen
   */
  trackModal(payload, isOpen) {
    const name = typeof payload === 'string' ? payload : payload?.modal;
    if (name === 'leaderboard') return; // our own event: re-emitting it would loop
    this.foreign = isOpen;
    if (isOpen && this.opened) this.close({ quiet: true });
  }

  open() {
    if (this.opened) {
      this.refresh();
      return;
    }
    if (this.foreign) return; // never stack on top of another modal
    this.opened = true;
    this.gen += 1;
    this.lastFocus = document.activeElement;
    this.setLoot(MASK, '');
    this.decryptBtn.textContent = '[DECRYPT]';
    this.decryptBtn.disabled = false;
    this.el.classList.add('show');
    this.card.focus({ preventScroll: true });
    this.renderMe();
    if (!this.rows) this.renderTable({ loading: true });
    this.g.events?.emit('uiModalOpen', { modal: 'leaderboard' });
    this.refresh();
  }

  /** @param {{ quiet?: boolean }} [options] quiet hides without emitting uiModalClose */
  close({ quiet = false } = {}) {
    if (!this.opened) return;
    this.opened = false;
    this.gen += 1;
    this.busy = false;
    this.queued = false;
    this.decrypting = false;
    this.el.classList.remove('show');
    this.paintBusy();
    if (!quiet) this.g.events?.emit('uiModalClose', { modal: 'leaderboard' });
    if (!quiet && this.lastFocus) this.lastFocus.focus?.({ preventScroll: true });
    this.lastFocus = null;
  }

  async refresh() {
    if (!this.opened) return;
    if (this.busy) {
      this.queued = true; // collapse a burst of vaultRefresh events into one follow-up read
      return;
    }
    const gen = this.gen;
    this.busy = true;
    this.paintBusy();
    if (!this.rows) this.renderTable({ loading: true });

    const account = wallet.account ?? undefined;
    let board;
    let stats;
    try {
      [board, stats] = await Promise.all([vaultClient.getLeaderboard(TOP_N), vaultClient.getStats(account)]);
    } catch (error) {
      const envelope = { ok: false, error: error instanceof Error ? error.message : 'Ledger link failed.' };
      board = envelope;
      stats = envelope;
    }

    this.busy = false;
    this.paintBusy();
    if (!this.opened || gen !== this.gen) return;
    this.applyBoard(board);
    this.applyStats(stats);
    if (this.queued) {
      this.queued = false;
      this.refresh();
    }
  }

  /** @param {any} result */
  applyBoard(result) {
    if (!result || !result.ok) {
      this.boardError = result?.error || 'The ledger could not be read.';
      this.renderTable({ error: this.boardError });
    } else {
      this.boardError = '';
      this.demo = Boolean(result.demo);
      this.rows = Array.isArray(result.data) ? result.data : [];
      this.renderTable({ rows: this.rows });
    }
    this.paintNote();
  }

  /** @param {any} result */
  applyStats(result) {
    if (!result || !result.ok) {
      this.stats = null;
      this.statsError = result?.error || 'Player stats unavailable.';
    } else {
      this.stats = result.data ?? null;
      this.statsError = '';
      if (result.demo) this.demo = true;
    }
    this.renderMe();
    this.paintNote();
  }

  async decryptLoot() {
    if (!this.opened || this.decrypting) return;
    const gen = this.gen;
    this.decrypting = true;
    this.decryptBtn.disabled = true;
    this.decryptBtn.textContent = 'DECRYPTING…';
    this.setLoot(MASK, 'pending');

    let result;
    try {
      result = await vaultClient.decryptBalance();
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : 'Decrypt failed.' };
    }
    if (!this.opened || gen !== this.gen) return;

    this.decrypting = false;
    this.decryptBtn.disabled = false;
    this.decryptBtn.textContent = '[DECRYPT]';
    if (!result || !result.ok) {
      this.setLoot('LOCKED', 'err');
      this.statsError = result?.error || 'Decrypt failed.';
      this.paintNote();
      return;
    }
    const amount = formatAmount(result.data);
    this.setLoot(result.demo ? `${amount} · DEMO` : amount, '');
  }

  renderMe() {
    const account = wallet.account;
    this.addrEl.textContent = account ? shortAddress(account) : 'GUEST OPERATIVE';
    this.addrEl.classList.toggle('guest', !account);
    this.crackedEl.textContent = this.stats ? String(this.stats.crackedTotal ?? 0) : '–';
    this.ownEl.textContent = this.stats ? String(this.stats.ownVaultCracked ?? 0) : '–';
  }

  /** @param {{ loading?: boolean, rows?: Array<any> | null, error?: string }} [view] */
  renderTable({ loading = false, rows = null, error = '' } = {}) {
    if (loading) {
      const skeleton = '<tr class="lb-sk" aria-hidden="true"><td><i></i></td><td><i></i></td><td><i></i></td></tr>';
      this.tbody.innerHTML = skeleton.repeat(4);
      return;
    }
    if (error) {
      this.tbody.innerHTML = `<tr><td class="lb-error" colspan="3">${esc(error)}</td></tr>`;
      return;
    }
    if (!rows || rows.length === 0) {
      this.tbody.innerHTML = '<tr><td class="lb-empty" colspan="3">No vaults cracked yet</td></tr>';
      return;
    }
    this.tbody.innerHTML = rows
      .map((row, index) => {
        const player = String(row?.player ?? '');
        const cracked = Number(row?.cracked ?? 0);
        const mine = isSameAddress(player, wallet.account);
        return `<tr class="${mine ? 'me' : ''}">
          <td class="lb-rank">${String(index + 1).padStart(2, '0')}</td>
          <td class="lb-player" title="${esc(player)}">${esc(shortAddress(player) || 'UNKNOWN')}${mine ? ' <em>YOU</em>' : ''}</td>
          <td class="lb-count">${esc(cracked)}</td>
        </tr>`;
      })
      .join('');
  }

  paintBusy() {
    this.refreshBtn.disabled = this.busy;
    this.refreshBtn.classList.toggle('spin', this.busy);
    this.scrollEl.setAttribute('aria-busy', this.busy ? 'true' : 'false');
  }

  paintNote() {
    const error = this.boardError || this.statsError;
    if (error) this.setNote(`LINK ERROR · ${shortError(error)}`, 'err');
    else if (this.demo) this.setNote('DEMO LEDGER · LOCAL VAULTS', 'demo');
    else this.setNote(`TOP ${TOP_N} · VAULTS CRACKED`, '');
  }

  /** @param {string} text @param {string} [kind] */
  setNote(text, kind = '') {
    this.noteEl.textContent = text;
    this.noteEl.className = `lb-note${kind ? ` ${kind}` : ''}`;
  }

  /** @param {string} text @param {string} [kind] */
  setLoot(text, kind = '') {
    this.lootValEl.textContent = text;
    this.lootValEl.className = `lb-loot-val${kind ? ` ${kind}` : ''}`;
  }
}

/** @param {unknown} value @returns {string} */
function esc(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
}

/** @param {unknown} a @param {unknown} b */
function isSameAddress(a, b) {
  return Boolean(a && b) && String(a).toLowerCase() === String(b).toLowerCase();
}

/**
 * Format an encrypted loot amount. On-chain euint64 amounts are 18-decimal base units
 * (wei-style): show them as ETH with 4 decimals instead of a wall of digits.
 * @param {unknown} value
 * @returns {string}
 */
function formatAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0';
  if (Math.abs(number) >= 1e6) return `${(number / 1e18).toFixed(4)} ETH`;
  return Math.round(number).toLocaleString('en-US');
}

/** @param {unknown} error @returns {string} */
function shortError(error) {
  const text = typeof error === 'string' && error ? error : 'Ledger link failed.';
  return text.length > 90 ? `${text.slice(0, 87)}…` : text;
}
