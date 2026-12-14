# Community Refactor Plan — Grand Theft GPU / San Silicon

Status: proposed · Branch: `refactor/foundation` · Baseline tag: `baseline-pre-refactor-2026-12-04`

This plan turns a working vibe-coded game into a repository a stranger can understand, run,
test, and contribute to — **without risking the playable `main` branch**. It is written to be
executed in small, independently verifiable increments.

---

## 1. What we are working with

| Fact                | Value                                                                                                                                      | Source                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- |
| Runtime code        | ~17.4k LOC, 60 ES modules                                                                                                                  | `src/**`              |
| Largest modules     | `entities/vehicle.js` 1296 ln, `systems/peds.js` 1001 ln                                                                                   | `wc -l`               |
| Build               | Vite 8 + Three 0.184 + Rapier + Yuka, ~3 s                                                                                                 | `npm run build`       |
| Existing checks     | `node tools/check` — 5.5 s, green                                                                                                          | repo                  |
| Browser self-test   | `?test=1` then key `0`; checks draw calls ≤300, tris ≤800k, textures ≤60                                                                   | `harness/selftest.js` |
| Tests / lint / CI   | **none**                                                                                                                                   | repo                  |
| Docs                | no README, LICENSE, CONTRIBUTING, ARCHITECTURE                                                                                             | repo                  |
| Assets              | 732 MB, gitignored; pinned HF dataset `harpreetsahota/grand-theft-gpu-assets@2cb6388`                                                      | `tools/catalog.json`  |
| Licensing           | CC0 814, MIT 431, Apache-2.0 52, CC-BY 24, OFL 4, ODbL 1; no non-commercial                                                                | `tools/catalog.json`  |
| Architectural smell | mutable `game` aggregate grows to ~50 fields in `main.js:95-193`; 11 files read it, several write it                                       | audit                 |
| Layering violations | `core/prefetch.js` imports `world/*`, `entities/*`, `systems/missions`; `world/cablecar.js`, `looseprops.js`, `frontage.js` drive gameplay | audit                 |
| Platform singletons | `core/input.js` listens to `window` at import; `core/physics.js` exposes a module `phys`; `config.js` reads `location` at import           | audit                 |

The existing `tools/check` is unusually strong for a hobby repo: it is already a geometry and
content integration suite. We build on it rather than replacing it.

---

## 2. Principles

1. **`main` stays playable and deployable.** All refactor work happens on `refactor/foundation`
   and short-lived branches cut from it. `main` only receives verified phase cutovers.
2. **Behavior preservation over cleverness.** A refactor PR changes structure, never gameplay.
   If a bug must be fixed, it is a separate PR with its own test.
3. **Characterize before you cut.** Every phase starts by recording what "correct" looks like:
   self-test pass, fixed-pose screenshots, draw-call/triangle/texture budgets.
4. **Strangler, not rewrite.** Add the new seam beside the old code, migrate call sites one at
   a time, then delete the old path. No big-bang module moves.
5. **Every PR is green and revertable.** One logical change per PR; CI green; no mixed
   formatting + behavior diffs.
6. **One writer per file.** Parallel agents own disjoint file sets; the orchestrator merges.

---

## 3. Verification gates (the safety net)

These are the gates a refactor PR must pass, in order. Tiers 1–3 run on every PR; tier 4 runs on
PRs touching `src/` and nightly on `main`; tier 5 is the human sign-off before a phase cutover.

| Tier | Gate                                                 | Command         | Runtime  |
| ---- | ---------------------------------------------------- | --------------- | -------- |
| 1    | Unit tests (pure modules)                            | `npm test`      | < 5 s    |
| 2    | Static game invariants                               | `npm run check` | ~6 s     |
| 3    | Production build                                     | `npm run build` | ~3 s     |
| 4    | Headless boot smoke + in-browser self-test + budgets | `npm run smoke` | 60–120 s |
| 5    | Human playtest checklist                             | see §3.1        | ~10 min  |

`npm run verify` runs tiers 1–3 locally; CI adds 4.

### 3.1 Human playtest checklist (phase cutover only)

- Spawn, walk, sprint, jump, enter/exit the parked car.
- Drive a full block: steering, handbrake, boost, camera, collisions.
- Ride a micromobility vehicle and dock it.
- Start a mission, talk to an NPC, fail/complete one.
- Night toggle (`N`), pause menu (`Esc`), radio (`Q`), minimap.
- Console: no `SELFTEST FAIL`, no uncaught errors, loading screen removed.

---

## 4. Branch and merge protocol

