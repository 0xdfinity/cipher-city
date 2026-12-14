// Rocketbox avatars: toon materials (skin-preserving outfit shift), shared retargeted locomotion,
// native Rocketbox gesture/idle clips, continuous idle<->walk<->run(<->sprint) blending.
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { loadGLTF } from '../core/assets.js';
import { toonify } from '../core/toon.js';
import { retargetFor } from './retarget.js';
import { decimateSkinned } from '../core/decimate.js';
import { AvatarAtlas, kindOfMaterial, remapUV } from './avatarAtlas.js';

const templates = new Map();
// bind-pose bounding sphere x this = the culling sphere of a crowd body (Avatar.create crowd)
const CULL_PAD = 1.6;
// far body and head (Avatar.setFar): this share of the triangles (Rocketbox body 3.7-4.8k, head 3.0-3.6k)
const FAR_RATIO = 0.4;
const motionCache = new Map();

function loadMotion(name) {
  if (!motionCache.has(name)) {
    motionCache.set(name, loadGLTF(`rocketbox-motions/objects/${name}/${name}.glb`).then((g) => {
      const c = g.animations[0];
      if (!c) return null;
      c.name = name;
      // keep in place: drop Bip01 horizontal travel
      for (const tr of c.tracks) {
        if (tr.name === 'Bip01.position') {
          const v = tr.values;
          for (let i = 3; i < v.length; i += 3) { v[i] = v[0]; v[i + 2] = v[2]; }
        }
      }
      return c;
    }).catch(() => null));
  }
  return motionCache.get(name);
}

// tint: { from: source hue (0..1), width, to: hex }  -> shifts only clothing pixels near `from`, never skin.
function bodyMaterial(m, tint) {
  const n = new THREE.MeshLambertMaterial({ name: m.name, map: m.map, color: 0xffffff, side: THREE.FrontSide });
  const to = new THREE.Color(tint ? tint.to : 0xffffff);
  const hsl = {}; to.getHSL(hsl);
  const uniforms = {
    uFromHue: { value: tint ? tint.from : 0 }, uHueW: { value: tint ? tint.width : 0 },
    uToHue: { value: hsl.h }, uToSat: { value: tint ? (tint.sat ?? 0.8) : 0 }, uTintAmt: { value: tint ? 1 : 0 }, uValGain: { value: tint ? (tint.gain ?? 1.1) : 1 },
  };
  return toonify(n, {
    key: 'body', rim: true,
    hooks: {
      uniforms,
      fragPars: `uniform float uFromHue, uHueW, uToHue, uToSat, uTintAmt, uValGain;
        vec3 rgb2hsv(vec3 c){ vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0); vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
          vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r)); float d = q.x - min(q.w, q.y); float e = 1.0e-10;
          return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x); }
        vec3 hsv2rgb(vec3 c){ vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y); }`,
      afterColor: `if (uTintAmt > 0.0) {
        vec3 sc = sqrt(diffuseColor.rgb);
        vec3 hsv = rgb2hsv(sc);
        float hd = abs(hsv.x - uFromHue); hd = min(hd, 1.0 - hd);
        float skin = (1.0 - smoothstep(0.10, 0.14, hsv.x)) * smoothstep(0.12, 0.2, hsv.y) * (1.0 - smoothstep(0.55, 0.65, hsv.y)) * smoothstep(0.3, 0.45, hsv.z);
        float mask = (1.0 - smoothstep(uHueW, uHueW + 0.03, hd)) * smoothstep(0.38, 0.52, hsv.y) * (1.0 - skin);
        vec3 nc = hsv2rgb(vec3(uToHue, uToSat, clamp(hsv.z * uValGain, 0.0, 0.95)));
        diffuseColor.rgb = mix(diffuseColor.rgb, nc * nc, mask * uTintAmt);
      }`,
    },
  });
}

function headMaterial(m) {
  const n = new THREE.MeshLambertMaterial({ name: m.name, map: m.map, color: 0xffffff });
  return toonify(n, {
    key: 'head', rim: true,
    onShader: (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>',
        'vec4 sampledDiffuseColor = texture2D( map, vMapUv, 1.3 ); diffuseColor *= sampledDiffuseColor;');
    },
  });
}

