// Synthesized SFX for the vault loop: one lazy WebAudio graph, no asset files, no samples.
//
// Consumes: vaultCracked | vaultPenalty | alarm | heatLost | vaultPadDigit
// Exposes:  game.vaultAudio = { unlock(), play(name), muted }
//
// Volume: every voice runs through one master gain of 0.25 into the shared AudioContext
// destination (or this module's own context when the game audio has not unlocked yet). Voice
// peaks are 0.05-0.16 relative to that master, so the vault palette stays under the game mix.
// The mute flag is persisted in localStorage under 'ciphercity.audio.muted'.

/** localStorage key for the persisted mute toggle. */
const MUTE_KEY = 'ciphercity.audio.muted';
/** Master gain: the whole vault palette sits at a quarter of full scale. */
const MASTER_GAIN = 0.25;
/** Seconds the wanted siren runs before it stops itself. */
const ALARM_SECONDS = 2;

/**
 * Read the persisted mute flag.
 * @returns {boolean} true when the player muted the vault SFX
 */
function readMuted() {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(MUTE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false; // storage denied: fall back to unmuted for this session
  }
}

/**
 * Persist the mute flag (best effort; a denied storage keeps the in-memory toggle working).
 * @param {boolean} muted
 */
function writeMuted(muted) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    /* storage denied: the toggle still works until reload */
  }
}

/**
 * Install the vault sound palette and wire it to the game event bus.
 *
 * The AudioContext is created (or the game audio's context adopted) on the first keydown or
 * pointerdown, mirroring src/systems/audio.js's unlock convention, because browsers only allow
 * audio after a user gesture. Re-installing returns the existing handle.
 *
 * @param {any} game the boot game context (needs events; audio.ctx is reused when present)
 * @returns {{ unlock: () => void, play: (name: string) => boolean, muted: boolean }}
 */
