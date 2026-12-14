// Pedestrian kerbs: the step-up (kerbStepMove, kerbVisY) and, in test mode, kerb telemetry (kerbWatch). Pure (no
// three.js / Rapier imports; the ground ray is passed in) so the isolated Rapier harness runs the same code.
//
// Telemetry: every kerb a walker meets, up or down, as one event, measured on the controller's own fixed steps.
// An event starts when the ground 0.45 m ahead along the walk is 0.08-0.35 m above (up) or below (down) the ground
// under the body centre, and ends:
//   ok    — standing grounded on the other level (ground under the centre >= 5 cm above / below the start, feet
//           within 3 cm of it), 0.5 s later; the time is first-ahead -> standing.
//   stuck — not there after 4 s (pressed on the face, or sitting on the edge).
//   away  — passed by: grounded on the ground under the centre with no step ahead for 0.5 s, without reaching the
//           other level (a path along the kerb, or a slab that slopes up).
// Per event: the largest feet move in one fixed step, turning points of the feet height (2 cm hysteresis) before
// standing + 0.5 s (flicker: up-down-up), steps not grounded, steps pressed on a near-vertical face, and a drop —
// feet more than 4 cm off the ground under the centre after standing on the other level, while still over it.

// Kerb step-up for the pedestrian controller (Ped.fixedUpdate) and for the founder riding a bike or scooter
// (Ride.step, same capsule size), the one step path on top of the KCC's autostep.
//
// The capsule (radius 0.3 m) can't stand on a 0.15 m kerb until its centre is over the slab: its round foot meets
// the kerb corner 0.26 m short of the face. The old step lifted it 0.18 m in one move at first contact with its
// centre still over the road, so the next steps fell (gravity) and snap-to-ground set it down on the corner 7 cm
// lower, from where it rode up the rounded edge at a third of walking pace (0.3 s) — a y-pop up, a dip, a slow
// climb; at 60+ deg to the kerb it slid along the face pressed against it and never got up (isolated Rapier
// harness with the game's kerb geometry and controller settings: 46 of 57 approaches flickered, 18 never got up).
//
// Now a step is a short state: seen ahead (the walk 0.45 m on is 0.05-0.35 m higher across a near-vertical rise)
// or felt (pressed on a near-vertical face with the top 0.5 m on), the body goes up to the top + 1.5 cm in this move
// and then holds that height, gravity off, while the walk carries it over the edge (moving onto the kerb at
// >= 0.4 m/s if the walk meets it at a glancing angle); once the ground under its centre is the top it is set down
// on it, grounded. Walked away from (or 1.2 s without getting over): back to gravity. The caller turns the
// controller's snap-to-ground off while p.kstep is set: hovering just over the kerb corner, the capsule counts as
// grounded, and the snap pulled it down onto the corner every other step (a 4-5 cm flicker). The visual feet
// (kerbVisY) climb at <= 1 m/s, so the one-move lift reads as a step.
export const STEP = { lift: 0.015, probe: 0.45, min: 0.05, max: 0.35, maxT: 1.2, cross: 0.4, rise: 0.06 };
const out = { y: 0, mx: 0, mz: 0 };

/**
 * The kerb step for one fixed step of walker p at body (x, z), feet p.cur.y, wanting to move (mx, mz).
 * Returns null when not stepping (the caller applies gravity as usual), else { y, mx, mz } for the KCC (a reused
 * object): the vertical move and the (possibly nudged) horizontal move. Sets p.kstep while stepping and p.vy.
 * offKerb: riding a kerb edge, a move leaving it more steeply than this (cosine to the kerb's inward normal) is
 * stepping down off it, not onto it (walkers -0.34: 20 deg; a rider rolling off at a shallow angle passes -0.05).
 */
