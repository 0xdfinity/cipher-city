// Liveries for photo-textured car models (pure, Node-testable; vehicle.js calls it at load, nothing here is drawn).
//
// The ambulance's texture is a photo of a real van unfolded over a box of ~1,000 big triangles. One colour per face
// turned the photo's shading into a different grey per facet and its red stripe into a staircase. A livery model
// instead reads its texture as a few regions (white body, red livery, blue lamp, grey glass): each texel is classed,
// a 7x7 majority filter removes the photo's grain and lettering, small islands (window reflections, the text inside
// the stripe, papercraft fold lines) merge into what surrounds them, glass is closed over the bars of a blind and
// grown to its convex hull (straight-sided panes), and the red markings are never filtered away. Each region takes
// one colour (its mean over the texture), and a body triangle is cut only where two regions meet inside it
// (liveryDetail), so panels stay big, flat and softly shaded while the stripe and the windows keep straight
// outlines, for ~1,500 more triangles. The photo's black (printed tyres, grille slats, fold shadows) is body, and
// its crosses are lifted out: vehicle.js lays the crosses, grille and bumpers back on as flat geometry.
//
// The police car and the cab share a hand-painted atlas (scheme 'painted'): flat paint, blue-tinted glass, black
// background between the uv islands. Their texels class as white, paint (yellow), black, grey trim, glass, lamp red
// and roof-bar blue; the background is padded with the nearest class (faces that reach off their island no longer
// come out black); lettering, badges, checkers and stickers inside a panel merge into it (the "POLICE" door stays
// white instead of a black blob; the cab's flanks stay yellow); the thin rubber round a window becomes glass and
// window outlines are cut as finely as markings, so windows come out clean, not saw-toothed.

// VOID: a painted atlas's empty background, padded away before anything else (never in a finished map)
const LIV = { WHITE: 0, RED: 1, GLASS: 2, BLACK: 3, BLUE: 4, PAINT: 5, GREY: 6, VOID: 7 };
const NC = 8;
// islands smaller than this (texels on a 512 x 512 map) merge into their surroundings; 0 = always kept
// (photo, the ambulance: red specks of stray lettering, the cross is ~250 texels; glass: the dark specks inside the
// stripe, up to ~300, while every window is over 1,000; the photo has no black class. painted, the police car and the cab: the roof bar's red and blue pads and the lamps are kept;
// lettering goes by the enclosed rule below)
const KEEP = { photo: [1500, 40, 400, 400, 0, 0, 0, 0], painted: [150, 12, 60, 60, 12, 150, 60, 0] };
// painted liveries: an island this small (texels at 512) lying inside one paint region (>= 85 % of its border white
// or paint) merges into it whatever its class: the door's "POLICE" and badge, the cab's "TAXI" letters, checkers and
// fare sticker. Glass is exempt (windows are islands inside the black body).
const ENCLOSED = 2500;
// ...and inside black, up to this: the police boot's licence plate and the hood's chevrons, which at the cut's
// 15 cm leaves came out as ragged white stars
const ENCLOSED_DARK = 600;
const LIN = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
const lin = (c) => LIN[c];

// Texel class of a photographed livery (the ambulance): white body, red markings, blue lamp, grey glass. Its black
// is body: on this papercraft photo it is the tyres and arch shadows printed on the side views, the grille's dark
// slats and fold-line shadows, and every cut of it came out as torn black patches on the nose and sills (the grille
// and bumpers are laid on as geometry in vehicle.js instead). Black lettering merges into the panel the same way.
function photoClass(r, g, b) {
  const R = lin(r), G = lin(g), B = lin(b);
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b; // sRGB luma: window glass ~185, the shaded lower body ~210
  return R > 0.12 && R > 2.2 * G && R > 2.2 * B ? LIV.RED : B > 0.15 && B > 1.8 * R ? LIV.BLUE : y < 70 || y >= 197 ? LIV.WHITE : LIV.GLASS;
}

