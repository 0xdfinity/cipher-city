// Distant horizon band: the far shore/hills across the Bay, a clustered skyline past the
// landmark bridge's cut end, and a few blinking aviation lights. Everything here is visual-only:
// no colliders, no shadows, deterministic, and pre-mixed toward the fog so it reads as distance
// haze rather than geometry. Fog range + haze colours live here so sky.js and this band agree.
import * as THREE from 'three';
import { clamp, seeded } from '../utils/math.js';
import { toonMat, TOON } from '../core/toon.js';
import { attachFarCity } from './farCity.js';

// ---------------------------------------------------------------------------------------------
// Tweak these first.
// ---------------------------------------------------------------------------------------------

/** Linear fog range, day and night (metres). Sky.js drives scene.fog from these. */
export const FOG = { dayNear: 100, dayFar: 1000, nightNear: 30, nightFar: 460 };

/** Fog/sky haze colours, day and night. Kept in sync with sky.js's day/night lerp. */
export const HAZE = { day: 0xd7c2c9, night: 0x4a4466 };

/**
 * Aerial perspective for the distant band. The band draws with scene fog off, so depth is baked
 * in here: near ridges/towers keep their own silhouette colour and, over this distance range,
 * lose contrast and settle into the horizon haze. Units are metres. Strength caps the fade so
 * the furthest towers stay faintly readable rather than dissolving completely.
 */
export const AERIAL = {
  land: { near: 600, far: 2700, strength: 0.62 },
  skyline: { near: 900, far: 3000, strength: 0.7 },
};

/** Warm silhouette colours for the band before aerial perspective; at night they stay violet-ink. */
const BODY = {
  landDay: 0x8a7568, landNight: 0x202635,
  towerDay: 0x74646e, towerNight: 0x242740,
};

/**
 * Horizon colour the band fades into by day: a touch warmer/rosier than HAZE.day so the far
 * silhouettes sit under the peach/rose sky instead of reading as a cool chalk-grey slab.
 * Night uses HAZE.night exactly, matching sky.js's low-sky lerp.
 */
const AERIAL_DAY = 0xdcb8b3;

/**
 * Land-centre offset past the bridge cut (metres, along the bridge). The near waterline sits
 * ~190 m in front of the cut, so the deck's last stretch runs onto the far shore.
 */
export const SKYLINE_OFFSET = 260;

/** Uniform scale on distant tower heights (and footprints). */
export const SKYLINE_SCALE = 1;

/** Number of instanced skyline boxes. One draw call regardless. */
export const SKYLINE_COUNT = 420;

export const LAND = { width: 2600, depth: 900, base: -4, segmentsX: 48, segmentsZ: 14 };

// Headland the bridge deck runs into: hides the end of the 1500 m deck behind a hillside.
const HEADLAND = { amp: 120, rx: 240, rv: 180, v: -380 };

// Downtown height cluster (local u = across the shore, v = inland from the bridge end).
const CLUSTER = { u: 140, v: 170, sigU: 360, sigV: 210, peak: 210, baseH: 16 };

// Bridge frame, matching world/landmarks.js (start, bearing, length).
const BRIDGE = { x: 662, z: 92, len: 1500, dx: 0.79, dz: -0.61 };
const DIR = new THREE.Vector3(BRIDGE.dx, 0, BRIDGE.dz).normalize();
const SIDE = new THREE.Vector3(-DIR.z, 0, DIR.x);
const END = new THREE.Vector3(BRIDGE.x, 0, BRIDGE.z).addScaledVector(DIR, BRIDGE.len);
const CENTER = END.clone().addScaledVector(DIR, SKYLINE_OFFSET);
const BRIDGE_YAW = Math.atan2(DIR.x, DIR.z);

const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Shore/hill height at land-local coordinates `u` (across the shore) and `v` (inland).
 * Pure and deterministic so the skyline can sit on it and tests can probe it.
 * @returns {number} Height above the water plane, metres.
 */
export function hillHeight(u, v) {
  const t = clamp((v + LAND.depth / 2) / LAND.depth, 0, 1);
  const shore = smoothstep(0.05, 0.34, t);
  const ridge = 74 + 52 * Math.sin(u * 0.0019 + 1.2) + 30 * Math.sin(u * 0.0047 - 0.6);
  let h = shore * ridge;
  const du = u / HEADLAND.rx;
  const dv = (v - HEADLAND.v) / HEADLAND.rv;
  // Hold the headland back from the waterline so it reads as a sloping bluff, not a sea wall.
  h += HEADLAND.amp * Math.exp(-0.5 * (du * du + dv * dv)) * smoothstep(0, 0.12, t);
  return h;
}

/**
 * Clustered downtown height profile: tall near the cluster centre, low-rise elsewhere.
 * @returns {number} Building height, metres (before per-instance jitter).
 */
export function skylineHeight(u, v) {
  const du = (u - CLUSTER.u) / CLUSTER.sigU;
  const dv = (v - CLUSTER.v) / CLUSTER.sigV;
  const g = Math.exp(-0.5 * (du * du + dv * dv));
  return CLUSTER.baseH + CLUSTER.peak * g;
}

