# Agent Guide

Instructions for AI coding agents (and a useful map for humans) working in this repository.
Read this before changing code. The human-facing guide is [CONTRIBUTING.md](CONTRIBUTING.md).

## Non-negotiables

1. **`main` is always playable.** Never commit directly to `main`. Work on a short-lived branch.
   Large refactors use `refactor/foundation` and land in verified phase cutovers.
2. **Behavior-preserving means behavior-preserving.** A refactor PR must not change gameplay,
   tuning, ordering, or visuals. Fix bugs in separate PRs with a test.
3. **Run the gates before handing back:**
   - `npm run verify` — unit tests, lint, typecheck, format, invariants, build
   - `npm run smoke` — headless boot, self-test, perf budgets, screenshot baseline
     If assets are missing, run `npm run assets:fetch` once.
4. **One writer per file.** If several agents work in parallel, give each a disjoint file set and
   use isolated worktrees. The orchestrator integrates and runs the gates.
5. **No binaries in git.** Assets go to the pinned Hugging Face dataset and get a
   `tools/catalog.json` entry with `license` and `source_url`.
6. **Do not add dependencies casually.** The game is plain ES modules, Three.js, Rapier and
   Yuka. Tooling dependencies are dev-only.

## Setup

```bash
npm ci
npm run assets:fetch     # ~732 MB, once
npm run dev              # http://localhost:5173
```

Node 22.12+ is required (`vite` 8). `npm run assets:check` reports whether assets are present.

## Architecture in one screen

```
src/
  main.js        entry point only: imports boot/game.js
  boot/          composition root: build world, wire systems, start loop
  core/          frame loop, renderer, physics adapter, input, assets, config
  content/       palette and tuning constants (no imports)
  world/         deterministic builders: city, roads, band, props, signs, sky
  entities/      founder, vehicle simulation, avatars, rigs, shadows
  sim/           pedestrian unit and kerb-step helper
  render/        vehicle model pipeline (geometry, livery, wheels)
  systems/       traffic, crowd, missions, heat, riding, audio, camera, tram
  harness/       dev-only self-test, test keys, telemetry, probes
  ui/            HUD, minimap, pause
tools/           asset catalog/fetch, static invariants, smoke, navmesh, attribution
test/            unit tests, smoke artifacts, screenshot baselines
docs/            architecture, asset guide, deploy, GitHub setup, refactor plan
```

Layering: `content → core → world/render/sim/entities → systems → boot → main`. `utils` is a
leaf. `world/` must stay deterministic and free of runtime gameplay state. Only `boot/` imports
`harness/`.

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the boot sequence, fixed-step loop and
placement primitives (`RoadNet`, band, FootGraph, `game` context).

## Test layers

| Layer      | Command                                                     | What it covers                                                         |
| ---------- | ----------------------------------------------------------- | ---------------------------------------------------------------------- |
| Units      | `npm test`                                                  | pure modules and the Rapier adapter in Node                            |
| Invariants | `npm run check`                                             | asset refs, street graph, sidewalks, lane paint, navmesh, banned names |
| Boot       | `npm run smoke`                                             | headless Chrome, loading, self-test, budgets, screenshot baseline      |
| Types/lint | `npm run lint`, `npm run typecheck`, `npm run format:check` | new/changed code                                                       |

`tools/smoke.mjs` retries the live-scene self-test (3 attempts) because traffic and pedestrians
are sampled while moving. A failure after retries is real. The screenshot baseline compares a
coarse structural signature; regenerate with `SMOKE_UPDATE_BASELINE=1 npm run smoke` only when
the visual change is intentional, and review the image.

## Conventions

- ES modules, two-space indent, semicolons, single quotes.
- JSDoc on public functions/classes and on non-obvious invariants; comments explain _why_.
- Keep modules under ~600 lines. If a file grows past that, it contains two systems.
- Determinism in `world/`: no wall-clock time, no unseeded randomness.
- Player-visible text must not contain real-world names or brands; `tools/check` enforces a
  banned list. This is part of the parody setting.
- Performance budget for the spawn view: **≤300 draw calls, ≤800k triangles, ≤60 asset
  textures**; boot under 90 s (smoke enforces both).
- Do not touch `dist/`, `tools/shots/`, `.scratch/`, `public/assets/gt-gpu/` (generated/local).

## Where to change what

| Change                      | Location                                                           |
| --------------------------- | ------------------------------------------------------------------ |
| New prop / street furniture | `world/props.js`, `world/kit.js`; place via `RoadNet`/band         |
| New vehicle                 | `render/vehicleModel.js` (model) + `entities/vehicle.js` (physics) |
| New pedestrian behavior     | `sim/ped.js` (unit) or `systems/peds.js` (crowd)                   |
| New mission                 | `systems/missions.js`; content in `CAST`                           |
| New HUD element             | `ui/hud.js` + `ui/hud.css`                                         |
| New input action            | `core/input.js`, `systems/player.js`                               |
| New asset                   | dataset + `tools/catalog.json` + `npm run attribution`             |
| New check                   | `tools/check` (static) or `test/unit/` (pure logic)                |

## Work queue

- `docs/GOOD_FIRST_ISSUES.md` — scoped tasks with acceptance criteria.
- `docs/REFACTOR_PLAN.md` — the remaining structural work and phase gates.
- [docs/GITHUB_SETUP.md](docs/GITHUB_SETUP.md) — repo, labels, branch protection, deploy.

When you finish a task: summarise what changed, what you deliberately did not change, the
commands you ran with their results, and any residual risk. Do not claim a gate passed unless
you ran it in this checkout.
