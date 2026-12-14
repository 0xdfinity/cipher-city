// Parody startup signage: storefront fascias, projecting blade discs and rooftop billboards, all drawn into ONE canvas
// atlas (pack fonts: Anton, Bebas Neue, Rajdhani, Share Tech Mono) and built as ONE merged mesh with real depth: a
// lettered face, a painted return (edges) and a back, plus brackets and billboard legs. One draw call, one texture.
import * as THREE from 'three';
import { toonMat } from '../core/toon.js';
import { hash01 } from '../utils/math.js';
import { ASSET } from '../core/config.js';
import { ZONE } from './band.js';

// [name, tagline, kicker] — the kicker is the small line above the name (what the shop actually is)
const BRANDS = [
  ['GPUTOPIA', 'Rent half an accelerator', 'NOW LEASING'],
  ['HALLUCINATE LABS', "Confidently wrong since '23", 'R&D'],
  ['TENSOR TACOS', 'Matrix-multiplied carnitas', 'TAQUERIA'],
  ['SEED ROUND CAFE', 'Pre-money pastries', 'COFFEE'],
  ['PIVOT PIZZA', 'Formerly a crypto calzone', 'BY THE SLICE'],
  ['BURN RATE BAR', '18 months of runway, on tap', 'HAPPY HOUR'],
  ['LATENCY LOUNGE', 'Your drink has been queued', 'COCKTAILS'],
  ['AGENTIC BAGELS', 'They order themselves', 'BAKERY'],
  ['VIBE CODE CLEANERS', 'We fix what you shipped', 'SAME DAY'],
  ["WRAPPER'S DELIGHT", 'Thin layer, thick margins', 'DELI'],
  ['TOKEN TAILOR', 'Suits cut to your context window', 'BESPOKE'],
  ['MOAT & CO', 'Now 40% less defensible', 'HARDWARE'],
  ['DISRUPT DONUTS', 'We glazed an entire industry', 'FRESH DAILY'],
  ['VECTOR VINTAGE', 'Embeddings, gently used', 'THRIFT'],
  ['UNICORN LAUNDRY', 'Valuations washed while u wait', 'WASH & FOLD'],
  ['PROMPT & CIRCUMSTANCE', 'Very formal instructions', 'STATIONERY'],
  ['SERIES Z SUSHI', 'Still pre-revenue', 'OMAKASE'],
  ['RUNWAY RAMEN', 'Noodles for the next 6 months', 'RAMEN BAR'],
  ['OVERFIT GYM', 'Perfect on the training set', 'OPEN 24/7'],
  ['GRADIENT GELATO', 'Descend into flavor', 'GELATERIA'],
  ['STEALTH MODE', "We can't say what we sell", 'COMING SOON'],
  ['CHURN & BREW', 'Customers leave. Coffee stays.', 'ROASTERY'],
  ['ZERO SHOT ESPRESSO', 'No examples needed', 'ESPRESSO'],
  ['ALIGNMENT YOGA', 'Find your reward function', 'STUDIO'],
  ['DOWN ROUND DINER', 'Lower valuations, bigger plates', 'DINER'],
  ['EXIT STRATEGY', 'Liquor & liquidity', 'WINE BAR'],
  ['B2B BURRITOS', 'Enterprise pricing only', 'BURRITOS'],
  ['CAP TABLE', 'Diluted cocktails nightly', 'BAR'],
  ['INFERENCE INN', 'Rooms billed by the token', 'HOTEL'],
  ['FINE-TUNE BARBERS', 'A little off the weights', 'BARBER'],
  ['BENCHMARK BAKERY', 'Trained on the test set', 'BAKERY'],
  ['RETURN-TO-OFFICE SUPPLY', 'Badge in for staples', 'OFFICE'],
];
export const SIGN_NAMES = BRANDS.map((b) => b[0]);

// blade discs: [small top line, big word, small bottom line]
const BLADES = [
  ['BURN RATE', 'BAR', 'OPEN LATE'], ['RUNWAY', 'RAMEN', 'SLURP FAST'], ['OVERFIT', 'GYM', 'NO REST DAYS'],
  ['INFERENCE', 'INN', 'VACANCY'], ['SEED ROUND', 'CAFE', 'POUR-OVER'], ['TENSOR', 'TACOS', 'AL PASTOR'], ['FINE-TUNE', 'CUTS', 'WALK-INS'],
];