/** Small procedural window sheet: mostly dark, a scatter of lit cells. */
function windowTexture() {
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 128;
  const g = cv.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, 64, 128);
  const rand = seeded(0x51c7);
  const cols = 8, rows = 24;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (rand() > 0.34) continue;
      const warm = rand() > 0.2;
      g.fillStyle = warm ? '#ffd9a0' : '#9fd8ff';
      g.fillRect(x * 8 + 2, y * 5 + 2, 4, 2);
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 3);
  tex.magFilter = THREE.NearestFilter;
  return tex;
}

/**
 * Lambert toon material for the distant band: day/night body colour via TOON.uNight (driven by
 * sky.js) plus aerial perspective baked into the shader from view distance, so no per-frame JS.
 * `fog: false` because planar scene fog over this range is a flat wash; instead we fade each
 * surface into the horizon colour by distance, letting near structures keep more contrast.
 *
 * The aerial mix is applied to the lit diffuse only: emissive (night windows, beacons) survives,
 * so distant lit windows stay visible.
 */
function aerialMat({ key, bodyDay, bodyNight, aerial, params = {}, bodyExpr, emissiveHook, vertBegin }) {
  const hooks = {
    uniforms: {
      uBodyDay: { value: new THREE.Color(bodyDay) },
      uBodyNight: { value: new THREE.Color(bodyNight) },
      uAerialDay: { value: new THREE.Color(AERIAL_DAY) },
      uAerialNight: { value: new THREE.Color(HAZE.night) },
      uAerialNear: { value: aerial.near },
      uAerialFar: { value: aerial.far },
      uAerialStrength: { value: aerial.strength },
    },
    fragPars: /* glsl */ `uniform vec3 uBodyDay, uBodyNight, uAerialDay, uAerialNight;
      uniform float uAerialNear, uAerialFar, uAerialStrength;
      varying float vHeight; varying float vShade;`,
    afterColor: `diffuseColor.rgb = ${bodyExpr};`,
    beforeOutput: /* glsl */ `{
      float aerial = smoothstep(uAerialNear, uAerialFar, length(vViewPosition)) * uAerialStrength;
      vec3 hazeCol = mix(uAerialDay, uAerialNight, uNight);
      vec3 surface = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
      outgoingLight = mix(surface, hazeCol, aerial) + totalEmissiveRadiance;
    }`,
    vertPars: 'varying float vHeight; varying float vShade;',
    vertBegin,
  };
  if (emissiveHook) hooks.emissive = emissiveHook;
  return toonMat({ color: bodyDay, fog: false, ...params }, { key, hooks });
}

