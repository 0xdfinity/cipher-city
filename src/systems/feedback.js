// Game feel glue: every key verb gets sound + visual feedback within 100 ms; HUD/minimap refresh;
// crash detection (speed loss), drift squeal/smoke, ram collisions, capture hitstop.
import * as THREE from 'three';
import { phys } from '../core/physics.js';
import { Guide } from './guide.js';
import { Chatter } from './chatter.js';
import { Stunts } from './stunts.js';

// '0.4 mi' (or feet under a tenth of a mile)
const dist = (m) => (m < 161 ? `${Math.round(m * 3.28084)} ft` : `${(m / 1609.34).toFixed(1)} mi`);
const pct = (f) => (f < 0.1 ? (f * 100).toFixed(1) : Math.floor(f * 100)) + '%';
const tripLine = (G) => `On foot ${dist(G.footM)} · Driven ${dist(G.driveM)} · ${pct(G.explored())} explored`;

export function wireFeedback(game) {
  const { hud, audio, fx, events } = game;
  const M = game.missions;
  const lastVel = new Map();
  game.chatter = new Chatter(game); // speech bubbles: bumps/cars always talk; storefront pairs chat each other
  const byCollider = () => { const m = new Map(); for (const v of game.vehicles) m.set(v.collider.handle, v); return m; };

  events.on('toast', (a, b) => hud.toast(a, b || ''));
  events.on('grab', () => { audio.play('chime', 0.8); audio.play('pop', 0.7); fx.gpuPop(new THREE.Vector3(game.founder.cur.x, game.founder.cur.y + 1.2, game.founder.cur.z)); game.rig.shake(0.06, 0.15); });
  events.on('cash', (n, why) => { audio.play('cash', 0.8); fx.cash(new THREE.Vector3(game.founder.cur.x, game.founder.cur.y + 1.5, game.founder.cur.z)); hud.toast('+$' + n.toLocaleString('en-US'), why); });
  events.on('stage', (name) => { setTimeout(() => hud.toast(name === 'IPO' ? 'YOU RANG THE BELL' : 'STAGE: ' + name, name === 'IPO' ? 'Cipher City — IPO complete' : 'Your startup levelled up', 3.5), 2700); });
  events.on('talkBlip', () => audio.play('blip', 0.4));
  // founder landing a jump or a mantle (v: fall speed, m/s): a footstep thud and a small camera settle, both scaled
  events.on('founderLand', (v) => {
    const k = Math.min(1, v / 5);
    audio.play('step' + Math.floor(Math.random() * 5), 0.3 + 0.5 * k, 0.85);
    game.rig.shake(0.02 + 0.05 * k, 0.12 + 0.1 * k);
  });
  events.on('enterCar', () => { audio.play('start', 0.5); if (audio.ctx && !audio.radioSrc && audio.station !== 4) { const track = audio.setRadio(audio.station); if (track) hud.radio(track); } });
  events.on('exitCar', () => audio.play('blip', 0.3));
  events.on('reset', () => { audio.play('blip', 0.5); hud.toast('BACK ON THE ROAD', ''); });
  events.on('ram', (n) => { audio.play('metal', 0.9); game.rig.shake(0.25, 0.3); hud.toast(`HIT ${n}/3`, n < 3 ? 'Again!' : ''); });
  events.on('alarm', () => audio.play('alarm', 0.6));
  events.on('heatLost', () => { hud.toast('HEAT LOST', 'They gave up the chase'); audio.play('chime', 0.6, 1.2); });
  events.on('captured', () => { game.hitstop = 0.18; audio.play('err', 0.8); game.rig.shake(0.3, 0.3); M.onCaptured(); });
  events.on('ipo', () => { for (let i = 0; i < 4; i++) setTimeout(() => fx.cash(new THREE.Vector3(game.founder.cur.x, game.founder.cur.y + 2, game.founder.cur.z)), i * 250); });

  // knocking street furniture over: clang + sparks + a speed toll proportional to the prop's heft
  const HEFT = { lamp: 0.16, signal: 0.16, tree: 0.18, palm: 0.18, hydrant: 0.2, cart: 0.12, bench: 0.08 };
  const onKnock = (v, it, sp) => {
    const toll = HEFT[it.kind] ?? 0.04;
    const lv = v.body.linvel();
    v.body.applyImpulse({ x: -lv.x * v.mass * toll, y: 0, z: -lv.z * v.mass * toll }, true);
    if (v === game.player.car) {
      audio.play(toll > 0.1 ? 'metal' : 'crash', Math.min(1, 0.35 + sp * 0.03));
      game.rig.shake(Math.min(0.25, 0.05 + toll), 0.25);
    }
    fx.sparks(new THREE.Vector3(it.x, it.y + 0.6, it.z), toll > 0.1 ? 22 : 10);
  };
  // hitting a person: they go flying (Peds.hitCheck); the car barely notices (3 % speed), the player's car gets a thud.
  // A run-over also kicks up tarmac dust where the body went under (the scrape itself dusts in Peds.render).
  game.pedHits = 0;
  game.guide = new Guide(game);
  // drift + hangtime readouts; only the car the player drives counts (bikes and scooters are rides, not cars)
  game.stunts = new Stunts();
  let chimed = 0;
  const onPedHit = (v, ped, sp, kind) => {
    game.pedHits++;
    const lv = v.body.linvel();
    if (!v.isTram) v.body.applyImpulse({ x: -lv.x * v.mass * 0.03, y: 0, z: -lv.z * v.mass * 0.03 }, true);
    if (v === game.player.car) { audio.play('crash', Math.min(0.8, 0.3 + sp * 0.02)); game.rig.shake(0.08, 0.2); }
    if (kind === 'runover') {
      const q = ped.cur || ped.pos;
      for (let i = 0; i < 3; i++) fx.smoke(new THREE.Vector3(q.x + (Math.random() - 0.5), q.y + 0.15, q.z + (Math.random() - 0.5)));
    }
  };
  game.feedback = {
    // fixed step: crash detection + collisions
    step() {
      game.props.knockCheck(game.vehicles, onKnock);
      // mission characters, and the founder on foot (not mid-dialogue or climbing into a car), are struck the same way
      const struck = Object.values(game.missions.npcs).filter((n) => n.group.visible);
      if (!game.player.car && !game.player.entering && game.mode === 'foot') struck.push(game.founder);
      // the cable car strikes people like a car does: with no entry here it was only a solid box, and the founder's
      // character controller slid along its bumper as it pushed into them (carried down the street on ice)
      game.peds.hitCheck(game.tram ? [...game.vehicles, game.tram] : game.vehicles, onPedHit, phys.step, struck);
      const map = byCollider();
      phys.events.drainCollisionEvents((h1, h2, started) => {
        if (!started) return;
        const a = map.get(h1), b = map.get(h2);
        if (a && b) {
          const va = a.body.linvel(), vb = b.body.linvel();
          const rel = Math.hypot(va.x - vb.x, va.z - vb.z);
          M.onCollision(a, b, rel);
        }
      });
      const car = game.player.car;
      game.stunts.step(phys.step, car);
      if (car) {
        const v = car.body.linvel();
        const sp = Math.hypot(v.x, v.z);
        const prev = lastVel.get(car) ?? sp;
        const drop = prev - sp;
        if (drop > 3.2 && prev > 5) {
          const amp = Math.min(0.45, drop * 0.03);
          game.rig.shake(amp, 0.3);
          audio.play(drop > 9 ? 'bigcrash' : 'crash', Math.min(1, 0.3 + drop * 0.06));
          const p = car.curP, h = car.heading();
          fx.sparks(new THREE.Vector3(p.x + Math.sin(h) * 2.2, p.y + 0.6, p.z + Math.cos(h) * 2.2), 18 + Math.round(drop * 2));
        }
        lastVel.set(car, sp);
      }
    },
    frame(dt) {
      const car = game.player.car, f = game.founder;
      // The only prompt written here: the get-in prompt belongs to the interact arbiter
      // (systems/interact.js), which ranks it against mission verbs, vaults and bikes.
      if (car && game.player.stuckT > 1.2) hud.prompt('<b>R</b> Back onto the road');
      // drift feedback
      if (car && car.ctrl.drift && Math.abs(car.speed) > 6 && car.slip > 0.2) {
        const p = car.curP, h = car.heading();
        fx.smoke(new THREE.Vector3(p.x - Math.sin(h) * 1.8, p.y + 0.3, p.z - Math.cos(h) * 1.8));
      }
      const speed = car ? Math.abs(car.speed) : game.ride.item ? Math.abs(game.ride.speed) : null;
      hud.speedo(speed === null ? null : speed * 2.237);
      const targetFrom = car ? car.curP : f.cur;
      const targetDistance = M.target ? dist(Math.hypot(M.target.x - targetFrom.x, M.target.z - targetFrom.z)) : '';
      hud.objective(M.stageName(), M.objText, M.objSub, targetDistance);
      hud.stats(M.cash, M.gpus, game.heat.heat, game.heat.anySeen);
      hud.gauge(game.heat.gauge);
      {
        const H = game.heat, states = H.pursuers.map((v) => v.chase.state);
        let t = '', c = '#FFF4E0';
        if (H.heat > 0) {
          if (H.anySeen) { t = 'SPOTTED'; c = '#FF5A5F'; }
          else if (H.droneSees) { t = 'DRONE OVERHEAD'; c = '#F2C14E'; }
          else if (states.includes('LAST_KNOWN_POSITION')) { t = 'LOST YOU · CHECKING LAST SEEN'; c = '#F2C14E'; }
          else if (states.includes('SEARCH')) { t = 'SEARCHING THE AREA'; c = '#F2C14E'; }
          else t = 'RESPONDING';
          if (!H.anySeen && H.unseenT > 2) { t += ' · HEAT DRAINING'; c = '#3EE6FF'; }
        }
        hud.pursuit(t, c);
      }
      hud.update(dt);
      game.chatter.update(dt);
      // off-screen objective arrow
      const t = M.target;
      hud.arrow(0, game.camera, t ? { x: t.x, y: (t.y ?? f.cur.y) + 1.5, z: t.z } : null);
      // wayfinding: route + street chevrons, heading/street, trip meter, drift feet
      const G = game.guide;
      G.update(dt);
      hud.nav(G.heading, G.street, tripLine(G));
      const S = game.stunts;
      S.frame(dt, G.drift.on ? G.drift.ft : null);
      hud.stuntReadout('hang', S.hang.view());
      hud.stuntReadout('drift', S.drift.view());
      // a quiet confirmation chime when a result beats the session best (not on every landing)
      const records = S.hang.records + S.drift.records;
      if (records > chimed) { chimed = records; audio.play('chime', 0.35, 1.3); }
      // minimap
      const icons = [];
      icons.route = G.path;
      if (t) icons.push({ x: t.x, z: t.z, color: '#B6F03C', shape: 'diamond', size: 9 });
      for (const v of game.heat.pursuers) icons.push({ x: v.curP.x, z: v.curP.z, color: v.seen ? '#FF5A5F' : '#C98A8C', size: 7 });
      if (game.parkedCar && !car) icons.push({ x: game.parkedCar.curP.x, z: game.parkedCar.curP.z, color: '#9B6BFF', size: 6 });
      icons.push({ x: M.hq.x, z: M.hq.z, color: '#FFF4E0', shape: 'diamond', size: 6 });
      const fpos = car ? car.curP : f.cur;
      const heading = car ? car.heading() : f.yaw;
      icons.playerRel = -(heading - game.rig.yaw);
      game.minimap.draw(fpos.x, fpos.z, game.rig.yaw, icons);
      // audio
      let near = 0;
      for (const v of game.heat.pursuers) near = Math.max(near, 1 - Math.min(1, Math.hypot(v.curP.x - fpos.x, v.curP.z - fpos.z) / 120));
      audio.update(dt, { driving: !!car, speed: car ? car.speed : 0, throttle: car ? car.ctrl.throttle : 0, slip: car ? car.slip : 0, heat: game.heat.heat, nearPursuer: near, dialogue: !!M.dialog, footSpeed: car ? 0 : f.speed });
    },
  };
}
