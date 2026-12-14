// Occlusion for the world-space mission/loot/objective markers (the floating gems over NPCs, loot, the
// HQ/escape rings and the courier/poach vans). Depth testing already covers an opaque facade, but
// relying on it alone is fragile: a marker grazing a wall corner, a marker over a screen-door faded
// prop, or a future marker drawn with depthWrite off can all read as "through the building". One
// building-only Rapier ray per visible marker makes the rule explicit and cheap (a handful of rays a
// frame, no per-frame scene raycast, no texture or draw call of its own).
import * as THREE from 'three';
import { phys } from '../core/physics.js';

const _p = new THREE.Vector3();
// Beyond this the marker is not worth ray-casting (and the objective HUD arrow owns wayfinding anyway).
const MAX_DIST = 220;

/**
 * Is a building wall between the camera and this marker?
 * @param {{buildingColliders?: Set<number>}} net RoadNet (city colliders are tagged on it at boot)
 * @param {{x: number, y: number, z: number}} camera
 * @param {THREE.Object3D} marker
 * @returns {boolean}
 */
export function markerOccluded(net, camera, marker) {
  const handles = net && net.buildingColliders;
  if (!handles || handles.size === 0 || !phys.world) return false;
  marker.getWorldPosition(_p);
  const dx = _p.x - camera.x, dy = _p.y - camera.y, dz = _p.z - camera.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 2 || dist > MAX_DIST) return false;
  const ray = phys.ray;
  ray.origin.x = camera.x; ray.origin.y = camera.y; ray.origin.z = camera.z;
  ray.dir.x = dx / dist; ray.dir.y = dy / dist; ray.dir.z = dz / dist;
  // Stop short of the marker: a marker pressed against the facade it belongs to must not occlude itself.
  const hit = phys.world.castRay(ray, dist - 0.4, true, undefined, undefined, undefined, undefined,
    (c) => handles.has(c.handle));
  return !!hit;
}

/**
 * Hide the marker (and its contrast hull) while its line of sight is blocked. The mission code keeps
 * owning `marker.visible`; this only suppresses the draw, so a step change still re-arms the marker.
 * @param {{buildingColliders?: Set<number>}} net
 * @param {{x: number, y: number, z: number}} camera
 * @param {THREE.Mesh} marker
 */
export function updateMarkerVisibility(net, camera, marker) {
  if (!marker) return;
  const vis = !markerOccluded(net, camera, marker);
  if (marker.material.visible !== vis) marker.material.visible = vis;
  const outline = marker.userData.outline;
  if (outline && outline.visible !== vis) outline.visible = vis;
}
