// Esc pause: freezes the simulation and audio, shows the controls and the current objective, and resumes on click
// or Esc. Also pauses when the mouse is released (pointer lock lost) or the window/tab is left, so a chase never
// keeps running while the player is away. The card also exposes persisted settings: reduced motion and key rebinds.
import { input } from '../core/input.js';
import { settings, ACTIONS, keyLabel } from '../core/settings.js';
import { quality, PRESET_NAMES } from '../core/quality.js';
import { MUSIC_CREDITS } from '../systems/audio.js';

const ACTION_LABELS = {
  forward: 'MOVE FORWARD',
  back: 'MOVE BACK',
  left: 'MOVE LEFT',
  right: 'MOVE RIGHT',
  jump: 'JUMP',
  sprint: 'SPRINT',
  drift: 'DRIFT (CAR)',
  boost: 'BOOST',
  interact: 'INTERACT',
  reset: 'RESET CAR',
  camera: 'CAMERA',
};

// The controls table is rebuilt from the live keymap, so a rebind is visible immediately. Actions not yet
// remapped in gameplay (interact/reset/camera are still read by their own systems) still show their bound key.
function controlRows() {
  const k = (action) => keyLabel(settings.actionCode(action));
  const jump = k('jump'), drift = k('drift');
  return [
    [`${k('forward')} / ${k('back')} / ${k('left')} / ${k('right')} + ARROWS`, 'Move · drive'],
    [k('sprint'), 'Sprint'],
    [`${k('interact')} / ENTER`, 'Interact · enter / exit car'],
    [jump === drift ? jump : `${jump} / ${drift}`, 'Jump (foot) · handbrake (car)'],
    ['CLICK + MOUSE', 'Look around'],
    [k('camera'), 'Change car camera'],
    [k('reset'), 'Back onto the road'],
    ['Q', 'Radio station (in car)'],
    ['N', 'Day / night'],
  ];
}

const controlsHTML = () => controlRows().map(([key, action]) => `<dt>${key}</dt><dd>${action}</dd>`).join('');

const remapHTML = () =>
  ACTIONS.map(
    (action) =>
      `<button class="remap" type="button" data-action="${action}"><span>${ACTION_LABELS[action]}</span><span class="key"></span></button>`,
  ).join('');

// Scoped here so the settings block needs no changes to hud.css.
const SETTINGS_CSS = `<style>
  .pause .pause-settings { margin-top: 16px; padding-top: 12px; border-top: 1px solid rgba(255,244,224,.16); }
  .pause .settings-title { display: flex; align-items: center; justify-content: space-between; margin-top: 12px;
    font: 16px 'Bebas Neue', sans-serif; letter-spacing: 2px; color: #3EE6FF; }
  .pause .rm-toggle { display: flex; align-items: center; gap: 8px; min-height: 44px;
    font: 17px 'Bebas Neue', sans-serif; letter-spacing: 1px; cursor: pointer; }
  .pause .rm-toggle input { width: 18px; height: 18px; accent-color: #B6F03C; }
  .pause .remap-list { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 12px; }
  .pause .remap { display: flex; justify-content: space-between; gap: 8px; min-height: 34px;
    padding: 2px 8px; font: 15px 'Bebas Neue', sans-serif; }
  .pause .remap .key { color: #F2C14E; }
  .pause .remap.listening { border-color: #B6F03C; color: #B6F03C; }
  .pause .remap-hint { margin-top: 8px; font-size: 13px; color: rgba(255,244,224,.6); }
  .pause .reset-keys { min-height: 30px; padding: 2px 10px; font-size: 14px; }
  .pause .quality-row { display: flex; gap: 6px; }
  .pause .quality-opt { flex: 1 1 0; min-height: 38px; padding: 4px 6px; font-size: 15px; }
  .pause .quality-opt.active { border-color: #B6F03C; color: #B6F03C; background: rgba(182,240,60,.12); }
</style>`;

const qualityHTML = () =>
  PRESET_NAMES.map((name) => `<button class="quality-opt" type="button" data-quality="${name}">${name.toUpperCase()}</button>`).join('');

