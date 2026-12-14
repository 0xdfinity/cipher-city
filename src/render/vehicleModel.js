// Vehicle model pipeline: catalog/GLTF loading, body geometry, liveries, materials,
// wheel pools and instanced wheel sync. Rendering only; no physics state lives here.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadGLTF } from '../core/assets.js';
import { toonify, OCCLUDER_FADE, TOON, occluderFade } from '../core/toon.js';
import { decimate } from '../core/decimate.js';
import { clamp, floatGeometry } from '../utils/math.js';
import { liveryClasses, liveryDetail } from '../entities/livery.js';

export const CAR_MODELS = {
  suv: { url: 'vehicles-quaternius/objects/cars__SUV/cars__SUV.glb', paint: /^white$/i, wheel: /wheel/i },
  taxi: { url: 'vehicles-quaternius/objects/cars__Taxi/cars__Taxi.glb', paint: /^yellow$/i, wheel: /wheel/i },
  van: { url: 'vehicles-objaverse/objects/french-delivery-van-a350a422/french-delivery-van-a350a422.glb', paint: /^body$/i, wheel: /wheel_/i, mass: 1.3 },
  compact: { url: 'vehicles-objaverse/objects/british-compact-car-low-poly-model-e9dd83b4/british-compact-car-low-poly-model-e9dd83b4.glb', paint: /^miner_body$/i, wheel: /^wheel_/i },
  mini: { url: 'vehicles-objaverse/objects/british-compact-car-low-poly-model-f1e9c43c/british-compact-car-low-poly-model-f1e9c43c.glb', paint: /_BODY$/, wheel: /^(tier|rim)/i, mass: 0.85 },
  muscle: { url: 'vehicles-objaverse/objects/classic-muscle-car-641efc88/classic-muscle-car-641efc88.glb', paint: /^Material$/, wheel: 'auto' },
  vintage: { url: 'vehicles-objaverse/objects/fancy-car-780c75b7/fancy-car-780c75b7.glb', paint: 'auto', wheel: 'auto', lens: [[3, 0.45, 0.99, 1.893, 0.095, 1]] },
  cab: { url: 'vehicles-objaverse/objects/taxi-sedan-210f95a0/taxi-sedan-210f95a0.glb', paint: null, wheel: 'auto', livery: 'painted', lamp: [0.46, 0.58] },
  ambulance: { url: 'vehicles-objaverse/objects/ambulance-van-f3daf79e/ambulance-van-f3daf79e.glb', paint: null, wheel: 'auto', mass: 1.4, livery: 'photo', lamp: [0.37, 0.68] },
  // police: the cab's sister model (same rig, 1,660 triangles, one atlas): black-and-white livery kept as authored.
  // wheelsLike: its wheel is the cab's (94 triangles both, radius 0.359 vs 0.354 m), so it rides in the cab's wheel
  // pool: police and cabs on screen together draw their wheels in one call, not two.
  police: { url: 'vehicles-objaverse/objects/police-sedan-692c68c4/police-sedan-692c68c4.glb', paint: null, wheel: 'auto', wheelsLike: 'cab', livery: 'painted', lamp: [0.46, 0.58] },
  // kei: roles per source mesh, not the height bands of serviceLivery (they painted the bed, chassis and bumpers one
  // colour and left the cab glass single-sided, so the cab read as a melted cage). Object_3 is the glass,
  // Object_9/Object_8 the cab shell, bed floor and rails (paint), Object_4-6 bumpers, chassis, axles, lamps
  // (dark trim), Object_7 grille, mirrors and hooks (grey). Tyres are found by shape ('auto') before the roles apply.
  kei: {
    url: 'vehicles-objaverse/objects/japanese-mini-truck-d5d93879/japanese-mini-truck-d5d93879.glb', paint: null,
    wheel: 'auto', mass: 0.85, decimate: 0.45, lens: [[3, 0.45, 0.83, 1.645, 0.12, 1]], tail: [0.4, 0.65, 0.07, 0.05],
    parts: [[/^Object_3$/, 2, 0xFFFFFF, true], [/^Object_[89]$/, 1, 0xFFFFFF], [/^Object_[456]$/, 0, 0x343642],
      [/^Object_7$/, 0, 0x9299A0]],
  },
  bus: { url: 'vehicles-objaverse/objects/city-bus-050e8acd/city-bus-050e8acd.glb', paint: null, wheel: 'auto', mass: 1.8, service: 'bus', lamp: [0.35, 0.65] },
  fire: { url: 'vehicles-objaverse/objects/fire-truck-e0fadd42/fire-truck-e0fadd42.glb', paint: null, wheel: /bombllanta|bombrueda|bomrueda/i, mass: 1.6, service: 'fire', lamp: [0.4, 0.65] },
  // Four Poly Pizza cars prepared to the dataset convention (metres, +z front, tyres on y = 0): authored flat-colour
  // materials, separate wheel meshes renamed wheel_*, no embedded textures. Lamps are carried by their own
  // light-named materials; the hauler's lamps are painted into flat faces, so it gets the same lamp patches as the kei.
  // unlit: materials named like a lamp that aren't one. The retro's grey "Tailights" is its exhaust tips and two small
  // trim pieces at the B-pillar; its red tail lamps are "Brakelights.001".
  retro: { url: 'vehicles-objaverse/objects/retro-coupe-c7vlpq8d/retro-coupe-c7vlpq8d.glb', paint: /^Body\.001$/, wheel: /^wheel_/, mass: 1.1, unlit: /^Tailights$/ },
  wedge: { url: 'vehicles-objaverse/objects/wedge-coupe-1uzkezel/wedge-coupe-1uzkezel.glb', paint: /^Chasis$/, wheel: /^wheel_/, mass: 1.0 },
  gt: { url: 'vehicles-objaverse/objects/grand-tourer-ahkctyav/grand-tourer-ahkctyav.glb', paint: /^chasis_NONE$/, wheel: /^wheel_/, mass: 1.2 },
  hauler: {
    url: 'vehicles-objaverse/objects/wedge-hauler-fbdxapxk/wedge-hauler-fbdxapxk.glb', paint: /^mat15$/, wheel: /^wheel_/, mass: 0.95,
    lamp: [0.48, 0.66], tail: [0.45, 0.62, 0.12, 0.05],
  },
};

export const SUN_VIEW = { value: new THREE.Vector3(0, 1, 0) };
const templates = new Map();

// Night vehicle lights are batched to two draw calls for the whole fleet instead of one mesh per
// car. A per-car draw call was the old cost (15 visible beams at the spawn view): at this budget
// that is most of the headroom, and it also meant a far car's beam stayed at full alpha (a
// floating blob). Both pools are invisible by day.
const MAX_BEAMS = 64, MAX_GLOWS = 256;
const _beamM = new THREE.Matrix4(), _beamLocal = new THREE.Matrix4(), _lightP = new THREE.Vector3(), _lightD = new THREE.Vector3();
let beamPool = null, glowPool = null;

function beamGeometry() {
  const parts = [];
  for (const x of [-0.6, 0.6]) {
    const g = new THREE.ConeGeometry(2.4, 14, 16, 1, true);
    g.translate(0, -7, 0); g.rotateX(-Math.PI / 2); g.translate(x, 0, 0);
    parts.push(g);
  }
  return mergeGeometries(parts, false);
}

