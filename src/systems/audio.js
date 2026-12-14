// Web Audio: unlocked on first input. RPM-pitched engine (crossfaded loops), slip squeal, crash/siren/pickup SFX,
// footsteps, city ambience, switchable CC0 radio that ducks under dialogue. ±6% pitch on repeated samples.
//
// Memory model (mobile-lite pass):
// - Radio tracks stream through HTMLAudioElement + MediaElementAudioSourceNode; they are never decoded.
// - Ambience is decoded lazily for the active zone only and released when the zone changes; on low-memory
//   devices it streams instead, because the 8.6-minute city loop is ~180 MB decoded.
// - One-shot SFX live in a bounded LRU cache, so the decoded set cannot grow without limit.
// - Buffers are loaded here instead of through core/assets.js, whose cache would retain every decode forever.
import { ASSET } from '../core/config.js';

const A = 'audio-opengameart/', F = 'audio-freesound/', K = 'kenney-media/';
const ENGINE = [{ f: A + 'car-engine-loops/loop_0.wav', rpm: 900 }, { f: A + 'car-engine-loops/loop_2_0.wav', rpm: 2600 }, { f: A + 'car-engine-loops/loop_4_0.wav', rpm: 4800 }];
const STATIONS = [
  { name: 'SYNTH 101.3', tracks: [
    { title: 'City Lights at Night', artist: 'Ondrosik', file: 'music-cc0/city-lights-at-night/city-lights-at-night.mp3', source: 'https://freemusicarchive.org/music/Ondrosik/burnout/city-lights-at-night/' },
    { title: 'High Technologic Beat Explosion', artist: 'Loyalty Freak Music', file: 'music-cc0/high-technologic-beat-explosion/high-technologic-beat-explosion.mp3', source: 'https://freemusicarchive.org/music/Loyalty_Freak_Music/ROBOT_DANCE_/Loyalty_Freak_Music_-_ROBOT_DANCE__-_02_High_Technologic_Beat_Explosion/' },
  ] },
  { name: 'LOFI FOG FM', tracks: [
    { title: 'Foggy Headed', artist: 'HoliznaCC0', file: 'music-cc0/foggy-headed/foggy-headed.mp3', source: 'https://freemusicarchive.org/music/holiznacc0/lo-fi-and-chill/foggy-headed/' },
    { title: 'Dreamers', artist: 'HoliznaCC0', file: 'music-cc0/dreamers/dreamers.mp3', source: 'https://freemusicarchive.org/music/holiznacc0/forager/dreamers/' },
  ] },
  { name: 'CHASE RADIO', tracks: [
    { title: '50 Over the Speed Limit', artist: 'HoliznaCC0', file: 'music-cc0/50-over-the-speed-limit/50-over-the-speed-limit.mp3', source: 'https://freemusicarchive.org/music/holiznacc0/power-pop/50-over-the-speed-limit/' },
    { title: 'City in the Rearview', artist: 'HoliznaCC0', file: 'music-cc0/city-in-the-rearview/city-in-the-rearview.mp3', source: 'https://freemusicarchive.org/music/holiznacc0/we-drove-all-night/city-in-the-rearview/' },
  ] },
  { name: 'HOOPTIE HITS', tracks: [
    { title: 'Hooptie with the Windows Down', artist: 'HoliznaCC0', file: 'music-cc0/hooptie-with-the-windows-down/hooptie-with-the-windows-down.mp3', source: 'https://freemusicarchive.org/music/holiznacc0/city-slacker/hooptie-with-the-windows-down/' },
    { title: 'Funky Pop', artist: 'HoliznaCC0', file: 'music-cc0/funky-pop/funky-pop.mp3', source: 'https://freemusicarchive.org/music/holiznacc0/power-pop/funky-pop/' },
  ] },
  { name: 'RADIO OFF', tracks: [] },
];

