// Invisible static walls: inset ~6 m inside the terrain edges and along the y <= 0.15 m Bay shoreline,
// with a localized coral barrier glow on contact.
import * as THREE from 'three';
import { phys, groundY, G, groups, ALL } from '../core/physics.js';

const CELL = 10;
export function buildBounds(scene, box) {
  const R = phys.R;
  const x0 = box.min.x + 6, x1 = box.max.x - 6, z0 = box.min.z + 6, z1 = box.max.z - 6;
  const walls = [];
  const add = (cx, cy, cz, hx, hy, hz) => {
    phys.world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setCollisionGroups(groups(G.BOUNDARY, ALL)));
    walls.push({ x: cx, z: cz, hx, hz });
  };
  // outer edges
  const H = 60;
  add((x0 + x1) / 2, 20, z0 - 1, (x1 - x0) / 2 + 2, H, 1);
  add((x0 + x1) / 2, 20, z1 + 1, (x1 - x0) / 2 + 2, H, 1);
  add(x0 - 1, 20, (z0 + z1) / 2, 1, H, (z1 - z0) / 2 + 2);
  add(x1 + 1, 20, (z0 + z1) / 2, 1, H, (z1 - z0) / 2 + 2);
  // shoreline: water cells (ground <= 0.15) adjacent to land get a wall block
  const nx = Math.ceil((x1 - x0) / CELL), nz = Math.ceil((z1 - z0) / CELL);
  const h = new Float32Array(nx * nz);
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    const y = groundY(x0 + (i + 0.5) * CELL, z0 + (j + 0.5) * CELL, 300, 400);
    h[i * nz + j] = y === null ? -99 : y;
  }
  const wet = (i, j) => i < 0 || j < 0 || i >= nx || j >= nz ? false : h[i * nz + j] <= 0.15;
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    if (!wet(i, j)) continue;
    if (!wet(i - 1, j) || !wet(i + 1, j) || !wet(i, j - 1) || !wet(i, j + 1))
      add(x0 + (i + 0.5) * CELL, 6, z0 + (j + 0.5) * CELL, CELL / 2, 14, CELL / 2);
  }
  // glow: a pool of coral planes that flash where contact happens
  const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xFF5A5F).multiplyScalar(2.2), transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(8, 3.5), glowMat);
  glow.visible = false;
  scene.add(glow);
  let t = 0;
  return {
    // call each frame with the player position; returns true on contact
    check(p, dt) {
      let hit = null, best = 2.2;
      for (const w of walls) {
        const dx = Math.max(Math.abs(p.x - w.x) - w.hx, 0), dz = Math.max(Math.abs(p.z - w.z) - w.hz, 0);
        const d = Math.hypot(dx, dz);
        if (d < best) { best = d; hit = w; }
      }
      if (hit) {
        // face plane toward the player at the wall surface
        const cx = Math.max(hit.x - hit.hx, Math.min(p.x, hit.x + hit.hx)), cz = Math.max(hit.z - hit.hz, Math.min(p.z, hit.z + hit.hz));
        glow.position.set(cx, p.y + 1.5, cz);
        glow.lookAt(p.x, p.y + 1.5, p.z);
        glow.visible = true; t = 0.6;
      }
      if (t > 0) { t -= dt; glowMat.opacity = Math.max(0, t / 0.6) * 0.7; if (t <= 0) glow.visible = false; }
      return !!hit;
    },
  };
}
