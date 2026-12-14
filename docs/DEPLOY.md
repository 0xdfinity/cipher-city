# Deploying

This is a static Vite build plus a 732 MB asset set. A deployment has two parts: the small
`dist/` bundle and the assets from the pinned Hugging Face dataset. Keep them separate so a
redeploy does not re-upload the asset set.

## What CI already does

`.github/workflows/ci.yml` runs on every push and PR:

1. `static` — unit tests, lint, typecheck, format check, production build.
2. `invariants` — `tools/check` with the asset cache restored.
3. `smoke` — headless Chrome boots the build and the in-browser self-test passes.

The smoke step fails when the loading card is still up after `SMOKE_BOOT_BUDGET_MS` (default
90 s), measured from navigation. It also honours `SMOKE_NO_BUILD`, `SMOKE_URL`, `SMOKE_POSES`
and `SMOKE_UPDATE_BASELINE`; see the header of `tools/smoke.mjs`.

Enable branch protection on `main` and require these three checks before merge.

## Build once

```bash
npm ci
npm run assets:fetch          # local only; CI restores the cache instead
VITE_ASSET_BASE=https://cdn.example.com/gt-gpu/ npm run build
```

`VITE_ASSET_BASE` changes the runtime asset root (`core/config.js`). It must end with `/`.
Without it the build expects `/assets/gt-gpu/` next to `index.html`.

`base` in `vite.config.js` is separate: set `VITE_BASE=/repo-name/` when hosting the bundle
under a subpath (for example GitHub Pages). The two can be combined.

## Hosting options

All three give a preview URL per pull request and a production URL for `main`.

### Vercel

`vercel.json` in the repo root pins the deploy configuration, so the dashboard only needs the
environment variables.

#### One-time setup

