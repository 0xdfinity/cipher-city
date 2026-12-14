// Player verbs: on foot <-> driving (walk to the door, exit with clearance raycast), R reset to lane, C camera.
import * as THREE from 'three';
import { input } from '../core/input.js';
import { settings, keyLabel } from '../core/settings.js';
import { rayToi, G, groundY } from '../core/physics.js';
import { camRelative } from '../utils/math.js';

const _v = new THREE.Vector3();

export class PlayerControl {
  constructor(game) {
    this.g = game;
    this.car = null;
    this.entering = null; // { car, t, door }
    this.stuckT = 0;
  }

  nearestCar(maxD = 4.5) {
    let best = null, bd = maxD;
    for (const v of this.g.vehicles) {
      if (v.role === 'pursuer' || v.dead) continue;
      const d = this.carDist(v);
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  carDist(v) { const f = this.g.founder.cur; return Math.hypot(v.curP.x - f.x, v.curP.z - f.z) - v.tpl.size.z * 0.35; }

  // The interact candidate for a car door in reach, or null. The arbiter (systems/interact.js)
  // ranks it against mission verbs, vault crates and parked bikes and dispatches the winner.
  verb() {
    const car = this.nearestCar();
    if (!car) return null;
    return { kind: 'car', dist: this.carDist(car), prompt: `<b>${keyLabel(settings.actionCode('interact'))}</b> Get in`, car };
  }

  // Start walking to the driver's door; fixedUpdate finishes the move and calls enterCar.
  beginEnter(car) {
    this.entering = { car, t: 0 };
    car.mat.userData.uFadeOff.value = 1;
    this.g.events.emit('enterStart', car);
  }

  doorPoint(car, side = 1, out = new THREE.Vector3()) {
    // driver door: model +x side is the car's left
    out.set(side * (car.tpl.halfTrack + 0.75), 0, car.tpl.frontZ * 0.15).applyQuaternion(car.curQ).add(car.curP);
    return out;
  }

  // called every fixed step; returns movement override for the founder (or null)
  fixedUpdate(dt) {
    const g = this.g;
    if (this.entering) {
      const en = this.entering;
      en.t += dt;
      const door = this.doorPoint(en.car, 1, _v);
      const f = g.founder.cur;
      const dx = door.x - f.x, dz = door.z - f.z, d = Math.hypot(dx, dz);
      if (d < 0.6 || en.t > 0.85) { this.enterCar(en.car); this.entering = null; return null; }
      g.founder.yaw = Math.atan2(dx, dz); // face the door straight away: a direct walk, not a curve
      // walk toward the door in camera space
      return camRelative(dx, dz, g.rig.yaw);
    }
    if (g.ride && g.ride.approach) return g.ride.approachStep(dt); // walking up to a bike/scooter
    if (this.car) {
      const c = this.car.ctrl;
      c.throttle = settings.actionDown('forward') ? 1 : 0;
      c.brake = settings.actionDown('back') ? 1 : 0;
      c.steer = (settings.actionDown('left') ? 1 : 0) - (settings.actionDown('right') ? 1 : 0);
      c.drift = settings.actionDown('drift');
      // Shift boost, as the on-foot sprint: more engine force and a higher top speed while held (vehicle physics
      // only — the vehicle AI never sets it)
      c.boost = settings.actionDown('boost');
      // this drive so far, in game time (test-mode proof lines): top speed, Shift held on the throttle, time from
      // the first throttle to 15 and 20 m/s
      const tr = this.trip, v = this.car.speed;
      if (c.throttle && tr.t0 < 0) tr.t0 = tr.t;
      tr.t += dt; tr.vmax = Math.max(tr.vmax, v);
      if (c.boost && c.throttle) tr.boost += dt;
      if (tr.t0 >= 0 && tr.t15 < 0 && v >= 15) tr.t15 = tr.t - tr.t0;
      if (tr.t0 >= 0 && tr.t20 < 0 && v >= 20) tr.t20 = tr.t - tr.t0;
      // detect stuck/flipped for the R prompt
      const up = _v.set(0, 1, 0).applyQuaternion(this.car.curQ);
      const stuck = up.y < 0.5 || (c.throttle && Math.abs(this.car.speed) < 0.5);
      this.stuckT = stuck ? this.stuckT + dt : 0;
    }
    return null;
  }

  frame() {
    const g = this.g;
    if (g.founder.reacting) return; // knocked down: no verbs until back on their feet
    // On foot the arbiter already dispatched the winning verb (car door, bike, vault, mission).
    // The key only reaches here for the state verbs below, which nothing else competes for.
    if (g.verbPressed) {
      const ride = g.ride;
      if (this.car) this.exitCar();
      else if (ride && ride.item) { if (!ride.tryDock()) ride.dismount(); } // an empty dock in reach takes it first
    }
    if (settings.actionHit('reset') && this.car) this.resetCar();
    if (input.hit('KeyZ') || input.hit('CapsLock')) g.founder.walkMode = !g.founder.walkMode;
    if (settings.actionHit('camera') && this.car) g.rig.driveCam = (g.rig.driveCam + 1) % 2;
  }

  enterCar(car) {
    const g = this.g;
    if (car.role === 'traffic') car.role = 'player';
    car.ai = null;
    car.net = g.net; car.playerDriven = true;
    this.car = car;
    this.trip = { t: 0, t0: -1, vmax: 0, boost: 0, t15: -1, t20: -1 };
    car.mat.userData.uFadeOff.value = 1;
    g.founder.setEnabled(false);
    g.mode = 'drive';
    g.rig.yaw = car.heading();
    g.events.emit('enterCar', car);
  }

  exitCar() {
    const g = this.g, car = this.car;
    if (!car) return;
    const c = car.curP;
    for (const side of [1, -1]) {
      const p = this.doorPoint(car, side, new THREE.Vector3());
      const dx = p.x - c.x, dz = p.z - c.z, d = Math.hypot(dx, dz);
      const toi = rayToi(c.x, c.y + 1.0, c.z, dx / d, 0, dz / d, d + 0.4, G.STATIC | G.CAR, car.collider);
      if (toi >= 0) continue;
      const gy = groundY(p.x, p.z, c.y + 3, 6);
      if (gy === null) continue;
      car.ctrl.throttle = 0; car.ctrl.brake = 0; car.ctrl.steer = 0; car.ctrl.drift = false; car.ctrl.boost = false;
      g.founder.setEnabled(true);
      g.founder.teleport(p.x, gy, p.z, car.heading());
      car.mat.userData.uFadeOff.value = 0; car.playerDriven = false;
      this.car = null;
      g.mode = 'foot';
      g.events.emit('exitCar', car);
      return true;
    }
    g.events.emit('toast', 'No room to get out');
    return false;
  }

  resetCar() {
    const car = this.car, net = this.g.net;
    const n = net.nearestEdge(car.curP.x, car.curP.z, 120);
    if (!n) return;
    const h = car.heading();
    const fx = Math.sin(h), fz = Math.cos(h);
    let dir = fx * n.dx + fz * n.dz >= 0 ? 1 : -1;
    if (n.e.oneway) dir = 1;
    const s = dir > 0 ? n.s : n.e.len - n.s;
    const p = net.lanePose(n.e, dir, net.lanesFor(n.e, dir) - 1, s, {});
    car.teleport(p.x, p.z, Math.atan2(p.fx, p.fz));
    this.stuckT = 0;
    this.g.events.emit('reset', car);
  }
}

