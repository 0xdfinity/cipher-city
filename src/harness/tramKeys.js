// Test-only (?test=1) setup keys for the cable-car collider proofs. Positions only.
import { input } from '../core/input.js';
import { groundY } from '../core/physics.js';

/**
 * Test-only (?test=1) setup keys for the collider proofs, positions only (no tuning, no assists). Each waits until
 * the cable car is rolling at its cruise speed, then places, relative to where it is:
 *   PageUp        the player in the founder's parked car, at rest in the cable car's lane 18 m ahead of it, facing it
 *               (hold W to drive into its nose)
 *   Shift+PageUp  the same car 4.2 m right of its centre line, 6 m ahead of its centre, nose toward its flank
 *               (hold W to drive into its side as it rolls past)
 *   PageDown        the founder on foot 2.1 m right of its centre line (just outside the 1.9 m it brakes for), 6.5 m
 *               ahead of its centre, facing across its path, camera behind them (hold W to walk into its path)
 *   Shift+PageDown  the founder 2.6 m right of its centre line, 2.5 m ahead of its centre (beside its front running
 *               board as it rolls up), facing it (hold W to walk into its side)
 * A TRAMSETUP line says what was placed. Contacts and strikes are then logged by contactProbe.
 */
export function installSetupKeys(game, tram, poseAt) {
  const r2 = (v) => Math.round(v * 100) / 100;
  input.onKey((code) => {
    // PageUp/PageDown, not Home: the mantle proof keys already use Home (harness/testkeys.js)
    if (code !== 'PageUp' && code !== 'PageDown') return;
    // Shift read at the key press for both keys: placement can run up to 20 s later, once the tram is rolling
    const shift = input.keys.has('ShiftLeft') || input.keys.has('ShiftRight'), flank = code === 'PageUp' && shift;
    let tries = 0;
    const place = () => {
      if (tram.speed < 5 && tries++ < 400) { setTimeout(place, 50); return; } // wait (<= 20 s) for it to roll
      const p = { ...poseAt(tram.u) }, fx = p.fx, fz = p.fz, rx = -fz, rz = fx; // right of its travel
      const at = (lon, lat) => ({ x: p.x + fx * lon + rx * lat, z: p.z + fz * lon + rz * lat });
      if (code === 'PageUp') {
        const car = game.parkedCar;
        const q = flank ? at(6, 4.2) : at(18, 0), yaw = flank ? Math.atan2(-rx, -rz) : Math.atan2(-fx, -fz);
        if (game.player.car) game.player.exitCar();
        car.teleport(q.x, q.z, yaw); game.player.enterCar(car); game.rig.yaw = yaw;
        console.error('TRAMSETUP ' + JSON.stringify({ case: flank ? 'car into flank' : 'car into nose', car: car.kind, tramSpeed: r2(tram.speed), at: flank ? [6, 4.2] : [18, 0] }));
      } else {
        if (game.player.car) game.player.exitCar();
        const sideOn = shift, lonLat = sideOn ? [2.5, 2.6] : [6.5, 2.1];
        const q = at(...lonLat), yaw = Math.atan2(-rx, -rz), gy = groundY(q.x, q.z, p.y + 3, 8) ?? p.y;
        game.founder.teleport(q.x, gy, q.z, yaw); game.rig.yaw = yaw;
        console.error('TRAMSETUP ' + JSON.stringify({ case: sideOn ? 'founder into flank' : 'founder into path', tramSpeed: r2(tram.speed), at: lonLat }));
      }
    };
    place();
  });
}