// rooftop billboards: [brand, headline (two lines), sub line, call to action]
const BOARDS = [
  ['SYNERGEN', ['AGI: ARRIVING', 'NEXT QUARTER'], 'As promised every quarter since 2023.', 'PRE-ORDER YOUR SINGULARITY'],
  ['AGENTCORP', ['YOUR JOB,', 'NOW AS A SERVICE'], 'They never ask for equity. Or lunch.', 'BOOK A DEMO  >'],
  ['THERMAL TOKENS', ['HEAT YOUR CONDO', 'WITH INFERENCE'], 'Every home a data center. Ask about our power plant.', 'NOW IN SOMA'],
  ['VIBESTACK', ['SHIP IT', 'ON VIBES'], "Code you'll never have to read.", 'NOW WITH 3% FEWER INCIDENTS'],
];

// palettes: [face, ink, accent, return/frame]
const PAL = [
  ['#1D1B3A', '#FFF4E0', '#FF5A5F', '#2A2638'], ['#FF5A5F', '#FFF4E0', '#1D1B3A', '#7A2630'],
  ['#F2C14E', '#2A2638', '#C0362C', '#5A4520'], ['#2E9C7A', '#FFF4E0', '#F2C14E', '#1D4A3C'],
  ['#FFF4E0', '#C0362C', '#1D1B3A', '#3A3A55'], ['#9B6BFF', '#FFF4E0', '#3EE6FF', '#3D2A6A'],
  ['#3EE6FF', '#1D1B3A', '#FF5A5F', '#1E5A66'], ['#E87FA1', '#2A2638', '#FFF4E0', '#6A3346'],
  ['#14141C', '#B6FF5C', '#3EE6FF', '#22222E'],
];

// Font files join the asset origin, so a deployment can serve the pack from a CDN (VITE_ASSET_BASE).
const FONTS = [
  ['Anton', ASSET + 'google-fonts/anton/Anton-Regular.ttf', {}],
  ['Bebas Neue', ASSET + 'google-fonts/bebasneue/BebasNeue-Regular.ttf', {}],
  ['Rajdhani', ASSET + 'google-fonts/rajdhani/Rajdhani-Bold.ttf', { weight: '700' }],
  ['Share Tech Mono', ASSET + 'google-fonts/sharetechmono/ShareTechMono-Regular.ttf', {}],
];
async function loadFonts() {
  if (typeof FontFace === 'undefined') return;
  await Promise.all(FONTS.map(async ([fam, file, desc]) => {
    try {
      const f = new FontFace(fam, 'url(' + file + ')', desc);
      document.fonts.add(await f.load());
    } catch { /* fall back to the system face */ }
  }));
}

// Atlas: 2048 x 2048. Fascias 512x128 (rows 0-7), blades 256x256 (row at y 1024), billboards 1024x384 (two rows).
const AW = 2048, AH = 2048;
const FASCIA = { w: 512, h: 128, cols: 4, y0: 0 };
const BLADE = { w: 256, h: 256, y0: 1024 };
const BOARD = { w: 1024, h: 384, cols: 2, y0: 1280 };
const WHITE = { x: 7 * 256 + 64, y: 1024 + 64, s: 128 }; // a flat white patch: returns and legs (tinted by vertex colour)

function fit(g, text, font, size, maxW, min = 10) {
  let s = size;
  g.font = font.replace('#', s);
  while (g.measureText(text).width > maxW && s > min) { s -= 1; g.font = font.replace('#', s); }
  return s;
}
function spaced(g, text, x, y, track, align = 'center') {
  // letter-spaced line (canvas letterSpacing is not everywhere): draw glyph by glyph
  const ws = [...text].map((c) => g.measureText(c).width);
  const total = ws.reduce((a, b) => a + b, 0) + track * (ws.length - 1);
  let cx = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  const prev = g.textAlign; g.textAlign = 'left';
  [...text].forEach((c, i) => { g.fillText(c, cx, y); cx += ws[i] + track; });
  g.textAlign = prev;
  return total;
}
function rrect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

