// City-wide pedestrian NavMesh (Yuka) from public/assets/nav/ped-navmesh.json, which tools/navmesh.mjs generates
// from streets.json + paths.json + buildings.json (sidewalks, plazas and crossings; off carriageways and building
// footprints). Pure data, no rendering: testable in Node.
//
// Yuka's own NavMesh.fromPolygons pairs edges with an O(n^2) scan and merges / indexes regions with indexOf and
// splice, which would hang the browser on 80,000 regions. So the half-edge structure, portal twins, navigation
// graph and spatial index are built here with hash maps, and Yuka's findPath (A* over regions + funnel) runs on
// the result unchanged. The mesh is flat (y = 0): paths are 2D; walkers keep their own ground height.
import { NavMesh, Polygon, Vector3, NavNode, NavEdge, CellSpacePartitioning, Corridor } from 'yuka';
import { MinHeap } from '../utils/heap.js';

class PedNavMesh extends NavMesh {
  // Yuka looks regions up with regions.indexOf (O(n) per call); each region carries its index instead
  getNodeIndex(region) { return region.ni; }
}

/**
 * Builds the Yuka NavMesh from the generated rectangles.
 *
 * Each rectangle becomes one convex region. A rectangle's sides also carry the corners of its neighbours that lie
 * on them (T-junctions), so two neighbours always share exactly one whole edge: that edge is their portal, and the
 * funnel can use all of it.
 *
 * Args:
 *   data: parsed ped-navmesh.json ({ cell, x0, z0, rects: flat [i, j, w, h, ...] in cells }).
 *
 * Returns:
 *   PedNavMesh with regions, navigation graph and spatial index ready for findPath.
 */
export function buildPedNavMesh(data) {
  const { cell, x0, z0, rects } = data;
  const n = rects.length / 4;
  // corners of every rectangle, grouped by the grid line they sit on (vertical lines by i, horizontal by j)
  const vLines = new Map(), hLines = new Map();
  const add = (m, k, v) => { let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(v); };
  for (let r = 0; r < n; r++) {
    const i = rects[r * 4], j = rects[r * 4 + 1], w = rects[r * 4 + 2], h = rects[r * 4 + 3];
    for (const [a, b] of [[i, j], [i, j + h], [i + w, j], [i + w, j + h]]) { add(vLines, a, b); add(hLines, b, a); }
  }
  for (const m of [vLines, hLines]) for (const [k, a] of m) m.set(k, [...new Set(a)].sort((p, q) => p - q));
  // values of sorted `a` strictly between lo and hi (binary search for the start)
  const between = (a, lo, hi) => {
    let L = 0, H = a.length;
    while (L < H) { const M = (L + H) >> 1; if (a[M] <= lo) L = M + 1; else H = M; }
    const out = [];
    for (let k = L; k < a.length && a[k] < hi; k++) out.push(a[k]);
    return out;
  };
  const verts = new Map(); // grid point key -> shared Vector3
  const vkey = (i, j) => i * 100003 + j;
  const vert = (i, j) => { const k = vkey(i, j); let v = verts.get(k); if (!v) { v = new Vector3(x0 + i * cell, 0, z0 + j * cell); v.k = k; verts.set(k, v); } return v; };

  const nav = new PedNavMesh();
  const regions = nav.regions;
  const open = new Map(); // 'tail>head' -> half-edge still waiting for its twin
  for (let r = 0; r < n; r++) {
    const i = rects[r * 4], j = rects[r * 4 + 1], w = rects[r * 4 + 2], h = rects[r * 4 + 3];
    // contour in Yuka's winding for x/z ("convex" = leftOn for every corner): (i,j) -> (i,j+h) -> (i+w,j+h) -> (i+w,j)
    const pts = [vert(i, j)];
    for (const b of between(vLines.get(i), j, j + h)) pts.push(vert(i, b));
    pts.push(vert(i, j + h));
    for (const a of between(hLines.get(j + h), i, i + w)) pts.push(vert(a, j + h));
    pts.push(vert(i + w, j + h));
    for (const b of between(vLines.get(i + w), j, j + h).reverse()) pts.push(vert(i + w, b));
    pts.push(vert(i + w, j));
    for (const a of between(hLines.get(j), i, i + w).reverse()) pts.push(vert(a, j));
    const poly = new Polygon().fromContour(pts);
    // the first three contour points can be collinear (T-junction vertices): set the plane directly, flat at y = 0
    poly.plane.normal.set(0, 1, 0); poly.plane.constant = 0;
    poly.ni = r;
    // the rectangle's bounds, for pedRegionNear's quick test
    poly.x0 = x0 + i * cell; poly.x1 = x0 + (i + w) * cell; poly.z0 = z0 + j * cell; poly.z1 = z0 + (j + h) * cell;
    poly.computeCentroid();
    regions.push(poly);
    let e = poly.edge;
    do {
      const tail = e.prev.vertex.k, head = e.vertex.k;
      const twin = open.get(`${head}>${tail}`);
      if (twin) { e.linkOpponent(twin); open.delete(`${head}>${tail}`); } else open.set(`${tail}>${head}`, e);
      e = e.next;
    } while (e !== poly.edge);
  }
  // border edges (no twin) for Yuka's clampMovement
  for (const e of open.values()) nav._borderEdges.push(e);

  // navigation graph: one node per region at its centroid, an edge per shared portal, cost = centroid distance
  const graph = nav.graph;
  for (const poly of regions) graph.addNode(new NavNode(poly.ni, poly.centroid));
  for (const poly of regions) {
    let e = poly.edge;
    do {
      if (e.twin) graph.addEdge(new NavEdge(poly.ni, e.twin.polygon.ni, poly.centroid.distanceTo(e.twin.polygon.centroid)));
      e = e.next;
    } while (e !== poly.edge);
  }

  // spatial index (20 m cells, centred on the origin as Yuka's CellSpacePartitioning is), filled from each
  // region's bounds directly: Yuka's addPolygon tests every region against every cell
  const xMax = Math.max(Math.abs(x0), Math.abs(x0 + data.nx * cell)) + 1, zMax = Math.max(Math.abs(z0), Math.abs(z0 + data.nz * cell)) + 1;
  const W = 2 * xMax, D = 2 * zMax, cx = Math.ceil(W / 20), cz = Math.ceil(D / 20);
  const index = new CellSpacePartitioning(W, 10, D, cx, 1, cz);
  const ci = (x, size, count) => Math.min(count - 1, Math.max(0, Math.floor((count * (x + size / 2)) / size)));
  for (let r = 0; r < n; r++) {
    const i = rects[r * 4], j = rects[r * 4 + 1], w = rects[r * 4 + 2], h = rects[r * 4 + 3];
    const a0 = ci(x0 + i * cell, W, cx), a1 = ci(x0 + (i + w) * cell, W, cx), b0 = ci(z0 + j * cell, D, cz), b1 = ci(z0 + (j + h) * cell, D, cz);
    for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) index.cells[a * cz + b].add(regions[r]);
  }
  nav.spatialIndex = index;
  return nav;
}

