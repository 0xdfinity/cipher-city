// Test-mode setup keys (?test=1 only). They place position/state only — never tuning, assists or pursuer softening.
import * as THREE from 'three';
import { input } from '../core/input.js';
import { groundY, rayToi, phys, G, groups, ALL } from '../core/physics.js';
import { pedRegionAt } from '../world/pednav.js';
import { Vehicle } from '../entities/vehicle.js';
import { Poach } from '../systems/poach.js';

// Extra kerb-view spots for key \ (backslash): [x, z, toward x, toward z, label] (curved blocks)
const KERB_SPOTS = [[482, 478, 500, 478, 'South Park north curve'], [500, 478, 482, 478, 'South Park north curve, other way'], [395, -975, 415, -935, 'The Embarcadero curve'],
  // street band views (tools/band-audit.mjs): the kerb round the 2nd / Natoma corner by spawn, and a 2nd St segment
  // joint 6 m ahead of the founder (a degree-2 node, where the sidewalk used to stop 1 m short each side)
  [10, -86, 0, -96, '2nd / Natoma corner'], [-36, -131, -50, -146, '2nd St segment joint'],
  // a divided street (band.js dualInner): the two halves of Drumm St run 0.05 m apart here
  [214.6, -842.7, 215.8, -834.9, 'Drumm Street divided'],
  [183.7, 114.4, 180.9, 117.2, 'Folsom Street divided (4 m median)']];

