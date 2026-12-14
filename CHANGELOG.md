# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to use
[Semantic Versioning](https://semver.org/).

## [0.6.1] - 2026-12-05

### Changed

- Greenery streams on its own per-frame clock with a 4 m hysteresis band instead of waiting for the
  60 m furniture restream, so trees no longer appear or disappear in batches while driving.
- Big open plazas (93 sites with 20 m+ of open paving) now get a ring of 5-8 palms around the park
  bed, and their bed trees are palms rather than shade trees.

### Fixed

- Trees no longer change species/footprint as the player approaches: the far-LOD impostor swap is
  removed, and every placed tree keeps its own geometry.

## [0.6.0] - 2026-12-05

### Added

- A boot asset tier: `npm run assets:fetch -- --tier boot` fetches the 43 spawn-critical files
  (~42 MiB) instead of the full 732 MB set; the manifest is drift-checked against `prefetch.js`.
- Persisted player settings (`gtgpu.settings.v1`): remappable movement, drive, jump, sprint,
  interact, reset and camera keys (arrows and right Shift stay fixed aliases), plus a reduced-motion
  option that removes camera shake and capture hitstop and defaults from `prefers-reduced-motion`.
- A telemetry-free GitHub Pages workflow: the static build streams assets from the pinned dataset
  and fails if any play-data endpoint reaches `dist`.
- Pedestrian render interface (`render/pedView.js`): sim/ped.js is simulation-only again.
- Unit tests for tree LOD hysteresis, settings persistence and asset-tier drift (86 total).

### Changed

- Tree LOD is re-evaluated every frame rather than at 60 m restreams, so a tree no longer swaps
  between full geometry and its impostor at an arbitrary moment as the player approaches.

## [0.5.0] - 2026-12-04

### Added

- Kerbs, sidewalk slabs and corner slabs are levelled on the road-ribbon collider instead of
  `streets.json` y (93,071/93,071 stations, 0 fallbacks); the visible kerb is a constant 0.15 m.
- Terrain conformance lowers only playable pavement and reports hidden capped samples; runtime
  self-test compares the physics top surface to the ribbon (0.000 m over 4,631 lane samples).
- Vehicle contact shadows are world-space, ground-locked and fade when airborne or flipped.
- Aerial-perspective distant skyline: warm depth-graded band by day, lit by night, plus a
  38.8k-triangle Kenney City Kit far skyline in one draw with a procedural fallback.
- Test-mode `LAUNCH`/`BUMP` recorder for the phantom-curb hunt (`?test=1`).
- Deterministic crowd, vehicle and mission-state-machine tests (68 total), including a headless
  Rapier chassis drop and table-driven mission transitions.
- Generated Music credits in `ATTRIBUTION.md` (4 stations / 8 tracks, all resolved).
- `?debug=1` support; boot-budget and smoke-override docs in README and DEPLOY.
- Road/kerb height audit and tracked follow-ups in `docs/GOOD_FIRST_ISSUES.md`.

- Unit tests for `utils/math`, `utils/heap` and `utils/events` (`npm test`).
- Headless Rapier tests for ground rays, generic rays and the fixed-step accumulator.
- Deterministic tests for `DrivePath` geometry and the street band cross-section.
- Boot-time budget in the smoke test (`SMOKE_BOOT_BUDGET_MS`).
- Structural screenshot baseline for the spawn city view, compared on every smoke run.
- Production bundles no longer include the developer harness: it is dynamically imported
  under `?test=1`, which also splits Three.js and Rapier into cacheable chunks.
- Mission crew members are placed along the HQ sidewalk instead of world-axis offsets;
  `hype` was standing 1.9 m inside the carriageway.
- `SMOKE_POSES=1 npm run smoke` captures the four fixed scenarios and reports mission actors
  standing on the carriageway.
- `docs/GOOD_FIRST_ISSUES.md` with scoped contributor tasks.
- Headless boot smoke test (`npm run smoke`): production build, Chrome, in-browser self-test
  and performance budgets.
- CI workflow with static, invariant and smoke jobs, including pinned asset caching.
- Reproducible asset bootstrap (`npm run assets:fetch`, `assets:check`).
- Generated `ATTRIBUTION.md` from the asset catalog (`npm run attribution`).
- `vite.config.js` with an env-configurable `base`.
- Project documentation: README, CONTRIBUTING, ARCHITECTURE, ASSET_GUIDE, ROADMAP,
  CODE_OF_CONDUCT, SECURITY, LICENSE (MIT), issue and pull-request templates.
- `docs/REFACTOR_PLAN.md`: phased plan from working prototype to community project.
- `AGENTS.md` and `CLAUDE.md`: agent rules, module map and the verification gates.
- README: Nexus (Fireworks) install and routing instructions, gameplay screenshot, CI badge.
- `tools/catalog-lint.mjs` and the release workflow; catalog/attribution checks in CI.

### Changed

- Agent build logs moved to `docs/history/`.
- `.gitignore` covers `.DS_Store`, local agent worktrees and test artifacts.
- Frame loop extracted from `main.js` into `core/loop.js`; `main.js` is now bootstrap only.
- Palette and tuning constants moved to `content/`; `core/config.js` re-exports them and
  exposes a pure `createConfig()` plus a `VITE_ASSET_BASE` asset origin.
- Vehicle model pipeline split into `render/vehicleModel.js`; `entities/vehicle.js` keeps the
  simulation.
- Pedestrian unit split into `sim/ped.js`; `systems/peds.js` keeps the crowd.
- Developer probes moved to `harness/` (self-test, test keys, telemetry, chase bot, kerb ride,
  frontage audit, loose-prop keys).
- Lint, format and `checkJs` ratchets added; `npm run verify` runs all gates.
- Deployment and asset-hosting guide added in `docs/DEPLOY.md`.

## [0.1.0] — baseline

The playable vertical slice as it stood before the community refactor
(tag `baseline-pre-refactor-2026-12-04`): San Silicon map, founder, driving, micromobility,
pedestrians, traffic, missions, heat, audio and the developer harness.
