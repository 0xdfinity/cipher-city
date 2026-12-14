// Batched night lighting for the police sedan: red/blue roof lamps and the coloured pools they throw on the road.
// Fake lights only (additive, depth-tested geometry): no PointLight/SpotLight is added, and all cars share two
// draw calls. The pools lie flat on the road, so the car reads as a patrol unit from a distance and in the chase cam.
import * as THREE from 'three';
import { settings } from '../core/settings.js';
import { TOON, occluderFade } from '../core/toon.js';

const MAX_CARS = 4; // one traffic patrol at a time, plus a chaser or the test close-up
const UP = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _c = new THREE.Color();
let roof = null, pools = null;

/**
 * A flat disc with a soft radial falloff baked into vertex colour. MeshBasicMaterial + additive blending turns the
 * black rim into nothing, so no texture (and no alpha map) is needed. Geometry is in the XZ plane, unit radius.
 */
function poolGeometry() {
  const SEG = 24, RINGS = 3, P = [], C = [], I = [];
  P.push(0, 0, 0); C.push(1, 1, 1);
  for (let ring = 1; ring <= RINGS; ring++) {
    const r = ring / RINGS, fall = Math.pow(1 - r, 1.5);
    for (let k = 0; k < SEG; k++) {
      const a = (k / SEG) * Math.PI * 2;
      P.push(Math.cos(a) * r, 0, Math.sin(a) * r);
      C.push(fall, fall, fall);
    }
  }
  for (let k = 0; k < SEG; k++) I.push(0, 1 + ((k + 1) % SEG), 1 + k);
  for (let ring = 1; ring < RINGS; ring++) {
    const a0 = 1 + (ring - 1) * SEG, b0 = 1 + ring * SEG;
    for (let k = 0; k < SEG; k++) {
      const k1 = (k + 1) % SEG;
      I.push(a0 + k, a0 + k1, b0 + k, a0 + k1, b0 + k1, b0 + k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.setIndex(I);
  g.computeBoundingSphere();
  return g;
}

function makePools(scene) {
  // A 0.3 m lamp block on the roof, two per car, tinted per instance (red left, blue right).
  const lampGeo = new THREE.BoxGeometry(0.34, 0.14, 0.22);
  const lampMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  roof = new THREE.InstancedMesh(lampGeo, lampMat, MAX_CARS * 2);
  roof.name = 'policeRoofLamps';
  roof.frustumCulled = false;
  roof.castShadow = false; roof.receiveShadow = false;
  roof.count = 0; roof.visible = false;
  scene.add(roof);

  // Two ground pools per car (red and blue) from one instanced disc.
  const poolMat = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: true,
    toneMapped: false, side: THREE.DoubleSide,
    // a double-sided transparent material is otherwise drawn once per face (two calls); the pools are flat on the
    // road and only ever seen from above, so one pass is both enough and keeps the whole effect to two draws
    forceSinglePass: true,
  });
  pools = new THREE.InstancedMesh(poolGeometry(), poolMat, MAX_CARS * 2);
  pools.name = 'policeGroundPools';
  pools.frustumCulled = false;
  pools.castShadow = false; pools.receiveShadow = false;
  pools.count = 0; pools.visible = false;
  scene.add(pools);
}

/**
 * Sync the police lights for this frame.
 *
 * Args:
 *   scene: the game scene (the two pools are added on first use).
 *   vehicles: every vehicle; only kind === 'police' is lit.
 *   camera: the active camera; its occluder fade hides a patrol car's lights with the car.
 *   night: 0..1 night blend; the whole effect fades with it and is absent by day.
 *   time: seconds (TOON.uTime); drives the red/blue alternation.
 */
export function syncPoliceLights(scene, vehicles, camera, night, time) {
  if (!roof) makePools(scene);
  const show = night > 0.15;
  if (!show) {
    roof.count = 0; pools.count = 0; roof.visible = false; pools.visible = false;
    return;
  }
  roof.visible = true; pools.visible = true;

  // Red and blue alternate. Reduced motion: both lamps stay lit (a steady, slow read) instead of flashing.
  let r, b;
  if (settings.reducedMotion) {
    r = b = 0.6;
  } else {
    // one side flares while the other stays lit, so both colours always read as a police unit
    const s = Math.sin(time * 5.2);
    r = s > 0 ? 0.25 + 0.75 * s : 0.15;
    b = s < 0 ? 0.25 - 0.75 * s : 0.15;
  }
  const fade = Math.min(1, (night - 0.15) / 0.35);
  const R = 3.4 * r * fade, B = 3.4 * b * fade; // roof lamps: bright enough to bloom
  const PR = 1.6 * r * fade, PB = 1.6 * b * fade; // ground pools: painted light, not a lamp

  let n = 0, np = 0;
  for (const v of vehicles) {
    if (v.kind !== 'police' || !v.tpl || !v.group.visible) continue;
    if (n >= MAX_CARS * 2 || np >= MAX_CARS * 2) break;
    v.group.updateWorldMatrix(true, false);
    const p = v.group.position, q = v.group.quaternion;
    // The lamps and pools are their own materials, so they must read the occluder fade themselves (core/toon.js):
    // the car body dithers out between camera and player, and its lights have to go with it.
    const occ = 1 - occluderFade(_p.set(p.x, p.y + 1, p.z), camera.position, TOON.uFocus.value);
    if (occ <= 0.01) continue;
    const h = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
    // Roof lamps: follow the body's own tilt, sitting just above the roof. The model has no lamp role of its own on
    // the roof (its aKind 3/4 faces are the head and tail lamps), so the top of the body geometry is the mount.
    const geo = v.tpl.bodyGeo;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const roofY = geo.boundingBox.max.y + 0.015;
    const lampCols = [[-0.32, R * occ, 0.08 * fade * occ, 0.06 * fade * occ], [0.32, 0.1 * fade * occ, 0.32 * fade * occ, B * occ]];
    for (const [x, cr, cg, cb] of lampCols) {
      _p.set(x, roofY, 0.0).applyQuaternion(q).add(p);
      _m.compose(_p, q, _s.set(1, 1, 1));
      roof.setMatrixAt(n, _m);
      roof.setColorAt(n, _c.setRGB(cr, cg, cb));
      n++;
    }
    // Ground pools: flat on the road (yaw only, never the chassis's pitch/roll), one red left and one blue right.
    _q.setFromAxisAngle(UP, h);
    const y = p.y + 0.035;
    const poolCols = [[-1.15, PR * occ, PR * 0.06 * occ, PR * 0.04 * occ], [1.15, PB * 0.05 * occ, PB * 0.22 * occ, PB * occ]];
    for (const [x, cr, cg, cb] of poolCols) {
      _p.set(p.x + Math.cos(h) * x + Math.sin(h) * 0.35, y, p.z - Math.sin(h) * x + Math.cos(h) * 0.35);
      _m.compose(_p, _q, _s.set(3.0, 1, 4.2));
      pools.setMatrixAt(np, _m);
      pools.setColorAt(np, _c.setRGB(cr, cg, cb));
      np++;
    }
  }
  roof.count = n; pools.count = np;
  roof.visible = n > 0; pools.visible = np > 0; // no police car on screen, no draw at all
  roof.instanceMatrix.needsUpdate = true;
  pools.instanceMatrix.needsUpdate = true;
  // instanceColor exists only after the first setColorAt; a night with no police car never creates it
  if (roof.instanceColor) roof.instanceColor.needsUpdate = true;
  if (pools.instanceColor) pools.instanceColor.needsUpdate = true;
}
