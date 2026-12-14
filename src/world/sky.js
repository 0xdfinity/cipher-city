// Golden-hour sky dome, sun + hemisphere light, haze fog; night mode with indigo sky and fog.
//
// The dome is a single full-sphere shader (one draw call) that renders every sky element: the
// gradient, the day sun disc + Mie glare, a moon disc aligned with the night key light, a
// procedural cloud layer and stars. No sky textures are used. The dome is camera-centred and
// drawn first at the far plane so it can never clip when the camera pulls back; scene geometry
// always draws over it (the dome writes no depth), so clouds never cover the city.
import * as THREE from 'three';
import { PAL } from '../core/config.js';
import { TOON } from '../core/toon.js';
import { settings } from '../core/settings.js';
// Fog range and haze colours live with the distant horizon band so the two always agree.
import { FOG, HAZE } from './horizon.js';

const c = (h) => new THREE.Color(h);

/**
 * Direction the night key light (moon) comes from. The sky shader uses the same vector for the
 * moon disc, so the lit world and the visible moon always agree.
 */
export const NIGHT_DIR = new THREE.Vector3(0.3, 0.8, 0.4).normalize();

/**
 * Build the sky dome and its lights.
 * @param {THREE.Scene} scene
 * @param {THREE.WebGLRenderer} [renderer] Kept in step with the fog colour so the clear colour
 *   can never show a seam at the horizon if the dome is ever missing for a frame.
 */
