// Loose street furniture: trash cans, news boxes and cones are light. Anyone who walks, runs or drives into one
// moves it: a walker shoves it a little (it wobbles and slides), a runner, a car or a shove against the kerb tips it
// over and it skids to rest on its side, and a can already down gets kicked along by whoever walks through it.
// Arcade, not rigid bodies: one small state per prop (slide velocity, hop, tilt angle + rate, spin), integrated in
// the fixed step, and drawn by rewriting that prop's own slot in the shared InstancedMesh (no new draw calls).
// Heavy furniture (lamps, hydrants, meters, planters, shelters, benches, racks) is not in here: on foot it is solid.
//
// Colliders: an upright light prop keeps its PROP box (people walk round it) and the box travels with it when it is
// shoved; once it tips the box is removed, so a fallen can is never an invisible wall. Every move is checked against
// the carriageway (net.rowClearance) and buildings: a knocked prop stops at the kerb, never out in the lanes.
import * as THREE from 'three';
import { CURB } from './roadnet.js';

export const LIGHT = new Set(['trash', 'newsA', 'newsB', 'newsC', 'cone']);
// footprint radius (contact), lying lift (half thickness on its side), resting tilt once down, speed that tips it
const SPEC = {
  trash: { r: 0.27, lift: 0.26, lie: Math.PI / 2, tip: 2.4 },
  newsA: { r: 0.27, lift: 0.23, lie: Math.PI / 2, tip: 2.7 },
  newsB: { r: 0.27, lift: 0.23, lie: Math.PI / 2, tip: 2.7 },
  newsC: { r: 0.27, lift: 0.23, lie: Math.PI / 2, tip: 2.7 },
  cone: { r: 0.18, lift: 0.12, lie: 1.3, tip: 0.9 },
};
const PERSON_R = 0.3;
const GAP = 0.14; // contact fires this far before the capsules would touch, so the push lands while the walker still walks
const KERB_PAD = 0.25; // a knocked prop's centre stays this far behind the carriageway edge (on the kerb at most)
const UP = new THREE.Vector3(0, 1, 0);
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _ax = new THREE.Vector3();

