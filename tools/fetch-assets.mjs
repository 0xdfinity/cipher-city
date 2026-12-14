#!/usr/bin/env node
// Download the pinned game asset set into public/assets/gt-gpu.
//
// Assets are not stored in git. They live in the Hugging Face dataset recorded in
// tools/catalog.json (dataset + revision), which makes every checkout reproducible.
//
// Usage:
//   node tools/fetch-assets.mjs                  # download the full set (no-op if already present)
//   node tools/fetch-assets.mjs --check          # report presence without downloading
//   node tools/fetch-assets.mjs --force          # download even if the directory looks populated
//   node tools/fetch-assets.mjs --tier boot      # download only the spawn-area boot subset
//   node tools/fetch-assets.mjs --check --tier boot
//
// Tiers are recorded in tools/asset-tiers.json. The full set stays the default; `--tier full`
// is accepted as an explicit spelling of it.

import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = path.join(ROOT, 'public/assets/gt-gpu');
const catalog = JSON.parse(readFileSync(path.join(ROOT, 'tools/catalog.json'), 'utf8'));
const { dataset, revision } = catalog;
const tierManifest = readTiers();
const argv = process.argv.slice(2);

function readTiers() {
  const file = path.join(ROOT, 'tools/asset-tiers.json');
  if (!existsSync(file)) return { tiers: {} };
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Value of `--name value` or `--name=value`, or undefined. */
function option(name) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name) return argv[i + 1] ?? '';
    if (argv[i].startsWith(`${name}=`)) return argv[i].slice(name.length + 1);
  }
  return undefined;
}

const has = (flag) => argv.includes(flag);

/** Resolve a tier to its explicit file list, or null for the full dataset. */
function resolveTier(name) {
  if (name === 'full') return null;
  const tier = tierManifest.tiers?.[name];
  if (!tier) {
    const known = ['full', ...Object.keys(tierManifest.tiers || {})].join(', ');
    console.error(`unknown tier "${name}" (known: ${known})`);
    process.exit(1);
  }
  const files = [...(tier.city || []), ...(tier.rest || [])];
  if (files.length === 0) {
    console.error(`tier "${name}" has no files`);
    process.exit(1);
  }
  for (const f of files) {
    if (typeof f !== 'string' || path.isAbsolute(f) || f.split('/').includes('..')) {
      console.error(`tier "${name}" has an invalid path: ${f}`);
      process.exit(1);
    }
  }
  return { name, files };
}

const requestedTier = option('--tier');
const tier = requestedTier === undefined ? null : resolveTier(requestedTier);
const missing = tier ? tier.files.filter((f) => !existsSync(path.join(TARGET, f))) : [];

// The full set's marker: the city data is the asset every boot needs, so its presence means a
// completed full fetch. A tier check below tests every file the tier actually needs.
function looksFetched() {
  return existsSync(path.join(TARGET, 'sf-city/streets.json'));
}

console.log(`dataset:  ${dataset}`);
console.log(`revision: ${revision}`);
console.log(`target:   ${path.relative(ROOT, TARGET)}`);
console.log(`tier:     ${tier ? `${tier.name} (${tier.files.length} files)` : 'full (default)'}`);

if (has('--check')) {
  if (tier) {
    if (missing.length === 0) {
      console.log(`status:   present — tier ${tier.name} complete (${tier.files.length}/${tier.files.length} files)`);
      process.exit(0);
    }
    console.log(
      `status:   missing ${missing.length}/${tier.files.length} tier ${tier.name} files — run \`npm run assets:fetch -- --tier ${tier.name}\``,
    );
    for (const f of missing.slice(0, 10)) console.log(`  - ${f}`);
    if (missing.length > 10) console.log(`  … and ${missing.length - 10} more`);
    process.exit(1);
  }
  if (looksFetched()) {
    console.log('status:   present');
    process.exit(0);
  }
  console.log('status:   missing — run `npm run assets:fetch`');
  process.exit(1);
}

if (!has('--force')) {
  if (tier && missing.length === 0) {
    console.log(`status:   tier ${tier.name} already present (use --force to re-download)`);
    process.exit(0);
  }
  if (!tier && looksFetched()) {
    console.log('status:   already present (use --force to re-download)');
    process.exit(0);
  }
}

// Explicit file paths for a tier; no file arguments means "the whole dataset".
const download = (cmd) =>
  spawnSync(
    cmd,
    [
      'download',
      dataset,
      ...(tier ? tier.files : []),
      '--repo-type',
      'dataset',
      '--revision',
      revision,
      '--local-dir',
      TARGET,
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );

const cliHas = (cmd) => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0 || spawnSync(cmd, ['--help'], { stdio: 'ignore' }).status === 0;

if (cliHas('hf')) {
  const r = download('hf');
  process.exit(r.status ?? 1);
} else if (cliHas('huggingface-cli')) {
  const r = download('huggingface-cli');
  process.exit(r.status ?? 1);
}

console.error('\nThe Hugging Face CLI is required. Install it, then re-run:\n');
console.error('  python3 -m pip install -U "huggingface_hub[cli]"\n  npm run assets:fetch\n');
process.exit(1);