function opacityMaterial(m) {
  const n = new THREE.MeshLambertMaterial({ name: m.name, map: m.map, color: 0xffffff, alphaTest: 0.5, side: THREE.DoubleSide, transparent: false });
  if (m.alphaMap) n.alphaMap = m.alphaMap;
  return toonify(n, { key: 'hair', rim: true });
}

// The crowd's shared atlas set (avatarAtlas.js). One per page: crowd bodies are the only ones packed into it.
const crowdAtlas = new AvatarAtlas();
let crowdAtlasBuilt = false;

/**
 * Packs the crowd bodies' colour maps into shared atlas textures and remaps their UVs (avatarAtlas.js). Runs once,
 * after their templates have loaded and before any crowd Avatar.create. Returns { sheets, cells } for logging.
 * Body maps keep 1024 px, head and hair 512 px; sources are released once copied, so the atlas costs far less GPU
 * memory than the per-body maps it replaces.
 */
export async function atlasCrowdBodies(ids) {
  if (crowdAtlasBuilt) return crowdAtlas.stats(); // UVs are already remapped: a second pass would remap them twice
  // a body that failed to download is skipped here; the per-person create in fill (its own try/catch) skips it too
  const tpls = (await Promise.all(ids.map((id) => loadTemplate(id).catch(() => null)))).filter(Boolean);
  for (const tpl of tpls) tpl.root.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material) || !o.material.map) return;
    const rect = crowdAtlas.pack(o.material.map, kindOfMaterial(o.material.name));
    remapUV(o.geometry, rect);
    o.material.map = crowdAtlas.textureOf(rect);
  });
  crowdAtlas.releaseSources();
  crowdAtlasBuilt = true;
  return crowdAtlas.stats();
}

async function loadTemplate(id) {
  if (!templates.has(id)) {
    templates.set(id, loadGLTF(`rocketbox-avatars/objects/${id}/${id}.glb`).then(async (g) => {
      const root = g.scene;
      const rt = await retargetFor(root);
      return { root, rt };
    }));
  }
  return templates.get(id);
}

// Rocketbox emotion clips for gameplay moments, by mood; each list exists for both sexes unless marked (m-/f- only).
// annoyed: bumped into on foot. nervous: a car just missed them. recover: back on their feet after a car launch.
// talk: a mission character mid-dialogue (rotated through, after their own talk clip). chat: saying a street line.
const EMOTES = {
  annoyed: ['gestic-listen-angry-01', 'idle-angry-01', 'gestic-listen-deny-01', 'gestic-listen-deny-03', 'gestic-shrug-01', 'f:gestic-talk-angry-01'],
  nervous: ['gestic-listen-nervous-01', 'idle-nervous-01', 'idle-nervous-02', 'idle-nervous-03', 'gestic-talk-nervous-01', 'f:gestic-talk-femalestressed-01'],
  recover: ['idle-dust-01', 'idle-shake-arms-01', 'idle-roll-head-01', 'idle-scratch-head-01', 'idle-nervous-02'],
  talk: ['gestic-talk-neutral-01', 'gestic-talk-excited-01', 'gestic-presentation-right-01', 'gestic-talk-cool', 'gestic-shrug-01', 'f:gestic-talk-self-assured-01'],
  chat: ['gestic-talk-relaxed-01', 'gestic-laugh-low', 'gestic-shrug-02', 'gestic-talk-cool'],
};
// Neighbourhood-tinted picks from the same clips (world/district.js tags): half the time a person in an office
// frontage dusts off/rolls their head like someone leaving a desk, a park idler does a relaxed annoyed shrug, and
// so on. Every base exists for both sexes; anything else falls back to the mood lists above.
export const EMOTE_TAG_POOLS = {
  office: { annoyed: ['gestic-listen-deny-03', 'gestic-talk-cool'], recover: ['idle-roll-head-01', 'idle-scratch-head-01'] },
  nightlife: { annoyed: ['gestic-laugh-low', 'gestic-talk-cool'], recover: ['idle-shake-arms-01'] },
  park: { annoyed: ['gestic-listen-relaxed-01', 'gestic-shrug-02'], recover: ['idle-dust-01'] },
  transit: { annoyed: ['gestic-listen-deny-01'], recover: ['idle-roll-head-01'] },
};

