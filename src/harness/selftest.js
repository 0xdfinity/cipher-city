// Self-test (test mode, key 0): measures invariants on the live scene and reports
// console.error('SELFTEST FAIL <name>: <measured> vs <target>') per failure. Measures only — never changes state.
// Passive monitors (founder walking soles/head, ped stride) accumulate during normal play.
import * as THREE from 'three';
import { Founder } from '../entities/founder.js';
import { CameraRig } from '../systems/camera.js';
import { groundY, rayToi, G } from '../core/physics.js';
import { realGround } from '../world/streetmesh.js';

const _v = new THREE.Vector3();

export function installSelfTest(game) {
  const mon = { walkSole: [], walkHead: [], stride: [], strideExp: [], walkT: 0, plants: new Map() };
  game.selfMon = mon;
  // passive per-frame monitors
  const tick = () => {
    const f = game.founder;
    if (f.enabled && !f.ride && f.speed > 0.9 && f.speed < 2.0 && f.grounded) { // walking (not riding a bike)
      mon.walkT += 1 / 60;
      if (mon.walkT > 3) {
        const gy = groundY(f.cur.x, f.cur.z, f.cur.y + 2, 4);
        const sole = f.avatar.soleWorldY();
        if (gy !== null) mon.walkSole.push(sole - gy);
        mon.walkHead.push((f.avatar.headWorldY() - f.cur.y) / f.avatar.rt.headRest);
        if (mon.walkSole.length > 300) { mon.walkSole.shift(); mon.walkHead.shift(); }
      }
    } else mon.walkT = 0;
    // stride on walking pedestrians: distance between successive plants of the left toe
    for (const p of game.peds ? game.peds.list : []) {
      if (!p.group.visible || !p.avatar.root.visible || !p.planar || p.planar < 0.9) continue;
      const toe = p.avatar.bones.Bip01_L_Toe0.getWorldPosition(_v);
      const h = toe.y - p.cur.y - p.avatar.rt.toeRest;
      let st = mon.plants.get(p);
      if (!st) { st = { swing: false, last: null, lastT: 0 }; mon.plants.set(p, st); }
      const now = performance.now() / 1000;
      if (h > 0.06) st.swing = true;
      else if (st.swing && h < 0.025) {
        st.swing = false;
        if (st.last && now - st.lastT < 2.5) {
          // expected = how far the body actually travelled during that cycle (no foot sliding => equal)
          mon.stride.push(Math.hypot(toe.x - st.last.x, toe.z - st.last.z)); mon.strideExp.push(Math.hypot(p.cur.x - st.body.x, p.cur.z - st.body.z));
          if (mon.stride.length > 60) { mon.stride.shift(); mon.strideExp.shift(); }
        }
        st.last = { x: toe.x, z: toe.z }; st.lastT = now; st.body = { x: p.cur.x, z: p.cur.z };
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  game.selftest = () => {
    const fails = [], vals = {};
    const fail = (name, measured, target) => { fails.push(name); console.error(`SELFTEST FAIL ${name}: ${measured} vs ${target}`); };
    const net = game.net;
    // 1. traffic side (two-way streets): lane vehicles right of their direction of travel
    let worstSide = Infinity, nSide = 0;
    for (const v of game.vehicles) {
      if (!v.ai || v.role !== 'traffic') continue;
      const ai = v.ai, e = ai.e;
      if (e.oneway) continue;
      const r0 = net.nodeR.get(e.from) || 0, r1 = net.nodeR.get(e.to) || 0;
      const sd = ai.dir > 0 ? ai.s : e.len - ai.s;
      if (sd < r0 + 4 || sd > e.len - r1 - 4) continue; // inside an intersection
      const q = net.sample(e, sd, {});
      const fx = q.dx * ai.dir, fz = q.dz * ai.dir;
      const h = v.heading();
      if (Math.sin(h) * fx + Math.cos(h) * fz < 0.8) continue; // mid-manoeuvre
      const right = (v.curP.x - q.x) * -fz + (v.curP.z - q.z) * fx;
      if (right < worstSide) vals.sideWorst = `${e.name || 'unnamed'} lanes ${e.lanes} right ${right.toFixed(2)}`;
      worstSide = Math.min(worstSide, right); nSide++;
    }
    vals.trafficSide = nSide ? +worstSide.toFixed(2) : 'n/a';
    if (nSide && worstSide <= 0) fail('traffic_side', `min lateral ${worstSide.toFixed(2)} m`, '> 0 m (right of travel)');
    // 2. grounding: vehicles resting on wheels
    let tyre = 0, floor = 0, nv = 0;
    for (const v of game.vehicles) {
      if (v.wheelsInContact() < 4) continue;
      const lv = v.body.linvel();
      if (Math.hypot(lv.x, lv.y, lv.z) > 0.5) continue; // grounding is an at-rest invariant: queued traffic creeps, and a moving car rides its suspension
      for (let i = 0; i < 4; i++) { const g = v.tyreGap(i); if (g !== null && Math.abs(g) > tyre) { tyre = Math.abs(g); vals.tyreWorst = `${v.role}/${v.kind} wheel ${i} at ${v.curP.x.toFixed(0)},${v.curP.z.toFixed(0)}`; } }
      const fg = v.floorGapContact(); if (fg !== null && Math.abs(fg) > floor) { floor = Math.abs(fg); vals.floorWorst = `${v.role}/${v.kind} speed ${v.speed.toFixed(1)}`; }
      nv++;
    }
    vals.tyreGap = +tyre.toFixed(3); vals.floorGap = +floor.toFixed(3); vals.vehiclesMeasured = nv;
    if (tyre > 0.03) fail('tyre_gap', `${tyre.toFixed(3)} m (${vals.tyreWorst})`, '<= 0.03 m');
    if (floor > 0.05) fail('body_floor', `${floor.toFixed(3)} m`, '<= 0.05 m');
    // founder (at rest or current) + pedestrians
    const f = game.founder;
    if (f.enabled) {
      const gy = groundY(f.cur.x, f.cur.z, f.cur.y + 2, 4);
      const e = f.avatar.soleWorldY() - gy;
      vals.founderSole = +e.toFixed(3);
      if (Math.abs(e) > 0.03) fail('founder_sole', `${e.toFixed(3)} m`, '±0.03 m');
    }
    let pedWorst = 0, np = 0;
    for (const p of game.peds.list) {
      // mid-step at a kerb (visual feet still climbing / stepping down to the new level), like people in the air
      if (!p.group.visible || !p.avatar.root.visible || !p.grounded || p.kstep || p.visLag > 0.01) continue;
      const gy = groundY(p.cur.x, p.cur.z, p.cur.y + 2, 4); if (gy === null) continue;
      const e = p.avatar.soleWorldY() - gy;
      if (Math.abs(e) > Math.abs(pedWorst)) { pedWorst = e; vals.pedSoleAt = `${p.cur.x.toFixed(1)},${p.cur.z.toFixed(1)}${p.loiter ? ' loiter' : ''}`; }
      np++;
    }
    vals.pedSoleWorst = +pedWorst.toFixed(3); vals.pedsMeasured = np;
    if (Math.abs(pedWorst) > 0.03) fail('ped_sole', `${pedWorst.toFixed(3)} m (at ${vals.pedSoleAt})`, '±0.03 m');
    if (mon.walkSole.length) {
      const w = mon.walkSole.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
      vals.founderWalkSole = +w.toFixed(3);
      if (Math.abs(w) > 0.03) fail('founder_walk_sole', `${w.toFixed(3)} m after 3 s walking`, '±0.03 m');
    }
    // 3. bodies alive
    let dead = 0;
    for (const v of game.vehicles) { const lv = v.body.linvel(); if (!v.body.isEnabled() || !Number.isFinite(lv.x + lv.y + lv.z) || !(v.body.mass() > 0)) dead++; }
    vals.deadBodies = dead;
    if (dead) fail('bodies_alive', `${dead} dead`, '0');
    // 4. rig: walking head height vs bind, stride
    if (mon.walkHead.length) {
      const hr = mon.walkHead.reduce((a, b) => (Math.abs(b - 1) > Math.abs(a - 1) ? b : a), 1);
      vals.walkHeadRatio = +hr.toFixed(3);
      if (Math.abs(hr - 1) > 0.05) fail('rig_head_height', `${(hr * 100).toFixed(1)}% of bind`, '95..105%');
    } else {
      // walking pedestrians as fallback measurement
      let worst = 1;
      for (const p of game.peds.list) if (p.planar > 0.9 && p.avatar.root.visible && !p.loiter) { const r = (p.avatar.headWorldY() - p.group.position.y) / p.avatar.rt.headRest; if (Math.abs(r - 1) > Math.abs(worst - 1)) worst = r; }
      vals.walkHeadRatio = +worst.toFixed(3);
      if (Math.abs(worst - 1) > 0.05) fail('rig_head_height', `${(worst * 100).toFixed(1)}% of bind`, '95..105%');
    }
    if (mon.stride.length >= 4) {
      const s = mon.stride.reduce((a, b) => a + b, 0) / mon.stride.length, e = mon.strideExp.reduce((a, b) => a + b, 0) / mon.strideExp.length;
      vals.stride = +s.toFixed(2); vals.strideExpected = +e.toFixed(2);
      if (Math.abs(s / e - 1) > 0.2) fail('rig_stride', `${s.toFixed(2)} m`, `${e.toFixed(2)} m ±20%`);
    } else vals.stride = 'n/a (no walking peds sampled yet)';
    // 5. input: D -> screen right; +movementX -> view turns right
    const yaw = game.rig.yaw;
    const d = Founder.moveDir({ x: 1, y: 0 }, yaw);
    const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(game.camera.quaternion).setY(0).normalize();
    const dDot = d.dx * camRight.x + d.dz * camRight.z;
    vals.inputD = +dDot.toFixed(2);
    if (dDot < 0.7) fail('input_D_right', dDot.toFixed(2), '> 0.7 (dot with screen-right)');
    const ny = yaw + CameraRig.yawDelta(40);
    const turn = Math.sin(ny) * camRight.x + Math.cos(ny) * camRight.z;
    vals.inputMouse = +turn.toFixed(3);
    if (turn <= 0) fail('input_mouse_right', turn.toFixed(3), '> 0 (forward moves toward screen-right)');
    // 6. look: no stock PBR
    let pbr = 0;
    game.scene.traverse((o) => { if (!o.material) return; for (const m of [].concat(o.material)) if ((m.isMeshStandardMaterial || m.isMeshPhysicalMaterial) && !(m.userData && m.userData.toon)) pbr++; });
    vals.stockPBR = pbr;
    if (pbr) fail('look_pbr', `${pbr} materials`, '0');
    // on-screen density: inside the frame AND not hidden behind buildings (ray from camera)
    {
      const cam = game.camera, cp = cam.position, v3 = new THREE.Vector3();
      const onScreen = (x, y, z, maxD) => {
        v3.set(x, y, z).project(cam);
        if (v3.z > 1 || Math.abs(v3.x) > 0.98 || Math.abs(v3.y) > 0.98) return false;
        const dx = x - cp.x, dy = y - cp.y, dz = z - cp.z, d = Math.hypot(dx, dy, dz);
        if (d > (maxD || 220)) return false;
        return rayToi(cp.x, cp.y, cp.z, dx / d, dy / d, dz / d, d - 0.5, G.STATIC) < 0;
      };
      let peds = 0, cars = 0;
      for (const p of game.peds.list) if (p.avatar.root.visible && onScreen(p.group.position.x, p.group.position.y + 1.2, p.group.position.z)) peds++;
      for (const n of Object.values(game.missions.npcs)) if (n.group.visible && n.avatar.root.visible && onScreen(n.pos.x, n.pos.y + 1.2, n.pos.z)) peds++;
      // a moving car only counts if a player can make it out: within 100 m (not sub-pixel in the haze)
      for (const v of game.vehicles) if (Math.abs(v.speed) > 1 && onScreen(v.curP.x, v.curP.y + 0.9, v.curP.z, 100)) cars++;
      if (game.tram && game.tram.speed > 1 && onScreen(game.tram.curP.x, game.tram.curP.y + 1.5, game.tram.curP.z, 100)) cars++;
      vals.screenPeds = peds; vals.screenMovingCars = cars;
    }
    // street ribbons sit level on the road surface (kerb heights come from the ribbon, not a fallback)
    const ks = game.city?.streetStats?.kerbStats;
    vals.kerbStations = ks ? ks.stations : 'n/a';
    vals.kerbFallbacks = ks ? ks.fallbacks : 'n/a';
    vals.kerbDeltaMax = ks ? ks.deltaMax : 'n/a';
    vals.kerbCornerSamples = ks ? ks.cornerSamples : 'n/a';
    if (!ks) fail('kerb_stats', 'missing', 'kerbStats exposed by buildStreets');
    else if (!ks.stations || !ks.cornerSamples) fail('kerb_stats', `${ks.stations}/${ks.cornerSamples}`, 'stations and corner samples measured');
    if (ks && ks.fallbacks > 0) fail('kerb_fallback', `${ks.fallbacks}/${ks.stations} street-y fallbacks`, '0 (level on the road ribbon)');
    if (ks && ks.cornerFallbacks > 0) fail('kerb_corner_fallback', `${ks.cornerFallbacks}/${ks.cornerSamples}`, '0 (level on the road ribbon)');
    // zebra stripes are built at boot from ground rays, which need a stepped world: a dead query
    // BVH silently yields 0 stripes instead of failing, so guard the count.
    const cs = game.city?.crossingStats;
    vals.crossings = cs ? cs.count : 'n/a';
    if (!cs) fail('crossing_stats', 'missing', 'crossingStats exposed by buildCrossings');
    else if (cs.count < 1000) fail('crossings', `${cs.count} crossing stripes`, '>= 1000 built');
    // the top physics surface over the road matches the road ribbon (terrain conforms to the streets)
    {
      const roads = game.city && game.city.ground && game.city.ground.roads;
      const edges = game.net.edges;
      const total = edges.reduce((a, e) => a + e.len, 0);
      const step = Math.max(10, total / 4000);
      let n = 0, worst = 0, at = '';
      for (const e of edges) {
        for (let s = 0; s <= e.len; s += step) {
          const p = game.net.sample(e, s, {});
          const top = game.groundY(p.x, p.z, p.y + 6, 10);
          const rib = roads && realGround(roads, p.x, p.z, p.y, 2);
          if (top === null || rib === null) continue;
          const d = top - rib;
          n++;
          if (d > worst) { worst = d; at = `${p.x.toFixed(0)},${p.z.toFixed(0)}`; }
        }
      }
      vals.terrainSamples = n;
      vals.terrainOverRoad = +worst.toFixed(3);
      if (n < 1000) fail('terrain_samples', n, '>= 1000 lane samples');
      if (worst > 0.03) fail('terrain_over_road', `${worst.toFixed(3)} m at ${at}`, '<= 0.03 m');
      const tc = game.city && game.city.terrainStats;
      vals.terrainSurfaceLeft = tc ? tc.surfaceLeft : 'n/a';
      vals.terrainUnderRibbon = tc ? tc.verifyLeft : 'n/a'; // tunnels/overpasses/off-network: terrain is meant to be above
      vals.terrainConformCapped = tc ? tc.capped : 'n/a';
      if (!tc) fail('terrain_stats', 'missing', 'terrainStats exposed by buildCity');
      else if (tc.surfaceLeft > 0) fail('terrain_surface_left', `${tc.surfaceLeft} samples, worst ${tc.surfaceWorst} m at ${tc.surfaceAt ? `${tc.surfaceAt.x},${tc.surfaceAt.z}` : '?'}`, '0 over the 0.05 m margin');
      else if (tc.capped > 0) fail('terrain_capped', `${tc.capped} samples`, '0 (playable roads)');
    }
    // junctions fill onto the ribbon, and elevated flattening leaves no vertical steps
    {
      const fs = game.city && game.city.fillStats;
      const rs = game.city && game.city.roadStats;
      vals.fillVertices = fs ? fs.vertices : 'n/a';
      vals.fillUnresolved = fs ? fs.unresolved : 'n/a';
      vals.fillMaxShift = fs ? fs.maxShift : 'n/a';
      vals.roadSeams = rs ? rs.seamCount : 'n/a';
      vals.roadSeamMax = rs ? rs.seamMax : 'n/a';
      if (!fs) fail('fill_stats', 'missing', 'fillStats exposed by fillRoadJoins');
      else {
        // A handful of isolated fill tips have no ribbon or same-grade neighbour within reach; they keep the street y.
        if (fs.unresolved > Math.max(2, fs.vertices * 0.001)) fail('fill_unresolved', `${fs.unresolved}/${fs.vertices}`, '<= 0.1% (isolated tips keep street y)');
        if (fs.maxShift > 0.6) fail('fill_shift', `${fs.maxShift} m`, '<= 0.6 m from street data');
      }
      if (!rs) fail('road_stats', 'missing', 'roadStats exposed by buildCity');
      else {
        if (rs.seamCount > 0) fail('road_seams', `${rs.seamCount} edges (max ${rs.seamMax} m)`, '0 over 0.05 m');
      }
    }
    // render budget snapshot
    const info = game.renderer.info;
    vals.drawCalls = info.render.calls; vals.triangles = info.render.triangles; vals.textures = info.memory.textures;
    if (info.render.calls > 300) fail('budget_draw_calls', info.render.calls, '<= 300');
    // The sun's shadow pass over the extended (72 m + look-ahead) box re-renders the nearby
    // casters every frame; on a busy spawn frame that is tens of thousands of triangles on top
    // of the main pass, so the ceiling moved 750k -> 800k for that pass.
    if (info.render.triangles > 800000) fail('budget_triangles', info.render.triangles, '<= 800000');
    const tex = new Set();
    game.scene.traverse((o) => { if (!o.material || !o.visible) return; for (const m of [].concat(o.material)) { for (const k of ['map', 'emissiveMap', 'alphaMap', 'normalMap']) if (m[k]) tex.add(m[k].uuid); const hu = m.userData && m.userData.hookUniforms; if (hu) for (const u of Object.values(hu)) if (u.value && u.value.isTexture) tex.add(u.value.uuid); } });
    vals.assetTextures = tex.size;
    vals.gpuTexturesInclRTsAndBoneTex = info.memory.textures;
    if (tex.size > 60) fail('budget_textures', tex.size, '<= 60');
    console.log('SELFTEST ' + (fails.length ? 'done with failures' : 'PASS') + ' ' + JSON.stringify(vals));
    game.selfVals = vals;
    return vals;
  };
}