export function setupTestKeys(game) {
  const net = game.net;
  const log = (s) => console.log('TEST ' + s);
  const putInCar = (car, x, z, yaw) => {
    if (game.player.car) game.player.exitCar();
    car.teleport(x, z, yaw);
    game.player.enterCar(car);
  };
  // pose on a street edge nearest (x,z), heading toward (hx,hz)
  const lanePoseToward = (x, z, hx, hz, back, inner) => {
    const n = net.nearestEdge(x, z, 40);
    const fwd = (hx - x) * n.dx + (hz - z) * n.dz >= 0;
    const dir = n.e.oneway ? 1 : fwd ? 1 : -1;
    const s = (dir > 0 ? n.s : n.e.len - n.s) - (back || 0);
    return net.lanePose(n.e, dir, inner ? 0 : net.lanesFor(n.e, dir) - 1, Math.max(1, s), {});
  };
  input.onKey(async (code) => {
    if (code === 'Digit1') {
      // founder beside the parked car on the long 2nd Street straight (Tehama -> Folsom), facing SE
      const p = lanePoseToward(130, 38, 300, 210, 0, true);
      const car = game.parkedCar;
      if (game.player.car) game.player.exitCar();
      car.teleport(p.x, p.z, Math.atan2(p.fx, p.fz));
      const fx = p.x + -p.fz * 2.8 - p.fx * 1.5, fz = p.z + p.fx * 2.8 - p.fz * 1.5;
      game.founder.teleport(fx, groundY(fx, fz) ?? p.y, fz, Math.atan2(p.fx, p.fz));
      game.rig.yaw = Math.atan2(p.fx, p.fz);
      log('1 parked car on long straight');
    }
    // wheeled chase already under way: in the car at ~9 m/s on 2nd St, ~50 m before the wide 2nd/Folsom
    // 90-degree intersection (kerbside lane: room for the right turn), two cruisers following 30 m and 45 m
    // behind at the same pace
    const startChase = async (heat) => {
      const inter = { x: 197.96, z: 103.34 };
      const p = lanePoseToward(166, 72, inter.x, inter.z, 0, false);
      const yaw = Math.atan2(p.fx, p.fz);
      putInCar(game.parkedCar, p.x, p.z, yaw);
      const roll = (v, sp) => v.body.setLinvel({ x: p.fx * sp, y: 0, z: p.fz * sp }, true); // initial state only
      roll(game.parkedCar, 9);
      game.rig.yaw = yaw;
      game.heat.heat = heat; game.heat.unseenT = 0;
      for (const back of [30, 45]) {
        const q = { x: p.x - p.fx * back, z: p.z - p.fz * back };
        const look = game.heat.nextLook(); // a police sedan and a security SUV, as a live dispatch mixes them
        const v = await Vehicle.create(game.scene, look.kind, q.x, q.z, yaw, { paint: look.paint, role: 'pursuer' });
        game.heat.adopt(v);
        roll(v, 9);
      }
    };
    if (code === 'Digit2') {
      await startChase(2.5);
      log('2 medium-heat chase 50 m before Folsom St');
    }
    // the key-2 chase driven by the test chase driver (keys only, see chasebot.js): J left onto Folsom, K right onto
    // Folsom, L straight on along 2nd; telemetry records 13 s of game time and flushes. H / U: J / K seen from a fixed
    // camera above the junction
    const bot = { KeyJ: 'left', KeyK: 'right', KeyL: 'straight', KeyH: 'left', KeyU: 'right' }[code];
    if (bot && game.chaseBot) {
      await startChase(2.5);
      game.chaseBot.start(bot, 13, code === 'KeyH' || code === 'KeyU');
      log(`${code} chase driver: ${bot} at 2nd/Folsom`);
    }
    if (code === 'Digit7') {
      // the same chase during the mission's escape step, so the escape-corner nav is live from the first frame
      await startChase(2.5);
      game.missions.setStep('escape');
      log('7 escape chase 50 m before Folsom St');
    }
    if (code === 'Digit6') {
      // heat-3 getaway on the long straight: rolling in the car, heat 3.05 so a drone joins overhead, no cruiser
      // staged — the dispatcher sends one from out of view, so for the first seconds the only eye is the drone
      const p = lanePoseToward(130, 38, 300, 210, 0, true);
      const yaw = Math.atan2(p.fx, p.fz);
      putInCar(game.parkedCar, p.x, p.z, yaw);
      game.rig.yaw = yaw;
      game.heat.heat = 3.05; game.heat.unseenT = 0;
      game.missions.setStep('escape');
      log('6 heat-3 drone over the long straight, no cruiser in sight');
    }
    if (code === 'Digit3') {
      // Tier 3: jump the story to the courier takedown, in the car near HQ
      const M = game.missions;
      if (M.step === 'talkVC' || M.step === 'grabGPU' || M.step === 'escape' || M.step === 'deliver1') { M.gpus = 1; M.cash += 50000; M.stage = 1; }
      const p = lanePoseToward(M.hq.x, M.hq.z, M.hq.x + 50, M.hq.z);
      putInCar(game.parkedCar, p.x, p.z, Math.atan2(p.fx, p.fz));
      game.heat.heat = 0;
      M.showCrew();
      await M.startCourier(); M.setStep('ram');
      log('3 courier takedown');
    }
    if (code === 'Digit4') {
      // Tier 3: demo-day run setup (talk to Blaze next to HQ)
      const M = game.missions;
      M.stage = Math.max(M.stage, 1); M.showCrew();
      if (game.player.car) game.player.exitCar();
      const h = M.npcs.hype.pos;
      game.founder.teleport(h.x + 2, groundY(h.x + 2, h.z) ?? h.y, h.z, 0);
      M.setStep('talkHype');
      log('4 demo day');
    }
    if (code === 'KeyO' || code === 'KeyI') {
      // Series A talent war: Ada just joined (story jumped past the recruiter talk), the poaching van is starting 40 m
      // back down her street. O: the founder sits in the parked car 14 m behind the van in its lane (beside it if the
      // street is too short), facing the way it goes — the player still has to get past it and block it. I: the car
      // already stands in the van's lane 30 m past Ada, as if the player had got ahead (the van picks her up, then
      // meets the car). Positions only: the van's AI, the box-in gauge and the signing are untouched.
      const M = game.missions;
      M.stage = Math.max(M.stage, 2); M.showCrew();
      if (!M.npcs.doomer) await M.spawnDoomer();
      if (!M.crew.includes('Ada')) M.crew.push('Ada');
      M.npcs.doomer.group.visible = true;
      M.poach = M.poach || new Poach(M);
      if (M.poach.van) M.poach.cleanup(true);
      await M.poach.start();
      M.setStep('poach');
      const ai = M.poach.van.ai;
      const s = ai.s - 14;
      const p = s > 1 ? net.lanePose(ai.e, ai.dir, ai.lane, s, {}) : net.lanePose(ai.e, ai.dir, Math.max(0, ai.lane - 1), ai.s, {});
      if (s <= 1 && !ai.e.oneway && net.lanesFor(ai.e, ai.dir) < 2) { const q = net.lanePose(ai.e, -ai.dir, 0, ai.e.len - ai.s, {}); p.x = q.x; p.z = q.z; }
      if (code === 'KeyI') {
        const P0 = M.poach, e = P0.adaEdge, d = P0.adaDir, a = M.npcs.doomer.pos, pr = net.project(e, a.x, a.z);
        const sa = Math.min(e.len - 3, (d > 0 ? pr.s : e.len - pr.s) + 30);
        const q = net.lanePose(e, d, net.lanesFor(e, d) - 1, sa, {});
        p.x = q.x; p.z = q.z; p.fx = q.fx; p.fz = q.fz;
      }
      putInCar(game.parkedCar, p.x, p.z, Math.atan2(p.fx, p.fz));
      game.rig.yaw = Math.atan2(p.fx, p.fz);
      game.heat.heat = 0;
      // logging only: the van's progress once a second until the beat resolves (POACH lines on the error console so
      // the screenshot tool collects them)
      const P = M.poach, r1 = (x) => Math.round(x * 10) / 10;
      console.error(`POACH start ${JSON.stringify({ edge: ai.e.id, dir: ai.dir, carS: r1(s), signing: P.goal ? [r1(P.goal.x), r1(P.goal.z)] : null, reach: P.reach, vanS: r1(ai.s), len: r1(ai.e.len), route: Math.round(P.distLeft()) })}`);
      clearInterval(game.poachLog);
      const t0 = performance.now();
      let last = '', n = 0;
      game.poachLog = setInterval(() => {
        const v = P.van, pc = game.player.car;
        // a line on every change of state (pickup, box-in, rival, step), else every 15 s: the tool keeps few lines
        const key = `${M.step}|${P.rival}|${P.adaIn}|${P.box > 0}`;
        if (key === last && ++n % 15) return;
        last = key; n = 0;
        console.error(`POACH ${JSON.stringify({ t: r1((performance.now() - t0) / 1000), step: M.step, rival: P.rivalDef.name, adaIn: P.adaIn, van: v ? [r1(v.curP.x), r1(v.curP.z)] : null, spd: v ? r1(v.speed) : null, block: v ? v.ai.blockBy : null, dead: v ? !!v.ai.deadEnd : null, stall: v ? r1(v.ai.stallT || 0) : null, edge: v ? v.ai.e.id + ":" + v.ai.dir : null, box: r1(P.box), unstuck: P.unstuck || 0, left: v ? Math.round(P.distLeft()) : null, gap: v && pc ? r1(Math.hypot(pc.curP.x - v.curP.x, pc.curP.z - v.curP.z)) : null, cash: M.cash })}`);
        if (M.step !== 'poach') clearInterval(game.poachLog);
      }, 1000);
    }
    if (code === 'Digit5') {
      // pedestrian strike setup: in the parked car on the long 2nd Street straight, three people standing in its lane
      // 15, 22 and 30 m ahead (positions only; the hit reaction itself is untouched)
      const p = lanePoseToward(130, 38, 300, 210, 0, true);
      const yaw = Math.atan2(p.fx, p.fz);
      putInCar(game.parkedCar, p.x, p.z, yaw);
      game.rig.yaw = yaw;
      const ped = game.peds.list.filter((q) => !q.reacting).slice(0, 3);
      [15, 22, 30].forEach((ahead, i) => {
        if (!ped[i]) return;
        const x = p.x + p.fx * ahead + -p.fz * (i - 1) * 0.6, z = p.z + p.fz * ahead + p.fx * (i - 1) * 0.6;
        ped[i].loiter = true; ped[i].place({ x, z }); ped[i].yaw = yaw + Math.PI;
      });
      // and Vance (a mission character, fixed body) 38 m ahead in the lane: struck, he flies and returns to his post
      const vc = game.missions.npcs.vc;
      if (vc) {
        const x = p.x + p.fx * 38, z = p.z + p.fz * 38;
        vc.group.position.set(x, groundY(x, z) ?? vc.group.position.y, z);
        vc.body.setTranslation({ x, y: vc.group.position.y + 0.9, z }, true);
      }
      log('5 pedestrians in the lane ahead');
    }
    if (code === 'Digit8') {
      // founder struck by a car: on foot, standing in the kerbside lane of the long 2nd St straight; a driverless
      // car 30 m back rolls at them from ~10 m/s on full throttle (no AI, so it doesn't brake for them)
      if (game.player.car) game.player.exitCar();
      const p = lanePoseToward(130, 38, 300, 210, 0, false);
      const yaw = Math.atan2(p.fx, p.fz);
      const fx = p.x + p.fx * 30, fz = p.z + p.fz * 30;
      game.founder.teleport(fx, groundY(fx, fz) ?? p.y, fz, yaw + Math.PI);
      game.rig.yaw = yaw + Math.PI;
      const v = await Vehicle.create(game.scene, 'suv', p.x, p.z, yaw, { paint: 0xE84A5F, role: 'test' });
      game.vehicles.push(v);
      v.body.setLinvel({ x: p.fx * 10, y: 0, z: p.fz * 10 }, true);
      v.ctrl.throttle = 1;
      log('8 car rolling at the founder');
    }
    if (code === 'KeyP') {
      // bumping into people on foot: the founder on the 2nd St pedestrian walk line, three people standing in a row
      // 5, 7.5 and 10 m ahead on it, and Vance at 13 m (positions only; hold W/Shift to walk or sprint into them)
      if (game.player.car) game.player.exitCar();
      const n = net.nearestEdge(130, 38, 40), q = net.sample(n.e, n.s, {});
      const fx = q.dx, fz = q.dz, off = n.e.half + 1.9, bx = q.x - fz * off, bz = q.z + fx * off;
      const at = (a) => ({ x: bx + fx * a, z: bz + fz * a });
      const yaw = Math.atan2(fx, fz);
      game.founder.teleport(bx, groundY(bx, bz) ?? q.y, bz, yaw);
      game.rig.yaw = yaw;
      const ped = game.peds.list.filter((x) => !x.reacting).slice(0, 3);
      [5, 7.5, 10].forEach((a, i) => { if (ped[i]) { ped[i].loiter = true; ped[i].place(at(a)); ped[i].yaw = yaw + Math.PI; } });
      const vc = game.missions.npcs.vc;
      if (vc) {
        const p = at(13), gy = groundY(p.x, p.z) ?? vc.group.position.y;
        vc.group.position.set(p.x, gy, p.z); vc.body.setTranslation({ x: p.x, y: gy + 0.9, z: p.z }, true); vc.home = { x: p.x, z: p.z };
      }
      log('P people in a row on the sidewalk ahead');
    }
    if (code === 'KeyM') {
      // kerb-lane pass: in the parked car at rest in the kerbside lane of the long 2nd St straight, its right side
      // 0.5 m off the kerb, and six people standing on the pavement beside the lane 25-60 m ahead, 0.3-2.4 m back
      // from the kerb (positions only; hold W to drive past them)
      const p = lanePoseToward(130, 38, 300, 210, 0, false);
      const yaw = Math.atan2(p.fx, p.fz);
      const n = net.nearestEdge(p.x, p.z, 40), half = n.e.half, c = net.sample(n.e, n.s, {});
      const rx = -p.fz, rz = p.fx, latC = (p.x - c.x) * rx + (p.z - c.z) * rz; // lane centre, right of the street centre
      const carOff = half - (game.parkedCar.tpl.size.x / 2 + 0.5);
      putInCar(game.parkedCar, p.x + rx * (carOff - latC), p.z + rz * (carOff - latC), yaw);
      game.rig.yaw = yaw;
      const ped = game.peds.list.filter((q) => !q.reacting).slice(0, 6);
      [[25, 0.3], [32, 0.6], [39, 1.0], [46, 1.5], [53, 1.9], [60, 2.4]].forEach(([a, back], i) => {
        if (!ped[i]) return;
        const x = c.x + p.fx * a + rx * (half + back), z = c.z + p.fz * a + rz * (half + back);
        ped[i].loiter = true; ped[i].place({ x, z }); ped[i].yaw = yaw - Math.PI / 2;
      });
      const home = ped.map((q) => ({ x: q.cur.x, z: q.cur.z }));
      for (const ms of [500, 20000]) setTimeout(() => {
        const cp = game.parkedCar.curP, h = game.parkedCar.heading(), hx = Math.sin(h), hz = Math.cos(h);
        console.error('KERBPASS ' + JSON.stringify({ car: [+cp.x.toFixed(1), +cp.z.toFixed(1)], carRc: +net.rowClearance(cp.x, cp.z).toFixed(2), half, people: ped.map((q, i) => ({ lon: +((q.cur.x - cp.x) * hx + (q.cur.z - cp.z) * hz).toFixed(1), lat: +((q.cur.x - cp.x) * -hz + (q.cur.z - cp.z) * hx).toFixed(2), rc: +net.rowClearance(q.cur.x, q.cur.z).toFixed(2), vis: q.group.visible && q.avatar.root.visible, moved: +Math.hypot(q.cur.x - home[i].x, q.cur.z - home[i].z).toFixed(2), reactions: q.reactions || 0, dodges: q.dodges || 0 })) }));
      }, ms);
    }
    if (code === 'Period') { // . : ped NavMesh A->B proof (N is the player's night toggle)
      // Ped NavMesh proof: the person nearest the founder walks to a mesh point 40-90 m away on the far side of a
      // street (so the path has to use a crossing), along a Yuka path; the path is drawn and checked point by point
      const nav = game.pedNav;
      if (!nav) { log('N ped navmesh not loaded yet'); return; }
      const f = game.founder.cur;
      const p = game.peds.list.filter((x) => x.group.visible && !x.reacting).sort((a, b) => Math.hypot(a.cur.x - f.x, a.cur.z - f.z) - Math.hypot(b.cur.x - f.x, b.cur.z - f.z))[0];
      if (!p) { log('N no pedestrian'); return; }
      const crossesRoad = (ax, az, bx, bz) => { for (let u = 0; u <= 1; u += 0.02) if (net.rowClearance(ax + (bx - ax) * u, az + (bz - az) * u) < -1) return true; return false; };
      const cands = nav.regions.filter((r) => { const d = Math.hypot(r.centroid.x - p.cur.x, r.centroid.z - p.cur.z); return d > 40 && d < 90 && game.isVisible(r.centroid.x, r.centroid.z) && net.rowClearance(r.centroid.x, r.centroid.z) > 0.5; });
      let path = null, dest = null;
      for (let k = 0; k < 60 && !path && cands.length; k++) {
        const r = cands[Math.floor(Math.random() * cands.length)];
        if (!crossesRoad(p.cur.x, p.cur.z, r.centroid.x, r.centroid.z)) continue;
        dest = r.centroid; path = game.peds.navTo(p, dest.x, dest.z);
      }
      if (!path) { log('N no destination found across a street'); return; }
      // every 0.5 m of the path: on the mesh? on a carriageway (only at crossings)? inside a building?
      let n = 0, off = 0, road = 0, bld = 0;
      for (let i = 1; i < path.pts.length; i++) {
        const a = path.pts[i - 1], b = path.pts[i], L = Math.hypot(b.x - a.x, b.z - a.z);
        for (let u = 0; u <= L; u += 0.5) {
          const x = a.x + (b.x - a.x) * (u / L || 0), z = a.z + (b.z - a.z) * (u / L || 0);
          n++; if (!pedRegionAt(nav, x, z)) off++; if (net.rowClearance(x, z) < -0.3) road++; if (net.insideBuilding(x, z, 0)) bld++;
        }
      }
      // draw it (test mode only): a lime line just above the ground
      if (game.navLine) { game.scene.remove(game.navLine); game.navLine.geometry.dispose(); }
      const v = path.pts.map((q) => new THREE.Vector3(q.x, (groundY(q.x, q.z) ?? 0) + 0.25, q.z));
      game.navLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(v), new THREE.LineBasicMaterial({ color: 0xB6F03C, depthTest: false }));
      game.navLine.renderOrder = 999; game.scene.add(game.navLine);
      const straight = Math.hypot(dest.x - p.cur.x, dest.z - p.cur.z);
      log(`N ped navmesh A->B: from ${p.cur.x.toFixed(1)},${p.cur.z.toFixed(1)} to ${dest.x.toFixed(1)},${dest.z.toFixed(1)} straight ${straight.toFixed(1)} m, path ${path.len.toFixed(1)} m, ${path.pts.length} corners, ${path.ms.toFixed(1)} ms; samples ${n}: off mesh ${off}, on carriageway ${road} (crossing), inside building ${bld}`);
      console.error(`NAVPROOF ${JSON.stringify({ from: [+p.cur.x.toFixed(1), +p.cur.z.toFixed(1)], to: [+dest.x.toFixed(1), +dest.z.toFixed(1)], straight: +straight.toFixed(1), len: +path.len.toFixed(1), corners: path.pts.length, ms: +path.ms.toFixed(1), samples: n, offMesh: off, onRoad: road, inBuilding: bld, regions: nav.regions.length, buildMs: game.pedNavMs })}`);
    }
    if (code === 'KeyB' && game.micro && game.kerbRide && (input.down('AltLeft') || input.down('AltRight'))) {
      // Alt+B: the rider kerb sweep (kerbride.js): every rideable up and down the 2nd St kerb at several speeds and
      // angles, then a parked car, a post and a shop wall that must still stop it (KERBRIDE lines)
      game.kerbRide.start();
      return;
    }
    if (code === 'KeyB' && game.micro && (input.down('ControlLeft') || input.down('ControlRight'))) {
      // Ctrl+B: kerb approach (positions only): on a bike at rest in the kerbside lane of 2nd St, 2.6 m out from the
      // kerb and angled 35 deg toward it, a clear stretch of sidewalk beyond — hold W to ride up onto it
      const kr = game.kerbRide;
      const ne = net.nearestEdge(130, 38, 40);
      kr.edge = ne.e;
      const p0 = net.sample(kr.edge, ne.s, {});
      kr.dirSign = (300 - 130) * p0.dx + (210 - 38) * p0.dz >= 0 ? 1 : -1;
      kr.s = 30;
      const a = (35 * Math.PI) / 180, lead = 2.6 / Math.sin(a);
      let K = kr.kerbAt(kr.s);
      K = kr.findSpot({ dir: 'up' }, lead, 4, K.fx * Math.cos(a) + K.rx * Math.sin(a), K.fz * Math.cos(a) + K.rz * Math.sin(a));
      if (!K) { log('Ctrl+B no clear kerb'); return; }
      const hx = K.fx * Math.cos(a) + K.rx * Math.sin(a), hz = K.fz * Math.cos(a) + K.rz * Math.sin(a), yaw = Math.atan2(hx, hz);
      const sx = K.kx - hx * lead, sz = K.kz - hz * lead;
      if (game.player.car) game.player.exitCar();
      if (game.ride.item) { const it0 = game.ride.item; game.ride.release(); game.micro.park(it0); }
      const it = game.micro.items.filter((q) => !q.ridden && q.kind === 'bike' && !q.dockRef).sort((p, q) => Math.hypot(p.x - sx, p.z - sz) - Math.hypot(q.x - sx, q.z - sz))[0];
      game.micro.relocate(it, sx, sz, yaw);
      game.ride.mount(it);
      game.rig.yaw = yaw;
      game.micro.stream(game.founder.cur, true);
      console.error(`KERBAPPROACH bike at ${sx.toFixed(1)},${sz.toFixed(1)}, kerb ${K.kx.toFixed(1)},${K.kz.toFixed(1)} rise ${(K.slab - K.road).toFixed(2)} m, 35 deg`);
      return;
    }
    if (code === 'KeyB' && game.micro) {
      // micromobility: the nearest parked e-scooter (Shift+B: kick scooter) is wheeled into the kerbside lane of the long 2nd St straight
      // (Tehama -> Folsom, a full block ahead) and the founder stands beside it on foot, facing along the lane
      // (positions only; F gets on, W rides, F hops off). Pressed again while riding: the rider is placed on the
      // sidewalk 3.2 m out from the nearest empty bike-share dock (street side), facing it — ride up and F docks it.
      if (game.ride.item) {
        const f = game.founder.cur;
        const docks = game.micro.items.filter((q) => q.kind === 'dock');
        const d = docks.filter((q) => !q.occupied)
          .sort((a, b) => Math.hypot(a.x - f.x, a.z - f.z) - Math.hypot(b.x - f.x, b.z - f.z))[0];
        if (!d) { log('B no empty bike-share dock'); return; }
        const x = d.x + d.out.x * 3.2, z = d.z + d.out.z * 3.2, yaw = Math.atan2(-d.out.x, -d.out.z);
        game.founder.teleport(x, groundY(x, z) ?? d.y, z, yaw);
        game.ride.yaw = yaw; game.ride.speed = 0; game.ride.steer = 0;
        game.rig.yaw = yaw;
        game.micro.stream(game.founder.cur, true);
        const st = game.micro.items.filter((q) => q.kind === 'dock' && Math.hypot(q.x - d.x, q.z - d.z) < 4.5);
        log(`B dock approach: empty dock at ${d.x.toFixed(1)},${d.z.toFixed(1)}`);
        console.error(`DOCKAPPROACH dock ${d.x.toFixed(1)},${d.z.toFixed(1)}; station ${st.length} docks, ${st.filter((q) => q.occupied).length} filled`);
        return;
      }
      if (game.player.car) game.player.exitCar();
      const p = lanePoseToward(130, 38, 300, 210, 0, false);
      const kind = input.down('ShiftLeft') || input.down('ShiftRight') ? 'kick' : 'escooter'; // Shift+B: a kick scooter
      const it =game.micro.items.filter((q) => !q.ridden && q.kind === kind).sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
      const yaw = Math.atan2(p.fx, p.fz);
      game.micro.relocate(it, p.x, p.z, yaw);
      const x = p.x - p.fz * 1.1 - p.fx * 0.6, z = p.z + p.fx * 1.1 - p.fz * 0.6; // on its right, a step back
      game.founder.teleport(x, groundY(x, z) ?? it.y, z, yaw);
      game.rig.yaw = yaw;
      game.micro.stream(game.founder.cur, true);
      log(`B behind the parked ${it.kind} at ${it.x.toFixed(1)},${it.z.toFixed(1)}`);
    }
    if (code === 'BracketLeft' && game.guide) game.guide.proveOneways(); // [ : wayfinding one-way audit (GUIDEPROOF line)
    if (code === 'Backslash') { // \ : kerb views (G is the loose-props car test)
      // kerb views on curved blocks (positions only): each press moves to the next spot — the parked car at rest in
      // the kerbside lane just before a bend, the founder on the pavement 9 m on, looking back at it along the kerb
      const spots = [[-44, -218, -32, -206, 'Anthony St bend'], [-80, -253, -32, -206, 'Anthony St west bend'], ...KERB_SPOTS];
      game.kerbSpot = ((game.kerbSpot ?? -1) + 1) % spots.length;
      const [x, z, hx, hz, name] = spots[game.kerbSpot];
      const p = lanePoseToward(x, z, hx, hz, 0, false);
      const yaw = Math.atan2(p.fx, p.fz);
      if (game.player.car) game.player.exitCar();
      game.parkedCar.teleport(p.x, p.z, yaw);
      const n = net.nearestEdge(p.x + p.fx * 9, p.z + p.fz * 9, 40), c = net.sample(n.e, n.s, {});
      const side = (p.x - c.x) * -c.dz + (p.z - c.z) * c.dx >= 0 ? 1 : -1, off = n.e.half + 1.4;
      const fx = c.x - c.dz * side * off, fz = c.z + c.dx * side * off;
      const back = Math.atan2(p.x - fx, p.z - fz);
      game.founder.teleport(fx, groundY(fx, fz) ?? p.y, fz, back);
      game.rig.yaw = back;
      console.error(`KERBVIEW ${game.kerbSpot} ${name}: car ${p.x.toFixed(1)},${p.z.toFixed(1)} rc ${net.rowClearance(p.x, p.z).toFixed(2)}, founder ${fx.toFixed(1)},${fz.toFixed(1)} on ${n.e.name || 'edge ' + n.e.id}`);
    }
    if (code === 'BracketRight') { // ] : car close-ups (V is the loose-props walker test)
      // car close-ups (positions and a fixed test camera only): one of each car kind (police included) parked nose to
      // tail along 2nd St through the 2nd/Folsom junction. The first six presses frame the ambulance from Folsom St at
      // eye height: 15 m and 25 m broadside, 15 m (35 deg) and 25 m (15 deg)
      // toward the front, 15 m from the rear quarter (50 deg), 8 m front three-quarter. Shift+] drops the camera back
      // to the player's.
      if (input.down('ShiftLeft') || input.down('ShiftRight')) { game.testCam = null; return; }
      const J = { x: 197.96, z: 103.34 }, n = net.nearestEdge(166, 72, 40);
      const ax = n.dx, az = n.dz, yaw = Math.atan2(ax, az);
      if (game.carRowBusy) return; // still loading the row
      if (!game.carRow) {
        const kinds = ['vintage', 'muscle', 'compact', 'suv', 'ambulance', 'taxi', 'police', 'cab', 'van', 'mini', 'kei', 'bus', 'fire'];
        game.carRowBusy = true;
        const row = [];
        for (let i = 0; i < kinds.length; i++) {
          const o = (i - 4) * 6.8, x = J.x + ax * o, z = J.z + az * o;
          const v = await Vehicle.create(game.scene, kinds[i], x, z, yaw, { paint: 0x4F8FE8, role: 'test' });
          game.vehicles.push(v); row.push(v);
        }
        game.carRow = row; game.carRowBusy = false; game.carRowShot = -1;
        // logging only: triangles drawn per car (body + 4 wheels), the livery cut of a livery body, and lamp
        // triangles per car ([head, tail], aKind 3 and 4)
        const tris = Object.fromEntries(game.carRow.map((v) => [v.kind, v.tpl.bodyGeo.attributes.position.count / 3 + 4 * (v.tpl.wheelGeo.attributes.position.count / 3)]));
        const livery = Object.fromEntries(game.carRow.filter((v) => v.tpl.bodyGeo.userData.livery).map((v) => [v.kind, v.tpl.bodyGeo.userData.livery]));
        const lamps = Object.fromEntries(game.carRow.map((v) => { const k = v.tpl.bodyGeo.attributes.aKind.array, n = [0, 0]; for (let i = 0; i < k.length; i += 3) if (k[i] === 3 || k[i] === 4) n[k[i] - 3]++; return [v.kind, n]; }));
        const sizes = Object.fromEntries(game.carRow.map((v) => [v.kind, { size: v.tpl.size.toArray().map((n) => +n.toFixed(2)), ground: +v.tpl.groundLine.toFixed(2), wheelR: +v.tpl.r.toFixed(2) }]));
        console.error('CARTRIS ' + JSON.stringify({ tris, sizes, livery, lamps }));
      }
      // [m, deg toward the front, row slot framed]; 25 m at 35 deg is inside a corner block. Presses 1-6: the
      // ambulance (slot 4); 7-9: robotaxi, police and cab side by side (slot 6, the police car), broadside 16 m,
      // front quarter 12 m, rear quarter 15 m; 10-11: the other kinds (vintage..suv, then van and mini) at 16 m.
      // The camera stands in Folsom St, so the row slides along 2nd St to put the framed slot at the junction.
      const shots = [[15, 0, 4], [25, 0, 4], [15, 35, 4], [25, 15, 4], [15, -50, 4], [8, 35, 4],
        [16, 0, 6], [12, 35, 6], [15, -50, 6], [16, 0, 1.5], [14, 0, 8.5], [16, 0, 10], [20, 20, 11], [16, 20, 12]];
      const [D, deg, slot] = shots[(game.carRowShot = (game.carRowShot + 1) % shots.length)];
      // the whole row back in its slots (traffic shunts it between presses)
      game.carRow.forEach((v, i) => v.teleport(J.x + ax * (i - slot) * 13, J.z + az * (i - slot) * 13, yaw));
      const amb = { curP: { x: J.x, y: game.carRow[Math.round(slot)].curP.y, z: J.z } }; // aim point: the framed slot
      // the side of the row that looks down Folsom (carriageway, not a facade)
      let sx = -az, sz = ax;
      if (net.rowClearance(J.x + sx * 20, J.z + sz * 20) > net.rowClearance(J.x - sx * 20, J.z - sz * 20)) { sx = -sx; sz = -sz; }
      const a = (deg * Math.PI) / 180, dx = sx * Math.cos(a) + ax * Math.sin(a), dz = sz * Math.cos(a) + az * Math.sin(a);
      const cx = J.x + dx * D, cz = J.z + dz * D, cy = (groundY(cx, cz, amb.curP.y + 2, 4) ?? amb.curP.y) + 1.7; // street level, never a roof
      if (game.player.car) game.player.exitCar();
      game.founder.teleport(cx + dx * 3, groundY(cx + dx * 3, cz + dz * 3) ?? cy - 1.7, cz + dz * 3, 0); // streams the area, out of shot
      game.testCam = (cam) => { cam.position.set(cx, cy, cz); cam.lookAt(amb.curP.x, amb.curP.y + 1.1, amb.curP.z); cam.updateMatrixWorld(); };
      log(`] car row: ${slot === 4 ? 'ambulance' : slot === 6 ? 'taxi/police/cab' : 'row slot ' + slot} from ${D} m, ${deg} deg off broadside (camera ${cx.toFixed(1)},${cz.toFixed(1)})`);
    }
    if (code === 'Backquote' && game.carRow) { // ` : brake-light views of the ] car row (state and camera only)
      // each press: the next car of the row from its rear quarter (7 m, 40 deg off its tail, street side), every car
      // of the row with its brake lamps on (the brake uniform set after the cars' own render, as a braking car has)
      const J = { x: 197.96, z: 103.34 }, n = net.nearestEdge(166, 72, 40), ax = n.dx, az = n.dz, yaw = Math.atan2(ax, az);
      game.carRow.forEach((v, i) => v.teleport(J.x + ax * (i - 4) * 6.8, J.z + az * (i - 4) * 6.8, yaw));
      const order = [5, 6, 7, 3, 8, 2, 0, 1, 9, 4]; // taxi, police, cab first, then suv, van, compact, vintage, muscle, mini, ambulance
      const car = game.carRow[order[(game.brakeShot = ((game.brakeShot ?? -1) + 1) % order.length)]];
      let sx = -az, sz = ax;
      if (net.rowClearance(J.x + sx * 20, J.z + sz * 20) > net.rowClearance(J.x - sx * 20, J.z - sz * 20)) { sx = -sx; sz = -sz; }
      const a = (40 * Math.PI) / 180, dx = -ax * Math.cos(a) + sx * Math.sin(a), dz = -az * Math.cos(a) + sz * Math.sin(a);
      const cx = car.curP.x + dx * 7, cz = car.curP.z + dz * 7, cy = (groundY(cx, cz, car.curP.y + 2, 4) ?? car.curP.y) + 1.3;
      if (game.player.car) game.player.exitCar();
      game.founder.teleport(cx + dx * 3, groundY(cx + dx * 3, cz + dz * 3) ?? cy - 1.3, cz + dz * 3, 0);
      game.testCam = (cam) => {
        for (const v of game.carRow) v.mat.userData.uBrake.value = 1;
        cam.position.set(cx, cy, cz); cam.lookAt(car.curP.x, car.curP.y + 0.8, car.curP.z); cam.updateMatrixWorld();
      };
      log(`\` brake view: ${car.kind} rear quarter, 7 m`);
    }
    // crowd on the NavMesh: ; prints the planner / walk-audit counters (logging only); ' sets every storefront
    // loiterer walking too (state only), so all 28 people are mesh walkers for a frame-time measurement
    if (code === 'Semicolon') { // ; (G is the loose-props car test)
      game.peds.dumpNavStats();
      // and every crowd walker's current mesh path drawn as one lime line set, 0.3 m above the ground (test only)
      if (game.crowdLines) { game.scene.remove(game.crowdLines); game.crowdLines.geometry.dispose(); }
      const v = [];
      for (const p of game.peds.list) {
        if (!p.nav) continue;
        const q = p.nav.pts.slice(p.nav.i - 1);
        for (let i = 1; i < q.length; i++) for (const a of [q[i - 1], q[i]]) v.push(new THREE.Vector3(a.x, (groundY(a.x, a.z) ?? 0) + 0.3, a.z));
      }
      game.crowdLines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(v), new THREE.LineBasicMaterial({ color: 0xB6F03C }));
      game.scene.add(game.crowdLines);
    }
    if (code === 'Minus' && (input.down('AltLeft') || input.down('AltRight'))) { // Alt+- : spawn kerb corners (logging + a test camera)
      // Shift+Alt+- back to the player's camera
      if (input.down('ShiftLeft') || input.down('ShiftRight')) { game.testCam = null; return; }
      // KERBMAP: ground height (cm over the spot's centre) on a 0.25 m grid 4 x 4 m round the kerb corners walkers
      // rode by spawn (! = off the ped mesh); KERBHEIGHTS: street centreline ground vs streets.json y, kerb heights
      for (const [x0, z0] of [[-25.5, -128], [-32, -121], [-11.9, -121], [-7, -117], [14, -87.5], [23, -82.5], [-19, -131]]) {
        const rows = [], base = groundY(x0, z0, 50, 100);
        for (let dz = -2; dz <= 2.001; dz += 0.25) {
          let r = '';
          for (let dx = -2; dx <= 2.001; dx += 0.25) {
            const g = groundY(x0 + dx, z0 + dz, base + 2, 4);
            const on = pedRegionAt(game.pedNav, x0 + dx, z0 + dz) ? '' : '!';
            r += (g === null ? '  ?' : String(Math.round((g - base) * 100)).padStart(3)) + (on || ' ');
          }
          rows.push(`${(z0 + dz).toFixed(2)} ${r}`);
        }
        console.error(`KERBMAP ${x0},${z0} base ${base?.toFixed(3)} cm, x ${x0 - 2}..${x0 + 2} step 0.25, ! off mesh, rc ${net.rowClearance(x0, z0).toFixed(2)}\n` + rows.join('\n'));
      }
      // citywide: street centreline ground vs the streets.json y, and kerb heights (slab 0.4 m in, road 0.4 m out)
      const hist = (a) => { const s = [...a].sort((p, q) => p - q), q = (f) => +s[Math.min(s.length - 1, Math.floor(s.length * f))].toFixed(3); return { n: s.length, p01: q(0.01), p10: q(0.1), p50: q(0.5), p90: q(0.9), p99: q(0.99) }; };
      const dc = [], kh = [], near = [];
      for (const e of net.edges) {
        for (let s = 2; s < e.len - 2; s += 4) {
          const p = net.sample(e, s, {}), g = groundY(p.x, p.z, p.y + 5, 10);
          if (g === null) continue;
          dc.push(g - p.y);
          for (const side of [1, -1]) {
            const nx = -p.dz * side, nz = p.dx * side, L = e.half;
            const slab = groundY(p.x + nx * (L + 0.4), p.z + nz * (L + 0.4), g + 1, 2), road = groundY(p.x + nx * (L - 0.4), p.z + nz * (L - 0.4), g + 1, 2);
            if (slab === null || road === null || slab - road < 0.05) continue;
            kh.push(slab - road);
            if (Math.hypot(p.x + 20, p.z - -120) < 60) near.push(slab - road);
          }
        }
      }
      console.error('KERBHEIGHTS ' + JSON.stringify({ centreGroundMinusStreetY: hist(dc), kerb: hist(kh), kerbNearSpawn: hist(near), over20: kh.filter((h) => h > 0.2).length }));
      // the 2nd St corner at (-25.5, -128) seen from the crossing, 3.5 m off at knee-to-eye height
      const cx = -22.6, cz = -126.2, cy = (groundY(cx, cz, 20, 40) ?? 7.2) + 1.3;
      if (game.player.car) game.player.exitCar();
      game.founder.teleport(-20.5, groundY(-20.5, -124, 20, 40) ?? 7.2, -124, 0); // streams the area, out of shot
      game.testCam = (cam) => { cam.position.set(cx, cy, cz); cam.lookAt(-25.5, cy - 1.2, -128.2); cam.updateMatrixWorld(); };
      return;
    }
    if (code === 'Minus') { // - : kerb step view (positions and a mesh path only)
      // the crossing nearest the founder (ahead of them first): a pedestrian 2.5 m out in the road walks a NavMesh
      // path up the kerb onto the sidewalk; the founder stands on the sidewalk 3.5 m on and 2.2 m aside, facing the kerb
      const nav = game.pedNav, f = game.founder.cur;
      if (!nav) { log('- ped navmesh not loaded yet'); return; }
      const crossings = game.peds.graph.edges.filter((e) => e.crossing && e.len > 6)
        .map((e) => ({ e, d: Math.hypot(e.pts[0].x - f.x, e.pts[0].z - f.z) })).sort((a, b) => a.d - b.d).slice(0, 12);
      for (const { e } of crossings) {
        for (const end of [0, e.pts.length - 1]) {
          // from the crossing's middle toward this end: the first rise of 0.08 m or more is the kerb
          const mid = game.peds.graph.sample(e, e.len / 2, {}), b = e.pts[end];
          let dx = b.x - mid.x, dz = b.z - mid.z; const L = Math.hypot(dx, dz); dx /= L; dz /= L;
          const g0 = groundY(mid.x, mid.z, 20, 40);
          let k = null;
          for (let s = 0; s < L + 3 && g0 !== null; s += 0.05) { const g = groundY(mid.x + dx * s, mid.z + dz * s, g0 + 2, 4); if (g !== null && g - g0 > 0.08 && g - g0 < 0.35) { k = s; break; } }
          if (k === null) continue;
          const kx = mid.x + dx * k, kz = mid.z + dz * k;
          const p = game.peds.list.filter((q) => q.group.visible && !q.reacting).sort((a, c) => Math.hypot(a.cur.x - kx, a.cur.z - kz) - Math.hypot(c.cur.x - kx, c.cur.z - kz))[0];
          if (!p) { log('- no pedestrian'); return; }
          p.place({ x: kx - dx * 2.5, z: kz - dz * 2.5 }); p.yaw = Math.atan2(dx, dz); p.loiter = false; p.pauseT = 0;
          if (!game.peds.navTo(p, kx + dx * 3, kz + dz * 3)) continue;
          const fx = kx + dx * 3.5 - dz * 2.2, fz = kz + dz * 3.5 + dx * 2.2, back = Math.atan2(kx - fx, kz - fz);
          if (game.player.car) game.player.exitCar();
          game.founder.teleport(fx, groundY(fx, fz) ?? g0, fz, back);
          game.rig.yaw = back;
          console.error(`KERBSTEP view: kerb at ${kx.toFixed(1)},${kz.toFixed(1)} rise ${(groundY(kx + dx * 0.4, kz + dz * 0.4, g0 + 2, 4) - g0).toFixed(2)} m; walker from ${p.cur.x.toFixed(1)},${p.cur.z.toFixed(1)}`);
          // their trace every 50 ms for 4 s, relative to the road: distance past the kerb line, body feet, visual feet
          const tr = [], t0 = performance.now(), iv = setInterval(() => {
            tr.push([+((p.cur.x - kx) * dx + (p.cur.z - kz) * dz).toFixed(2), +(p.cur.y - g0).toFixed(3), +(p.group.position.y - g0).toFixed(3), p.grounded ? 1 : 0, p.kstep ? 1 : 0]);
            if (performance.now() - t0 > 4000) { clearInterval(iv); console.error('KERBSTEP trace [past kerb m, feet, visual, grounded, stepping] ' + JSON.stringify(tr)); }
          }, 50);
          return;
        }
      }
      log('- no crossing kerb found near the founder');
    }
    if (code === 'Quote') { // ' (T is the loose-props trash-can test)
      let n = 0;
      for (const p of game.peds.list) if (p.loiter && !p.reacting) { p.rejoin = true; p.restYaw = undefined; n++; } // onto the nearest sidewalk line, walking
      log(`' ${n} loiterers walking`);
    }
    if (code === 'Equal') { // = : police car close-up (positions and a test camera only); Shift+= back to the player's camera
      if (input.down('ShiftLeft') || input.down('ShiftRight')) { game.testCam = null; return; }
      // during a chase (e.g. after key 2): a camera riding 9 m ahead of and beside the nearest police responder,
      // looking back at it (the chase cam only ever looks forward, away from the pursuers)
      // Otherwise presses alternate: the parked close-up below, then the traffic patrol car (if one is out) seen the
      // same way while its lane AI drives it
      const ride = (car, ahead) => (cam) => {
        const h = car.heading(), fx = Math.sin(h), fz = Math.cos(h), p = car.group.position;
        cam.position.set(p.x + fx * ahead + fz * 3.5, p.y + 2.4, p.z + fz * ahead - fx * 3.5);
        cam.lookAt(p.x, p.y + 0.9, p.z); cam.updateMatrixWorld();
      };
      const chaser = game.heat.pursuers.find((v) => v.kind === 'police');
      if (chaser) {
        game.testCam = ride(chaser, 9);
        console.error(`COPVIEW police responder in view; pursuers: ${game.heat.pursuers.map((v) => v.kind).join(', ')}`);
        return;
      }
      const patrol = game.vehicles.find((v) => v.kind === 'police' && v.role === 'traffic' && v.ai);
      game.copShot = (game.copShot || 0) + 1;
      if (patrol && game.copShot % 2 === 0) {
        game.testCam = ride(patrol, -10); // behind it, looking down the street it drives
        console.error(`COPVIEW traffic patrol car on ${patrol.ai.e.name || 'edge ' + patrol.ai.e.id}, ${patrol.speed.toFixed(1)} m/s under lane AI`);
        return;
      }
      const J = { x: 197.96, z: 103.34 }, n = net.nearestEdge(166, 72, 40);
      const ax = n.dx, az = n.dz, yaw = Math.atan2(ax, az);
      if (!game.copCar) {
        game.copCar = await Vehicle.create(game.scene, 'police', J.x - ax * 20, J.z - az * 20, yaw, { role: 'test' });
        game.vehicles.push(game.copCar);
        // logging only: the police template's triangles and wheel fit
        const t = game.copCar.tpl, b = new THREE.Box3().setFromBufferAttribute(t.wheelGeo.attributes.position);
        console.error('COPCAR ' + JSON.stringify({ body: t.bodyGeo.attributes.position.count / 3, wheel: t.wheelGeo.attributes.position.count / 3, r: +t.r.toFixed(3), halfTrack: +t.halfTrack.toFixed(3), frontZ: +t.frontZ.toFixed(3), rearZ: +t.rearZ.toFixed(3), size: t.size.toArray().map((x) => +x.toFixed(2)), wheelBox: [...b.min.toArray(), ...b.max.toArray()].map((x) => +x.toFixed(3)) }));
      }
      const cop = game.copCar;
      cop.teleport(J.x - ax * 20, J.z - az * 20, yaw);
      // 9 m off its front three-quarter, on the carriageway side (not a facade), eye height
      let sx = -az, sz = ax;
      if (net.rowClearance(cop.curP.x + sx * 12, cop.curP.z + sz * 12) > net.rowClearance(cop.curP.x - sx * 12, cop.curP.z - sz * 12)) { sx = -sx; sz = -sz; }
      const a = (40 * Math.PI) / 180, dx = sx * Math.cos(a) + ax * Math.sin(a), dz = sz * Math.cos(a) + az * Math.sin(a);
      const cx = cop.curP.x + dx * 9, cz = cop.curP.z + dz * 9, cy = (groundY(cx, cz, cop.curP.y + 2, 4) ?? cop.curP.y) + 1.7;
      if (game.player.car) game.player.exitCar();
      game.founder.teleport(cx + dx * 3, groundY(cx + dx * 3, cz + dz * 3) ?? cy - 1.7, cz + dz * 3, 0); // streams the area, out of shot
      game.testCam = (cam) => { cam.position.set(cx, cy, cz); cam.lookAt(cop.curP.x, cop.curP.y + 0.8, cop.curP.z); cam.updateMatrixWorld(); };
      log(`= police car close-up (camera ${cx.toFixed(1)},${cz.toFixed(1)})`);
    }
    if (code === 'End') { // End : hydrant eye gate (camera only), 2 m from the nearest kerbside hydrant (Shift+End 1 m, Alt+End back to the player's camera)
      if (input.down('AltLeft') || input.down('AltRight')) { game.testCam = null; return; }
      const D = input.down('ShiftLeft') || input.down('ShiftRight') ? 1 : 2, f = game.founder;
      let it = null, bd = 1e9;
      for (const q of game.props.P.hydrant || []) {
        const d = Math.hypot(q.x - f.cur.x, q.z - f.cur.z);
        if (d < bd && !q.knocked) { bd = d; it = q; }
      }
      if (!it) return;
      // along the sidewalk (street direction), so the kerb-facing ports are seen side-on
      const e = net.nearestEdge(it.x, it.z, 40), gy = groundY(it.x, it.z) ?? 0;
      if (!e) { log(`End: no street within 40 m of the hydrant at ${it.x.toFixed(1)},${it.z.toFixed(1)}`); return; }
      const cx = it.x - e.dx * D, cz = it.z - e.dz * D, cy = (groundY(cx, cz) ?? gy) + 1.6;
      if (game.player.car) game.player.exitCar();
      f.teleport(cx - e.dx * 3, groundY(cx - e.dx * 3, cz - e.dz * 3) ?? gy, cz - e.dz * 3, 0); // streams the area, out of shot
      game.testCam = (cam) => { cam.position.set(cx, cy, cz); cam.lookAt(it.x, gy + 0.4, it.z); cam.updateMatrixWorld(); };
      log(`End hydrant ${D} m eye view at ${it.x.toFixed(1)},${it.z.toFixed(1)}`);
    }
    if (code === 'Home') try { mantleSetup(game, input.down('ShiftLeft') || input.down('ShiftRight') ? 'tight' : input.down('AltLeft') || input.down('AltRight') ? 'car' : input.down('ControlLeft') || input.down('ControlRight') ? 'here' : 'clean'); } catch (e) { console.error('MANTLESETUP ' + e.stack); }
    if (code === 'Digit0' && game.selftest) game.selftest();
    const alt = input.down('AltLeft') || input.down('AltRight');
    if (code === 'Digit9' && alt) {
      // Alt+9: watch a right turn. A fixed camera above the junction of the nearest traffic car 12-45 m short of a
      // right turn (render only: positions nothing), looking across the box at the street it turns into
      let best = null;
      for (const v of game.vehicles) {
        const ai = v.ai, nx = ai && ai.next;
        if (v.role !== 'traffic' || !nx || !ai.path) continue;
        const toNode = ai.e.len - ai.s;
        if (toNode < 12 || toNode > 45) continue;
        const a = net.lanePose(ai.e, ai.dir, 0, ai.e.len - 0.5, {}), b = net.lanePose(nx.e, nx.dir, 0, 0.5, {});
        if (a.fx * b.fz - a.fz * b.fx < 0.7) continue; // not a right turn
        const d = Math.hypot(v.curP.x - game.camera.position.x, v.curP.z - game.camera.position.z);
        if (!best || d < best.d) best = { v, d, node: ai.dir > 0 ? ai.e.to : ai.e.from, a, b };
      }
      if (!best) { log('Alt+9 no right-turner in range'); return; }
      const np = net.nodePos(best.node), { a, b } = best;
      // above the corner behind the turner's approach, looking at the mouth of the street it enters
      const cx = np.x - a.fx * 9 - b.fx * 6, cz = np.z - a.fz * 9 - b.fz * 6, cy = np.y + 15;
      const lx = np.x + b.fx * 6, lz = np.z + b.fz * 6;
      game.testCam = (cam) => { cam.position.set(cx, cy, cz); cam.lookAt(lx, np.y, lz); cam.updateMatrixWorld(); };
      log(`Alt+9 right turn watch: node ${np.x.toFixed(1)},${np.z.toFixed(1)} car ${best.v.kind} on ${best.v.ai.e.name} -> ${best.v.ai.next.e.name}`);
      console.error(`TURNCAM node ${np.x.toFixed(1)},${np.z.toFixed(1)} ${best.v.ai.e.name} -> ${best.v.ai.next.e.name} toNode ${(best.v.ai.e.len - best.v.ai.s).toFixed(1)}`);
      return;
    }
    if (code === 'Digit9' && game.telemetry) game.telemetry.toggle(); // logging only: motion/pursuit lines
  });
}