// Five fascia layouts so a block of shops reads as different businesses, each with name > kicker > tagline hierarchy.
function drawFascia(g, x, y, w, h, brand, i) {
  const [name, tag, kick] = brand;
  const style = i % 5;
  const [bg, ink, acc] = style === 4 ? PAL[8] : PAL[(i * 3) % 8];
  g.save(); g.translate(x, y);
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  g.textBaseline = 'alphabetic';
  if (style === 0) { // accent bar left, name left-aligned (Anton), kicker + tagline in Rajdhani
    g.fillStyle = acc; g.fillRect(14, 16, 10, h - 32);
    g.fillStyle = acc; g.font = '700 17px Rajdhani'; g.textAlign = 'left'; spaced(g, kick, 40, 34, 3, 'left');
    g.fillStyle = ink; fit(g, name, '#px Anton', 54, w - 64); g.fillText(name, 38, 88);
    g.globalAlpha = 0.85; fit(g, tag, '600 #px Rajdhani', 22, w - 64); g.fillText(tag, 40, 114); g.globalAlpha = 1;
  } else if (style === 1) { // boxed: inset rule, centred Bebas name, tagline in an accent pill
    g.strokeStyle = ink; g.lineWidth = 3; g.strokeRect(10, 10, w - 20, h - 20);
    g.fillStyle = ink; g.textAlign = 'center';
    fit(g, name, '#px "Bebas Neue"', 70, w - 60); g.fillText(name, w / 2, 76);
    g.font = '700 18px Rajdhani'; const tw = Math.min(w - 80, g.measureText(tag.toUpperCase()).width + 34);
    g.fillStyle = acc; rrect(g, w / 2 - tw / 2, 86, tw, 26, 13); g.fill();
    g.fillStyle = bg; fit(g, tag.toUpperCase(), '700 #px Rajdhani', 18, tw - 24); g.fillText(tag.toUpperCase(), w / 2, 105);
  } else if (style === 2) { // monogram roundel on the left, name + tagline on the right
    const ini = name.replace(/[^A-Z0-9 ]/g, '').split(' ').filter(Boolean).slice(0, 2).map((s) => s[0]).join('');
    g.fillStyle = acc; g.beginPath(); g.arc(64, h / 2, 46, 0, Math.PI * 2); g.fill();
    g.strokeStyle = ink; g.lineWidth = 3; g.beginPath(); g.arc(64, h / 2, 38, 0, Math.PI * 2); g.stroke();
    g.fillStyle = ink; g.textAlign = 'center'; g.font = '44px Anton'; g.fillText(ini, 64, h / 2 + 16);
    g.textAlign = 'left'; fit(g, name, '#px "Bebas Neue"', 62, w - 140); g.fillText(name, 124, 72);
    g.fillStyle = acc; g.fillRect(126, 82, 60, 3);
    g.fillStyle = ink; g.globalAlpha = 0.9; fit(g, tag, '600 #px Rajdhani', 22, w - 140); g.fillText(tag, 124, 110); g.globalAlpha = 1;
  } else if (style === 3) { // marquee: bulb border, kicker / NAME / tagline stacked, all centred
    g.fillStyle = acc; for (let k = 0; k < 2; k++) for (let u = 14; u < w - 8; u += 22) { g.beginPath(); g.arc(u, k ? h - 8 : 8, 4, 0, Math.PI * 2); g.fill(); }
    for (let v = 30; v < h - 20; v += 22) for (const u of [8, w - 8]) { g.beginPath(); g.arc(u, v, 4, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = acc; g.textAlign = 'center'; g.font = '700 16px Rajdhani'; spaced(g, kick, w / 2, 34, 4);
    g.fillStyle = ink; fit(g, name, '#px Anton', 50, w - 60); g.fillText(name, w / 2, 84);
    g.globalAlpha = 0.85; fit(g, tag, 'italic 600 #px Rajdhani', 20, w - 70); g.fillText(tag, w / 2, 110); g.globalAlpha = 1;
  } else { // terminal: mono, a prompt and a comment line (tech-satire house style)
    g.fillStyle = '#22222E'; g.fillRect(0, 0, w, 22);
    for (const [k, c] of [[0, '#FF5A5F'], [1, '#F2C14E'], [2, '#2E9C7A']]) { g.fillStyle = c; g.beginPath(); g.arc(16 + k * 16, 11, 5, 0, Math.PI * 2); g.fill(); }
    g.textAlign = 'left'; g.fillStyle = ink;
    const s = fit(g, '> ' + name + '_', '#px "Share Tech Mono"', 46, w - 36); g.fillText('> ' + name + '_', 18, 76);
    g.fillStyle = acc; fit(g, '// ' + tag.toLowerCase(), '#px "Share Tech Mono"', Math.min(22, s), w - 36); g.fillText('// ' + tag.toLowerCase(), 18, 108);
  }
  g.restore();
}

function drawBlade(g, x, y, s, blade, i) {
  const [top, big, bot] = blade;
  const [bg, ink, acc] = PAL[(i * 5 + 1) % 8];
  const c = s / 2;
  g.save(); g.translate(x, y);
  g.fillStyle = PAL[(i * 5 + 1) % 8][3]; g.fillRect(0, 0, s, s); // outside the disc: never visible (geometry is round)
  g.fillStyle = bg; g.beginPath(); g.arc(c, c, c - 2, 0, Math.PI * 2); g.fill();
  g.strokeStyle = acc; g.lineWidth = 8; g.beginPath(); g.arc(c, c, c - 14, 0, Math.PI * 2); g.stroke();
  g.fillStyle = ink; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  fit(g, big, '#px Anton', 92, s - 70); g.fillText(big, c, c + 32);
  g.fillStyle = acc; g.font = '700 22px Rajdhani'; fit(g, top, '700 #px Rajdhani', 24, s - 110); spaced(g, top, c, c - 52, 2);
  g.fillStyle = ink; fit(g, bot, '700 #px Rajdhani', 20, s - 110); g.globalAlpha = 0.85; spaced(g, bot, c, c + 70, 2); g.globalAlpha = 1;
  g.restore();
}

function drawBoard(g, x, y, w, h, b, i) {
  const [brand, head, sub, cta] = b;
  const P = [PAL[5], PAL[1], PAL[3], PAL[8]][i % 4];
  const [bg, ink, acc] = P;
  g.save(); g.translate(x, y);
  // bold diagonal colour field + a brand block: an ad, not a label
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  g.fillStyle = acc; g.globalAlpha = 0.9; g.beginPath(); g.moveTo(w * 0.68, 0); g.lineTo(w, 0); g.lineTo(w, h); g.lineTo(w * 0.52, h); g.closePath(); g.fill(); g.globalAlpha = 1;
  g.textBaseline = 'alphabetic'; g.textAlign = 'left'; g.fillStyle = ink;
  fit(g, head[0], '#px Anton', 112, w * 0.62); g.fillText(head[0], 40, 132);
  fit(g, head[1], '#px Anton', 112, w * 0.62); g.fillText(head[1], 40, 244);
  g.globalAlpha = 0.9; fit(g, sub, '600 #px Rajdhani', 34, w * 0.6); g.fillText(sub, 42, 292); g.globalAlpha = 1;
  // call-to-action strip
  g.fillStyle = ink; g.fillRect(0, h - 58, w * 0.62, 58);
  g.fillStyle = bg; fit(g, cta, '#px "Share Tech Mono"', 30, w * 0.56); g.fillText(cta, 40, h - 20);
  // brand lockup on the colour field
  g.save(); g.translate(w * 0.8, h * 0.5); g.rotate(-0.08);
  g.fillStyle = bg; rrect(g, -150, -62, 300, 124, 18); g.fill();
  g.fillStyle = ink; g.textAlign = 'center'; fit(g, brand, '#px "Bebas Neue"', 84, 270); g.fillText(brand, 0, 28);
  g.restore();
  g.restore();
}

async function makeSignAtlas() {
  await loadFonts();
  const c = document.createElement('canvas');
  c.width = AW; c.height = AH;
  const g = c.getContext('2d');
  const cell = (x, y, w, h, inset = 3) => ({ u0: (x + inset) / AW, u1: (x + w - inset) / AW, v0: 1 - (y + h - inset) / AH, v1: 1 - (y + inset) / AH });
  const fascia = BRANDS.map((b, i) => {
    const x = (i % FASCIA.cols) * FASCIA.w, y = FASCIA.y0 + Math.floor(i / FASCIA.cols) * FASCIA.h;
    drawFascia(g, x, y, FASCIA.w, FASCIA.h, b, i);
    return cell(x, y, FASCIA.w, FASCIA.h);
  });
  const blades = BLADES.map((b, i) => { const x = i * BLADE.w; drawBlade(g, x, BLADE.y0, BLADE.w, b, i); return cell(x, BLADE.y0, BLADE.w, BLADE.h, 0); });
  const boards = BOARDS.map((b, i) => {
    const x = (i % BOARD.cols) * BOARD.w, y = BOARD.y0 + Math.floor(i / BOARD.cols) * BOARD.h;
    drawBoard(g, x, y, BOARD.w, BOARD.h, b, i);
    return cell(x, y, BOARD.w, BOARD.h);
  });
  g.fillStyle = '#FFFFFF'; g.fillRect(WHITE.x, WHITE.y, WHITE.s, WHITE.s);
  const white = [(WHITE.x + WHITE.s / 2) / AW, 1 - (WHITE.y + WHITE.s / 2) / AH];
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return { tex, fascia, blades, boards, white, canvas: c };
}

// ---- geometry: one merged buffer, rebuilt around the player ----
class SignGeo {
  constructor(white) { this.p = []; this.n = []; this.uv = []; this.c = []; this.gl = []; this.idx = []; this.white = white; }
  v(x, y, z, n, u, v, col, glow) { this.p.push(x, y, z); this.n.push(n[0], n[1], n[2]); this.uv.push(u, v); this.c.push(col.r, col.g, col.b); this.gl.push(glow); return this.p.length / 3 - 1; }
  // flat polygon (convex, CCW seen from +n) with per-vertex uv
  poly(pts, n, uvs, col, glow) {
    const b = this.p.length / 3;
    pts.forEach((p, k) => this.v(p[0], p[1], p[2], n, uvs[k][0], uvs[k][1], col, glow));
    for (let k = 1; k < pts.length - 1; k++) this.idx.push(b, b + k, b + k + 1);
  }
  // an extruded plate: outline `ol` (2D in the plate's (t, up) frame), front at +d/2 along n, back at -d/2
  plate(o, t, n, ol, d, face, back, edge) {
    const W = (a, b, s) => [o[0] + t[0] * a + n[0] * s, o[1] + b, o[2] + t[2] * a + n[2] * s];
    const wuv = this.white;
    // front face: lettering (or, with no `face`, plain frame colour)
    if (face) this.poly(ol.map(([a, b]) => W(a, b, d / 2)), n, ol.map(([a, b]) => face(a, b)), WHITE_C, 1);
    else this.poly(ol.map(([a, b]) => W(a, b, d / 2)), n, ol.map(() => wuv), edge, 0);
    // back face: lettering again (blades) or the frame colour (wall signs)
    const rev = [...ol].reverse();
    if (back) this.poly(rev.map(([a, b]) => W(a, b, -d / 2)), [-n[0], 0, -n[2]], rev.map(([a, b]) => back(a, b)), WHITE_C, 1);
    else this.poly(rev.map(([a, b]) => W(a, b, -d / 2)), [-n[0], 0, -n[2]], rev.map(() => wuv), edge, 0);
    // returns: the painted edge all the way round
    for (let k = 0; k < ol.length; k++) {
      const A = ol[k], B = ol[(k + 1) % ol.length];
      const ex = B[0] - A[0], ey = B[1] - A[1], l = Math.hypot(ex, ey) || 1;
      const nx = ey / l, ny = -ex / l; // outward in the (t, up) plane for a CCW outline
      const en = [t[0] * nx, ny, t[2] * nx];
      this.poly([W(A[0], A[1], -d / 2), W(B[0], B[1], -d / 2), W(B[0], B[1], d / 2), W(A[0], A[1], d / 2)], en, [wuv, wuv, wuv, wuv], edge, 0);
    }
  }
  // an axis-aligned box in the plate frame (brackets, legs, catwalks)
  box(o, t, n, a0, a1, b0, b1, s0, s1, col) {
    this.plate([o[0] + n[0] * (s0 + s1) / 2, o[1], o[2] + n[2] * (s0 + s1) / 2], t, n, [[a0, b0], [a1, b0], [a1, b1], [a0, b1]], s1 - s0, null, null, col);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aGlow', new THREE.Float32BufferAttribute(this.gl, 1));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}
const WHITE_C = new THREE.Color(1, 1, 1);
const rounded = (w, h, r, seg = 3) => {
  const out = [];
  const cs = [[w / 2 - r, h / 2 - r, 0], [-w / 2 + r, h / 2 - r, Math.PI / 2], [-w / 2 + r, -h / 2 + r, Math.PI], [w / 2 - r, -h / 2 + r, Math.PI * 1.5]];
  // CCW starting bottom-right corner arc
  for (const k of [3, 0, 1, 2]) { const [cx, cy, a0] = cs[k]; for (let s = 0; s <= seg; s++) { const a = a0 + (s / seg) * (Math.PI / 2); out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } }
  return out;
};
const circle = (r, seg = 20) => Array.from({ length: seg }, (_, k) => { const a = (k / seg) * Math.PI * 2 - Math.PI / 2; return [Math.cos(a) * r, Math.sin(a) * r]; });

// The cold-load opening view: the founder on 2nd Street's sidewalk looking up the street (mirrors src/boot/game.js: the
// street nearest (8, -84), 20 m along it, the kerb side; the chase camera 4.4 m behind, ~3.7 m above the street).
export function openingView(net) {
  const n = net.nearestEdge(8, -84, 60);
  if (!n) return null;
  const p = net.sample(n.e, 20, {});
  const rx = -p.dz, rz = p.dx, off = n.e.half + ZONE.walk;
  return { x: p.x + rx * off - p.dx * 4.4, y: p.y + 3.7, z: p.z + rz * off - p.dz * 4.4, fx: p.dx, fz: p.dz };
}

const segHit = (ax, az, bx, bz, cx, cz, dx, dz) => {
  const den = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
  if (Math.abs(den) < 1e-9) return -1;
  const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / den, u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? t : -1;
};
const inRing = (x, z, fp) => {
  let c = false;
  for (let i = 0, j = fp.length - 1; i < fp.length; j = i++) { const [xi, zi] = fp[i], [xj, zj] = fp[j]; if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c; }
  return c;
};

/**
 * A billboard for a street view: the roof board the eye at `v` ({x, y, z, fx, fz}) would read best. Candidates are
 * the same roofs as billboardSpots (6-32 m, a wall of >= 10 m within 9 m of a street) 35-140 m ahead and within 30
 * deg of the view axis; each board is turned on its roof to face the viewer (at most 55 deg off its wall, like a
 * board angled at oncoming traffic), sized up to 16 m, kept inside its roof, raised on the lowest frame that shows
 * all 9 test points of its face over every other building, and scored by apparent width x how square-on it is.
 * Returns a board spot or null.
 */
function vistaSpot(net, v) {
  let best = null;
  const near = net.footprints.filter((f) => f.h >= 6 && f.h <= 32 && Math.hypot(f.cx - v.x, f.cz - v.z) < 170);
  for (const f of near) {
    for (let i = 0; i < f.fp.length; i++) {
      const a = f.fp[i], b = f.fp[(i + 1) % f.fp.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 10) continue;
      const nx = (b[1] - a[1]) / L, nz = -(b[0] - a[0]) / L, mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
      if (net.rowClearance(mx + nx * 0.5, mz + nz * 0.5) > 9) continue;
      const ahead = (mx - v.x) * v.fx + (mz - v.z) * v.fz, side = (mx - v.x) * -v.fz + (mz - v.z) * v.fx;
      if (ahead < 35 || ahead > 140 || Math.abs(side) > ahead * Math.tan(0.52)) continue;
      // face the viewer, at most 55 deg off the wall normal
      const tx = v.x - mx, tz = v.z - mz, tl = Math.hypot(tx, tz);
      let ang = Math.atan2(tx / tl, tz / tl) - Math.atan2(nx, nz);
      ang = Math.atan2(Math.sin(ang), Math.cos(ang));
      ang = Math.max(-0.96, Math.min(0.96, ang));
      const yaw = Math.atan2(nx, nz) + ang, bx = Math.sin(yaw), bz = Math.cos(yaw);
      const w = Math.min(16, L * 0.85), h = w * (384 / 1024);
      // set in from the wall so the turned board (and its catwalk) stays over the roof
      const inset = 1.6 + (w / 2) * Math.abs(Math.sin(ang));
      const ox = mx - nx * inset, oz = mz - nz * inset;
      const ends = [-0.5, 0.5].map((k) => [ox + bz * w * k - bx * 1.0, oz - bx * w * k - bz * 1.0]);
      if (!inRing(ox, oz, f.fp) || ends.some(([x, z]) => !inRing(x, z, f.fp))) continue;
      const d = Math.hypot(ox - v.x, oz - v.z), facing = ((v.x - ox) * bx + (v.z - oz) * bz) / d;
      if (facing < 0.5) continue;
      // the lowest frame (1.4, 3 or 4.5 m of legs) that shows the whole face over the roofs in front, the eye taken
      // low (street + 2.4 m) and every other roof 1 m higher than modelled (cornices, the arm's pitch): margin
      for (const lift of [1.4, 3, 4.5]) {
        const oy = f.top + lift + h / 2;
        if (Math.atan2(oy + h / 2 - v.y, d) > 0.42) break; // above the top of the frame
        let seen = 0;
        for (const ka of [-0.45, 0, 0.45]) for (const kb of [-0.4, 0, 0.4]) {
          const X = ox + bz * w * ka, Z = oz - bx * w * ka, Y = oy + h * kb;
          let hid = false;
          for (const g of near) {
            if (g === f) continue;
            for (let j = 0; j < g.fp.length && !hid; j++) {
              const p = g.fp[j], q = g.fp[(j + 1) % g.fp.length], t = segHit(v.x, v.z, X, Z, p[0], p[1], q[0], q[1]);
              if (t >= 0 && v.y - 1.3 + (Y - v.y + 1.3) * t < g.top + 1) hid = true;
            }
            if (hid) break;
          }
          if (!hid) seen++;
        }
        if (seen < 9) continue;
        const score = (w / d) * facing / (1 + (lift - 1.4) * 0.1);
        if (!best || score > best.score) best = { score, x: ox, z: oz, y: f.top, nx: bx, nz: bz, w, lift };
        break;
      }
    }
  }
  return best;
}

/**
 * Billboard spots: on low/mid roofs whose longest wall faces a street within 9 m. About one in four such
 * buildings, never two within 70 m. `footprints` are the set-back RoadNet footprints. `views` ({x, y, z, fx, fz},
 * e.g. openingView) each get the one board they would read best (vistaSpot), turned toward them: in the downtown
 * canyon the regular roof-edge boards face across the street and sit too high to be seen from the sidewalk.
 */
export function billboardSpots(net, views = []) {
  const out = [];
  for (const v of views) {
    const s = v && vistaSpot(net, v);
    if (!s) continue;
    out.push({ x: s.x, z: s.z, y: s.y, nx: s.nx, nz: s.nz, w: s.w, lift: s.lift, id: out.length, type: 'board' });
  }
  for (const f of net.footprints) {
    if (f.h < 9 || f.h > 32) continue;
    let best = null;
    for (let i = 0; i < f.fp.length; i++) {
      const a = f.fp[i], b = f.fp[(i + 1) % f.fp.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 10 || (best && L < best.L)) continue;
      const nx = (b[1] - a[1]) / L, nz = -(b[0] - a[0]) / L; // outward for the CCW (x, z) ring
      const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
      if (net.rowClearance(mx + nx * 0.5, mz + nz * 0.5) > 9) continue;
      best = { L, mx, mz, nx, nz };
    }
    if (!best || hash01(f.seed * 7919) > 0.3) continue;
    if (out.some((o) => Math.hypot(o.x - best.mx, o.z - best.mz) < 70)) continue;
    const w = Math.min(10, best.L * 0.8);
    out.push({ x: best.mx - best.nx * 1.4, z: best.mz - best.nz * 1.4, y: f.top, nx: best.nx, nz: best.nz, w, id: out.length, type: 'board' });
  }
  return out;
}

// Fascia width (m) for a wall sign: varies by shop, deterministic.
const fasciaW = (s) => 2.8 + hash01(s.id * 17.3 + s.x * 0.37) * 1.4;

// Drop wall signs that would overlap one already kept on the same wall (props place a candidate every ~5 m and a
// fascia is up to 4.2 m wide), and blades that would hit a fascia's end. In place; returns how many were dropped.
function declutter(signs) {
  const kept = [], grid = new Map(), key = (x, z) => Math.floor(x / 8) + ':' + Math.floor(z / 8);
  let dropped = 0;
  for (const s of signs) {
    const w = s.blade ? 0.5 : fasciaW(s);
    let clash = false;
    for (let i = -1; i <= 1 && !clash; i++) for (let j = -1; j <= 1 && !clash; j++) {
      for (const o of grid.get((Math.floor(s.x / 8) + i) + ':' + (Math.floor(s.z / 8) + j)) || []) {
        if (s.nx * o.nx + s.nz * o.nz < 0.8) continue; // another wall
        const dx = s.x - o.x, dz = s.z - o.z;
        const along = Math.abs(dx * s.nz - dz * s.nx), off = Math.abs(dx * s.nx + dz * s.nz);
        if (off < 1.5 && along < (w + o._w) / 2 + 0.6 && Math.abs(s.y - o.y) < 1.2 + (s.blade || o.blade ? 1 : 0)) { clash = true; break; }
      }
    }
    if (clash) { dropped++; continue; }
    s._w = w;
    kept.push(s);
    const k = key(s.x, s.z); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(s);
  }
  signs.length = 0; signs.push(...kept);
  return dropped;
}

/** The sign layer: atlas + one merged mesh, rebuilt by build(near) with the signs around the player. */
export async function makeSignLayer(scene, signs = []) {
  declutter(signs);
  const atlas = await makeSignAtlas();
  const mat = toonMat({ map: atlas.tex, emissiveMap: atlas.tex, emissive: 0xffffff, vertexColors: true }, {
    key: 'signs2',
    hooks: {
      vertPars: 'attribute float aGlow; varying float vGlow;',
      vertBegin: 'vGlow = aGlow;',
      fragPars: 'varying float vGlow;',
      // Night glow on lettered faces only (returns, backs and legs stay dark). Scaled down by how white the texel is (its
      // lowest channel) so a pale sign face never blooms into a blank rectangle and swallows its lettering (L9).
      emissive: `{ float w = min(min(totalEmissiveRadiance.r, totalEmissiveRadiance.g), totalEmissiveRadiance.b);
        totalEmissiveRadiance *= vGlow * (0.08 + uNight * 0.95) * (1.0 - 0.55 * clamp(w, 0.0, 1.0)); }`,
    },
  });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  scene.add(mesh);
  const tmpC = new THREE.Color();
  const lerpUV = (cell, a, b, w, h, flip = false) => [flip ? cell.u1 - (a / w + 0.5) * (cell.u1 - cell.u0) : cell.u0 + (a / w + 0.5) * (cell.u1 - cell.u0), cell.v0 + (b / h + 0.5) * (cell.v1 - cell.v0)];

  function build(near) {
    const sg = new SignGeo(atlas.white);
    for (const s of near) {
      const along = [s.nz, 0, -s.nx]; // wall tangent: the viewer's right when facing the sign (+x of the lettering)
      const nrm = [s.nx, 0, s.nz];
      const hh = hash01(s.id * 17.3 + s.x * 0.37);
      if (s.type === 'board') {
        const cell = atlas.boards[s.id % atlas.boards.length];
        const w = s.w, h = w * (384 / 1024), lift = s.lift || 1.4;
        const o = [s.x, s.y + lift + h / 2, s.z];
        const frame = tmpC.set('#2A2638').clone();
        sg.plate(o, along, nrm, [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], 0.3, (a, b) => lerpUV(cell, a, b, w, h), null, frame);
        // a frame lip round the face, legs down to the roof and a catwalk
        const steel = tmpC.set('#3A3A55').clone();
        sg.box(o, along, nrm, -w / 2 - 0.12, w / 2 + 0.12, h / 2, h / 2 + 0.16, -0.2, 0.2, frame);
        sg.box(o, along, nrm, -w / 2 - 0.12, w / 2 + 0.12, -h / 2 - 0.16, -h / 2, -0.2, 0.2, frame);
        for (const lx of [-w * 0.3, w * 0.3]) sg.box(o, along, nrm, lx - 0.12, lx + 0.12, -h / 2 - lift, -h / 2, -0.6, -0.36, steel);
        sg.box(o, along, nrm, -w / 2, w / 2, -h / 2 - 0.55, -h / 2 - 0.45, 0.15, 0.95, steel);
      } else if (s.blade) {
        // projecting disc on a bracket, lettered both sides
        const cell = atlas.blades[s.id % atlas.blades.length];
        const r = 0.62, out = 0.35 + r;
        const o = [s.x + s.nx * out, s.y, s.z + s.nz * out];
        const n = [s.nz, 0, -s.nx], t = [-s.nx, 0, -s.nz]; // the disc's plane holds the wall normal; t = viewer's right
        const ring = tmpC.set(PAL[(s.id * 5 + 1) % 8][3]).clone();
        const ol = circle(r);
        sg.plate(o, t, n, ol, 0.12, (a, b) => lerpUV(cell, a, b, 2 * r, 2 * r), (a, b) => lerpUV(cell, a, b, 2 * r, 2 * r, true), ring);
        const iron = tmpC.set('#2A2638').clone();
        const wo = [s.x, s.y, s.z];
        sg.box(wo, t, n, -(out + r * 0.4), 0.0, r + 0.02, r + 0.1, -0.035, 0.035, iron); // arm from the wall over the disc (t points back at the wall)
        sg.box(wo, t, n, -0.06, 0.0, r - 0.12, r + 0.16, -0.09, 0.09, iron); // wall plate
      } else {
        // fascia: a deep box sign on the wall with a contrasting return; the face aspect follows the atlas cell (4:1),
        // width varies by shop and every third gets rounded corners
        const cell = atlas.fascia[s.id % atlas.fascia.length];
        const w = fasciaW(s), h = w / 4, d = 0.2;
        const o = [s.x + s.nx * (0.02 + d / 2), s.y, s.z + s.nz * (0.02 + d / 2)];
        const edge = tmpC.set(PAL[(s.id * 3) % 8][3]).clone();
        const ol = hh < 0.33 ? rounded(w, h, h * 0.28) : [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
        sg.plate(o, along, nrm, ol, d, (a, b) => lerpUV(cell, a, b, w, h), null, edge);
        // a dark backer plate (thin, bigger) for half of them: the sign sits on the building, not on air
        if (hh > 0.5) {
          const bo = [s.x + s.nx * 0.025, s.y, s.z + s.nz * 0.025];
          sg.plate(bo, along, nrm, [[-w / 2 - 0.14, -h / 2 - 0.12], [w / 2 + 0.14, -h / 2 - 0.12], [w / 2 + 0.14, h / 2 + 0.12], [-w / 2 - 0.14, h / 2 + 0.12]], 0.04, null, null, tmpC.set('#22222E').clone());
        }
      }
    }
    mesh.geometry.dispose();
    mesh.geometry = sg.geometry();
  }
  return { build };
}