```
main ──●─────────────────────────●──────────────●───►  (always playable)
         \                       /              /
          ●── baseline tag      / phase 2      /
           \                   /              /
refactor/foundation ──●──●──●──●──●──●──●──●──●──────►  (integration)
                       \  /  \  /  \  /
                        PRs from refactor/<area>
```

- `refactor/foundation` is long-lived. Each workstream branches `refactor/<area>` from it.
- PR → `refactor/foundation`, CI required, one reviewer/verifier agent.
- **Phase cutover** = merge `refactor/foundation` → `main` with a signed tag
  (`phase-1-oss`, `phase-2-decoupling`, …). Rollback is `git revert -m 1` or the tag.
- Weekly (or before each cutover) merge `main` → `refactor/foundation` to avoid drift.
- Never force-push `main`; never commit generated assets.

If a phase cutover feels risky, it is too large. Split it.

---

## 5. CI/CD

### 5.1 PR pipeline (GitHub Actions)

| Job              | Steps                                                                                 | Assets | Target |
| ---------------- | ------------------------------------------------------------------------------------- | ------ | ------ |
| `static`         | `npm ci` · `npm test` · `npm run build` · lint (phase 1)                              | no     | ~45 s  |
| `invariants`     | restore asset cache · `npm run check`                                                 | yes    | ~60 s  |
| `smoke`          | restore asset cache · `npm run smoke` (Playwright + system Chrome, SwiftShader WebGL) | yes    | ~2 min |
| `deploy-preview` | on PR, deploy `dist` to preview URL                                                   | yes    | ~1 min |

Asset cache key: hash of `tools/catalog.json` (`dataset@revision`). First run downloads the
pinned HF revision; later runs restore. Do not store binaries in git or LFS.

### 5.2 CD

- `main` green → production deploy (static host: Vercel / Netlify / Cloudflare Pages).
- Preview deploy per PR — reviewers can click and play the branch.
- Required before CD: `vite.config.js` with `base` from env, and an env-driven asset origin
  (`ASSET` in `core/config.js` is currently hard-coded to `/assets/gt-gpu/`). GitHub Pages
  only becomes viable after that.
- Releases: SemVer `0.x`, tag + human `CHANGELOG.md`; deploy artifacts, not `dist` in git.

### 5.3 Blocker

The repo has **no git remote**. Workflow files can land now but stay dormant until a GitHub
repository exists and branch protection requires the checks.

---

## 6. Target architecture

```
src/
  main.js          # bootstrap only: create app, start loop
  boot/            # composition root, prefetch, startup ordering, app context
  core/            # loop, clock, events, math, config schema (no DOM globals)
  platform/        # input, audio, renderer, DOM/fonts, physics adapter
  sim/             # player, vehicle, ped, traffic, heat, missions, ride, tram
  content/         # TUNE/PAL, cast, kinds, livery schemes, ride specs, strings
  world/           # deterministic map/geometry builders (no gameplay state)
  render/          # three views: vehicle model/wheels, ped view/atlas, sky, fx, shadows
  ui/              # hud, minimap, pause
  harness/         # test keys, self-test, telemetry, chase bot (dev-only)
test/
  unit/            # node:test for pure modules
  smoke/           # Playwright boot + self-test + screenshots
docs/
  ARCHITECTURE.md  ASSET_GUIDE.md  history/
```

Layering rule: `content → core → world/render/sim → boot → main`. `platform` is a leaf.
`world` and `render` never import `sim` or each other's runtime state.

### 6.1 The `game` object

Keep it temporarily as a **façade**, but freeze its shape in a documented `GameContext` type
(JSDoc). New systems take explicit dependency objects (`{ net, phys, groundY, events }`) and a
narrow slice of the context. Migration order: `heat`, `guide`, `telemetry`, `player`, `traffic`,
then the rest. Remove `window.__game` only after the smoke test can boot without it (use a
`?debug=1` opt-in instead).

### 6.2 Module splits (highest payoff first)

1. `entities/vehicle.js` → `render/vehicleModel.js` (geometry/wheels/livery, `:51-1000`) +
   `sim/vehicle.js` (`Vehicle`, `:1037-1295`) with injected physics.
2. `systems/peds.js` → `sim/ped.js` (movement/crowding/hits, `:246,821,907`) +
   `render/pedView.js` (avatar/atlas/shadows, `:121-245,451-474,960`).
3. `world/cablecar.js` → keep builder in `world/`, move tram driving/boarding to `sim/tram.js`.
4. Move `looseprops.js` / `frontage.js` test-key handlers into `harness/`.
5. Extract the tick pipeline (`main.js:224-302`) into `core/loop.js` as an ordered stage list.
6. Move boot/persistent state (`main.js:47-193`) into `boot/`; fix `core/prefetch.js` inversion.
7. Instance-ize `platform/input`, `platform/physics`; inject config (`createConfig(search)`).