// The pause menu exposes these same track records as durable credits; all are CC0 1.0.
export const MUSIC_CREDITS = STATIONS.flatMap((station) => station.tracks.map((track) => ({ ...track, station: station.name })));

// Decoded-buffer inventory (float32 Web Audio, 44.1 kHz stereo unless noted). Assets are not in CI, so these
// are estimates from catalog byte sizes and known durations:
// | key              | source                                            | decoded MB |
// | amb (active zone)| city-traffic.mp3, 8.92 MB / 8.6 min                | ~180       |
// | eng0-2           | car-engine-loops WAV                              | ~1 total   |
// | squeal           | tires_squal_loop.wav, 0.82 MB                      | ~1.6       |
// | siren            | police-siren.mp3, 0.49 MB                          | ~5-15 est  |
// | one-shots (16)   | crash, horn, alarm, chime, cash, steps... MP3/OGG/WAV | ~5-15 est |
// | radio track      | music-cc0 MP3, 3.0-5.6 MB                          | ~50-130 est|
// Before this pass: ~180 MB ambience + ~10 MB SFX at unlock, and every radio track ever played stayed
// decoded in the assets cache (up to ~1 GB after sweeping all stations).
// After: desktop ~190 MB (active ambience + bounded SFX); mobile ~10-20 MB (ambience streamed, music streamed).
const LOOPS = { squeal: A + 'tire-squeal-loop/tires_squal_loop.wav', siren: F + 'police-siren/police-siren.mp3' };
const ONESHOTS = {
  crash: F + 'crash-short/crash-short.mp3', bigcrash: F + 'car-crash/car-crash.mp3', horn: F + 'car-horn/car-horn.mp3',
  start: A + 'car-engine-start/generic_car_startengine.wav', alarm: A + 'alarm/alarm_0.wav',
  chime: K + 'interface-sounds/confirmation_002.ogg', pop: K + 'interface-sounds/drop_002.ogg', blip: K + 'interface-sounds/click_002.ogg',
  cash: K + 'interface-sounds/confirmation_004.ogg', err: K + 'interface-sounds/error_004.ogg', metal: K + 'impact-sounds/impactMetal_heavy_001.ogg',
  ...[0, 1, 2, 3, 4].reduce((o, i) => { o['step' + i] = K + `impact-sounds/footstep_concrete_00${i}.ogg`; return o; }, {}),
};

// Ambience zones: one loop per zone, decoded only while that zone is active. Add entries as zones ship.
const AMBIENCE = { city: { file: F + 'city-traffic/city-traffic.mp3', vol: 0.22 } };
const DEFAULT_ZONE = 'city';

// Coarse pointer or <= 4 GB device memory selects the mobile profile. oneShotCache is the LRU size,
// ambienceLoops caps concurrent ambience sources, streamAmbience keeps the zone loop in an
// HTMLAudioElement instead of decoding it (~180 MB for the city loop).
const coarsePointer = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const lowMemory = typeof navigator !== 'undefined' && (navigator.deviceMemory || 8) <= 4;
export const LOW_MEMORY_DEVICE = coarsePointer || lowMemory;
export const AUDIO_LIMITS = LOW_MEMORY_DEVICE
  ? { oneShotCache: 10, ambienceLoops: 2, streamAmbience: true }
  : { oneShotCache: 24, ambienceLoops: 4, streamAmbience: false };

const assetUrl = (p) => (p.startsWith('/') ? p : ASSET + p);

