// Launch watch (?test=1 only): records what the player's car actually hits when it goes airborne, and any
// non-vehicle chassis contact at speed. Purely diagnostic: it never changes state.
//
// Reproduce with ?test=1, drive normally, and share the `LAUNCH` / `BUMP` console lines. Each LAUNCH carries the
// position, speed, vertical velocity, street, row clearance, the heights of the ground/ribbon/terrain, and the last
// few colliders the car touched (member group + shape + translation).
import { phys } from '../core/physics.js';
import { realGround } from '../world/streetmesh.js';

const GROUPS = ['STATIC', 'BOUNDARY', 'CAR', 'PED', 'PLAYER', 'PROP', 'WALK'];

export function installLaunchWatch(game) {
  game.launchWatch = true; // marker so a test can confirm the watch is installed
  const recent = [];
  const orig = phys.events.drainCollisionEvents.bind(phys.events);
  phys.events.drainCollisionEvents = (cb) => orig((h1, h2, started) => {
    cb(h1, h2, started);
    const car = game.player && game.player.car;
    if (!started || !car) return;
    if (h1 !== car.collider.handle && h2 !== car.collider.handle) return;
    const otherHandle = h1 === car.collider.handle ? h2 : h1;
    const other = phys.world.colliders.get(otherHandle);
    if (!other) return;
    const member = (other.collisionGroups() >>> 16) & 0xffff;
    const t = other.translation();
    recent.push({
      t: Math.round(performance.now()),
      group: GROUPS.find((g) => member === (1 << GROUPS.indexOf(g))) || member,
      shape: other.shape.constructor.name,
      at: [+t.x.toFixed(1), +t.y.toFixed(1), +t.z.toFixed(1)],
    });
    if (recent.length > 24) recent.shift();
    // A non-vehicle chassis contact at speed is worth seeing even when the car stays down (a kerb lip, an invisible
    // static, the boundary). Walk contacts are expected when a wheel climbs a kerb and are already covered by LAUNCH.
    if (Math.hypot(car.body.linvel().x, car.body.linvel().z) > 6 && (member & 0b11) && !(member & (4 | 8))) {
      const p = car.curP;
      console.error('BUMP ' + JSON.stringify({ at: [+p.x.toFixed(1), +p.y.toFixed(2), +p.z.toFixed(1)], speed: +Math.hypot(car.body.linvel().x, car.body.linvel().z).toFixed(1), group: GROUPS.find((g) => member === (1 << GROUPS.indexOf(g))) || member, shape: other.shape.constructor.name, colliderAt: [+t.x.toFixed(1), +t.y.toFixed(1), +t.z.toFixed(1)] }));
    }
  });

  let wasGrounded = true;
  setInterval(() => {
    const car = game.player && game.player.car;
    if (!car) { wasGrounded = true; return; }
    const wc = car.wheelsInContact();
    const grounded = wc >= 2;
    const lv = car.body.linvel();
    const vy = lv.y;
    const speed = Math.hypot(lv.x, lv.z); // body speed: the controller speed collapses once the wheels leave the ground
    game.launchState = { wc, vy: +vy.toFixed(2), speed: +speed.toFixed(1) };
    if (wasGrounded && !grounded && speed > 8 && Math.abs(vy) > 2.5) {
      const p = car.curP;
      const net = game.net;
      const near = net.nearestEdge(p.x, p.z, 60);
      const road = game.city && game.city.ground && game.city.ground.roads;
      console.error('LAUNCH ' + JSON.stringify({
        at: [+p.x.toFixed(1), +p.y.toFixed(2), +p.z.toFixed(1)],
        speed: +speed.toFixed(1), vy: +vy.toFixed(1),
        street: near ? near.e.name || near.e.class : '?',
        rowClearance: +net.rowClearance(p.x, p.z).toFixed(2),
        ground: game.groundY(p.x, p.z, p.y + 6, 10),
        ribbon: road ? realGround(road, p.x, p.z, p.y, 2) : null,
        terrain: game.city && game.city.ground ? realGround(game.city.ground.terrain, p.x, p.z, p.y, 2) : null,
        recent: recent.slice(-6),
      }));
    }
    wasGrounded = grounded;
  }, 100);
}