export function kerbStepMove(p, x, z, mx, mz, dt, groundY, offKerb = -0.34) {
  const feet = p.cur.y, ml = Math.hypot(mx, mz);
  let k = p.kstep;
  out.mx = mx; out.mz = mz;
  if (k) {
    k.t += dt;
    const under = groundY(x, z, feet + 0.4, 0.8);
    // centre over the top: set down on it this move (the KCC stops on the slab), grounded from the next step. Or over
    // any raised slab: a corner slab that slopes away from where its top was seen ahead lies lower than that top,
    // and the body hovered over it at the top's height (0.05-0.1 m up) until the 1.2 s timeout let it fall.
    if (under !== null && (under > k.top - 0.03 || (k.base !== undefined && under - k.base > 0.08))) {
      p.kstep = null; p.vy = -1; out.y = Math.min(0, under - feet) - 0.01;
      return out;
    }
    const toward = ml > 1e-6 ? (mx * k.dx + mz * k.dz) / ml : 0;
    if ((!k.ride && toward <= 0) || k.t > STEP.maxT) { p.kstep = null; p.vy = 0; p.kerbAborts = (p.kerbAborts || 0) + 1; return null; }
    // onto the kerb at >= 0.4 m/s: at a glancing angle the walk alone takes seconds to carry the body over the edge
    const need = STEP.cross * dt - (mx * k.dx + mz * k.dz);
    if (need > 0) { out.mx += k.dx * need; out.mz += k.dz * need; }
    out.y = k.top + STEP.lift - feet;
    return out;
  }
  if (!p.grounded) { p.rideT = 0; return null; }
  let top = null, dx = 0, dz = 0;
  // riding a kerb edge: grounded with the body held 5-40 cm over the ground under its centre (the capsule resting on
  // the kerb corner, its centre over the road) for 0.2 s while walking along the kerb or into it: step onto the kerb
  // it rests on
  const under = groundY(x, z, feet + 0.4, 0.8);
  p.groundUnder = under; // the edge hold below tests this same point in the same fixed step
  p.rideT = under !== null && feet - under > 0.05 && feet - under < 0.4 ? (p.rideT || 0) + dt : 0;
  p.rideWhy = p.rideT > 0 ? 'wait' : null; // (KERB telemetry: why a rider is not stepped up yet)
  if (p.rideT > 0.2) {
    const g = (ox, oz) => groundY(x + ox, z + oz, feet + 0.4, 0.8) ?? feet - 0.4;
    let hx = g(0.2, 0) - g(-0.2, 0), hz = g(0, 0.2) - g(0, -0.2);
    const hl = Math.hypot(hx, hz);
    p.rideWhy = hl <= 0.05 ? 'flat' : 'off';
    // (not while stepping down off it: walking away from it at > 20 deg to the kerb line, the capsule rolls off the
    // corner in a few tenths of a second)
    if (hl > 0.05 && (ml < 1e-6 || (mx * hx + mz * hz) / (ml * hl) > offKerb)) {
      hx /= hl; hz /= hl;
      const a = groundY(x + hx * 0.35, z + hz * 0.35, feet + 0.4, 0.8);
      p.rideWhy = a === null ? 'none' : a - feet >= 0.05 ? 'high' : a - feet <= -0.05 ? 'low' : 'ok';
      if (a !== null && Math.abs(a - feet) < 0.05) {
        p.rideT = 0; p.kstep = { top: a, dx: hx, dz: hz, t: 0, ride: true }; p.vy = 0; p.kerbRides = (p.kerbRides || 0) + 1;
        out.y = a + STEP.lift - feet;
        return out;
      }
    }
  }
  if (ml > 1e-6) {
    // seen: the walk 0.45 m on is a step up, and the rise is abrupt (> 0.06 m within 0.15 m: steeper than 21 deg,
    // which no street or ramp is) — a kerb face, not a hill
    // (looking further at speed: a rider covers 0.14 m a step, and the lift must land before the capsule's round
    // foot meets the corner 0.26 m short of the face; at walking pace this stays 0.45 m)
    const fx = mx / ml, fz = mz / ml, probe = Math.max(STEP.probe, 0.3 + 2 * ml);
    const g3 = groundY(x + fx * probe, z + fz * probe, feet + 0.45, 0.9);
    if (g3 !== null && g3 - feet > STEP.min && g3 - feet <= STEP.max) {
      const g1 = groundY(x + fx * 0.15, z + fz * 0.15, feet + 0.45, 0.9), g2 = groundY(x + fx * 0.3, z + fz * 0.3, feet + 0.45, 0.9);
      const a = g1 ?? feet, b = g2 ?? a;
      // the top just past the rise (a slab sloping up beyond it is climbed by walking, not by a taller lift)
      top = a - feet > STEP.rise ? a : b - a > STEP.rise ? b : g3 - b > STEP.rise ? g3 : null;
      if (top !== null) { dx = fx; dz = fz; }
    }
  }
  const c = ml > 1e-6 && p.kerbPress ? (mx * p.kerbPress.x + mz * p.kerbPress.z) / ml : 0;
  if (top === null && c > 0.1) {
    // felt: pressed on a near-vertical face last step, walking into it (within 84 deg of its normal), the top 0.5 m
    // toward it a step up, and the walk itself reaching that top (where it is 0.36 m on across the face: a contact
    // normal off a triangle edge in flat ground pointed people at a kerb they were walking along, not onto)
    const a = groundY(x + p.kerbPress.x * 0.5, z + p.kerbPress.z * 0.5, feet + 1, 2);
    if (a !== null && a - feet > STEP.min && a - feet <= STEP.max) {
      const d = Math.min(2.5, 0.36 / c), w = groundY(x + (mx / ml) * d, z + (mz / ml) * d, feet + 1, 2);
      if (w !== null && Math.abs(w - a) < 0.05) { top = a; dx = p.kerbPress.x; dz = p.kerbPress.z; }
    }
  }
  if (top === null) return null;
  p.kstep = { top, dx, dz, t: 0, base: feet }; p.vy = 0; p.kerbSteps = (p.kerbSteps || 0) + 1;
  out.y = top + STEP.lift - feet;
  return out;
}