// Texel class of a hand-painted atlas (police car, cab: flat paint, painted shading, blue-tinted glass). Measured on
// the two atlases (sRGB): glass (59, 64, 78) and (31, 36, 48), black body (29, 29, 29), grey trim (49, 49, 49), cab
// paint (190, 115, 0), door white 175-229, lamp red (86, 6, 19), background (0, 0, 0) to (10, 10, 10).
function paintedClass(r, g, b) {
  const R = lin(r), G = lin(g), B = lin(b);
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b, sat = Math.max(r, g, b) - Math.min(r, g, b);
  if (y < 14 && sat < 12) return LIV.VOID;
  if (R > 0.03 && G < 0.2 * R && B < 0.35 * R) return LIV.RED; // lamp red (the cab's orange is G 0.33 R)
  if (B > 0.1 && B > 1.8 * R && sat > 60) return LIV.BLUE;
  if (r > 100 && r - b > 80 && g > 0.35 * r) return LIV.PAINT; // yellow / orange paint
  if (b - r >= 10 && b - g >= 6 && y > 22 && y < 150 && sat < 60) return LIV.GLASS;
  if (y >= 140 && sat < 40) return LIV.WHITE;
  return y < 42 ? LIV.BLACK : y < 140 ? LIV.GREY : LIV.WHITE;
}

/**
 * Class map of a livery texture.
 *
 * Args:
 *   d: RGBA bytes (sRGB), w x h, first row = v 0 (glTF).
 *   w, h: size in texels.
 *   scheme: 'photo' (a photo of a real vehicle: the ambulance) or 'painted' (a hand-painted atlas: police car, cab).
 * Returns:
 *   { w, h, cls: Uint8Array (an LIV class per texel), mean: per class its mean linear [r, g, b], plus: the red crosses
 *   lifted out of a photo ([{ x, y }] texel centres, painted over white; vehicle.js lays each back on as geometry) }
 */
