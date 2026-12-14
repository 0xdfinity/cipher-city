# Lite asset tier

The full pinned asset set is large: the repo quotes ~732 MB, and the pinned dataset revision
ships LOD, mobile and unused body variants on top of what the game catalogs. Most of it is never
loaded by a spawn-area session, and some of it is never loaded at all. `lite` is a named subset
for local runs, smoke tests and demos: the boot tier plus every catalogued file that `src/`
references by a literal path. It is generated from the source, not hand-maintained, and it never
touches `tools/catalog.json`.

The full set stays the default (`npm run assets:fetch` is unchanged) and the CDN copy of the full
set is unchanged. `lite` is one more entry in `tools/asset-tiers.json` next to `boot` and `pages`.

## Commands

```bash
node tools/lite-assets.mjs --propose    # diff against the boot tier; writes nothing
node tools/lite-assets.mjs --write      # regenerate tiers.lite in tools/asset-tiers.json
npm run assets:fetch -- --tier lite     # download the tier
npm run assets:fetch -- --check --tier lite
```

`--check` reports missing files and exits 1 when anything is absent; it never downloads. A fresh
checkout with the boot tier fetched reports the 49 added files as missing.

## What is included

`node tools/lite-assets.mjs --propose` scans `src/**/*.{js,mjs,css}` (comments stripped) for:

- quoted strings starting with `/assets/gt-gpu/` (the HUD font faces, for example);
- quoted path fragments ending in an asset extension, matched to the catalog by exact path or by
  a unique suffix (`audio.js` builds full paths from a prefix constant);
- `loadJSON('...')` arguments such as `sf-city/pois.json`, which boot loads but the boot tier
  does not list.

Each match is mapped to its `tools/catalog.json` entry. On top of the 43 boot files the tier adds
49 files: `sf-city/pois.json`, the facade and ground textures the world loads at spawn, all 16
traffic vehicle models, the HUD and sign fonts, the particle texture, the heat drone, and the SFX,
engine loops and city ambience the audio system requests.

Sizes below are catalog `bytes`, counted once per entry. An entry that ships several files (a
sound pack, a font family) counts at its full catalog size even when the tier lists one file, so
the total is an upper bound per entry. Companion files that share an entry's bytes - the `sf-city`
JSON data files - have no per-file size in the catalog and are not counted separately.

| Category     |  Files | Catalog bytes |
| ------------ | -----: | ------------: |
| person       |      5 |      12.1 MiB |
| sound        |     17 |      11.4 MiB |
| map          |      5 |       8.6 MiB |
| texture      |      8 |       7.5 MiB |
| animation    |      1 |       6.4 MiB |
| prop         |     18 |       4.0 MiB |
| vehicle      |     17 |       3.8 MiB |
| motion       |      5 |       3.7 MiB |
| nature       |      8 |       1.7 MiB |
| loot         |      1 |       0.9 MiB |
| font         |      5 |       0.6 MiB |
| vfx          |      1 |       0.1 MiB |
| uncatalogued |      1 |             - |
| **total**    | **92** |  **60.7 MiB** |

The boot tier documents as ~42 MiB; the added files are roughly 18 MiB as fetched, so a lite
fetch is about 60 MiB. (`vehicles-external/sf-cable-car/sf-cable-car.glb` is a boot file with no
catalog entry, hence the "uncatalogued" row.)

## What is excluded, and why

- **Radio music** (`music-cc0/`). Eight tracks are referenced by `audio.js:8-25`, but the radio is
  opt-in and a track streams only when the station changes. They are 34.9 MiB of catalog bytes.
  A missing track is caught in `loadAudioBuffer` and the radio stays silent.
- **Meta MHR bodies** (`meta-mhr/`, 210.6 MiB of catalog bytes). No code path references them;
  they are dead weight in the dataset.
- **Rocketbox LOD and mobile variants** (`optional_tiers.lods` / `optional_tiers.mobile`). The
  loaders hardcode the full-LOD object path (`rocketbox-avatars/objects/<id>/<id>.glb` in
  `src/core/prefetch.js:16` and `src/entities/avatar.js:112`), and `fetch-assets.mjs` downloads a
  tier's file list verbatim. A mobile variant would land at `rocketbox-avatars/mobile/...`, a path
  the game never requests, so substituting it would break the reference. This is a follow-up, not
  a tier change; the propose output reports how many catalog entries have variants available.
- **Template-literal references** (crowd bodies and motions, far-city Kenney kits, footstep
  variants). The ids are chosen at runtime, so the tier does not list them. Crowd bodies and
  motions stream after the loading screen and a failed body is skipped (`peds.js` catches per
  person); far-city variants fall back when missing. A lite run has a thinner crowd and horizon,
  not a crash.
- **Crowd and traffic textures, other PBR maps, HDRI skies, every catalog entry no code
  references** (1261 of 1330 entries). The scan only adds what a literal reference can prove.

## Deploying with VITE_ASSET_BASE

The full set stays on the Hugging Face CDN; the lite tier is for local, smoke and demo builds.

```bash
# local / smoke: the default asset root, served from public/assets/gt-gpu/
npm run assets:fetch -- --tier lite
npm run dev

# demo deploy: fetch lite, then point the build at wherever you host it
npm run assets:fetch -- --tier lite
VITE_ASSET_BASE=https://your-cdn.example/gt-gpu/ npm run build
```

`VITE_ASSET_BASE` is read at build time in `src/core/config.js:27` and must end with `/`. Without
it the build expects `/assets/gt-gpu/` next to `index.html`. The app-origin `pages` tier (HUD font
faces and the loading poster referenced by path) is separate; see `docs/ASSET_GUIDE.md`.

## Keeping it honest

- Re-run `node tools/lite-assets.mjs --write` after adding a literal asset reference in `src/`;
  `--propose` shows what changed.
- Unlike `boot`, the `lite` tier is not pinned by a unit test. The propose diff is the check; a
  stale tier only means a file is missing at runtime, never a crash.
- If a new asset is added to the catalog and to `src/`, both steps are needed: the catalog entry
  (as usual) and the tier regeneration.