function buildLand() {
  const mat = aerialMat({
    key: 'horizonLand',
    bodyDay: BODY.landDay,
    bodyNight: BODY.landNight,
    aerial: AERIAL.land,
    bodyExpr: 'mix(uBodyDay, uBodyNight, uNight) * vShade',
    // Broad, low-frequency tonal variation so the ridge does not read as one fogged band.
    vertBegin: 'vHeight = 0.0; vShade = 0.9 + 0.05 * sin(position.x * 0.0043) + 0.045 * sin(position.z * 0.0061);',
  });
  const NX = LAND.segmentsX, NZ = LAND.segmentsZ;
  const pos = new Float32Array((NX + 1) * (NZ + 1) * 3);
  const idx = [];
  let p = 0;
  for (let j = 0; j <= NZ; j++) {
    const v = (j / NZ - 0.5) * LAND.depth;
    for (let i = 0; i <= NX; i++) {
      const u = (i / NX - 0.5) * LAND.width;
      const h = hillHeight(u, v) + LAND.base;
      pos[p++] = CENTER.x + SIDE.x * u + DIR.x * v;
      pos[p++] = h;
      pos[p++] = CENTER.z + SIDE.z * u + DIR.z * v;
    }
  }
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      const a = j * (NX + 1) + i, b = a + 1, c = a + NX + 1, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'horizonLand';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

function gauss(rand) {
  // Sum of uniforms: cheap, deterministic, roughly unit-normal without deps.
  return (rand() + rand() + rand() - 1.5) * 0.816;
}

function buildSkyline(count, scale) {
  const win = windowTexture();
  const mat = aerialMat({
    key: 'horizonSky',
    bodyDay: BODY.towerDay,
    bodyNight: BODY.towerNight,
    aerial: AERIAL.skyline,
    params: { emissive: 0xffd9a0, emissiveMap: win, emissiveIntensity: 1 },
    // Per-instance tint (from instanceColor) keeps neighbouring towers from merging, and the
    // gentle vertical gradient gives each box a lit top / shaded base so facades read as towers.
    bodyExpr: 'mix(uBodyDay, uBodyNight, uNight) * vColor.rgb * mix(0.86, 1.08, vHeight)',
    // Windows glow only after dark; the diffuse body is mixed by uNight above.
    emissiveHook: 'totalEmissiveRadiance *= mix(0.16, 1.0, uNight);',
    vertBegin: 'vHeight = position.y; vShade = 1.0;',
  });

  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.translate(0, 0.5, 0); // bottom-centred pivot: scaling grows upward from the hill
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.name = 'horizonSkyline';
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const rand = seeded(0x9e37);
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  const tops = [];
  for (let i = 0; i < count; i++) {
    let u, v;
    if (rand() < 0.78) {
      u = CLUSTER.u + gauss(rand) * CLUSTER.sigU * 0.78;
      v = CLUSTER.v + gauss(rand) * CLUSTER.sigV * 0.78;
    } else {
      u = (rand() * 2 - 1) * LAND.width * 0.44;
      v = 40 + rand() * LAND.depth * 0.42;
    }
    u = clamp(u, -LAND.width * 0.47, LAND.width * 0.47);
    v = clamp(v, 20, LAND.depth * 0.46);

    const w = (14 + rand() * 38) * scale;
    const d = (14 + rand() * 38) * scale;
    const h = Math.max(14, (skylineHeight(u, v) + (rand() - 0.5) * 22) * scale);
    const x = CENTER.x + SIDE.x * u + DIR.x * v;
    const z = CENTER.z + SIDE.z * u + DIR.z * v;
    const y = hillHeight(u, v) + LAND.base;

    dummy.position.set(x, y, z);
    dummy.rotation.set(0, BRIDGE_YAW + (rand() - 0.5) * 0.5, 0);
    dummy.scale.set(w, h, d);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);

    const c = 0.72 + rand() * 0.34;
    tint.setRGB(c * (0.94 + rand() * 0.1), c, c * (0.94 + rand() * 0.1));
    mesh.setColorAt(i, tint);

    tops.push({ x, y: y + h + 3, z, h });
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  // A few slow-blinking red aviation lights on the tallest towers.
  tops.sort((a, b) => b.h - a.h);
  const lights = buildLights(tops.slice(0, 8));
  return { mesh, lights };
}

function buildLights(tops) {
  const n = tops.length;
  const pos = new Float32Array(n * 3);
  const phase = new Float32Array(n);
  const rand = seeded(0x1a7c);
  tops.forEach((t, i) => {
    pos[i * 3] = t.x;
    pos[i * 3 + 1] = t.y;
    pos[i * 3 + 2] = t.z;
    phase[i] = rand() * Math.PI * 2;
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: TOON.uTime, uNight: TOON.uNight },
    vertexShader: /* glsl */ `
      attribute float aPhase;
      uniform float uTime, uNight;
      varying float vOn;
      void main() {
        float pulse = smoothstep(0.1, 0.5, sin(uTime * 1.6 + aPhase));
        vOn = pulse * mix(0.45, 1.0, uNight);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(7000.0 / max(-mv.z, 1.0), 2.0, 9.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying float vOn;
      void main() {
        float d = 1.0 - smoothstep(0.15, 0.5, length(gl_PointCoord - 0.5));
        if (d <= 0.0 || vOn <= 0.0) discard;
        gl_FragColor = vec4(vec3(1.0, 0.18, 0.16) * 3.0, d * vOn);
        #include <colorspace_fragment>
      }`,
  });
  const pts = new THREE.Points(geo, mat);
  pts.name = 'horizonLights';
  pts.frustumCulled = false;
  return pts;
}

/**
 * Add the distant far shore, skyline and aviation lights to the scene.
 * Visual only: no colliders, no shadows, deterministic layout.
 * @param {THREE.Scene} scene
 * @param {{ skylineCount?: number, skylineScale?: number, farCity?: any, deferFarCity?: boolean }} [opts]
 *   `deferFarCity` leaves the Kenney kit unattached and hands back `group.userData.startFarCity`,
 *   so boot can attach it after the loading card has cleared.
 * @returns {THREE.Group}
 */
export function buildHorizon(scene, opts = {}) {
  const count = opts.skylineCount ?? SKYLINE_COUNT;
  const scale = opts.skylineScale ?? SKYLINE_SCALE;
  const group = new THREE.Group();
  group.name = 'horizon';
  group.add(buildLand());

  // The instanced boxes stay as the immediate (and failure-only) fallback; the Kenney far city
  // swaps them out when it is attached.
  const { mesh, lights } = buildSkyline(count, scale);
  group.add(mesh, lights);
  scene.add(group);

  scene.userData.farCityReady = false;
  scene.userData.farCityMode = 'fallback';
  group.userData.farCity = { ready: false, mode: 'loading' };
  const startFarCity = () => {
    scene.userData.farCityPromise = attachFarCity(scene, group, {
      fallback: mesh,
      aerialMat,
      aerial: AERIAL.skyline,
      bodyDay: BODY.towerDay,
      bodyNight: BODY.towerNight,
      yaw: BRIDGE_YAW,
      skylineScale: scale,
      plan: opts.farCity,
      toWorld: (u, v) => ({
        x: CENTER.x + SIDE.x * u + DIR.x * v,
        z: CENTER.z + SIDE.z * u + DIR.z * v,
      }),
      groundAt: (u, v) => hillHeight(u, v) + LAND.base,
    });
    return scene.userData.farCityPromise;
  };
  if (opts.deferFarCity) group.userData.startFarCity = startFarCity;
  else startFarCity();
  return group;
}
