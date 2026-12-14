// Packs crowd-avatar colour maps into a few shared atlas textures: the texture budget (self-test: <= 60 asset
// textures) was the only thing capping how many Rocketbox bodies the street deck could hold, every body bringing
// 2-3 2048x2048 maps of its own. Each unique map is drawn once into a 512 px cell grid (body 1024 px, head and hair
// 512 px), the mesh UVs are remapped into their cell, and every mesh reads the same atlas texture. No new texture
// maps are drawn: the cells are copies of the existing maps, which are then released.
import * as THREE from 'three';

const SHEET = 2048;               // atlas edge, px
const CELL = 512;                 // allocator cell, px
const GRID = SHEET / CELL;        // cells per side
// Space each material kind gets, in cells: the body map carries the whole outfit, the head map the face, the hair
// card map alpha-tested hair strands.
const KIND = { body: { w: 2, h: 2 }, head: { w: 1, h: 1 }, hair: { w: 1, h: 1 } };

// One atlas texture: a canvas with a GRID x GRID free-cell map, filled as maps are placed.
class Sheet {
  constructor() {
    this.used = new Uint8Array(GRID * GRID);
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = SHEET;
    this.ctx = this.canvas.getContext('2d');
  }
  // Top-left cell of the first free w x h block, row by row; null when the sheet is full.
  freeSpot(w, h) {
    for (let y = 0; y + h <= GRID; y++) for (let x = 0; x + w <= GRID; x++) {
      let free = true;
      for (let j = 0; j < h && free; j++) for (let i = 0; i < w; i++) if (this.used[(y + j) * GRID + x + i]) { free = false; break; }
      if (free) return { x, y };
    }
    return null;
  }
  // Draws `image` into the next free rect of this sheet; returns the UV rect (u0, v0, du, dv) for remapUV.
  place(image, w, h) {
    const c = this.freeSpot(w, h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.used[(c.y + j) * GRID + c.x + i] = 1;
    const px = c.x * CELL, py = c.y * CELL, pw = w * CELL, ph = h * CELL;
    this.ctx.drawImage(image, px, py, pw, ph);
    return { u0: px / SHEET, v0: py / SHEET, du: pw / SHEET, dv: ph / SHEET };
  }
  texture() {
    if (!this.tex) {
      this.tex = new THREE.CanvasTexture(this.canvas);
      this.tex.colorSpace = THREE.SRGBColorSpace;
      // glTF textures are flipY = false and the crowd shader uses their UVs as authored: keep the cell the same way
      // (canvas row 0 is v = 0).
      this.tex.flipY = false;
      this.tex.wrapS = this.tex.wrapT = THREE.ClampToEdgeWrapping;
      this.tex.minFilter = THREE.LinearMipmapLinearFilter;
      this.tex.magFilter = THREE.LinearFilter;
      this.tex.anisotropy = 4;
      this.tex.needsUpdate = true;
    }
    return this.tex;
  }
}

// The atlas set for one crowd build: sheets on demand, one UV rect per unique source texture.
export class AvatarAtlas {
  constructor() { this.sheets = []; this.rects = new Map(); this.sources = new Map(); }

  // Packs `texture`'s image once, as `kind` ('body' | 'head' | 'hair'); returns its UV rect.
  pack(texture, kind) {
    const rect = this.rects.get(texture.uuid);
    if (rect) return rect;
    const { w, h } = KIND[kind];
    let sheet = this.sheets.find((s) => s.freeSpot(w, h));
    if (!sheet) this.sheets.push((sheet = new Sheet()));
    const r = sheet.place(texture.image, w, h);
    r.sheet = sheet;
    this.rects.set(texture.uuid, r);
    this.sources.set(texture.uuid, texture);
    return r;
  }

  // The atlas texture that holds `rect`.
  textureOf(rect) { return rect.sheet.texture(); }

  // Frees the source maps' decoded pixels: they now live in the atlas.
  releaseSources() {
    for (const src of this.sources.values()) { src.image?.close?.(); src.image = null; src.dispose(); }
    this.sources.clear();
  }

  stats() { return { sheets: this.sheets.length, cells: this.sheets.reduce((n, s) => n + s.used.reduce((a, b) => a + b, 0), 0) }; }
}

// Which atlas region a material kind gets, by the Rocketbox material name (`f004_body`, `f004_head`, `f004_opacity`).
export function kindOfMaterial(name) {
  const n = (name || '').toLowerCase();
  if (n.includes('head')) return 'head';
  if (n.includes('opacity') || n.includes('hair')) return 'hair';
  return 'body';
}

/**
 * Remaps a geometry's TEXCOORD_0 into an atlas rect (u' = u0 + u * du, v' = v0 + v * dv). The geometry is shared by
 * every clone of its template, so this runs once per template mesh.
 */
export function remapUV(geometry, rect) {
  const uv = geometry.attributes.uv;
  if (!uv) return;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, rect.u0 + uv.getX(i) * rect.du, rect.v0 + uv.getY(i) * rect.dv);
  uv.needsUpdate = true;
}