// Two-in-one: the cones are drawn as one InstancedMesh, and the taillight halos as one Points
// draw. The point shader keeps its own colour (unfogged), which is what makes a receding car
// still read red at 40-80 m where the fogged body has faded into the haze.
function makeLightPools(scene) {
  const bg = beamGeometry();
  bg.setAttribute('aFade', new THREE.InstancedBufferAttribute(new Float32Array(MAX_BEAMS), 1));
  const beamMat = new THREE.ShaderMaterial({
    uniforms: { uNight: TOON.uNight },
    vertexShader: /* glsl */ `
      attribute float aFade;
      varying float vZ; varying float vFade; varying vec3 vN; varying vec3 vV;
      void main() {
        vZ = position.z; vFade = aFade;
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = modelMatrix * instanceMatrix;
        #endif
        vec4 wp = m * vec4(position, 1.0);
        vV = normalize(cameraPosition - wp.xyz);
        vN = normalize(mat3(m) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uNight;
      varying float vZ; varying float vFade; varying vec3 vN; varying vec3 vV;
      void main() {
        float a = (1.0 - smoothstep(0.0, 14.0, vZ)) * pow(abs(dot(normalize(vN), normalize(vV))), 1.5) * 0.16 * uNight * vFade;
        gl_FragColor = vec4(vec3(1.0, 0.9, 0.7) * a, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  beamPool = new THREE.InstancedMesh(bg, beamMat, MAX_BEAMS);
  beamPool.name = 'carBeams';
  beamPool.frustumCulled = false; beamPool.castShadow = false; beamPool.receiveShadow = false;
  beamPool.count = 0; beamPool.visible = false;
  scene.add(beamPool);

  const gg = new THREE.BufferGeometry();
  gg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_GLOWS * 3), 3));
  gg.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(MAX_GLOWS * 3), 3));
  gg.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(MAX_GLOWS), 1));
  const glowMat = new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 800 } },
    vertexShader: /* glsl */ `
      attribute vec3 aColor; attribute float aSize;
      uniform float uScale;
      varying vec3 vColor;
      void main() {
        vec4 mv = viewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(aSize * uScale / max(-mv.z, 0.1), 1.5, 18.0);
        vColor = aColor;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() {
        vec2 d = gl_PointCoord - 0.5;
        float r = clamp(length(d) * 2.0, 0.0, 1.0);
        float a = (1.0 - r) * (1.0 - r);
        gl_FragColor = vec4(vColor * a, a);
      }`,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
  });
  glowPool = new THREE.Points(gg, glowMat);
  glowPool.name = 'carGlows';
  glowPool.frustumCulled = false; glowPool.visible = false;
  scene.add(glowPool);
}

/**
 * Per-frame sync of the batched night lights. Beams follow each car and fade out with camera
 * distance (no floating blob far away); taillight halos are one point per lamp, unfogged and
 * additive so they survive distance and night fog, with the brake state brightening them.
 *
 * Args:
 *   scene: the game scene (pools are added on first use).
 *   vehicles: every car (traffic, parked, test row).
 *   camera: the active camera (distance fade, billboard scale).
 *   night: 0..1 night blend (TOON.uNight).
 *   pixelHeight: renderer drawing-buffer height, for gl_PointSize.
 */
export function syncVehicleLights(scene, vehicles, camera, night, pixelHeight) {
  if (!beamPool) makeLightPools(scene);
  const show = night > 0.15;
  beamPool.visible = show; glowPool.visible = show;
  if (!show) { beamPool.count = 0; glowPool.geometry.setDrawRange(0, 0); return; }

  const pos = glowPool.geometry.attributes.position.array;
  const col = glowPool.geometry.attributes.aColor.array;
  const siz = glowPool.geometry.attributes.aSize.array;
  let nb = 0, ng = 0;
  const scale = pixelHeight * 0.5 * camera.projectionMatrix.elements[5];
  glowPool.material.uniforms.uScale.value = scale;
  // Occluder fade (core/toon.js) is computed from the body's own position in the shader, so a car
  // dithered out between camera and player leaves no visible body. These light pools live in their
  // own shaders; read the same test here so a hidden car does not leave two red dots floating.
  const cam = camera.position, foc = TOON.uFocus.value;
  for (const v of vehicles) {
    if (!v.group.visible || !v.tpl) continue;
    v.group.updateWorldMatrix(true, false);
    const dist = v.group.position.distanceTo(camera.position);
    const mw = v.group.matrixWorld;
    // the object origin + 1 m is what the occluder shader tests, so the lights match the body
    const occFade = 1 - occluderFade(_lightD.set(v.group.position.x, v.group.position.y + 1, v.group.position.z), cam, foc);
    if (occFade <= 0.01) continue;
    // beam: attached to the nose, full within 30 m, gone by 70 m
    if (nb < MAX_BEAMS) {
      const fade = clamp(1 - (dist - 30) / 40, 0, 1) * occFade;
      if (fade > 0.01) {
        _beamLocal.makeTranslation(0, 0.7, v.tpl.size.z * 0.5);
        _beamM.multiplyMatrices(mw, _beamLocal);
        beamPool.setMatrixAt(nb, _beamM);
        beamPool.geometry.attributes.aFade.array[nb++] = fade;
      }
    }
    // taillights: one glow on each side's lamp cluster. The glow is its own unfogged colour, so
    // the fogged body can be almost gone while the red still reads.
    const lamps = v.tpl.lamps && v.tpl.lamps.tail;
    if (lamps && ng + lamps.length <= MAX_GLOWS) {
      const lampFade = clamp(1 - (dist - 100) / 60, 0, 1) * occFade;
      if (lampFade > 0.01) {
        const brake = v.mat.userData.uBrake.value;
        // Red has a low luminance, so a modest red would never cross the bloom threshold. These
        // values keep the halo compact (a few px at 40-60 m) while still reading as a lamp, and
        // brighten with the brake pedal.
        const cr = 3.5 + brake * 2.0, cg = 0.12 + brake * 0.07, cb = 0.08 + brake * 0.05;
        for (const s of lamps) {
          // Sit on the lamp and pull the sprite a few centimetres toward the camera: enough for its
          // centre to clear the body's depth test, close enough that the glow stays on the lamp from
          // every angle. (The old 0.4 m rearward offset read as a second red light floating off the
          // car whenever you saw it from the side.)
          _lightP.set(s[0], s[1], s[2]).applyMatrix4(mw);
          _lightD.copy(cam).sub(_lightP).normalize().multiplyScalar(0.06);
          _lightP.add(_lightD);
          pos[ng * 3] = _lightP.x; pos[ng * 3 + 1] = _lightP.y; pos[ng * 3 + 2] = _lightP.z;
          col[ng * 3] = cr * lampFade; col[ng * 3 + 1] = cg * lampFade; col[ng * 3 + 2] = cb * lampFade;
          // keep a roughly constant angular size far away: beyond ~30 m the halo stops shrinking,
          // so a receding tail lamp still reads at 60-100 m instead of becoming a sub-pixel dot.
          siz[ng] = Math.max(0.42, dist * 0.013) * (1 + brake * 0.35);
          ng++;
        }
      }
    }
  }
  beamPool.count = nb;
  beamPool.instanceMatrix.needsUpdate = true;
  beamPool.geometry.attributes.aFade.needsUpdate = true;
  const ga = glowPool.geometry.attributes;
  ga.position.needsUpdate = true; ga.aColor.needsUpdate = true; ga.aSize.needsUpdate = true;
  glowPool.geometry.setDrawRange(0, ng);
}

// One toon program for every car: aKind 0 trim (vertex colour), 1 paint (vertex colour = shading ratio), 2 glass,
// 3 headlight, 4 taillight, 5 lidar ring.
export function carMaterial(paint) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.userData.uPaint = { value: new THREE.Color(paint) };
  m.userData.uBrake = { value: 0 };
  m.userData.uFadeOff = { value: 0 };
  return toonify(m, {
    key: 'car', rim: true,
    hooks: {
      uniforms: { uSunView: SUN_VIEW, uPaint: m.userData.uPaint, uBrake: m.userData.uBrake, uFadeOff: m.userData.uFadeOff },
      // instanced wheels: aNoFade (per instance) is 1 for the car you're in, so its wheels never fade (syncWheels)
      vertPars: 'attribute float aKind; varying float vKind;\n#ifdef USE_INSTANCING\nattribute float aNoFade;\n#endif\n' + OCCLUDER_FADE.vertPars,
      vertBegin: 'vKind = aKind;',
      tail: OCCLUDER_FADE.tail,
      vertWorld: OCCLUDER_FADE.vertWorld + '\n#ifdef USE_INSTANCING\nvOccFade *= 1.0 - aNoFade;\n#endif\n',
      fragPars: 'uniform vec3 uSunView; uniform vec3 uPaint; uniform float uBrake; uniform float uFadeOff; varying float vKind;' + OCCLUDER_FADE.fragPars,
      afterColor: 'if (uFadeOff < 0.5) ' + OCCLUDER_FADE.afterColor + `
        if (vKind > 0.5 && vKind < 1.5) diffuseColor.rgb = uPaint * diffuseColor.r; // paint x baked panel shading
        else if (vKind > 1.5 && vKind < 2.5) diffuseColor.rgb = vec3(0.16, 0.17, 0.27);
        else if (vKind > 2.5 && vKind < 3.5) diffuseColor.rgb = vec3(0.95, 0.92, 0.8);
        else if (vKind > 3.5 && vKind < 4.5) diffuseColor.rgb = vec3(0.6, 0.08, 0.1);
        else if (vKind > 4.5) diffuseColor.rgb = vec3(0.24, 0.9, 1.0);`,
      emissive: `
        if (vKind > 2.5 && vKind < 3.5) totalEmissiveRadiance += vec3(1.0, 0.88, 0.62) * (0.15 + uNight * 3.2);
        if (vKind > 3.5 && vKind < 4.5) totalEmissiveRadiance += vec3(1.0, 0.12, 0.15) * (0.2 + uBrake * 2.6 + uNight * 2.2);
        if (vKind > 4.5) totalEmissiveRadiance += vec3(0.5, 2.0, 2.4); // robotaxi lidar ring`,
      // sky: a soft ramp, not a step: on a low-poly body the interpolated normals put a hard step's edge through the
      // middle of the faces, and the robotaxi's flanks read as light and dark facets (the "gemstone" look)
      beforeOutput: `{
        vec3 V = normalize(vViewPosition);
        vec3 R = reflect(-V, normalize(normal));
        float s = dot(R, normalize(uSunView));
        float isPaint = step(0.5, vKind) * (1.0 - step(2.5, vKind));
        float band = step(0.9, s) * 0.5 + step(0.975, s) * 0.5;
        float sky = smoothstep(0.5, 0.8, R.y * 0.5 + 0.5) * 0.10;
        outgoingLight += isPaint * (band * (1.0 - uNight * 0.7) + sky) * vec3(1.0, 0.94, 0.86) * 0.55;
      }`,
    },
  });
}

/**
 * Smooth shading for the low-poly car models, which are authored flat-shaded (SUV body: 74 % of shared vertices
 * carry a split normal, 29 deg on average), so every facet caught its own toon band and highlight. Each vertex
 * normal becomes the area-weighted average of the faces that share its position (to 1 mm) and lie within `crease`
 * of its own face; sharper edges (panel lines, tyre sidewalls) stay hard.
 *
 * Args:
 *   g: non-indexed BufferGeometry with position and normal (modified in place).
 *   crease: angle (rad) above which two faces keep a hard edge.
 */
function creaseNormals(g, crease) {
  const P = g.attributes.position.array, N = g.attributes.normal.array, tris = P.length / 9;
  const fn = new Float32Array(tris * 3); // face normal scaled by twice the area, oriented like the authored normals
  const at = new Map(); // position key -> triangles touching it
  const key = (i) => `${Math.round(P[i] * 1000)},${Math.round(P[i + 1] * 1000)},${Math.round(P[i + 2] * 1000)}`;
  for (let t = 0; t < tris; t++) {
    const a = t * 9;
    const ux = P[a + 3] - P[a], uy = P[a + 4] - P[a + 1], uz = P[a + 5] - P[a + 2];
    const vx = P[a + 6] - P[a], vy = P[a + 7] - P[a + 1], vz = P[a + 8] - P[a + 2];
    let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    // some source meshes have mixed winding: trust the authored normals for which way the face points
    if (x * (N[a] + N[a + 3] + N[a + 6]) + y * (N[a + 1] + N[a + 4] + N[a + 7]) + z * (N[a + 2] + N[a + 5] + N[a + 8]) < 0) { x = -x; y = -y; z = -z; }
    fn[t * 3] = x; fn[t * 3 + 1] = y; fn[t * 3 + 2] = z;
    for (let c = 0; c < 3; c++) { const k = key(a + c * 3); let l = at.get(k); if (!l) at.set(k, (l = [])); l.push(t); }
  }
  const cosC = Math.cos(crease);
  for (let t = 0; t < tris; t++) {
    const fx = fn[t * 3], fy = fn[t * 3 + 1], fz = fn[t * 3 + 2], fl = Math.hypot(fx, fy, fz);
    if (fl < 1e-12) continue; // degenerate: keep the authored normal
    for (let c = 0; c < 3; c++) {
      const v = t * 9 + c * 3;
      let sx = 0, sy = 0, sz = 0;
      for (const u of at.get(key(v))) {
        const gx = fn[u * 3], gy = fn[u * 3 + 1], gz = fn[u * 3 + 2], gl = Math.hypot(gx, gy, gz);
        if (gl < 1e-12 || (fx * gx + fy * gy + fz * gz) / (fl * gl) < cosC) continue;
        sx += gx; sy += gy; sz += gz;
      }
      const l = Math.hypot(sx, sy, sz) || 1;
      N[v] = sx / l; N[v + 1] = sy / l; N[v + 2] = sz / l;
    }
  }
  g.attributes.normal.needsUpdate = true;
}

