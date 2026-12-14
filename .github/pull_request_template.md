## What changed

<!-- One or two sentences. Link the issue this closes. -->

Closes #

## Type

- [ ] Bug fix
- [ ] Gameplay / content
- [ ] Refactor (no intended behavior change)
- [ ] Performance
- [ ] Docs / tooling
- [ ] Asset

## How it was tested

<!-- Commands you ran and what you saw. -->

- [ ] `npm run verify`
- [ ] `npm run smoke`
- [ ] Played it by hand (what did you try?)

## Checklist

- [ ] One logical change; no unrelated rewrites or formatting churn.
- [ ] Refactor PRs state what was moved and what deliberately did not change.
- [ ] Performance budget respected (≤300 draws, ≤750 k tris, ≤60 asset textures) or the PR
      explains the measured trade-off.
- [ ] New public functions/classes have a short JSDoc comment.
- [ ] New assets have `license` and `source_url`; `ATTRIBUTION.md` regenerated.
- [ ] No binaries committed; no new real-world names in player-visible text.
- [ ] Screenshots attached for visual changes.
