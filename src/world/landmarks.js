// Far-layer landmarks in International Orange: the Golden Gait-style suspension bridge out over the Bay
// and the Sutra signal tower on the hill. Haze is pre-mixed so they read through distance fog.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { toonMat, TOON } from '../core/toon.js';
import { PAL } from '../core/config.js';
import { groundY } from '../core/physics.js';

function hazeMat(color, haze = 0.25, key = 'landmark') {
  const c = new THREE.Color(color).lerp(new THREE.Color(PAL.fog), haze);
  const m = toonMat({ color: c, fog: false }, { key });
  return m;
}

export function buildLandmarks(scene) {
  const out = new THREE.Group();
  // --- Bridge: starts at the freeway's east end and runs ENE across the Bay ---
  const o = new THREE.Vector3(662, 30, 92), dir = new THREE.Vector3(0.79, 0, -0.61).normalize();
  const side = new THREE.Vector3(-dir.z, 0, dir.x);
  const L = 1500, deckY = 34;
  const parts = [];
  const put = (geo, along, lat, y, rotY = 0) => {
    const g = geo.clone();
    g.rotateY(Math.atan2(dir.x, dir.z) + rotY);
    const p = o.clone().addScaledVector(dir, along).addScaledVector(side, lat);
    g.translate(p.x, y, p.z);
    parts.push(g);
  };
  put(new THREE.BoxGeometry(24, 2.4, L), L / 2, 0, deckY);
  put(new THREE.BoxGeometry(25, 0.8, L), L / 2, 0, deckY - 2);
  const towers = [380, 980];
  const towerH = 150, waterFooting = -8;
  for (const t of towers) {
    // Continue the legs below the Bay surface: stopping both legs and their caisson at y=0 makes
    // the whole tower read as a model hovering over the water rather than a founded structure.
    const legH = towerH - waterFooting;
    for (const s of [-11, 11]) put(new THREE.BoxGeometry(4, legH, 5), t, s, waterFooting + legH / 2);
    for (const y of [deckY + 18, 80, 118, towerH - 4]) put(new THREE.BoxGeometry(26, 4, 3.5), t, 0, y);
    put(new THREE.BoxGeometry(30, 10, 30), t, 0, -2); // submerged caisson, with 3 m still above the water
  }
  // main cables: catenary between anchors and tower tops, suspenders down to the deck
  const anchor = [[0, deckY + 4], [towers[0], towerH], [towers[1], towerH], [L, deckY + 4]];
  for (const s of [-11, 11]) {
    for (let k = 0; k < 3; k++) {
      const [a0, y0] = anchor[k], [a1, y1] = anchor[k + 1];
      const pts = [];
      const sag = k === 1 ? 95 : 45;
      for (let i = 0; i <= 24; i++) {
        const f = i / 24; const along = a0 + (a1 - a0) * f;
        const y = y0 + (y1 - y0) * f - sag * 4 * f * (1 - f) * (k === 1 ? 1 : 0.6);
        pts.push(o.clone().addScaledVector(dir, along).addScaledVector(side, s).setY(y));
        if (i > 0 && i < 24 && i % 2 === 0) {
          const h = y - deckY;
          if (h > 2) { const g = new THREE.BoxGeometry(0.35, h, 0.35); const p = pts[pts.length - 1]; g.translate(p.x, deckY + h / 2, p.z); parts.push(g); }
        }
      }
      parts.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.9, 5, false));
    }
  }
  const bridgeGeo = mergeGeometries(parts.map((g) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (!['position', 'normal'].includes(k)) n.deleteAttribute(k); return n; }), false);
  const bridge = new THREE.Mesh(bridgeGeo, hazeMat(PAL.intlOrange, 0.18, 'bridge'));
  bridge.castShadow = false; bridge.receiveShadow = true;
  out.add(bridge);

  // --- Sutra Tower: three-legged signal mast on the western hill ---
  const tx = -700, tz = -760;
  const base = (groundY(tx, tz, 400) ?? 40) - 2;
  const tp = [];
  const H = 250;
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2;
    const leg = new THREE.CylinderGeometry(1.0, 2.2, H, 6);
    leg.translate(Math.cos(a) * 9, base + H / 2, Math.sin(a) * 9);
    tp.push(leg);
  }
  for (const [y, w] of [[0.35, 26], [0.62, 32], [0.8, 22]]) { const g = new THREE.BoxGeometry(w, 3, w); g.translate(0, base + H * y, 0); tp.push(g); }
  for (let i = 0; i < 9; i++) { const g = new THREE.CylinderGeometry(9.5, 9.5, 1.2, 3); g.translate(0, base + 18 + i * 26, 0); tp.push(g); }
  const mast = new THREE.CylinderGeometry(0.6, 1.2, 60, 6); mast.translate(0, base + H + 30, 0); tp.push(mast);
  const towerGeo = mergeGeometries(tp.map((g) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }), false);
  const tower = new THREE.Mesh(towerGeo, hazeMat(PAL.intlOrange, 0.3, 'tower'));
  tower.position.set(tx, 0, tz);
  out.add(tower);
  // aviation lights (night)
  const lightMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xFF5A5F).multiplyScalar(4), fog: false });
  const lights = [];
  for (const y of [H * 0.62, H, H + 58]) { const m = new THREE.Mesh(new THREE.SphereGeometry(1.6, 8, 6), lightMat); m.position.set(tx, base + y, tz); out.add(m); lights.push(m); }
  for (const t of towers) { const p = o.clone().addScaledVector(dir, t); for (const s of [-11, 11]) { const m = new THREE.Mesh(new THREE.SphereGeometry(1.4, 8, 6), lightMat); m.position.set(p.x + side.x * s, towerH + 2, p.z + side.z * s); out.add(m); lights.push(m); } }
  out.userData.update = (t) => { const on = Math.sin(t * 3) > 0.2; for (const l of lights) l.visible = on && TOON.uNight.value > 0.3; };
  scene.add(out);
  return out;
}