// A random clip name for a mood and sex ('m' | 'f'), optionally tinted by neighbourhood tags.
export function emoteClip(mood, sex, tags = null) {
  let pool = EMOTES[mood];
  const tint = tags && tags.map((t) => EMOTE_TAG_POOLS[t] && EMOTE_TAG_POOLS[t][mood]).find(Boolean);
  if (tint && Math.random() < 0.5) pool = tint;
  const ok = pool.filter((c) => !c.includes(':') || c.startsWith(sex + ':')).map((c) => c.replace(/^[mf]:/, ''));
  return `${sex}-${ok[Math.floor(Math.random() * ok.length)]}`;
}

export class Avatar {
  // Starts loading (and retargeting) a body without making an instance, so several can download at once.
  static preload(id) { return loadTemplate(id); }

  // Releases this instance's materials (its geometry and textures belong to the shared template).
  dispose() {
    this.mixer.stopAllAction();
    const mats = new Set();
    this.root.traverse((o) => { if (o.isMesh) mats.add(o.material); });
    for (const m of mats) m.dispose();
  }

  // crowd: let three.js frustum-cull the skinned meshes; their bounding sphere is the bind-pose one, padded so a
  // stride, a waved arm or a body pitched flat by a hit reaction stays inside it (they were drawn even behind the
  // camera). And a far geometry for body and head (setFar), made once per body type.
  static async create(id, { tint = null, castShadow = true, crowd = false } = {}) {
    const tpl = await loadTemplate(id);
    const a = new Avatar();
    a.root = SkeletonUtils.clone(tpl.root);
    a.rt = tpl.rt;
    a.bones = {};
    const matCache = new Map();
    const skinned = [];
    a.root.traverse((o) => {
      if (o.isBone || o.name.startsWith('Bip01')) a.bones[o.name] = o;
      if (o.isMesh) {
        const nm = (o.material.name || '').toLowerCase();
        if (!matCache.has(nm)) {
          let mat;
          if (nm.includes('opacity')) mat = opacityMaterial(o.material);
          else if (nm.includes('head')) mat = headMaterial(o.material);
          else mat = bodyMaterial(o.material, tint);
          matCache.set(nm, mat);
        }
        o.material = matCache.get(nm);
        o.castShadow = castShadow;
        o.receiveShadow = true;
        o.frustumCulled = false;
        if (o.isSkinnedMesh) { o.userData.isAvatar = true; skinned.push(o); }
      }
    });
    a.lodMeshes = [];
    if (crowd && skinned.length) {
      // body, head and hair are primitives of one mesh (same frame): all use the largest (body) sphere, so a
      // person is always drawn or culled whole
      for (const o of skinned) if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
      const big = skinned.reduce((m, o) => (o.geometry.boundingSphere.radius > m.geometry.boundingSphere.radius ? o : m));
      const sph = big.geometry.boundingSphere.clone();
      sph.radius *= CULL_PAD;
      for (const o of skinned) { o.boundingSphere = sph; o.frustumCulled = true; }
      for (const o of skinned) {
        if (o.material.name.toLowerCase().includes('opacity')) continue; // hair cards: few triangles, alpha-tested
        const g = o.geometry;
        if (!g.userData.far) g.userData.far = decimateSkinned(g, FAR_RATIO);
        a.lodMeshes.push({ o, near: g, far: g.userData.far });
      }
    }
    a.far = false;
    // uniform bone scales
    for (const b of Object.values(a.bones)) if (b.name !== 'Bip01') b.scale.set(1, 1, 1);
    a.mixer = new THREE.AnimationMixer(a.root);
    a.loco = {};
    for (const [name, clip] of Object.entries(a.rt.clips)) {
      const act = a.mixer.clipAction(clip);
      act.play(); act.setEffectiveWeight(0);
      a.loco[name] = act;
    }
    a.idle = null; a.gesture = null; a.gestureW = 0;
    a.speedW = { idle: 1, walk: 0, run: 0, sprint: 0 };
    return a;
  }

