# Multi-agent wave — city layout + USDCraft

Parent agent **orchestrates only**: plan, spawn subagents, merge, verify. Subagents **implement** on
isolated branches (or Claude worktrees). No two writers on the same files on `main`.

## Tracks (parallel)

| Track | Branch name | Owns (only these) | Brief |
|---|---|---|---|
| **Layout** | `fix/layout-embarcadero` | `streetmesh.js`, `corners.js`, `band.js`, `roadnet.js` (dual/fill only), `DONE.md` layout section | `CITY_LAYOUT_AUDIT.md` |
| **USDCraft A** | `fix/usdc-lane-a` | `packprops.js`, `kit.js`, `props.js` placement for Lane A leftovers; `USDCRAFT_NEXT.md` | `USDCRAFT_NEXT.md` bake rules |
| **USDCraft bake debt** | `fix/usdc-bake-debt` | hydrant (kit fallback if melt), jersey/barrier **place-only**; touch `packprops`/`props` only for those kinds | bake rules |

Do **not** parallelize two branches that both edit `packprops.js` / `props.js` — serialize USDCraft A then bake debt, or give bake debt only `packprops` MODELS line + kit and A only placement if split carefully. Prefer: **Layout ‖ USDCraft A**, then bake debt after A merges.

## Parent checklist

1. `git status` clean enough to branch (stash or leave unrelated WIP untouched).
2. Spawn subagents with the track brief + hard rules below.
3. Each subagent: branch from latest `main`, implement, `npm run build` + `node tools/check`, commit on **its** branch, push if remote exists.
4. Parent merges in order: **Layout → USDCraft A → bake debt** (or Layout ‖ A if no file overlap, then bake debt).
5. After each merge: `npm run build`, `node tools/check`, `node tools/band-audit.mjs` (layout), eye shot for USDC kinds.
6. Resolve conflicts favoring **data consumers** (no invented geometry) and **bake rules** (kit over melted pack).
7. One parent commit on `main` only if needed for merge bookkeeping; prefer merge commits per track.

## Hard rules (every subagent)

- Work only in `game_nexus_auto/`.
- **No inventing the city** — `CITY_LAYOUT_AUDIT.md` Source of truth.
- **USDCraft bake rules** — `USDCRAFT_NEXT.md`; eye gate at 2 m; kit if melt after one pass.
- Caps: ≤60 textures, ≤300 draws, ≤750k tris.
- No vehicle livery / jump / heat unless a track explicitly says so (default: no).
- Update the track’s status file (`DONE.md` / `USDCRAFT_NEXT.md`) with measured before/after.