---

## 7. Phases, owners, exit criteria

### Phase 0 — Safety net and reproducible dev environment (no game-code changes)

- [x] Tag baseline; create `refactor/foundation`.
- [x] Unit tests for `utils/math`, `utils/heap`, `utils/events` (`node:test`, zero deps).
- [x] `npm run check` / `test` / `verify`.
- [x] Playwright boot smoke: loads `?test=1`, waits for app, presses `0`, asserts
      `SELFTEST PASS`, fails on page errors; writes `test/artifacts/smoke.png`.
- [x] `.github/workflows/ci.yml` (static + invariants + smoke, asset cache).
- [x] `.gitignore` for `.DS_Store`, `.claude/`, test artifacts.
- [x] Asset bootstrap: `npm run assets:fetch` (pinned HF dataset) and `assets:check`.
- [x] `vite.config.js` with env `base`; env-driven asset origin still TODO (Phase 4/CD).
- [x] `tools/attribution.mjs` → root `ATTRIBUTION.md` generated from `catalog.json`.

**Exit:** a fresh clone + `npm run assets:fetch` + `npm run verify` + `npm run smoke` is green.
Verified locally on the baseline (`SELFTEST PASS`, draw calls 267–278, triangles 650–699 k,
asset textures 38).

### Phase 1 — Open-source baseline

- [x] LICENSE (MIT, code only; assets separately licensed), README, CONTRIBUTING, ARCHITECTURE,
      ASSET_GUIDE, CODE_OF_CONDUCT, SECURITY, CHANGELOG, ROADMAP.
- [x] Archive agent logs to `docs/history/`; move `mocks/` to `docs/mocks/`; add `.editorconfig`.
- [x] PR/issue templates, CODEOWNERS placeholder.
- [x] Name/trademark and ODbL policy decided and documented (keep the parody; ODbL noted in
      `ATTRIBUTION.md`).
- [ ] Add ESLint flat config + Prettier; **ratchet** only changed files at first (`--since`).
- [ ] Add `tsc --noEmit --allowJs --checkJs --skipLibCheck` on a growing include list.
- [ ] Configure GitHub labels and branch protection once the remote exists.

**Exit:** a stranger can find, run, and correctly license the project from the README alone.

### Phase 2 — Decoupling foundations (behavior-neutral)

- [x] Config injection (`createConfig`), injectable asset origin, `GameContext` typedef.
- [x] Extract `core/loop.js`; `main.js` is bootstrap only.
- [x] Move harness-only systems to `harness/`; frontage audit evicted from `world/`.
- [x] Extract `content/palette.js` and `content/tuning.js` (re-exported by config).
- [x] Tests: `drivepath`, `band`, `config`, plus the Phase 0 units.
- [ ] Instance-ize platform input/physics; boot/ composition root extraction.

**Exit:** tiers 1–4 green; only the `main.js` composition root imports `harness/`.

### Phase 3 — God-module decomposition

- [x] `vehicle.js` (1,296 ln) → `render/vehicleModel.js` + `entities/vehicle.js` (270 ln).
- [x] `peds.js` (1,001 ln) → `sim/ped.js` (465 ln) + `systems/peds.js` (544 ln).
- [x] Test-key modules out of `world/` (frontage and loose-prop keys).
- [x] Pure kerb-step helper moved to `sim/kerbstep.js`, keeping `sim/` free of `systems/` imports.
- [ ] `cablecar.js` runtime → `systems/tram.js`.
- [ ] Missions state machine split from spawning.
- [ ] Add headless Rapier sim tests for suspension, steering, ped stride, crowding.
- [ ] Deeper render/sim interface for `Ped` (avatar view behind an interface).

**Exit:** no runtime module over ~600 lines; tests cover every extracted pure function.

### Phase 4 — Coverage, determinism, performance

- [x] Perf budgets enforced in CI via the in-browser self-test (draws/tris/textures).
- [x] Boot-time budget in `npm run smoke` (`SMOKE_BOOT_BUDGET_MS`, default 90 s).
- [x] Deterministic unit coverage for pure modules: config, content, math, heap, events,
      DrivePath, band, and the headless Rapier ground/raycast/step adapter.
- [x] Good-first-issue backlog in `docs/GOOD_FIRST_ISSUES.md`.
- [x] Structural screenshot baseline for the fixed spawn city view, with a coarse signature
      that survives GPU/driver differences (`test/baselines/spawn-city.png`).
