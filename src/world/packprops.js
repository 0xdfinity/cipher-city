// USD Craft street furniture: collision proxies and textures dropped, CAD meshes clustered to toon-scale geometry.
// Each kind keeps the kit piece's measured height/footprint convention so existing placement, colliders and knock
// reactions remain valid. A kind without a pack model here (trash can, hydrant, signpost) draws the kit piece.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadGLTF } from '../core/assets.js';
import { floatGeometry } from '../utils/math.js';

// [glb, triangle budget, first cluster cell (source units), cell growth per try]. The bake coarsens the cell until
// the model fits its budget; 1.2 steps from 0.018 can undershoot a budget by a third, so raised kinds start finer
// (0.008) and step 1.05 to land near it. Budgets come from close sidewalk shots against the near-source mesh,
// silhouette first: at 112-146 the bench lost its rear posts (278 keeps both end frames with four legs, armrests and
// slats), at 80 the mailbox its plinth, at 69 the cone its reflective bands. Lamp, meter, signal and bus-stop sign read
// fine at their first bake. No trash can: its slatted shell folds into an open sheet even at 264 tris, so the kit bin
// stays. No hydrant: at 219 tris (240 budget) the 2 m eye gate still shows a flattened plank body with the side ports
// and bonnet flange as grey shards and a boxy steamer port, so the kit hydrant stays (bake rules 1 and 3).
export const MODELS = {
  lamp: ['street-lamp', 180, 0.018, 1.2],
  meter: ['parking-meter', 80, 0.018, 1.2], bench: ['park-bench', 300, 0.008, 1.05],
  signal: ['traffic-light', 200, 0.018, 1.2], busstop: ['bus-stop-sign', 140, 0.018, 1.2],
  mailbox: ['street-mailbox', 200, 0.008, 1.05], cone: ['traffic-cone', 320, 0.008, 1.05],
  jersey: ['jersey-barrier', 80, 0.018, 1.2], barrier: ['traffic-barrier', 150, 0.018, 1.2],
  // Lane A. The vending cabinet is thin 1-2 cm panels: any cell past ~1 cm folds front and back sheets into dark
  // flipped triangles (still at 282 tris), so it bakes at a 4 mm cell, which is the whole cabinet (bottles skipped).
  ev: ['ev-charging-station', 240, 0.008, 1.05], vending: ['vending-machine', 900, 0.004, 1.05],
  // Chunky ATM cabinet and controls. The signpost stays kit: its first fine-cell bake (4,970 -> 151 tris) twists the
  // thin pole and tears the footing at 2 m, so no second/coarser pack pass. No tower light: it is a 0.4 m industrial
  // stack and buildProps receives no construction/event sites where it could be placed honestly.
  atm: ['atm-machine', 420, 0.004, 1.05],
};
// Parts left out of the bake, by material name: the vending machine's twelve bottles (33k of its 48.6k triangles)
// stand behind glass that bakes opaque, so clustering them only spends budget on blobs nobody sees.
const SKIP = { vending: /bottle|label_/ };

function materialColor(m) {
  const n = (m.name || '').toLowerCase();
  if (/lens_red/.test(n)) return 0xFF5A5F;
  if (/lens_amber/.test(n)) return 0xF2C14E;
  if (/lens_green/.test(n)) return 0x5BE38A;
  if (/cone_orange|barricade_red/.test(n)) return 0xE86F3D;
  if (/reflective_white|powder_coated_white/.test(n)) return 0xF4ECDD;
  if (/powder_coated_blue|powder_blue/.test(n)) return 0x3976A8;
  if (/dark_green/.test(n)) return 0x3E6B5A;
  if (/teak/.test(n)) return 0xA0714F;
  if (/display|polycarbonate|photocell|tempered_glass|screen_glass|lcd_screen/.test(n)) return 0x31445B;
  if (/black|cast_base|cast_iron|hard_plastic/.test(n)) return 0x343642;
  if (/steel|aluminium|aluminum|galvani/.test(n)) return 0x8A93A0;
  return m.color?.getHex() || 0x8A93A0;
}