// kindOf's role for a lamp material that doesn't say which end it lights: shadeBody resolves it to 3 or 4 by where
// each face sits, so this value never reaches a built geometry (the shader would draw it as the lidar ring).
const LAMP_EITHER = 6;
// Name words are matched at the start of a word (not after a letter): "Details" holds "tail", and with a bare
// /tail/ every one of the retro's detail, chair and interior materials lit as a lamp (over 1,200 faces).
// Explicit tail lamps: "TailLights", the retro's "Tailights", "Brakelights.001", the gt's "redlight", "Red_lights".
const TAIL_NAME = /(?<![a-z])(tail|brake.?light|red.?light|rear.?light|back.?light)/;
// Side and amber markers (the retro's orange "Sidelights", the gt's "ambar", the wedge's "ambar_lights") are coloured
// trim, not head or tail lamps.
const MARKER_NAME = /(?<![a-z])(side.?light|side.?marker|amber|ambar|indicator|blinker|turn.?signal)/;

/**
 * Material -> aKind role. Explicit tail/brake/red-light names (and a red glow) are tail lamps wherever their faces
 * sit. Any other light-named material, headlights included, is LAMP_EITHER, cut by position in shadeBody: the compact
 * and the mini light both ends with one "headlights" material, the van with one "light". Before the explicit tail
 * names won, the gt's "redlight" matched the generic "light" and went through that cut (it stayed red only because
 * every face of it sits aft of mid-Z; tails that wrap round the sides past the cut would have come out half white),
 * and the retro's orange "Sidelights" and the wedge's "ambar_lights" were cut into white and red lamps.
 *
 * Args:
 *   m: a source glTF material.
 *   def: the model's CAR_MODELS entry.
 * Returns:
 *   0 trim, 1 paint, 2 glass, 4 tail lamp, or LAMP_EITHER (a lamp: 3 or 4 by position).
 */
export function kindOf(m, def) {
  const name = (m.name || '').toLowerCase();
  if (def.paint instanceof RegExp && def.paint.test(m.name || '')) return 1;
  if (/window|glass/.test(name)) return 2;
  if (MARKER_NAME.test(name) || (def.unlit instanceof RegExp && def.unlit.test(m.name || ''))) return 0;
  if (TAIL_NAME.test(name)) return 4;
  if (/light/.test(name)) return LAMP_EITHER;
  // unnamed materials ("Material.004"): a glowing one is a lamp, red a tail lamp, white a lamp by position (the muscle
  // car's tail strip is white with a red glow, so its colour never read as a lamp). An orange glow is a marker strip: trim.
  const e = m.emissive;
  if (e && Math.max(e.r, e.g, e.b) > 0.3) {
    if (e.r > 0.3 && e.g < 0.2 * e.r && e.b < 0.3 * e.r) return 4;
    if (Math.min(e.r, e.g, e.b) > 0.6 * Math.max(e.r, e.g, e.b)) return LAMP_EITHER;
  }
  return 0;
}

// ---- texture colours -> vertex colours ----
// Cars draw with no textures (one shared toon program, budget), so a textured part's colour is read from its texture
// on the CPU at load. Each face takes the colour that covers most of it (the most common of seven texels spread over
// the face), flat across the face: a per-vertex read smeared a livery's stripe into saw teeth across the big low-poly
// faces, and a flat face colour is the toon look anyway. Before this, a textured part took its material's flat
// factor, so the van's tyres came out light grey and every single-material atlas car was one flat colour.
const SRGB_LIN = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
const pixCache = new WeakMap();
function texPixels(tex) {
  const img = tex && tex.image;
  if (!img || !img.width || typeof document === 'undefined') return null;
  let p = pixCache.get(img);
  if (p) return p;
  const s = Math.min(1, 512 / Math.max(img.width, img.height)); // a 512 copy is plenty for per-vertex reads
  const w = Math.max(1, Math.round(img.width * s)), h = Math.max(1, Math.round(img.height * s));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(img, 0, 0, w, h);
  p = { w, h, d: cx.getImageData(0, 0, w, h).data, srgb: tex.colorSpace === THREE.SRGBColorSpace };
  pixCache.set(img, p);
  return p;
}
function sampleTex(tex, pix, u, v, out) {
  const e = tex.matrix.elements; // KHR_texture_transform (identity for most)
  let uu = e[0] * u + e[3] * v + e[6], vv = e[1] * u + e[4] * v + e[7];
  uu -= Math.floor(uu); vv -= Math.floor(vv); // glTF textures are flipY = false: v = 0 is the image's first row
  const x = Math.min(pix.w - 1, (uu * pix.w) | 0), y = Math.min(pix.h - 1, (vv * pix.h) | 0);
  const i = (y * pix.w + x) * 4, d = pix.d;
  out.a = d[i + 3] / 255;
  return pix.srgb ? out.setRGB(SRGB_LIN[d[i]], SRGB_LIN[d[i + 1]], SRGB_LIN[d[i + 2]]) : out.setRGB(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255);
}
// barycentric spots: centre first (wins ties), then toward each corner, then toward each edge
const SPOTS = [[1 / 3, 1 / 3, 1 / 3], [0.6, 0.2, 0.2], [0.2, 0.6, 0.2], [0.2, 0.2, 0.6], [0.1, 0.45, 0.45], [0.45, 0.1, 0.45], [0.45, 0.45, 0.1]];
const _sc = new THREE.Color();
// The dominant texel colour over triangle a (vertex index of its first corner); out.a = its alpha.
function faceTexel(tex, pix, uv, a, out) {
  const votes = new Map();
  let best = null;
  for (const [w0, w1, w2] of SPOTS) {
    const u = uv.getX(a) * w0 + uv.getX(a + 1) * w1 + uv.getX(a + 2) * w2, v = uv.getY(a) * w0 + uv.getY(a + 1) * w1 + uv.getY(a + 2) * w2;
    sampleTex(tex, pix, u, v, _sc);
    const key = `${Math.round(Math.sqrt(_sc.r) * 10)},${Math.round(Math.sqrt(_sc.g) * 10)},${Math.round(Math.sqrt(_sc.b) * 10)}`;
    let e = votes.get(key);
    if (!e) votes.set(key, (e = { n: 0, r: 0, g: 0, b: 0, a: 0 }));
    e.n++; e.r += _sc.r; e.g += _sc.g; e.b += _sc.b; e.a += _sc.a;
    if (!best || e.n > best.n) best = e;
  }
  out.setRGB(best.r / best.n, best.g / best.n, best.b / best.n);
  out.a = best.a / best.n;
  return out;
}
const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
// a livery model's class map per texture (livery.js), with the texture's uv transform
const livCache = new WeakMap();
function liveryMap(tex, pix, scheme) {
  let m = livCache.get(pix);
  if (!m) livCache.set(pix, (m = liveryClasses(pix.d, pix.w, pix.h, scheme)));
  return { ...m, uvm: tex.matrix.elements.slice() };
}

/**
 * Flatten a car model into one triangle soup in model space: position, normal, linear colour (material colour x
 * texel x vertex colour), aKind, and per triangle the mesh it came from.
 *
 * Args:
 *   root: the model scene (world matrices up to date).
 *   def: its CAR_MODELS entry.
 * Returns:
 *   { P, N, C, K (per vertex), M (per triangle mesh index), metas: [{ name, parent }] }; a livery model (def.livery)
 *   also keeps UV (per vertex) and T (per triangle: index into maps, its texture's livery map, or -1).
 */
function soupOf(root, def) {
  const P = [], N = [], C = [], K = [], M = [], metas = [];
  const UV = [], T = [], maps = [], mapIdx = new Map(), TI = [], texs = [], texIdx = new Map();
  const col = new THREE.Color(), tc = new THREE.Color(), ft = new THREE.Color();
  root.traverse((o) => {
    if (!o.isMesh) return;
    const id = metas.length;
    metas.push({ name: o.name || '', parent: o.parent?.name || '' });
    const mats = [].concat(o.material), geo = o.geometry;
    const part = def.parts?.find(([re]) => re.test(o.name || '')); // [mesh name, role, colour, both sides]
    const groupsList = geo.groups.length ? geo.groups : [{ start: 0, count: geo.index ? geo.index.count : geo.attributes.position.count, materialIndex: 0 }];
    const ng = floatGeometry(geo).applyMatrix4(o.matrixWorld);
    if (!ng.attributes.normal) ng.computeVertexNormals();
    const pos = ng.attributes.position.array, nor = ng.attributes.normal.array, n = pos.length / 3;
    const vcol = ng.attributes.color;
    for (const gr of groupsList) {
      const m = mats[gr.materialIndex] || mats[0];
      const k = part ? part[1] : kindOf(m, def);
      const map = m.map, pix = map ? texPixels(map) : null;
      const uv = map ? ng.attributes[map.channel ? 'uv' + map.channel : 'uv'] : null;
      if (map) map.updateMatrix();
      const t0 = Math.floor(gr.start / 3), t1 = Math.floor(Math.min(n, gr.start + gr.count) / 3);
      const cut = m.transparent || m.alphaTest > 0; // decals: drop the faces that are see-through in the texture
      let ti = -1, xi = -1;
      if (pix && uv) {
        if (!texIdx.has(map)) { texIdx.set(map, texs.length); texs.push({ pix, uvm: map.matrix.elements.slice() }); }
        xi = texIdx.get(map);
      }
      if (def.livery && pix && uv) {
        if (!mapIdx.has(map)) { mapIdx.set(map, maps.length); maps.push(liveryMap(map, pix, def.livery)); }
        ti = mapIdx.get(map);
      }
      for (let t = t0; t < t1; t++) {
        const a = t * 3;
        if (pix && uv) { faceTexel(map, pix, uv, a, ft); if (cut && k !== 2 && ft.a < 0.5) continue; }
        // a part with an explicit role takes its designed colour; one drawn from both sides (single-sided glass seen
        // from outside is back-face culled: the cab read as an empty cage) is pushed again, reversed and flipped
        for (const flip of part && part[3] ? [1, -1] : [1]) {
          for (let c = 0; c < 3; c++) {
            const i = a + (flip > 0 ? c : (3 - c) % 3);
            if (part) col.setHex(part[2]);
            else {
              col.copy(m.color || tc.setRGB(1, 1, 1));
              if (pix && uv) col.multiply(ft);
              else if (map) col.multiplyScalar(0.8);
              if (vcol) col.multiply(tc.fromBufferAttribute(vcol, i));
            }
            P.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
            N.push(flip * nor[i * 3], flip * nor[i * 3 + 1], flip * nor[i * 3 + 2]);
            C.push(col.r, col.g, col.b); K.push(k);
            UV.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
          }
          M.push(id); TI.push(xi);
          if (def.livery) T.push(ti);
        }
      }
    }
  });
  // UV and TI (per triangle: index into texs, its texture's pixels and uv transform, or -1): paintedLamps reads the
  // lamps a texture paints smaller than the faces under them
  const S = { P: Float32Array.from(P), N: Float32Array.from(N), C: Float32Array.from(C), K: Float32Array.from(K), M, metas, UV: Float32Array.from(UV), TI: Int32Array.from(TI), texs };
  if (def.livery) Object.assign(S, { T: Int32Array.from(T), maps });
  return S;
}