/**
 * Edge hold: a walker on a slab whose next move would put the body centre over the road below (a 0.08-0.4 m drop)
 * while walking along the kerb rather than off it (within 20 deg of the kerb line) moves along the kerb instead.
 * Walked off at a glancing angle, the capsule rode the kerb corner with its centre over the road (the NavMesh lets
 * a path run up to 0.2 m past the kerb line), held 0.15-0.25 m above the road for seconds while the visual feet
 * followed the road or the body, flipping between them. m: the controller's computed move (x, z adjusted in place).
 * Returns true when it held.
 */
export function kerbEdgeHold(p, x, z, m, groundY, here = undefined) {
  if (!p.grounded || p.kstep) return false;
  const feet = p.cur.y;
  if (here === undefined) here = groundY(x, z, feet + 0.4, 0.8);
  if (here === null || Math.abs(here - feet) > 0.03) return false;
  const off = (dx, dz) => { const g = groundY(x + dx, z + dz, feet + 0.4, 0.8); return g !== null && here - g > 0.08 && here - g < 0.4; };
  if (!off(m.x, m.z)) return false;
  // the kerb's outward normal: down the ground's gradient across the centre
  const g = (dx, dz) => groundY(x + dx, z + dz, feet + 0.4, 0.8) ?? here - 0.4;
  let nx = g(-0.2, 0) - g(0.2, 0), nz = g(0, -0.2) - g(0, 0.2);
  const nl = Math.hypot(nx, nz), ml = Math.hypot(m.x, m.z);
  if (nl < 0.05 || ml < 1e-6) return false;
  nx /= nl; nz /= nl;
  const into = m.x * nx + m.z * nz;
  if (into / ml > 0.34) return false; // stepping off it (> 20 deg to the kerb line): down, as a person would
  // along the kerb: drop the part of the move over the edge
  m.x -= nx * into; m.z -= nz * into;
  if (off(m.x, m.z)) { m.x = 0; m.z = 0; }
  p.edgeHolds = (p.edgeHolds || 0) + 1;
  return true;
}

/**
 * Visual feet height for render(): y = the interpolated body feet. Grounded, it follows the ground under the body
 * centre (within 0.2 m: a capsule resting on a kerb edge); either way it moves at <= 1 m/s up and 1.2 m/s down, so
 * the kerb step's one-move lift and a step down read as a step, not a pop. p.visLag: how far it trails (the
 * self-test's sole check skips people mid-step, as it skips people in the air).
 */
