# Architecture

A map of how the game is put together and where a change belongs. It describes the code as it
is today; the target structure is in [REFACTOR_PLAN.md](REFACTOR_PLAN.md).

## Stack

- **Three.js 0.184** — rendering, with custom toon/PBR-to-toon materials (`core/toon.js`).
- **Rapier 0.21** (`@dimforge/rapier3d-compat`) — rigid bodies and raycasts (`core/physics.js`).
- **Yuka** — pedestrian navmesh steering (`world/pednav.js`).
- **Vite 8** — dev server and build. No framework, no TypeScript; plain ES modules.

## Boot sequence (`src/boot/game.js`)

`src/main.js` only imports the boot module; the ordered startup below lives in `boot/`.

1. `createRenderer()` builds the WebGL renderer, scene, camera and post-processing composer.
2. `initInput()`, `initPhysics()` (loads the Rapier WASM) and `prefetchBoot()` start the
   downloads that the first frame needs.
3. `buildCity()` builds terrain, blocks, buildings and the base roads; `RoadNet` wraps the
   street graph; `buildStreets` / `fillRoadJoins` / `buildCrossings` add road meshes.
4. `finishCity()` adds facades and building colliders after one physics step so ground rays see
   the static world.
5. The spawn pose is computed from the street graph, then props, micromobility, bounds and
   landmarks are built, avoiding mission spots.
6. Actors are created: founder, parked car, traffic, cable car, missions, pedestrians.
7. Presentation and services attach: HUD, minimap, FX, audio, heat, pause, feedback.
8. The crowd and the pedestrian navmesh stream in after the loading screen so they do not
   delay first paint.
9. `renderer.setAnimationLoop` runs the frame; the first frame removes the loading card.

## Frame loop

- Pause short-circuits the whole update and draws the last frame.
- `stepPhysics(dt, fixed, post)` runs a fixed-step accumulator. Gameplay logic that must be
  deterministic (founder, peds, vehicles, tram) lives in the fixed callback.
- Presentation runs once per rendered frame with `phys.alpha` interpolation: founder and ped
  animation, wheels, contact shadows, camera, HUD, sky, streaming and post-processing.
- `hitstop` freezes the fixed step for impact feedback without stopping rendering.

## Module layout

| Directory   | Responsibility                                                         | May import                  |
| ----------- | ---------------------------------------------------------------------- | --------------------------- |
| `boot/`     | composition root: build the world, wire systems, start the loop        | everything (once)           |
| `core/`     | frame loop, renderer, physics adapter, input, assets, config, toon     | three, rapier               |
| `content/`  | palette and tuning constants; no imports, no side effects              | nothing                     |
| `world/`    | deterministic map and prop builders, road/band geometry, landmarks     | `core`, `content`, `utils`  |
| `entities/` | founder, vehicle simulation, avatars, rigs, shadows                    | `core`, `world`, `utils`    |
| `sim/`      | pedestrian unit: body, controller, movement, reactions                 | `core`, `entities`, `world` |
| `render/`   | vehicle model pipeline: geometry, liveries, wheels, syncWheels         | `core`, `entities`, `utils` |
| `systems/`  | traffic, crowd, missions, heat, riding, audio, camera, feedback, guide | everything                  |
| `harness/`  | self-test, test keys, telemetry, chase bot, frontage probes (dev-only) | everything                  |
| `ui/`       | HUD, minimap, pause menu                                               | `systems` read-only         |
| `utils/`    | math, heap, event bus                                                  | nothing                     |

`world/` is content-only. The cable-car mesh builder is `world/cablecar.js`; its kinematic body,
path following, traffic/pedestrian stops, and other runtime behavior live in `systems/tram.js`.
Test keys and contact probes live in `harness/`.

## Key abstractions

- **`RoadNet`** (`world/roadnet.js`) — the street graph. `nearestEdge`, `sample`, `lanePose`,
  `lanesFor`, `laneOffset` are the placement primitives everything else uses.
- **Band** (`world/band.js`) — the cross-section of a street: carriageway, kerb, sidewalk,
  furniture line, frontage. `ZONE` and `acrossStreet` encode the distances.
- **FootGraph** (`world/footgraph.js`, re-exported by `systems/peds.js`) — walking graph over
  the same street data; pedestrians default to it, with the Yuka navmesh as an optional layer.
- **`game`** (`boot/game.js`) — the mutable context every system receives. It holds `net`, `phys`,
  `groundY`, `events`, and the live subsystems (`player`, `founder`, `peds`, `vehicles`,
  `missions`, `heat`, `ride`, `hud`…). It is a façade today and is documented in the refactor
  plan; new code should take only the dependencies it needs.
- **`Events`** (`utils/events.js`) — a tiny synchronous event bus for cross-system signals.
- **`TEST_MODE`** (`core/config.js`) — `?test=1`. It gates the developer harness, telemetry
  and extra console diagnostics. Runtime code must not depend on harness modules.

## Rendering and performance

- Toon shading is applied by converting loaded PBR materials (`core/toon.js`); the self-test
  rejects stock `MeshStandardMaterial`/`MeshPhysicalMaterial` in the scene.
- Repeated content is batched or instanced; props and micromobility have streaming radii around
  the camera (`world/packprops.js`, `world/micromobility.js`).
- Pedestrian bodies and the crowd atlas stream in after the loading screen; LOD hides distant
  people.
- Budgets are measured in the self-test (key `0` in test mode): **≤300 draw calls, ≤750 k
  triangles, ≤60 asset textures** in the spawn view.

## Assets

- `core/assets.js` caches GLTF, texture and JSON loads. `ASSET` in `core/config.js` is the
  asset root (`/assets/gt-gpu/`).
- Asset metadata, licenses and source URLs live in `tools/catalog.json`. Files are fetched from
  a pinned Hugging Face revision, never committed. See [ASSET_GUIDE.md](ASSET_GUIDE.md).

## Verification

- `tools/check` — fast static invariants over the geometry and content.
- `test/unit/` — `node:test` units for pure modules.
- `tools/smoke.mjs` — headless boot plus the in-browser self-test.
- `src/harness/selftest.js` — live-scene invariant probes (sole gaps, tyre gaps, traffic side,
  rig height, budgets). It measures; it never changes state.
- `src/harness/testkeys.js`, `telemetry.js`, `chasebot.js`, `kerbride.js` — developer harness,
  test mode only.

## Where to add things

| Change                       | Location                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| New prop or street furniture | `world/props.js`, `world/kit.js`; place through `RoadNet`/band                              |
| New vehicle                  | `render/vehicleModel.js` (model) + `entities/vehicle.js` (physics) and `entities/livery.js` |
| New mission                  | `systems/missions.js`, content in the `CAST` table                                          |
| New HUD element              | `ui/hud.js` + `ui/hud.css`                                                                  |
| New input action             | `core/input.js` and `systems/player.js`                                                     |
| New test                     | `test/unit/` for pure logic; self-test probe for live scene                                 |

When in doubt, prefer adding to `systems/` and passing explicit dependencies over reaching
through `game`.