const triBox = (S, t, b) => { for (let c = 0; c < 3; c++) { const i = (t * 3 + c) * 3; b.expandByPoint(_tv.set(S.P[i], S.P[i + 1], S.P[i + 2])); } return b; };
const _tv = new THREE.Vector3();

// Connected pieces (triangles sharing a vertex position, to 1 mm) of the given triangles, each with its box.
function islands(S, tris) {
  const parent = new Int32Array(tris.length).map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const seen = new Map();
  tris.forEach((t, j) => {
    for (let c = 0; c < 3; c++) {
      const i = (t * 3 + c) * 3;
      const key = `${Math.round(S.P[i] * 1000)},${Math.round(S.P[i + 1] * 1000)},${Math.round(S.P[i + 2] * 1000)}`;
      const o = seen.get(key);
      if (o === undefined) seen.set(key, j); else { const a = find(o), b = find(j); if (a !== b) parent[a] = b; }
    }
  });
  const by = new Map();
  tris.forEach((t, j) => { const r = find(j); let g = by.get(r); if (!g) by.set(r, (g = { tris: [], box: new THREE.Box3() })); g.tris.push(t); triBox(S, t, g.box); });
  return [...by.values()];
}

// Geometry from a triangle subset, moved by -(ox, oy, oz), with colour and aKind; crease-smoothed normals.
function buildGeo(S, tris, ox, oy, oz) {
  const n = tris.length * 3;
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), C = new Float32Array(n * 3), K = new Float32Array(n);
  tris.forEach((t, j) => {
    for (let c = 0; c < 3; c++) {
      const i = t * 3 + c, o = j * 3 + c;
      P[o * 3] = S.P[i * 3] - ox; P[o * 3 + 1] = S.P[i * 3 + 1] - oy; P[o * 3 + 2] = S.P[i * 3 + 2] - oz;
      for (let q = 0; q < 3; q++) { N[o * 3 + q] = S.N[i * 3 + q]; C[o * 3 + q] = S.C[i * 3 + q]; }
      K[o] = S.K[i];
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  g.setAttribute('color', new THREE.BufferAttribute(C, 3));
  g.setAttribute('aKind', new THREE.BufferAttribute(K, 1));
  creaseNormals(g, (50 * Math.PI) / 180);
  g.computeBoundingSphere();
  return g;
}

/**
 * Tail lamp centres (source-frame model space, ground at y = 0) split by side, for the night glow
 * points. Each side's aKind 4 vertices are averaged; models with a single centred lamp cluster
 * still produce one point per side at (nearly) the same place.
 *
 * Args:
 *   g: final body geometry (aKind and position).
 * Returns:
 *   { tail: [[x, y, z]...] }.
 */
function lampClusters(g) {
  const P = g.attributes.position.array, K = g.attributes.aKind.array;
  const sides = [{ n: 0, x: 0, y: 0, z: 0 }, { n: 0, x: 0, y: 0, z: 0 }];
  for (let i = 0; i < K.length; i += 3) {
    if (K[i] !== 4) continue;
    const x = P[i * 3], s = sides[x >= 0 ? 0 : 1];
    s.n++; s.x += x; s.y += P[i * 3 + 1]; s.z += P[i * 3 + 2];
  }
  return { tail: sides.filter((s) => s.n).map((s) => [s.x / s.n, s.y / s.n, s.z / s.n]) };
}

/**
 * A livery model's body (def.livery): buildGeo's geometry (normals already smoothed, so cut triangles shade exactly
 * as the face they came from) recut and recoloured by liveryDetail along its texture's colour regions.
 *
 * Args:
 *   g: buildGeo(S, tris, ...) output (disposed here).
 *   S: the soup, with UV, T and maps.
 *   tris: the same triangle list, in the same order.
 *   opts: liveryDetail options (heights in the geometry's frame, ground at y = 0).
 * Returns:
 *   the new body geometry; userData.livery = { from, tris, counts } (triangles before, after, per livery class).
 */
function liveryGeo(g, S, tris, opts) {
  const UV = new Float32Array(tris.length * 6), T = new Int32Array(tris.length);
  tris.forEach((t, j) => { T[j] = S.T[t]; for (let q = 0; q < 6; q++) UV[j * 6 + q] = S.UV[t * 6 + q]; });
  const a = g.attributes;
  const L = liveryDetail({ P: a.position.array, N: a.normal.array, C: a.color.array, K: a.aKind.array, UV, T }, S.maps, opts);
  const plus = locatePlus(a.position.array, a.normal.array, UV, T, S.maps);
  g.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(L.P, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(L.N, 3));
  out.setAttribute('color', new THREE.BufferAttribute(L.C, 3));
  out.setAttribute('aKind', new THREE.BufferAttribute(L.K, 1));
  out.computeBoundingSphere();
  out.userData.livery = { from: tris.length, tris: L.P.length / 9, counts: L.counts, plus };
  return out;
}

// Where each cross lifted out of a livery map (livery.js `plus`, texel centres) lies on the body: the triangle whose uv
// covers it, interpolated, with that face's outward normal. [{ p: [x, y, z], n: [x, y, z] }], one per place on the
// body (a uv area mapped twice gives two).
function locatePlus(P, N, UV, T, maps) {
  const out = [];
  for (let j = 0; j < T.length; j++) {
    const m = maps[T[j]];
    if (!m || !m.plus.length) continue;
    const e = m.uvm, t = [0, 1, 2].map((c) => { const u = UV[j * 6 + c * 2], v = UV[j * 6 + c * 2 + 1]; return [(e[0] * u + e[3] * v + e[6]) * m.w, (e[1] * u + e[4] * v + e[7]) * m.h]; });
    const d = (t[1][1] - t[2][1]) * (t[0][0] - t[2][0]) + (t[2][0] - t[1][0]) * (t[0][1] - t[2][1]);
    if (Math.abs(d) < 1e-9) continue;
    for (const q of m.plus) {
      const l0 = ((t[1][1] - t[2][1]) * (q.x - t[2][0]) + (t[2][0] - t[1][0]) * (q.y - t[2][1])) / d;
      const l1 = ((t[2][1] - t[0][1]) * (q.x - t[2][0]) + (t[0][0] - t[2][0]) * (q.y - t[2][1])) / d, l2 = 1 - l0 - l1;
      if (l0 < 0 || l1 < 0 || l2 < 0) continue;
      const p = [0, 1, 2].map((k) => P[j * 9 + k] * l0 + P[j * 9 + 3 + k] * l1 + P[j * 9 + 6 + k] * l2);
      const n = [0, 1, 2].map((k) => N[j * 9 + k] + N[j * 9 + 3 + k] + N[j * 9 + 6 + k]);
      if (!out.some((o) => Math.hypot(o.p[0] - p[0], o.p[1] - p[1], o.p[2] - p[2]) < 0.3)) out.push({ p, n });
    }
  }
  return out;
}

/**
 * Flat patches laid onto a body (in the same geometry: no draw call). Each patch point is found by a ray cast onto
 * the body from outside, so a patch follows a curved panel; it sits 6 mm proud of the surface.
 *
 * Args:
 *   g: body geometry (ground at y = 0, nose toward +z); disposed when replaced.
 *   patches: [{ o (THREE.Vector3: the patch centre, outside the body), dir (unit Vector3: the rays, into the body),
 *     u, v (unit Vector3s across the patch), us, vs (lattice offsets along u and v, m), cells ([i, j] lattice cells
 *     to fill), color ([r, g, b] linear), kind (aKind), maxDist (optional: a ray hitting farther than this from its
 *     start counts as a miss) }]. A patch whose rays don't all hit is left out.
 *   stats: optional; stats.landed counts the patches laid.
 * Returns:
 *   the geometry with the patches appended (g itself if none landed).
 */
function withPatches(g, patches, stats = {}) {
  stats.landed = 0;
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const rc = new THREE.Raycaster(), P = [], N = [], C = [], K = [];
  const start = new THREE.Vector3(), ab = new THREE.Vector3(), ac = new THREE.Vector3();
  for (const pt of patches) {
    const q = [];
    for (const dv of pt.vs) {
      const row = [];
      for (const du of pt.us) {
        rc.set(start.copy(pt.o).addScaledVector(pt.u, du).addScaledVector(pt.v, dv), pt.dir);
        const hit = rc.intersectObject(mesh, false)[0];
        if (!hit || hit.distance > (pt.maxDist ?? Infinity)) break;
        const n = hit.face.normal.clone();
        if (n.dot(pt.dir) > 0) n.negate();
        row.push({ p: hit.point.clone().addScaledVector(n, 0.006), n });
      }
      if (row.length < pt.us.length) break;
      q.push(row);
    }
    if (q.length < pt.vs.length) { (stats.missed = stats.missed || []).push(pt.name || '?'); continue; }
    stats.landed++;
    for (const [i, j] of pt.cells) {
      let tri = [q[j][i], q[j][i + 1], q[j + 1][i + 1], q[j][i], q[j + 1][i + 1], q[j + 1][i]];
      // wound to face out of the body (against the rays)
      if (ab.subVectors(tri[1].p, tri[0].p).cross(ac.subVectors(tri[2].p, tri[0].p)).dot(pt.dir) > 0) tri = [tri[0], tri[2], tri[1], tri[3], tri[5], tri[4]];
      for (const c of tri) { P.push(c.p.x, c.p.y, c.p.z); N.push(c.n.x, c.n.y, c.n.z); C.push(...pt.color); K.push(pt.kind); }
    }
  }
  mesh.material.dispose();
  if (!P.length) return g;
  const a = g.attributes, n0 = a.position.count, n1 = P.length / 3;
  const cat = (src, add, k) => { const o = new Float32Array((n0 + n1) * k); o.set(src.array); o.set(add, n0 * k); return new THREE.BufferAttribute(o, k); };
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', cat(a.position, P, 3));
  out.setAttribute('normal', cat(a.normal, N, 3));
  out.setAttribute('color', cat(a.color, C, 3));
  out.setAttribute('aKind', cat(a.aKind, K, 1));
  // an indexed body (decimate's output, the kei) keeps its index, extended over the patches
  if (g.index) out.setIndex([...g.index.array, ...Array.from({ length: n1 }, (_, i) => n0 + i)]);
  out.computeBoundingSphere();
  out.userData = g.userData;
  g.dispose();
  return out;
}

const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), FWD = new THREE.Vector3(0, 0, 1), BACK = new THREE.Vector3(0, 0, -1);

/**
 * Two lamp patches laid onto a body's nose (headlamps, aKind 3) or tail (tail lamps, aKind 4), 8 triangles, for a
 * model whose own lamps can't be lit: the ambulance photo's lamps are small grey smudges no colour rule can tell from
 * the white panel round them (the face rule lit the whole white front, 23 faces, 0.9 m2, as a glowing block); the bus
 * and the fire truck paint theirs smaller than the faces under them; the kei has no tail lamps at all. Lamps a model
 * does have (by material, glow, colour or def.lens) are lit as they are. A 3 x 2 lattice per lamp: a sedan's nose wraps round the corner (0.2 m deeper at the lamp's
 * outer end), and a flat quad between four corner hits sank under the surface there and was never seen.
 *
 * Args:
 *   g: body geometry (ground at y = 0, nose toward +z); disposed when replaced.
 *   y: lamp centre height.
 *   half: half the body width.
 *   xs: lamp centre off the middle, as a share of half.
 *   rear: tail lamps (on the -z end) instead of headlamps.
 *   w, h: half the lamp's width and height (m).
 * Returns:
 *   the geometry with the patches appended.
 */
function withLamps(g, y, half, xs = 0.68, rear = false, w = 0.15, h = 0.07) {
  g.computeBoundingBox();
  const z0 = rear ? g.boundingBox.min.z - 1 : g.boundingBox.max.z + 1;
  return withPatches(g, [-1, 1].map((sx) => ({
    o: new THREE.Vector3(sx * half * xs, y, z0), dir: rear ? FWD : BACK, u: X, v: Y, maxDist: 2.2, // lamps can sit well in from the box's end
    us: [-w, 0, w], vs: [-h, h], cells: [[0, 0], [1, 0]], color: rear ? [0.6, 0.08, 0.1] : [1, 1, 1], kind: rear ? 4 : 3,
  })));
}

/**
 * The photo-livery van's markings and trim as flat geometry (the photo's own black and its crosses are body white,
 * livery.js): a red plus on each flank where the photo's cross was, a dark grille between the headlamps, and dark
 * bumpers front and back. ~150 triangles; they stay crisp at any distance, where every cut of the photo tore.
 *
 * Args:
 *   g: body geometry (ground at y = 0, nose toward +z); disposed when replaced.
 *   crosses: [{ p, n }] each cross centre on the body and its outward normal (liveryGeo's userData.livery.plus).
 *   red: the stripe's red, linear [r, g, b].
 *   o: { lampY (headlamp height), half (half width), lampX (lamp centre off the middle, share of half) }.
 * Returns:
 *   the geometry with the patches appended.
 */
function withVanMarkings(g, crosses, red, { lampY, half, lampX }) {
  g.computeBoundingBox();
  const b = g.boundingBox, dark = new THREE.Color(0x2B2C33), grille = new THREE.Color(0x3A3D46);
  const patches = [];
  // plus: 0.4 m across, arms a third of that; a 4 x 4 lattice, the five middle cells
  // (each flank's photo puts its cross in a different place: the left one sits a window further back)
  const A = 0.2, a = A / 3;
  for (const c of crosses) {
    const n = new THREE.Vector3(c.n[0], 0, c.n[2]).normalize();
    patches.push({ o: new THREE.Vector3(...c.p).addScaledVector(n, 0.6), dir: n.clone().negate(), u: new THREE.Vector3().crossVectors(Y, n), v: Y,
      us: [-A, -a, a, A], vs: [-A, -a, a, A], cells: [[1, 0], [0, 1], [1, 1], [2, 1], [1, 2]], color: red, kind: 0, name: 'cross' });
  }
  // grille: between the lamps' inner edges, as tall as the lamps
  const gx = Math.max(0.2, half * lampX - 0.2), cols = (w, k) => Array.from({ length: k + 1 }, (_, i) => -w + (2 * w * i) / k);
  const grid = (k, rows) => Array.from({ length: k * rows }, (_, i) => [i % k, Math.floor(i / k)]);
  patches.push({ o: new THREE.Vector3(0, lampY, b.max.z + 1), dir: BACK, u: X, v: Y, us: cols(gx, 4), vs: cols(0.09, 2), cells: grid(4, 2), color: [grille.r, grille.g, grille.b], kind: 0, name: 'grille' });
  // bumpers: a 22 cm band across the nose and the tail from 4 cm above its lowest edge (the lowest height where rays
  // across the band's width all land within 30 cm of the end; below it they reach the underbody, or the spare wheel
  // slung under the middle of the tail), an 8 x 4 lattice to follow the corners and the tuck under (with two rows the
  // patch spanned the curve and sank under the tail)
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })), rc = new THREE.Raycaster();
  const bw = half * 0.86;
  for (const [z, dir] of [[b.max.z + 1, BACK], [b.min.z - 1, FWD]]) {
    let y = b.min.y;
    const lands = (x) => { rc.set(new THREE.Vector3(x, y, z), dir); const h = rc.intersectObject(mesh, false)[0]; return h && h.distance < 1.3; };
    for (; y < lampY; y += 0.02) if (cols(bw, 8).every(lands)) break;
    const by0 = y + 0.04, by1 = by0 + 0.22;
    patches.push({ o: new THREE.Vector3(0, (by0 + by1) / 2, z), dir, u: X, v: Y, us: cols(bw, 8), vs: cols((by1 - by0) / 2, 4), cells: grid(8, 4), color: [dark.r, dark.g, dark.b], kind: 0, maxDist: 1.6, name: dir === BACK ? 'bumper front' : 'bumper rear' });
  }
  mesh.material.dispose();
  const stats = {};
  const out = withPatches(g, patches, stats);
  if (out.userData.livery) out.userData.livery.markings = `${stats.landed}/${patches.length}${stats.missed ? ' missed ' + stats.missed.join(', ') : ''}`;
  return out;
}