export class PauseMenu {
  constructor(game) {
    this.g = game; this.paused = false; this.applied = false; this.started = false;
    this.remapAction = null; this.remapListener = null;
    this.el = document.createElement('div'); this.el.className = 'pause';
    this.el.innerHTML = `${SETTINGS_CSS}<div class="pause-card"><div class="tier">PAUSED</div>
      <div class="pause-stage"></div><p class="pause-objective"></p>
      <div class="pause-actions"><button class="resume" type="button">RESUME</button><button class="ledger" type="button">LEDGER</button><button class="credits-toggle" type="button" aria-expanded="false">MUSIC CREDITS</button></div>
      <div class="pause-main"><dl class="controls-list">${controlsHTML()}</dl>
      <div class="audio-settings"><label for="master-volume">VOLUME</label><input id="master-volume" type="range" min="0" max="100" value="80"><label class="mute"><input type="checkbox"> MUTE</label></div>
      <div class="pause-settings">
        <div class="settings-title">SETTINGS</div>
        <label class="rm-toggle"><input type="checkbox" class="reduced-motion"> REDUCED MOTION</label>
        <div class="settings-title">GRAPHICS</div>
        <div class="quality-row" role="group" aria-label="Graphics quality">${qualityHTML()}</div>
        <div class="settings-title">KEYS <button class="reset-keys" type="button">RESET</button></div>
        <div class="remap-list">${remapHTML()}</div>
        <div class="remap-hint">Click a key, then press the new one. Esc cancels.</div>
      </div></div>
      <div class="credits" hidden><p>Radio music · CC0 1.0 · No attribution required; credited with thanks.</p>
        <ul>${MUSIC_CREDITS.map((t) => `<li><a href="${t.source}" target="_blank" rel="noreferrer">${t.title}</a><span>${t.artist} · ${t.station}</span></li>`).join('')}</ul>
        <a class="license" href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noreferrer">CC0 1.0 Universal license</a></div>
      <small>ESC TO RESUME</small></div>`;
    document.body.appendChild(this.el);
    const resume = () => {
      this.set(false);
      // Browsers refuse to re-capture the mouse for ~1 s after Esc; the canvas click then takes it.
      document.querySelector('canvas')?.requestPointerLock?.()?.catch?.(() => {});
    };
    this.el.querySelector('.resume').addEventListener('click', resume);
    this.el.addEventListener('click', (e) => { if (e.target === this.el) resume(); });
    const toggle = this.el.querySelector('.credits-toggle'), credits = this.el.querySelector('.credits'), main = this.el.querySelector('.pause-main');
    toggle.addEventListener('click', () => {
      this.stopRemap();
      const show = credits.hidden;
      credits.hidden = !show; main.hidden = show;
      toggle.textContent = show ? 'BACK TO CONTROLS' : 'MUSIC CREDITS';
      toggle.setAttribute('aria-expanded', String(show));
    });
    const volume = this.el.querySelector('#master-volume'), mute = this.el.querySelector('.mute input');
    volume.addEventListener('input', () => this.g.audio.setVolume(Number(volume.value) / 100));
    mute.addEventListener('change', () => this.g.audio.setMuted(mute.checked));
    // Settings: the checkbox updates the store; a click on a row starts listening for the next key.
    this.el.querySelector('.reduced-motion').addEventListener('change', (e) => settings.set({ reducedMotion: e.target.checked }));
    this.el.querySelector('.reset-keys').addEventListener('click', () => settings.reset());
    for (const btn of this.el.querySelectorAll('.remap')) btn.addEventListener('click', () => this.beginRemap(btn.dataset.action));
    for (const btn of this.el.querySelectorAll('.quality-opt')) btn.addEventListener('click', () => quality.set(btn.dataset.quality));
    this.el.querySelector('.ledger').addEventListener('click', () => {
      // The leaderboard emits uiModalOpen itself, which frees the pointer and gates gameplay
      // keys; step the pause card aside instead of stacking two overlays.
      this.g.events?.emit('leaderboardOpen');
      this.set(false);
    });
    this.unsubscribe = settings.subscribe(() => this.renderSettings());
    this.unsubscribeQuality = quality.subscribe(() => this.renderQuality());
    this.renderSettings();
    this.renderQuality();
    // With the mouse captured, one Esc both releases pointer lock (which pauses) and fires keydown; ignore the
    // keydown right after an unlock so the two paths don't cancel out. Never resume from Esc while rebinding.
    this.unlockedAt = -Infinity;
    addEventListener('keydown', (e) => {
      this.started = true;
      if (this.remapAction) return;
      if (e.code !== 'Escape' || e.repeat || this.g.intro?.active) return;
      if (performance.now() - this.unlockedAt < 250) return;
      this.set(!this.paused);
    });
    addEventListener('pointerdown', () => { this.started = true; });
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement && !this.g.intro?.active && !this.g.uiModalOpen) { this.unlockedAt = performance.now(); this.set(true); }
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.set(true); });
    addEventListener('blur', () => { if (this.started) this.set(true); });
  }

  /** Repaint the checkbox, the CONTROLS table and every remap row from the current settings. */
  renderSettings() {
    const s = settings.get();
    const reduced = this.el.querySelector('.reduced-motion');
    if (reduced) reduced.checked = s.reducedMotion;
    const controls = this.el.querySelector('.controls-list');
    if (controls) controls.innerHTML = controlsHTML();
    for (const btn of this.el.querySelectorAll('.remap')) {
      const action = btn.dataset.action;
      const listening = this.remapAction === action;
      btn.classList.toggle('listening', listening);
      btn.querySelector('.key').textContent = listening ? 'PRESS A KEY' : keyLabel(s.keymap[action]);
    }
  }

  /** Repaint the GRAPHICS row from the quality store (AUTO stays lit until a preset is picked). */
  renderQuality() {
    const cur = quality.current();
    for (const btn of this.el.querySelectorAll('.quality-opt')) {
      const active = btn.dataset.quality === cur;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  /** Listen for exactly one keydown. Escape cancels; anything else is validated and persisted by settings.set. */
  beginRemap(action) {
    if (!ACTIONS.includes(action)) return;
    this.stopRemap();
    this.remapAction = action;
    this.renderSettings();
    this.remapListener = (e) => {
      // Defence in depth: the listener is removed on resume, but never act while unpaused.
      if (!this.paused || !this.remapAction) return;
      e.preventDefault();
      e.stopPropagation(); // keep the rebind key out of input.js and the pause toggle
      const target = this.remapAction;
      this.stopRemap();
      if (e.code !== 'Escape') settings.set({ keymap: { [target]: e.code } });
      this.renderSettings();
    };
    // Capture phase so gameplay's window keydown listener never sees the rebind press.
    addEventListener('keydown', this.remapListener, true);
  }

  stopRemap() {
    if (this.remapListener) removeEventListener('keydown', this.remapListener, true);
    this.remapListener = null;
    this.remapAction = null;
  }

  set(paused) {
    if (this.paused === paused) return;
    this.stopRemap(); // never leave the rebind listener alive across a pause transition
    this.paused = paused;
    if (paused) {
      // The frame loop stops updating HUD timers while paused, so a title/capture banner still inside its
      // first seconds would stay painted behind this card forever (and pop back on resume). End it now.
      this.g.hud.titleT = 0;
      this.g.hud.setShown(this.g.hud.el.title, false);
      this.renderSettings();
      this.el.querySelector('.pause-stage').textContent = this.g.missions.stageName();
      const objective = this.g.hud.el.text.cloneNode(true);
      objective.querySelector('.distance')?.remove();
      this.el.querySelector('.pause-objective').textContent = objective.textContent + (this.g.hud.objectiveDistance ? ` · ${this.g.hud.objectiveDistance}` : '');
    }
    this.el.classList.toggle('show', paused);
  }

  // Called first in the frame loop. Returns true while paused: the sim is skipped and the caller keeps rendering
  // the last state, so the pause reads over a still city rather than a black canvas.
  update() {
    if (this.applied !== this.paused) {
      this.applied = this.paused;
      const ctx = this.g.audio.ctx;
      if (ctx) (this.paused ? ctx.suspend() : ctx.resume())?.catch?.(() => {}); // may be blocked until a gesture
      input.keys.clear(); // key-ups during the pause would otherwise be missed and stick
    }
    return this.paused;
  }
}
