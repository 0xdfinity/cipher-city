// Storefront frontage audit (?test=1 only): how the shopfront band, awnings and wall signs sit against the pavement
// in front of each street-facing wall. Comma logs the numbers (FRONT lines); Slash steps through fixed frontage views.
import { groundY } from '../core/physics.js';

const pavementY = (x, z, fromY, skip) => groundY(x, z, fromY, fromY + 400, skip);

// Frontages that read wrong before the storefronts followed the street level (from the audit: shopfront floor at
// base_m vs the paving in front): [wall x, wall z, outward nx, nz, label, where to stand along the wall (m)]
const SPOTS = [
  [-698.19, -420.65, -0.16, -0.99, 'Bush St hill: floor 14.4 m under the paving'],
  [-750.37, -686.35, -0.99, 0.17, 'Stockton St, 40 % grade'],
  [175.34, 97.46, 0.72, -0.7, '2nd St by Folsom: 1.7 m under', 4],
  [-93.21, 19.92, 0.71, 0.71, 'SoMa side street: 1.0 m under'],
  [71.72, 45.69, 0.7, 0.71, 'SoMa side street: 2.3 m under'],
];

const AWNING_DROP = 0.51; // kit awning: valance bottom below the instance origin
const AWNING_REACH = 1.15; // and how far it stands out from the wall

function pct(a, p) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }
const r2 = (v) => Math.round(v * 100) / 100;