/**
 * Tail lamps a texture paints smaller than the faces they lie on (the bus's red-and-amber clusters and the fire
 * truck's lenses on their rear views, each a few texels inside one big face, so no face colour can carry them): the
 * texture's lamp-red texel clusters (4-connected, 6-800 texels on the <= 512 copy, not long strips) that a rear-facing
 * body face near the tail maps, each as its centre and half size in model metres (through that face's uv); squarish,
 * at lamp height, and paired across the car.
 *
 * Args:
 *   S: the soup (UV, TI, texs).
 *   tris: body triangles.
 *   box: the body's box (source frame).
 * Returns:
 *   [{ x, y, z, w, h }] (source-frame centre, half width and height in metres).
 */
function paintedLamps(S, tris, box) {
  const L = box.max.z - box.min.z, H = box.max.y - box.min.y, out = [];
  const clusters = (tx) => {
    if (tx.lamps) return tx.lamps;
    const { d, w, h } = tx.pix, n = w * h, red = new Uint8Array(n), seen = new Uint8Array(n), stack = new Int32Array(n);
    const lin = (c) => (tx.pix.srgb ? SRGB_LIN[c] : c / 255);
    for (let i = 0; i < n; i++) { const r = lin(d[i * 4]), g = lin(d[i * 4 + 1]), b = lin(d[i * 4 + 2]); red[i] = r > 0.03 && g < 0.2 * r && b < 0.3 * r ? 1 : 0; }
    tx.lamps = [];
    for (let s0 = 0; s0 < n; s0++) {
      if (!red[s0] || seen[s0]) continue;
      let top = 0, len = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
      stack[top++] = s0; seen[s0] = 1;
      while (top) {
        const i = stack[--top], x = i % w, y = (i - x) / w;
        len++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < n - w ? i + w : -1]) if (j >= 0 && red[j] && !seen[j]) { seen[j] = 1; stack[top++] = j; }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (len >= 6 && len <= 800 && bw / bh <= 4 && bh / bw <= 4) tx.lamps.push({ x: (x0 + x1 + 1) / 2, y: (y0 + y1 + 1) / 2, hw: bw / 2, hh: bh / 2 });
    }
    return tx.lamps;
  };
  for (const t of tris) {
    const tx = S.texs[S.TI[t]];
    if (!tx) continue;
    const nz = S.N[t * 9 + 2] + S.N[t * 9 + 5] + S.N[t * 9 + 8], cz = (S.P[t * 9 + 2] + S.P[t * 9 + 5] + S.P[t * 9 + 8]) / 3;
    if (nz > -2.4 || cz > box.min.z + L * 0.12) continue; // facing straight back, at the tail
    const e = tx.uvm, q = [0, 1, 2].map((c) => { const u = S.UV[t * 6 + c * 2], v = S.UV[t * 6 + c * 2 + 1]; return [(e[0] * u + e[3] * v + e[6]) * tx.pix.w, (e[1] * u + e[4] * v + e[7]) * tx.pix.h]; });
    const det = (q[1][1] - q[2][1]) * (q[0][0] - q[2][0]) + (q[2][0] - q[1][0]) * (q[0][1] - q[2][1]);
    if (Math.abs(det) < 1e-9) continue;
    // texel -> model point through this face's (affine) uv map
    const at = (px, py) => {
      const l0 = ((q[1][1] - q[2][1]) * (px - q[2][0]) + (q[2][0] - q[1][0]) * (py - q[2][1])) / det;
      const l1 = ((q[2][1] - q[0][1]) * (px - q[2][0]) + (q[0][0] - q[2][0]) * (py - q[2][1])) / det;
      return { l: [l0, l1, 1 - l0 - l1], p: [0, 1, 2].map((k) => S.P[t * 9 + k] * l0 + S.P[t * 9 + 3 + k] * l1 + S.P[t * 9 + 6 + k] * (1 - l0 - l1)) };
    };
    for (const c of clusters(tx)) {
      const m = at(c.x, c.y);
      if (m.l.some((x) => x < 0)) continue;
      const dx = at(c.x + c.hw, c.y).p, dy = at(c.x, c.y + c.hh).p;
      const span = (a) => [Math.abs(a[0] - m.p[0]), Math.abs(a[1] - m.p[1])];
      const sx = span(dx), sy = span(dy), w = Math.max(sx[0], sy[0]), h = Math.max(sx[1], sy[1]);
      // lamp-sized, squarish (lettering runs wide: the fire truck's red "FIRE"), at lamp height (not the bus's
      // bumper reflectors or the red mark by its roof)
      if (w < 0.02 || h < 0.02 || w > 0.4 || h > 0.4 || w > 2 * h || h > 2 * w) continue;
      if (m.p[1] < box.min.y + H * 0.2 || m.p[1] > box.min.y + H * 0.75) continue;
      if (!out.some((o) => Math.hypot(o.x - m.p[0], o.y - m.p[1]) < 0.1)) out.push({ x: m.p[0], y: m.p[1], z: m.p[2], w, h });
    }
  }
  // a lamp with no partner across the car gets its mirror image: the fire truck's rear view paints both lenses, but
  // only the left one lands on a face that faces straight back
  for (const o of [...out]) if (Math.abs(o.x) > 0.1 && !out.some((p) => Math.hypot(p.x + o.x, p.y - o.y) < 0.1)) out.push({ ...o, x: -o.x });
  return out;
}