export function liveryClasses(d, w, h, scheme = 'photo') {
  const n = w * h, raw = new Uint8Array(n), painted = scheme === 'painted';
  const classOf = painted ? paintedClass : photoClass, keepSize = KEEP[painted ? 'painted' : 'photo'];
  for (let i = 0; i < n; i++) raw[i] = classOf(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
  // the atlas's empty background (void) takes the class of the nearest painted texel, the way texture padding
  // works: the cab's boot corners and C-pillar map partly off their uv islands, onto the black background, and each
  // such face came out a black wedge
  const src = painted ? padVoid(raw, w, h) : raw;
  // 7x7 majority (a window slid along each row), ties keep the texel's own class. Red neither votes nor is voted
  // away: the filter would fill the cross's inner corners into a diamond. (The lettering inside the stripe is filled
  // by the island pass below.)
  const cls = new Uint8Array(n), cnt = new Int32Array(NC), MR = painted ? 1 : 3; // a painted atlas's marks are crisp: 3x3
  const at = (x, y) => src[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++) {
    cnt.fill(0);
    for (let dy = -MR; dy <= MR; dy++) for (let dx = -MR; dx <= MR; dx++) cnt[at(dx - 1, y + dy)]++;
    for (let x = 0; x < w; x++) {
      for (let dy = -MR; dy <= MR; dy++) { cnt[at(x - MR - 1, y + dy)]--; cnt[at(x + MR, y + dy)]++; }
      const own = src[y * w + x];
      let best = own;
      if (own !== LIV.RED) for (let c = 0; c < NC; c++) if (c !== LIV.RED && cnt[c] > cnt[best]) best = c;
      cls[y * w + x] = best;
    }
  }
  // 4-connected islands below their class's keep size take the class most common along their border; on a painted
  // atlas so does any island (not glass) of up to ENCLOSED texels lying inside white or paint. Painted: two passes,
  // so a sticker's white merges into its black outline, then the outline into the paint round it.
  const seen = new Uint8Array(n), stack = new Int32Array(n), members = new Int32Array(n), border = new Int32Array(NC), scale = n / (512 * 512);
  for (let pass = 0; pass < (painted ? 2 : 1); pass++) {
    seen.fill(0);
    for (let s = 0; s < n; s++) {
      if (seen[s]) continue;
      const c = cls[s];
      let top = 0, len = 0;
      stack[top++] = s; seen[s] = 1; border.fill(0);
      const visit = (j) => {
        if (cls[j] !== c) border[cls[j]]++;
        else if (!seen[j]) { seen[j] = 1; stack[top++] = j; }
      };
      while (top) {
        const i = stack[--top], x = i % w;
        members[len++] = i;
        if (x > 0) visit(i - 1);
        if (x < w - 1) visit(i + 1);
        if (i >= w) visit(i - w);
        if (i < n - w) visit(i + w);
      }
      let to = -1, tot = 0; // to stays -1 for an island with no neighbours (a one-class texture)
      for (let k = 0; k < NC; k++) { tot += border[k]; if (border[k] && (to < 0 || border[k] > border[to])) to = k; }
      if (to < 0) continue;
      const small = keepSize[c] > 0 && len < keepSize[c] * scale;
      // (lamps and the roof bar's pads are red and blue inside black: kept)
      const mark = c === LIV.RED || c === LIV.BLUE;
      const limit = to === LIV.WHITE || to === LIV.PAINT || (to === LIV.GLASS && !mark) ? ENCLOSED : to === LIV.BLACK && !mark ? ENCLOSED_DARK : 0;
      const enclosed = painted && c !== LIV.GLASS && border[to] >= 0.85 * tot && len < limit * scale;
      if (small || enclosed) for (let q = 0; q < len; q++) cls[members[q]] = to;
    }
  }
  // glass closed over gaps up to 2 * GR texels (dilate, then erode, a square of radius GR): the bars of a window's
  // blind and the notches a reflection bites into its edge become glass; markings are never covered
  const GR = 3, box = (m, R = GR) => boxCount(m, w, h, R);
  const isGlass = new Uint8Array(n), grown = new Uint8Array(n);
  if (painted) {
    // the thin dark rubber between a window and the paint becomes glass: three regions in a 2-4 texel band can't
    // be cut cleanly, and the window outlines came out as black saw teeth
    for (let i = 0; i < n; i++) isGlass[i] = cls[i] === LIV.GLASS ? 1 : 0;
    const paint = new Uint8Array(n);
    for (let i = 0; i < n; i++) paint[i] = cls[i] === LIV.PAINT || cls[i] === LIV.WHITE ? 1 : 0;
    const ng = box(isGlass, 2), np = box(paint, 3);
    for (let i = 0; i < n; i++) if ((cls[i] === LIV.BLACK || cls[i] === LIV.GREY) && ng[i] > 0 && np[i] > 0) cls[i] = LIV.GLASS;
  }
  for (let i = 0; i < n; i++) isGlass[i] = cls[i] === LIV.GLASS ? 1 : 0;
  const near = box(isGlass);
  for (let i = 0; i < n; i++) grown[i] = near[i] > 0 && cls[i] !== LIV.RED && cls[i] !== LIV.BLUE ? 1 : 0;
  const keep = box(grown);
  for (let y = 0; y < h; y++) {
    const ny = Math.min(h, y + GR + 1) - Math.max(0, y - GR);
    for (let x = 0; x < w; x++) if (grown[y * w + x] && keep[y * w + x] === ny * (Math.min(w, x + GR + 1) - Math.max(0, x - GR))) cls[y * w + x] = LIV.GLASS;
  }
  let plus = [];
  if (!painted) { hullFill(cls, w, h, LIV.GLASS, 200 * scale); plus = redrawMarkings(cls, w, h, scale); }
  // one colour per class: the mean of the texels it covers that were that class to begin with (the photo's shading
  // averages out; the pink blur round the red doesn't wash out the red)
  const sum = Array.from({ length: NC }, () => [0, 0, 0, 0]);
  for (let i = 0; i < n; i++) { if (raw[i] !== cls[i]) continue; const e = sum[cls[i]]; e[0] += lin(d[i * 4]); e[1] += lin(d[i * 4 + 1]); e[2] += lin(d[i * 4 + 2]); e[3]++; }
  return { w, h, cls, plus, mean: sum.map((e) => (e[3] ? [e[0] / e[3], e[1] / e[3], e[2] / e[3]] : [1, 0, 1])) };
}

// Per texel: how many texels of m (0/1, w x h) lie in the square of radius R round it (summed-area table).
function boxCount(m, w, h, R) {
  const n = w * h, I = new Int32Array((w + 1) * (h + 1)), out = new Int32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0, run = 0; x < w; x++) { run += m[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + run; }
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1);
      out[y * w + x] = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
    }
  }
  return out;
}

