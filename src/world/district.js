// Lightweight neighbourhood tags for pedestrian motion (systems/pedMood.js). There are no named districts:
// tags are scored from signals the map already carries, sampled once at boot into a coarse grid so a crowd
// walker can ask "where am I?" with one array lookup.
//
// Signals (all existing data):
//  - building footprints (setback.js keeps their OSM `type`) and their height/area
//  - POIs (sf-city/pois.json): bars/pubs/clubs, offices, parks/gardens, transit stops, hotels, retail
//  - drivable street class and whether it has a name
//  - park pockets (parks.js sites placed by props.js: lawn beds and plazas)
//  - spawn centrality: the downtown end of the map vs the fringe
//
// Nothing here is gameplay state or random: buildDistrictIndex() is deterministic and districtAt() is a pure read.
import { DRIVABLE } from './roadnet.js';

// 24 m cells: a city block, fine enough to separate an office frontage from the park across the street, and
// ~10k cells over this map, so a whole tag lookup is four array reads.
export const CELL = 24;
// Signal tags, best first when scores tie. Motion decks exist for each (systems/pedMood.js).
export const TAGS = ['office', 'nightlife', 'park', 'transit', 'residential'];
// Inside this radius of spawn the fallback tag is downtown, beyond it the fringe default.
const DOWNTOWN_R = 260;

/**
 * Scores every map signal into a coarse grid. `footprints`: RoadNet's set-back footprints (type, cx, cz, h, fp),
 * `streets`: sf-city/streets.json, `pois`: sf-city/pois.json, `parks`: placed park pockets ({ x, z, r } or lawn
 * entries with { x, z, s }), `spawn`: the player's spawn point. Returns an index for districtAt().
 */
export function buildDistrictIndex({ footprints = [], streets = null, pois = [], parks = [], spawn = null } = {}) {
  // bbox over the map data (streets cover more than buildings; POIs fill in the piers and parks)
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  const grow = (x, z) => { if (x < x0) x0 = x; if (z < z0) z0 = z; if (x > x1) x1 = x; if (z > z1) z1 = z; };
  for (const f of footprints) grow(f.cx, f.cz);
  for (const e of (streets && streets.edges) || []) for (const p of e.polyline || []) grow(p[0], p[2]);
  for (const p of pois) if (p.position) grow(p.position[0], p.position[2]);
  for (const p of parks) grow(p.x, p.z);
  if (!Number.isFinite(x0)) return { nx: 0, nz: 0, score: {}, spawn: null };
  x0 -= CELL; z0 -= CELL; x1 += CELL; z1 += CELL;
  const nx = Math.ceil((x1 - x0) / CELL), nz = Math.ceil((z1 - z0) / CELL);
  const score = {};
  for (const t of TAGS) score[t] = new Float32Array(nx * nz);

  // A soft disc: weight w at the centre falling linearly to 0 at `radius`. Stamped once per source at boot.
  const stamp = (tag, x, z, radius, w) => {
    if (!(w > 0)) return;
    const arr = score[tag];
    const i0 = Math.max(0, Math.floor((x - radius - x0) / CELL)), i1 = Math.min(nx - 1, Math.floor((x + radius - x0) / CELL));
    const j0 = Math.max(0, Math.floor((z - radius - z0) / CELL)), j1 = Math.min(nz - 1, Math.floor((z + radius - z0) / CELL));
    for (let j = j0; j <= j1; j++) {
      const cz = z0 + (j + 0.5) * CELL, dz = cz - z;
      for (let i = i0; i <= i1; i++) {
        const cx = x0 + (i + 0.5) * CELL, dx = cx - x;
        const d = Math.hypot(dx, dz);
        if (d < radius) arr[j * nx + i] += w * (1 - d / radius);
      }
    }
  };

  // Building footprints: the use printed on the building, weighted by how much of it there is.
  for (const f of footprints) {
    const area = footprintArea(f.fp), h = f.h || 0, size = Math.min(3, area / 2500), tall = Math.min(2, h / 70);
    const w = 1.5 + size + tall;
    if (f.type === 'office') stamp('office', f.cx, f.cz, 46, w);
    else if (f.type === 'commercial') { stamp('office', f.cx, f.cz, 42, w * 0.45); stamp('nightlife', f.cx, f.cz, 46, w * 0.5); }
    else if (f.type === 'retail') stamp('nightlife', f.cx, f.cz, 40, w * 0.8);
    else if (f.type === 'hotel') stamp('nightlife', f.cx, f.cz, 42, w * 0.55);
    else if (f.type === 'transit') stamp('transit', f.cx, f.cz, 42, w);
    else if (f.type === 'residential') stamp('residential', f.cx, f.cz, 40, 0.8 + size * 0.3);
  }

  // POIs: street-level use, the strongest signal because it is the shopfront the person is standing outside.
  const NIGHT = new Set(['bar', 'pub', 'nightclub']);
  const EAT = new Set(['restaurant', 'cafe', 'fast_food', 'ice_cream']);
  const SHOW = new Set(['theatre', 'arts_centre', 'cinema', 'events_venue']);
  const PARK = new Set(['park', 'garden', 'common', 'playground', 'picnic_table', 'outdoor_seating']);
  for (const p of pois) {
    const x = p.position && p.position[0], z = p.position && p.position[2];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (NIGHT.has(p.amenity)) stamp('nightlife', x, z, 48, 3.2);
    else if (EAT.has(p.amenity)) stamp('nightlife', x, z, 42, 1.3);
    else if (SHOW.has(p.amenity)) stamp('nightlife', x, z, 44, 1.8);
    else if (p.kind === 'office' || p.amenity === 'coworking_space') stamp('office', x, z, 46, 2.6);
    else if (PARK.has(p.leisure) || p.leisure === 'firepit') stamp('park', x, z, 42, 2.2);
    else if (p.kind === 'public_transport' || p.kind === 'railway' || p.amenity === 'ferry_terminal') stamp('transit', x, z, 34, 2.2);
    else if (p.tourism === 'hotel' || p.tourism === 'hostel') stamp('nightlife', x, z, 40, 1.0);
    else if (p.kind === 'shop') stamp('nightlife', x, z, 32, 0.5);
  }

  // Drivable streets: class says how busy/commercial a frontage is; a name means a real street, not a service alley.
  // Stamped every 16 m along the centreline, wide enough to reach both pavements.
  for (const e of (streets && streets.edges) || []) {
    if (!DRIVABLE.has(e.class) || e.tunnel || e.layer || e.bridge) continue;
    const res = e.class === 'residential' || e.class === 'living_street';
    const main = e.class === 'primary' || e.class === 'secondary' || e.class === 'tertiary';
    const named = !!e.name;
    for (let k = 0; k < (e.polyline || []).length - 1; k++) {
      const a = e.polyline[k], b = e.polyline[k + 1];
      const L = Math.hypot(b[0] - a[0], b[2] - a[2]);
      for (let u = 0; u <= L; u += 16) {
        const t = L ? u / L : 0, x = a[0] + (b[0] - a[0]) * t, z = a[2] + (b[2] - a[2]) * t;
        if (res) {
          stamp('residential', x, z, 16, named ? 0.32 : 0.16);
        } else if (main) {
          stamp('office', x, z, 18, named ? 0.16 : 0.06);
          stamp('nightlife', x, z, 18, named ? 0.14 : 0.05);
        }
      }
    }
  }

  // Park pockets: the raised lawn beds and plazas props.js actually placed (props.P.lawn: { x, z, s } radius).
  for (const p of parks) {
    const r = p.r || p.s || 4;
    stamp('park', p.x, p.z, r + 18, 2.6);
  }

  return { cell: CELL, x0, z0, nx, nz, score, spawn: spawn ? { x: spawn.x, z: spawn.z } : null };
}