  // Body and head drawn with the far (decimated, same skin weights and UVs) geometry or the full one.
  setFar(far) {
    if (far === this.far) return;
    this.far = far;
    for (const l of this.lodMeshes) l.o.geometry = far ? l.far : l.near;
  }

  async setIdle(motionName) {
    const clip = await loadMotion(motionName);
    if (!clip) return;
    const act = this.mixer.clipAction(clip);
    if (this.idle && this.idle !== act) this.idle.stop();
    act.play(); act.setEffectiveWeight(1);
    act.time = Math.random() * clip.duration;
    this.idle = act;
  }

  // Blend weights from planar speed (m/s). Never resets actions mid-stride.
  updateLoco(speed, dt) {
    const s = this.rt.speeds;
    const walkV = 1.4, runV = 3.8, sprintV = 6.8;
    let wI = 0, wW = 0, wR = 0, wS = 0;
    if (speed < 0.05) wI = 1;
    else if (speed < walkV) { const f = speed / walkV; wI = 1 - f; wW = f; }
    else if (speed < runV) { const f = (speed - walkV) / (runV - walkV); wW = 1 - f; wR = f; }
    else { const f = Math.min(1, (speed - runV) / (sprintV - runV)); wR = 1 - f; wS = f; }
    const k = 1 - Math.exp(-12 * dt);
    const sw = this.speedW;
    sw.idle += (wI - sw.idle) * k; sw.walk += (wW - sw.walk) * k; sw.run += (wR - sw.run) * k; sw.sprint += (wS - sw.sprint) * k;
    const g = 1 - this.gestureW;
    if (this.idle) this.idle.setEffectiveWeight(sw.idle * g);
    const L = this.loco;
    const ts = (name, v) => Math.max(0.3, Math.max(speed, v * 0.6) / (s[name] || v));
    if (L.Walk_Loop) { L.Walk_Loop.setEffectiveWeight(sw.walk * g); L.Walk_Loop.timeScale = ts('Walk_Loop', walkV); }
    if (L.Jog_Fwd_Loop) { L.Jog_Fwd_Loop.setEffectiveWeight(sw.run * g); L.Jog_Fwd_Loop.timeScale = ts('Jog_Fwd_Loop', runV); }
    if (L.Sprint_Loop) { L.Sprint_Loop.setEffectiveWeight(sw.sprint * g); L.Sprint_Loop.timeScale = ts('Sprint_Loop', sprintV); }
    if (this.gesture) this.gesture.setEffectiveWeight(this.gestureW);
    this.mixer.update(dt);
  }

  async playGesture(name, on = true) {
    if (!on) { this.gestureTarget = 0; this.emoteT = 0; return; }
    const clip = await loadMotion(name);
    if (!clip) return;
    const act = this.mixer.clipAction(clip);
    if (this.gesture && this.gesture !== act) { this.gesture.setEffectiveWeight(0); act.time = 0; } // a new clip starts at its beginning
    act.play();
    this.gesture = act;
    this.gestureTarget = 1;
  }

  // Plays a gesture clip for `secs` seconds, then blends back to idle/walk.
  emote(name, secs) {
    this.emoteT = secs;
    return this.playGesture(name);
  }

  tickGesture(dt) {
    if (this.emoteT > 0 && (this.emoteT -= dt) <= 0) this.gestureTarget = 0;
    const t = this.gestureTarget || 0;
    this.gestureW += (t - this.gestureW) * (1 - Math.exp(-6 * dt));
  }

  headWorldY() { return this.bones.Bip01_Head.getWorldPosition(new THREE.Vector3()).y; }
  soleWorldY() {
    const l = this.bones.Bip01_L_Toe0.getWorldPosition(new THREE.Vector3()).y;
    const r = this.bones.Bip01_R_Toe0.getWorldPosition(new THREE.Vector3()).y;
    return Math.min(l, r) - this.rt.toeRest;
  }
}
