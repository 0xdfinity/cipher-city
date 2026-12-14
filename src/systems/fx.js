// Pooled particle bursts (sparks, GPU pop, cash confetti, tyre smoke, vent steam) + night lamp halos.
import * as THREE from 'three';
import { loadTex } from '../core/assets.js';
import { TOON } from '../core/toon.js';

const N = 400;
export class FX {
  constructor(scene) {
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(N * 3); this.col = new Float32Array(N * 3); this.size = new Float32Array(N);
    this.vel = new Float32Array(N * 3); this.life = new Float32Array(N); this.max = new Float32Array(N); this.grav = new Float32Array(N);
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1));
    const tex = loadTex('kenney-media/particle-pack/circle_05.png');
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTex: { value: tex }, uScale: { value: 600 } },
      vertexShader: 'attribute float size; attribute vec3 color; varying vec3 vC; void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = size * 600.0 / -mv.z; gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'uniform sampler2D uTex; varying vec3 vC; void main(){ float a = texture2D(uTex, gl_PointCoord).r; if (a < 0.05) discard; gl_FragColor = vec4(vC * a, a); }',
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
    this.i = 0;
  }
  emit(p, n, { color = [3, 2, 1], speed = 6, up = 3, life = 0.5, size = 0.12, gravity = 12, spread = 1 } = {}) {
    for (let k = 0; k < n; k++) {
      const i = this.i = (this.i + 1) % N;
      this.pos[i * 3] = p.x; this.pos[i * 3 + 1] = p.y; this.pos[i * 3 + 2] = p.z;
      const a = Math.random() * Math.PI * 2, r = Math.random() * spread;
      this.vel[i * 3] = Math.cos(a) * speed * r; this.vel[i * 3 + 1] = up * (0.5 + Math.random()); this.vel[i * 3 + 2] = Math.sin(a) * speed * r;
      const c = typeof color === 'function' ? color() : color;
      this.col[i * 3] = c[0]; this.col[i * 3 + 1] = c[1]; this.col[i * 3 + 2] = c[2];
      this.life[i] = life * (0.6 + Math.random() * 0.6); this.max[i] = this.life[i]; this.size[i] = size; this.grav[i] = gravity;
    }
  }
  sparks(p, n = 24) { this.emit(p, n, { color: () => [4, 2.2 + Math.random(), 0.6], speed: 7, up: 4, life: 0.45, size: 0.09 }); }
  gpuPop(p) {
    this.emit(p, 40, { color: () => (Math.random() < 0.5 ? [0.8, 3.2, 3.6] : [2.2, 1.4, 3.6]), speed: 3.5, up: 3, life: 0.7, size: 0.13, gravity: 4 });
  }
  cash(p) { this.emit(p, 50, { color: () => [1.6, 2.8, 0.6], speed: 3, up: 6, life: 1.2, size: 0.14, gravity: 7 }); }
  smoke(p) { this.emit(p, 2, { color: [0.5, 0.48, 0.55], speed: 0.6, up: 1, life: 0.9, size: 0.7, gravity: -0.5, spread: 1 }); }
  update(dt) {
    for (let i = 0; i < N; i++) {
      if (this.life[i] <= 0) { if (this.size[i] > 0) this.size[i] = 0; continue; }
      this.life[i] -= dt;
      this.vel[i * 3 + 1] -= this.grav[i] * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const f = Math.max(0, this.life[i] / this.max[i]);
      if (this.life[i] <= 0) this.size[i] = 0; // colour kept; fade via size
      if (this.life[i] > 0) this.size[i] *= 1 - dt * 0.2 * (1 - f);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true; g.attributes.size.needsUpdate = true; g.attributes.color.needsUpdate = true;
  }
}

// Night: soft sodium halos at lamp heads, instanced billboards (one draw call), visible only at night.
export function lampHalos(scene, lamps) {
  const geo = new THREE.PlaneGeometry(1, 1);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uNight: TOON.uNight, uCol: { value: new THREE.Color(0xFFB04A) } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; vec4 c = modelViewMatrix * instanceMatrix * vec4(0.0,0.0,0.0,1.0); float s = 3.2; c.xy += position.xy * s; gl_Position = projectionMatrix * c; }`,
    fragmentShader: `uniform float uNight; uniform vec3 uCol; varying vec2 vUv; void main(){ float d = length(vUv - 0.5) * 2.0; float a = smoothstep(1.0, 0.0, d); a = a * a * uNight; if (a < 0.01) discard; gl_FragColor = vec4(uCol * a * 1.3, a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const im = new THREE.InstancedMesh(geo, mat, 300);
  im.frustumCulled = false;
  scene.add(im);
  const m = new THREE.Matrix4();
  return {
    im,
    update(center) {
      let n = 0;
      if (TOON.uNight.value < 0.02) { im.count = 0; return; }
      for (const l of lamps) {
        if (n >= 300) break;
        if (Math.abs(l.x - center.x) > 170 || Math.abs(l.z - center.z) > 170) continue;
        const hx = l.x - Math.sin(l.yaw) * 1.45, hz = l.z - Math.cos(l.yaw) * 1.45;
        m.makeTranslation(hx, l.y + 5.85, hz);
        im.setMatrixAt(n++, m);
      }
      im.count = n;
      im.instanceMatrix.needsUpdate = true;
    },
  };
}