// A copy of the class map with every VOID texel given the class of its nearest non-void texel (breadth-first from
// all painted texels at once, 4-connected).
function padVoid(raw, w, h) {
  const n = w * h, out = Uint8Array.from(raw), queue = new Int32Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) if (raw[i] !== LIV.VOID) queue[tail++] = i;
  if (!tail) return out;
  while (head < tail) {
    const i = queue[head++], x = i % w, c = out[i];
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < n - w ? i + w : -1]) {
      if (j >= 0 && out[j] === LIV.VOID) { out[j] = c; queue[tail++] = j; }
    }
  }
  return out;
}

/**
 * Each island of class c (at least minSize texels) grown to its convex hull, over white only (in place). A photo's
 * windows are blobs: the frame's shadow and reflections bite notches into their edges and round their corners, and
 * the cut followed every notch, so the van's windows came out jagged. Their hulls are the straight-sided panes.
 *
 * Args:
 *   cls: class per texel (modified).
 *   w, h: map size.
 *   c: the class to fill (glass).
 *   minSize: smaller islands are left as they are.
 */
function hullFill(cls, w, h, c, minSize) {
  const n = w * h, seen = new Uint8Array(n), stack = new Int32Array(n);
  const isles = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || cls[s] !== c) continue;
    const pts = [];
    let top = 0, len = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack[top++] = s; seen[s] = 1;
    while (top) {
      const i = stack[--top], x = i % w, y = (i - x) / w;
      len++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      // only texels on the island's edge can be hull corners; their four corners bound the island exactly
      let edge = false;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < n - w ? i + w : -1]) {
        if (j < 0 || cls[j] !== c) edge = true;
        else if (!seen[j]) { seen[j] = 1; stack[top++] = j; }
      }
      if (edge) pts.push([x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]);
    }
    if (len >= minSize) isles.push({ hull: convexHull(pts), x0, x1, y0, y1 });
  }
  for (const { hull, x0, x1, y0, y1 } of isles) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x;
        if (cls[i] !== LIV.WHITE) continue;
        let inside = true; // texel centre left of every counter-clockwise hull edge
        for (let k = 0; k < hull.length && inside; k++) {
          const [ax, ay] = hull[k], [bx, by] = hull[(k + 1) % hull.length];
          inside = (bx - ax) * (y + 0.5 - ay) - (by - ay) * (x + 0.5 - ax) >= 0;
        }
        if (inside) cls[i] = c;
      }
    }
  }
}

// Convex hull of 2-D points, counter-clockwise (Andrew's monotone chain).
function convexHull(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], hi = [];
  for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

/**
 * The red markings cleaned up (in place, after the region passes). A long red island (the stripes) gets a 7x7
 * red/not-red majority, which straightens its notched edges without touching anything else. A red island shaped like
 * a plus (squarish box, filled centre, empty corners) is lifted out, painted over white, and returned: the photo's
 * cross sits where the side panel's uv folds, and any cut of it, even redrawn exact in texels, came out on the van as
 * a torn smear; vehicle.js lays it back on as a flat geometric plus. Other red (the "03" numbers) stays as it is.
 *
 * Args:
 *   cls: class per texel (modified).
 *   w, h: map size.
 *   scale: texel count relative to a 512 x 512 map.
 * Returns:
 *   the lifted crosses, [{ x, y }] (texel coordinates of each centre).
 */
