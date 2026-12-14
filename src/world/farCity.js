// Distant far-shore skyline built from the Kenney City Kit Commercial low-detail GLBs (CC0).
//
// The kit is an atlas-textured box-modelling set: every variant is a handful of shaped facade/roof
// faces with one shared colour-map texture. For distance we do not want a PBR/texture draw, so each
// variant's atlas colour is sampled once per face and baked into vertex colours; every instance is
// then transformed into world space and all of them are merged into a single BufferGeometry. The
// result is one draw call with the same toon + aerial-perspective look as the procedural horizon band
// (see horizon.js `aerialMat`), so the silhouettes sit under the cel shading and haze rather than
// reading as a flat texture wall.
//
// Deterministic: layout comes from a seeded PRNG, never wall-clock time. Visual only: no colliders,
// no shadows. If the GLBs cannot load (or no atlas sampling is possible) the caller keeps the small
// procedural box skyline as the fallback; this module never throws into boot.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadGLTF } from '../core/assets.js';
import { clamp, hash01, seeded, floatGeometry } from '../utils/math.js';
import { toonMat } from '../core/toon.js';

// ---------------------------------------------------------------------------------------------
// Tweak these first.
// ---------------------------------------------------------------------------------------------

/** Kenney kit folder prefix (catalog ids are `<KIT>__<variant>`). */
export const KIT = 'city-kit-commercial';

/** Downtown massing: tall, setback-heavy skyscraper silhouettes. */
export const TOWER_VARIANTS = [
  'building-skyscraper-a',
  'building-skyscraper-b',
  'building-skyscraper-c',
  'building-skyscraper-d',
  'building-skyscraper-e',
];

/** Mid-rise blocks: still shaped (roof lips, setbacks) but much cheaper than the skyscrapers. */
export const MID_VARIANTS = [
  'low-detail-building-a',
  'low-detail-building-b',
  'low-detail-building-g',
  'low-detail-building-j',
  'low-detail-building-l',
  'low-detail-building-m',
  'low-detail-building-wide-b',
];

/** Low-rise edge fill: the cheapest silhouettes, spread wide along the shore. */
export const LOW_VARIANTS = [
  'low-detail-building-c',
  'low-detail-building-d',
  'low-detail-building-e',
  'low-detail-building-f',
  'low-detail-building-i',
  'low-detail-building-k',
  'low-detail-building-n',
  'low-detail-building-wide-a',
];

/**
 * Layout. `towers/mid/low` are instance counts; the cluster sits inland of the bridge cut in the
 * horizon's land-local frame (u across the shore, v inland). Heights come from a Gaussian profile
 * centred on the cluster so downtown rises out of the low-rise edge.
 */
export const PLACE = {
  towers: 16,
  mid: 40,
  low: 76,
  seed: 0x5eedfa12,
  /** Landing/land-local bounds, metres. Matches horizon.js LAND (width 2600, depth 900). */
  uHalf: 1196,
  vMin: 24,
  vMax: 388,
  cluster: { u: 140, v: 170, sigU: 360, sigV: 210, peak: 186, base: 30 },
  towerSpread: 0.7,
  midClusterChance: 0.62,
  /** Target heights in metres before the caller's skyline scale. */
  towerHeight: [70, 225],
  midHeight: [26, 92],
  lowHeight: [11, 38],
  /** Per-instance footprint scale (x/z) so the massing does not read as one repeated tower. */
  width: [0.86, 1.14],
  /** Per-instance colour balance. */
  tint: [0.92, 1.08],
  /** Yaw jitter around the bridge frame, radians. */
  yawJitter: 0.32,
  /** Building bases are sunk this far into the hill so slopes never show a floating gap. */
  sink: 3,
};

/** Hard triangle ceiling for the merged Kenney mesh (spawn-view headroom). */
export const MAX_FAR_TRIS = 45000;

/** Measured triangle counts, used to estimate the plan before the GLBs load. */
export const VARIANT_TRIS = {
  'building-skyscraper-a': 1292,
  'building-skyscraper-b': 1592,
  'building-skyscraper-c': 1704,
  'building-skyscraper-d': 1892,
  'building-skyscraper-e': 1156,
  'low-detail-building-a': 188,
  'low-detail-building-b': 200,
  'low-detail-building-c': 142,
  'low-detail-building-d': 106,
  'low-detail-building-e': 96,
  'low-detail-building-f': 88,
  'low-detail-building-g': 200,
  'low-detail-building-i': 152,
  'low-detail-building-j': 188,
  'low-detail-building-k': 86,
  'low-detail-building-l': 150,
  'low-detail-building-m': 188,
  'low-detail-building-n': 62,
  'low-detail-building-wide-a': 156,
  'low-detail-building-wide-b': 246,
};

