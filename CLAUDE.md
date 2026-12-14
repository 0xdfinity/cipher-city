# Claude Code

Read [AGENTS.md](AGENTS.md) before changing code. It is the canonical guide for AI agents in
this repository: branch rules, verification gates, module boundaries and conventions.

The short version:

- Never commit to `main`; work on a branch and open a PR.
- Run `npm run verify` and, for `src/` changes, `npm run smoke` before handing back.
- Keep refactors behavior-preserving; land gameplay fixes in separate PRs with a test.
- No binaries in git; assets are fetched from the pinned dataset.
- One writer per file when several agents work in parallel.

If assets are missing, run `npm run assets:fetch` once (about 732 MB).
