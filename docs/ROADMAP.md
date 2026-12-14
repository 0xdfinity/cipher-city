# Roadmap

Short and honest. The detailed refactor sequencing lives in
[REFACTOR_PLAN.md](REFACTOR_PLAN.md); this page is the public view.

## Now — make the repository contributable

- Safety net and CI (done): unit tests, headless smoke, asset bootstrap, attribution.
- Documentation and community files: README, CONTRIBUTING, ARCHITECTURE, ASSET_GUIDE, license.
- Repository hygiene: archive agent logs, ignore local worktrees, document the asset workflow.
- Add ESLint/Prettier and a `checkJs` ratchet on new and changed files.

## Next — decouple the code without changing the game

- Injectable config and platform adapters (input, physics, renderer) so logic runs in Node.
- A documented `GameContext` façade; systems take explicit dependencies.
- Extract the boot sequence and the fixed-step loop into their own modules.
- Split the largest modules: `vehicle.js`, `peds.js`, the tram/system code inside `world/`.
- Unit tests for the pure world logic: road graph, band, setbacks, corners, foot graph.

## Then — prove it stays correct

- Deterministic simulation scenarios for vehicles, pedestrians and traffic.
- Fixed-pose screenshot baselines compared in CI.
- Perf budgets enforced automatically (draw calls, triangles, textures, boot time).

## Later — community growth

- Preview deploy per pull request; production deploy from `main`.
- `good first issue` backlog for gameplay, art and performance.
- Asset contributions through the catalog + Hugging Face workflow.
- Accessibility: remappable keys, reduced motion, text scaling.

## Ideas without an owner

These are proposals, not commitments. Open an issue if you want to take one.

- More mission types and a repeatable contract board.
- Additional districts and interiors built from the existing street graph.
- Vehicle variety and handling profiles.
- Photo mode and replay capture.
- Controller support.
