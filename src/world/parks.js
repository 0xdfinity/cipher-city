// Park pockets (pure data, testable in Node): open paving well back from every carriageway (plazas, wide setbacks,
// corner yards) gets a raised lawn bed with a cluster of trees, instead of being left as blank concrete.
// A site needs a whole disc of ground that is: past the sidewalk band, off building footprints, clear of mapped
// crossings and footways (people's walk lines), off every other mapped roadway (service lanes, parking aisles,
// busways, ramps: the city mesh paints them as asphalt but RoadNet only keeps drivable streets), and clear of the
// caller's `avoid` zones (mission spots).
import { WALK_W } from './roadnet.js';
import { hash01 } from '../utils/math.js';

// roadClear: past the back of the sidewalk band (WALK_W); parks stand on open paving behind it
// `radii` is the raised lawn bed. `openRadii` measures how much open paving surrounds the site:
// a big public square (20 m+ across) fits one of these and gets a palm ring around its bed.
const PARK_RULES = { cell: 3, roadClear: WALK_W + 2.2, maxBack: 32, buildingPad: 1.6, crossClear: 3.5, laneClear: 2.5, footClear: 1.8, spacing: 17, radii: [6.5, 5, 4], openRadii: [13, 10.5, 8] };

export function findParkSites(net, { paths, streets }, avoid = []) {
  const R = PARK_RULES;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const e of net.edges) for (const p of e.pts) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
  const x0 = Math.floor(minX), z0 = Math.floor(minZ);
  const nx = Math.ceil((maxX - x0) / R.cell) + 1, nz = Math.ceil((maxZ - z0) / R.cell) + 1;
  const cx = (i) => x0 + (i + 0.5) * R.cell, cz = (j) => z0 + (j + 0.5) * R.cell;
  // cells within `half` of a polyline: mapped crossings and footways stay clear of beds and trunks
  const block = new Uint8Array(nx * nz);
  const stamp = (pts, half) => {
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k], b = pts[k + 1];
      const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - half - x0) / R.cell)), i1 = Math.min(nx - 1, Math.floor((Math.max(a[0], b[0]) + half - x0) / R.cell));
      const j0 = Math.max(0, Math.floor((Math.min(a[2], b[2]) - half - z0) / R.cell)), j1 = Math.min(nz - 1, Math.floor((Math.max(a[2], b[2]) + half - z0) / R.cell));
      const dx = b[0] - a[0], dz = b[2] - a[2], l2 = dx * dx + dz * dz || 1;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = cx(i), pz = cz(j);
        const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[2]) * dz) / l2));
        if (Math.hypot(a[0] + dx * t - px, a[2] + dz * t - pz) <= half + R.cell * 0.71) block[j * nx + i] = 1;
      }
    }
  };
  for (const e of (streets && streets.edges) || []) {
    if (!e.polyline || e.polyline.length < 2 || e.tunnel) continue;
    stamp(e.polyline, (e.width_m || 6) / 2 + R.laneClear);
  }
  for (const e of (paths && paths.edges) || []) {
    if (!e.polyline || e.polyline.length < 2 || e.indoor || e.tunnel || e.layer || e.bridge) continue;
    if (e.footway === 'crossing') stamp(e.polyline, R.crossClear);
    else if (e.class === 'footway' || e.class === 'pedestrian' || e.class === 'path' || e.class === 'steps') stamp(e.polyline, R.footClear);
  }
  // open ground mask
  const open = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i; if (block[k]) continue;
    const x = cx(i), z = cz(j), rc = net.rowClearance(x, z);
    if (rc < R.roadClear || rc > R.maxBack) continue;
    if (net.insideBuilding(x, z, R.buildingPad)) continue;
    if (avoid.some((a) => Math.hypot(x - a.x, z - a.z) < a.r + 6)) continue;
    open[k] = 1;
  }
  const at = (x, z) => { const i = Math.floor((x - x0) / R.cell), j = Math.floor((z - z0) / R.cell); return i >= 0 && j >= 0 && i < nx && j < nz && open[j * nx + i] === 1; };
  const fits = (x, z, r) => { if (!at(x, z)) return false; for (let a = 0; a < 12; a++) { const t = a * Math.PI / 6; if (!at(x + Math.cos(t) * r, z + Math.sin(t) * r) || !at(x + Math.cos(t) * r * 0.55, z + Math.sin(t) * r * 0.55)) return false; } return true; };
  // candidate centres in a stable shuffled order, greedily spaced
  const cands = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) if (open[j * nx + i]) cands.push([cx(i), cz(j), hash01(i * 92821 + j * 68917)]);
  cands.sort((a, b) => a[2] - b[2]);
  const sites = [];
  const near = new Map(); const key = (x, z) => Math.floor(x / R.spacing) + ':' + Math.floor(z / R.spacing);
  for (const [x, z, h] of cands) {
    let r = 0; for (const rr of R.radii) if (fits(x, z, rr)) { r = rr; break; }
    if (!r) continue;
    let clash = false;
    const gi = Math.floor(x / R.spacing), gj = Math.floor(z / R.spacing);
    for (let a = -1; a <= 1 && !clash; a++) for (let b = -1; b <= 1 && !clash; b++) for (const s of near.get((gi + a) + ':' + (gj + b)) || []) if (Math.hypot(s.x - x, s.z - z) < Math.max(R.spacing, s.r + r + 3)) { clash = true; break; }
    if (clash) continue;
    // how far the open paving reaches beyond the bed: >= 8 m means a square worth a palm ring
    let open = 0;
    for (const rr of R.openRadii) if (fits(x, z, rr)) { open = rr; break; }
    const site = { x, z, r, h, open };
    sites.push(site);
    const k = key(x, z); if (!near.has(k)) near.set(k, []); near.get(k).push(site);
  }
  return sites;
}
