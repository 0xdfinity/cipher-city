// Rapier world, fixed-step accumulator and query helpers.
import RAPIER from '@dimforge/rapier3d-compat';

// WALK = raised sidewalk tops: people walk on them, and car wheels ride up the 0.15 m kerb onto them (the chassis
// ignores them, so a car mounts the pavement on its suspension like a real one).
export const G = { STATIC: 1, BOUNDARY: 2, CAR: 4, PED: 8, PLAYER: 16, PROP: 32, WALK: 64 };
export const groups = (member, filter) => ((member & 0xffff) << 16) | (filter & 0xffff);
export const ALL = 0xffff;

export const phys = {
  R: null, world: null, acc: 0, step: 1 / 60, alpha: 0, ray: null,
};

export async function initPhysics() {
  await RAPIER.init();
  phys.R = RAPIER;
  phys.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  phys.world.timestep = phys.step;
  phys.ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  phys.events = new RAPIER.EventQueue(true);
  return phys;
}

export function addTrimesh(positions, indices, group = G.STATIC, friction = 0.9, filter = ALL) {
  const R = phys.R;
  const desc = R.ColliderDesc.trimesh(positions, indices)
    .setFriction(friction)
    .setCollisionGroups(groups(group, filter));
  return phys.world.createCollider(desc);
}

// Ray down onto terrain/roads (STATIC) and raised sidewalks (WALK). Returns y or null. `skip`: optional Set of
// collider handles the ray passes through (building walls and cornices, for the pavement in front of a wall).
const GROUND_FILTER = groups(ALL, G.STATIC | G.WALK);
export function groundY(x, z, fromY = 400, maxToi = 800, skip = null) {
  const r = phys.ray;
  r.origin.x = x; r.origin.y = fromY; r.origin.z = z;
  r.dir.x = 0; r.dir.y = -1; r.dir.z = 0;
  const hit = phys.world.castRay(r, maxToi, true, undefined, GROUND_FILTER, undefined, undefined, skip ? (c) => !skip.has(c.handle) : undefined);
  if (!hit) return null;
  return fromY - hit.timeOfImpact;
}

// Generic ray (against filter group mask). Returns toi or -1.
export function rayToi(ox, oy, oz, dx, dy, dz, max, filterMask = G.STATIC, exclude) {
  const r = phys.ray;
  r.origin.x = ox; r.origin.y = oy; r.origin.z = oz;
  r.dir.x = dx; r.dir.y = dy; r.dir.z = dz;
  const hit = phys.world.castRay(r, max, true, undefined, groups(ALL, filterMask), exclude);
  return hit ? hit.timeOfImpact : -1;
}

// Advance physics in fixed steps; calls preStep(dt) before every step.
export function stepPhysics(dt, preStep, postStep) {
  phys.acc += Math.min(dt, 0.05);
  let n = 0;
  while (phys.acc >= phys.step && n < 4) {
    preStep && preStep(phys.step);
    phys.world.step(phys.events);
    postStep && postStep(phys.step);
    phys.acc -= phys.step;
    n++;
  }
  if (n === 4) phys.acc = 0;
  phys.alpha = phys.acc / phys.step;
  return n;
}
