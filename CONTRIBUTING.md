# Contributing to Grand Theft GPU

Thanks for helping. This project is becoming a community game, and the goal is that a
stranger can land a change without breaking the city. These rules exist to make that possible.

## Ground rules

- **`main` is always playable.** Never commit directly to it. Large refactors live on
  `refactor/foundation` and land in phases; gameplay fixes and features use short-lived
  `feat/…`, `fix/…`, `docs/…` branches off `main`.
- **One logical change per pull request.** A refactor PR must not change behavior; a behavior
  change must not drag unrelated moves along with it.
- **Small beats clever.** If a PR touches more than ~400 lines, split it.
- **Respect the performance budget.** Spawn view must stay at or under **300 draw calls,
  750 k triangles and 60 asset textures** (the self-test measures all three).

## Setup

```bash
npm ci
npm run assets:fetch   # once; ~732 MB
npm run dev
```

You do not need the full asset set for unit tests or the production build. You do need it for
`npm run check` and `npm run smoke`.

### Using Nexus with Claude Code

[Nexus](https://docs.fireworks.ai/nexus) routes Claude Code through Fireworks models. It is
optional, but the repository is set up for it: [AGENTS.md](AGENTS.md) carries the agent rules
and `CLAUDE.md` points at it.

```bash
curl -fsSL https://nexus.fireworks.ai/install.sh | bash
nexus login
nexus claude            # route Claude Code through Fireworks
nexus claude status     # confirm provider and model mapping
```

`nexus claude off` restores your previous Claude Code settings. See the README for the full
command set.

## Finding work

- `good first issue` — scoped, documented, low-risk. The in-repo list is
  [docs/GOOD_FIRST_ISSUES.md](docs/GOOD_FIRST_ISSUES.md).
- `bug`, `gameplay`, `art`, `performance`, `docs`, `assets` label the rest.
- The [roadmap](docs/ROADMAP.md) shows what is planned.
- For a large change, open an issue first so nobody duplicates work.

## Before you open a PR

Run the gates locally:

```bash
npm run verify   # tests + lint + typecheck + format + invariants + build
npm run smoke    # headless boot + in-browser self-test (src changes)
```

`npm run smoke` uses your installed Google Chrome. If the live-scene self-test fails on a
transient measurement, it retries; three consecutive failures are a real failure.

It also compares a fixed, actor-free city view against `test/baselines/spawn-city.png` using a
coarse structural signature. If you intentionally changed the city's look (geometry, materials,
lighting), regenerate the baseline and review the image before committing it:

```bash
SMOKE_UPDATE_BASELINE=1 npm run smoke
```

For a visual audit, `SMOKE_POSES=1 npm run smoke` captures the four test-mode scenarios into
`test/artifacts/pose-*.png` and reports any mission actor standing on the carriageway.

Also check by hand when your change affects feel: walk, sprint, jump, enter a car, drive a
block, brake, take a corner, ride a bike, pause and resume. The checklist in
`docs/REFACTOR_PLAN.md` §3.1 is the full version.

## Code style

- Two-space indentation, semicolons, single quotes, ES modules, no framework.
- Public functions, classes and non-obvious invariants get a short JSDoc comment.
- Comments explain **why**, not what. Dense one-line multi-statement blocks are discouraged in
  new code; prefer readable statements.
- Keep modules under ~600 lines. If a file grows past that, it probably contains two systems.
- Do not add a dependency for something the standard library or the existing stack does.

## Gameplay and world rules

- `src/world/` builders are deterministic: same inputs, same city. Do not read wall-clock time
  or randomness that is not seeded.
- The street/path graph (`tools/catalog.json`, `sf-city/*.json`) is the source of truth for
  placement. Do not hard-code private offsets beside a lane; `tools/check` rejects
  `.half + N` patterns.
- Player-visible text must not contain real-world place or brand names; `tools/check` enforces
  a banned list. This is part of the parody setting.
- New interactive content should be reachable from the spawn area or documented in the README.

## Assets

- Never commit binaries to git. Add the file to the pinned Hugging Face dataset, add a catalog
  entry with `license` and `source_url`, then run `npm run attribution`.
- Accepted licenses: CC0-1.0, MIT, Apache-2.0, CC-BY-3.0, CC-BY-4.0, OFL-1.1, ODbL-1.0.
  Non-commercial and no-derivatives assets are not accepted.
- Full workflow: [docs/ASSET_GUIDE.md](docs/ASSET_GUIDE.md).

## Commit and PR conventions

- Imperative commit subject, ≤72 characters: `Fix kerb contact on curved blocks`.
- PR description: what changed, why, how you tested it, and screenshots for visual changes.
- Link the issue it closes.
- Use the PR template; it is the review checklist.

## Review

Maintainers: the repository, branch-protection and label runbook is
[docs/GITHUB_SETUP.md](docs/GITHUB_SETUP.md).

A maintainer reviews for correctness, feel and budget. Expect feedback on structure as well as
behavior. Refactor and feature PRs are reviewed against different bars: a refactor must prove
it did not change behavior; a feature must bring a test or a reproducible check.

Be decent to each other — see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
