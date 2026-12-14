// Street dressing: precomputed placements along every drivable street (outside the Right-of-Way keep-out
// and building footprints), streamed into shared InstancedMeshes around the player.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildKit, WIND_VERT } from './kit.js';
import { toonMat } from '../core/toon.js';
import { groundY, G, phys, groups, ALL } from '../core/physics.js';
import { loadGLTF } from '../core/assets.js';
import { CURB, WALK_W, tunnelPortals } from './roadnet.js';
import { ZONE, isInner } from './band.js';
import { TEST_MODE } from '../core/config.js';
import { hash01, seeded, floatGeometry } from '../utils/math.js';
import { SIGN_NAMES, makeSignLayer, billboardSpots, openingView } from './signs.js';
import { findParkSites } from './parks.js';
import { makeLooseProps, LIGHT } from './looseprops.js';
import { bakeStreetFurniture } from './packprops.js';

const RADIUS = 190;
const KIND_R = { tree: 0.68, palm: 0.68, lawn: 0.6, bush: 0.45, flowers: 0.4, meter: 0.55, hydrant: 0.55, trash: 0.55, newsA: 0.55, newsB: 0.55, newsC: 0.55, bikerack: 0.5, vent: 0.55, cone: 0.5, planter: 0.55, bench: 0.55, cart: 0.7, busstop: 0.55, mailbox: 0.55, ev: 0.55, vending: 0.55, atm: 0.55, signpost: 0.55, jersey: 0.55, barrier: 0.55 };
const MAX = { lamp: 260, hydrant: 120, meter: 260, trash: 140, bench: 130, newsA: 60, newsB: 60, newsC: 60, bikerack: 80, shelter: 30, cart: 40, vent: 40, planter: 120, signal: 90, cone: 60, awning: 420, tree: 0, palm: 0, bush: 0, flowers: 0, lawn: 0, busstop: 30, mailbox: 60, ev: 40, vending: 40, atm: 30, signpost: 40, jersey: 40, barrier: 40 };
// drawn by the one greenery BatchedMesh (all tree species, lawn beds, shrubs, flower beds), not an InstancedMesh each
const GREEN = new Set(['tree', 'palm', 'lawn', 'bush', 'flowers']);
// kit pieces with a front / long axis: local x runs along the street, local -z faces the road at yaw = faceRoad
const SQUARE = new Set(['shelter', 'cart', 'newsA', 'newsB', 'newsC', 'mailbox', 'busstop', 'bikerack', 'bench', 'ev', 'vending']);
const HEADROOM = 2.3; // m: awnings and wall signs clear a standing person over the paving below them
const AWNING_COLS = [0xE0524F, 0x3F7FC4, 0x2E9C7A, 0xF2C14E, 0x9B6BFF, 0xE87FA1, 0x3A3A55, 0xFF8A4C];

// Tree species from the Google Poly pack (real-world heights baked into each file). Each one's palette texture is
// sampled once per triangle into flat vertex colours (bark brown, leaf greens, frond highlights) and then dropped:
// no texture reaches the GPU. Before, every tree was painted one solid green because the material colour is a
// neutral 0.5 grey and the leaf test (`g > r * 0.9`) matched every triangle.
export const TREE_GLB = {
  oak: 'trees-google-poly/objects/oak-tree-0dtszfstwza/oak-tree-0dtszfstwza.glb',
  sycamore: 'trees-google-poly/objects/sycamore-tree-2s3-h6xexyc/sycamore-tree-2s3-h6xexyc.glb',
  elm: 'trees-google-poly/objects/elm-tree-68ool4zl6co/elm-tree-68ool4zl6co.glb',
  date: 'trees-google-poly/objects/date-palm-tree-f9hq8fjxn-o/date-palm-tree-f9hq8fjxn-o.glb',
  fan: 'trees-google-poly/objects/palm-tree-0wynxxlgrpx/palm-tree-0wynxxlgrpx.glb',
  queen: 'trees-google-poly/objects/queen-palm-tree-ficlbijglik/queen-palm-tree-ficlbijglik.glb',
  royal: 'trees-google-poly/objects/royal-palm-tree-7b7jn9ax3qs/royal-palm-tree-7b7jn9ax3qs.glb',
  lady: 'trees-google-poly/objects/lady-palm-tree-e0abya90ux5/lady-palm-tree-e0abya90ux5.glb',
};
const DECIDUOUS = new Set(['oak', 'sycamore', 'elm']);
// Every placed tree draws its own full geometry. There is deliberately no impostor swap: a tree
// that changes species/shape as the player approaches reads as the world morphing, and trees are
// small enough (a few thousand triangles) that the budget absorbs them.
const TREE_CAP = 460; // BatchedMesh instances: street trees + palms + park trees, shrubs and flower beds near the player
const _src = new THREE.Color(), _leaf = new THREE.Color(0x6E9A58), _bark = new THREE.Color(0x7A6150), _sun = new THREE.Color(0xB8CC6A), _cool = new THREE.Color(0x2F5A4A);