/** Samples every street-facing wall every 2 m; returns { lines, worst } (worst: frontage samples, |door - pavement| desc). */
export function frontageAudit(game) {
  const { net, city, props } = game;
  const skip = city.buildingColliders;
  const door = [], thr = [], gaps = [], worst = [];
  let glassUnder = 0;
  for (const f of net.footprints) {
    const n = f.fp.length;
    let u = 0;
    for (let i = 0; i < n; i++) {
      const a = f.fp[i], b = f.fp[(i + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]), u0 = u;
      u += L;
      if (L < 2) continue;
      const nx = (b[1] - a[1]) / L, nz = -(b[0] - a[0]) / L;
      for (let d = 1; d < L; d += 2) {
        const t = d / L, qx = a[0] + (b[0] - a[0]) * t, qz = a[1] + (b[1] - a[1]) * t;
        const ox = qx + nx * 0.4, oz = qz + nz * 0.4;
        const c0 = net.rowClearance(ox, oz);
        if (c0 > 7 || net.rowClearance(qx + nx * 1.5, qz + nz * 1.5) >= c0 || net.insideBuilding(ox, oz)) continue;
        const P = pavementY(ox, oz, f.top + 20, skip);
        if (P === null) continue;
        const D = f.shopFloor ? f.shopFloor(i, t) : f.base;
        const bottom = f.wallBottom ? f.wallBottom(i, t) : f.base - 4;
        door.push(D - P);
        // where a door can stand (the middle half of a 3.2 m bay): threshold vs paving; elsewhere the kick plate's
        // 0.5 m covers the gap to the glass
        const bf = f.shopU ? (f.shopU(i, t) / 3.2) % 1 : (u0 + d) / 3.2 % 1;
        if (bf >= 0.25 && bf <= 0.75) thr.push(D - P); else if (P > D + 0.5) glassUnder++;
        if (P < bottom + 0.05) gaps.push(r2(P - bottom));
        worst.push({ x: r2(qx), z: r2(qz), nx: r2(nx), nz: r2(nz), d: r2(D - P), base: r2(f.base), pave: r2(P) });
      }
    }
  }
  worst.sort((p, q) => Math.abs(q.d) - Math.abs(p.d));
  const share = (fn) => (100 * door.filter(fn).length / Math.max(1, door.length)).toFixed(1) + '%';
  const lines = [];
  lines.push(`threshold ${JSON.stringify({ samples: thr.length, within5cm: (100 * thr.filter((v) => Math.abs(v) <= 0.05).length / Math.max(1, thr.length)).toFixed(1) + '%', buried5: thr.filter((v) => v < -0.05).length, buried30: thr.filter((v) => v < -0.3).length, up10: thr.filter((v) => v > 0.1).length, up30: thr.filter((v) => v > 0.3).length, up60: thr.filter((v) => v > 0.6).length, p50: r2(pct(thr, 0.5)), p99: r2(pct(thr, 0.99)), min: r2(Math.min(...thr)), max: r2(Math.max(...thr)), glassUnderPaving: glassUnder })}`);
  lines.push(`door ${JSON.stringify({ samples: door.length, within5cm: share((v) => Math.abs(v) <= 0.05), buried10: share((v) => v < -0.1), buried30: share((v) => v < -0.3), buried100: share((v) => v < -1), floating10: share((v) => v > 0.1), floating30: share((v) => v > 0.3), p01: r2(pct(door, 0.01)), p50: r2(pct(door, 0.5)), p99: r2(pct(door, 0.99)), min: r2(Math.min(...door)), max: r2(Math.max(...door)), wallGaps: gaps.length })}`);
  // awnings: valance bottom over the pavement under its front edge
  const aw = [];
  for (const it of props.P.awning) {
    const nx = Math.sin(it.yaw), nz = Math.cos(it.yaw);
    const P = pavementY(it.x + nx * AWNING_REACH, it.z + nz * AWNING_REACH, it.y + 20, skip);
    if (P !== null) aw.push({ c: it.y - AWNING_DROP - P, x: r2(it.x), z: r2(it.z) });
  }
  const ac = aw.map((o) => o.c);
  lines.push(`awning ${JSON.stringify({ n: ac.length, under23: ac.filter((v) => v < 2.3).length, under18: ac.filter((v) => v < 1.8).length, under10: ac.filter((v) => v < 1).length, over40: ac.filter((v) => v > 4).length, p01: r2(pct(ac, 0.01)), p50: r2(pct(ac, 0.5)), p99: r2(pct(ac, 0.99)), min: r2(Math.min(...ac)) })}`);
  // wall signs: lowest edge over the pavement (fascia boxes are w/4 tall, <= 1.05 m; blade discs r 0.62)
  const sg = [], low = [];
  for (const s of props.signs) {
    if (s.type === 'board') continue;
    const out = s.blade ? 0.97 : 0.4;
    const P = pavementY(s.x + s.nx * out, s.z + s.nz * out, s.y + 20, skip);
    if (P !== null) sg.push(s.y - (s.blade ? 0.62 : 0.53) - P);
    if (P !== null && s.y - (s.blade ? 0.62 : 0.53) - P < 2.3) low.push([r2(s.x), r2(s.z), r2(s.y), r2(P), s.blade ? 1 : 0]);
  }
  lines.push(`lowSigns ${JSON.stringify(low.slice(0, 8))}`);
  lines.push(`signs ${JSON.stringify({ n: sg.length, under23: sg.filter((v) => v < 2.3).length, p01: r2(pct(sg, 0.01)), p50: r2(pct(sg, 0.5)), min: r2(Math.min(...sg)) })}`);
  aw.sort((p, q) => p.c - q.c);
  lines.push(`lowAwnings ${JSON.stringify(aw.slice(0, 8).map((o) => [o.x, o.z, r2(o.c)]))}`);
  lines.push(`worstDoor ${JSON.stringify(worst.slice(0, 12).map((w) => [w.x, w.z, w.nx, w.nz, w.d, w.base, w.pave]))}`);
  return { lines, worst };
}

export function installFrontageKeys(game, input) {
  let audit = null, k = -1;
  input.onKey((code) => {
    if (code === 'Comma') {
      audit = frontageAudit(game);
      for (const l of audit.lines) console.error('FRONT ' + l);
    }
    if (code === 'Slash') {
      const spots = SPOTS;
      k = (k + 1) % spots.length;
      const [x, z, nx, nz, name, along = -2] = spots[k];
      // stand on the sidewalk 4.5 m out (2 m along by default), looking back at the wall at an angle
      const tx = -nz, tz = nx, fx = x + nx * 4.5 + tx * along, fz = z + nz * 4.5 + tz * along;
      const ahead = along < 0 ? 1.5 : -1.5, yaw = Math.atan2(x + tx * ahead - fx, z + tz * ahead - fz);
      if (game.player.car) game.player.exitCar();
      game.founder.teleport(fx, groundY(fx, fz) ?? 0, fz, yaw);
      game.rig.yaw = yaw; game.rig.pitch = 0.05;
      console.error('FRONT view ' + k + ' ' + name + ' ' + JSON.stringify([x, z]));
    }
  });
}