function redrawMarkings(cls, w, h, scale) {
  const n = w * h, seen = new Uint8Array(n), stack = new Int32Array(n);
  const isles = [], plus = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || cls[s] !== LIV.RED) continue;
    const members = [];
    let top = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack[top++] = s; seen[s] = 1;
    while (top) {
      const i = stack[--top], x = i % w, y = (i - x) / w;
      members.push(i);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < n - w ? i + w : -1]) {
        if (j >= 0 && !seen[j] && cls[j] === LIV.RED) { seen[j] = 1; stack[top++] = j; }
      }
    }
    isles.push({ members, x0, x1, y0, y1 });
  }
  const redIn = (ax, ay, bx, by) => { // red share of the texel box [ax, bx) x [ay, by)
    let r = 0, t = 0;
    for (let y = Math.max(0, Math.floor(ay)); y < Math.min(h, Math.ceil(by)); y++) {
      for (let x = Math.max(0, Math.floor(ax)); x < Math.min(w, Math.ceil(bx)); x++) { t++; if (cls[y * w + x] === LIV.RED) r++; }
    }
    return t ? r / t : 0;
  };
  for (const { members, x0, x1, y0, y1 } of isles) {
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, len = members.length;
    if (len >= 1500 * scale) {
      // stripe: 7x7 majority of red vs not red over its box; a texel turned away from red takes white
      const MR = 3, ax = Math.max(0, x0 - MR), bx = Math.min(w - 1, x1 + MR), ay = Math.max(0, y0 - MR), by = Math.min(h - 1, y1 + MR);
      const set = [];
      for (let y = ay; y <= by; y++) {
        for (let x = ax; x <= bx; x++) {
          const c = cls[y * w + x];
          if (c !== LIV.RED && c !== LIV.WHITE) continue;
          const red = redIn(x - MR, y - MR, x + MR + 1, y + MR + 1) > 0.5;
          if (red !== (c === LIV.RED)) set.push([y * w + x, red ? LIV.RED : LIV.WHITE]);
        }
      }
      for (const [i, c] of set) cls[i] = c;
      continue;
    }
    if (len < 60 * scale || bw / bh < 0.5 || bw / bh > 2) continue; // uv scale differs per panel: boxes are not square
    const t3x = bw / 3, t3y = bh / 3;
    const centre = redIn(x0 + t3x, y0 + t3y, x0 + 2 * t3x, y0 + 2 * t3y);
    const corners = (redIn(x0, y0, x0 + t3x, y0 + t3y) + redIn(x0 + 2 * t3x, y0, x1 + 1, y0 + t3y)
      + redIn(x0, y0 + 2 * t3y, x0 + t3x, y1 + 1) + redIn(x0 + 2 * t3x, y0 + 2 * t3y, x1 + 1, y1 + 1)) / 4;
    if (centre < 0.7 || corners > 0.2) continue; // not a plus (digits have an open centre or filled corners)
    for (const i of members) cls[i] = LIV.WHITE;
    plus.push({ x: (x0 + x1 + 1) / 2, y: (y0 + y1 + 1) / 2 });
  }
  return plus;
}

// Distance (texels) from every texel to the nearest texel of class c, exact (two 1-D squared-distance passes,
// Felzenszwalb & Huttenlocher). Kept on the map: liveryDetail cuts triangles where two of these are equal.
function classDistance(m, c) {
  m.dist = m.dist || [];
  if (m.dist[c]) return m.dist[c];
  const { w, h, cls } = m, INF = 1e12, f = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) f[i] = cls[i] === c ? 0 : INF;
  const N = Math.max(w, h), g = new Float64Array(N), out = new Float64Array(N), v = new Int32Array(N), z = new Float64Array(N + 1);
  const pass = (n) => { // lower envelope of the parabolas over g[0..n) -> out
    let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s;
      while ((s = (g[q] + q * q - (g[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])) <= z[k]) k--;
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; out[q] = (q - v[k]) * (q - v[k]) + g[v[k]]; }
  };
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) g[x] = f[y * w + x]; pass(w); for (let x = 0; x < w; x++) f[y * w + x] = out[x]; }
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) g[y] = f[y * w + x]; pass(h); for (let y = 0; y < h; y++) f[y * w + x] = out[y]; }
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = Math.sqrt(Math.min(f[i], 4 * N * N));
  return (m.dist[c] = d);
}

