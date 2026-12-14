// The frame loop: fixed-step simulation, then presentation.
//
// Extracted from main.js without changing the order of operations. Every subsystem is reached
// through the game context; the loop owns only frame-local state (clock, frustum, last safe
// position, prop pushers).
import * as THREE from 'three';
import { TOON } from './toon.js';
import { stepPhysics, phys } from './physics.js';
import { SUN_VIEW, syncVehicleLights, syncWheels } from '../render/vehicleModel.js';
import { syncContactShadows } from '../entities/shadowblob.js';
import { syncPoliceLights } from '../systems/policeLights.js';
import { settings } from './settings.js';
import { quality } from './quality.js';

/**
 * Start the render loop for a composed game context.
 * @param {import('./context.js').GameContext} game
 */
export function startGameLoop(game) {
  const { renderer, composer, camera, scene } = game;
  const input = game.input;
  const focus = new THREE.Vector3();
  const frustum = new THREE.Frustum();
  const projM = new THREE.Matrix4();
  const _vp = new THREE.Vector3();
  const sunV = new THREE.Vector3();
  const lastSafe = new THREE.Vector3().copy(game.founder.cur);

  // Systems use this to skip work that cannot be seen. The loop refreshes the frustum each frame.
  game.isVisible = (x, z) => {
    _vp.set(x, (game.groundY(x, z) ?? 5) + 1, z);
    return frustum.containsPoint(_vp);
  };

  // people on foot (and the founder riding) push light street furniture about
  // (world/looseprops.js). The founder's intended velocity counts while walking, so a can the
  // capsule is pressed against still gets shoved.
  const pushers = [];
  function pushProps(h) {
    pushers.length = 0;
    const f = game.founder;
    if (!game.player.car && f.enabled && !f.reacting && game.mode !== 'talk') {
      const walk = !f.ride && f.wantSpd > 0.1;
      pushers.push({
        p: f.cur,
        vx: walk ? f.vel.x : (f.cur.x - f.prev.x) / h,
        vz: walk ? f.vel.y : (f.cur.z - f.prev.z) / h,
        who: 'founder',
      });
    }
    for (const q of game.peds.list) {
      if (!q.group.visible || q.reacting) continue;
      pushers.push({ p: q.cur, vx: (q.cur.x - q.prev.x) / h, vz: (q.cur.z - q.prev.z) / h, who: 'ped' });
    }
    game.props.pushCheck(h, pushers);
  }

  let last = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    // Paused (Esc, mouse released, tab/window left): the city and chase stay exactly where they
    // were. The still frame keeps rendering so the pause card sits over the scene instead of a
    // blank canvas.
    if (game.pause.update()) {
      last = now; // discard paused time so physics doesn't jump on resume
      renderer.info.reset();
      composer.render();
      input.endFrame();
      return;
    }
    const frameMs = now - last;
    const dt = Math.min(frameMs / 1000, 0.1);
    last = now;
    // Dynamic resolution: raw frame time (not the clamped dt) drives the render-scale steps.
    quality.update(frameMs);
    let gdt = dt;
    if (settings.reducedMotion) game.hitstop = 0; // reduced motion: capture never freezes/slows the sim
    if (game.hitstop > 0) {
      game.hitstop -= dt;
      gdt = 0;
    }
    TOON.uTime.value += dt;
    const intro = game.intro;
    // The interact arbiter owns the key and the prompt for this frame: it runs before any system
    // acts, so a modal it opens can never swallow another system's press in the same frame.
    game.interact?.frame();
    if (!intro?.active) game.player.frame();
    // on-foot jump only: not in a car (Space = handbrake), entering one, talking, riding up to a
    // bike, or in the intro
    game.founder.jumpLock =
      game.mode !== 'foot' || !!game.player.entering || !!game.ride.approach || !!intro?.active;
    stepPhysics(
      gdt,
      (h) => {
        const ov = intro?.active ? { x: 0, y: 0 } : game.player.fixedUpdate(h);
        game.founder.fixedUpdate(h, game.rig.yaw, game.mode === 'talk' ? { x: 0, y: 0 } : ov);
        game.peds.fixedUpdate(h);
        // soft contact between people on foot: nobody is an immovable post (see Peds.crowd)
        game.peds.crowd(
          h,
          game.mode === 'foot' && !game.player.car ? game.founder : null,
          Object.values(game.missions.npcs).filter((n) => n.group.visible),
        );
        game.tram.update(h, game.vehicles);
        const fp = game.mode !== 'drive' ? game.founder.cur : null;
        for (const v of game.vehicles) {
          if (v.chase) game.heat.drive(v, h);
          else if (v.ai) game.traffic.drive(v, h, game.vehicles, fp);
          v.fixedUpdate(h);
        }
      },
      (h) => {
        for (const v of game.vehicles) v.postStep();
        game.feedback.step();
        game.micro.knockCheck(game.vehicles);
        pushProps(h);
      },
    );
    game.props.flush();
    game.founder.render(phys.alpha, dt);
    game.ride.render(dt);
    game.peds.render(phys.alpha, dt, focus);
    const night = game.sky.state.night;
    for (const v of game.vehicles) v.render(phys.alpha, night);
    syncVehicleLights(scene, game.vehicles, camera, night, renderer.domElement.height);
    // police roof lamps + their coloured pools on the road: two batched draws, fake light (systems/policeLights.js)
    syncPoliceLights(scene, game.vehicles, camera, night, TOON.uTime.value);
    const car = game.player.car;
    if (car) focus.copy(car.group.position);
    else focus.copy(game.founder.group.position);
    // dry-land safety: never below the Bay surface
    const fy = car ? car.curP.y : game.founder.cur.y;
    if (fy < 0.05) {
      if (car) car.teleport(lastSafe.x, lastSafe.z, car.heading());
      else
        game.founder.teleport(
          lastSafe.x,
          game.groundY(lastSafe.x, lastSafe.z) ?? lastSafe.y,
          lastSafe.z,
        );
    } else if (fy > 0.6) lastSafe.copy(car ? car.curP : game.founder.cur);
    if (game.bounds.check(focus, dt) && (car ? Math.abs(car.speed) > 1 : game.founder.speed > 0.5))
      game.hud.barrierFlash();
    game.missions.update(dt);
    game.ride.frame();
    game.heat.update(gdt);
    game.telemetry?.update(dt);
    game.chaseBot?.update(dt);
    game.kerbRide?.update(dt); // test only: the Alt+B rider kerb sweep
    const talkNpc = game.missions.dialog ? game.missions.dialog.npc.pos : null;
    game.rig.exclude = car ? car.collider : null;
    // riding a bike/scooter: the chase cam settles behind it as it does behind a car
    const ride = game.ride.item && game.mode !== 'talk' ? game.ride : null;
    game.rig.update(dt, focus, {
      mode: ride ? 'drive' : game.mode,
      heading: car ? car.heading() : ride ? ride.yaw : 0,
      speed: car ? Math.abs(car.speed) : ride ? Math.abs(ride.speed) : 0,
      other: talkNpc,
    });
    intro?.update(dt);
    game.chaseBot?.watchCam(camera); // test only: a fixed camera over the junction (keys H / U)
    game.testCam?.(camera); // test only: car close-up camera (key ])
    camera.updateMatrixWorld();
    projM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projM);
    game.traffic.manage(dt, focus);
    game.props.stream(focus);
    game.props.updateTrees(focus); // greenery has its own hysteresis band; never waits for the 60 m restream
    game.micro.stream(focus);
    game.halos.update(focus);
    game.fx.update(dt);
    TOON.uCamPos.value.copy(camera.position);
    TOON.uFocus.value.copy(focus);
    game.sky.update(dt, focus, camera);
    sunV.copy(game.sky.sunDir).transformDirection(camera.matrixWorldInverse);
    SUN_VIEW.value.copy(sunV);
    game.feedback.frame(dt);
    syncWheels(scene, game.vehicles, frustum, camera.position);
    syncContactShadows(scene, focus);
    renderer.info.reset();
    composer.render();
    input.endFrame();
  });
}