- [ ] Deterministic Rapier sim scenarios (suspension, steering, crowd) in Node.
- [ ] Coverage target: 60 % of `core/`, `sim/`, `world/` logic (not render).

**Exit:** a rendering regression or perf regression fails CI without a human.

### Phase 5 — Community launch

- [x] CI workflow with the three required gates and asset caching.
- [x] `docs/DEPLOY.md`: host options, asset origin, release checklist.
- [x] `docs/GITHUB_SETUP.md`: repository, branch protection, labels, backlog, security.
- [ ] Create the GitHub repository and enable branch protection (owner action).
- [ ] Preview/production deploys; tagged release.
- [ ] `good first issue` backlog from the roadmap; discussion/issue templates.
- [ ] Publish the asset guide (catalog entry + HF upload, license + source URL required).

**Exit:** an external contributor merges a gameplay or art PR using only public docs.

### Status

Phase 0 and Phase 1 are cut over to `main` (`phase-1-oss`). Phase 2 is cut over
(`phase-2-decoupling`). Phase 3 decomposition is merged or in progress: vehicle and pedestrian
modules split, frontage and loose-prop probes moved to `harness/`. Remaining Phase 3 items —
the cable-car runtime split, the missions state machine, and a render interface for `Ped` —
need deterministic tests before they are worth the risk.

---

## 8. Agent setup

Agents work in isolated worktrees and own disjoint files. The orchestrator (this session)
integrates and runs the gates.

| Role          | Scope                                            | Writes                                                               |
| ------------- | ------------------------------------------------ | -------------------------------------------------------------------- |
| `verifier`    | independent review + run tiers 1–4 on every wave | none                                                                 |
| `test-infra`  | CI, smoke, unit-test harness                     | `.github/`, `test/`, `package.json`                                  |
| `docs-oss`    | README/CONTRIBUTING/ARCHITECTURE/ATTRIBUTION     | `docs/`, root markdown, `LICENSE`                                    |
| `platform`    | config, input, physics, renderer adapters        | `src/core/`, `src/platform/`                                         |
| `boot-loop`   | composition root, loop stages, context type      | `src/boot/`, `src/main.js`                                           |
| `sim-vehicle` | vehicle split + tests                            | `src/entities/vehicle.js`, `src/sim/vehicle*`, `src/render/vehicle*` |
| `sim-peds`    | peds split + tram/looseprops eviction            | `src/systems/peds.js`, `src/sim/ped*`, `src/render/ped*`             |
| `content`     | TUNE/PAL/cast/strings extraction                 | `src/content/`, `src/core/config.js`                                 |

Rules: one agent per file set; no agent edits `main`; every agent runs `npm run verify` before
handing back; verifier signs off with a report of commands + results.

---

## 9. Risk register

| Risk                                   | Likelihood | Mitigation                                                         |
| -------------------------------------- | ---------- | ------------------------------------------------------------------ |
| Refactor silently changes feel         | High       | fixed-pose screenshots, self-test, human checklist per phase       |
| `main` drifts from foundation          | Medium     | weekly `main → foundation` merge; phase cutovers                   |
| Assets make CI slow/unreliable         | High       | pinned HF revision + Actions cache; boot-subset tier               |
| Headless WebGL flaky                   | Medium     | SwiftShader flags; retry once; smoke is advisory until stable      |
| License/attribution omission on launch | Medium     | generated `ATTRIBUTION.md`; catalog lint requires license + source |
| Trademark/name challenge               | Medium     | decide rename policy before public launch (§10)                    |
| Contributor cannot run game            | High       | one-command asset fetch + README quickstart                        |
| Large diffs hide bugs                  | High       | one seam/PR; verifier reviews; no format churn mid-refactor        |

---

## 10. Owner decisions (settled 2026-12-05)

1. **Code license**: MIT. `LICENSE`, `package.json` and the README badge already say so; assets
   keep their own licenses.
2. **Name**: keep the GTA-adjacent parody (Grand Theft GPU / San Silicon) for public launch.
3. **Cadence**: keep stacking features on `main`; no release announcement for `v0.6.0` yet.
4. **Hosting**: the Hugging Face Space (instrumented) plus GitHub Pages (telemetry-free), instead
   of Vercel / Netlify / Cloudflare Pages. Assets stay on the pinned HF dataset.
5. **Agent logs**: stay local only; they are never committed.

---

## 11. Definition of done for any PR

`npm ci && npm run verify` green; `npm run smoke` green for `src/` changes; no new real-world
names in player-visible text; new assets carry `license` + `source_url`; no binaries in git;
no file grows past ~600 lines; public interfaces have JSDoc; PR description states what was
moved and what was intentionally _not_ changed.