const UP = new THREE.Vector3(0, 1, 0);
const SINK_SHADE = 0.86;

// ---------------------------------------------------------------------------------------------
// Deterministic layout (pure; unit-tested without loading assets).
// ---------------------------------------------------------------------------------------------

/** Rough normal sample from three uniforms, matching horizon.js's helper. */
function gauss(rand) {
  return (rand() + rand() + rand() - 1.5) * 0.816;
}

/** Clustered height profile, in metres, matching the feel of horizon.skylineHeight. */
function profileHeight(u, v) {
  const c = PLACE.cluster;
  const du = (u - c.u) / c.sigU;
  const dv = (v - c.v) / c.sigV;
  return c.base + c.peak * Math.exp(-0.5 * (du * du + dv * dv));
}

function pick(rand, list) {
  return list[Math.floor(rand() * list.length) % list.length];
}

function makePlacement(role, variant, u, v, height, rand) {
  return {
    role,
    variant,
    u,
    v,
    height,
    width: PLACE.width[0] + rand() * (PLACE.width[1] - PLACE.width[0]),
    tint: PLACE.tint[0] + rand() * (PLACE.tint[1] - PLACE.tint[0]),
    yaw: (rand() * 2 - 1) * PLACE.yawJitter,
  };
}

/**
 * Build the deterministic placement plan in the horizon band's land-local frame.
 * @param {{ towers?: number, mid?: number, low?: number, seed?: number }} [opts]
 * @returns {Array<{ role: string, variant: string, u: number, v: number, height: number,
 *   width: number, tint: number, yaw: number }>}
 */
export function planFarCity(opts = {}) {
  const nTowers = opts.towers ?? PLACE.towers;
  const nMid = opts.mid ?? PLACE.mid;
  const nLow = opts.low ?? PLACE.low;
  const rand = seeded(opts.seed ?? PLACE.seed);
  const c = PLACE.cluster;
  const out = [];

  for (let i = 0; i < nTowers; i++) {
    const u = clamp(c.u + gauss(rand) * c.sigU * PLACE.towerSpread, -PLACE.uHalf, PLACE.uHalf);
    const v = clamp(c.v + gauss(rand) * c.sigV * PLACE.towerSpread, PLACE.vMin, PLACE.vMax);
    const h = clamp(profileHeight(u, v) * (0.72 + rand() * 0.55), PLACE.towerHeight[0], PLACE.towerHeight[1]);
    out.push(makePlacement('tower', pick(rand, TOWER_VARIANTS), u, v, h, rand));
  }

  for (let i = 0; i < nMid; i++) {
    let u, v;
    if (rand() < PLACE.midClusterChance) {
      u = c.u + gauss(rand) * c.sigU * 1.15;
      v = c.v + gauss(rand) * c.sigV * 1.15;
    } else {
      u = (rand() * 2 - 1) * PLACE.uHalf;
      v = PLACE.vMin + rand() * (PLACE.vMax - PLACE.vMin);
    }
    u = clamp(u, -PLACE.uHalf, PLACE.uHalf);
    v = clamp(v, PLACE.vMin, PLACE.vMax);
    const h = clamp(profileHeight(u, v) * 0.24 + 18 + rand() * 26, PLACE.midHeight[0], PLACE.midHeight[1]);
    out.push(makePlacement('mid', pick(rand, MID_VARIANTS), u, v, h, rand));
  }

  for (let i = 0; i < nLow; i++) {
    const u = (rand() * 2 - 1) * PLACE.uHalf;
    const v = PLACE.vMin + rand() * (PLACE.vMax - PLACE.vMin);
    const h = PLACE.lowHeight[0] + rand() * (PLACE.lowHeight[1] - PLACE.lowHeight[0]);
    out.push(makePlacement('low', pick(rand, LOW_VARIANTS), u, v, h, rand));
  }

  return out;
}

/**
 * Estimated triangle cost of a plan from the measured variant counts.
 * @param {Array<{ variant: string }>} plan
 * @returns {number}
 */
export function estimateTriangles(plan) {
  let n = 0;
  for (const p of plan) n += VARIANT_TRIS[p.variant] ?? 0;
  return n;
}

// ---------------------------------------------------------------------------------------------
// Asset bake.
// ---------------------------------------------------------------------------------------------

/** sRGB 0..1 to linear. Vertex colours are consumed in linear space by three. */
function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * Sample the kit's shared colour-map atlas once per face. Returns a function (u, v) -> linear RGB,
 * or null when the image cannot be read (cross-origin canvas, headless, no DOM).
 */