/**
 * Livery triangles. Each textured triangle takes the colour of the region it lies in. One that straddles two regions
 * is cut along their border: the border is where the distances to the two regions are equal, so the cut runs
 * through the points on its edges where that difference changes sign, a straight line that the neighbouring
 * triangles continue (the stripe's edges come out straight, not stepped). Error is judged in square metres, not as a
 * share of the triangle, so a big panel is as exact as a small one: a triangle stays whole when what its other regions
 * cover is under leafArea, a cut is kept when it puts under cutArea on the wrong side, and otherwise (three regions,
 * or the border bends inside it: the cross, window corners) it is halved across its longest edge, down to minEdge
 * (markEdge where the red or blue markings are involved), where it takes its main region.
 *
 * Args:
 *   src: { P, N, C (per vertex, 3 floats), K (per vertex aKind), UV (per vertex, 2 floats), T (per triangle: index
 *     into maps, or -1 for untextured) } of a non-indexed triangle soup; normals already smoothed.
 *   maps: livery maps from liveryClasses, each with `uvm` (the texture's 3x3 uv transform, column-major elements).
 *   opts: { leafArea (m2, default 0.0016), cutArea (m2, 0.0025), markCut (m2, 0.0005: cutArea where the red or blue markings are
 *     involved, so the cross keeps square inner corners instead of a star's diagonals), markLeaf (m2, 0.0002: leafArea
 *     there), minEdge (m, 0.15), markEdge (m, 0.05), kinds: aKinds
 *     left whole (lights), default [3, 4, 5], glassMinY: below this height grey is body, not glass (a photo's shaded
 *     sills and arches), tail: { z, x } red facing backward behind z and outside |x| becomes tail lamp (aKind 4), screen:
 *     (centroid, unit normal) => true for a triangle that is windscreen whatever the photo shows there (the photo's
 *     windscreen is a white sky reflection with a black wiper band), plain: (centroid, unit normal) => true for a
 *     triangle that takes no markings (its red is white: the photo's stray numbers), glassFine: window outlines cut as finely as the
 *     markings (a painted atlas: its windows are crisp, and at minEdge their frames came out as saw teeth) }.
 * Returns:
 *   { P, N, C, K } (Float32Arrays) and `counts` (triangles per LIV class).
 */