async function treeGeometry(url) {
  const g = await loadGLTF(url);
  const parts = [];
  g.scene.updateMatrixWorld(true);
  g.scene.traverse((o) => {
    if (!o.isMesh) return;
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    // palette texture, read back at 64 px: the downscale averages away the painted noise, which reads as flat toon
    // colour fields per triangle instead of speckle
    let px = null, S = 64;
    if (m.map && m.map.image) {
      const cv = document.createElement('canvas'); cv.width = cv.height = S;
      const cx = cv.getContext('2d', { willReadFrequently: true });
      cx.drawImage(m.map.image, 0, 0, S, S);
      px = cx.getImageData(0, 0, S, S).data;
      m.map.dispose();
    }
    const geo = floatGeometry(o.geometry).applyMatrix4(o.matrixWorld);
    const uv = geo.attributes.uv, pos = geo.attributes.position, n = pos.count;
    const ca = new Float32Array(n * 3), leafy = new Uint8Array(n);
    const sample = (u, v, acc) => {
      const i = ((Math.floor((u - Math.floor(u)) * S) % S) + Math.floor((v - Math.floor(v)) * S) % S * S) * 4;
      acc[0] += px[i]; acc[1] += px[i + 1]; acc[2] += px[i + 2];
    };
    for (let t = 0; t < n; t += 3) {
      const acc = [0, 0, 0];
      if (px && uv) {
        let cu = 0, cvv = 0;
        for (let k = 0; k < 3; k++) { const u = uv.getX(t + k), v = uv.getY(t + k); cu += u / 3; cvv += v / 3; sample(u, v, acc); }
        sample(cu, cvv, acc); sample(cu, cvv, acc); // centroid weighted double
        _src.setRGB(acc[0] / 1275, acc[1] / 1275, acc[2] / 1275, THREE.SRGBColorSpace);
      } else _src.set(0x6E9A58);
      const isLeaf = _src.g > _src.r * 1.05 && _src.g >= _src.b;
      // grade toward the city palette: Poly lime greens are pulled toward the kit's sage, bark toward warm brown
      _src.lerp(isLeaf ? _leaf : _bark, 0.35);
      for (let k = 0; k < 3; k++) { ca[(t + k) * 3] = _src.r; ca[(t + k) * 3 + 1] = _src.g; ca[(t + k) * 3 + 2] = _src.b; leafy[t + k] = isLeaf ? 1 : 0; }
    }
    for (const k of Object.keys(geo.attributes)) if (!['position', 'normal'].includes(k)) geo.deleteAttribute(k);
    if (!geo.attributes.normal) geo.computeVertexNormals();
    geo.setAttribute('color', new THREE.BufferAttribute(ca, 3));
    geo.userData.leafy = leafy;
    parts.push(geo);
  });
  const merged = mergeGeometries(parts, false);
  merged.computeBoundingBox();
  const bb = merged.boundingBox, H = bb.max.y - bb.min.y;
  merged.translate(0, -bb.min.y, 0);
  // canopy shading darker underneath, and wind weight rising with height (leaves only; trunks barely move)
  const pos = merged.attributes.position, col = merged.attributes.color, nrm = merged.attributes.normal, n = pos.count;
  const leafy = new Uint8Array(n); let o = 0; for (const p of parts) { leafy.set(p.userData.leafy, o); o += p.attributes.position.count; }
  const sw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const h = pos.getY(i) / H;
    if (leafy[i]) {
      // two-tone canopy that reads even in shade: faces turned up to the sky go sunlit yellow-green, faces turned
      // down go cool and dark, plus a small per-face jitter so a crown isn't one flat colour
      const ny = nrm.getY(i), f = Math.floor(i / 3);
      _src.setRGB(col.getX(i), col.getY(i), col.getZ(i));
      if (ny > 0) _src.lerp(_sun, 0.4 * ny); else _src.lerp(_cool, -0.35 * ny);
      const sh = (0.8 + 0.3 * h) * (0.92 + 0.16 * hash01(f * 1.37 + H));
      col.setXYZ(i, _src.r * sh, _src.g * sh, _src.b * sh);
    }
    sw[i] = leafy[i] ? h * h * 1.2 : h * 0.15;
  }
  merged.setAttribute('aSway', new THREE.BufferAttribute(sw, 1));
  merged.computeBoundingSphere();
  merged.userData.H = H; merged.userData.W = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z);
  return merged;
}