function atlasSampler(map) {
  const img = map && map.image;
  if (!img || !img.width || !img.height || typeof document === 'undefined') return null;
  try {
    const cv = document.createElement('canvas');
    cv.width = img.width;
    cv.height = img.height;
    const g = cv.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(img, 0, 0);
    const data = g.getImageData(0, 0, cv.width, cv.height).data;
    const w = cv.width, h = cv.height;
    const rgb = [0, 0, 0];
    return (u, v) => {
      const x = clamp(Math.floor(u * w), 0, w - 1);
      const y = clamp(Math.floor(v * h), 0, h - 1);
      const i = (y * w + x) * 4;
      rgb[0] = srgbToLinear(data[i] / 255);
      rgb[1] = srgbToLinear(data[i + 1] / 255);
      rgb[2] = srgbToLinear(data[i + 2] / 255);
      return rgb;
    };
  } catch {
    return null;
  }
}

/**
 * Convert a sampled material colour into the subtle silhouette variation the toon/aerial shader
 * expects: mostly luminance (so the skyline stays a coherent warm mass) with a trace of the kit's
 * hue. Values land around 1.0 and are scaled by the per-instance tint later.
 */
function tintFromSample(r, g, b, out, o) {
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const s = 0.78 + clamp(l * 1.7, 0, 1) * 0.34;
  const inv = l > 1e-4 ? 1 / l : 0;
  // Preserve ~18% of the swatch's chroma; enough to break up neighbours, not to break the haze.
  out[o] = clamp(s * (1 + (r * inv - 1) * 0.18), 0.58, 1.24);
  out[o + 1] = clamp(s * (1 + (g * inv - 1) * 0.18), 0.58, 1.24);
  out[o + 2] = clamp(s * (1 + (b * inv - 1) * 0.18), 0.58, 1.24);
}

/** Per-face vertex tints for one normalised variant; the atlas texture is discarded afterwards. */
function bakeVariantTint(geo, map, id) {
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const n = pos.count;
  const tint = new Float32Array(n * 3);
  const sample = atlasSampler(map);
  const faceSeed = Math.floor(hash01(hashString(id)) * 0xffff);
  for (let t = 0; t < n; t += 3) {
    let r;
    let g;
    let b;
    if (sample && uv) {
      const u = (uv.getX(t) + uv.getX(t + 1) + uv.getX(t + 2)) / 3;
      const v = (uv.getY(t) + uv.getY(t + 1) + uv.getY(t + 2)) / 3;
      const c = sample(((u % 1) + 1) % 1, ((v % 1) + 1) % 1);
      r = c[0];
      g = c[1];
      b = c[2];
    } else {
      // No readable atlas: neutral facade values, deterministic per face.
      r = g = b = 0.42 + hash01(faceSeed + t) * 0.42;
    }
    tintFromSample(r, g, b, tint, t * 3);
    tint[t * 3 + 3] = tint[t * 3];
    tint[t * 3 + 4] = tint[t * 3 + 1];
    tint[t * 3 + 5] = tint[t * 3 + 2];
    tint[t * 3 + 6] = tint[t * 3];
    tint[t * 3 + 7] = tint[t * 3 + 1];
    tint[t * 3 + 8] = tint[t * 3 + 2];
  }
  return tint;
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Load one kit variant, de-quantize it, normalise it to a unit-height, bottom-centred shape (so an
 * instance's height is just its world scale), and bake its face colours into a tint array.
 */
async function loadVariant(id) {
  const base = `${KIT}__${id}`;
  const gltf = await loadGLTF(`kenney/objects/${base}/${base}.glb`);
  gltf.scene.updateMatrixWorld(true);
  const parts = [];
  let map = null;
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!map && mat && mat.map) map = mat.map;
    const g = floatGeometry(o.geometry);
    g.applyMatrix4(o.matrixWorld);
    for (const name of Object.keys(g.attributes)) {
      if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    }
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    parts.push(g);
  });
  if (!parts.length) return null;
  const geo = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
  if (!geo) return null;

  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const size = new THREE.Vector3();
  bb.getSize(size);
  const h = size.y || 1;
  geo.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
  geo.scale(1 / h, 1 / h, 1 / h);

  const tint = bakeVariantTint(geo, map, id);
  geo.deleteAttribute('uv');
  return { geo, tint, tris: geo.attributes.position.count / 3 };
}

/**
 * Clone a variant, write its instance-scaled vertex colours (material tint * per-instance tint *
 * vertical shade), then transform it into world space. The vertical shade bakes the lit-top /
 * shaded-base facade read the old instanced boxes got from a shader gradient.
 */
