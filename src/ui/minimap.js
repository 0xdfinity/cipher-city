// Rotating minimap in a clean street-map style (light land, pale blocks, white streets with a soft casing, warm
// arterials, blue bay), pre-rendered once into an offscreen canvas. Per frame: the map, the route to the objective,
// icons, the player arrow and N/E/S/W on the rim (the map turns with the camera, so the letters move round it).
const X0 = -800, Z0 = -1170, W = 1600, H = 2340, S = 0.75; // px per metre in the offscreen map

// Touch hardware displays the map at ~110 CSS px, so a 344 px backing store would shrink the
// compass letters and the player arrow to ~5 px; and a rotating map gains nothing from 60 Hz.
const COARSE_POINTER = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(pointer: coarse)').matches;
const TOUCH_FRAME_MS = 1000 / 30;

const C = {
  land: '#F1EEE8', block: '#E2DDD3', blockEdge: '#D5CFC3', water: '#A8D0EC',
  casing: '#D3CCBF', road: '#FFFFFF', artCasing: '#E3C77E', arterial: '#FCE9B4',
  route: '#2F7BF5', routeCasing: '#FFFFFF', ink: '#2A2638',
};
const ARTERIAL = new Set(['primary', 'secondary', 'primary_link', 'secondary_link']);

export class Minimap {
  constructor(ctx, net, footprints, terrain) {
    this.ctx = ctx;
    const c = document.createElement('canvas');
    c.width = W * S; c.height = H * S;
    const g = c.getContext('2d');
    const px = (x) => (x - X0) * S, py = (z) => (z - Z0) * S;
    g.fillStyle = C.land; g.fillRect(0, 0, c.width, c.height);
    // the bay: the GLB's water is one flat plane under everything, so water is where the terrain dips below it
    // (the same y <= 0.15 m test the shoreline walls use); terrain triangles under that are filled blue
    if (terrain && terrain.geometry) {
      terrain.updateMatrixWorld(true);
      const pos = terrain.geometry.attributes.position, idx = terrain.geometry.index, m = terrain.matrixWorld.elements;
      const wx = (i) => m[0] * pos.getX(i) + m[4] * pos.getY(i) + m[8] * pos.getZ(i) + m[12];
      const wy = (i) => m[1] * pos.getX(i) + m[5] * pos.getY(i) + m[9] * pos.getZ(i) + m[13];
      const wz = (i) => m[2] * pos.getX(i) + m[6] * pos.getY(i) + m[10] * pos.getZ(i) + m[14];
      const n = idx ? idx.count : pos.count;
      g.fillStyle = C.water; g.strokeStyle = C.water; g.lineWidth = 1.5; g.lineJoin = 'round';
      g.beginPath();
      for (let k = 0; k < n; k += 3) {
        const a = idx ? idx.getX(k) : k, b = idx ? idx.getX(k + 1) : k + 1, d = idx ? idx.getX(k + 2) : k + 2;
        if ((wy(a) + wy(b) + wy(d)) / 3 > 0.15) continue;
        g.moveTo(px(wx(a)), py(wz(a))); g.lineTo(px(wx(b)), py(wz(b))); g.lineTo(px(wx(d)), py(wz(d))); g.closePath();
      }
      g.fill(); g.stroke(); // the stroke closes hairline seams between triangles
    }
    g.fillStyle = C.block; g.strokeStyle = C.blockEdge; g.lineWidth = 1;
    for (const f of footprints) {
      g.beginPath();
      f.fp.forEach((p, i) => { const x = px(p[0]), y = py(p[1]); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.closePath(); g.fill(); g.stroke();
    }
    // streets: casing pass, then fill pass (arterials last so they read on top at junctions)
    g.lineCap = 'round'; g.lineJoin = 'round';
    const edges = [...net.edges].sort((a, b) => ARTERIAL.has(a.cls) - ARTERIAL.has(b.cls));
    const stroke = (e, extra) => {
      g.lineWidth = Math.max(3, e.width * S * 0.95) + extra;
      g.beginPath();
      e.pts.forEach((p, i) => { const x = px(p.x), y = py(p.z); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.stroke();
    };
    for (const e of edges) { g.strokeStyle = ARTERIAL.has(e.cls) ? C.artCasing : C.casing; stroke(e, 2.5); }
    for (const e of edges) { g.strokeStyle = ARTERIAL.has(e.cls) ? C.arterial : C.road; stroke(e, 0); }
    this.map = c;
    this.range = 140; // metres shown from centre to edge
    this.minInterval = COARSE_POINTER ? TOUCH_FRAME_MS : 0;
    this.lastDraw = 0;
    if (COARSE_POINTER) this.fitBacking();
  }

  /**
   * Match the canvas backing store to the size the map is actually displayed at (CSS px x DPR,
   * capped at 2). draw() derives its scale from canvas.width, so the map still covers the same
   * range; only the fixed-size decorations (arrow, compass letters) stop being downscaled to
   * illegibility. Touch hardware only: desktop keeps the authored 344 px canvas.
   */
  fitBacking() {
    const canvas = this.ctx.canvas;
    const css = canvas.getBoundingClientRect().width;
    if (!css) return;
    const px = Math.max(96, Math.round(css * Math.min(2, window.devicePixelRatio || 1)));
    canvas.width = px;
    canvas.height = px;
  }

  draw(cx, cz, yaw, icons) {
    if (this.minInterval) {
      const now = performance.now();
      if (now - this.lastDraw < this.minInterval) return;
      this.lastDraw = now;
    }
    const g = this.ctx, w = g.canvas.width, h = g.canvas.height;
    const k = (w / 2) / this.range; // px per metre on screen
    g.save();
    g.clearRect(0, 0, w, h);
    g.fillStyle = C.land; g.fillRect(0, 0, w, h);
    g.translate(w / 2, h / 2);
    // camera heading up: forward (sin yaw, cos yaw) maps to screen up
    g.rotate(Math.PI + yaw);
    g.scale(k / S, k / S);
    g.translate(-(cx - X0) * S, -(cz - Z0) * S);
    g.drawImage(this.map, 0, 0);
    g.restore();
    const fx = Math.sin(yaw), fz = Math.cos(yaw), rx = -fz, rz = fx;
    const rel = (x, z) => { const dx = x - cx, dz = z - cz; return [(dx * rx + dz * rz) * k, -(dx * fx + dz * fz) * k]; };
    const toScreen = (x, z) => {
      let [sx, sy] = rel(x, z);
      const r = Math.hypot(sx, sy), lim = w / 2 - 10;
      const clipped = r > lim;
      if (clipped) { sx *= lim / r; sy *= lim / r; }
      return [w / 2 + sx, h / 2 + sy, clipped];
    };
    // route to the objective: a blue line with a white casing, as in a phone maps app
    const route = icons.route;
    if (route && route.length > 1) {
      g.save();
      g.beginPath(); g.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2); g.clip();
      g.lineCap = 'round'; g.lineJoin = 'round';
      g.beginPath();
      for (let i = 0; i < route.length; i++) { const [sx, sy] = rel(route[i].x, route[i].z); i ? g.lineTo(w / 2 + sx, h / 2 + sy) : g.moveTo(w / 2 + sx, h / 2 + sy); }
      g.strokeStyle = C.routeCasing; g.lineWidth = 13; g.stroke();
      g.strokeStyle = C.route; g.lineWidth = 8; g.stroke();
      g.restore();
    }
    for (const ic of icons) {
      const [x, y, clipped] = toScreen(ic.x, ic.z);
      g.fillStyle = ic.color; g.strokeStyle = C.ink; g.lineWidth = 3;
      g.beginPath();
      const s = ic.size || 8;
      if (ic.shape === 'diamond') { g.moveTo(x, y - s); g.lineTo(x + s, y); g.lineTo(x, y + s); g.lineTo(x - s, y); g.closePath(); }
      else g.arc(x, y, clipped ? s * 0.8 : s * 0.7, 0, Math.PI * 2);
      g.stroke(); g.fill();
    }
    // player arrow
    g.save(); g.translate(w / 2, h / 2); g.rotate(icons.playerRel || 0);
    g.fillStyle = C.route; g.strokeStyle = '#FFFFFF'; g.lineWidth = 4;
    g.shadowColor = 'rgba(42,38,56,.35)'; g.shadowBlur = 6;
    g.beginPath(); g.moveTo(0, -14); g.lineTo(10, 11); g.lineTo(0, 5); g.lineTo(-10, 11); g.closePath(); g.stroke(); g.shadowBlur = 0; g.fill();
    g.restore();
    // compass letters on the rim: world north is -z, east is +x
    const rr = w / 2 - 17;
    g.font = '700 22px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const [L, dx, dz] of [['N', 0, -1], ['E', 1, 0], ['S', 0, 1], ['W', -1, 0]]) {
      const sx = dx * rx + dz * rz, sy = -(dx * fx + dz * fz);
      const x = w / 2 + sx * rr, y = h / 2 + sy * rr;
      g.fillStyle = L === 'N' ? '#E5484D' : 'rgba(255,255,255,.92)';
      g.beginPath(); g.arc(x, y, 13, 0, Math.PI * 2); g.fill();
      g.fillStyle = L === 'N' ? '#FFFFFF' : '#5A5566';
      g.fillText(L, x, y + 1);
    }
  }
}