// Home (+ Shift / Alt / Ctrl): mantle proof scenes (positions only, nothing tuned). Scans the ground within 30 m of
// where the founder stood at the first press for a flat standing spot 1.1-1.6 m in front of a solid face
// (STATIC/WALK/PROP) whose top is 0.35-1.0 m up, and puts the founder there facing it (each press: the next spot).
//   Home        a clean ledge: the standing capsule fits on the top
//   Shift+Home  a tight ledge: the old mantle's single down ray and single headroom ray pass, but a capsule standing
//               where the old pull-up put it would overlap something (a wall or prop just past the top)
//   Alt+Home    the parked car side-on, 2.3 m from its centreline, the founder facing it (key 1's car and street)
//   Ctrl+Home   no placement: the probe alone where the founder stands (jump height and take-off/landing points)
// Then, 4 s later, a probe logs one console.error line (MANTLEPROBE: the scene, the mantle start/end, the deepest
// overlap of the founder's capsule with any solid, cars included, over those 4 s, and where the feet came to rest;
// the screenshot harness keeps only the first 10 console lines). Logging only.
function mantleSetup(game, kind) {
  const f = game.founder, R = phys.R;
  const SOLID = G.STATIC | G.WALK | G.PROP | G.BOUNDARY, LEDGE = G.STATIC | G.WALK | G.PROP;
  const cap = new R.Capsule(0.6, 0.3), rot = { x: 0, y: 0, z: 0, w: 1 };
  const overlaps = (x, cy, z, mask) => {
    let n = 0;
    phys.world.intersectionsWithShape({ x, y: cy, z }, rot, cap, () => { n++; return true; }, undefined, groups(ALL, mask), f.collider);
    return n;
  };
  if (game.player.car) game.player.exitCar();
  let yaw, scene = '';
  if (kind === 'here') {
    yaw = game.rig.yaw;
    scene = `here: founder ${f.cur.x.toFixed(2)},${f.cur.y.toFixed(3)},${f.cur.z.toFixed(2)}`;
  } else if (kind === 'car') {
    const n = game.net.nearestEdge(130, 38, 40);
    const fwd = (300 - 130) * n.dx + (210 - 38) * n.dz >= 0;
    const p = game.net.lanePose(n.e, n.e.oneway || fwd ? 1 : -1, 0, Math.max(1, n.e.oneway || fwd ? n.s : n.e.len - n.s), {});
    const car = game.parkedCar;
    car.teleport(p.x, p.z, Math.atan2(p.fx, p.fz));
    const lx = -p.fz, lz = p.fx, fx = p.x - lx * 2.3, fz = p.z - lz * 2.3;
    yaw = Math.atan2(lx, lz);
    f.teleport(fx, groundY(fx, fz) ?? p.y, fz, yaw);
    const cy = (groundY(p.x, p.z) ?? 0) + 3, ct = rayToi(p.x, cy, p.z, 0, -1, 0, 4, G.CAR);
    scene = (`car: founder ${fx.toFixed(2)},${fz.toFixed(2)} facing the parked car's side; car collider top ${ct < 0 ? 'n/a' : (cy - ct).toFixed(3)}, road ${(cy - 3).toFixed(3)}`);
  } else {
    const o = game.mantleOrigin || (game.mantleOrigin = { x: f.cur.x, y: f.cur.y, z: f.cur.z });
    const found = [];
    for (let gx = -30; gx <= 30; gx += 0.5) for (let gz = -30; gz <= 30; gz += 0.5) {
      const sx = o.x + gx, sz = o.z + gz;
      const gy = groundY(sx, sz, o.y + 4, 12);
      if (gy === null) continue;
      const tt = rayToi(sx, gy + 2, sz, 0, -1, 0, 2.2, SOLID);
      if (tt < 0 || Math.abs(gy + 2 - tt - gy) > 0.03 || overlaps(sx, gy + 0.94, sz, SOLID | G.CAR)) continue;
      for (let a = 0; a < 8; a++) {
        const dx = Math.sin((a * Math.PI) / 4), dz = Math.cos((a * Math.PI) / 4);
        const h = rayToi(sx, gy + 0.3, sz, dx, 0, dz, 1.6, SOLID);
        if (h < 1.1) continue;
        if (overlaps(sx + dx * (h - 0.4), gy + 0.97, sz + dz * (h - 0.4), SOLID | G.CAR)) continue; // run-up clear
        const px = sx + dx * (h + 0.38), pz = sz + dz * (h + 0.38), from = gy + 1.3;
        const toi = rayToi(px, from, pz, 0, -1, 0, 1.3, LEDGE);
        if (toi < 0) continue;
        const top = from - toi, rise = top - gy;
        if (rise < 0.35 || rise > 1.0) continue;
        if (rayToi(px, top + 0.05, pz, 0, 1, 0, 1.8, LEDGE) >= 0) continue; // the old headroom ray would refuse it
        const over = overlaps(px, top + 0.94, pz, SOLID);
        if ((kind === 'tight') !== (over > 0)) continue;
        if (kind === 'clean') { // a top at least capsule-wide: same height 0.25 m either side and 0.25 m further in
          const ok = [[-dz, dx], [dz, -dx], [dx, dz]].every(([ox, oz]) => {
            const t2 = rayToi(px + ox * 0.25, from, pz + oz * 0.25, 0, -1, 0, 1.3, LEDGE);
            return t2 >= 0 && Math.abs(from - t2 - top) < 0.05;
          });
          if (!ok) continue;
        }
        found.push({ sx, sz, gy, yaw: Math.atan2(dx, dz), h, top, rise, px, pz, d: Math.hypot(gx, gz) });
      }
    }
    found.sort((a, b) => a.d - b.d);
    // one spot per ledge: drop spots within 2 m of a nearer one
    const spots = found.filter((s, i) => !found.slice(0, i).some((t) => Math.hypot(t.sx - s.sx, t.sz - s.sz) < 2));
    if (!spots.length) { console.error(`MANTLESCENE ${kind}: none within 30 m`); return; }
    game.mantleIdx = game.mantleIdx || {};
    const i = (game.mantleIdx[kind] = ((game.mantleIdx[kind] ?? -1) + 1) % spots.length), s = spots[i];
    yaw = s.yaw;
    f.teleport(s.sx, s.gy, s.sz, yaw);
    scene = (`${kind} #${i}/${spots.length}: stand ${s.sx.toFixed(2)},${s.gy.toFixed(2)},${s.sz.toFixed(2)} face ${s.h.toFixed(2)} m ahead, top ${s.top.toFixed(3)} (rise ${s.rise.toFixed(2)}), old probe point ${s.px.toFixed(2)},${s.pz.toFixed(2)}`);
  }
  game.rig.yaw = yaw;
  // probe: mantle start/end and the deepest capsule overlap with any solid (cars included), sampled every 16 ms
  clearInterval(game.mantleProbe);
  const t0 = performance.now();
  let was = null, maxPen = 0, penGroups = 0, started = null, peakY = -1e9, gr = f.grounded, off = null;
  const y0 = f.cur.y;
  const pen = () => {
    const t = f.body.translation();
    let d = 0, g2 = 0;
    phys.world.intersectionsWithShape(t, rot, cap, (c) => {
      const sc = c.contactCollider(f.collider, 0);
      if (sc && -sc.distance > d) { d = -sc.distance; g2 = c.collisionGroups() >>> 16; }
      return true;
    }, undefined, groups(ALL, SOLID | G.CAR), f.collider);
    return [d, g2];
  };
  game.mantleProbe = setInterval(() => {
    const ms = Math.round(performance.now() - t0);
    const [d, g2] = pen();
    if (d > maxPen) { maxPen = d; penGroups = g2; }
    peakY = Math.max(peakY, f.cur.y);
    if (f.mantle && !was) { started = ms; scene += ` | start t=${ms}ms feet ${f.cur.y.toFixed(3)}`; }
    if (!f.mantle && was) scene += (` | end t=${ms}ms (${ms - started} ms) ${f.mantleResult || ''} feet ${f.cur.y.toFixed(3)} pen ${d.toFixed(3)}`);
    was = f.mantle;
    // take-off and landing points (grounded edges), for jump height and length
    if (gr && !f.grounded) { off = { x: f.cur.x, y: f.cur.y, z: f.cur.z }; scene += ` | off t=${ms}ms at ${off.x.toFixed(2)},${off.y.toFixed(3)},${off.z.toFixed(2)}`; }
    if (!gr && f.grounded) scene += ` | land t=${ms}ms at ${f.cur.x.toFixed(2)},${f.cur.y.toFixed(3)},${f.cur.z.toFixed(2)}${off ? ` (${Math.hypot(f.cur.x - off.x, f.cur.z - off.z).toFixed(2)} m from take-off)` : ''}`;
    gr = f.grounded;
    if (ms > 4000) {
      clearInterval(game.mantleProbe);
      const c = f.cur, under = rayToi(c.x, c.y + 0.5, c.z, 0, -1, 0, 3, SOLID | G.CAR, f.collider);
      const line = `MANTLEPROBE ${scene} | final: mantle ${started === null ? 'never started' : 'at ' + started + 'ms'}, feet ${c.x.toFixed(2)},${c.y.toFixed(3)},${c.z.toFixed(2)} (peak ${peakY.toFixed(3)}, ${(peakY - y0).toFixed(3)} over the start), solid top under feet ${under < 0 ? 'n/a' : (c.y + 0.5 - under).toFixed(3)}, grounded ${f.grounded}, pen now ${d.toFixed(3)}, max pen over 4 s ${maxPen.toFixed(3)} m (groups ${penGroups})`;
      console.error(line);
      // the same line on screen, so the end shot carries its own numbers
      let el = document.getElementById('mantleprobe');
      if (!el) { el = document.createElement('div'); el.id = 'mantleprobe'; el.style.cssText = 'position:fixed;left:8px;bottom:8px;right:8px;z-index:99;font:12px monospace;color:#fff;background:rgba(0,0,0,.7);padding:6px;white-space:pre-wrap'; document.body.appendChild(el); }
      el.textContent = line.replace(/ \| /g, '\n');
    }
  }, 16);
}