export function installVaultAudio(game) {
  if (game?.vaultAudio) return game.vaultAudio;

  /** @type {AudioContext | null} */
  let ctx = null;
  /** @type {GainNode | null} */
  let master = null;
  let muted = readMuted();
  let unlocked = false;
  /** @type {Array<[string, () => void]>} */
  const gestures = [];

  /**
   * The context to synthesize on: the game audio's once it exists, otherwise this module's own.
   * @returns {AudioContext | null}
   */
  function acquireCtx() {
    if (ctx && ctx.state !== 'closed') return ctx;
    const shared = game?.audio?.ctx;
    if (shared && shared.state !== 'closed') {
      ctx = shared;
      return ctx;
    }
    const Ctor = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
    if (!Ctor) return null;
    ctx = new Ctor();
    return ctx;
  }

  /** Create/resume the context on a user gesture and drop the unlock listeners afterwards. */
  function unlock() {
    const c = acquireCtx();
    if (!c) return;
    if (c.state === 'suspended') c.resume();
    if (!master) {
      master = c.createGain();
      master.gain.value = MASTER_GAIN;
      master.connect(c.destination);
    }
    if (unlocked) return;
    unlocked = true;
    if (typeof window !== 'undefined') for (const [type, fn] of gestures) window.removeEventListener(type, fn);
    gestures.length = 0;
  }

  if (typeof window !== 'undefined') {
    for (const type of ['keydown', 'pointerdown']) {
      const fn = () => unlock();
      window.addEventListener(type, fn, { passive: true });
      gestures.push([type, fn]);
    }
  }

  /**
   * Schedule one oscillator voice with an attack/decay envelope.
   * @param {object} o voice options
   * @param {OscillatorType} [o.type] waveform
   * @param {number} o.from starting frequency in Hz
   * @param {number} [o.to] ending frequency in Hz (defaults to from: steady pitch)
   * @param {number} [o.at] delay in seconds from now
   * @param {number} [o.dur] total envelope length in seconds
   * @param {number} [o.peak] envelope peak, relative to the master gain
   * @param {number} [o.attack] attack time in seconds
   * @param {number} [o.filter] lowpass cutoff in Hz (0 = no filter)
   */
  function tone({ type = 'sine', from, to = from, at = 0, dur = 0.15, peak = 0.15, attack = 0.008, filter = 0 }) {
    if (!ctx || !master) return;
    const t0 = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(1, from), t0);
    if (to !== from) osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), t0 + dur);
    const gain = ctx.createGain();
    const g = gain.gain;
    // exponential ramps cannot reach zero; 0.0001 is inaudible at these peaks
    g.setValueAtTime(0.0001, t0);
    g.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + attack);
    g.exponentialRampToValueAtTime(0.0001, t0 + dur);
    let out = osc;
    if (filter) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = filter;
      osc.connect(f);
      out = f;
    }
    out.connect(gain);
    gain.connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  /** @type {{ osc: OscillatorNode, lfo: OscillatorNode, gain: GainNode } | null} */
  let alarm = null;
  let alarmTimer = 0;

  /** Fade out and release the siren nodes. */
  function stopAlarm() {
    if (!alarm) return;
    clearTimeout(alarmTimer);
    const a = alarm;
    alarm = null;
    if (!ctx) return;
    const t = ctx.currentTime;
    a.gain.gain.cancelScheduledValues(t);
    a.gain.gain.setValueAtTime(Math.max(0.0001, a.gain.gain.value), t);
    a.gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    a.osc.stop(t + 0.14);
    a.lfo.stop(t + 0.14);
  }

  /** Start the two-tone siren; a repeat alarm keeps it running and restarts the 2 s window. */
  function startAlarm() {
    if (muted || !ctx || !master) return;
    if (alarm) {
      clearTimeout(alarmTimer);
      alarmTimer = setTimeout(stopAlarm, ALARM_SECONDS * 1000);
      return;
    }
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 720;
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 1.6;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 190;
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1800;
    filter.Q.value = 3;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.12, t + 0.05);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    osc.start(t);
    lfo.start(t);
    alarm = { osc, lfo, gain };
    alarmTimer = setTimeout(stopAlarm, ALARM_SECONDS * 1000);
  }

  /** One-shot voices; each stays under 300 ms (the alarm is the noted exception). */
  const VOICES = {
    // soft tick per code digit
    pad: () => tone({ type: 'sine', from: 1240, to: 900, dur: 0.06, peak: 0.05 }),
    // hide success: two-note rising confirmation
    seal: () => {
      tone({ type: 'triangle', from: 523.25, dur: 0.11, peak: 0.16 });
      tone({ type: 'triangle', from: 783.99, at: 0.1, dur: 0.18, peak: 0.16 });
    },
    // vault cracked: bright four-note arpeggio
    cracked: () => {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
        tone({ type: 'triangle', from: f, at: i * 0.045, dur: 0.14, peak: 0.13, filter: 4200 }),
      );
    },
    // wrong-guess penalty: descending alarm stab
    penalty: () => {
      tone({ type: 'sawtooth', from: 440, to: 110, dur: 0.28, peak: 0.16, filter: 1400 });
      tone({ type: 'square', from: 220, to: 55, dur: 0.28, peak: 0.07, filter: 900 });
    },
    // coin shimmer for a loot reveal
    loot: () => {
      [2093, 2637, 3136].forEach((f, i) => tone({ type: 'sine', from: f, at: i * 0.045, dur: 0.1, peak: 0.05 }));
    },
  };

  /**
   * Play a named voice.
   * @param {string} name pad | seal | cracked | penalty | alarm | loot
   * @returns {boolean} true when a voice actually started
   */
  function play(name) {
    if (muted || !ctx || !master) return false;
    if (ctx.state === 'suspended') ctx.resume();
    if (name === 'alarm') {
      startAlarm();
      return true;
    }
    const voice = VOICES[name];
    if (!voice) return false;
    voice();
    return true;
  }

  /** @type {{ unlock: () => void, play: (name: string) => boolean }} */
  const handle = { unlock, play };
  Object.defineProperty(handle, 'muted', {
    enumerable: true,
    get: () => muted,
    set: (value) => {
      muted = !!value;
      writeMuted(muted);
      if (muted) stopAlarm();
    },
  });

  const events = game?.events;
  if (events && typeof events.on === 'function') {
    events.on('vaultCracked', () => play('cracked'));
    events.on('vaultPenalty', () => play('penalty'));
    events.on('alarm', () => play('alarm'));
    events.on('heatLost', () => stopAlarm());
    events.on('vaultPadDigit', () => play('pad'));
  } else {
    console.warn(
      `[vaultAudio] event bus mismatch: expected game.events.on (found ${events ? typeof events.on : 'no game.events'}); SFX stay callable via play()`,
    );
  }

  if (game) game.vaultAudio = handle;
  return handle;
}