/**
 * Paint, lights and two-tone shading on the body triangles (model space, ground at groundLine).
 * Paint (aKind 1) stores a brightness ratio in its colour instead of a colour: the shader multiplies the car's paint
 * by it, so a texture's panel shading survives the repaint, and the lower body is up to 18 % darker than the
 * shoulder line, which reads as form on a flat-painted body. def.paint 'auto' finds the paint on a single-texture
 * atlas car (the largest same-colour area on its upper body); null keeps a livery as authored (ambulance, cab).
 */
function shadeBody(S, tris, def, box) {
  const H = box.max.y - box.min.y, L = box.max.z - box.min.z;
  const cen = (t, q) => (S.P[t * 9 + q] + S.P[t * 9 + 3 + q] + S.P[t * 9 + 6 + q]) / 3;
  const tcol = (t) => [S.C[t * 9], S.C[t * 9 + 1], S.C[t * 9 + 2]];
  const area = (t) => { const a = t * 9; const ux = S.P[a + 3] - S.P[a], uy = S.P[a + 4] - S.P[a + 1], uz = S.P[a + 5] - S.P[a + 2], vx = S.P[a + 6] - S.P[a], vy = S.P[a + 7] - S.P[a + 1], vz = S.P[a + 8] - S.P[a + 2]; return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2; };
  const setK = (t, k) => { for (let c = 0; c < 3; c++) S.K[t * 3 + c] = k; };
  let ref = null;
  if (def.paint === 'auto') {
    const bins = new Map();
    for (const t of tris) {
      if (S.K[t * 3] !== 0 || cen(t, 1) < box.min.y + H * 0.3) continue;
      const [r, g, b] = tcol(t);
      if (lum(r, g, b) < 0.02) continue;
      const key = [r, g, b].map((x) => Math.round(Math.sqrt(x) * 6)).join(',');
      const w = area(t), e = bins.get(key) || { w: 0, r: 0, g: 0, b: 0 };
      e.w += w; e.r += r * w; e.g += g * w; e.b += b * w; bins.set(key, e);
    }
    const top = [...bins.values()].sort((a, b) => b.w - a.w)[0];
    if (top) ref = [top.r / top.w, top.g / top.w, top.b / top.w];
  }
  // the paint's reference colour (ratio 1): the dominant swatch, or the mean of the named paint material
  let base = 0;
  if (ref) base = lum(...ref);
  else {
    let w = 0;
    for (const t of tris) if (S.K[t * 3] === 1) { const a = area(t); w += a; base += lum(...tcol(t)) * a; }
    base = w > 0 ? base / w : 0;
  }
  // def.lens: lamps modelled as lens geometry that neither a material nor a colour marks (the kei's and the vintage
  // car's headlamps), picked by where they are: [aKind, x, y, z, r, dir] selects the faces facing dir (+1 forward, -1
  // back) with centroid within r of (+-x, y) across the car and at or beyond z toward that end (source-model metres)
  const lens = (t) => {
    for (const [k, x, y, z, r, dir] of def.lens || []) {
      const nz = S.N[t * 9 + 2] + S.N[t * 9 + 5] + S.N[t * 9 + 8];
      if (nz * dir > 0.9 && Math.hypot(Math.abs(cen(t, 0)) - x, cen(t, 1) - y) < r && (cen(t, 2) - z) * dir >= 0) return k;
    }
    return 0;
  };
  let hasLights = false; // lamps by material name or glow (def.lens doesn't stop the colour rule: the vintage tail)
  for (const t of tris) if (S.K[t * 3] >= 3) hasLights = true;
  for (const t of tris) { const k = lens(t); if (k) setK(t, k); }
  const paint = [];
  for (const t of tris) {
    const cz = cen(t, 2), cy = cen(t, 1);
    let k = S.K[t * 3];
    const [r, g, b] = tcol(t), l = lum(r, g, b);
    if (k === 0 && ref) {
      const d = Math.max(...[r, g, b].map((x, q) => Math.abs(Math.sqrt(x) - Math.sqrt(ref[q]))));
      if (d < 0.1) setK(t, (k = 1));
    }
    // Only a lamp material that serves both ends (kindOf's LAMP_EITHER: the compact's and the mini's "headlights", the
    // van's "light") is cut at mid-Z: headlamp forward, tail lamp aft. An explicit tail lamp keeps its role wherever it
    // sits, so lamps that wrap round the sides past the cut stay red.
    // A tail lamp on the nose (front 30 %, far past any wrap) is coloured trim, not a glowing brake light: the wedge's
    // "Red_lights" has four faces under its headlamps.
    if (k === LAMP_EITHER) setK(t, (k = cz > (box.min.z + box.max.z) / 2 ? 3 : 4));
    else if (k === 4 && cz > box.max.z - L * 0.3) setK(t, (k = 0));
    else if (k === 0 && !hasLights && !def.livery && area(t) < 0.01) {
      // lights painted into a texture: a small bright pale face on the nose, a small red one on the tail (a face
      // over 100 cm2 is a panel: the bus's white front band and the fire truck's red tail would glow as slabs; and
      // within 12 % of the end: the vintage car's tail lenses sit 9 % in, behind its spare wheel). Red means lamp red
      // (green and blue under a fifth of red, in linear): the cab's orange-yellow paint is r 0.6, g 0.19 in linear,
      // which passed the old r > 2.2 g test, so its whole tail (79 faces, 0.8 m2) lit up as one brake-light slab.
      // A livery model (the ambulance) finds its lamps in the livery cut instead (liveryGeo).
      const nz = S.N[t * 9 + 2] + S.N[t * 9 + 5] + S.N[t * 9 + 8], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const midH = cy > box.min.y + H * 0.2 && cy < box.min.y + H * 0.75;
      if (midH && cz > box.max.z - L * 0.12 && nz > 1.5 && l > 0.5 && mn > mx * 0.6) setK(t, (k = 3));
      else if (midH && cz < box.min.z + L * 0.12 && nz < -1.5 && r > 0.03 && g < 0.2 * r && b < 0.3 * r) setK(t, (k = 4));
    }
    if (k === 1) paint.push(t);
  }
  // Paint shading per vertex, not per face: the texture's shade under a paint face (its ratio) is averaged at each
  // corner over the paint faces meeting there that lie within PAINT_CREASE of it (area-weighted), so a panel shades
  // as one smooth surface. Read per face, the van's and the vintage car's panels were a patchwork: neighbouring
  // faces differed by 6 % on average, 1,555 (van) and 3,110 (vintage) corners by more than 5 %. Sharp edges keep
  // their own sides.
  const fr = new Map(), fn = new Map(), at = new Map();
  const key = (i) => `${Math.round(S.P[i * 3] * 1000)},${Math.round(S.P[i * 3 + 1] * 1000)},${Math.round(S.P[i * 3 + 2] * 1000)}`;
  for (const t of paint) {
    const l = lum(...tcol(t)), a = area(t);
    fr.set(t, base > 0 ? Math.min(1.15, Math.max(0.55, l / base)) : 1);
    const n = [0, 1, 2].map((q) => S.N[t * 9 + q] + S.N[t * 9 + 3 + q] + S.N[t * 9 + 6 + q]), nl = Math.hypot(...n) || 1;
    fn.set(t, { n: n.map((x) => x / nl), a });
    for (let c = 0; c < 3; c++) { const k = key(t * 3 + c); let e = at.get(k); if (!e) at.set(k, (e = [])); e.push(t); }
  }
  const cosC = Math.cos(PAINT_CREASE);
  for (const t of paint) {
    const ft = fn.get(t).n;
    for (let c = 0; c < 3; c++) {
      const i = t * 3 + c, y = S.P[i * 3 + 1];
      let sw = 0, sr = 0;
      for (const u of at.get(key(i))) {
        const f = fn.get(u);
        if (f.n[0] * ft[0] + f.n[1] * ft[1] + f.n[2] * ft[2] < cosC) continue;
        sw += f.a; sr += fr.get(u) * f.a;
      }
      let ratio = sw > 0 ? sr / sw : fr.get(t);
      const s = clamp((y - box.min.y - H * 0.18) / (H * 0.32), 0, 1);
      ratio *= 0.82 + 0.18 * s * s * (3 - 2 * s);
      S.C[i * 3] = S.C[i * 3 + 1] = S.C[i * 3 + 2] = ratio;
    }
  }
}
const PAINT_CREASE = (50 * Math.PI) / 180;

/**
 * Wheel colours: a rubber tyre round a metal rim, so a wheel reads as a wheel at any distance instead of one dark
 * disc (the SUV's rims were 0.2 grey under a black tyre and the whole wheel shaded to one blob; the welded-in wheels
 * of the atlas cars are a black cylinder with fan caps). Every face is cut at 66 % of the radius: outside is tyre
 * (tread and sidewall, rubber), inside is rim, kept as authored unless near-black, which becomes brushed grey with
 * a darker hub. Every wheel face is aKind 0 (vertex colour), so the wheel pool's paint never touches it.
 *
 * Args:
 *   g: wheel geometry centred on its axle (non-indexed, colour attribute).
 *   R: tyre radius.
 * Returns:
 *   a new geometry with the cut faces.
 */