1. Push the repository to GitHub and import it at [vercel.com/new](https://vercel.com/new).
   The framework preset **Vite** is auto-detected; `vercel.json` pins it too.
2. Build settings come from `vercel.json`; leave the dashboard defaults:
   install `npm ci`, build `npm run build`, output directory `dist`.
3. Add the environment variables below in Project → Settings → Environment Variables,
   scoped to **Production and Preview**:

| Variable             | Value                                                                                                                     | Notes                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `VITE_ASSET_BASE`    | `https://huggingface.co/datasets/harpreetsahota/grand-theft-gpu-assets/resolve/0710a1166a8f79f432afba62242cf22ea520d346/` | Dataset and revision come from `tools/catalog.json`. Must end with `/`. Inlined at build time: redeploy after changing it. |
| `VITE_SEPOLIA_RPC`   | `https://ethereum-sepolia-rpc.publicnode.com` (or your own Sepolia RPC)                                                   | Used for chain reads and when the wallet adds Sepolia.                                                                     |
| `VITE_VAULT_ADDRESS` | `0x...` (the deployed `CipherVault`)                                                                                      | Leave empty only for a build that never touches the vault.                                                                 |

`VITE_*` values are inlined into the client bundle by Vite. Never put secrets in them.

#### One-command deploys

- Git flow: push to `main` → production deployment; every other branch or PR → preview.
- CLI flow: `vercel link` once, then `vercel --prod` (or `vercel` for a preview) from the repo
  root. `vercel.json` is picked up automatically.

#### Preview vs production

- **Production** is the `main` branch (or a `vercel --prod` deploy) and serves the project's
  domain. **Preview** deployments get a unique URL per push/PR.
- Use the same env var values for both unless you deploy a separate test contract; then scope a
  different `VITE_VAULT_ADDRESS` to Preview.
- Changing any `VITE_*` variable requires a new deployment (Deployments → ⋯ → Redeploy).
- Vercel Authentication can protect preview URLs by default. If a judge or teammate should open
  a preview link, check Project → Settings → Deployment Protection.

#### Hobby plan limits (what this deploy uses)

The free Hobby plan is for personal, non-commercial use - a hackathon submission fits; a
monetized launch does not (upgrade to Pro). Relevant limits:

- **100 GB Fast Data Transfer / month** - only the ~7 MB app shell is served here; the asset
  set stays on the Hugging Face CDN.
- **10 GB Deployment Storage** - each retained build is a few MB.
- **300 s max function duration** (2 GB / 1 vCPU) - not used: this deployment is static, with
  no `api/` functions.
- 45 min build cap, 1 concurrent build, 100 deployments/day.

#### What `vercel.json` does

- Rewrites unknown paths to `/index.html` for the SPA, while skipping `/assets/*` so a missing
  asset returns 404 instead of HTML. Vercel checks the filesystem before rewrites, so real
  files are never shadowed.
- `/assets/*`: `Cache-Control: public, max-age=31536000, immutable` (Vite output is hashed)
  and `Access-Control-Allow-Origin: *` (needed only when the asset set is self-hosted under
  `/assets/`; harmless otherwise). `/assets/nav/*` is the exception: the pedestrian navmesh is
  unhashed, so it revalidates after 5 minutes.
- `index.html` and `/`: `Cache-Control: no-cache`, so new builds are picked up immediately.
- `*.wasm`: `Content-Type: application/wasm` (Vercel infers this, but `nosniff` makes it
  worth pinning).
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `Permissions-Policy` denying camera, microphone, geolocation, payment and USB.
  `accelerometer`/`gyroscope` are intentionally not enabled - add `accelerometer=(self),
gyroscope=(self)` only if a tilt control ships. `Cross-Origin-Opener-Policy` /
  `Cross-Origin-Embedder-Policy` are intentionally absent: the app does not need
  `SharedArrayBuffer`, and `require-corp` would block the Hugging Face assets.

#### Vercel troubleshooting

| Symptom                             | Likely cause                                      | Fix                                                                                                                   |
| ----------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Blank page / 404 on a deep link     | SPA rewrite missing or shadowed                   | Keep the `rewrites` entry in `vercel.json`; redeploy. Vercel serves real files before rewrites.                       |
| 404s for `/assets/gt-gpu/...`       | `VITE_ASSET_BASE` wrong or missing trailing slash | Set it to the dataset revision URL ending in `/`; redeploy (Vite inlines it at build time).                           |
| Assets blocked by CORS              | Asset host sends no `Access-Control-Allow-Origin` | The HF CDN sends `*`; for a self-hosted bucket configure CORS, and `/assets/*` on Vercel gets `*` from `vercel.json`. |
| Old code after a deploy             | Browser cached `index.html`                       | It is `no-cache` now; hard-refresh once. Hashed `/assets/*` are immutable by design.                                  |
| `wasm` fails to instantiate         | Wrong `Content-Type`                              | `vercel.json` pins `application/wasm` for `*.wasm`.                                                                   |
| Preview URL asks for a Vercel login | Deployment Protection                             | Project → Settings → Deployment Protection, or share the production URL.                                              |
| Wallet connects to the wrong chain  | `VITE_SEPOLIA_RPC` missing/stale                  | Set the variable, redeploy, reconnect.                                                                                |

Do not deploy from a checkout where `public/assets/gt-gpu/` is populated: Vite copies `public/`
into `dist`, and the 732 MB set would land in the deployment. Git deploys never see it
(gitignored), and the CLI honours `.gitignore`.

### Netlify

- `netlify.toml`:
  ```toml
  [build]
    command = "npm run build"
    publish = "dist"
  ```
- Set `VITE_ASSET_BASE` in Site settings → Environment variables.

### Cloudflare Pages

- Build command `npm run build`, output directory `dist`.
- Set `VITE_ASSET_BASE` in Settings → Environment variables.
- Pages serves 25 MB per file by default; the largest asset files are under that, but verify
  before choosing it.

### GitHub Pages

`.github/workflows/pages.yml` publishes a playable build on every push to `main`. Set
Settings → Pages → Source to "GitHub Actions" once.

- Base path: `VITE_BASE=/<repo>/`.
- Assets: served from the pinned dataset on the Hugging Face CDN via `VITE_ASSET_BASE`
  (`https://huggingface.co/datasets/<dataset>/resolve/<revision>/`). The 732 MB set never touches
  the 1 GB Pages limit.
- Only the `pages` asset tier is fetched onto the origin: the HUD font faces and the loading
  poster, which CSS/HTML reference by path
  (`npm run assets:fetch -- --tier pages`).
- **No play data is collected on Pages.** The Space's instrumentation is a server-side logger
  injected by `space/session.py`; this workflow builds the same game as a plain static site and
  fails the job if any `/api/events`, `/api/frame` or `/api/heartbeat` string reaches `dist`.

## Serving the assets

The asset files are GLB, textures, audio and JSON fetched at runtime, so the host must send
permissive CORS headers (`Access-Control-Allow-Origin: *`) and correct content types. A bucket
(Cloudflare R2, S3, Backblaze) behind a CDN is the cheapest option; copy the output of
`npm run assets:fetch` (`public/assets/gt-gpu/`) to the bucket root and point
`VITE_ASSET_BASE` at it.

Keep the dataset revision in `tools/catalog.json` as the source of truth. When it changes,
update the revision, re-fetch, regenerate `ATTRIBUTION.md`, and re-upload.

## Release checklist

1. `npm run verify` and `npm run smoke` green on `main`.
2. `npm run attribution` produces no unexpected diff, and the screenshot baseline passes (or
   was intentionally regenerated).
3. Tag the release (`v0.x.y`) and update `CHANGELOG.md`.
4. Deploy `main`; open the preview and play: spawn, drive, enter/exit, pause, night.
5. Check the browser console for page errors and `SELFTEST FAIL`.

## Secrets

Do not commit host tokens. Use the platform's environment/secret store. The CI workflow needs
no secrets today; deploy workflows should read a token from GitHub Actions secrets.