export function liveryDetail(src, maps, opts = {}) {
  const leafArea = opts.leafArea ?? 0.0016, cutArea = opts.cutArea ?? 0.0025, markCut = opts.markCut ?? 0.0005, markLeaf = opts.markLeaf ?? 0.0002, minEdge = opts.minEdge ?? 0.15, markEdge = opts.markEdge ?? 0.05;
  const whole = new Set(opts.kinds ?? [3, 4, 5]), glassMinY = opts.glassMinY;
  const markSet = new Set(opts.glassFine ? [LIV.RED, LIV.BLUE, LIV.GLASS] : [LIV.RED, LIV.BLUE]);
  const P = [], N = [], C = [], K = [], counts = new Array(NC).fill(0);
  const cnt = new Int32Array(NC);
  const vtx = (i) => ({
    p: [src.P[i * 3], src.P[i * 3 + 1], src.P[i * 3 + 2]], n: [src.N[i * 3], src.N[i * 3 + 1], src.N[i * 3 + 2]],
    uv: [src.UV[i * 2], src.UV[i * 2 + 1]],
  });
  const lerp = (a, b, s) => {
    const n = [0, 1, 2].map((q) => a.n[q] + (b.n[q] - a.n[q]) * s), l = Math.hypot(...n) || 1;
    return { p: [0, 1, 2].map((q) => a.p[q] + (b.p[q] - a.p[q]) * s), n: n.map((x) => x / l), uv: [0, 1].map((q) => a.uv[q] + (b.uv[q] - a.uv[q]) * s) };
  };
  const tail = opts.tail;
  const emit = (m, vs, c, k) => {
    const col = m.mean[c];
    let kk = c === LIV.GLASS ? 2 : k;
    // tail lamps: the red that faces backward on the tail (the lamp strips), cut to their outline like any marking
    // at the outer corners (the ambulance's "03" on the rear door is red too, and is not a lamp)
    if (tail && c === LIV.RED && (vs[0].p[2] + vs[1].p[2] + vs[2].p[2]) / 3 < tail.z && Math.abs(vs[0].p[0] + vs[1].p[0] + vs[2].p[0]) / 3 > tail.x
      && (vs[0].n[2] + vs[1].n[2] + vs[2].n[2]) / 3 < -0.35) kk = 4;
    for (const v of vs) { P.push(...v.p); N.push(...v.n); C.push(...col); K.push(kk); }
    counts[c]++;
  };
  const texel = (m, v) => { // uv -> continuous texel coordinates
    const e = m.uvm, u = e[0] * v.uv[0] + e[3] * v.uv[1] + e[6], w = e[1] * v.uv[0] + e[4] * v.uv[1] + e[7];
    return [u * m.w, w * m.h];
  };
  const below = (y) => glassMinY !== undefined && y < glassMinY;
  let plain = false; // this source triangle takes no markings (opts.plain): its red is white
  // texel classes over the triangle on a barycentric grid about 1.5 texels apart (grey below glassMinY is body)
  const tally = (m, vs) => {
    const px = vs.map((v) => texel(m, v));
    const L = Math.max(Math.hypot(px[1][0] - px[0][0], px[1][1] - px[0][1]), Math.hypot(px[2][0] - px[1][0], px[2][1] - px[1][1]), Math.hypot(px[0][0] - px[2][0], px[0][1] - px[2][1]));
    const s = Math.min(96, Math.max(2, Math.ceil(L / 1.5)));
    cnt.fill(0);
    for (let i = 0; i <= s; i++) {
      for (let j = 0; j <= s - i; j++) {
        const a = i / s, b = j / s, c = 1 - a - b;
        let x = px[0][0] * a + px[1][0] * b + px[2][0] * c, y = px[0][1] * a + px[1][1] * b + px[2][1] * c;
        x = ((Math.floor(x) % m.w) + m.w) % m.w; y = ((Math.floor(y) % m.h) + m.h) % m.h;
        const k = m.cls[y * m.w + x];
        cnt[(k === LIV.GLASS && below(vs[0].p[1] * a + vs[1].p[1] * b + vs[2].p[1] * c)) || (k === LIV.RED && plain) ? LIV.WHITE : k]++;
      }
    }
    let tot = 0;
    for (let c = 0; c < NC; c++) tot += cnt[c];
    const order = [...Array(NC).keys()].sort((a, b) => cnt[b] - cnt[a]);
    return { a: order[0], b: order[1], fa: cnt[order[0]] / tot, fb: cnt[order[1]] / tot };
  };
  // distance to the nearest texel of any class in `set`, bilinear at a vertex
  const dist = (m, set, v) => {
    const [tx, ty] = texel(m, v), x = tx - 0.5, y = ty - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const at = (xx, yy) => {
      const i = (((yy % m.h) + m.h) % m.h) * m.w + (((xx % m.w) + m.w) % m.w);
      let d = Infinity;
      for (const c of set) d = Math.min(d, classDistance(m, c)[i]);
      return d;
    };
    return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
  };
  // the A/B cut of a triangle (fa: A's share of the two, ar: its area), or null if the border doesn't cross it or the
  // straight cut puts more than cutArea on the wrong side (the border bends inside it)
  const cut = (m, vs, A, B, fa, ar, any = false) => { // any: keep the straight cut whatever it misplaces
    const low = below((vs[0].p[1] + vs[1].p[1] + vs[2].p[1]) / 3);
    const set = (c) => (c === LIV.WHITE ? [LIV.WHITE, ...(low ? [LIV.GLASS] : []), ...(plain ? [LIV.RED] : [])] : [c]);
    const sA = set(A), sB = set(B);
    const s = vs.map((v) => dist(m, sB, v) - dist(m, sA, v)); // > 0: on A's side
    const pos = s.map((x) => x >= 0), nPos = pos.filter(Boolean).length;
    if (nPos === 0 || nPos === 3) return null;
    const lone = pos.findIndex((p) => (nPos === 1 ? p : !p));
    const L = vs[lone], U = vs[(lone + 1) % 3], W = vs[(lone + 2) % 3];
    const sL = s[lone], tU = sL / (sL - s[(lone + 1) % 3]), tW = sL / (sL - s[(lone + 2) % 3]);
    const cL = pos[lone] ? A : B, cO = pos[lone] ? B : A;
    const isMark = (c) => markSet.has(c);
    if (!any && Math.abs((cL === A ? tU * tW : 1 - tU * tW) - fa) * ar > (isMark(A) || isMark(B) ? markCut : cutArea)) return null;
    const LU = lerp(L, U, tU), LW = lerp(L, W, tW);
    return [[[L, LU, LW], cL], [[LU, U, W], cO], [[LU, W, LW], cO]];
  };
  const area = (vs) => {
    const [a, b, c] = vs.map((v) => v.p), u = [0, 1, 2].map((q) => b[q] - a[q]), w = [0, 1, 2].map((q) => c[q] - a[q]);
    return Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
  };
  const split = (m, vs, k, depth) => {
    const { a, b, fa, fb } = tally(m, vs), ar = area(vs);
    const mark = markSet.has(a) || markSet.has(b); // markings keep a finer outline
    // what the other regions cover is too small to see (along a marking's edge a 16 cm2 sliver painted over is a
    // visible tooth: the stripe came out saw-edged)
    if ((1 - fa) * ar <= (mark ? markLeaf : leafArea)) { emit(m, vs, a, k); return; }
    const len = [0, 1, 2].map((q) => { const p = vs[q].p, r = vs[(q + 1) % 3].p; return Math.hypot(r[0] - p[0], r[1] - p[1], r[2] - p[2]); });
    const q = len.indexOf(Math.max(...len));
    // a leaf (smallest size, or a facet of a small detailed part such as the roof lamp) still takes the straight cut
    // when there is one: a leaf painted in its main region alone left a saw-tooth along the stripe and the cross
    const leaf = len[q] < markEdge || len[q] < (mark ? markEdge : minEdge) || depth >= 16;
    if (leaf || (1 - fa - fb) * ar <= leafArea) {
      const parts = cut(m, vs, a, b, fa / (fa + fb), ar, leaf);
      if (parts) { for (const [t, c] of parts) emit(m, t, c, k); return; }
    }
    if (leaf) { emit(m, vs, a, k); return; }
    const A = vs[q], B = vs[(q + 1) % 3], D = vs[(q + 2) % 3], ab = lerp(A, B, 0.5);
    split(m, [A, ab, D], k, depth + 1);
    split(m, [ab, B, D], k, depth + 1);
  };
  const tris = src.P.length / 9;
  for (let t = 0; t < tris; t++) {
    const k = src.K[t * 3], ti = src.T[t];
    if (ti < 0 || whole.has(k)) {
      for (let c = 0; c < 3; c++) {
        const i = t * 3 + c;
        P.push(src.P[i * 3], src.P[i * 3 + 1], src.P[i * 3 + 2]); N.push(src.N[i * 3], src.N[i * 3 + 1], src.N[i * 3 + 2]);
        C.push(src.C[i * 3], src.C[i * 3 + 1], src.C[i * 3 + 2]); K.push(src.K[i]);
      }
      continue;
    }
    const vs = [vtx(t * 3), vtx(t * 3 + 1), vtx(t * 3 + 2)];
    if (opts.screen) {
      const c = [0, 1, 2].map((q) => (vs[0].p[q] + vs[1].p[q] + vs[2].p[q]) / 3), nn = [0, 1, 2].map((q) => vs[0].n[q] + vs[1].n[q] + vs[2].n[q]), l = Math.hypot(...nn) || 1;
      if (opts.screen(c, nn.map((x) => x / l))) { emit(maps[ti], vs, LIV.GLASS, k); continue; }
    }
    if (opts.plain) {
      const c = [0, 1, 2].map((q) => (vs[0].p[q] + vs[1].p[q] + vs[2].p[q]) / 3), nn = [0, 1, 2].map((q) => vs[0].n[q] + vs[1].n[q] + vs[2].n[q]), l = Math.hypot(...nn) || 1;
      plain = opts.plain(c, nn.map((x) => x / l));
    }
    split(maps[ti], vs, k, 0);
  }
  return { P: Float32Array.from(P), N: Float32Array.from(N), C: Float32Array.from(C), K: Float32Array.from(K), counts };
}