function bakeInstance(variant, p, ctx) {
  const geo = variant.geo.clone();
  const pos = geo.attributes.position;
  const n = pos.count;
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const shade = SINK_SHADE + (1 - SINK_SHADE) * clamp(pos.getY(i), 0, 1);
    const k = p.tint * shade;
    colors[i * 3] = clamp(variant.tint[i * 3] * k, 0, 1.24);
    colors[i * 3 + 1] = clamp(variant.tint[i * 3 + 1] * k, 0, 1.24);
    colors[i * 3 + 2] = clamp(variant.tint[i * 3 + 2] * k, 0, 1.24);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const { x, z } = ctx.toWorld(p.u, p.v);
  const h = p.height * (ctx.skylineScale ?? 1);
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, ctx.groundAt(p.u, p.v) - PLACE.sink, z),
    new THREE.Quaternion().setFromAxisAngle(UP, (ctx.yaw ?? 0) + p.yaw),
    new THREE.Vector3(h * p.width, h, h * p.width),
  );
  geo.applyMatrix4(m);
  return geo;
}

/** Mark readiness on both the scene and the horizon group so a screenshot can wait on it. */
function markReady(scene, group, mode, stats) {
  const s = { ready: true, mode, ...stats };
  if (scene) scene.userData.farCityReady = true;
  if (scene) scene.userData.farCityMode = mode;
  if (scene) scene.userData.farCityStats = s;
  if (group) group.userData.farCity = s;
}

/**
 * Load, bake and attach the Kenney far skyline. Never throws: on any failure the procedural
 * fallback stays visible and readiness is still signalled (mode `fallback`).
 *
 * @param {THREE.Scene} scene
 * @param {THREE.Group} group horizon group to attach the mesh to
 * @param {object} ctx
 * @param {THREE.Object3D} [ctx.fallback] procedural skyline mesh to remove on success
 * @param {Function} ctx.aerialMat horizon.js aerial material factory
 * @param {object} ctx.aerial AERIAL entry (near/far/strength)
 * @param {number} ctx.bodyDay warm silhouette colour by day
 * @param {number} ctx.bodyNight violet-ink silhouette colour by night
 * @param {Function} ctx.toWorld (u, v) -> { x, z } in world space
 * @param {Function} ctx.groundAt (u, v) -> ground height in world space
 * @param {number} [ctx.yaw] bridge yaw added to each instance
 * @param {number} [ctx.skylineScale] height multiplier
 * @param {object} [ctx.plan] plan overrides ({ towers, mid, low, seed })
 * @returns {Promise<boolean>} true when the Kenney mesh attached
 */
export async function attachFarCity(scene, group, ctx = {}) {
  try {
    const plan = planFarCity(ctx.plan);
    const ids = [...new Set(plan.map((p) => p.variant))];
    const loaded = await Promise.all(
      ids.map((id) =>
        loadVariant(id)
          .then((v) => [id, v])
          .catch(() => [id, null]),
      ),
    );
    const variants = new Map(loaded.filter(([, v]) => v));
    if (!variants.size) {
      markReady(scene, group, 'fallback', { triangles: 0, draws: 0 });
      return false;
    }

    const parts = [];
    let triangles = 0;
    for (const p of plan) {
      const v = variants.get(p.variant);
      if (!v) continue;
      // Hard budget guard: never let a late low-rise tip the spawn view over the triangle cap.
      if (triangles + v.tris > MAX_FAR_TRIS) continue;
      parts.push(bakeInstance(v, p, ctx));
      triangles += v.tris;
    }
    if (!parts.length) {
      markReady(scene, group, 'fallback', { triangles: 0, draws: 0 });
      return false;
    }

    const merged = mergeGeometries(parts, false);
    if (!merged) {
      markReady(scene, group, 'fallback', { triangles: 0, draws: 0 });
      return false;
    }
    merged.computeBoundingSphere();

    const mat = ctx.aerialMat
      ? ctx.aerialMat({
          key: 'farCityKenney',
          bodyDay: ctx.bodyDay,
          bodyNight: ctx.bodyNight,
          aerial: ctx.aerial,
          params: { vertexColors: true },
          // The aerial factory overrides diffuseColor after <color_fragment>, so fold vColor in here
          // (same pattern as the procedural skyline's instance tint).
          bodyExpr: 'mix(uBodyDay, uBodyNight, uNight) * vColor.rgb',
          vertBegin: 'vHeight = 0.0; vShade = 1.0;',
        })
      : toonMat({ color: ctx.bodyDay ?? 0x74646e, vertexColors: true, fog: false });

    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = 'farCityKenney';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    group.add(mesh);

    if (ctx.fallback && ctx.fallback.parent) {
      ctx.fallback.parent.remove(ctx.fallback);
      ctx.fallback.geometry?.dispose();
      ctx.fallback.material?.dispose();
    }

    markReady(scene, group, 'kenney', {
      triangles: merged.attributes.position.count / 3,
      draws: 1,
      instances: parts.length,
    });
    return true;
  } catch {
    markReady(scene, group, 'fallback', { triangles: 0, draws: 0 });
    return false;
  }
}