const RUBBER = [0.035, 0.034, 0.04], RIM = [0.36, 0.37, 0.4], HUB = [0.16, 0.165, 0.18];
function shadeWheel(g, R) {
  const T = 0.66;
  const P = g.attributes.position.array, N = g.attributes.normal.array, C = g.attributes.color.array;
  const oP = [], oN = [], oC = [];
  const vert = (i) => ({ p: [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], n: [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]], c: [C[i * 3], C[i * 3 + 1], C[i * 3 + 2]] });
  const mix = (A, B, s) => {
    const n = A.n.map((x, q) => x + (B.n[q] - x) * s), l = Math.hypot(...n) || 1;
    return { p: A.p.map((x, q) => x + (B.p[q] - x) * s), n: n.map((x) => x / l), c: A.c.map((x, q) => x + (B.c[q] - x) * s) };
  };
  const rad = (v) => Math.hypot(v.p[1], v.p[2]) / R;
  const face = (vs, outer) => {
    const rr = vs.reduce((s, v) => s + rad(v), 0) / 3;
    const col = outer ? RUBBER : rr < 0.22 ? HUB : RIM;
    for (const v of vs) { oP.push(...v.p); oN.push(...v.n); oC.push(...(col || v.c)); }
  };
  for (let a = 0; a < P.length / 3; a += 3) {
    const vs = [vert(a), vert(a + 1), vert(a + 2)], r = vs.map(rad), out = r.map((x) => x >= T);
    const nOut = out.filter(Boolean).length;
    if (nOut === 0 || nOut === 3) { face(vs, nOut === 3); continue; }
    const lone = out.findIndex((o) => (nOut === 1 ? o : !o)); // the corner alone on its side of the cut
    const L = vs[lone], A = vs[(lone + 1) % 3], B = vs[(lone + 2) % 3], rL = r[lone];
    const LA = mix(L, A, clamp((T - rL) / (r[(lone + 1) % 3] - rL), 0, 1)), LB = mix(L, B, clamp((T - rL) / (r[(lone + 2) % 3] - rL), 0, 1));
    face([L, LA, LB], out[lone]);
    face([LA, A, B], !out[lone]); face([LA, B, LB], !out[lone]);
  }
  const ng = new THREE.BufferGeometry();
  ng.setAttribute('position', new THREE.BufferAttribute(new Float32Array(oP), 3));
  ng.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(oN), 3));
  ng.setAttribute('color', new THREE.BufferAttribute(new Float32Array(oC), 3));
  ng.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(oP.length / 3), 1));
  ng.computeBoundingSphere();
  return ng;
}

// Service vehicles use designed colour zones instead of smeared atlas texels. Their source silhouettes and measured
// wheels stay intact; broad glass, body, stripe and equipment panels match the rest of the texture-free toon fleet.
function serviceLivery(g, kind, bodyBox, groundLine) {
  const P = g.attributes.position, N = g.attributes.normal;
  const H = bodyBox.max.y - bodyBox.min.y, L = bodyBox.max.z - bodyBox.min.z;
  const colors = {
    cream: new THREE.Color(0xE4D7BE), teal: new THREE.Color(0x367C80), red: new THREE.Color(0xB64235),
    silver: new THREE.Color(0x9299A0), dark: new THREE.Color(0x343642),
  };
  // Large source triangles cross several panels. Clip them at every boundary before assigning a constant role;
  // per-vertex roles would interpolate and turn the whole side of a bus into a cream/glass gradient.
  const cuts = {
    y: [0.12, 0.25, 0.38, 0.4, 0.48, 0.5, 0.68, 0.91].map((v) => bodyBox.min.y + v * H - groundLine),
    z: (kind === 'bus' ? Array.from({ length: 13 }, (_, i) => i / 12) : [0, 0.5, 0.55, 1]).map((v) => bodyBox.min.z + v * L),
  };
  const clip = (poly, axis, value, keepAbove) => {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], da = a.p[axis] - value, db = b.p[axis] - value;
      const ina = keepAbove ? da >= 0 : da <= 0, inb = keepAbove ? db >= 0 : db <= 0;
      if (ina) out.push(a);
      if (ina !== inb) {
        const t = da / (da - db), p = a.p.map((v, k) => v + (b.p[k] - v) * t), n = a.n.map((v, k) => v + (b.n[k] - v) * t);
        out.push({ p, n });
      }
    }
    return out;
  };
  const OP = [], ON = [], OC = [], OK = [];
  for (let t = 0; t < P.count; t += 3) {
    let polys = [[0, 1, 2].map((k) => ({ p: [P.getX(t + k), P.getY(t + k), P.getZ(t + k)], n: [N.getX(t + k), N.getY(t + k), N.getZ(t + k)] }))];
    for (const axis of [1, 2]) for (const cut of cuts[axis === 1 ? 'y' : 'z']) {
      const next = [];
      for (const poly of polys) {
        const a = clip(poly, axis, cut, true), b = clip(poly, axis, cut, false);
        if (a.length >= 3) next.push(a); if (b.length >= 3) next.push(b);
      }
      polys = next;
    }
    for (const poly of polys) {
      const c = poly.reduce((s, v) => s.map((x, k) => x + v.p[k] / poly.length), [0, 0, 0]);
      const y = (c[1] + groundLine - bodyBox.min.y) / H, z = (c[2] - bodyBox.min.z) / L;
      const vertical = Math.abs(poly[0].n[1]) < 0.6;
      let color = kind === 'bus' ? colors.cream : colors.red, role = 0;
      if (vertical && y > 0.5 && y < 0.91 && (kind === 'bus' || z > 0.55)) role = 2;
      else if (y < 0.12) { color = colors.dark; role = 0; }
      else if (kind === 'bus' && y > 0.25 && y < 0.38) color = colors.teal;
      else if (kind === 'fire' && ((y > 0.4 && y < 0.48) || (y > 0.68 && z < 0.5))) color = colors.silver;
      for (let i = 1; i < poly.length - 1; i++) for (const v of [poly[0], poly[i], poly[i + 1]]) {
        OP.push(...v.p); ON.push(...v.n); OC.push(color.r, color.g, color.b); OK.push(role);
      }
    }
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(OP, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(ON, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(OC, 3));
  g.setAttribute('aKind', new THREE.Float32BufferAttribute(OK, 1));
  g.computeBoundingSphere();
}

export async function loadTemplate(kind) {
  if (templates.has(kind)) return templates.get(kind);
  const p = (async () => {
    const def = CAR_MODELS[kind];
    const g = await loadGLTF(def.url);
    const root = g.scene.clone(true);
    root.updateMatrixWorld(true);
    const S = soupOf(root, def);
    const all = S.M.map((_, t) => t);
    const C = () => new THREE.Vector3();
    // Wheels: meshes named like one (def.wheel), or with def.wheel 'auto' the model's tyre-shaped pieces (round in
    // side view, thin across, at the four corners, touching the ground) plus whatever sits inside them (rim, hub):
    // several models are one mesh with the wheels welded in, and their pieces are the only way to find the wheels.
    let wheelTris;
    if (def.wheel instanceof RegExp) wheelTris = all.filter((t) => { const m = S.metas[S.M[t]]; return def.wheel.test(m.name) || def.wheel.test(m.parent); });
    else {
      const isl = islands(S, all);
      const floor = isl.reduce((y, i) => Math.min(y, i.box.min.y), Infinity);
      const tyres = isl.filter((i) => { const s = i.box.getSize(C()), c = i.box.getCenter(C()); return s.y > 0.3 && s.y < 1.5 && s.x < 0.6 * s.y && Math.abs(s.y - s.z) < 0.25 * s.y && Math.abs(c.x) > 0.3 && i.box.min.y < floor + 0.12; });
      const boxes = tyres.map((i) => i.box.clone().expandByScalar(0.03));
      wheelTris = isl.filter((i) => tyres.includes(i) || boxes.some((b) => b.containsBox(i.box))).flatMap((i) => i.tris);
    }
    const isWheel = new Uint8Array(S.M.length);
    for (const t of wheelTris) isWheel[t] = 1;
    const bodyTris = all.filter((t) => !isWheel[t]);
    // Wheel units (a tyre with its rim and hub): the wheel pieces clustered by position. The drawn wheel is copied
    // from the straightest single left-hand unit: some models come with their front wheels turned (the van's are
    // steered ~20 deg) and some pair a whole axle in one mesh (SUV, taxi rears). Copying the van's steered front
    // wheel to all four corners made every van wheel wobble round a skewed axis as it spun.
    const units = [];
    for (const i of islands(S, wheelTris)) {
      const c = i.box.getCenter(C());
      const u = units.find((q) => q.box.distanceToPoint(c) < 0.05 || q.box.containsBox(i.box) || i.box.containsBox(q.box));
      if (u) { u.tris.push(...i.tris); u.box.union(i.box); } else units.push({ tris: [...i.tris], box: i.box.clone() });
    }
    for (const u of units) { u.c = u.box.getCenter(C()); u.s = u.box.getSize(C()); }
    const bodyBox = bodyTris.reduce((b, t) => triBox(S, t, b), new THREE.Box3());
    const size = bodyBox.getSize(C());
    const allW = units.reduce((b, u) => b.union(u.box), new THREE.Box3());
    const singles = units.filter((u) => u.s.x < 0.6 * u.s.y && Math.abs(u.c.x) > 0.2);
    const pick = singles.filter((u) => u.c.x > 0).sort((a, b) => a.s.x / a.s.y - b.s.x / b.s.y)[0];
    if (!pick) throw new Error(`car model ${kind}: no wheel found`);
    const fronts = units.filter((u) => u.c.z > 0), rears = units.filter((u) => u.c.z <= 0);
    const meanZ = (l, d) => (l.length ? l.reduce((s, u) => s + u.c.z, 0) / l.length : d);
    const frontZ = meanZ(fronts, size.z * 0.32), rearZ = meanZ(rears, -size.z * 0.32);
    const wC = pick.c;
    const r = pick.s.y / 2 || 0.33;
    const halfTrack = singles.length >= 2 ? singles.reduce((s, u) => s + Math.abs(u.c.x), 0) / singles.length : (allW.max.x - allW.min.x) / 2 - pick.s.x / 2;
    const groundLine = allW.min.y;
    shadeBody(S, bodyTris, def, bodyBox);
    // body: shifted so the wheels' ground line is y = 0; wheel: centred on its own axle centre
    let bodyGeo = buildGeo(S, bodyTris, 0, groundLine, 0);
    if (def.livery) {
      const top = bodyBox.max.y - groundLine, glassMinY = top * 0.45, L = size.z;
      // tail lamps: red facing backward in the last 8 % of the length, outside the middle (the ambulance's rear door
      // carries a red "03": its lamps are the outer 30 %; a sedan's lamp clusters reach in to 20 % of the width)
      const tail = { z: bodyBox.min.z + L * 0.08, x: size.x * (def.livery === 'painted' ? 0.2 : 0.35) };
      // a photo's grey is glass only above the lower 45 % of the body (windows sit on the upper half of every van and
      // car), and its windscreen is a sky reflection: raked forward and up, above the bonnet, in the front third
      // (bonnet: mostly up; nose: upright). A painted atlas's glass is its own blue-grey, so neither rule applies.
      bodyGeo = liveryGeo(bodyGeo, S, bodyTris, def.livery === 'painted' ? { tail, glassFine: true } : {
        glassMinY, tail, glassFine: true,
        // no red on the nose or on the rear door between the lamps: the photo's "03" numbers there tore into
        // smears (the stripe ends at the front corners)
        plain: (c, n) => n[2] > 0.5 || (n[2] < -0.5 && Math.abs(c[0]) < tail.x),
        screen: (c, n) => n[2] > 0.55 && n[1] > 0.2 && c[1] > glassMinY * 1.1 && c[2] > bodyBox.max.z - L * 0.35,
      });
      bodyGeo = withLamps(bodyGeo, top * def.lamp[0], size.x / 2, def.lamp[1]);
      if (def.livery === 'photo') {
        bodyGeo = withVanMarkings(bodyGeo, bodyGeo.userData.livery.plus, S.maps.find((m) => m.plus.length)?.mean[1] ?? [0.52, 0.04, 0.08], { lampY: top * def.lamp[0], half: size.x / 2, lampX: def.lamp[1] });
      }
    }
    if (def.service) serviceLivery(bodyGeo, def.service, bodyBox, groundLine);
    // Dense imports are clustered only after their texture colours and material roles are baked. Keep different
    // roles/colours apart so a simplified truck still has clean glass, paint, trim and lamps.
    if (def.decimate) {
      bodyGeo.setIndex(Array.from({ length: bodyGeo.attributes.position.count }, (_, i) => i));
      const C = bodyGeo.attributes.color, K = bodyGeo.attributes.aKind;
      bodyGeo = decimate(bodyGeo, def.decimate, { apart: (v, s) => K.getX(v) !== K.getX(s) || Math.abs(C.getX(v) - C.getX(s)) + Math.abs(C.getY(v) - C.getY(s)) + Math.abs(C.getZ(v) - C.getZ(s)) > 0.12 });
    }
    // lamps the model doesn't light itself (no aKind 3 / 4 faces by material, glow, colour or def.lens), laid on
    // after decimate (which merged the kei's headlamp patches into its nose): headlamps at def.lamp; tail lamps
    // where the texture paints them (paintedLamps), else at def.tail for a model with none at all (the kei)
    const has = (k) => bodyGeo.attributes.aKind.array.includes(k), top = bodyBox.max.y - groundLine;
    if (def.lamp && !has(3)) bodyGeo = withLamps(bodyGeo, top * def.lamp[0], size.x / 2, def.lamp[1], false, def.lamp[2], def.lamp[3]);
    if (!has(4)) {
      const spots = paintedLamps(S, bodyTris, bodyBox);
      bodyGeo.userData.paintedLamps = spots.map((o) => [o.x, o.y - groundLine, o.z, o.w, o.h].map((x) => +x.toFixed(2)));
      if (spots.length) {
        bodyGeo.computeBoundingBox();
        bodyGeo = withPatches(bodyGeo, spots.map((o) => ({
          o: new THREE.Vector3(o.x, o.y - groundLine, bodyGeo.boundingBox.min.z - 1), dir: FWD, u: X, v: Y, maxDist: 2.2,
          us: [-o.w, 0, o.w], vs: [-o.h, o.h], cells: [[0, 0], [1, 0]], color: [0.6, 0.08, 0.1], kind: 4,
        })));
      } else if (def.tail) bodyGeo = withLamps(bodyGeo, top * def.tail[0], size.x / 2, def.tail[1], true, def.tail[2], def.tail[3]);
    }
    const wheelGeo = shadeWheel(buildGeo(S, pick.tris, wC.x, wC.y, wC.z), r);
    return { kind, bodyGeo, wheelGeo, r, halfTrack, frontZ, rearZ, size, groundLine, lamps: lampClusters(bodyGeo), beltY: bodyBox.min.y - groundLine + size.y * 0.55 };
  })();
  templates.set(kind, p);
  return p;
}

// Robotaxi roof puck: base, glowing ring and fin merged (it was three meshes, three draw calls per taxi).
let _puck = null;
export function puckGeo() {
  if (_puck) return _puck;
  const part = (g, x, y, z, k, hex) => {
    const ng = floatGeometry(g).translate(x, y, z), n = ng.attributes.position.count, c = new THREE.Color(hex);
    for (const a of Object.keys(ng.attributes)) if (a !== 'position' && a !== 'normal') ng.deleteAttribute(a);
    ng.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).map((_, i) => [c.r, c.g, c.b][i % 3]), 3));
    ng.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(n).fill(k), 1));
    return ng;
  };
  _puck = mergeGeometries([
    part(new THREE.CylinderGeometry(0.22, 0.26, 0.22, 10), 0, 0, 0, 0, 0x2A2638),
    part(new THREE.CylinderGeometry(0.235, 0.235, 0.05, 12), 0, 0.05, 0, 5, 0x3EE6FF),
    part(new THREE.BoxGeometry(0.06, 0.12, 0.3), 0.2, 0.16, 0, 0, 0x2A2638),
  ], false);
  return _puck;
}

