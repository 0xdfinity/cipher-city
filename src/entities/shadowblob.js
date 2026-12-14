// Soft contact-shadow blob parented under every founder, pedestrian and vehicle.
import * as THREE from 'three';

let tex = null;
function blobTex() {
  if (tex) return tex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 31);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.55, 'rgba(255,255,255,0.65)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  tex = new THREE.CanvasTexture(c);
  return tex;
}
let mat = null;
function blobMaterial() {
  if (!mat) mat = new THREE.MeshBasicMaterial({ color: 0x2A2638, alphaMap: blobTex(), transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  return mat;
}
const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
// All contact shadows share one InstancedMesh: each owner gets a lightweight anchor Object3D,
// and syncContactShadows() copies visible anchors' world matrices into the instance buffer each frame.
const anchors = new Set();
let pool = null;
export function makeContactShadow(w, l) {
  const a = new THREE.Object3D();
  a.scale.set(w, 1, l);
  a.position.y = 0.03;
  a.userData.contactShadow = true;
  anchors.add(a);
  return a;
}
export function releaseContactShadow(a) { anchors.delete(a); }
function shown(o) { let p = o; for (; p.parent; p = p.parent) if (!p.visible) return false; return !!p.isScene; }
const POOL = 256;
export function syncContactShadows(scene, center, radius = 120) {
  if (!pool) {
    pool = new THREE.InstancedMesh(geo, blobMaterial(), POOL);
    pool.frustumCulled = false; pool.renderOrder = 1; pool.userData.contactShadow = true;
    scene.add(pool);
  }
  let n = 0;
  for (const a of anchors) {
    if (n >= POOL) break;
    if (!shown(a)) continue;
    a.updateWorldMatrix(true, false);
    const e = a.matrixWorld.elements;
    if (Math.abs(e[12] - center.x) > radius || Math.abs(e[14] - center.z) > radius) continue;
    pool.setMatrixAt(n++, a.matrixWorld);
  }
  pool.count = n;
  pool.instanceMatrix.needsUpdate = true;
}