function cluster(geo, cell) {
  const source = geo.index ? geo.toNonIndexed() : geo;
  const P = source.attributes.position.array, ids = new Map(), sums = [], idx = new Int32Array(P.length / 3);
  for (let i = 0; i < idx.length; i++) {
    const k = `${Math.floor(P[i * 3] / cell)},${Math.floor(P[i * 3 + 1] / cell)},${Math.floor(P[i * 3 + 2] / cell)}`;
    let id = ids.get(k);
    if (id === undefined) { id = sums.length / 4; ids.set(k, id); sums.push(0, 0, 0, 0); }
    sums[id * 4] += P[i * 3]; sums[id * 4 + 1] += P[i * 3 + 1]; sums[id * 4 + 2] += P[i * 3 + 2]; sums[id * 4 + 3]++;
    idx[i] = id;
  }
  const V = new Float32Array(sums.length / 4 * 3);
  for (let i = 0; i < V.length / 3; i++) for (let k = 0; k < 3; k++) V[i * 3 + k] = sums[i * 4 + k] / sums[i * 4 + 3];
  const tris = [], seen = new Set();
  for (let t = 0; t < idx.length / 3; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    if (a === b || b === c || a === c) continue;
    const key = [a, b, c].sort((x, y) => x - y).join(',');
    if (!seen.has(key)) { seen.add(key); tris.push(a, b, c); }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(V, 3)); out.setIndex(tris); out.computeVertexNormals();
  return out.toNonIndexed();
}

// Re-bake one kind at another budget/cell, so bakeStreetFurniture can coarsen a model that misses its budget.
async function bake(kind, kitGeo, { budget = MODELS[kind][1], cell = MODELS[kind][2], step = MODELS[kind][3] } = {}) {
  const name = MODELS[kind][0], gltf = await loadGLTF(`usdcraft-props/${name}.glb`);
  gltf.scene.updateMatrixWorld(true);
  const parts = [];
  let srcTris = 0;
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    for (let p = o; p; p = p.parent) if (/^Collisions/.test(p.name)) return;
    const g = floatGeometry(o.geometry).applyMatrix4(o.matrixWorld);
    srcTris += g.attributes.position.count / 3;
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    if (SKIP[kind]?.test(m.name || '')) return;
    parts.push({ g, color: new THREE.Color(materialColor(m)) });
  });
  let merged = null;
  let used = cell;
  for (let mul = 1; mul < 40; mul *= step) {
    const baked = parts.map(({ g, color }) => {
      const p = cluster(g, Math.max(0.004, cell * mul));
      const n = p.attributes.position.count, C = new Float32Array(n * 3), S = new Float32Array(n);
      for (let i = 0; i < n; i++) { C[i * 3] = color.r; C[i * 3 + 1] = color.g; C[i * 3 + 2] = color.b; }
      p.setAttribute('color', new THREE.BufferAttribute(C, 3)); p.setAttribute('aSway', new THREE.BufferAttribute(S, 1));
      for (const k of Object.keys(p.attributes)) if (!['position', 'normal', 'color', 'aSway'].includes(k)) p.deleteAttribute(k);
      return p;
    });
    merged = mergeGeometries(baked, false); used = cell * mul;
    if (merged.attributes.position.count / 3 <= budget) break;
  }
  merged.computeBoundingBox();
  const b = merged.boundingBox, h = b.max.y - b.min.y;
  if (!kitGeo.boundingBox) kitGeo.computeBoundingBox();
  const targetH = kitGeo.boundingBox.max.y - kitGeo.boundingBox.min.y, scale = targetH / h;
  merged.scale(scale, scale, scale);
  merged.translate(-(b.min.x + b.max.x) * scale / 2, -b.min.y * scale + kitGeo.boundingBox.min.y, -(b.min.z + b.max.z) * scale / 2);
  merged.computeBoundingBox(); merged.computeBoundingSphere();
  return { geo: merged, srcTris, tris: merged.attributes.position.count / 3, cell: used };
}

export async function bakeStreetFurniture(kit) {
  const out = {}, stats = {};
  await Promise.all(Object.keys(MODELS).filter((k) => kit[k]).map(async (k) => {
    const baked = await bake(k, kit[k]);
    out[k] = baked.geo;
    stats[k] = { srcTris: baked.srcTris, tris: baked.tris, budget: MODELS[k][1] };
  }));
  return { geos: out, stats };
}
