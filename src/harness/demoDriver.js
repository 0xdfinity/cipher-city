// Demo autopilot: plays the opening exactly the way a person does - it turns the camera,
// holds the move keys, taps the interact key, clicks the code pad - and records the canvas
// to a video file. No teleporting, no state jumps: every step goes through the same input
// and UI paths a human uses. Enabled with ?demo=1 (see boot/game.js).
//
// The recording is posted to a local upload endpoint (a driven browser has no reliable
// download folder); see .opencode/runs/gt-gpu-feasibility/upload-server.mjs.
import { input } from '../core/input.js';
import { quality } from '../core/quality.js';

const UPLOAD = 'http://127.0.0.1:8787';
const RECORD_MS = 62000;
const TAP_GAP = 700;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Install the autopilot on a booted game and record one run.
 * @param {any} game boot game context
 */
export function installDemoDriver(game) {
  const rig = game.rig;
  const founder = game.founder;
  const missions = game.missions;

  const step = () => missions.state?.step ?? missions.step;
  const padVisible = (re) => re.test(document.body.innerText);
  const clickPad = async (keys) => {
    for (const k of keys) {
      const re = k === 'CRACK' || k === 'SEAL' ? new RegExp(k, 'i') : new RegExp(`^${k}$`);
      const b = [...document.querySelectorAll('button')].find((x) => re.test(x.textContent.trim()) && !x.disabled && x.offsetParent !== null);
      b?.click();
      await sleep(140);
    }
  };
  async function until(fn, timeout = 45000) {
    const t0 = performance.now();
    while (!fn()) {
      if (performance.now() - t0 > timeout) throw new Error('[demo] timed out waiting');
      await sleep(100);
    }
  }
  async function tapKey(code = 'KeyF') {
    input.press(code);
    await sleep(80);
    input.release(code);
    await sleep(TAP_GAP);
  }

  /** Keep tapping the interact key until `done()` (a human presses F again), dismounting a bike if one won. */
  async function tapUntil(done, tries = 12) {
    for (let i = 0; i < tries && !done(); i++) {
      if (game.ride?.item) { await tapKey(); continue; } // hopped on a bike by mistake: hop off
      await tapKey();
    }
    await until(done);
  }

  /**
   * Walk to a world point: the camera turns toward it (like a player steering with the
   * mouse) while forward + sprint stay held. A brief sidestep when stuck on a kerb or wall.
   */
  function walkTo(target, stopAt = 3) {
    return new Promise((resolve) => {
      let last = { x: founder.cur.x, z: founder.cur.z };
      let stuckMs = 0;
      let sideUntil = 0;
      const tick = () => {
        const f = founder.cur;
        const dx = target.x - f.x;
        const dz = target.z - f.z;
        const d = Math.hypot(dx, dz);
        if (d <= stopAt) {
          input.setMove(0, 0);
          input.release('ShiftLeft');
          resolve();
          return;
        }
        rig.yaw = Math.atan2(dx, dz);
        const now = performance.now();
        if (now < sideUntil) input.setMove(1, 0.3);
        else input.setMove(0, 1);
        if (!input.keys.has('ShiftLeft')) input.press('ShiftLeft');
        if (Math.hypot(f.x - last.x, f.z - last.z) < 0.05) stuckMs += 16;
        else stuckMs = 0;
        last = { x: f.x, z: f.z };
        if (stuckMs > 800) { sideUntil = now + 450; stuckMs = 0; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  let recorder = null;
  let chunks = [];
  let startedAt = 0;

  function startRecording() {
    const canvas = game.renderer.domElement;
    const stream = canvas.captureStream(30);
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      const blob = new Blob(chunks, { type: 'video/webm' });
      try {
        await fetch(`${UPLOAD}/upload`, { method: 'POST', headers: { 'Content-Type': 'video/webm' }, body: blob });
        console.info('[demo] recording uploaded', blob.size, 'bytes');
      } catch (err) {
        console.warn('[demo] upload failed', err);
      }
      document.title = 'Cipher City - demo done';
    };
    recorder.start(1000);
    startedAt = performance.now();
    console.info('[demo] recording started');
  }

  async function play() {
    // A driven tab never holds pointer lock, so the pause menu keeps re-opening and would
    // freeze the sim mid-recording. Keep it closed: a recording aid, not gameplay.
    setInterval(() => { if (game.pause?.paused) game.pause.set(false); }, 250);

    // Recording aid: skip the establishing shot. At software-render frame rates it would take
    // minutes of wall time (the loop caps dt), and the video is about the play loop.
    game.intro?.finish?.();
    await sleep(300);
    // Recording aid: full quality so the captured canvas is crisp, not half-resolution.
    quality.set('high');
    await sleep(400);
    startRecording();

    // 1. Walk to VC RAND and talk.
    await walkTo(missions.npcs.vc.pos, 3);
    await tapUntil(() => missions.dialog || step() !== 'talkVC');
    while (missions.dialog) await tapKey();

    // 2. Steal the GPU.
    await walkTo(missions.target, 1.6);
    await tapUntil(() => step() === 'lootVC', 8);

    // 3. Crack VC RAND's vault with the hinted code.
    await walkTo(missions.target, 1.8);
    await tapUntil(() => padVisible(/CRACK THE VAULT/i), 10);
    await clickPad(['0', '4', '2', 'CRACK']);
    await until(() => game.carry?.carrying || padVisible(/CRACKED/i), 60000);
    await sleep(1600); // let the CRACKED stamp land on camera

    // 4. Seal a vault of your own and stash the loot.
    await tapKey('KeyH');
    await until(() => padVisible(/SEAL YOUR VAULT/i));
    await clickPad(['9', '9', '9', 'SEAL']);
    await until(() => !padVisible(/SEAL/i), 15000);
    const own = game.vaults?.crates?.find((c) => c.kind === 'own');
    if (own) {
      await walkTo(own, 2.2);
      await tapKey();
      await sleep(1500);
    }

    // 5. Hold the last shot until the recording budget is spent.
    await sleep(Math.max(0, RECORD_MS - (performance.now() - startedAt)));
    if (recorder.state === 'recording') recorder.stop();
  }

  play()
    .catch((err) => console.warn('[demo] driver stopped', err))
    .finally(() => {
      // Always finalize the recording, even when a step failed: a partial take still uploads.
      if (recorder && recorder.state === 'recording') recorder.stop();
    });
  console.info('[demo] driver installed');
}
