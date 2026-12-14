// Small math helpers shared across modules.
// Hash of an integer xz cell; the coarse street and terrain grids key their cells the same way.
export const cellHash = (ix, iz) => (ix * 73856093) ^ (iz * 19349663);
export function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
// Unit move vector toward (dx, dz) in the camera's frame: x = screen-right, y = forward.
export function camRelative(dx, dz, yaw) {
  const d = Math.hypot(dx, dz) || 1;
  const wx = dx / d, wz = dz / d, fx = Math.sin(yaw), fz = Math.cos(yaw);
  return { x: wx * -fz + wz * fx, y: wx * fx + wz * fz };
}
export function angDiff(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
export function seeded(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; };
}
// De-quantize a geometry (KHR_mesh_quantization / meshopt) so transforms don't clamp normalized ints.
import { BufferAttribute as BA } from 'three';
export function floatGeometry(src) {
  const g = src.index ? src.toNonIndexed() : src.clone();
  for (const name of ['position', 'normal']) {
    const a = g.attributes[name];
    if (!a) continue;
    const out = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) { out[i * 3] = a.getX(i); out[i * 3 + 1] = a.getY(i); out[i * 3 + 2] = a.getZ(i); }
    g.setAttribute(name, new BA(out, 3));
  }
  return g;
}

// Even-odd point-in-polygon test; fp is a list of [x, z] points (closed implicitly). RoadNet and the setbacks share it.
export function pointInPoly(x, z, fp) {
  let inside = false;
  for (let i = 0, j = fp.length - 1; i < fp.length; j = i++) {
    const xi = fp[i][0], zi = fp[i][1], xj = fp[j][0], zj = fp[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
