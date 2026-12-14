// Test-only (?test=1) cable-car contact logging. Rays are cast against the drawn mesh to
// compare collider contact points with what the player sees. Measures only.
import * as THREE from 'three';
import { phys } from '../core/physics.js';

/**
 * Test-only (?test=1) logging, never touches game state. Three kinds of line, each measured against the drawn mesh
 * with rays cast onto the baked geometry:
 *   TRAMCONTACT  where its collider first meets each car (Rapier contact point, tram-local). meshGap: how far the mesh
 *                reaches past that point along the contact normal (> 0 collider short of the body, < 0 proud of
 *                it); meshGapBoards: the same at running-board height (0.335 m), horizontally.
 *   TRAMPED      where the founder is struck (tram-local position the step it happened): distance from their centre
 *                to the footprint rectangle hitCheck tests (strike at < 0.3 m, its body radius) and to the nearest
 *                drawn surface.
 *   TRAMSIDE     the founder pressed against its side (alongside it, within 2.5 m, for 1.5 s, or on leaving): the
 *                closest their centre got to its centre line, and the nearest drawn surface from there.
 * At most 3 TRAMCONTACT lines and one of each other (the screenshot harness keeps only the first 10 console lines).
 */
export function contactProbe(game, tram, mesh, colliders, size) {
  const r3 = (v) => Math.round(v * 1000) / 1000, ray = new THREE.Raycaster(), seen = new Set();
  const foot = { x: size.x / 2, z: size.z / 2 };
  let cars = 0, pedDone = false, sideDone = false, lastLocal = null, wasReacting = false, side = null;
  const cast = (o, d, far) => {
    mesh.updateWorldMatrix(true, false);
    ray.set(o.clone().applyMatrix4(mesh.matrixWorld), d.clone().transformDirection(mesh.matrixWorld)); ray.far = far;
    const hit = ray.intersectObject(mesh, false)[0];
    return hit ? hit.distance : null;
  };
  // how far out the mesh reaches past a tram-local point along local direction n: rays from 3 m outside, inward,
  // five across the face (+-0.3 m along its horizontal tangent) so one slipping between posts doesn't read as empty
  const meshGap = (p, n) => {
    const t = new THREE.Vector3(-n.z, 0, n.x).normalize(), d = n.clone().negate();
    let best = null;
    for (const k of [-0.3, -0.15, 0, 0.15, 0.3]) {
      const h = cast(p.clone().addScaledVector(n, 3).addScaledVector(t, k), d, 6);
      if (h !== null && (best === null || 3 - h > best)) best = 3 - h;
    }
    return best === null ? null : r3(best);
  };
  // nearest drawn surface from a tram-local point at height y: 24 horizontal rays round it
  const near = (p, y) => {
    let m = Infinity;
    for (let a = 0; a < 24; a++) { const h = cast(p.clone().setY(y), new THREE.Vector3(Math.sin(a * Math.PI / 12), 0, Math.cos(a * Math.PI / 12)), 4); if (h !== null) m = Math.min(m, h); }
    return isFinite(m) ? r3(m) : null;
  };
  const toLocal = (x, y, z) => new THREE.Vector3(x, y, z).sub(tram.group.position).applyQuaternion(tram.group.quaternion.clone().invert());
  const boxes = colliders.map(({ h, c }) => [[r3(c.x - h.x), r3(c.y - h.y), r3(c.z - h.z)], [r3(c.x + h.x), r3(c.y + h.y), r3(c.z + h.z)]]);
  const v3 = (p) => [r3(p.x), r3(p.y), r3(p.z)];
  return (dt) => {
    for (const { col, c } of colliders) {
      if (cars >= 3) break;
      phys.world.contactPairsWith(col, (other) => {
        if (seen.has(other.handle) || cars >= 3) return;
        const v = game.vehicles.find((q) => q.collider && q.collider.handle === other.handle);
        phys.world.contactPair(col, other, (m, flipped) => {
          if (seen.has(other.handle) || m.numContacts() < 1) return;
          let k = 0; for (let i = 1; i < m.numContacts(); i++) if (m.contactDist(i) < m.contactDist(k)) k = i;
          if (m.contactDist(k) > 0.02) return; // speculative contact, not touching yet
          // the point on the tram's own box, in its collider frame (= tram frame shifted by the box centre)
          const lp = flipped ? m.localContactPoint2(k) : m.localContactPoint1(k), ln = flipped ? m.localNormal2() : m.localNormal1();
          seen.add(other.handle); cars++;
          const p = new THREE.Vector3(lp.x + c.x, lp.y + c.y, lp.z + c.z), n = new THREE.Vector3(ln.x, ln.y, ln.z).normalize();
          const nh = new THREE.Vector3(n.x, 0, n.z).normalize(), lv = v ? v.body.linvel() : { x: 0, z: 0 };
          console.error('TRAMCONTACT ' + JSON.stringify({ with: v ? v.kind + (v === game.player.car ? '(player)' : '') : 'collider' + other.handle,
            boxes, at: v3(p), normal: v3(n), depth: r3(m.contactDist(k)), meshGap: meshGap(p, n), meshGapBoards: meshGap(p.clone().setY(0.335), nh),
            tramSpeed: r3(tram.speed), carSpeed: r3(Math.hypot(lv.x, lv.z)) }));
        });
      });
    }
    const f = game.founder;
    if (!f) return;
    const reacting = !!f.reacting;
    if (!pedDone && reacting && !wasReacting && lastLocal && Math.abs(lastLocal.z) < 8 && Math.abs(lastLocal.x) < 4) {
      pedDone = true;
      const fx = Math.max(0, Math.abs(lastLocal.x) - foot.x), fz = Math.max(0, Math.abs(lastLocal.z) - foot.z);
      console.error('TRAMPED ' + JSON.stringify({ founderLocal: v3(lastLocal), footprintHalf: [r3(foot.x), r3(foot.z)], toFootprint: r3(Math.hypot(fx, fz)),
        toMeshAt0_33m: near(lastLocal, 0.33), toMeshAt1m: near(lastLocal, 1), boxes, tramSpeed: r3(tram.speed), kind: f.reacting.kind || 'knock' }));
    }
    wasReacting = reacting;
    if (reacting) return;
    lastLocal = toLocal(f.cur.x, f.cur.y, f.cur.z);
    // pressed against the side: alongside its body, within 2.5 m of its centre line, on foot
    if (sideDone || game.player.car) return;
    const along = Math.abs(lastLocal.z) < foot.z - 0.5 && Math.abs(lastLocal.x) < 2.5;
    if (along) {
      side ||= { t: 0, min: Infinity, at: null, speed: 0 };
      side.t += dt;
      if (Math.abs(lastLocal.x) < side.min) { side.min = Math.abs(lastLocal.x); side.at = lastLocal.clone(); side.speed = tram.speed; }
    }
    if (side && (side.t > 1.5 || !along)) {
      sideDone = true;
      console.error('TRAMSIDE ' + JSON.stringify({ closestLat: r3(side.min), at: v3(side.at), secs: r3(side.t), footprintHalfX: r3(foot.x),
        toMeshAt0_33m: near(side.at, 0.33), toMeshAt1m: near(side.at, 1), boxes, tramSpeed: r3(side.speed) }));
    }
  };
}