export function makeLooseProps({ net, groundY, phys, grid, place }) {
  const active = new Set();
  const stats = { nudge: 0, tip: 0, kick: 0, car: 0, kerbStops: 0, byPed: 0, byFounder: 0, log: [] };
  const note = (who, it, u, down) => { if (who !== 'ped' && stats.log.length < 8) stats.log.push(`${who}:${it.kind}:${u.toFixed(1)}:${down ? 'down' : 'up'}`); };
  // where a knocked prop may sit: off the carriageway (kerb included) and outside buildings
  const ok = (x, z) => net.rowClearance(x, z) > CURB + KERB_PAD && !net.insideBuilding(x, z, 0.3);

  function state(it) {
    if (!it.lp) {
      it.lp = { vx: 0, vz: 0, vy: 0, hop: 0, ang: 0, av: 0, ax: 1, az: 0, spin: 0, sv: 0, down: false, cool: 0, shoves: 0, shoveT: 0, cx: it.x, cz: it.z, home: { x: it.x, z: it.z, y: it.y, yaw: it.yaw } };
    }
    return it.lp;
  }
  function dropCollider(it) {
    if (it.collider) { phys.world.removeCollider(it.collider, false); it.collider = null; }
  }
  // fall over away from the push (dx,dz unit): tilt about the horizontal axis at right angles to it
  function tip(it, s, dx, dz, sp) {
    if (s.down) return;
    s.down = true; it.knocked = true;
    s.ax = dz; s.az = -dx; // rotating about (dz,0,-dx) by +angle leans the top toward +(dx,dz)
    s.av = Math.max(s.av, 2 + sp * 0.6);
    s.sv = (Math.random() - 0.5) * (1 + sp * 0.5);
    dropCollider(it);
    stats.tip++;
  }
  function wake(it) { active.add(it); }

  // a person (or ridden bike) at p moving with (vx,vz) touched an upright or fallen light prop
  function personHit(it, p, vx, vz, who) {
    const s = state(it);
    if (s.cool > 0) return;
    let dx = it.x - p.x, dz = it.z - p.z;
    const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
    const v = Math.hypot(vx, vz);
    if (v < 0.3) return;
    // closing speed, but a glancing brush still nudges a little
    const along = (vx * dx + vz * dz) / v;
    if (along < -0.2) return; // walking away from it
    const u = v * Math.max(0.35, along);
    // push direction: mostly the walker's heading, a little straight away from them
    let px = vx / v * 0.7 + dx * 0.3, pz = vz / v * 0.7 + dz * 0.3;
    const pl = Math.hypot(px, pz) || 1; px /= pl; pz /= pl;
    const spec = SPEC[it.kind];
    if (s.down) {
      // kicked along the pavement (no collider: a fallen can never stops anyone)
      s.vx += px * u * 0.8; s.vz += pz * u * 0.8;
      s.sv += (Math.random() - 0.5) * 3 * u;
      s.cool = 0.35; stats.kick++;
    } else {
      s.shoves = s.shoveT > 0 ? s.shoves + 1 : 1; s.shoveT = 2;
      // shoved against the kerb / a wall (nowhere to slide), or shoved four times running: over it goes
      // (pedestrians mind where they walk: they only ever nudge one, unless it is a cone)
      const blocked = !ok(it.x + px * 0.3, it.z + pz * 0.3);
      if (u >= spec.tip || (who !== 'ped' && (blocked || s.shoves >= 4))) {
        tip(it, s, px, pz, u);
        s.vx = px * u * 0.55; s.vz = pz * u * 0.55;
        s.cool = 0.4;
      } else {
        // shoved ahead of the walker and rocks: the box goes with it, so they push it rather than stop dead (a
        // passer-by's brush is half as hard: a rock and a few centimetres, so cans don't wander down the block)
        const k = who === 'ped' ? 0.5 : 1;
        s.vx = px * (u * 1.15 + 0.25) * k; s.vz = pz * (u * 1.15 + 0.25) * k;
        s.ax = pz; s.az = -px; s.av = Math.max(s.av, (1.6 + u * 0.6) * k);
        s.cool = 0.25; stats.nudge++;
      }
    }
    if (who === 'ped') stats.byPed++; else stats.byFounder++;
    note(who, it, u, s.down);
    wake(it);
  }

  // a car struck it (props.knockCheck): over and skidding off in the car's direction, with a small hop
  function carHit(v, it, sp) {
    const s = state(it);
    if (s.cool > 0) return false;
    const fresh = !s.down;
    const lv = v.body.linvel(), l = Math.hypot(lv.x, lv.z) || 1;
    const dx = lv.x / l, dz = lv.z / l;
    tip(it, s, dx, dz, sp);
    const out = Math.min(9, sp * 0.55);
    s.vx = dx * out; s.vz = dz * out; s.vy = Math.min(3.5, sp * 0.22);
    s.sv = (Math.random() - 0.5) * 8; s.cool = 0.5;
    stats.car++;
    note('car', it, sp, true);
    wake(it);
    return fresh;
  }

  // fixed step: people contacts, then integrate every moving prop
  function step(dt, people) {
    for (const q of people) {
      const { p, vx, vz, who } = q;
      if (Math.hypot(vx, vz) < 0.3) continue;
      const cx = Math.floor(p.x / 20), cz = Math.floor(p.z / 20);
      for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) {
        const list = grid.get((cx + ox) + ':' + (cz + oz));
        if (!list) continue;
        for (const it of list) {
          if (!LIGHT.has(it.kind)) continue;
          const spec = SPEC[it.kind];
          const reach = PERSON_R + spec.r * (it.s || 1) + GAP + (it.lp && it.lp.down ? 0.1 : 0);
          const dx = it.x - p.x, dz = it.z - p.z;
          if (dx * dx + dz * dz > reach * reach || Math.abs(it.y - p.y) > 1.2) continue;
          personHit(it, p, vx, vz, who);
        }
      }
    }
    for (const it of active) integrate(it, dt);
  }

  function integrate(it, dt) {
    const s = it.lp;
    s.cool = Math.max(0, s.cool - dt); s.shoveT = Math.max(0, s.shoveT - dt);
    // slide with ground friction (a can on its side skids and rolls further than one dragged upright)
    const sp = Math.hypot(s.vx, s.vz);
    if (sp > 0) {
      const fr = (s.hop > 0.02 ? 1 : s.down ? 5 : 7) * dt;
      const k = sp > fr ? (sp - fr) / sp : 0;
      s.vx *= k; s.vz *= k;
      const nx = it.x + s.vx * dt, nz = it.z + s.vz * dt;
      let mx = 0, mz = 0;
      if (ok(nx, nz)) { mx = s.vx * dt; mz = s.vz * dt; }
      else if (ok(nx, it.z)) { mx = s.vx * dt; s.vz *= -0.2; stats.kerbStops++; }
      else if (ok(it.x, nz)) { mz = s.vz * dt; s.vx *= -0.2; stats.kerbStops++; }
      else { s.vx = 0; s.vz = 0; stats.kerbStops++; }
      it.x += mx; it.z += mz;
    }
    // hop
    if (s.vy || s.hop > 0) { s.vy -= 9.81 * dt; s.hop += s.vy * dt; if (s.hop <= 0) { s.hop = 0; s.vy = s.vy < -2 ? -s.vy * 0.25 : 0; } }
    // tilt: falling over (gravity torque grows with the lean) or rocking back upright on a spring
    const spec = SPEC[it.kind];
    if (s.down) {
      s.av += (6 + 14 * Math.sin(Math.min(s.ang, 1.5))) * dt;
      s.ang += s.av * dt;
      if (s.ang >= spec.lie) { s.ang = spec.lie; s.av = s.av > 1.5 ? -s.av * 0.2 : 0; }
      s.spin += s.sv * dt; s.sv *= Math.max(0, 1 - 2.5 * dt);
    } else {
      s.av += (-70 * s.ang - 7 * s.av) * dt;
      s.ang = Math.max(-0.35, Math.min(0.35, s.ang + s.av * dt));
    }
    // pose: base on the ground, lifted by its half-thickness as it lies over
    const gy = groundY(it.x, it.z, it.y + 2) ?? it.y;
    const lean = Math.min(Math.abs(s.ang), Math.PI / 2);
    const y0 = it.y;
    it.y = gy + s.hop + (s.down ? spec.lift * Math.sin(lean) : 0);
    // an upright prop's box travels with it (onto a kerb step too)
    if (it.collider && (it.x !== s.cx || it.z !== s.cz || it.y !== y0)) {
      const t = it.collider.translation();
      it.collider.setTranslation({ x: t.x + it.x - s.cx, y: t.y + it.y - y0, z: t.z + it.z - s.cz });
    }
    s.cx = it.x; s.cz = it.z;
    _ax.set(s.ax, 0, s.az);
    _qa.setFromAxisAngle(UP, s.spin);
    _qb.setFromAxisAngle(_ax, s.ang);
    it.tilt = (it.tilt || new THREE.Quaternion()).copy(_qa).multiply(_qb);
    place(it);
    const still = Math.hypot(s.vx, s.vz) < 0.02 && s.hop === 0 && s.vy === 0 && Math.abs(s.av) < 0.05 && Math.abs(s.sv) < 0.05 && (s.down || Math.abs(s.ang) < 0.01) && s.cool === 0;
    if (still) { s.vx = s.vz = s.av = s.sv = 0; if (!s.down) { s.ang = 0; it.tilt = null; place(it); } active.delete(it); }
  }

  // out of sight and well away: the street is tidied (back home, upright, its collider back)
  function tidy(it, makeCollider) {
    const s = it.lp;
    if (!s || active.has(it) && Math.hypot(s.vx, s.vz) > 0.02) return;
    active.delete(it);
    it.x = s.home.x; it.z = s.home.z; it.y = s.home.y; it.yaw = s.home.yaw; it.tilt = null; it.knocked = false;
    if (it.collider) dropCollider(it);
    it.collider = makeCollider(it);
    it.lp = null;
  }

  // test keys only (setup state): set an untouched light prop down somewhere else on the pavement
  function moveTo(it, x, z) {
    const s = state(it);
    const mx = x - it.x, mz = z - it.z, y0 = it.y;
    it.x = x; it.z = z; it.y = groundY(x, z, it.y + 3) ?? it.y;
    s.home = { x, z, y: it.y, yaw: it.yaw }; s.cx = x; s.cz = z;
    if (it.collider) { const t = it.collider.translation(); it.collider.setTranslation({ x: t.x + mx, y: t.y + it.y - y0, z: t.z + mz }); }
    place(it);
  }

  return { step, carHit, tidy, moveTo, stats };
}

// Test mode (?test=1) setup keys, placement only. Each logs a LOOSE line at once (which prop, where everyone stands);
// X logs where that prop is now (moved, down, tilt, distance behind the carriageway edge, collider kept or dropped,
// how far the founder got) with the running counters.
//  T  founder 5 m before the nearest trash can on the sidewalk, facing it (hold W to run into it, Z first to walk)
//  Y  the same before the nearest hydrant (heavy: stays put)
//  G  in the parked car on the sidewalk 10 m before the nearest trash can, rolling at 8 m/s toward it
//  V  the nearest trash can set down 2.2 m ahead of the nearest walking pedestrian