export async function buildProps(net, scene, avoid = [], mapData = null) {
  const kit = buildKit();
  const pack = await bakeStreetFurniture(kit);
  const species = Object.keys(TREE_GLB);
  const treeGeos = Object.fromEntries((await Promise.all(species.map((k) => treeGeometry(TREE_GLB[k]).catch((err) => { console.warn('tree', k, err); return null; }))))
    .map((g, i) => [species[i], g]).filter(([, g]) => g));
  const mat = toonMat({ vertexColors: true, side: THREE.DoubleSide }, { key: 'kit', hooks: WIND_VERT });

  // ---- placements ----
  const P = {}; for (const k of Object.keys(MAX)) P[k] = [];
  const signs = [];
  const rnd = seeded(1234);
  // `avoid` zones with `all` keep every prop clear of mission spots (the GPU pallet, the VC), the others only trees
  const okSpot = (x, z, clear = 0.45) => net.rowClearance(x, z) > CURB + clear && !net.insideBuilding(x, z, 0.4) && !avoid.some((a) => a.all && Math.hypot(x - a.x, z - a.z) < a.r);
  const avoided = (x, z) => avoid.some((a) => Math.hypot(x - a.x, z - a.z) < a.r);
  const awningSeen = new Set();
  for (const e of net.edges) {
    if (e.len < 14) continue;
    const r0 = (net.nodeR.get(e.from) || 0) + 3, r1 = (net.nodeR.get(e.to) || 0) + 3;
    const ndeg0 = net.deg.get(e.from) || 0;
    for (const side of [1, -1]) {
      // signals at the corner of signalled intersections (degree >= 3)
      if (ndeg0 >= 3 && side === 1 && e.len > 30) {
        const p = net.sample(e, r0 - 1.5, {});
        const rx = -p.dz * side, rz = p.dx * side;
        const x = p.x + rx * (e.half + ZONE.kerb), z = p.z + rz * (e.half + ZONE.kerb);
        if (okSpot(x, z, 0.3)) P.signal.push({ x, z, yaw: Math.atan2(rx, rz), s: 1 });
      }
      // Sparse Lane A corner dressing, all anchored to RoadNet stations. ATMs stand in the frontage band only where a
      // real low-rise shop wall is within 2.2 m; wayfinding signs use the opposite kerb. Existing baked jersey/traffic
      // barriers close a few corner aprons, long axis along the street. No tower lights: mapData has no work/event sites.
      if (ndeg0 >= 3 && e.len > 30) {
        const cs = r0 + 1.4, cp = net.sample(e, cs, {});
        const crx = -cp.dz * side, crz = cp.dx * side, face = Math.atan2(crx, crz);
        const ch = hash01(e.id * 337 + side * 17);
        if (!isInner(net, e, side, cs)) {
          if (side === 1 && ch < 0.075) {
            const x = cp.x + crx * (e.half + ZONE.frontage), z = cp.z + crz * (e.half + ZONE.frontage);
            const wall = net.nearestWall(x, z, 2.2);
            if (wall && wall.f.h < 60 && okSpot(x, z, 0.6)) P.atm.push({ x, z, yaw: face + Math.PI, s: 1 });
          } else if (side === -1 && ch < 0.06) {
            const x = cp.x + crx * (e.half + ZONE.furniture), z = cp.z + crz * (e.half + ZONE.furniture);
            if (okSpot(x, z, 0.35)) P.signpost.push({ x, z, yaw: face + Math.PI, s: 1 });
          }
          const bh = hash01(e.id * 587 + side * 29);
          if (bh < 0.035) {
            const bs = r0 + 5.4, bp = net.sample(e, bs, {});
            const brx = -bp.dz * side, brz = bp.dx * side;
            const x = bp.x + brx * (e.half + ZONE.furniture), z = bp.z + brz * (e.half + ZONE.furniture);
            if (!isInner(net, e, side, bs) && okSpot(x, z, 0.65)) P[bh < 0.0175 ? 'jersey' : 'barrier'].push({ x, z, yaw: Math.atan2(brx, brz), s: 1 });
          }
        }
      }
      // Junction corners are raised and kerbed (corners.js / streetmesh.js);
      // bollard fences were cut: they read as a fence and left the apex open.
      let s = r0 + rnd() * 4;
      let k = 0;
      while (s < e.len - r1) {
        const p = net.sample(e, s, {});
        const rx = -p.dz * side, rz = p.dx * side; // outward from road centre
        const median = isInner(net, e, side, s); // dual carriageway: the facing side is the median, not a sidewalk
        const faceRoad = Math.atan2(rx, rz); // local -z points to road when yaw = atan2(rx, rz)
        const curbX = p.x + rx * (e.half + ZONE.furniture), curbZ = p.z + rz * (e.half + ZONE.furniture);
        const h = hash01(e.id * 131 + s * 7.3 + side * 3);
        if (!median && okSpot(curbX, curbZ)) {
          if (k % 4 === 0) P.lamp.push({ x: curbX, z: curbZ, yaw: faceRoad, s: 1 });
          else if (k % 4 === 2) {
            let type = h < 0.38 ? 'tree' : h < 0.5 ? 'hydrant' : h < 0.62 ? 'bikerack' : h < 0.73 ? 'newsA' : h < 0.76 ? 'mailbox' : h < 0.81 ? 'newsC' : h < 0.86 ? 'cart' : h < 0.875 ? 'vent' : h < 0.9 ? 'cone' : h < 0.95 ? 'shelter' : 'palm';
            if ((type === 'tree' || type === 'palm') && avoided(curbX, curbZ)) type = h < 0.2 ? 'newsA' : 'bikerack';
            // Furniture with a front or a long axis sits square to the kerb: shelters, carts, news boxes and bike
            // racks run along the street (they used to take up to +-17 deg of random skew, and bike racks stood
            // across the sidewalk). Only round things (trees, hydrants, vents) keep a random turn.
            const yawJ = faceRoad + (SQUARE.has(type) ? 0 : (h - 0.5) * 0.6);
            const x = type === 'shelter' || type === 'cart' ? p.x + rx * (e.half + ZONE.wide) : curbX;
            const z = type === 'shelter' || type === 'cart' ? p.z + rz * (e.half + ZONE.wide) : curbZ;
            if (okSpot(x, z, type === 'shelter' ? 0.8 : 0.4)) P[type].push({ x, z, yaw: yawJ + (type === 'shelter' ? Math.PI : 0), s: 0.85 + h * 0.3 });
          } else {
            // Lane A pack pieces, sparse (their own hash, so they don't follow the meter/frontage pattern): about one
            // meter slot in 25 holds an EV charger instead, screen and plug toward the kerb lane, and about one
            // frontage slot in 12 a vending machine with its back to the shop wall, glass toward the street.
            const h2 = hash01(e.id * 71 + s * 3.1 + side * 5);
            P[h2 < 0.04 ? 'ev' : 'meter'].push({ x: curbX, z: curbZ, yaw: faceRoad + Math.PI, s: 1 });
            if (h > 0.6) {
              const bx = p.x + rx * (e.half + ZONE.frontage), bz = p.z + rz * (e.half + ZONE.frontage);
              const type = h2 > 0.92 ? 'vending' : h > 0.8 ? 'trash' : h > 0.7 ? 'bench' : 'planter';
              if (okSpot(bx, bz, type === 'vending' ? 0.6 : 0.45)) P[type].push({ x: bx, z: bz, yaw: faceRoad + Math.PI, s: 1 });
            }
          }
        }
        // storefront dressing on the building wall behind the sidewalk (none across a dual carriageway's median)
        if (median) { s += 3.4 + rnd() * 1.2; k++; continue; }
        const ox = p.x + rx * (e.half + WALK_W + 0.5), oz = p.z + rz * (e.half + WALK_W + 0.5);
        const wall = net.nearestWall(ox, oz, 4.5);
        if (wall && wall.f.h < 60) {
          const key = Math.round(wall.qx / 5) + ':' + Math.round(wall.qz / 5);
          if (!awningSeen.has(key)) {
            awningSeen.add(key);
            const wx = wall.bx - wall.ax, wz = wall.bz - wall.az, wl = Math.hypot(wx, wz) || 1;
            let nx = wz / wl, nz = -wx / wl;
            if ((ox - wall.qx) * nx + (oz - wall.qz) * nz < 0) { nx = -nx; nz = -nz; }
            const yaw = Math.atan2(nx, nz);
            const ax = wall.qx + nx * 0.05, az = wall.qz + nz * 0.05;
            if (net.rowClearance(ax + nx * 1.2, az + nz * 1.2) > 0.3) {
              // Hung from the storefront floor (the pavement at this wall, facades.js), not base_m: the highest bay
              // floor under the piece's width, so a canopy over a stepped, sloping frontage clears every bay. Where the
              // paving rises away from the wall (a ramp up to the kerb slab), the piece also keeps HEADROOM over the
              // paving under its lowest edge: the awning's valance 1.15 m out, a blade disc 0.35-1.6 m out.
              const t = Math.hypot(wall.qx - wall.ax, wall.qz - wall.az) / wl, aw = 3.2 + h * 2.5;
              const floorUnder = (half) => {
                let y = -1e9;
                for (let o = -half; o <= half + 1e-6; o += Math.max(0.5, half / 3)) y = Math.max(y, wall.f.shopFloor(wall.i, t + o / wl));
                return y;
              };
              const paveUnder = (half, out, y0) => {
                let y = -1e9;
                for (let o = -half; o <= half + 1e-6; o += Math.max(0.5, half / 3)) {
                  const g = groundY(ax + nx * out - nz * o, az + nz * out + nx * o, y0 + 20, 420, net.buildingColliders);
                  if (g !== null) y = Math.max(y, g);
                }
                return y;
              };
              // a wall whose top is buried by the street (a low building below a steep hill) gets no dressing
              const buried = floorUnder(0) + 3.4 > wall.f.top;
              if (h < 0.62 && !buried) {
                const y = floorUnder(aw / 2) + 3.35;
                P.awning.push({ x: ax, z: az, y: Math.max(y, paveUnder(aw / 2, 1.15, y) + HEADROOM + 0.51), yaw, s: aw, col: AWNING_COLS[Math.floor(h * 97) % AWNING_COLS.length] });
              }
              if (h > 0.3 && !buried) {
                const blade = h > 0.75, y = floorUnder(blade ? 0 : 2.1) + (h < 0.62 ? 4.6 : 3.6);
                const low = blade ? Math.max(paveUnder(0, 0.35, y), paveUnder(0, 1.6, y)) + HEADROOM + 0.62 : paveUnder(2.1, 0.4, y) + HEADROOM + 0.53;
                signs.push({ x: ax, z: az, y: Math.max(y, low), yaw, nx, nz, id: Math.floor(hash01(h * 999) * SIGN_NAMES.length), blade });
              }
            }
          }
        }
        s += 3.4 + rnd() * 1.2;
        k++;
      }
    }
  }
  // street lamps from pois are already covered by the ~14 m infill along each street (k % 4)

  // street trees: a mix of broadleaf species at 7-9 m, palms at 6-8 m (the files are 9-15 m, real-world size)
  for (const it of P.tree) {
    const h = hash01(it.x * 0.37 + it.z * 1.91);
    it.g = h < 0.5 ? 'oak' : 'sycamore'; // the light ones (470 / 650 tris); elm (2,250) is kept for parks
    it.s = 0.58 + 0.14 * hash01(h * 71);
    it.crown = 5.5; // m: a sidewalk tree is pruned to the width of the pavement, not left 10-15 m wide
  }
  for (const it of P.palm) {
    const h = hash01(it.x * 0.53 + it.z * 1.37);
    it.g = h < 0.55 ? 'date' : 'fan'; // queen / royal (3,100-3,900 tris) only in parks
    it.s = 0.62 + 0.16 * hash01(h * 53);
  }

  // Park pockets: open paving well back from the carriageway (plazas, wide setbacks) gets a raised lawn bed with a
  // cluster of trees, shrubs and flower beds, and a bench facing out from the bed.
  const parkSites = mapData ? findParkSites(net, mapData, avoid) : [];
  let nParks = 0, nSquares = 0;
  for (const site of parkSites) {
    const y0 = groundY(site.x, site.z, 200);
    if (y0 === null || y0 < 1.6) continue; // no ground, or the shoreline
    let lo = y0, hi = y0;
    for (let a = 0; a < 8; a++) { const y = groundY(site.x + Math.cos(a * 0.785) * site.r, site.z + Math.sin(a * 0.785) * site.r, 200); if (y === null) { hi = 1e9; break; } lo = Math.min(lo, y); hi = Math.max(hi, y); }
    if (hi - lo > 0.5) continue; // too steep for a flat bed
    nParks++;
    const r = site.r, h = site.h, top = y0 + 0.16, rot = h * Math.PI * 2;
    const at = (ang, d) => ({ x: site.x + Math.cos(rot + ang) * d * r, z: site.z + Math.sin(rot + ang) * d * r });
    P.lawn.push({ x: site.x, z: site.z, y: y0, yaw: rot, s: r });
    // A big open square reads as a plaza only if it is planted like one: palms, not the usual shade trees.
    const square = (site.open || 0) >= 8;
    if (square) nSquares += 1;
    const palmy = square || hash01(h * 997) < 0.3;
    const pick = (i) => { const q = hash01(h * 131 + i * 17); return palmy ? (q < 0.45 ? 'queen' : q < 0.8 || r < 6 ? 'fan' : 'royal') : (q < 0.4 ? 'oak' : q < 0.72 ? 'sycamore' : 'elm'); };
    const nTrees = r >= 6.5 ? 3 : r >= 5 ? 2 : 1;
    for (let i = 0; i < nTrees; i++) {
      const p = nTrees === 1 ? at(0, 0.1) : at((i / nTrees) * Math.PI * 2, 0.45);
      const g = pick(i);
      (DECIDUOUS.has(g) ? P.tree : P.palm).push({ ...p, y: top, yaw: hash01(h * 7 + i) * 6.28, s: (DECIDUOUS.has(g) ? 0.66 : 0.7) + 0.2 * hash01(h * 19 + i), crown: 2 * r * 0.75, g });
    }
    // Squares and plazas: a ring of palms around the bed, on the open paving itself.
    if (square) {
      const nRing = 5 + Math.round(hash01(h * 61) * 3); // 5-8
      const ring = Math.max(r + 1.2, site.open * 0.7);
      for (let i = 0; i < nRing; i++) {
        const ang = ((i + 0.5) / nRing) * Math.PI * 2 + rot;
        const px = site.x + Math.cos(ang) * ring, pz = site.z + Math.sin(ang) * ring;
        const py = groundY(px, pz, 200);
        if (py === null) continue;
        P.palm.push({
          x: px, z: pz, y: py + 0.02, yaw: ang * 3.1,
          s: 0.9 + 0.35 * hash01(h * 43 + i),
          crown: 2 * site.open * 0.5,
          g: i % 3 === 0 ? 'queen' : 'fan',
        });
      }
    }
    for (let i = 0; i < 3; i++) {
      const ang = ((i + 0.5) / 3) * Math.PI * 2 + 0.4;
      if (i === 2 && r >= 5) P.palm.push({ ...at(ang, 0.72), y: top, yaw: ang * 3, s: 0.9 + 0.3 * hash01(h * 3 + i), g: 'lady' });
      else P.bush.push({ ...at(ang, 0.72), y: top, yaw: ang * 5, s: 0.7 + 0.35 * hash01(h * 5 + i) });
      P.flowers.push({ ...at(ang + 0.9, 0.68), y: top, yaw: ang * 2, s: 0.8 + 0.4 * hash01(h * 11 + i) });
    }
    // a bench just outside the bed, its back to the planting, looking out over the plaza
    const bp = at(0.5, 1 + 0.75 / r), out = Math.atan2(bp.x - site.x, bp.z - site.z);
    if (okSpot(bp.x, bp.z, 2) && !net.insideBuilding(bp.x, bp.z, 1)) P.bench.push({ ...bp, yaw: out, s: 1 });
  }
  // A pack bus-stop marker stands at the end of each existing shelter; no full shelter mesh exists in the pack.
  for (const it of P.shelter) {
    const x = it.x + Math.cos(it.yaw) * 2.2, z = it.z - Math.sin(it.yaw) * 2.2;
    if (okSpot(x, z, 0.3)) P.busstop.push({ x, z, yaw: it.yaw, s: 1 });
  }
  // Tunnel mouths that open metres below the street (Stockton at Bush): barricade the lip with jersey
  // barriers and back the row with one solid static box, so a car or player cannot drop into the bore.
  const portals = mapData?.streets ? tunnelPortals(mapData.streets.edges) : [];
  for (const pt of portals) {
    const ax = -pt.dz, az = pt.dx; // across the mouth
    const yaw = Math.atan2(ax, az);
    const n = Math.max(3, Math.ceil(pt.width / 2.2));
    // The row stands on whatever ground is under the pose. At a level mouth that is the surface height, but a steep
    // approach (a 40 % grade) drops a couple of metres over the 2 m the pose sits off the surface endpoint, where a
    // fixed pt.y left the barriers hanging in the air (the mouth south of the Stockton tunnel). Falls back to pt.y.
    const gy = (x, z) => groundY(x, z, pt.y + 6, 20) ?? pt.y;
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * (pt.width / n);
      const x = pt.x + ax * off, z = pt.z + az * off;
      P.jersey.push({ x, z, y: gy(x, z), yaw, s: 1, fixed: true });
    }
    // three's Y rotation maps local +x to (cos, 0, -sin): this turns the box's long axis across the mouth
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-az, ax));
    phys.world.createCollider(
      phys.R.ColliderDesc.cuboid(pt.width / 2, 1.5, 0.45)
        .setTranslation(pt.x, gy(pt.x, pt.z) + 1.3, pt.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setCollisionGroups(groups(G.BOUNDARY, ALL)), // BOUNDARY: solid for cars and people, ignored by ground rays
    );
  }

  console.info(`[props] ${nParks} park pockets (${nSquares} squares) of ${parkSites.length} open sites; ${P.tree.length} broadleaf trees, ${P.palm.length} palms`);

  // test mode: where every placed piece stands relative to the carriageway edge (BANDPROPS line, tools/band-audit.mjs
  // covers the same question offline): p10/p50/p90 rowClearance per kind, and how many stand on the asphalt, past the
  // back of the sidewalk band, or with part of their footprint overhanging the kerb
  if (TEST_MODE) {
    const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2); };
    const by = {};
    for (const [k, list] of Object.entries(P)) {
      if (!list.length) continue;
      const rc = list.map((it) => net.rowClearance(it.x, it.z));
      by[k] = { n: list.length, p10: pct(rc, 0.1), p50: pct(rc, 0.5), p90: pct(rc, 0.9), onAsphalt: rc.filter((r) => r < 0).length, pastBand: rc.filter((r) => r > WALK_W).length };
    }
    console.error('BANDPROPS ' + JSON.stringify(by));
  }

  // ---- instanced meshes, streamed by distance ----
  const meshes = {};
  for (const [k, list] of Object.entries(P)) {
    for (const it of list) if (it.y === undefined) it.y = groundY(it.x, it.z, 200) ?? 0;
    if (!kit[k] || !list.length || GREEN.has(k)) continue;
    const im = new THREE.InstancedMesh(pack.geos[k] || kit[k], mat, Math.min(MAX[k], list.length));
    im.castShadow = ['lamp', 'shelter', 'signal', 'cart'].includes(k);
    im.receiveShadow = true;
    im.frustumCulled = false;
    im.count = 0;
    scene.add(im);
    meshes[k] = { im, list };
  }
  // All greenery in one BatchedMesh: eight tree species, lawn beds, shrubs and flower beds are one draw call
  // (plus one in the shadow pass), where the old tree + palm InstancedMeshes cost four and one per species would
  // cost two each. Instances are culled one by one against the camera and the shadow camera.
  const batchGeos = { ...treeGeos, lawn: kit.lawn, bush: kit.bush, flowers: kit.flowers };
  let nVerts = 0; for (const g of Object.values(batchGeos)) nVerts += g.attributes.position.count;
  const trees = new THREE.BatchedMesh(TREE_CAP, nVerts, 0, mat);
  const geoId = {}; for (const [k, g] of Object.entries(batchGeos)) geoId[k] = trees.addGeometry(g);
  // per-instance scale: height from it.s, crown width capped at it.crown metres (x/z squeezed, never stretched)
  const treeScale = (it) => {
    if (it.g === 'lawn') return _s.set(it.s, 1, it.s); // bed radius on x/z only
    const g = batchGeos[it.g], W = g.userData.W;
    const sxz = W && it.crown ? Math.min(it.s, it.crown / W) : it.s;
    return _s.set(sxz, it.s, sxz);
  };
  trees.castShadow = true; trees.receiveShadow = true; trees.frustumCulled = false;
  scene.add(trees);
  const greens = [];
  for (const k of GREEN) for (const it of P[k]) { if (!it.g) it.g = k; if (batchGeos[it.g]) greens.push(it); }
  let treesUsed = 0;
  // Street furniture blocks people but not cars: a car that clips a lamp, hydrant or meter knocks it over
  // (sparks + clang + a speed toll) instead of stopping dead on an invisible post.
  const KNOCK = ['lamp', 'hydrant', 'tree', 'palm', 'bush', 'signal', 'meter', 'trash', 'newsA', 'newsB', 'newsC', 'mailbox', 'busstop', 'bikerack', 'bench', 'planter', 'cone', 'vent', 'cart', 'ev', 'vending', 'atm', 'signpost', 'jersey', 'barrier'];
  const knockGrid = new Map();
  const cellKey = (x, z) => Math.floor(x / 20) + ':' + Math.floor(z / 20);
  {
    for (const k of KNOCK) for (const it of (P[k] || [])) {
      it.kind = k;
      const key = cellKey(it.x, it.z);
      if (!knockGrid.has(key)) knockGrid.set(key, []);
      knockGrid.get(key).push(it);
      it.collider = it.fixed ? null : propCollider(k, it);
    }
  }

  // One rule for every knockable prop (L6): people collide with it, cars don't (they knock it over instead). Before,
  // only lamps, hydrants, trees, palms and signals had a collider; meters, trash cans, news boxes, bike racks,
  // benches, planters, cones, vents and food carts were walk-through. Tall props (arms, canopies) keep a post at
  // the trunk; the rest get their kit piece's bounding box, scaled and turned with the instance, footprint trimmed
  // 10 %, capped at 1.6 m tall. Visual-only by design: bus shelters, awnings and signs (canopies you walk under).
  function propCollider(k, it) {
    const R2 = phys.R, grp = groups(G.PROP, ALL & ~G.CAR);
    if (['lamp', 'tree', 'palm', 'signal'].includes(k)) {
      return phys.world.createCollider(R2.ColliderDesc.cuboid(0.2, 1.6, 0.2).setTranslation(it.x, it.y + 1.1, it.z).setCollisionGroups(grp));
    }
    const g = kit[k];
    if (!g) return null;
    if (!g.boundingBox) g.computeBoundingBox();
    const b = g.boundingBox, s = it.s || 1;
    const hx = Math.max(0.08, ((b.max.x - b.min.x) / 2) * s * 0.9), hz = Math.max(0.08, ((b.max.z - b.min.z) / 2) * s * 0.9);
    const hy = Math.min(0.8, ((b.max.y - b.min.y) / 2) * s);
    // box centre in the instance's frame, turned by its yaw
    const cx = ((b.min.x + b.max.x) / 2) * s, cz = ((b.min.z + b.max.z) / 2) * s, c = Math.cos(it.yaw), sn = Math.sin(it.yaw);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), it.yaw);
    return phys.world.createCollider(R2.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(it.x + cx * c + cz * sn, it.y + b.min.y * s + hy, it.z - cx * sn + cz * c)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setCollisionGroups(grp));
  }
  const KR = { lamp: 0.25, signal: 0.25, tree: 0.3, palm: 0.35, bush: 0.6, hydrant: 0.25, meter: 0.15, trash: 0.3, newsA: 0.3, newsB: 0.3, newsC: 0.3, mailbox: 0.3, busstop: 0.25, bikerack: 0.8, bench: 0.9, planter: 0.5, cone: 0.2, vent: 0.25, cart: 0.8, ev: 0.25, vending: 0.45, atm: 0.4, signpost: 0.2, jersey: 0.8, barrier: 0.7 };
  function knockCheck(vehicles, onKnock) {
    for (const v of vehicles) {
      const sp = Math.abs(v.speed);
      if (sp < 2.5) continue;
      const p = v.curP, h = v.heading(), fx = Math.sin(h), fz = Math.cos(h);
      const hl = v.tpl.size.z / 2 + 0.2, hw = v.tpl.size.x / 2 + 0.1;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const list = knockGrid.get((Math.floor(p.x / 20) + dx) + ':' + (Math.floor(p.z / 20) + dz));
        if (!list) continue;
        for (const it of list) {
          const light = LIGHT.has(it.kind);
          if (it.fixed) continue;
          if (it.knocked && !light) continue;
          const rx = it.x - p.x, rz = it.z - p.z;
          const lon = rx * fx + rz * fz, lat = rx * -fz + rz * fx, r = KR[it.kind] || 0.3;
          if (Math.abs(lon) < hl + r && Math.abs(lat) < hw + r && Math.abs(it.y - p.y) < 2) {
            // light furniture tumbles away and skids to the kerb (looseprops.js); a can already down is kicked on
            if (light) { if (loose.carHit(v, it, sp) && onKnock) onKnock(v, it, sp); continue; }
            it.knocked = true;
            if (it.collider) { phys.world.removeCollider(it.collider, false); it.collider = null; }
            // topple away from the car, in its direction of travel
            const lv = v.body.linvel(), l = Math.hypot(lv.x, lv.z) || 1;
            const axis = new THREE.Vector3(lv.z / l, 0, -lv.x / l);
            it.tilt = new THREE.Quaternion().setFromAxisAngle(axis, 1.45);
            // shoved 0.8 m along, but never out onto the carriageway (it falls where it stood instead)
            const nx = it.x + (lv.x / l) * 0.8, nz = it.z + (lv.z / l) * 0.8;
            if (net.rowClearance(nx, nz) > CURB + 0.25 && !net.insideBuilding(nx, nz, 0.3)) { it.x = nx; it.z = nz; }
            onKnock && onKnock(v, it, sp);
            lastC = null; // restream with the toppled pose
          }
        }
      }
    }
  }

  // light furniture people and cars can move (trash cans, news boxes, cones): its own slot in the shared
  // InstancedMesh is rewritten as it slides and tips
  const dirty = new Set();
  const place = (it) => {
    const m = meshes[it.kind];
    if (!m || it._ii === undefined || it._ii < 0) return;
    _q.setFromAxisAngle(UP, it.yaw);
    if (it.tilt) _q.premultiply(it.tilt);
    _s.setScalar(it.s);
    _p.set(it.x, it.y, it.z);
    const im = m.im;
    im.setMatrixAt(it._ii, _m.compose(_p, _q, _s));
    dirty.add(im);
  };
  const loose = makeLooseProps({ net, groundY, phys, grid: knockGrid, place });
  // fixed step: people on foot (and riders) push light props; `people` = [{ p, vx, vz, who }]
  function pushCheck(dt, people) { loose.step(dt, people); }
  // render: upload the instance slots the step rewrote
  function flush() { for (const im of dirty) im.instanceMatrix.needsUpdate = true; dirty.clear(); }

  // signs: fascias, blades and rooftop billboards, one merged mesh + one atlas rebuilt per stream (signs.js)
  const signLayer = await makeSignLayer(scene, signs); // also thins out signs that would overlap
  // ...plus one board turned to face the opening view up 2nd Street, where the canyon hides the roof-edge ones
  const boards = billboardSpots(net, [openingView(net)]);

  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _c = new THREE.Color(), UP = new THREE.Vector3(0, 1, 0);
  let lastC = null;
  const visible = { counts: {} };

  // Greenery streams on its own clock. Calling it from the 60 m furniture restream made trees appear and
  // disappear in batches at arbitrary moments; here the set only changes when an item crosses its radius,
  // with a 4 m hysteresis band so an item sitting on the edge cannot flicker in and out.
  const TREE_R = RADIUS * KIND_R.tree, SHRUB_R = RADIUS * KIND_R.bush, LAWN_R = RADIUS * KIND_R.lawn;
  const slotOf = new Map(); // item -> BatchedMesh instance id
  const freeSlots = [];
  let treeCenter = null;
  const radiusOf = (it) => (it.g === 'lawn' ? LAWN_R : it.g === 'bush' || it.g === 'flowers' || it.g === 'lady' ? SHRUB_R : TREE_R);
  function writeTree(it, slot) {
    const g = it.g;
    trees.setGeometryIdAt(slot, geoId[g]);
    _q.setFromAxisAngle(UP, it.yaw);
    if (it.tilt) _q.premultiply(it.tilt);
    treeScale(it);
    _p.set(it.x, it.y, it.z);
    trees.setMatrixAt(slot, _m.compose(_p, _q, _s));
    const v = 0.9 + 0.2 * hash01(it.x * 3.1 + it.z * 0.7); // a little per-tree light/dark variety
    trees.setColorAt(slot, _c.setRGB(v, v * (0.97 + 0.06 * hash01(it.z * 1.7)), v * 0.96));
    trees.setVisibleAt(slot, true);
  }
  function updateTrees(center, force = false) {
    if (!force && treeCenter && Math.hypot(center.x - treeCenter.x, center.z - treeCenter.z) < 6) return;
    treeCenter = { x: center.x, z: center.z };
    const want = [];
    for (const it of greens) {
      const d = Math.hypot(it.x - center.x, it.z - center.z);
      it._d = d;
      const r = radiusOf(it);
      if (slotOf.has(it) ? d <= r + 4 : d <= r - 4) want.push(it);
    }
    want.sort((a, b) => a._d - b._d);
    const keep = want.length > TREE_CAP ? want.slice(0, TREE_CAP) : want;
    const kept = new Set(keep);
    for (const it of slotOf.keys()) {
      if (kept.has(it)) continue;
      const slot = slotOf.get(it);
      trees.setVisibleAt(slot, false);
      freeSlots.push(slot);
      slotOf.delete(it);
    }
    let tris = 0;
    for (const it of keep) {
      let slot = slotOf.get(it);
      if (slot === undefined) {
        slot = freeSlots.pop();
        if (slot === undefined) { slot = treesUsed++; trees.addInstance(geoId[it.g]); }
        slotOf.set(it, slot);
      }
      writeTree(it, slot);
      tris += batchGeos[it.g].attributes.position.count / 3;
    }
    visible.counts.trees = keep.length; visible.counts.treeTris = tris;
  }
  function stream(center, force = false) {
    if (!force && lastC && Math.hypot(center.x - lastC.x, center.z - lastC.z) < 60) return;
    lastC = { x: center.x, z: center.z };
    for (const [k, { im, list }] of Object.entries(meshes)) {
      let n = 0;
      const rad = RADIUS * (KIND_R[k] || 1);
      const items = list.filter((it) => {
        it._ii = -1;
        const near = Math.hypot(it.x - center.x, it.z - center.z) < rad;
        if (!near && it.lp) loose.tidy(it, (q) => propCollider(q.kind, q)); // moved, now well out of sight: put back
        return near;
      }).sort((a, b) => Math.hypot(a.x - center.x, a.z - center.z) - Math.hypot(b.x - center.x, b.z - center.z));
      for (const it of items) {
        if (n >= im.instanceMatrix.count) break;
        _q.setFromAxisAngle(UP, it.yaw);
        if (it.tilt) _q.premultiply(it.tilt);
        if (k === 'awning') _s.set(it.s, 1, 1); else _s.setScalar(it.s);
        _p.set(it.x, it.y, it.z);
        _m.compose(_p, _q, _s);
        im.setMatrixAt(n, _m);
        it._ii = n;
        _c.set(it.col || 0xffffff);
        if (k === 'awning' || it.col) im.setColorAt(n, _c);
        n++;
      }
      im.count = n;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      visible.counts[k] = n;
    }
    updateTrees(center, true);
    // rebuild signs near the player (billboards read from further off)
    const near = signs.filter((s) => Math.hypot(s.x - center.x, s.z - center.z) < RADIUS * 0.8);
    for (const s of boards) if (Math.hypot(s.x - center.x, s.z - center.z) < RADIUS * 1.6) near.push(s);
    signLayer.build(near);
    visible.counts.signs = near.length;
  }

  return { stream, updateTrees, P, signs, lampList: P.lamp, knockCheck, pushCheck, flush, loose, packStats: pack.stats };
}