/**
 * Shortest walking path on the mesh between two points (y ignored), as [{x, z}, ...], or null when either end is
 * off the mesh, the two are not connected, or (maxExpand) the search gave up.
 *
 * The same search Yuka's NavMesh.findPath runs (A* over regions, centroid-distance costs, straight-line heuristic,
 * then the funnel over the portals), but over typed arrays and the half-edge twins directly: Yuka's AStar keeps
 * Maps of graph objects, which on this 87,000-region mesh took up to 15 ms for a 25-80 m walk (measured in Node,
 * p95 3 ms). maxExpand caps the regions expanded, so a goal behind a long detour fails fast instead of spiking a
 * frame; the crowd asks for a nearer goal instead.
 */
export function findPedPath(nav, ax, az, bx, bz, maxExpand = Infinity) {
  const from = new Vector3(ax, 0, az), to = new Vector3(bx, 0, bz);
  const ra = nav.getRegionForPoint(from, 0.01), rb = nav.getRegionForPoint(to, 0.01);
  if (!ra || !rb) return null;
  if (ra === rb) return [{ x: ax, z: az }, { x: bx, z: bz }];
  const R = nav.regions, n = R.length;
  // per-search scratch, reset only where touched
  const S = nav._astar ||= { g: new Float64Array(n).fill(Infinity), via: new Array(n).fill(null), closed: new Uint8Array(n), touched: [] };
  const { g, via, closed, touched } = S;
  const h = (r) => Math.hypot(r.centroid.x - bx, r.centroid.z - bz);
  const heap = new MinHeap();
  g[ra.ni] = 0; touched.push(ra.ni); heap.push(h(ra), ra);
  let found = false, expanded = 0;
  while (heap.size) {
    const r = heap.pop()[1];
    if (closed[r.ni]) continue;
    if (r === rb) { found = true; break; }
    closed[r.ni] = 1;
    if (++expanded > maxExpand) break;
    let e = r.edge;
    do {
      const tw = e.twin;
      if (tw) {
        const q = tw.polygon, ng = g[r.ni] + Math.hypot(q.centroid.x - r.centroid.x, q.centroid.z - r.centroid.z);
        if (!closed[q.ni] && ng < g[q.ni]) {
          if (g[q.ni] === Infinity) touched.push(q.ni);
          g[q.ni] = ng; via[q.ni] = e; heap.push(ng + h(q), q);
        }
      }
      e = e.next;
    } while (e !== r.edge);
  }
  let out = null;
  if (found) {
    // portals back from the goal: the edge of the previous region leading in (left = its origin, right = its head,
    // as Yuka's _getPortalEdge), then Yuka's funnel
    const portals = [];
    for (let r = rb; r !== ra;) { const e = via[r.ni]; portals.push(e); r = e.polygon; }
    const corridor = new Corridor();
    corridor.push(from, from);
    for (let i = portals.length - 1; i >= 0; i--) corridor.push(portals[i].prev.vertex, portals[i].vertex);
    corridor.push(to, to);
    const p = corridor.generate();
    if (p.length >= 2) out = p.map((v) => ({ x: v.x, z: v.z }));
  }
  for (const i of touched) { g[i] = Infinity; via[i] = null; closed[i] = 0; }
  touched.length = 0;
  return out;
}