export function kerbVisY(p, y, dt, groundY) {
  let target = y;
  // (not mid-step: hovering just over the kerb corner the controller reports grounded, with the road under the centre)
  if (p.grounded && !p.kstep) {
    const gy = groundY(p.group.position.x, p.group.position.z, y + 1, 2);
    if (gy !== null && Math.abs(gy - y) < 0.2) target = gy;
  }
  if (p.visY === undefined || Math.abs(target - p.visY) > 0.5) p.visY = target;
  else p.visY += Math.max(-1.2 * dt, Math.min(1.0 * dt, target - p.visY));
  p.visLag = Math.abs(target - p.visY);
  return p.visY;
}

export const KERB_STATS_EMPTY = () => ({
  up: { n: 0, ok: 0, stuck: 0, away: 0, flicker: 0, drop: 0, pop5: 0, t: [], air: 0, pressT: 0, log: [] },
  down: { n: 0, ok: 0, stuck: 0, away: 0, flicker: 0, drop: 0, pop5: 0, t: [], air: 0, pressT: 0, log: [] },
  vis: { frames: 0, pop5: 0, log: [] }, sole: { n: 0, bad: 0, worst: 0, log: [] }, ride: { steps: 0, on: 0, ks: 0, aborts: 0, cells: new Map() },
});

/**
 * One fixed step of kerb telemetry for walker p (p.cur = feet after this step, p.grounded, p.kerbPress, p.yaw).
 * groundY(x, z, fromY, maxToi) as core/physics.js. S: KERB_STATS_EMPTY().
 */
export function kerbWatch(p, dt, groundY, S) {
  const x = p.cur.x, z = p.cur.z, feet = p.cur.y, fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
  const gc = groundY(x, z, feet + 0.5, 1);
  // riding a kerb edge: grounded with the body held up by the kerb corner, the centre over the road
  S.ride.steps++;
  if ((p.kerbAborts || 0) !== (p._ka || 0)) { S.ride.aborts += (p.kerbAborts || 0) - (p._ka || 0); p._ka = p.kerbAborts; }
  if (p.grounded && gc !== null && feet - gc > 0.05) {
    S.ride.on++;
    if (p.kstep) S.ride.ks++;
    // where (1 m cells), how high over the road, and why the ride resolution didn't step them up (p.rideWhy)
    const key = `${Math.round(x)},${Math.round(z)}`;
    let c = S.ride.cells.get(key);
    if (!c) S.ride.cells.set(key, (c = { n: 0, ks: 0, lift: 0, max: 0, why: {} }));
    c.n++; if (p.kstep) c.ks++;
    c.lift += feet - gc; c.max = Math.max(c.max, feet - gc);
    if (!p.kstep && p.rideWhy) c.why[p.rideWhy] = (c.why[p.rideWhy] || 0) + 1;
  }
  const ga = groundY(x + fx * 0.45, z + fz * 0.45, feet + 0.5, 1);
  let e = p._ke;
  if (!e) {
    if (!p.grounded || gc === null || ga === null) return;
    const h = ga - gc;
    if (Math.abs(h) < 0.08 || Math.abs(h) > 0.35) return;
    p._ke = { kind: h > 0 ? 'up' : 'down', base: gc, top: ga, t: 0, last: feet, maxDy: 0, hi: feet, lo: feet, dir: 0, turns: 0, air: 0, press: 0, reachT: null, awayT: 0, drop: false, x, z };
    return;
  }
  e.t += dt;
  const dy = feet - e.last; e.last = feet;
  e.maxDy = Math.max(e.maxDy, Math.abs(dy));
  if (!p.grounded) e.air++;
  if (p.kerbPress) e.press++;
  // turning points of the feet height, 2 cm hysteresis, until 0.5 s after standing on the top
  if (e.reachT === null || e.t - e.reachT <= 0.5) {
    if (feet > e.hi) e.hi = feet; if (feet < e.lo) e.lo = feet;
    if (e.dir >= 0 && e.hi - feet > 0.02) { if (e.dir === 1) e.turns++; e.dir = -1; e.lo = feet; }
    else if (e.dir <= 0 && feet - e.lo > 0.02) { if (e.dir === -1) e.turns++; e.dir = 1; e.hi = feet; }
  }
  // the other level: ground under the centre at least 5 cm above (up) / below (down) where they started (the road
  // or slab beyond may slope away from the height seen 0.45 m ahead)
  const sgn = e.kind === 'up' ? 1 : -1, onTop = gc !== null && sgn * (gc - e.base) > 0.05;
  if (e.reachT === null && p.grounded && onTop && Math.abs(feet - gc) < 0.03) e.reachT = e.t;
  if (e.reachT !== null && onTop && Math.abs(feet - gc) > 0.04) e.drop = true;
  let end = null;
  if (e.reachT !== null) { if (e.t - e.reachT >= 0.5) end = 'ok'; }
  else if (e.t > 4) end = 'stuck';
  else {
    // walking on, grounded on whatever is under them (a slab or road that slopes away from where they started),
    // with no step ahead any more: the kerb was passed by, not met
    const clear = p.grounded && gc !== null && Math.abs(feet - gc) < 0.03 && (ga === null || Math.abs(ga - gc) < 0.08);
    e.awayT = clear ? e.awayT + dt : 0;
    if (e.awayT >= 0.5) end = 'away';
  }
  if (!end) return;
  p._ke = null;
  const K = S[e.kind];
  K.n++; K[end]++;
  K.air += e.air; K.pressT += e.press * dt;
  if (end === 'ok') K.t.push(+e.reachT.toFixed(2));
  if (e.turns >= 2) K.flicker++;
  if (e.drop) K.drop++;
  if (e.maxDy > 0.05) K.pop5++;
  if (end !== 'ok' || e.turns >= 2 || e.drop) {
    if (K.log.length < 8) K.log.push({ end, at: [Math.round(e.x * 10) / 10, Math.round(e.z * 10) / 10], h: Math.round((e.top - e.base) * 100) / 100, t: +e.t.toFixed(2), turns: e.turns, drop: e.drop, maxDy: +e.maxDy.toFixed(3), air: e.air, press: e.press, nav: !!p.nav });
  }
}

