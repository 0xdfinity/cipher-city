// The 2nd Street cable car runtime: a kinematic Rapier body that follows a lane path,
// waits for traffic and people ahead, and loops out of sight. The mesh is built by
// world/cablecar.js; test probes and setup keys live in harness/ and are attached by main.
import * as THREE from 'three';
import { phys, G, groups, ALL, groundY } from '../core/physics.js';
import { buildCableCarModel } from '../world/cablecar.js';

export async function buildCableCar(game, edge, startS, spanBack, spanAhead) {
  const net = game.net;
  const { group, mesh, lamp, baked } = await buildCableCarModel(game.scene);
  const R = phys.R;
  const body = phys.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased());
  // Collider = the baked mesh's own measured boxes (collisionBoxes): from the rails to the top of the running boards
  // out to the boards (3.04 m wide), and above that out to the body and roof (2.6 m), the full measured length. Its
  // footprint from above is baked.size, the same footprint Peds.hitCheck strikes with (tpl.size below), so a car and
  // a person meet one volume. It used to be one hand-sized 2.5 x 2.8 x 8.6 m box from 0.2 m up: 0.27 m inside the
  // running boards each side and 0.11 m proud of each end.
  const colliders = baked.boxes.map((b) => {
    const h = b.getSize(new THREE.Vector3()).multiplyScalar(0.5), c = b.getCenter(new THREE.Vector3());
    const col = phys.world.createCollider(R.ColliderDesc.cuboid(h.x, h.y, h.z).setTranslation(c.x, c.y, c.z).setCollisionGroups(groups(G.CAR, ALL)), body);
    return { col, h, c };
  });
  // runs in the oncoming lane (toward the hero camera), from `spanAhead` m ahead to `spanBack` m behind the start
  const dir = edge.oneway ? 1 : -1;
  // tpl.size: its measured footprint with the running boards, so Peds.hitCheck strikes people with it like any car
  const tram = { group, body, s: 0, speed: 0, curP: new THREE.Vector3(), heading: () => tram.yaw, yaw: 0, isTram: true, bellT: 0, tpl: { size: baked.size } };
  const pose = {};
  // path parameter u: distance travelled along the street toward the camera, walking across edge joins by name
  function poseAt(u) {
    // u = 0 at spanAhead ahead of start, increasing toward the camera
    let s = startS + spanAhead - u;
    let e = edge;
    let guard = 0;
    while (s > e.len && guard++ < 10) { const nx = (net.adj.get(e.to) || []).find((x) => x !== e && x.name === e.name && x.from === e.to); if (!nx) { s = e.len; break; } s -= e.len; e = nx; }
    while (s < 0 && guard++ < 20) { const pv = (net.adj.get(e.from) || []).find((x) => x !== e && x.name === e.name && x.to === e.from); if (!pv) { s = 0; break; } e = pv; s += e.len; }
    return net.lanePose(e, dir, 0, dir > 0 ? s : e.len - s, pose); // lanePose takes distance along travel: flip along-edge s
  }
  const total = spanAhead + spanBack;
  tram.u = spanAhead - 70; // starts ~70 m up the street, clanging toward the hero camera
  tram.update = (dt, vehicles) => {
    // stop for anything ahead in its lane
    const ahead = poseAt(tram.u + 3);
    const fx = ahead.fx, fz = ahead.fz;
    let block = 1e9;
    for (const o of vehicles) {
      const dx = o.curP.x - tram.curP.x, dz = o.curP.z - tram.curP.z;
      const f = dx * fx + dz * fz, l = Math.abs(dx * -fz + dz * fx);
      if (f > 0 && f < 14 && l < 2.0 && Math.abs(o.speed) < 4) block = Math.min(block, f);
    }
    // and for people in its lane ahead, the founder on foot included (traffic cars do the same): it ran on through
    // anyone standing on the rails, and the founder in front of it was shoved down the street along its bumper
    const people = game.peds ? game.peds.list : [];
    const onFoot = !game.player?.car && game.founder?.enabled;
    for (let i = -1; i < people.length; i++) {
      const q = i < 0 ? (onFoot ? game.founder.cur : null) : !people[i].reacting && people[i].group.visible ? people[i].cur : null;
      if (!q) continue;
      const dx = q.x - tram.curP.x, dz = q.z - tram.curP.z;
      const f = dx * fx + dz * fz, l = Math.abs(dx * -fz + dz * fx);
      if (f > 0 && f < 14 && l < 1.9) block = Math.min(block, f);
    }
    const want = block < 10 ? 0 : 5.5;
    tram.speed += Math.max(-4 * dt, Math.min(1.2 * dt, want - tram.speed));
    tram.u += tram.speed * dt;
    if (tram.u > total) {
      // loop back to the far end once it has rolled out of view behind the camera
      const p = poseAt(0);
      if (!game.isVisible(p.x, p.z)) tram.u = 0; else tram.u = total;
    }
    const p = poseAt(tram.u);
    const y = groundY(p.x, p.z, p.y + 5, 12) ?? p.y;
    tram.yaw = Math.atan2(p.fx, p.fz);
    tram.curP.set(p.x, y, p.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), tram.yaw);
    body.setNextKinematicTranslation({ x: p.x, y, z: p.z });
    body.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
    group.position.set(p.x, y, p.z); group.quaternion.copy(q);
    lamp.visible = game.sky.state.night > 0.2;
    tram.probe?.(dt);
  };
  // Harness hooks: main attaches contactProbe and the setup keys in test mode.
  tram.mesh = mesh;
  tram.colliders = colliders;
  tram.size = baked.size;
  tram.poseAt = poseAt;
  return tram;
}