export class AudioSys {
  constructor() {
    this.ctx = null; this.ready = false; this.buf = {}; this.station = 0; this.duck = 1; this.stepT = 0; this.volume = 0.8; this.muted = false;
    this.limits = AUDIO_LIMITS;
    this.oneShots = new Map(); // LRU: oldest first, capped at limits.oneShotCache
    this.oneShotPending = new Map();
    this.zone = DEFAULT_ZONE;
    this.amb = null; // the single active-zone ambience source { s, g, buffer|el, zone }
    this.ambBuf = null; // its decoded buffer; null while streaming or after release
    this.ambLoops = new Set(); // concurrent ambience sources, capped at limits.ambienceLoops
    this.radioSrc = null; this.radioEl = null; this.radioEntry = null;
    this.streamRadio = typeof Audio !== 'undefined' && typeof MediaElementAudioSourceNode !== 'undefined';
  }
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.resumeStreams(); // a stream started before the gesture may still be paused
      return;
    }
    const C = window.AudioContext || window.webkitAudioContext; if (!C) return;
    const ctx = this.ctx = new C();
    this.master = ctx.createGain(); this.master.gain.value = this.muted ? 0 : this.volume; this.master.connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.connect(this.master);
    this.music = ctx.createGain(); this.music.gain.value = 0; this.music.connect(this.master);
    this.streamRadio = this.streamRadio && typeof ctx.createMediaElementSource === 'function';
    this.load();
  }
  async load() {
    if (!this.ctx) return;
    const jobs = [];
    ENGINE.forEach((e, i) => jobs.push(this.loadLoop('eng' + i, e.f)));
    jobs.push(this.loadLoop('squeal', LOOPS.squeal), this.loadLoop('siren', LOOPS.siren));
    for (const [k, p] of Object.entries(ONESHOTS)) jobs.push(this.loadOneShot(k, p));
    await Promise.all(jobs);
    // looping beds (small, permanent)
    this.eng = ENGINE.map((e, i) => this.loop('eng' + i, 0));
    this.squeal = this.loop('squeal', 0);
    this.siren = this.loop('siren', 0);
    this.ready = true;
    this.startAmbience(); // lazy: only the active zone, never blocks ready
  }
  decode(path) {
    if (!this.ctx || !path) return Promise.resolve(null);
    return fetch(assetUrl(path)).then((r) => r.arrayBuffer()).then((b) => this.ctx.decodeAudioData(b)).catch(() => null);
  }
  loadLoop(k, p) {
    return this.decode(p).then((b) => { if (b) this.buf[k] = b; });
  }
  touchOneShot(k) {
    const b = this.oneShots.get(k);
    if (!b) return null;
    this.oneShots.delete(k); this.oneShots.set(k, b); // refresh LRU position
    return b;
  }
  cacheOneShot(k, b) {
    this.oneShots.delete(k); this.oneShots.set(k, b);
    while (this.oneShots.size > this.limits.oneShotCache) {
      const oldest = this.oneShots.keys().next().value;
      this.oneShots.delete(oldest); // drop the reference; playing sources keep their own
    }
  }
  loadOneShot(k, p = ONESHOTS[k]) {
    const cached = this.touchOneShot(k);
    if (cached) return Promise.resolve(cached);
    if (!p) return Promise.resolve(null);
    if (this.oneShotPending.has(k)) return this.oneShotPending.get(k);
    const job = this.decode(p).then((b) => {
      this.oneShotPending.delete(k);
      if (b) this.cacheOneShot(k, b);
      return b;
    });
    this.oneShotPending.set(k, job);
    return job;
  }
  startOneShot(b, vol, rate) {
    const s = this.ctx.createBufferSource(); s.buffer = b;
    s.playbackRate.value = rate * (0.94 + Math.random() * 0.12);
    const g = this.ctx.createGain(); g.gain.value = vol;
    s.connect(g); g.connect(this.sfx); s.start();
    s.onended = () => { try { s.disconnect(); g.disconnect(); s.buffer = null; } catch { /* already gone */ } };
  }
  loop(k, vol) {
    if (!this.buf[k]) return null;
    const s = this.ctx.createBufferSource(); s.buffer = this.buf[k]; s.loop = true;
    const g = this.ctx.createGain(); g.gain.value = vol;
    s.connect(g); g.connect(this.sfx); s.start();
    return { s, g };
  }
  play(k, vol = 1, rate = 1) {
    if (!this.ctx) return;
    const b = this.touchOneShot(k) || this.buf[k];
    if (b) { this.startOneShot(b, vol, rate); return; }
    this.loadOneShot(k).then((buf) => { if (buf && this.ctx) this.startOneShot(buf, vol, rate); });
  }
  // --- radio: streamed by default, decoded only when MediaElement is unavailable ---
  setRadio(i) {
    if (!this.ctx) return;
    this.station = i % STATIONS.length;
    this.stopRadio();
    const st = STATIONS[this.station];
    if (!st.tracks.length) return { station: st.name, title: '', artist: '' };
    const track = st.tracks[Math.floor(Math.random() * st.tracks.length)];
    const my = this.station;
    if (this.streamRadio) this.streamTrack(track);
    else this.decodeTrack(track, my);
    return { station: st.name, title: track.title, artist: track.artist };
  }
  makeElement(file, loop) {
    const el = new Audio();
    el.crossOrigin = 'anonymous'; // Web Audio needs CORS or the node outputs silence
    el.preload = 'auto'; el.loop = loop; el.src = assetUrl(file);
    return el;
  }
  streamTrack(track) {
    const ctx = this.ctx;
    const el = this.makeElement(track.file, true);
    const node = ctx.createMediaElementSource(el);
    const g = ctx.createGain(); g.gain.value = 0;
    node.connect(g); g.connect(this.music);
    this.radioEntry = { el, node, g }; this.radioSrc = node; this.radioEl = el;
    g.gain.setTargetAtTime(1, ctx.currentTime, 0.35); // fade in over the old track's fade out
    el.addEventListener('loadedmetadata', () => {
      if (this.radioEl !== el || !el.duration) return;
      try { el.currentTime = Math.random() * Math.max(1, el.duration - 30); } catch { /* not seekable yet */ }
    }, { once: true });
    el.play().catch(() => { /* retried on the next unlock gesture */ });
  }
  decodeTrack(track, my) {
    // Fallback: one decoded track at a time, dropped when the station changes.
    this.decode(track.file).then((b) => {
      if (!b || my !== this.station || !this.ctx) return;
      const s = this.ctx.createBufferSource(); s.buffer = b; s.loop = true; s.connect(this.music);
      s.start(0, Math.random() * Math.max(1, b.duration - 30));
      this.radioSrc = s;
    });
  }
  stopRadio() {
    const e = this.radioEntry;
    this.radioEntry = null; this.radioEl = null;
    if (e) {
      try { e.g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08); } catch { /* no ctx */ }
      setTimeout(() => this.disposeRadio(e), 400);
    }
    const s = this.radioSrc;
    this.radioSrc = null;
    if (s && (!e || s !== e.node)) { try { s.stop(); s.disconnect(); s.buffer = null; } catch { /* already stopped */ } }
  }
  disposeRadio(e) {
    try { e.node.disconnect(); } catch { /* already gone */ }
    try { e.g.disconnect(); } catch { /* already gone */ }
    try { e.el.pause(); e.el.removeAttribute('src'); e.el.load(); } catch { /* already gone */ }
  }
  // --- ambience: active zone only ---
  /**
   * Selects the ambience zone. Only the active zone's loop stays decoded; leaving a zone releases
   * its buffer. Unknown zones fall back to the default city bed.
   * @param {string} zone
   */
  setZone(zone) {
    const next = AMBIENCE[zone] ? zone : DEFAULT_ZONE;
    if (next === this.zone && this.amb) return;
    this.zone = next;
    if (!this.ctx) return;
    this.stopAmbience();
    this.startAmbience();
  }
  startAmbience() {
    const def = AMBIENCE[this.zone];
    if (!def || !this.ctx) return;
    const zone = this.zone;
    if (this.limits.streamAmbience && this.streamRadio) {
      const el = this.makeElement(def.file, true);
      const node = this.ctx.createMediaElementSource(el);
      const g = this.ctx.createGain(); g.gain.value = def.vol;
      node.connect(g); g.connect(this.sfx);
      el.play().catch(() => { /* retried on the next unlock gesture */ });
      this.amb = { s: node, g, el, zone };
      this.trackAmbience(this.amb);
      return;
    }
    this.decode(def.file).then((b) => {
      if (!b || this.zone !== zone || !this.ctx || this.amb) return; // zone left while decoding: drop it
      this.ambBuf = b;
      const s = this.ctx.createBufferSource(); s.buffer = b; s.loop = true;
      const g = this.ctx.createGain(); g.gain.value = def.vol;
      s.connect(g); g.connect(this.sfx); s.start();
      this.amb = { s, g, buffer: b, zone };
      this.trackAmbience(this.amb);
    });
  }
  trackAmbience(entry) {
    this.ambLoops.add(entry);
    while (this.ambLoops.size > this.limits.ambienceLoops) {
      const oldest = this.ambLoops.values().next().value;
      this.ambLoops.delete(oldest);
      if (oldest !== entry) this.stopAmbience(oldest);
    }
  }
  stopAmbience(entry = this.amb) {
    if (!entry) return;
    this.ambLoops.delete(entry);
    try { if (entry.s.stop) entry.s.stop(); } catch { /* media node has no stop */ }
    try { entry.s.disconnect(); } catch { /* already gone */ }
    try { entry.g.disconnect(); } catch { /* already gone */ }
    if (entry.el) { try { entry.el.pause(); entry.el.removeAttribute('src'); entry.el.load(); } catch { /* already gone */ } }
    try { if (entry.s.buffer) entry.s.buffer = null; } catch { /* media node */ }
    entry.buffer = null;
    if (this.amb === entry) { this.amb = null; this.ambBuf = null; }
  }
  resumeStreams() {
    for (const el of [this.radioEl, this.amb && this.amb.el]) if (el && el.paused) el.play().catch(() => {});
  }
  setVolume(value) {
    this.volume = Math.max(0, Math.min(1, value));
    if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.03);
  }
  setMuted(muted) {
    this.muted = muted;
    this.setVolume(this.volume ?? 0.8);
  }
  // per frame
  update(dt, st) {
    if (!this.ready) return;
    if (st.zone && st.zone !== this.zone) this.setZone(st.zone);
    const t = this.ctx.currentTime;
    const set = (n, v) => n && n.g.gain.setTargetAtTime(v, t, 0.08);
    if (st.driving) {
      const rpm = 900 + Math.min(1, Math.abs(st.speed) / 40) * 4200 + st.throttle * 500;
      for (let i = 0; i < ENGINE.length; i++) {
        const e = ENGINE[i];
        const d = Math.abs(Math.log2(rpm / e.rpm));
        set(this.eng[i], Math.max(0, 1 - d) * 0.32);
        if (this.eng[i]) this.eng[i].s.playbackRate.setTargetAtTime(rpm / e.rpm, t, 0.05);
      }
      set(this.squeal, Math.min(0.5, Math.max(0, (st.slip - 0.25) * 1.3)) * (Math.abs(st.speed) > 5 ? 1 : 0));
    } else { for (const e of this.eng) set(e, 0); set(this.squeal, 0); }
    set(this.siren, st.heat > 0 ? Math.min(0.32, 0.12 + st.nearPursuer * 0.25) : 0);
    this.duck += ((st.dialogue ? 0.25 : 1) - this.duck) * Math.min(1, dt * 6);
    this.music.gain.setTargetAtTime(st.driving ? 0.38 * this.duck : 0, t, 0.3);
    set(this.amb, 0.2 * (st.driving ? 0.5 : 1) * this.duck);
    // footsteps on foot
    if (!st.driving && st.footSpeed > 0.5) {
      this.stepT -= dt * (st.footSpeed / 1.4) * 1.8;
      if (this.stepT <= 0) { this.stepT = 1; this.play('step' + Math.floor(Math.random() * 5), 0.25); }
    }
  }
}
