# GitHub Setup

The repository is at <https://github.com/harpreetsahota204/GT-GPU> (public). `main` is the
playable branch, `refactor/foundation` is the integration branch, and the phase tags mark
verified cutovers. This page is the runbook for pushing it and applying the protections the CI
expects. Pushing a repository that contains `.github/workflows/` requires a token with the
`workflow` scope:

These commands create a repository and change account-level settings. Run them yourself when
you are ready; nothing here is executed automatically.

## 1. Create the repository and push

```bash
# private first, so you can inspect the result before making it public
gh repo create <owner>/grand-theft-gpu --private --source . --remote origin
git push -u origin main
git push origin refactor/foundation
git push --tags
```

Then, in **Settings → General**, set the default branch to `main`. Make the repository public
when the docs and license look right (**Settings → General → Change visibility**).

## 2. Require the CI gates

The workflow jobs are named `Unit tests + build`, `Game invariants` and `Browser boot smoke`.
Require them on `main`:

```bash
gh api -X PUT repos/<owner>/grand-theft-gpu/branches/main/protection \
  -F required_status_checks.strict=true \
  -F 'required_status_checks.contexts[]=Unit tests + build' \
  -F 'required_status_checks.contexts[]=Game invariants' \
  -F 'required_status_checks.contexts[]=Browser boot smoke' \
  -F enforce_admins=false \
  -F required_pull_request_reviews.required_approving_review_count=1 \
  -F required_pull_request_reviews.dismiss_stale_reviews=true \
  -F restrictions= \
  -F allow_force_pushes=false \
  -F allow_deletions=false
```

For a solo project, lower `required_approving_review_count` to `0` but keep the checks. Do not
disable the checks: they are the safety net that makes the refactor reversible.

## 3. Labels

```bash
gh label create bug             --color d73a4a --description "Something is broken"
gh label create gameplay        --color 1d76db --description "Gameplay, missions, feel"
gh label create art             --color a2eeef --description "Models, textures, lighting"
gh label create performance     --color fbca04 --description "Frame time, draw calls, memory"
gh label create assets          --color c2e0c6 --description "Catalog, licensing, pipeline"
gh label create docs            --color 0075ca --description "Documentation and guides"
gh label create tooling         --color 5319e7 --description "CI, tests, build"
gh label create good first issue --color 7057ff --description "Scoped, low-risk, documented"
gh label create needs-triage    --color e4e669 --description "Not yet classified"
gh label create blocked         --color 000000 --description "Waiting on a decision or dependency"
```

## 4. Seed the contributor backlog

`docs/GOOD_FIRST_ISSUES.md` is written to be split into issues. Create one per section, for
example:

```bash
gh issue create \
  --title "Generate the music credits from the catalog" \
  --label good first issue,docs \
  --body "See docs/GOOD_FIRST_ISSUES.md → Small → Generate the music credits from the catalog."
```

Repeat for the other items; keep the acceptance criteria in the issue body.

## 5. Security

Enable **Settings → Code security → Private vulnerability reporting** so `SECURITY.md` has a
working channel. Dependabot alerts are worth enabling; the game has few dependencies and a
clean license set.

## 6. Deploy

Pick a host and follow [DEPLOY.md](DEPLOY.md). Set `VITE_ASSET_BASE` to the CDN that serves
`public/assets/gt-gpu/`, and require the CI checks on the deploy workflow too.

## 7. Housekeeping before the first public push

- The pre-refactor state is tagged `baseline-pre-refactor-2026-12-04`; every phase has a tag.
- `main` and `refactor/foundation` should point at the same commit after a cutover. If they
  diverge, merge `main` into `refactor/foundation` and re-run the gates.
- Local agent worktrees under `.claude/worktrees/` are gitignored and can be large. Remove them
  only after confirming none contains unmerged work:
  `git worktree list` then `git worktree remove <path>`.
- `dist/`, `tools/shots/` and `.scratch/` are local build output; they are not pushed.