/**
 * Moves each inner corner of a funnel path `off` m out of its turn (along the bisector, away from the mesh corner the
 * path wraps round), where the corner and both legs to it (sampled every 0.5 m) stay on the mesh; else half that;
 * else leaves it. The funnel's corners are mesh-border vertices, 0.3 m off a kerb line or building, so a walker
 * following it brushed every wall corner and kerb corner it turned round. In place; returns pts.
 */
export function relaxPath(nav, pts, off = 0.6) {
  const legOn = (a, b) => {
    const L = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(L / 0.5);
    for (let k = 1; k < n; k++) if (!pedRegionAt(nav, a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n)) return false;
    return true;
  };
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], p = pts[i], b = pts[i + 1];
    let ix = p.x - a.x, iz = p.z - a.z, ox = b.x - p.x, oz = b.z - p.z;
    const il = Math.hypot(ix, iz), ol = Math.hypot(ox, oz);
    if (il < 1e-3 || ol < 1e-3) continue;
    ix /= il; iz /= il; ox /= ol; oz /= ol;
    let bx = ix - ox, bz = iz - oz;
    const bl = Math.hypot(bx, bz);
    if (bl < 0.05) continue; // (nearly) straight on
    bx /= bl; bz /= bl;
    for (const d of [off, off / 2]) {
      const q = { x: p.x + bx * d, z: p.z + bz * d };
      if (pedRegionAt(nav, q.x, q.z) && legOn(a, q) && legOn(q, b)) { pts[i] = q; break; }
    }
  }
  return pts;
}

/**
 * The nearest mesh point to (x, z) within maxR m (rings 0.5 m apart, 16 bearings each), nudged 0.4 m further in
 * when that is still on the mesh so it is not on the border, as { x, z, d }; or null.
 */
export function snapToPedMesh(nav, x, z, maxR = 4) {
  if (pedRegionAt(nav, x, z)) return { x, z, d: 0 };
  for (let r = 0.5; r <= maxR; r += 0.5) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      if (!pedRegionAt(nav, x + c * r, z + s * r)) continue;
      const r2 = pedRegionAt(nav, x + c * (r + 0.4), z + s * (r + 0.4)) ? r + 0.4 : r;
      return { x: x + c * r2, z: z + s * r2, d: r2 };
    }
  }
  return null;
}

/** The mesh region containing (x, z), or null. */
export function pedRegionAt(nav, x, z) { return nav.getRegionForPoint(new Vector3(x, 0, z), 0.01); }

/**
 * pedRegionAt with a hint: the region (x, z) was last in. Regions are axis-aligned rectangles, so staying inside
 * the hint is a bounds test (a walker spends many steps in one region); else the spatial-index lookup.
 */
export function pedRegionNear(nav, x, z, hint) {
  if (hint && x >= hint.x0 - 0.01 && x <= hint.x1 + 0.01 && z >= hint.z0 - 0.01 && z <= hint.z1 + 0.01) return hint;
  return pedRegionAt(nav, x, z);
}
