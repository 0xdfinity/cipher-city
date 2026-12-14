// Test-only chase driver (?test=1, keys J / K / L after the key-2 chase setup). A repeatable getaway for measuring
// pursuit: it drives the player's car through the 2nd/Folsom junction (J left onto Folsom, K right onto Folsom, L straight
// on along 2nd) by pressing W/A/S/D through input.sim — the same digital keys a player has, in game time, so a loaded
// machine (slow frames) doesn't change where the turn happens the way wall-clock --hold scripts did. Its line is the
// lane path of that route (RoadNet.routeLegs, smoothed), its speed what the bends allow. It records key-9 telemetry for
// `secs` of game time and flushes it. H / U are J / K watched from a fixed camera above the junction (render only), to
// see the cruisers' line through it. Nothing here touches tuning, pursuers or game state beyond the keys.
import { input } from '../core/input.js';
import { angDiff, clamp } from '../utils/math.js';
import { routePath } from '../systems/routepath.js';

// a point on the street each route ends on (2nd/Folsom is at 198, 103)
const GOALS = { left: { x: 270, z: 35 }, right: { x: 140, z: 160 }, straight: { x: 250, z: 155 } };
const KEYS = ['KeyW', 'KeyS', 'KeyA', 'KeyD'];
// above the east corner of 2nd/Folsom, looking down at the junction box and the 2nd St approach
const WATCH = { pos: [222, 30, 122], look: [192, 0, 96] };

export class ChaseBot {
  constructor(game) { this.g = game; this.on = false; }

  start(turn, secs = 13, watch = false) {
    this.watch = watch;
    const g = this.g, car = g.player.car, net = g.net;
    if (!car) return;
    const goal = GOALS[turn], h = car.heading();
    const r = net.routeLegs(car.curP.x, car.curP.z, Math.sin(h), Math.cos(h), goal.x, goal.z, null, 60);
    if (!r) return;
    // the inner lane of the travel direction (centre of a one-way): the lane a driver turns from
    this.path = routePath(net, r.legs, (e, dir) => (e.oneway ? 0 : net.laneOffset(e, dir, 0)), 7);
    this.ps = 0; this.acc = 0; this.t = 0; this.secs = secs; this.on = true; this.turn = turn;
    if (g.telemetry && !g.telemetry.on) g.telemetry.toggle();
    console.error(`CHASEBOT ${turn} route ${r.key} path ${this.path.len.toFixed(0)} m`);
  }

  watchCam(cam) {
    if (!this.watch) return;
    const p = this.g.player.car ? this.g.player.car.curP : { y: 0 };
    cam.position.set(WATCH.pos[0], p.y + WATCH.pos[1], WATCH.pos[2]);
    cam.lookAt(WATCH.look[0], p.y + WATCH.look[1], WATCH.look[2]);
    cam.updateMatrixWorld();
  }

  stop() {
    this.on = false;
    for (const k of KEYS) input.sim.delete(k);
    if (this.g.telemetry && this.g.telemetry.on) this.g.telemetry.toggle();
  }

  update(dt) {
    if (!this.on) return;
    const car = this.g.player.car;
    this.t += dt;
    if (!car || this.t > this.secs) { this.stop(); return; }
    const p = car.curP, path = this.path, sp = car.speed;
    this.ps = path.project(p.x, p.z, this.ps).s;
    const q = path.at(this.ps + 4 + Math.abs(sp) * 0.4);
    const err = angDiff(car.heading(), Math.atan2(q.x - p.x, q.z - p.z));
    // steering keys by sigma-delta: pressed for the share of frames the wanted steer asks for
    this.acc += clamp(err * 2, -1, 1);
    input.sim.delete('KeyA'); input.sim.delete('KeyD');
    if (this.acc >= 0.5) { input.sim.add('KeyA'); this.acc -= 1; } else if (this.acc <= -0.5) { input.sim.add('KeyD'); this.acc += 1; }
    // stop at the end of its route (the next junction): past it the line is no longer a lane
    const tgt = path.len - this.ps < 6 ? 0 : Math.min(path.speedLimit(this.ps, 7, 6, 50, 22), Math.sqrt(2 * 6 * Math.max(0, path.len - this.ps - 6)));
    input.sim.delete('KeyW'); input.sim.delete('KeyS');
    if (sp < tgt - 0.3) input.sim.add('KeyW'); else if (sp > tgt + 1 && sp > 2) input.sim.add('KeyS');
  }
}