/** Test mode, per rendered frame: the visual feet height (group y) moving more than 5 cm in one frame of <= 50 ms. */
export function kerbVisWatch(p, y, dt, S) {
  const prev = p._kvy; p._kvy = y;
  if (prev === undefined || dt > 0.05 || p.reacting || p.hop) return;
  S.vis.frames++;
  if (Math.abs(y - prev) > 0.05) { S.vis.pop5++; if (S.vis.log.length < 8) S.vis.log.push({ at: [Math.round(p.cur.x * 10) / 10, Math.round(p.cur.z * 10) / 10], dy: +(y - prev).toFixed(3), g: !!p.grounded }); }
}

/** Summary for the KERB line: counts plus contact -> standing time quantiles per direction. */
export function kerbSummary(S) {
  const q = (a, f) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * f))] : null);
  const out = {};
  for (const k of ['up', 'down']) {
    const K = S[k], t = [...K.t].sort((a, b) => a - b);
    out[k] = { n: K.n, ok: K.ok, stuck: K.stuck, away: K.away, flicker: K.flicker, drop: K.drop, pop5: K.pop5, air: K.air, pressS: +K.pressT.toFixed(1),
      t: { p50: q(t, 0.5), p90: q(t, 0.9), max: t.length ? t[t.length - 1] : null }, log: K.log };
  }
  out.vis = S.vis; out.sole = { ...S.sole, worst: +S.sole.worst.toFixed(3) };
  const cells = [...S.ride.cells].sort((a, b) => b[1].n - a[1].n).slice(0, 8)
    .map(([at, c]) => ({ at, n: c.n, ks: c.ks, lift: +(c.lift / c.n).toFixed(3), max: +c.max.toFixed(3), why: c.why }));
  out.ride = { steps: S.ride.steps, on: S.ride.on, ks: S.ride.ks, aborts: S.ride.aborts, pct: S.ride.steps ? +((100 * S.ride.on) / S.ride.steps).toFixed(2) : null, cells };
  return out;
}
