// Hide-your-vault modal: district + position readout, a masked 3-digit code pad and the
// hideVault() call. On the v1 contract one vault per wallet is the rule, so an existing vault
// turns the pad into an "already sealed" summary; v2 lets a player hide as many as they like.
//
// Input gating: this module never touches game.pause (that is the Esc menu and toggling it here
// would fight it). While the modal is open it sets game.pausedUI and emits
// 'uiModalOpen' / 'uiModalClose' (payload 'vaultHide') so the parent can gate player input; it
// also swallows the keys it handles (digits, Backspace, Enter, Esc) in the capture phase. The
// opener is responsible for freeing the pointer (pointer lock) before showing it - the pad is
// keyboard-operable either way, but clicks need a cursor.
import { getMyVault, getVaultVersion, hideVault } from '../web3/vaultClient.js';

const SLOTS = 3;

// World districts are tag names (world/district.js); the contract wants a uint32. A tag's index
// in this list is its district id, so the mapping is stable across sessions.
const DISTRICT_TAGS = ['office', 'nightlife', 'park', 'transit', 'residential', 'downtown', 'default'];
const DISTRICT_NAMES = {
  office: 'OFFICE ROW',
  nightlife: 'NIGHTLIFE',
  park: 'GREEN DISTRICT',
  transit: 'TRANSIT HUB',
  residential: 'RESIDENTIAL',
  downtown: 'DOWNTOWN',
  default: 'THE FRINGE',
};

const STYLE = `<style>
  .vh { position: fixed; inset: 0; z-index: 45; display: none; align-items: center; justify-content: center;
    padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
    background: rgba(18,16,32,.58); backdrop-filter: blur(4px); font-family: 'Rajdhani', sans-serif;
    font-weight: 600; color: #FFF4E0; }
  .vh.show { display: flex; }
  .vh-card { width: min(380px, 100%); max-height: 100%; overflow-y: auto; padding: 18px 20px 14px;
    background: linear-gradient(180deg, rgba(29,27,58,.96), rgba(22,20,36,.96));
    border: 1px solid rgba(62,230,255,.25); border-top: 4px solid #3EE6FF; border-radius: 5px;
    box-shadow: 0 18px 60px rgba(0,0,0,.6); }
  .vh-kicker { font: 13px 'Bebas Neue', Impact, sans-serif; letter-spacing: 3px; color: #3EE6FF; }
  .vh-title { margin: 2px 0 0; font: 36px 'Bebas Neue', Impact, sans-serif; font-weight: 400;
    letter-spacing: 4px; line-height: 1; }
  .vh-meta { display: flex; justify-content: space-between; align-items: baseline; gap: 12px;
    margin-top: 10px; padding: 7px 0; border-top: 1px solid rgba(255,244,224,.12);
    border-bottom: 1px solid rgba(255,244,224,.12);
    font: 16px 'Bebas Neue', Impact, sans-serif; letter-spacing: 2px; text-transform: uppercase; }
  .vh-district { color: #F2C14E; }
  .vh-pos { color: rgba(255,244,224,.7); font-variant-numeric: tabular-nums; }
  .vh-code { display: flex; justify-content: center; gap: 12px; margin: 18px 0 10px; }
  .vh-slot { display: flex; align-items: center; justify-content: center; width: 56px; height: 64px;
    border: 1px solid rgba(242,193,78,.4); border-radius: 4px; background: rgba(242,193,78,.05);
    font: 40px 'Bebas Neue', Impact, sans-serif; color: rgba(242,193,78,.55); }
  .vh-slot.filled { border-color: #F2C14E; background: rgba(242,193,78,.14); color: #F2C14E;
    box-shadow: inset 0 0 14px rgba(242,193,78,.18); }
  .vh-msg { min-height: 20px; margin: 0 0 8px; text-align: center; font-size: 15px;
    color: rgba(255,244,224,.7); }
  .vh-msg.err { color: #FF5A5F; }
  .vh-msg.ok { color: #3EE6FF; }
  .vh-pad { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .vh-pad button, .vh-close { min-height: 48px; border: 1px solid rgba(255,244,224,.28);
    border-radius: 4px; background: rgba(255,244,224,.04); color: #FFF4E0;
    font: 22px 'Bebas Neue', Impact, sans-serif; letter-spacing: 1px; cursor: pointer;
    touch-action: manipulation; }
  .vh-pad button:hover:not(:disabled), .vh-pad button:focus-visible { border-color: #3EE6FF;
    color: #3EE6FF; outline: none; }
  .vh-pad button:disabled { opacity: .4; cursor: default; }
  .vh-pad .vh-clear { font-size: 17px; color: #F2C14E; border-color: rgba(242,193,78,.4); }
  .vh-pad .vh-seal { font-size: 20px; color: #3EE6FF; border-color: #3EE6FF;
    background: rgba(62,230,255,.12); }
  .vh-pad .vh-seal:hover:not(:disabled), .vh-pad .vh-seal:focus-visible { background: rgba(62,230,255,.22); }
  .vh-pad .vh-seal:disabled { background: rgba(62,230,255,.04); }
  .vh-close { display: block; width: 100%; min-height: 44px; margin-top: 10px; border: none;
    background: none; color: rgba(255,244,224,.6); font-size: 15px; letter-spacing: 2px; }
  .vh-close:hover, .vh-close:focus-visible { color: #FFF4E0; outline: none; }
  .vh-vault-info { display: grid; gap: 6px; margin: 14px 0 4px; padding: 12px 14px;
    border-left: 3px solid #F2C14E; background: rgba(242,193,78,.06); }
  .vh-vault-info div { display: flex; justify-content: space-between; gap: 12px;
    font: 16px 'Bebas Neue', Impact, sans-serif; letter-spacing: 1px; }
  .vh-vault-info span { color: rgba(255,244,224,.55); }
  .vh-vault-info b { font-weight: 400; color: #F2C14E; font-variant-numeric: tabular-nums; }
  .vh-sealed { padding: 22px 0 4px; text-align: center; }
  .vh-vault-id { font: 40px 'Bebas Neue', Impact, sans-serif; letter-spacing: 3px; color: #F2C14E;
    animation: vhPop .3s ease-out; }
  .vh-sealed .vh-msg { margin-top: 6px; }
  .vh-demo { margin-top: 4px; font: 12px 'Bebas Neue', Impact, sans-serif; letter-spacing: 2px;
    color: rgba(255,244,224,.4); }
  @keyframes vhPop { from { transform: scale(.9); opacity: 0; } }
  @media (max-width: 340px) {
    .vh-card { padding: 14px 14px 10px; }
    .vh-title { font-size: 30px; letter-spacing: 3px; }
    .vh-slot { width: 46px; height: 56px; font-size: 32px; }
    .vh-pad { gap: 6px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .vh-vault-id { animation: none; }
  }
</style>`;