// One InstancedMesh per car model draws every wheel of that model (4 per car) in a single call. Per instance,
// aNoFade turns the see-through occluder fade off for the car you're in, as its body has: the wheels share one
// material with every other car, so in chase cam your rear wheels sat on the camera's sight line and were
// dithered out completely.
const wheelPools = new Map();
const _wSph = new THREE.Sphere(), _wM = new THREE.Matrix4();
// Past WHEEL_LOD_D metres from the camera a wheel is ~20 px across and its 800-1,100 triangle model reads as a dark
// tyre round a light rim, which is what the far wheel draws: a 12-sided tyre (tread + sidewalls) and a rim disc of
// alternating light/dark sectors (spokes), 96 triangles, scaled to each model's wheel. All far wheels of every model
// share one pool, so it adds one draw call while the per-model pools of cars only seen far away go empty.
const WHEEL_LOD_D = 40;
let farPool = null;
function farWheelGeo() {
  const N = 12, P = [], C = [], NO = [];
  const ring = (k, r) => { const a = (k / N) * Math.PI * 2; return [Math.cos(a) * r, Math.sin(a) * r]; };
  const tri = (a, b, c, n, col) => { for (const v of [a, b, c]) { P.push(...v); NO.push(...(n || [0, v[1], v[2]])); C.push(...col); } };
  for (let k = 0; k < N; k++) {
    const [y0, z0] = ring(k, 1), [y1, z1] = ring(k + 1, 1), [iy0, iz0] = ring(k, 0.66), [iy1, iz1] = ring(k + 1, 0.66);
    // tread (radial normals: the vertex position's y, z)
    tri([0.5, y0, z0], [-0.5, y0, z0], [-0.5, y1, z1], null, RUBBER);
    tri([0.5, y0, z0], [-0.5, y1, z1], [0.5, y1, z1], null, RUBBER);
    for (const sx of [1, -1]) {
      const x = 0.5 * sx, n = [sx, 0, 0];
      // winding faces +x on the outer face; mirrored for the inner face
      const f = (a, b, c, col) => (sx > 0 ? tri(a, b, c, n, col) : tri(a, c, b, n, col));
      f([x, y0, z0], [x, y1, z1], [x, iy1, iz1], RUBBER); // sidewall
      f([x, y0, z0], [x, iy1, iz1], [x, iy0, iz0], RUBBER);
      f([x, 0, 0], [x, iy0, iz0], [x, iy1, iz1], k % 2 ? HUB : RIM); // rim sector: spokes
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(NO, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.setAttribute('aKind', new THREE.Float32BufferAttribute(new Float32Array(P.length / 3), 1));
  return g;
}
// The far wheel's fit to a model's wheel: axle-centre offset, width and radius from the detailed wheel's box.
function farWheelFit(tpl) {
  if (!tpl.farFit) {
    const b = new THREE.Box3().setFromBufferAttribute(tpl.wheelGeo.attributes.position);
    const R = Math.max(-b.min.y, b.max.y, -b.min.z, b.max.z);
    tpl.farFit = new THREE.Matrix4().makeTranslation((b.min.x + b.max.x) / 2, 0, 0).scale(new THREE.Vector3(b.max.x - b.min.x, R, R));
  }
  return tpl.farFit;
}
function wheelPool(geo, n) {
  const im = new THREE.InstancedMesh(geo, carMaterial(0x2A2638), n);
  im.geometry.setAttribute('aNoFade', new THREE.InstancedBufferAttribute(new Float32Array(n), 1));
  im.frustumCulled = false; im.castShadow = false; im.receiveShadow = true;
  return { im, n: 0, max: n, noFade: im.geometry.attributes.aNoFade };
}
// frustum, camPos (the camera's, this frame): wheels of a car out of view are left out, as its body is (the pools
// are frustumCulled = false, so every wheel in the city was drawn), and wheels past WHEEL_LOD_D use the far pool.
export function syncWheels(scene, vehicles, frustum = null, camPos = null) {
  if (!farPool) { farPool = wheelPool(farWheelGeo(), 400); scene.add(farPool.im); }
  farPool.n = 0;
  for (const p of wheelPools.values()) p.n = 0;
  for (const v of vehicles) {
    const wk = CAR_MODELS[v.kind].wheelsLike || v.kind;
    let p = wheelPools.get(wk);
    if (!p) { p = wheelPool(v.tpl.wheelGeo, 160); scene.add(p.im); wheelPools.set(wk, p); }
    if (!v.group.visible) continue;
    v.group.updateWorldMatrix(true, false);
    if (frustum) {
      const g = v.tpl.bodyGeo;
      if (!g.boundingSphere) g.computeBoundingSphere();
      _wSph.copy(g.boundingSphere).applyMatrix4(v.group.matrixWorld);
      _wSph.radius += 0.6; // wheels poke out of the body's sphere on long, low models
      if (!frustum.intersectsSphere(_wSph)) continue;
    }
    const nf = v.mat.userData.uFadeOff.value > 0.5 ? 1 : 0;
    const far = camPos && !nf && v.group.position.distanceTo(camPos) > WHEEL_LOD_D;
    const q = far ? farPool : p;
    for (const w of v.wheels) {
      if (q.n >= q.max) break;
      w.mark.updateWorldMatrix(true, false);
      q.noFade.array[q.n] = nf;
      q.im.setMatrixAt(q.n++, far ? _wM.multiplyMatrices(w.mark.matrixWorld, farWheelFit(v.tpl)) : w.mark.matrixWorld);
    }
  }
  for (const p of [farPool, ...wheelPools.values()]) { p.im.count = p.n; p.im.visible = p.n > 0; p.im.instanceMatrix.needsUpdate = true; p.noFade.needsUpdate = true; }
}
