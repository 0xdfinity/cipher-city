# Polish `game_nexus_auto` until it's showable

**Read this first.** This is the polish pass on the game a solo build/critic loop
produced in one $100 run (`v27-auto-100`, 23 builder turns, 17 critic reviews). The
priorities below are that run's own critic ledger, deduplicated: every item was seen
in the running game with screenshots, and the run's final `DONE.md` agrees on what's
open.

It's already better than the earlier Kimi build: playable from turn 1, the in-game
self-test green, tier 2 reached. Your job is the playable game in `game_nexus_auto/`,
not the harness.

## Ground rules

- Work only in `game_nexus_auto/`. Don't touch `harness/`, `prompts/`, `run/`,
  `game/` or the run folder `~/san-silicon-runs/v27-auto-100/` (it's evidence).
- Keep the build green: `npm run build` after changes; `node tools/check` before
  every commit (~40 ms).
- The in-game self-test is the regression net: `tools/screenshot --test --hold 0:100`
  prints `SELFTEST FAIL ...` console lines. It must stay clean (traffic side,
  grounding, rig, input direction, stock PBR count).
- See the game: `tools/screenshot --help`; `--test` keys `0`–`4` per `DONE.md`.
  Count subjects in shots by eye, never with pixel scripts.
- **No assists, no teleports, no test-key-only fixes.** A steering aid, auto-recover,
  or a shortcut that makes one scene pass is a regression, not a fix. (The
  build/critic loop caught the model adding a lane-hold steering assist; don't
  repeat it.)
- Commit small, verified slices with descriptive messages. Update `DONE.md` each
  pass: measured values, what changed, what's still open.
- **Do not invent the city.** `streets.json`, `sf-city.glb`, buildings/paths, RoadNet,
  and `band-audit` are the map. Fix consumers (`streetmesh` / `corners` / `band` /
  `city.js`); never new road graphs, schemas, procedural blocks, or one-off xyz nudges.
  See `CITY_LAYOUT_AUDIT.md` → Source of truth.

## Read order

1. `DONE.md` — controls, cold route, test keys, self-test table, measured history.
2. `USDCRAFT_NEXT.md` — next street / heist pack props (one lane per turn).
3. `CITY_LAYOUT_AUDIT.md` — streets / sidewalks / mangled ground (band-audit first).
4. `AGENT_WAVE.md` — multi-agent branches for layout + USDCraft (parent merges).
5. `src/entities/vehicle.js`, `src/world/roadnet.js`, `src/world/streetmesh.js` —
   the vehicle controller, lanes, curbs and sidewalk geometry.
6. `src/systems/heat.js`, `src/systems/traffic.js` — pursuit states and traffic.
7. `src/world/facades.js`, `src/world/kit.js`, `src/world/signs.js` — the look.
8. `src/systems/selftest.js` — what's already measured.

## P0 — the one systemic problem: cars leave the carriageway

This is the issue that held the game at tier 1 for ten rounds. Seventeen reviews
and sixteen local patches never fixed it. Symptoms, all reproducible:

- A car striking the 0.15 m curb at an angle **drives up onto the sidewalk**
  instead of being deflected. This is the builder's own final hypothesis and the
  root of most of the rest.
- Corner exits run wide, 6–12 m off street centre, onto bare corner plazas that
  read as drivable runoff.
- Even when the 2nd/Folsom corner is taken cleanly onto Folsom at 31 mph, the HUD
  stays **SPOTTED** — line of sight never breaks, so heat never drains.
- The handbrake drift stays on the road but scrubs 34 → 9 mph: a near-stop, not a
  held slide.
- Released with no input after a corner, the car still drifts 4 m sideways onto the
  pavement (yaw damping is in at `vehicle.js`, rotation at release now −0.01 rad/s;
  the remaining push is a curb/traffic strike).

**Method (the critic's exact ask — a root cause, not another patch):**
1. Instrument, don't guess: log every 0.2 s — heading vs street bearing, lateral
   offset, per-wheel contact and suspension length, velocity — for 3 s after a
   released turn, and through a curb strike.
2. Fix the *geometry first*: curbs should deflect a car at angle (vertical or
   chamfered faces, a hard collider lip), not ramp it up. Close the junction
   runoff so the carriageway is the only drivable surface (kerbs/barriers round
   the apex), or make the plaza clearly non-drivable (raised, kerbed, planted).
3. Only then retune: grip/steer envelope vs junction radius at street speed.
4. Then look at the sight contest at the exit: why does a pursuer still see the
   player on Folsom — sight range, cruisers routing into the same street, or
   reinforcement spawn into the getaway lane?
5. Verify end to end with **plain keyboard input, no test keys**: grab the GPU,
   steal the car, drive the corner, see `LOST YOU · CHECKING LAST SEEN` →
   `SEARCHING` → heat draining, and no bust.

## P1 — look (currently 7; the gap to key-art)

- Junction aprons are bare paving — dress them (planters, signals, benches, kerb
  islands), matching the prop kit's vocabulary.
- Storefront goods read as flat pastel squares in a regular grid on black glass.
  Give shelves edges and silhouettes, vary the layout per bay, make doors and
  kick plates readable at hero distance.
- At night, each bay becomes one uniformly lit cream fill — break it up (emissive
  goods, interior depth, varied warmth).
- Tan mid-rise upper facades repeat one tiled window texture across neighbours —
  vary the tile and window rhythm per building.
- Side-street ground-floor bands are bare walls — extend the storefront kit.

## P2 — density at the hero moment

The floors are 6 pedestrians / 3 moving vehicles / 10 signs-props visible at rest,
counted **on screen**. Pedestrians and props pass; moving vehicles are marginal
(the cable car counts, distant cars are sub-pixel). Bring 3 clearly readable
moving vehicles into the poster frame without crowding the mission block.

## P3 — verify, with your own eyes

- Capture while stopped in sight (gauge fills only when visibly close and slow).
- The cold route end to end: Vance → GPU → car → escape, within the first 90 s.
- Audio: the critic can't hear it — listen yourself (engine RPM, squeal, radio
  ducking under dialogue).

## Definition of done

1. A plain-keyboard Tier 2 escape: `LOST YOU` → heat draining → no bust, cold.
2. Self-test green; `node tools/check` green; ~60 fps in the chase, ≤300 draw calls.
3. Look 8 on the brief's rungs: the cold hero frame could be the game's poster.
4. `DONE.md` current: measurements for every fix, and the next open item named.

---

## Playtest issue glossary (human pass)

Extra defects seen while playing, named so builders can search the code. These do
**not** replace P0–P3 above — they sit beside them. Prefer fixing feel/sim before
cosmetic look items once P0 is verified.

### Feel / simulation

| # | Technical name | What you see | Likely home |
|---|----------------|--------------|-------------|
| S1 | **Nav-graph / RoW non-compliance** | Peds and cars ignore `FootGraph` / `RoadNet` lanes and `rowClearance`; walk into streets, each other, off sidewalks | `peds.js`, `traffic.js`, `roadnet.js` |
| S2 | **Kinematic contact slide** | Bumping a person or car → ice-skate instead of shove/stop (KCC + weak push / friction) | `founder.js`, `peds.js`, physics filters |
| S3 | **Missing ped hit-reaction** | Props tumble via `knockCheck`; hitting a ped hard-stops. Want cartoon dive / bounce / launch | `props.js` knock vs `peds.js` |
| S4 | **Kerb step-up asymmetry** | Founder `enableAutostep` clears the sidewalk; raycast car sticks or climbs wrong (ties to P0 `WALK`/`CURB` lips) | `founder.js`, `streetmesh.js`, `vehicle.js` |
| S5 | **Traffic deadlock** | AI convoy jams; weak gap-keeping / intersection priority / no unstick–recycle | `traffic.js` |
| S6 | **Zero-input coast** | Throttle released, car keeps skating forward (low rolling resistance / no coast brake / engine force not dumped at neutral) | `vehicle.js`, `config.js` `TUNE` |
| S7 | **Freeway-strip road holes** — *fixed 2026-12-03* | Sidewalk-coloured patches in the street (1st & Harrison, SoMa under I-80); a 15–20 cm ledge where the asphalt resumes. The elevated-road strip deleted every road triangle within ~11 m of any `motorway*` edge, at-grade ramps included. Now only decks go; ramps are flattened to grade; triangles spanning a street in the air go. Lanes with no asphalt: 3.5 % → 0.1 % | `city.js` `stripElevatedRoadGeometry` |
| S8 | **Terrain poke-through (invisible kerb)** — *fixed 2026-12-03* | Car hits an invisible bump mid-block and launches. The 10 m terrain grid's faces bulged 4–60 cm through the asphalt (2.3 km of lane). Terrain corners are now sunk 5 cm under the road (`conformTerrainToRoads`). Terrain over road: 4,581 → 5 lane samples; driven through the 43 worst sites: airborne 18 → 7, hard upward kicks 15 → 4 | `city.js` `conformTerrainToRoads` |
| S9 | **Ribbon creases on hills** — *open* | Smaller jolts on steep junctions (Bush, California, Waverly): the GLB drapes them as a few large flat triangles that meet at 15–90 cm creases (~530 lane kinks > 15 cm). Fix: build the road surface from `streets.json` (one source of truth) instead of the GLB ribbon | `city.js`, `streetmesh.js` |
| S10 | **Split junction at 1st & Harrison** — *open* | AI pile-ups: three OSM nodes within 25 m plus two crossing one-way ramps act as three overlapping junctions. Fix: consolidate nodes < ~15 m apart in `RoadNet` before lanes are built | `roadnet.js`, `traffic.js` |

### Look / assets / camera

| # | Technical name | What you see | Likely home |
|---|----------------|--------------|-------------|
| L1 | **Wheel visual desync** | Wheels look clunky / not spinning (Rapier `wheelRotation` vs baked FL geo ×4, flat mat) | `vehicle.js` `syncWheels` / bake |
| L2 | **Pool starvation + stream recycle** | Same NPC faces and car models loop; odd pop-in as far agents recycle into the ring | `peds.js`, `traffic.js`, type pools |
| L3 | **Car bake / `aKind` bleed** | Body blotchy; paint/trim bleeds onto wheels (GLB merge strips maps; mis-tagged verts) | `vehicle.js` `bake` / `kindOf` |
| L4 | **Paint specular blowout** | Car paint reads chrome; fake sun/sky specular in toon `beforeOutput` too hot — tune it, don't add PBR | `vehicle.js` `carMaterial` |
| L5 | **Facade metre-UV / footprint–RoW clip failure** | Storefronts melt into sidewalk; buildings skirt into the road (`buildings.json` extrusion vs roadway) | `facades.js`, `roadnet.js` |
| L6 | **Collider coverage gaps** | Some props solid, some walk-through — inconsistent membership (`STATIC` / `PROP` / `WALK` / visual-only) | `props.js`, `city.js`, `streetmesh.js` |
| L7 | **Palm material ingest failure** | Palm trees untextured (vertex-colour heuristic / texture drop in `treeGeometry`) | `props.js` |
| L8 | **Occluder x-ray** | Thing between camera and player fades and shows interiors / backfaces — need opaque hide/impostor, not alpha x-ray | `camera.js`, `OCCLUDER_FADE` |
| L9 | **Night bloom blowout (fireflies)** | Bright white flashes at night when emissives (windows, lamps, halos, brakes) spike over bloom; rhythmic = **emissive flicker / halo pop**; full-frame white = **HDR bloom clipping** | `renderer.js` bloom, night emissives, `fx.js` halos |

### Suggested order after P0 is verified

0. Ground check before and after any road/terrain change: ray every lane every 0.5 m and count lanes with no asphalt,
   terrain over the road, and slope kinks > 15 cm (the S7/S8 numbers above came from that probe)  
1. S6 zero-input coast, S2 contact slide, S1 nav-graph, S10 split junction  
2. S3 ped hit-reaction, S5 traffic deadlock  
3. L1 wheels, L3/L4 car look, L8 occluder, L9 night bloom  
4. L5 facades, L6 colliders, L2 variety, L7 palms  
