// Test-mode keys for light street furniture: knock a can, send a bin skidding, prove the
// kerb stop. Developer harness only; the runtime physics lives in world/looseprops.js.
import { CURB } from '../world/roadnet.js';

export function installLooseTestKeys(game, props, input, groundY) {
  const net = game.net, f = game.founder;
  const near = (kinds, x, z, ok) => {
    let best = null, bd = 1e9;
    for (const k of kinds) for (const it of props.P[k] || []) {
      if (it.knocked || (it.lp && Math.hypot(it.x - it.lp.home.x, it.z - it.lp.home.z) > 0.5)) continue; // already sent flying
      const d = Math.hypot(it.x - x, it.z - z);
      if (d < bd && (!ok || ok(it))) { bd = d; best = it; }
    }
    return best;
  };
  const clear = (x, z) => net.rowClearance(x, z) > CURB + 0.4 && !net.insideBuilding(x, z, 0.5);
  // nothing else (street furniture, parked bikes) within w m (1.1 on foot, 1.3 for a car) of a point on the run-up
  const others = (x, z, self, w) => {
    for (const list of Object.values(props.P)) for (const q of list) if (q !== self && Math.abs(q.x - x) < w && Math.abs(q.z - z) < w) return true;
    for (const q of game.micro ? game.micro.items : []) if (Math.abs(q.x - x) < w && Math.abs(q.z - z) < w) return true;
    return false;
  };
  // a run-up along the street line onto the prop: back `back` m, both directions tried
  const runUp = (it, back, w = 1.1) => {
    if (Math.hypot(it.x - f.cur.x, it.z - f.cur.z) > 400) return null;
    const e = net.nearestEdge(it.x, it.z, 40);
    if (!e) return null;
    for (const sg of [1, -1]) {
      let okAll = true;
      for (let a = 1; a <= back && okAll; a += 0.5) {
        const x = it.x - e.dx * sg * a, z = it.z - e.dz * sg * a;
        if (!clear(x, z) || others(x, z, it, w)) okAll = false;
      }
      if (okAll) return { x: it.x - e.dx * sg * back, z: it.z - e.dz * sg * back, yaw: Math.atan2(e.dx * sg, e.dz * sg) };
    }
    return null;
  };
  const r2 = (v) => +v.toFixed(2);
  let last = null;
  const report = (tag, it, from, extra = {}) => {
    last = { tag, it, from, extra };
    console.error('LOOSE ' + JSON.stringify({ tag, kind: it.kind, at: [r2(it.x), r2(it.z)], founder: [r2(f.cur.x), r2(f.cur.z)], ...extra }));
  };
  input.onKey((code) => {
    if (code === 'KeyX' && last) {
      const { tag, it, from, extra } = last, s = it.lp;
      console.error('LOOSE ' + JSON.stringify({ tag: tag + '-after', kind: it.kind, moved: r2(Math.hypot(it.x - from.x, it.z - from.z)), down: !!(s && s.down), tilt: s ? r2(s.ang) : 0, rc: r2(net.rowClearance(it.x, it.z)), collider: !!it.collider, founderRun: r2(Math.hypot(f.cur.x - from.fx, f.cur.z - from.fz)), ...extra, stats: props.loose.stats }));
    }
    if (code === 'KeyT' || code === 'KeyY') {
      const kinds = code === 'KeyT' ? ['trash'] : ['hydrant'];
      const it = near(kinds, f.cur.x, f.cur.z, (q) => runUp(q, 5.5));
      if (!it) return;
      const r = runUp(it, 5);
      if (game.player.car) game.player.exitCar();
      f.teleport(r.x, groundY(r.x, r.z) ?? it.y, r.z, r.yaw);
      game.rig.yaw = r.yaw;
      report(code, it, { x: it.x, z: it.z, fx: r.x, fz: r.z });
    }
    if (code === 'KeyG') {
      const it = near(['trash'], f.cur.x, f.cur.z, (q) => runUp(q, 11, 1.3));
      if (!it) return;
      const r = runUp(it, 10, 1.3), car = game.parkedCar;
      if (game.player.car) game.player.exitCar();
      car.teleport(r.x, r.z, r.yaw);
      game.player.enterCar(car);
      car.body.setLinvel({ x: Math.sin(r.yaw) * 8, y: 0, z: Math.cos(r.yaw) * 8 }, true); // initial state only
      game.rig.yaw = r.yaw;
      report(code, it, { x: it.x, z: it.z, fx: f.cur.x, fz: f.cur.z });
    }
    if (code === 'KeyV') {
      const peds = game.peds.list.filter((q) => q.group.visible && game.isVisible(q.cur.x, q.cur.z) && !q.reacting && !q.loiter && Math.hypot(q.cur.x - q.prev.x, q.cur.z - q.prev.z) > 0.012);
      peds.sort((a, b) => Math.hypot(a.cur.x - f.cur.x, a.cur.z - f.cur.z) - Math.hypot(b.cur.x - f.cur.x, b.cur.z - f.cur.z));
      for (const q of peds) {
        const vx = q.cur.x - q.prev.x, vz = q.cur.z - q.prev.z, l = Math.hypot(vx, vz);
        const x = q.cur.x + (vx / l) * 2.2, z = q.cur.z + (vz / l) * 2.2;
        if (!clear(x, z)) continue;
        const it = near(['trash'], x, z);
        if (!it) return;
        props.loose.moveTo(it, x, z);
        report(code, it, { x, z, fx: f.cur.x, fz: f.cur.z }, { ped: q.type });
        return;
      }
    }
  });
}