export function createSky(scene, renderer) {
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      uTop: { value: c(PAL.skyDusk) }, uMid: { value: c(PAL.skyRose) }, uLow: { value: c(PAL.skyPeach) },
      uHaze: { value: c(PAL.fog) }, uSunDir: { value: new THREE.Vector3(-0.8, 0.5, 0.2).normalize() },
      uSunCol: { value: c(0xFFD7A0) }, uNight: TOON.uNight, uTime: TOON.uTime,
      uMoonDir: { value: NIGHT_DIR.clone() }, uMoonCol: { value: c(0xE6ECFF) },
      uCloudTime: { value: 0 },
    },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }',
    fragmentShader: /* glsl */ `
      uniform vec3 uTop, uMid, uLow, uHaze, uSunDir, uSunCol, uMoonDir, uMoonCol;
      uniform float uNight, uTime, uCloudTime;
      varying vec3 vDir;

      float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
      float vnoise(vec2 p){
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
                   mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
      }
      // Two octaves is enough for soft bands and keeps the full-screen dome cheap.
      float cloudNoise(vec2 p){ return vnoise(p) * 0.68 + vnoise(p * 2.03 + 5.7) * 0.32; }

      void main(){
        vec3 d = normalize(vDir);
        float y = d.y;
        float day = 1.0 - uNight;

        // Gradient, fading into the shared haze colour at the horizon. Below the horizon there is
        // no separate band: it is the same uHaze as the far fog, so the seam cannot differ in hue.
        vec3 col = mix(uLow, uMid, smoothstep(0.0, 0.18, y));
        col = mix(col, uTop, smoothstep(0.16, 0.55, y));
        col = mix(uHaze, col, smoothstep(-0.02, 0.07, y));

        // Sun: a warm disc plus a Mie-ish forward-scatter halo, both on the real light direction.
        vec3 sdir = normalize(uSunDir);
        float sd = max(dot(d, sdir), 0.0);
        float halo = pow(sd, 6.0) * 0.16 + pow(sd, 40.0) * 0.30 + pow(sd, 240.0) * 0.55;
        col += uSunCol * halo * day;
        float sunDisc = smoothstep(0.99945, 0.99975, sd);
        vec3 sunDiscCol = mix(vec3(1.0, 0.86, 0.62), uSunCol * 1.45, 0.45);
        col = mix(col, sunDiscCol, sunDisc * day);

        // Moon: disc + soft halo, aligned with the night directional light (same NIGHT_DIR).
        vec3 mdir = normalize(uMoonDir);
        float md = max(dot(d, mdir), 0.0);
        float moonMask = smoothstep(0.15, 0.55, uNight);
        float moonHalo = pow(md, 60.0) * 0.10 + pow(md, 300.0) * 0.22;
        col += uMoonCol * moonHalo * moonMask;
        float moonDisc = smoothstep(0.99955, 0.99980, md);
        vec3 moonDiscCol = mix(vec3(0.66, 0.72, 0.92), vec3(0.94, 0.96, 1.0), smoothstep(0.99955, 0.9999, md));
        col = mix(col, moonDiscCol, moonDisc * moonMask);

        // Clouds: one procedural layer of soft bands, projected onto the dome. They sit above the
        // horizon and drift very slowly; reduced motion freezes uCloudTime.
        float cy = max(y, 0.0);
        if (cy > 0.045) {
          vec2 cuv = d.xz / (cy + 0.22) * 1.1;
          cuv += vec2(uCloudTime * 0.004, uCloudTime * 0.0016);
          float n = cloudNoise(cuv * 1.7);
          float band = smoothstep(0.055, 0.15, cy) * (1.0 - smoothstep(0.32, 0.66, cy));
          float cover = smoothstep(0.57, 0.74, n) * band;
          // A sparse, higher wisp layer breaks up the main band's silhouette.
          float n2 = cloudNoise(cuv * 3.1 + 7.3);
          cover += smoothstep(0.63, 0.82, n2) * smoothstep(0.20, 0.38, cy) * (1.0 - smoothstep(0.5, 0.8, cy)) * 0.45;
          cover = clamp(cover, 0.0, 1.0);
          vec3 cloudCol = mix(vec3(1.0, 0.88, 0.84), vec3(0.24, 0.26, 0.42), uNight);
          cloudCol = mix(cloudCol, uSunCol * 1.25, pow(sd, 3.0) * day * 0.45);
          cloudCol += uMoonCol * pow(md, 8.0) * moonMask * 0.18;
          col = mix(col, cloudCol, cover * 0.5);
        }

        // Stars: fixed angular cells (no time term, so they neither twinkle nor crawl), absent in
        // the lowest 5 deg and fully faded in by ~17 deg so the horizon line stays clean.
        if (uNight > 0.01 && y > 0.02) {
          vec2 sph = vec2(atan(d.z, d.x), asin(clamp(y, -1.0, 1.0)));
          vec2 sg = sph * vec2(70.0, 90.0);
          vec2 cell = floor(sg);
          vec2 f = fract(sg);
          vec2 off = vec2(hash12(cell + 4.1), hash12(cell + 8.7));
          float present = step(0.986, hash12(cell + 11.3));
          float star = present * smoothstep(0.13, 0.02, length(f - off));
          star *= smoothstep(0.07, 0.30, y) * uNight;
          float bright = 0.55 + 0.45 * hash12(cell + 2.0);
          col += vec3(0.94, 0.96, 1.0) * star * bright * 0.9;
        }

        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(2000, 32, 16), skyMat);
  dome.frustumCulled = false;
  dome.renderOrder = -1000; // first opaque draw; the far-plane sky behind everything
  scene.add(dome);

  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.castShadow = true;
  // The sun sits 30 deg above the horizon, so its ortho box's ground footprint stretches along
  // the sun azimuth (~S / sin(elev)) but is only S across it: a box centred on the player ran
  // out of shadow as close as 55 m in the worst heading, which showed as a hard pop line while
  // driving across the light. Size 72 pushes that worst edge to ~73 m, and the 34 m look-ahead
  // (see update) moves the coverage down the view, so 100 m+ is shadowed ahead of the player in
  // every heading (fog starts at 100 m). 3072 keeps the texel density slightly better than the
  // old box (0.047 m vs 0.054 m) rather than stretching a 2048 map over the bigger area.
  const SHADOW = { size: 72, mapSize: 3072, lookahead: 34, distance: 200 };
  sun.shadow.mapSize.set(SHADOW.mapSize, SHADOW.mapSize);
  Object.assign(sun.shadow.camera, {
    left: -SHADOW.size, right: SHADOW.size, top: SHADOW.size, bottom: -SHADOW.size, near: 1, far: 600,
  });
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);
  const hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1);
  scene.add(hemi);
  scene.fog = new THREE.Fog(HAZE.day, FOG.dayNear, FOG.dayFar);

  // Sun 30 deg above horizon, from the west-south-west.
  const elev = (30 * Math.PI) / 180, azim = (-160 * Math.PI) / 180;
  const sunDir = new THREE.Vector3(Math.cos(elev) * Math.cos(azim), Math.sin(elev), Math.cos(elev) * Math.sin(azim)).normalize();
  const state = { night: 0, target: 0 };

  function apply(n) {
    TOON.uNight.value = n;
    const day = {
      sun: c(0xffffff).lerp(c(PAL.sun), 0.5).multiplyScalar(0.85), skyAmb: c(0x8A82C0), gndAmb: c(0x8C6F7E), ambI: 0.85 * Math.PI,
      fog: c(HAZE.day), near: FOG.dayNear, far: FOG.dayFar,
    };
    // Night reads cool: a blue-violet moon key plus a cooler hemisphere so shadowed surfaces
    // pick up blue rather than the daytime violet. Day values above are untouched.
    const night = {
      sun: c(0x9DB4F0).multiplyScalar(0.26), skyAmb: c(0x3F4E8C), gndAmb: c(0x1E2236), ambI: 0.9 * Math.PI,
      fog: c(HAZE.night), near: FOG.nightNear, far: FOG.nightFar,
    };
    const L = (a, b) => a.clone().lerp(b, n);
    sun.color.copy(L(day.sun, night.sun)); sun.intensity = Math.PI;
    TOON.uToonSun.value.copy(sun.color).multiplyScalar(Math.PI);
    hemi.color.copy(L(day.skyAmb, night.skyAmb)); hemi.groundColor.copy(L(day.gndAmb, night.gndAmb));
    hemi.intensity = day.ambI + (night.ambI - day.ambI) * n;
    scene.fog.color.copy(L(day.fog, night.fog));
    scene.fog.near = day.near + (night.near - day.near) * n; scene.fog.far = day.far + (night.far - day.far) * n;
    // The RenderPass clears to this colour before the dome draws; keeping it on the exact fog
    // colour means the horizon stays seamless through the whole day->night lerp, even on a frame
    // where the dome is absent (resize, context restore).
    renderer?.setClearColor(scene.fog.color, 1);
    const u = skyMat.uniforms;
    u.uTop.value.copy(L(c(PAL.skyDusk), c(PAL.nightSky)));
    u.uMid.value.copy(L(c(PAL.skyRose), c(0x2B2850)));
    u.uLow.value.copy(L(c(PAL.skyPeach), c(0x4A4466)));
    u.uHaze.value.copy(L(c(HAZE.day), c(HAZE.night)));
    TOON.uToonRim.value = n * 0.45;
    TOON.uToonRimCol.value.copy(L(c(0xFFD0A0), c(0x9FB4FF)));
  }
  apply(0);

  return {
    sunDir, nightDir: NIGHT_DIR, state,
    toggleNight() { state.target = state.target > 0.5 ? 0 : 1; },
    update(dt, focus, camera) {
      if (state.night !== state.target) {
        state.night += Math.sign(state.target - state.night) * Math.min(Math.abs(state.target - state.night), dt * 1.5);
        apply(state.night);
      }
      // Camera-centred, not player-centred: with the sky drawn at the far plane the sphere only
      // needs to contain the camera, and when the chase/intro camera pulls back from the player a
      // player-centred sphere can be left behind (near-plane clipping or a hole where it culls).
      dome.position.copy(camera ? camera.position : focus);
      // Cloud drift is decorative: honour reduced motion by freezing it.
      if (!settings.reducedMotion) skyMat.uniforms.uCloudTime.value += dt;
      const lightDir = state.night > 0.5 ? NIGHT_DIR : sunDir;
      // Aim the box along the camera's ground-plane forward, so the shadowed region surrounds the
      // player and reaches up the street the player is facing. When the view is straight down or
      // up there is no horizontal forward: fall back to the player-centred box.
      let ax = 0, az = 0;
      if (camera) {
        const e = camera.matrixWorld.elements;
        ax = -e[8]; az = -e[10]; // camera world -Z
        const len = Math.hypot(ax, az);
        if (len > 1e-4) { ax = (ax / len) * SHADOW.lookahead; az = (az / len) * SHADOW.lookahead; } else ax = az = 0;
      }
      let cx = focus.x + ax, cy = focus.y, cz = focus.z + az;
      // Snap the box centre to whole shadow texels in the light camera's plane (three's lookAt:
      // right = up x lightDir, up = lightDir x right). Without this the box slides continuously
      // with the player and every shadow edge shimmers while driving; snapping moves it only in
      // whole texels, which is invisible.
      const rx = lightDir.z, rz = -lightDir.x; // cross((0,1,0), lightDir) on the ground plane
      const rl = Math.hypot(rx, rz) || 1, nx = rx / rl, nz = rz / rl;
      const ux = lightDir.y * nz, uy = lightDir.z * nx - lightDir.x * nz, uz = -lightDir.y * nx;
      const texel = (2 * SHADOW.size) / SHADOW.mapSize;
      const u = cx * nx + cz * nz, v = cx * ux + cy * uy + cz * uz;
      const du = Math.round(u / texel) * texel - u, dv = Math.round(v / texel) * texel - v;
      cx += nx * du + ux * dv; cy += uy * dv; cz += nz * du + uz * dv;
      sun.position.set(cx + lightDir.x * SHADOW.distance, cy + lightDir.y * SHADOW.distance, cz + lightDir.z * SHADOW.distance);
      sun.target.position.set(cx, cy, cz);
      skyMat.uniforms.uSunDir.value.copy(sunDir);
    },
  };
}
