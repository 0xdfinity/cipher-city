// Edge HUD (<= 15% of the screen): objective top-left, cash/heat top-right, minimap bottom-left,
// fading prompts, dialogue subtitles, capture gauge, off-screen objective arrows.
import * as THREE from 'three';
import { settings, keyLabel } from '../core/settings.js';

const $ = (html) => { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; };
const _v = new THREE.Vector3();

export class HUD {
  constructor() {
    this.root = $(`<div id="hud">
      <div id="obj"><div class="stage"></div><div class="text"></div><div class="sub"></div></div>
      <div id="stats"><div class="cash num">$0</div><div class="gpus num"></div><div class="heat"></div><div class="pstate"></div></div>
      <div id="mini"><canvas width="344" height="344"></canvas></div>
      <div id="nav"><div class="street"><span class="hd"></span><span class="nm"></span></div><div class="trip num"></div></div>
      <div id="stunts"><div class="stunt hang"><span class="lbl">HANGTIME</span><b class="num"></b><small>S</small><i>BEST</i></div><div class="stunt drift"><span class="lbl">DRIFT</span><b class="num"></b><small>FT</small><i>BEST</i></div></div>
      <div id="prompt"></div><div id="toast"></div>
      <div id="dlg"><div class="who"></div><div class="line"></div><div class="opts"></div></div>
      <div id="gaugeLbl">GETTING CAUGHT</div><div id="gauge"><div></div></div>
      <div id="speedo" class="num"></div><div id="radio"></div><div id="flash"></div>
      <div id="title"><div class="t">GRAND LOOT <span>FHE</span></div><div class="k">ZAMA CIPHER CITY · WASD move · Mouse look · F interact · Esc pause · Click to capture mouse</div></div>
    </div>`);
    document.body.appendChild(this.root);
    const q = (s) => this.root.querySelector(s);
    this.el = { stage: q('#obj .stage'), text: q('#obj .text'), sub: q('#obj .sub'), cash: q('#stats .cash'), gpus: q('#stats .gpus'), heat: q('#stats .heat'), pstate: q('#stats .pstate'),
      prompt: q('#prompt'), toast: q('#toast'), dlg: q('#dlg'), who: q('#dlg .who'), line: q('#dlg .line'), opts: q('#dlg .opts'),
      gauge: q('#gauge'), gaugeBar: q('#gauge div'), gaugeLbl: q('#gaugeLbl'), speedo: q('#speedo'), radio: q('#radio'), flash: q('#flash'), title: q('#title'), titleHint: q('#title .k'), mini: q('#mini canvas'),
      navHd: q('#nav .hd'), navNm: q('#nav .nm'), trip: q('#nav .trip') };
    // one slot per stunt, hangtime stacked above drift so a drifting jump shows both without overlap
    this.stunt = {};
    for (const k of ['hang', 'drift']) {
      const el = q(`#stunts .${k}`);
      this.stunt[k] = { el, num: el.querySelector('b'), mode: 'off', step: -1 };
    }
    this.mctx = this.el.mini.getContext('2d');
    this.promptT = 0; this.toastT = 0; this.cache = {};
    this.arrows = [];
    this.titleT = 6;
    // Touch hardware has no mouse to capture and no Escape key: the title hint must say so.
    this.coarse = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    this._shown = new WeakMap();
    // Everything that starts hidden starts truly hidden, not merely transparent (see setShown).
    for (const el of [this.el.prompt, this.el.toast, this.el.dlg, this.el.gauge, this.el.gaugeLbl,
      this.el.speedo, this.el.radio, this.stunt.hang.el, this.stunt.drift.el]) this.setShown(el, false);
  }
  set(key, el, val, prop = 'textContent') { if (this.cache[key] !== val) { this.cache[key] = val; el[prop] = val; } }
  /**
   * Toggle a HUD node between its visible and off state. Opacity alone is not "hidden": the node keeps
   * painting (and compositing), stays in the accessibility tree and still exposes its stale text. The
   * `.off` class adds visibility:hidden + pointer-events:none, and aria-hidden marks it for assistive
   * tech. Opacity is still set so the existing fade-in transition runs when it comes back.
   */
  setShown(el, on) {
    if (this._shown.get(el) === on) return;
    this._shown.set(el, on);
    el.style.opacity = on ? 1 : 0;
    el.classList.toggle('off', !on);
    el.setAttribute('aria-hidden', on ? 'false' : 'true');
  }
  objective(stage, text, sub = '', distance = '') {
    this.set('st', this.el.stage, stage);
    this.objectiveDistance = distance;
    this.set('ot', this.el.text, `${text}${distance ? `<span class="distance">${distance}</span>` : ''}`, 'innerHTML');
    this.set('os', this.el.sub, sub, 'innerHTML');
  }
  stats(cash, gpus, heat, flashing) {
    this.set('cash', this.el.cash, '$' + Math.round(cash).toLocaleString('en-US'));
    this.set('gpus', this.el.gpus, gpus > 0 ? `GPUs ${gpus}` : '');
    const h = Math.max(0, Math.min(5, Math.ceil(heat)));
    let s = ''; for (let i = 0; i < 5; i++) s += `<span class="${i < h ? 'on' : 'off'}">★</span>`;
    this.set('heat', this.el.heat, s, 'innerHTML');
    this.el.heat.classList.toggle('flash', !!flashing && h > 0);
  }
  pursuit(text, color) { this.set('ps', this.el.pstate, text); if (this.cache.psc !== color) { this.cache.psc = color; this.el.pstate.style.color = color; } }
  prompt(html, t = 0.15) { this.set('pr', this.el.prompt, html, 'innerHTML'); this.promptT = t; }
  toast(big, small = '', t = 2.6) { this.set('to', this.el.toast, `${big}${small ? `<span class="small">${small}</span>` : ''}`, 'innerHTML'); this.toastT = t; }
  dialogue(who, line, opts = '') {
    if (!who) {
      this.setShown(this.el.dlg, false);
      // Drop the stale line so neither the DOM nor a screen reader can still surface a finished conversation.
      this.set('dw', this.el.who, ''); this.set('dl', this.el.line, ''); this.set('do', this.el.opts, '');
      return;
    }
    this.set('dw', this.el.who, who); this.set('dl', this.el.line, line, 'innerHTML'); this.set('do', this.el.opts, opts, 'innerHTML');
    this.setShown(this.el.dlg, true);
  }
  gauge(v) {
    const on = v > 0.04;
    this.setShown(this.el.gauge, on); this.setShown(this.el.gaugeLbl, on);
    this.el.gaugeBar.style.width = (v * 100).toFixed(1) + '%';
  }
  speedo(kmh) {
    if (kmh === null) { this.setShown(this.el.speedo, false); return; }
    this.setShown(this.el.speedo, true);
    this.set('sp', this.el.speedo, `${String(Math.round(kmh)).padStart(3, ' ')}<small>MPH</small>`, 'innerHTML');
  }
  // wayfinding chrome beside the minimap: heading + street, then a quiet trip line
  nav(heading, street, trip) { this.set('nh', this.el.navHd, heading); this.set('nn', this.el.navNm, street); this.set('nt', this.el.trip, trip); }
  /**
   * Draw one stunt readout from its Stunts view ({ mode: off|live|settle, value, best }). Live counts in cream on an
   * ink pill; a finished result ("settle") turns the number to the stunt's accent and holds, with a quiet BEST tag
   * when it beats the session best. Motion (grow-in, a small pop at each milestone) is skipped under reduced motion.
   * @param {'hang'|'drift'} kind
   * @param {{ mode: string, value: number, best: boolean }} view
   */
  stuntReadout(kind, view) {
    const s = this.stunt[kind], drift = kind === 'drift';
    const on = view.mode === 'settle' || (view.mode === 'live' && (!drift || view.value >= 3));
    const calm = settings.reducedMotion;
    if (on && s.mode === 'off' && !calm) this.replay(s.el, 'grow');
    s.mode = on ? view.mode : 'off';
    this.setShown(s.el, on);
    if (!on) { s.step = -1; return; }
    s.el.classList.toggle('settle', view.mode === 'settle');
    s.el.classList.toggle('best', view.mode === 'settle' && view.best);
    this.set('st_' + kind, s.num, drift ? String(Math.round(view.value)) : view.value.toFixed(1));
    // milestones: every 100 ft of slide, every whole second of air
    if (view.mode !== 'live') return;
    const step = Math.floor(drift ? view.value / 100 : view.value);
    if (step > s.step && s.step >= 0 && !calm) this.replay(s.num, 'pop');
    s.step = step;
  }
  // restart a one-shot CSS animation class
  replay(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }
  radio(track) {
    this.set('rd', this.el.radio, `<span class="station">${track.station}</span>${track.title ? `<span class="track">${track.title}</span><span class="artist">${track.artist} · CC0</span>` : ''}`, 'innerHTML');
    this.setShown(this.el.radio, true); this.radioT = 4;
  }
  barrierFlash() { this.el.flash.style.opacity = 1; this.flashT = 0.35; }
  update(dt) {
    this.promptT -= dt; this.toastT -= dt; this.titleT -= dt;
    this.setShown(this.el.prompt, this.promptT > 0);
    this.setShown(this.el.toast, this.toastT > 0);
    this.setShown(this.el.title, this.titleT > 0);
    if (this.cache.calm !== settings.reducedMotion) this.root.classList.toggle('calm', (this.cache.calm = settings.reducedMotion));
    // The capture hint is only true while the mouse is free. Once pointer lock is held it is stale text,
    // and on touch there is no mouse to capture at all.
    if (this.titleT > 0) this.set('th', this.el.titleHint, this.coarse
      ? 'ZAMA CIPHER CITY · Stick move · Drag look · Buttons act · II pause'
      : `ZAMA CIPHER CITY · WASD move · Mouse look · ${keyLabel(settings.actionCode('interact'))} interact · Esc pause${document.pointerLockElement ? '' : ' · Click to capture mouse'}`);
    if (this.radioT !== undefined && (this.radioT -= dt) < 0) this.setShown(this.el.radio, false);
    if (this.flashT !== undefined && (this.flashT -= dt) < 0) this.el.flash.style.opacity = 0;
  }
  hideTitle() { this.titleT = Math.min(this.titleT, 0.5); }

