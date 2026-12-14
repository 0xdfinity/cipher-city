// Renderer, camera and the post chain: render -> outline (depth) -> bloom -> output.
// The quality store (core/quality.js) owns pixel ratio, MSAA, shadows and the bloom/outline
// toggles; this module only builds the objects and hands it the handles.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { quality } from './quality.js';

class OutlinePass extends Pass {
  constructor(camera) {
    super();
    this.camera = camera;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null }, tDepth: { value: null },
        uRes: { value: new THREE.Vector2(1, 1) },
        uNear: { value: camera.near }, uFar: { value: camera.far },
        uInk: { value: new THREE.Color(0x2A2638) },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse; uniform sampler2D tDepth; uniform vec2 uRes;
        uniform float uNear; uniform float uFar; uniform vec3 uInk;
        varying vec2 vUv;
        float raw(vec2 uv){ return texture2D(tDepth, uv).x; }
        float lin(float d){ float z = d * 2.0 - 1.0; return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear)); }
        void main(){
          vec4 col = texture2D(tDiffuse, vUv);
          vec2 px = 1.0 / uRes;
          float dc = raw(vUv);
          float dl = raw(vUv - vec2(px.x, 0.0)), dr = raw(vUv + vec2(px.x, 0.0));
          float dd = raw(vUv - vec2(0.0, px.y)), du = raw(vUv + vec2(0.0, px.y));
          float zc = lin(dc);
          float zl = lin(dl), zr = lin(dr), zd = lin(dd), zu = lin(du);
          // silhouette: relative depth jump to nearer neighbour
          float zmin = min(min(zl, zr), min(zd, zu));
          float sil = smoothstep(0.035, 0.09, (zc - zmin) / max(zmin, 0.5));
          // crease: Laplacian of perspective depth (planes are affine in screen space)
          float lap = abs(dl + dr - 2.0 * dc) + abs(du + dd - 2.0 * dc);
          float grad = abs(dr - dl) + abs(du - dd) + 1e-7;
          float crease = smoothstep(0.35, 0.8, lap / grad) * (1.0 - smoothstep(25.0, 90.0, zc));
          float e = max(sil, crease * 0.75);
          // no ink around screen-door faded occluders (they write alpha 0)
          float am = min(min(texture2D(tDiffuse, vUv - vec2(px.x, 0.0)).a, texture2D(tDiffuse, vUv + vec2(px.x, 0.0)).a), min(texture2D(tDiffuse, vUv - vec2(0.0, px.y)).a, texture2D(tDiffuse, vUv + vec2(0.0, px.y)).a));
          am = min(am, col.a);
          if (am < 0.5) e = 0.0;
          e *= 1.0 - smoothstep(140.0, 420.0, zc);
          if (dc >= 0.99999 && zmin > uFar * 0.9) e = 0.0;
          vec3 ink = mix(col.rgb * 0.28, uInk, 0.55);
          col.rgb = mix(col.rgb, ink, e * 0.9);
          gl_FragColor = vec4(col.rgb, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.fsQuad = new FullScreenQuad(this.material);
  }
  setSize(w, h) { this.material.uniforms.uRes.value.set(w, h); }
  render(renderer, writeBuffer, readBuffer) {
    const u = this.material.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.tDepth.value = readBuffer.depthTexture;
    u.uNear.value = this.camera.near; u.uFar.value = this.camera.far;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.fsQuad.render(renderer);
  }
}

export function createRenderer() {
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.info.autoReset = false;
  document.body.appendChild(renderer.domElement);

  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.25, 2600);
  const scene = new THREE.Scene();

  // The composer target is sized by the quality store's pixel ratio and its MSAA setting comes
  // from the preset (0 on phones: the 4x resolve was the largest single mobile GPU cost).
  const w = window.innerWidth, h = window.innerHeight, d = quality.pixelRatio();
  const rt = new THREE.WebGLRenderTarget(w * d, h * d, { type: THREE.HalfFloatType, samples: quality.tuning().msaa });
  rt.depthTexture = new THREE.DepthTexture(w * d, h * d);
  rt.depthTexture.type = THREE.UnsignedIntType;
  const composer = new EffectComposer(renderer, rt);
  const renderPass = new RenderPass(scene, camera);
  const outline = new OutlinePass(camera);
  const bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.55, 0.45, 1.0);
  const output = new OutputPass();
  composer.addPass(renderPass);
  composer.addPass(outline);
  composer.addPass(bloom);
  composer.addPass(output);
  // quality.apply() receives the composer, not the passes: this bag is how it toggles them.
  composer.quality = { renderPass, outline, bloom, output };

  quality.apply(renderer, composer, scene);
  // One shadow-budget tick per composed frame, before anything draws.
  const renderComposer = composer.render.bind(composer);
  composer.render = (...args) => {
    quality.tick();
    renderComposer(...args);
  };

  function resize() {
    const W = window.innerWidth, H = window.innerHeight;
    quality.resize(W, H);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);
  window.visualViewport?.addEventListener('resize', resize); // iOS URL bar collapse lags innerHeight
  resize();
  return { renderer, camera, scene, composer, outline, bloom };
}
