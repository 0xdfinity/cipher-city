# Poster → Three.js / intro

**Do not SVG-trace `gtgpu-poster.jpg`.** It’s painted art; a trace will look worse and cost more. Ship the JPG (or WebP) as a texture.

## Asset

`public/assets/gt-gpu/ui/gtgpu-poster.jpg`

## Two valid ways to zoom-fade into the world

### A) DOM overlay (recommended for this game)

`#loading` becomes the poster. On ready:

1. CSS `transform-origin` toward the cable-car / street (~72% 68%)
2. `scale(1 → ~3)` over ~2.5–3 s
3. `opacity → 0` in the last second while the WebGL canvas is already drawing spawn / flythrough
4. Remove the node; unlock input after hero settle (or after skip)

This matches today’s `ld.style.opacity = '0'` path and avoids fighting bloom/outline passes.

### B) Fullscreen Three.js quad

```js
import * as THREE from 'three';

const tex = await new THREE.TextureLoader().loadAsync('/assets/gt-gpu/ui/gtgpu-poster.jpg');
tex.colorSpace = THREE.SRGBColorSpace;

const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const scene = new THREE.Scene();
const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false });
const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
scene.add(mesh);

// each frame: mesh.scale.setScalar(1 + t * 2.2); mat.opacity = 1 - ease(t);
// then dispose texture/mesh and hand off to CameraRig / cinematic path
```

Use B only if you need the poster inside the same composer as the world. Prefer A.

## Sequence with the hero shot

1. Cold load behind poster (city already built, cam parked or intro-owned)
2. Zoom into poster street → fade
3. Cinematic: high overview → zip down 2nd St → GPU hold → settle behind founder
4. Unlock + normal `CameraRig` foot mode; Esc/any key skips to end pose