const PAD = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'seal'];

const esc = (v) =>
  String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const coordText = (x, z) => `X ${Math.round(x)} · Z ${Math.round(z)}`;

const padHTML = () =>
  PAD.map((key) => {
    if (key === 'clear') return '<button type="button" class="vh-clear" data-key="clear">CLEAR</button>';
    if (key === 'seal') return '<button type="button" class="vh-seal" data-key="seal" disabled>SEAL</button>';
    return `<button type="button" data-key="${key}" aria-label="Digit ${key}">${key}</button>`;
  }).join('');

const slotsHTML = () =>
  Array.from({ length: SLOTS }, () => '<span class="vh-slot" aria-hidden="true">–</span>').join('');

/**
 * Install the hide-vault modal on a game context.
 *
 * Listens for 'vaultHideOpen' (payload: `{ district?: number | string, x?: number, z?: number }`),
 * emits 'vaultRefresh' after a vault is sealed and 'uiModalOpen' / 'uiModalClose' (payload
 * 'vaultHide') so the parent can gate player input. The modal is injected with its own styles.
 *
 * @param {any} game Game context: uses events, founder.cur, districtAt() and pausedUI.
 * @returns {{ open: (ctx?: object) => void, close: () => void }}
 */
export function installVaultHide(game) {
  const el = document.createElement('div');
  el.className = 'vh';
  el.innerHTML = `${STYLE}<div class="vh-card" role="dialog" aria-modal="true" aria-labelledby="vh-title"></div>`;
  document.body.appendChild(el);
  const card = el.querySelector('.vh-card');

  const ui = {
    open: false,
    gen: 0, // invalidates async results from a previous open
    digits: [],
    view: 'pad', // pad | existing | sealed
    pending: false,
    timer: 0,
    district: { id: 0, name: DISTRICT_NAMES.default },
    x: 0,
    z: 0,
  };

  const emit = (name, ...args) => game.events?.emit?.(name, ...args);

  // Position comes from the founder; ctx may override it for an interaction at a fixed spot.
  function position(ctx) {
    const cur = game.founder?.cur;
    const x = Number.isFinite(ctx?.x) ? ctx.x : (cur?.x ?? 0);
    const z = Number.isFinite(ctx?.z) ? ctx.z : (cur?.z ?? 0);
    return { x: Math.round(x), z: Math.round(z) };
  }

  // District id is what hideVault() writes on-chain; the name is what the player reads.
  function resolveDistrict(ctx) {
    const info = game.districtAt ? game.districtAt(ui.x, ui.z) : null;
    const tag = String(info?.primary ?? 'default').toLowerCase();
    const raw = ctx?.district;
    if (Number.isInteger(raw)) return { id: raw, name: DISTRICT_NAMES[tag] ?? tag.toUpperCase() };
    if (typeof raw === 'string' && raw.trim()) {
      const name = raw.trim().toLowerCase();
      const index = DISTRICT_TAGS.indexOf(name);
      return { id: index < 0 ? 0 : index, name: DISTRICT_NAMES[name] ?? name.toUpperCase() };
    }
    const index = DISTRICT_TAGS.indexOf(tag);
    return { id: index < 0 ? 0 : index, name: DISTRICT_NAMES[tag] ?? tag.toUpperCase() };
  }

  function paintMeta() {
    const district = card.querySelector('.vh-district');
    const pos = card.querySelector('.vh-pos');
    if (district) district.textContent = ui.district.name;
    if (pos) pos.textContent = coordText(ui.x, ui.z);
  }

  // The code itself never reaches the DOM: slots only show how many digits are in.
  function paintCode() {
    for (const [i, slot] of card.querySelectorAll('.vh-slot').entries()) {
      const filled = i < ui.digits.length;
      slot.textContent = filled ? '•' : '–';
      slot.classList.toggle('filled', filled);
    }
    const code = card.querySelector('.vh-code');
    if (code) code.setAttribute('aria-label', `Code: ${ui.digits.length} of ${SLOTS} digits entered`);
    const seal = card.querySelector('.vh-seal');
    if (seal) seal.disabled = ui.pending || ui.digits.length !== SLOTS;
  }

  function setMessage(text, kind = '') {
    const msg = card.querySelector('.vh-msg');
    if (!msg) return;
    msg.textContent = text;
    msg.className = `vh-msg${kind ? ` ${kind}` : ''}`;
  }

  function setPending(pending) {
    ui.pending = pending;
    for (const btn of card.querySelectorAll('.vh-pad button')) btn.disabled = pending;
    const seal = card.querySelector('.vh-seal');
    if (seal) seal.disabled = pending || ui.digits.length !== SLOTS;
  }

  function renderPad() {
    ui.view = 'pad';
    card.innerHTML = `
      <div class="vh-kicker">CIPHER VAULT · FHE SEALED</div>
      <h2 class="vh-title" id="vh-title">SEAL YOUR VAULT</h2>
      <div class="vh-meta"><span class="vh-district"></span><span class="vh-pos"></span></div>
      <div class="vh-code" role="img" aria-label="Code: 0 of ${SLOTS} digits entered">${slotsHTML()}</div>
      <p class="vh-msg" role="status" aria-live="polite"></p>
      <div class="vh-pad">${padHTML()}</div>
      <button type="button" class="vh-close" data-key="close">CLOSE</button>`;
    paintMeta();
    paintCode();
  }

  function renderExisting(vault) {
    ui.view = 'existing';
    const district = Number.isInteger(vault.district) ? vault.district : '?';
    card.innerHTML = `
      <div class="vh-kicker">CIPHER VAULT · ACTIVE</div>
      <h2 class="vh-title" id="vh-title">ALREADY SEALED</h2>
      <div class="vh-meta"><span class="vh-district"></span><span class="vh-pos"></span></div>
      <p class="vh-msg">One vault per wallet. Yours is already hidden this session.</p>
      <div class="vh-vault-info">
        <div><span>VAULT</span><b>#${esc(vault.vaultId)}</b></div>
        <div><span>DISTRICT</span><b>${esc(district)}</b></div>
        <div><span>POSITION</span><b>${esc(coordText(vault.x ?? 0, vault.z ?? 0))}</b></div>
      </div>
      <button type="button" class="vh-close" data-key="close">CLOSE</button>`;
    paintMeta();
  }

  function renderSealed(data, demo) {
    ui.view = 'sealed';
    const id = data?.vaultId;
    card.innerHTML = `
      <div class="vh-kicker">CIPHER VAULT · CONFIRMED</div>
      <h2 class="vh-title" id="vh-title">VAULT SEALED</h2>
      <div class="vh-sealed">
        <div class="vh-vault-id">${id != null ? `VAULT #${esc(id)}` : 'VAULT SEALED'}</div>
        <p class="vh-msg ok" role="status">Code encrypted on-chain. It is never shown again - keep it safe.</p>
        ${demo ? '<div class="vh-demo">DEMO MODE · LOCAL STORAGE</div>' : ''}
        <button type="button" class="vh-close" data-key="close">CLOSE</button>
      </div>`;
    clearTimeout(ui.timer);
    ui.timer = setTimeout(close, 1200);
  }

  function pushDigit(digit) {
    if (ui.pending || ui.view !== 'pad' || ui.digits.length >= SLOTS) return;
    ui.digits.push(digit);
    paintCode();
  }

  function backspace() {
    if (ui.pending || ui.view !== 'pad' || !ui.digits.length) return;
    ui.digits.pop();
    paintCode();
  }

  function clearCode() {
    if (ui.pending || ui.view !== 'pad') return;
    ui.digits.length = 0;
    paintCode();
  }

  async function seal() {
    if (ui.pending || ui.view !== 'pad' || ui.digits.length !== SLOTS) return;
    const gen = ui.gen;
    const code = Number(ui.digits.join(''));
    setPending(true);
    setMessage('SEALING…');
    // Never log or render `code`; it only travels into the encrypted-input call.
    const result = await hideVault({ district: ui.district.id, x: ui.x, z: ui.z, code });
    if (!result.ok) {
      if (gen !== ui.gen) return;
      setPending(false);
      setMessage(result.error || 'Could not seal the vault.', 'err');
      return;
    }
    emit('vaultRefresh');
    if (gen !== ui.gen) return; // closed while the transaction was in flight
    ui.digits.length = 0;
    renderSealed(result.data, result.demo);
  }

  function onKey(e) {
    if (!ui.open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (ui.view !== 'pad') return;
    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault();
      e.stopPropagation();
      pushDigit(e.key);
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      e.stopPropagation();
      backspace();
    } else if (e.key === 'Enter' && ui.digits.length === SLOTS) {
      e.preventDefault();
      e.stopPropagation();
      seal();
    }
  }

  card.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-key]');
    if (!btn || btn.disabled) return;
    const key = btn.dataset.key;
    if (key === 'close') close();
    else if (key === 'clear') clearCode();
    else if (key === 'seal') seal();
    else pushDigit(key);
  });

  async function open(ctx = {}) {
    if (ui.open) return;
    ui.open = true;
    ui.gen += 1;
    const gen = ui.gen;
    ui.digits.length = 0;
    ui.pending = false;
    clearTimeout(ui.timer);
    ui.timer = 0;
    const { x, z } = position(ctx);
    ui.x = x;
    ui.z = z;
    ui.district = resolveDistrict(ctx);
    renderPad();
    el.classList.add('show');
    game.pausedUI = true;
    emit('uiModalOpen', 'vaultHide');
    addEventListener('keydown', onKey, true);
    card.querySelector('.vh-pad button')?.focus();

    // Only v1 limits a wallet to one vault; on v2 the pad stays open for the next one.
    if (getVaultVersion() === 1) {
      const mine = await getMyVault();
      if (!ui.open || gen !== ui.gen) return;
      if (mine.ok && mine.data) {
        renderExisting(mine.data);
      } else if (!mine.ok) {
        setMessage(mine.error || 'Vault lookup failed.', 'err');
      }
    }
  }

  function close() {
    if (!ui.open) return;
    ui.open = false;
    ui.gen += 1;
    clearTimeout(ui.timer);
    ui.timer = 0;
    ui.digits.length = 0;
    ui.pending = false;
    el.classList.remove('show');
    card.innerHTML = '';
    game.pausedUI = false;
    removeEventListener('keydown', onKey, true);
    emit('uiModalClose', 'vaultHide');
  }

  game.events?.on?.('vaultHideOpen', open);

  return { open, close };
}
