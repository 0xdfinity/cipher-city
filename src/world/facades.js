// Extrude buildings.json footprints into toon facades: metre-space UVs, per-building role colour,
// cornice band and roof slab. One draw call per (tile, height band).
import * as THREE from 'three';
import { ShapeUtils } from 'three';
import { VICTORIAN, DOWNTOWN, TOWER } from '../core/config.js';
import { toonMat } from '../core/toon.js';
import { loadTex } from '../core/assets.js';
import { hash01 } from '../utils/math.js';
import { groundY } from '../core/physics.js';

const BANDS = [
  { name: 'low', max: 16, tex: 'Facade018A/Facade018A_1K-JPG_Color.jpg', em: 'Facade018B/Facade018B_1K-JPG_Emission.jpg', hue: 0.15 },
  { name: 'mid', max: 55, tex: 'Facade019A/Facade019A_1K-JPG_Color.jpg', em: 'Facade019B/Facade019B_1K-JPG_Emission.jpg', hue: 0.2 },
  { name: 'tower', max: 1e9, tex: 'Facade020A/Facade020A_1K-JPG_Color.jpg', em: 'Facade020B/Facade020B_1K-JPG_Emission.jpg', hue: 0.25 },
];
const TILE = 320;
const TRIM_LOW = new THREE.Color(0xF6EEDF);
const ROOF = new THREE.Color(0x5B5368);