function footprintArea(fp) {
  if (!fp || fp.length < 3) return 0;
  let a = 0;
  for (let i = 0, j = fp.length - 1; i < fp.length; j = i++) a += fp[j][0] * fp[i][1] - fp[i][0] * fp[j][1];
  return Math.abs(a) / 2;
}

/**
 * The tags for a world point: signal tags strongest first (each a real deck in pedMood.js), then `downtown` when
 * the point is in the spawn/downtown end and a signal tag when one is strong. `primary` is the first entry, or
 * `default` for an unremarkable fringe street. `scores` is exposed for telemetry and calibration.
 */
export function districtAt(index, x, z) {
  if (!index || !index.nx) return { tags: ['default'], primary: 'default', scores: {} };
  const i = Math.floor((x - index.x0) / index.cell), j = Math.floor((z - index.z0) / index.cell);
  if (i < 0 || j < 0 || i >= index.nx || j >= index.nz) return { tags: ['default'], primary: 'default', scores: {} };
  const k = j * index.nx + i, scores = {};
  let max = 0;
  for (const t of TAGS) { const s = index.score[t][k]; scores[t] = s; if (s > max) max = s; }
  // Signal tags that are both present and meaningful next to the dominant one (a bar beside an office block is a
  // mixed frontage, not an error). At most two, so a deck choice stays legible.
  const tags = [];
  if (max >= 1.2) {
    const strong = TAGS.filter((t) => scores[t] >= 1.2 && scores[t] >= max * 0.4).sort((a, b) => scores[b] - scores[a]);
    tags.push(...strong.slice(0, 2));
  }
  const sp = index.spawn, dow = sp ? Math.hypot(x - sp.x, z - sp.z) < DOWNTOWN_R : false;
  if (dow) tags.push('downtown');
  // Fringe streets with no POI use but plenty of housing are residential; anything else is the plain default.
  if (!tags.length) tags.push(scores.residential >= 1.0 ? 'residential' : dow ? 'downtown' : 'default');
  return { tags, primary: tags[0], scores };
}
