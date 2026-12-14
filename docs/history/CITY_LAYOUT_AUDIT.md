# City layout audit — streets, sidewalks, mangled ground

**Purpose:** find and fix places where the city reads broken (hex in the road, floating
slabs, double kerbs, missing asphalt, sidewalks in the median, trench at corners). This is
**layout / band geometry**, not car liveries or furniture melts.

**When to run:** after the current agent turn is committed or parked. One corridor or one
failure class per turn — do not “fix the whole city” in one pass.

## Source of truth — stop inventing the city

You already have the map. **Consume it; do not redesign it.**

| Already authoritative | Use for |
|---|---|
| `sf-city/streets.json` | centreline, width, lanes, class, bridge/layer/tunnel, names, Y |
| `sf-city/sf-city.glb` roads + terrain | asphalt ribbon + ground collider (elevated stripped in `city.js`) |
| `sf-city/buildings.json` / paths.json | footprints, footways |
| `RoadNet` + `band.js` + `corners.js` | carriageway half-width, duals, slab spans, kerbs, fills |
| `tools/band-audit.mjs` / `tools/check` | measured gaps — these are the bug list |

**Forbidden (instant reject):**

- New handmade street polylines, fake blocks, or a parallel “better” road graph
- New JSON / schema / exporter “because streets.json is incomplete”
- Procedural city generators, noise-based curb layouts, guessed junction templates
- Hard-coded world xyz patches for one screenshot (“nudge this corner 0.3 m”)
- Re-deriving lane width from vibes when `width_m` / `lanes` exist

**Allowed:**

- Fix how **existing** RoadNet / streetmesh / corners **interpret** that data (dual threshold, fill coverage, Y from street vs ribbon)
- Drop or mask GLB tris that contradict tags you already skip (as elevated strip does)
- Extend an existing mesh from **sampled** RoadNet stations (same edges, same half-widths) — not a new map

If data is wrong for one OSM way, say so with the `osm_way` / name / coords and fix the **consumer**. Do not invent replacement geometry.

## Known root cause (do not rediscover)

Asphalt is mostly `sf-city.glb` roads; sidewalks / kerbs / junction fill are built from
`streets.json` → RoadNet (`streetmesh.js`, `corners.js`, `band.js`). They do not share
edges. That mismatch is the bug — not missing city data. Elevated freeways are stripped
from the GLB in `city.js`; ground junctions and wide boulevards remain.

## Tools (run first, every turn)

1. `node tools/band-audit.mjs` — read `BAND surface`, `hexwhere`, `cornergap`, `dual`, `walk`.
2. `node tools/check` — must stay green after any geometry change.
3. In game (`?test=1`): backslash kerb tour; screenshot named spots; count by eye (no pixel scripts).
4. Console: `[city] elevated roads stripped: …`, `[streets] junction fill: …`.

### Success metrics (tighten over turns)

| Metric | Target |
|---|---|
| `hexWithin1mOfLaneEdgeAtJunctions_m2` | → 0 (audit recently ~2.4k) |
| Carriageway hex | map-edge / dead-end only (not mid-block / junction) |
| Dual medians | no inner sidewalk slab; median fill on street Y (not y=0) |
| Eye | Embarcadero / King / Drumm / Folsom junctions look continuous |

## Hotspots (start here)

1. **The Embarcadero + King Street** — wide primary, often dual / boulevard; DONE already notes
   same-name pairs ≥7.2 m apart keep **inner sidewalks on the median edge** (geometric dual
   detection misses real medians). Busway + primary share the name.
2. **Drumm, 3rd, 4th, Market, Mission, Folsom** — duals and fork throats; short connectors with
   **null `slabSpan`** leave hex crescents beside 10–13 m edges.
3. **Spawn / 2nd St corners** — trench/fill class (partially fixed); re-check after any ribbon change.
4. **Map edge / dead ends** — bare carriageway at RoadNet caps; lower priority than playable corridor.

## Defect classes (name them in DONE)

| ID | What you see | Likely home |
|---|---|---|
| G1 | Hex terrain in the lane or at the turn apex | GLB ribbon short; missing `cornerFills` / fans |
| G2 | Sidewalk slab / ramp floating or stepped off terrain | `streetmesh` Y vs `realGround` |
| G3 | Trench between road ribbon and corner kerb | fill draw-only or height mismatch |
| G4 | Sidewalk on the **median** of a divided road | `dualInner` / `MEDIAN_MIN` too tight |
| G5 | Double kerb / overlapping slabs at degree-2 OSM joints | `slabSpan` / `joinAt` |
| G6 | Lane paint under the car body | width_m vs lane count |
| G7 | Building / storefront in the RoW | setback / facades (only if band proves it) |

## Method (scrutiny → fix)

1. **Measure before guessing.** Paste band-audit numbers and 2–3 world coords from
   `hexwhere` / `cornergap` samples for the corridor you chose.
2. **Classify** with G1–G7. Embarcadero-first: expect G1 + G4.
3. **Fix the owning layer** (prefer extending RoadNet asphalt / dual rules / fill coverage over
   one-off vertex nudges). Prefer **RoadNet owns playable asphalt** long-term; short term close
   measured hex pockets and dual-median misclassification.
4. **Prove:** band-audit delta + cold screenshot of the same Embarcadero (or chosen) spot before/after.
5. **Update DONE.md** with measured before/after; mark the hotspot closed or still open.

## Out of scope this audit

- Vehicle bake / brake lights / jump feel
- USDCraft furniture melts (`USDCRAFT_NEXT.md`)
- Heat / chase AI (unless a kerb trench causes busts — note it, don’t retune heat here)

## Caps

≤60 textures, ≤300 draws, ≤750k tris. Prefer geometry fixes with **no new textures**.