function facadeMaterial(band) {
  const map = loadTex('ambientcg-textures/' + band.tex);
  const em = loadTex('ambientcg-textures/' + band.em, { srgb: true });
  const uniforms = { uFacade: { value: map }, uWinMask: { value: em }, uHueKeep: { value: band.hue }, uStore: { value: 1 } }; // every band gets a glazed ground floor (tower lobbies too)
  const mat = toonMat({ vertexColors: true }, {
    key: 'facade',
    hooks: {
      uniforms,
      vertPars: 'attribute vec4 aInfo; attribute vec2 aRun; varying vec4 vInfo; varying vec2 vRun; varying vec2 vUvM; varying vec3 vWP; varying vec3 vWN;',
      vertBegin: 'vInfo = aInfo; vRun = aRun; vUvM = uv; vWN = normal;',
      vertWorld: 'vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      fragPars: `uniform sampler2D uFacade; uniform sampler2D uWinMask; uniform float uHueKeep; uniform float uStore;
        varying vec4 vInfo; varying vec2 vRun; varying vec2 vUvM; varying vec3 vWP; varying vec3 vWN;
        float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
        // Interior mapping: a box room behind each pane, entered at the glass. p = entry point in room metres (x along
        // the wall, y up, z = 0 at the glass), d = view direction in that frame (d.z > 0 into the room). Returns the hit
        // point and the face: 0 back wall, 1 side wall, 2 floor, 3 ceiling. One ray-box test, no textures.
        vec4 roomHit(vec3 p, vec3 d, vec3 size) {
          vec3 inv = 1.0 / max(abs(d), vec3(1e-4));
          float tx = (d.x > 0.0 ? size.x - p.x : p.x) * inv.x;
          float ty = (d.y > 0.0 ? size.y - p.y : p.y) * inv.y;
          float tz = (size.z - p.z) * inv.z;
          float t = min(min(tx, ty), tz);
          return vec4(p + d * t, t == tz ? 0.0 : (t == tx ? 1.0 : (d.y < 0.0 ? 2.0 : 3.0)));
        }
        // the eye ray in the wall's frame: x along the wall's u, y up, z into the building
        vec3 wallRay() {
          vec3 N = normalize(vWN); vec3 T = vec3(-N.z, 0.0, N.x);
          vec3 V = normalize(vWP - cameraPosition);
          return vec3(dot(V, T), V.y, max(-dot(V, N), 0.06));
        }
        // flat toon shading per face, a darker band at the back half of the walls and floor (depth reads as steps)
        float faceShade(vec4 h, float depth) {
          float s = h.w < 0.5 ? 1.0 : h.w < 1.5 ? 0.7 : h.w < 2.5 ? 0.52 : 0.86;
          return s * (h.w > 0.5 && h.w < 2.5 ? 1.0 - 0.22 * step(0.55, h.z / depth) : 1.0);
        }
        struct ShopF { float glass; float refl; float handle; float kick; float door; vec3 goods; float lamp; float open; vec3 room; float shade; };
        // one shop = 3 bays (9.6 m); bay 0..2, the door bay is chosen per shop. Behind the glass: a 4.5 m deep room
        // with shelves of goods on the back wall, a two-tone tiled floor, a counter and pendant lamps on the ceiling.
        ShopF shopfront(vec2 uv, float seed, vec3 rd) {
          ShopF f; f.glass = 0.0; f.refl = 0.0; f.handle = 0.0; f.kick = 0.0; f.door = 0.0; f.goods = vec3(0.0); f.lamp = 0.0; f.open = 0.0;
          float shop = floor(uv.x / 9.6);
          float hs = h21(vec2(shop, seed * 13.0));
          float bayI = floor(uv.x / 3.2), bay = fract(uv.x / 3.2);
          float doorBay = floor(hs * 3.0);
          f.door = step(abs(mod(bayI, 3.0) - doorBay), 0.1);
          float inBay = step(0.06, bay) * step(bay, 0.94);
          float top = 3.2;
          float bottom = mix(0.5, 0.03, f.door);
          float doorW = step(0.25, bay) * step(bay, 0.75);
          f.glass = inBay * step(bottom, uv.y) * step(uv.y, top) * (1.0 - step(2.55, uv.y) * step(uv.y, 2.63));
          if (f.door > 0.5) { f.glass *= mix(1.0, doorW, step(uv.y, 2.5)); }
          f.kick = inBay * step(uv.y, 0.5) * (1.0 - f.door);
          f.handle = f.door * step(0.68, bay) * step(bay, 0.7) * step(0.9, uv.y) * step(uv.y, 1.5);
          // sky reflection: a soft diagonal streak drifting across the glass
          float d = fract((uv.x * 0.8 + uv.y * 0.9) / 6.0 + hs);
          f.refl = smoothstep(0.0, 0.12, d) * (1.0 - smoothstep(0.12, 0.3, d)) * 0.9 + 0.12 * smoothstep(1.2, 3.2, uv.y);
          // the room
          vec3 size = vec3(9.6, 3.3, 4.5);
          vec4 h = roomHit(vec3(uv.x - shop * 9.6, clamp(uv.y, 0.0, 3.29), 0.0), rd, size);
          f.shade = faceShade(h, size.z);
          vec3 wallC = mix(vec3(0.86, 0.8, 0.7), mix(vec3(0.62, 0.78, 0.86), vec3(0.9, 0.7, 0.66), step(0.5, fract(hs * 3.3))), step(0.4, fract(hs * 7.1)));
          vec3 floorC = mix(vec3(0.46, 0.4, 0.4), vec3(0.64, 0.6, 0.56), step(0.5, fract(floor(h.x / 0.6) * 0.5 + floor(h.z / 0.6) * 0.5)));
          f.room = h.w < 1.5 ? wallC : h.w < 2.5 ? floorC : vec3(0.92, 0.9, 0.86);
          // display goods on the back wall: coloured stacks on two shelves, each shop stocks differently
          float gw = 0.22 + 0.4 * fract(hs * 5.7);
          vec2 g = vec2(shop * 9.6 + h.x, h.y);
          float gx = floor(g.x / gw), gy = floor((g.y - 0.6) / 0.55);
          float gh = h21(vec2(gx, gy + shop * 7.0 + seed));
          float itemH = 0.25 + 0.6 * fract(gh * 3.1);
          float back = step(h.w, 0.5);
          float shelfEdge = back * step(0.6, g.y) * step(g.y, 1.75) * step(fract((g.y - 0.6) / 0.55), 0.06);
          float onShelf = back * step(0.6, g.y) * step(g.y, 1.75) * step(1.0 - itemH, 1.0 - fract((g.y - 0.6) / 0.55)) * step(0.08, fract((g.y - 0.6) / 0.55)) * step(fract(g.x / gw), 0.55 + 0.35 * gh) * step(0.3, gh);
          vec3 pal = gh < 0.5 ? mix(vec3(1.0, 0.45, 0.45), vec3(0.45, 0.75, 1.0), gh * 2.0) : mix(vec3(1.0, 0.85, 0.4), vec3(0.6, 1.0, 0.65), gh * 2.0 - 1.0);
          f.room = mix(f.room, vec3(0.5, 0.42, 0.34), shelfEdge);
          f.room = mix(f.room, pal, onShelf);
          // a counter standing on the floor 1.6 m in
          float counter = step(1.5, h.w) * step(h.w, 2.5) * step(abs(h.z - 1.6), 0.3) * step(abs(h.x - 2.0 - 5.0 * hs), 1.4);
          f.room = mix(f.room, vec3(0.3, 0.24, 0.28), counter);
          f.goods = (pal * onShelf + vec3(0.5, 0.42, 0.34) * shelfEdge) * (1.0 - f.door) * f.glass;
          // pendant lamps: pads on the ceiling every 1.6 m, in rows 1.5 m apart
          f.lamp = f.glass * step(2.5, h.w) * step(abs(fract(h.x / 1.6) - 0.5), 0.12) * step(abs(fract(h.z / 1.5) - 0.5), 0.14);
          // a coral OPEN sign in the door glass (on the glass, not in the room)
          f.open = f.door * step(0.3, bay) * step(bay, 0.7) * step(1.55, uv.y) * step(uv.y, 1.85) * step(0.3, hs);
          return f;
        }
        // upper-floor rooms: one per window cell (13/6 m), 2.8 m deep; back wall colour, a desk and a monitor
        vec3 officeRoom(vec2 uvM, float seed, vec3 rd, out float shade, out float lampM, out float screen) {
          vec2 cs = vec2(13.0 / 6.0);
          vec2 cid = floor(uvM / cs);
          float r = h21(cid + seed * 17.0);
          vec4 h = roomHit(vec3(fract(uvM / cs) * cs, 0.0), rd, vec3(cs, 2.8));
          shade = faceShade(h, 2.8);
          vec3 wallC = fract(r * 5.1) < 0.4 ? vec3(0.88, 0.8, 0.66) : fract(r * 5.1) < 0.7 ? vec3(0.7, 0.8, 0.86) : vec3(0.84, 0.72, 0.78);
          vec3 c = h.w < 1.5 ? wallC : h.w < 2.5 ? vec3(0.46, 0.4, 0.42) : vec3(0.95, 0.93, 0.9);
          float dx = cs.x * (0.3 + 0.4 * fract(r * 9.7));
          float desk = step(h.w, 0.5) * step(h.y, 0.75) * step(0.55, h.y) * step(abs(h.x - dx), 0.6);
          screen = step(h.w, 0.5) * step(0.8, h.y) * step(h.y, 1.15) * step(abs(h.x - dx), 0.28) * step(0.35, fract(r * 13.1));
          c = mix(c, vec3(0.3, 0.24, 0.28), desk);
          c = mix(c, vec3(0.2, 0.5, 0.62), screen);
          lampM = step(2.5, h.w) * step(abs(h.x - cs.x * 0.5), 0.35) * step(abs(h.z - 1.2), 0.5);
          return c;
        }`,
      afterColor: `
        float kind = vInfo.x; float seed = vInfo.y;
        // street level: vInfo.z = pavement in front of the wall over base_m here, vInfo.w its slope along this
        // straight run of the wall (vRun: the run's u span). A sloping street steps bay by bay: each 3.2 m bay stands
        // on the pavement at the uphill edge of its door opening (0.8 / 2.4 m in), so a door threshold never sinks
        // into the paving and only the kick plate's ends meet the slope. gSY is the height over that bay floor: the
        // shopfront band, fascia and upper-floor split all key off it.
        float gBayU = floor(vUvM.x / 3.2) * 3.2;
        float gBayA = vInfo.z + vInfo.w * (clamp(gBayU + 0.8, vRun.x, vRun.y) - vUvM.x);
        float gBayB = vInfo.z + vInfo.w * (clamp(gBayU + 2.4, vRun.x, vRun.y) - vUvM.x);
        float gSY = vUvM.y - max(gBayA, gBayB);
        vec2 gUvS = vec2(vUvM.x, gSY);
        vec2 tuv = vUvM / 13.0;
        vec3 tex = texture2D(uFacade, tuv).rgb;
        float lum = sqrt(dot(tex, vec3(0.299, 0.587, 0.114)));
        vec3 detail = mix(vec3(lum), sqrt(tex), uHueKeep) / 0.5;
        float isWall = 1.0 - step(0.5, kind);
        float store = isWall * uStore * (1.0 - step(4.2, gSY));
        vec3 rayW = wallRay();
        // rooms light themselves: the interior goes out as emission (gIntE), so a sunlit and a shaded wall show the
        // same room behind the glass instead of the sun lighting the inside of the pane
        float gRoomShade = 1.0, gRoomLamp = 0.0, gScreen = 0.0; vec3 gIntE = vec3(0.0); ShopF gSF;
        diffuseColor.rgb *= mix(vec3(1.0), clamp(detail, 0.62, 1.2), isWall * (1.0 - store) * 0.5);
        // window panes by day: the night emission map doubles as the window mask; behind each pane a parallax room
        // (interior mapping) seen through a violet-blue glass tone whose sky reflection brightens toward the top
        {
          float wm = smoothstep(0.06, 0.22, dot(texture2D(uWinMask, tuv).rgb, vec3(0.333)));
          float upperW = isWall * (1.0 - store) * step(4.2 * uStore, gSY);
          vec2 cellUv = fract(vUvM * (6.0 / 13.0));
          vec3 room = officeRoom(vUvM, seed, rayW, gRoomShade, gRoomLamp, gScreen);
          vec3 refl = mix(vec3(0.20, 0.22, 0.34), vec3(0.52, 0.58, 0.74), smoothstep(0.25, 0.9, cellUv.y) * 0.7);
          float fres = 0.3 + 0.45 * (1.0 - rayW.z);
          float blind = step(0.86, fract(h21(floor(vUvM * (6.0 / 13.0)) + seed) * 5.3));
          vec3 glassDay = mix(refl * mix(0.35, 1.0, fres), vec3(0.78, 0.66, 0.6), blind * 0.5);
          float pane = wm * upperW * 0.85 * (1.0 - uNight * 0.6);
          diffuseColor.rgb = mix(diffuseColor.rgb, glassDay, pane);
          gIntE += room * gRoomShade * gRoomShade * (1.0 - fres) * (1.0 - blind) * pane * 0.1;
        }
        // storefront: plate glass over a parallax shop interior, a door per shop, kick plate and a fascia band
        if (store > 0.5) {
          gSF = shopfront(gUvS, seed, rayW);
          ShopF sf = gSF;
          gRoomShade = sf.shade;
          vec3 frame = mix(diffuseColor.rgb * 0.5, vec3(0.16, 0.14, 0.2), 0.55);
          vec3 glass = mix(vec3(0.025, 0.028, 0.05), vec3(0.11, 0.13, 0.2), sf.refl);
          gIntE = sf.room * sf.shade * sf.shade * sf.glass * (1.0 - sf.refl * 0.7) * 0.07;
          vec3 c = mix(frame, glass, sf.glass);
          c = mix(c, vec3(0.86, 0.8, 0.68), sf.handle);
          c = mix(c, diffuseColor.rgb * 0.62, sf.kick);
          if (gSY > 3.4) c = mix(diffuseColor.rgb, vec3(0.93, 0.9, 0.84), 0.45);
          // below a bay's threshold (the downhill end of a stepped bay): a plinth down to the paving
          c = mix(c, diffuseColor.rgb * 0.55, step(gSY, 0.0));
          diffuseColor.rgb = c;
        }`,
      emissive: `
        {
          float isWall = 1.0 - step(0.5, kind);
          vec2 cell = floor(vUvM * (6.0 / 13.0));
          float r = h21(cell + seed * 17.0);
          float win = smoothstep(0.08, 0.3, dot(texture2D(uWinMask, vUvM / 13.0).rgb, vec3(0.333)));
          float lit = step(r, 0.86);
          vec3 tint = mix(vec3(1.0, 0.85, 0.63), vec3(1.0, 0.69, 0.29), fract(r * 7.13));
          tint = mix(tint, vec3(1.0, 0.62, 0.6), step(0.82, fract(r * 3.7)) * 0.6);
          float bright = 0.55 + 0.45 * fract(r * 11.7);
          float upper = step(4.2 * uStore, gSY);
          // lit rooms keep their depth at night: faces shade the glow, a ceiling lamp and a monitor read through it
          float roomLight = (0.35 + 0.75 * gRoomShade) * (1.0 - gScreen * 0.6) + gRoomLamp * 0.9;
          vec3 winE = tint * win * lit * bright * 0.8 * upper * roomLight + vec3(0.35, 0.8, 1.0) * gScreen * win * upper * step(0.5, r) * 0.9;
          // shopfronts: goods, pendant lamps and an OPEN sign glow through the glass; warm fill at night
          float storeZone = uStore * isWall * (1.0 - step(4.2, gSY)) * step(0.0, gSY);
          if (storeZone > 0.5) {
            ShopF sf = gSF;
            vec3 warm = mix(vec3(1.0, 0.78, 0.52), vec3(1.0, 0.62, 0.45), fract(seed * 9.1));
            vec3 e = sf.goods * (0.22 + 0.6 * uNight) + warm * sf.lamp * (0.55 + 1.2 * uNight);
            e += vec3(1.0, 0.36, 0.37) * sf.open * (0.6 + 1.6 * uNight);
            // per-shop night fill: some closed (dark), others dim to bright, shaded by the room's faces
            float hsN = h21(vec2(floor(vUvM.x / 9.6), seed * 13.0 + 5.0));
            float open = step(0.3, hsN) * (0.35 + 0.65 * fract(hsN * 7.3));
            e *= mix(0.35, 1.0, step(0.3, hsN));
            e += warm * sf.room * sf.glass * (1.0 - sf.door * 0.4) * uNight * open * sf.shade * 0.32;
            totalEmissiveRadiance += e;
          }
          totalEmissiveRadiance += winE * isWall * uNight + gIntE * (1.0 - uNight);
        }`,
    },
  });
  mat.emissive = new THREE.Color(0, 0, 0);
  return mat;
}

class GeoBuilder {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.info = []; this.run = []; this.idx = []; this.vc = 0; }
  // `lv`: [street level over base at a/d, at b/c, slope along the wall] (walls only; shader street level)
  quad(a, b, c, d, nrm, uvs, col, kind, seed, lv = null) {
    const base = this.vc;
    for (let i = 0; i < 4; i++) {
      const v = [a, b, c, d][i];
      this.p.push(v[0], v[1], v[2]); this.n.push(nrm[0], nrm[1], nrm[2]);
      this.uv.push(uvs[i * 2], uvs[i * 2 + 1]); this.c.push(col.r, col.g, col.b);
      this.info.push(kind, seed, lv ? lv[i === 1 || i === 2 ? 1 : 0] : 0, lv ? lv[2] : 0);
      this.run.push(uvs[0], uvs[2]);
    }
    this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    this.vc += 4;
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.info, 4));
    g.setAttribute('aRun', new THREE.Float32BufferAttribute(this.run, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

function offsetRing(fp, d) {
  const n = fp.length, out = [];
  for (let i = 0; i < n; i++) {
    const p0 = fp[(i - 1 + n) % n], p1 = fp[i], p2 = fp[(i + 1) % n];
    let ax = p1[0] - p0[0], az = p1[1] - p0[1]; let la = Math.hypot(ax, az) || 1; ax /= la; az /= la;
    let bx = p2[0] - p1[0], bz = p2[1] - p1[1]; let lb = Math.hypot(bx, bz) || 1; bx /= lb; bz /= lb;
    // outward normals for CCW ring in (x,z) with y up: (dz, -dx)
    const n1x = az, n1z = -ax, n2x = bz, n2z = -bx;
    let mx = n1x + n2x, mz = n1z + n2z; const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
    const cos = Math.max(0.35, mx * n1x + mz * n1z);
    out.push([p1[0] + (mx * d) / cos, p1[1] + (mz * d) / cos]);
  }
  return out;
}

// Street level along a wall: the pavement (terrain, road or raised sidewalk: the ground ray) 0.4 m in front of it,
// sampled every metre and reduced to the fewest straight runs that stay within LVL_TOL of the samples (Douglas-
// Peucker), so a flat or evenly sloping frontage stays one quad and a hump or a kink gets a break. Returns metres
// along the wall `s` and absolute heights `y` at the breaks; `base` where the ray finds nothing.
const BAY = 3.2, DOOR0 = 0.8, DOOR1 = 2.4, LVL_OUT = 0.4, LVL_TOL = 0.08; // shopfront(): door = middle half of a bay
function wallLevels(a, c, len, nx, nz, base, fromY) {
  const n = Math.max(1, Math.ceil(len));
  const S = [], Y = [];
  for (let k = 0; k <= n; k++) {
    const d = (len * k) / n, t = len > 0.8 ? Math.min(Math.max(d, 0.3), len - 0.3) / len : 0.5;
    S.push(d);
    Y.push(groundY(a[0] + (c[0] - a[0]) * t + nx * LVL_OUT, a[1] + (c[1] - a[1]) * t + nz * LVL_OUT, fromY, fromY + 400));
  }
  // gaps (no ground: water, the map edge) take the nearest sample, or base
  const ok = Y.findIndex((y) => y !== null);
  if (ok < 0) return { s: [0, len], y: [base, base] };
  for (let k = 0; k <= n; k++) if (Y[k] === null) Y[k] = k < ok ? Y[ok] : Y[k - 1];
  const keep = new Uint8Array(n + 1); keep[0] = keep[n] = 1;
  const split = (i, j) => {
    let worst = LVL_TOL, at = -1;
    for (let k = i + 1; k < j; k++) {
      const e = Math.abs(Y[k] - (Y[i] + ((Y[j] - Y[i]) * (S[k] - S[i])) / (S[j] - S[i])));
      if (e > worst) { worst = e; at = k; }
    }
    if (at >= 0) { keep[at] = 1; split(i, at); split(at, j); }
  };
  split(0, n);
  const out = { s: [], y: [] };
  for (let k = 0; k <= n; k++) if (keep[k]) { out.s.push(S[k]); out.y.push(Y[k]); }
  return out;
}

// The shopfront floor at `d` m along a wall (absolute y), exactly as the facade shader steps it: the run's straight
// level at the two edges of the bay's door opening (clamped to the run), the higher one.
function bayFloor(w, d) {
  let k = 0;
  while (k < w.s.length - 2 && d > w.s[k + 1]) k++;
  const s0 = w.s[k], s1 = w.s[k + 1], sl = (w.y[k + 1] - w.y[k]) / (s1 - s0 || 1);
  const ua = Math.floor((w.u0 + d) / BAY) * BAY - w.u0;
  const at = (x) => w.y[k] + sl * (Math.min(Math.max(x, s0), s1) - s0);
  return Math.max(at(ua + DOOR0), at(ua + DOOR1));
}

// `footprints`: footprintsFrom() records after RoadNet's setback (setback.js) trimmed them behind the sidewalk band.
// Runs after the sidewalks exist and the physics world has stepped once (boot/game.js), so the ground ray sees the paving
// in front of every wall; it runs before the building colliders exist, so no wall or cornice gets in the way.
// Each record gains `shopFloor(i, t)` (absolute y of the storefront floor at fraction t along wall i: awnings and
// fascias hang from it, props.js) and `wallBottom` (the walls reach down to there).
export function buildFacades(footprints, scene) {
  const mats = BANDS.map(facadeMaterial);
  const tiles = new Map();
  let nWalls = 0, nRuns = 0;
  for (const f of footprints) {
    const { fp, h, base, seed, cx, cz } = f;
    const bi = BANDS.findIndex((B) => h < B.max);
    const role = bi === 0 ? VICTORIAN : bi === 1 ? DOWNTOWN : TOWER;
    const col = new THREE.Color(role[Math.floor(seed * role.length) % role.length]);
    col.offsetHSL((hash01(seed * 91) - 0.5) * 0.02, (hash01(seed * 37) - 0.5) * 0.08, (hash01(seed * 53) - 0.5) * 0.06);
    const key = Math.floor(cx / TILE) + ':' + Math.floor(cz / TILE) + ':' + bi;
    if (!tiles.has(key)) tiles.set(key, { gb: new GeoBuilder(), bi });
    const gb = tiles.get(key).gb;

    const top = base + h;
    // street level along each wall, then the walls: one quad per straight run of street level, reaching 4 m below
    // base_m (and at least 1 m below the lowest paving in front), so no gap opens under a wall on a falling street
    const walls = [];
    let u = 0, low = base;
    for (let i = 0; i < fp.length; i++) {
      const a = fp[i], c = fp[(i + 1) % fp.length];
      const dx = c[0] - a[0], dz = c[1] - a[1]; const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      const nx = dz / len, nz = -dx / len;
      const w = wallLevels(a, c, len, nx, nz, base, Math.max(top, base) + 60);
      w.u0 = u; w.L = len; w.a = a; w.c = c; w.nx = nx; w.nz = nz;
      walls[i] = w;
      for (const y of w.y) low = Math.min(low, y);
      u += len;
    }
    const y0 = Math.min(base - 4, low - 1);
    for (const w of walls) {
      if (!w) continue;
      const { a, c, L, nx, nz } = w;
      nWalls++; nRuns += w.s.length - 1;
      for (let k = 0; k < w.s.length - 1; k++) {
        const s0 = w.s[k], s1 = w.s[k + 1], t0 = s0 / L, t1 = s1 / L;
        const p0 = [a[0] + (c[0] - a[0]) * t0, a[1] + (c[1] - a[1]) * t0], p1 = [a[0] + (c[0] - a[0]) * t1, a[1] + (c[1] - a[1]) * t1];
        const u0 = w.u0 + s0, u1 = w.u0 + s1;
        gb.quad([p0[0], y0, p0[1]], [p1[0], y0, p1[1]], [p1[0], top, p1[1]], [p0[0], top, p0[1]], [nx, 0, nz],
          [u0, y0 - base, u1, y0 - base, u1, h, u0, h], col, 0, seed, [w.y[k] - base, w.y[k + 1] - base, (w.y[k + 1] - w.y[k]) / (s1 - s0 || 1)]);
      }
    }
    f.shopFloor = (i, t) => (walls[i] ? bayFloor(walls[i], Math.min(Math.max(t, 0), 1) * walls[i].L) : base);
    f.wallBottom = () => y0;
    f.shopU = (i, t) => (walls[i] ? walls[i].u0 + t * walls[i].L : 0);
    // cornice band (not on towers) and roof slab
    if (bi < 2 || h < 90) {
      const depth = bi === 0 ? 0.45 : 0.6;
      const off = offsetRing(fp, depth);
      const cb = top - (bi === 0 ? 0.9 : 1.3), ct = top - 0.25;
      const tc = bi === 0 ? TRIM_LOW : col.clone().multiplyScalar(0.86);
      for (let i = 0; i < fp.length; i++) {
        const j = (i + 1) % fp.length;
        const a = off[i], c = off[j], ia = fp[i], ic = fp[j];
        const dx = c[0] - a[0], dz = c[1] - a[1]; const len = Math.hypot(dx, dz) || 1;
        const nx = dz / len, nz = -dx / len;
        gb.quad([a[0], cb, a[1]], [c[0], cb, c[1]], [c[0], ct, c[1]], [a[0], ct, a[1]], [nx, 0, nz], [0, 0, len, 0, len, 1, 0, 1], tc, 1, seed);
        gb.quad([ia[0], cb, ia[1]], [ic[0], cb, ic[1]], [c[0], cb, c[1]], [a[0], cb, a[1]], [0, -1, 0], [0, 0, 1, 0, 1, 1, 0, 1], tc, 1, seed);
        gb.quad([a[0], ct, a[1]], [c[0], ct, c[1]], [ic[0], ct, ic[1]], [ia[0], ct, ia[1]], [0, 1, 0], [0, 0, 1, 0, 1, 1, 0, 1], tc, 1, seed);
      }
    }
    // roof slab
    try {
      const contour = fp.map((p) => new THREE.Vector2(p[0], p[1]));
      const tris = ShapeUtils.triangulateShape(contour, []);
      const ry = top - 0.05;
      const base0 = gb.vc;
      for (const p of fp) {
        gb.p.push(p[0], ry, p[1]); gb.n.push(0, 1, 0); gb.uv.push(p[0], p[1]);
        gb.c.push(ROOF.r, ROOF.g, ROOF.b); gb.info.push(2, seed, 0, 0); gb.run.push(0, 0);
      }
      gb.vc += fp.length;
      for (const t of tris) {
        const A = fp[t[0]], B = fp[t[1]], C = fp[t[2]];
        // y component of (B-A)x(C-A) in (x,y,z) with y up: (Bz-Az)(Cx-Ax) - (Bx-Ax)(Cz-Az)
        const ny = (B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]);
        if (ny >= 0) gb.idx.push(base0 + t[0], base0 + t[1], base0 + t[2]);
        else gb.idx.push(base0 + t[0], base0 + t[2], base0 + t[1]);
      }
    } catch { /* skip degenerate roofs */ }
  }
  console.info(`[facades] ${nWalls} walls on the street level in front of them: ${nRuns} straight runs`);
  const group = new THREE.Group();
  group.name = 'facades';
  for (const { gb, bi } of tiles.values()) {
    const m = new THREE.Mesh(gb.build(), mats[bi]);
    m.castShadow = true; m.receiveShadow = true;
    m.userData.noFade = true;
    group.add(m);
  }
  scene.add(group);
  return { group };
}