  // off-screen arrow pointing to a world target (objective); hidden when on screen
  arrow(i, cam, pos, color = '#B6F03C') {
    if (!this.arrows[i]) { const a = document.createElement('div'); a.className = 'arrow'; this.root.appendChild(a); this.arrows[i] = a; }
    const a = this.arrows[i];
    if (!pos) { a.style.display = 'none'; return; }
    const v = _v.set(pos.x, pos.y, pos.z).project(cam);
    const behind = v.z > 1;
    if (!behind && Math.abs(v.x) < 0.92 && Math.abs(v.y) < 0.88) { a.style.display = 'none'; return; }
    let x = v.x, y = v.y;
    if (behind) { x = -x; y = -y; }
    const ang = Math.atan2(x, y);
    const r = 0.86, k = r / Math.max(Math.abs(Math.sin(ang)), Math.abs(Math.cos(ang)));
    const sx = (Math.sin(ang) * k * 0.5 + 0.5) * window.innerWidth, sy = (-Math.cos(ang) * k * 0.5 + 0.5) * window.innerHeight;
    a.style.display = 'block';
    a.style.borderBottomColor = color;
    a.style.left = sx - 9 + 'px'; a.style.top = sy - 8 + 'px';
    a.style.transform = `rotate(${ang}rad)`;
  }
}
