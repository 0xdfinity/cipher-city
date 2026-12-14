// The 2nd Street cable car: an International Orange landmark that clangs up and down the hero street.
// Kinematic Rapier body on a lane path (cars bump off it), waits for traffic ahead, loops out of sight.
// Body: Rail Island Factory's San Francisco cable car (CC0, public/assets/gt-gpu/vehicles-external/sf-cable-car,
// NOTICE.md), baked once to vertex colours (no textures) in place of the old stacked-box car.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { toonMat } from '../core/toon.js';
import { loadGLTF } from '../core/assets.js';
import { floatGeometry } from '../utils/math.js';
import { PAL } from '../core/config.js';
import { makeContactShadow } from '../entities/shadowblob.js';

// Role colours by source material name; every other material keeps its authored colour (cream panels, gold and
// brass trim, wood ends, dark bogies). The Powell livery's maroon body becomes the game's International Orange.
const ROLE = { ccBody: PAL.intlOrange, glass: 0x2A3346, black: 0x24232C };

/**
 * Bake the cable car GLB into one vertex-coloured geometry: car forward on +z, wheels on y = 0, centred on its
 * footprint. Collision proxies (none in this file today) would be skipped by name. Also measures its collision
 * boxes from the baked vertices (see collisionBoxes).
 * @returns {Promise<{geo: THREE.BufferGeometry, size: THREE.Vector3, lamp: THREE.Vector3, boxes: THREE.Box3[]}>}
 */
async function bakeGeo() {
  const gltf = await loadGLTF('vehicles-external/sf-cable-car/sf-cable-car.glb');
  gltf.scene.updateMatrixWorld(true);
  const parts = [], lamp = new THREE.Vector3(), shell = []; // shell: [first vertex, count] of the body-shell parts
  gltf.scene.traverse((o) => {
    if (!o.isMesh || /collision|collider/i.test(o.name)) return;
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    const g = floatGeometry(o.geometry).applyMatrix4(o.matrixWorld);
    const ng = g.index ? g.toNonIndexed() : g;
    if (!ng.attributes.normal) ng.computeVertexNormals();
    const c = ROLE[m.name] !== undefined ? new THREE.Color(ROLE[m.name]) : m.color.clone();
    const n = ng.attributes.position.count, C = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { C[i * 3] = c.r; C[i * 3 + 1] = c.g; C[i * 3 + 2] = c.b; }
    ng.setAttribute('color', new THREE.BufferAttribute(C, 3));
    for (const k of Object.keys(ng.attributes)) if (!['position', 'normal', 'color'].includes(k)) ng.deleteAttribute(k);
    if (m.name === 'lampHead') { ng.computeBoundingBox(); ng.boundingBox.getCenter(lamp); }
    if (m.name === 'ccBody') shell.push([parts.reduce((t, q) => t + q.attributes.position.count, 0), n]);
    parts.push(ng);
  });
  // the source runs along +x (headlamp at +x); the game's car runs along +z
  const geo = mergeGeometries(parts, false).rotateY(-Math.PI / 2);
  lamp.set(-lamp.z, lamp.y, lamp.x);
  geo.computeBoundingBox();
  const b = geo.boundingBox, cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
  geo.translate(-cx, -b.min.y, -cz); lamp.x -= cx; lamp.y -= b.min.y; lamp.z -= cz;
  geo.computeBoundingBox(); geo.computeBoundingSphere();
  return { geo, size: geo.boundingBox.getSize(new THREE.Vector3()), lamp, boxes: collisionBoxes(geo, shell) };
}

/**
 * The car's collision volume, measured from its own vertices: the painted body shell (source material ccBody) sets
 * the body's half-width; everything outboard of it is the running boards (ccStep and their dark edge strip), and
 * the top of those sets where the wide part ends. Below that line: one box out to the boards; above it: one box out
 * to the widest thing still on the car (roof, poles, body). Each box is the vertices' own bounding box, nothing
 * hand-sized; with no outboard parts it is just the whole car's box.
 * @param {THREE.BufferGeometry} geo baked, centred geometry (car on +z, wheels on y = 0)
 * @param {number[][]} shell [first vertex, count] ranges of the body-shell parts in geo
 * @returns {THREE.Box3[]}
 */
function collisionBoxes(geo, shell) {
  const P = geo.attributes.position, n = P.count;
  let bodyX = 0;
  for (const [a, c] of shell) for (let i = a; i < a + c; i++) bodyX = Math.max(bodyX, Math.abs(P.getX(i)));
  let boardTop = -Infinity;
  if (bodyX > 0) for (let i = 0; i < n; i++) if (Math.abs(P.getX(i)) > bodyX + 1e-3) boardTop = Math.max(boardTop, P.getY(i));
  if (!isFinite(boardTop)) return [geo.boundingBox.clone()];
  const low = new THREE.Box3(), high = new THREE.Box3(), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) { v.fromBufferAttribute(P, i); (v.y <= boardTop ? low : high).expandByPoint(v); }
  // stack them: the upper box starts where the lower one ends, so there is no seam to catch on
  high.min.y = low.max.y;
  return [low, high].filter((b) => !b.isEmpty());
}

/**
 * Build the cable-car mesh (baked vertex colours, lamp, contact shadow) and add it to the scene.
 * Geometry only: the kinematic body, path and driving live in systems/tram.js.
 * @param {THREE.Scene} scene
 * @returns {Promise<{group: THREE.Group, mesh: THREE.Mesh, lamp: THREE.Mesh, baked: Object}>}
 */
export async function buildCableCarModel(scene) {
  const group = new THREE.Group();
  const baked = await bakeGeo();
  // double-sided: the source's open ends, window frames and dash panels are single sheets seen from both sides
  const mesh = new THREE.Mesh(baked.geo, toonMat({ vertexColors: true, side: THREE.DoubleSide }, { key: 'cablecar', rim: true }));
  mesh.castShadow = true; mesh.receiveShadow = true;
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xFFE6B0).multiplyScalar(2.5) }));
  lamp.position.copy(baked.lamp).add(new THREE.Vector3(0, 0, 0.12)); // just proud of the source's headlamp lens
  group.add(mesh, lamp, makeContactShadow(baked.size.x, baked.size.z + 0.6));
  scene.add(group);
  return { group, mesh, lamp, baked };
}
