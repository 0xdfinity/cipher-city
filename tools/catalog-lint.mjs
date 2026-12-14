#!/usr/bin/env node
// Validate tools/catalog.json before it can break a fetch, a credit or a build.
//
// Run by `npm run catalog:lint` and in CI. Exits non-zero with one line per problem.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED = new Set(['CC0-1.0', 'MIT', 'Apache-2.0', 'CC-BY-3.0', 'CC-BY-4.0', 'OFL-1.1', 'ODbL-1.0']);
const REQUIRED = ['id', 'name', 'license', 'source', 'source_url'];

const catalog = JSON.parse(readFileSync(path.join(ROOT, 'tools/catalog.json'), 'utf8'));
const errors = [];
const ids = new Set();

if (!catalog.dataset || !catalog.revision) errors.push('catalog must pin dataset and revision');
if (!Number.isInteger(catalog.version) || catalog.version < 1)
  errors.push('catalog.version must be a positive integer');
if (!Array.isArray(catalog.assets) || catalog.assets.length === 0)
  errors.push('catalog.assets must be a non-empty array');

for (const [i, a] of (catalog.assets || []).entries()) {
  const at = a?.id || `assets[${i}]`;
  for (const key of REQUIRED) if (!a?.[key]) errors.push(`${at}: missing ${key}`);
  if (a?.license && !ALLOWED.has(a.license)) errors.push(`${at}: license ${a.license} is not allowed`);
  if (a?.source_url && !/^https?:\/\//.test(a.source_url)) errors.push(`${at}: source_url must be an http(s) URL`);
  if (!a?.url && !a?.maps) errors.push(`${at}: needs url or maps`);
  for (const [kind, url] of Object.entries(a?.maps || {})) {
    if (!url.startsWith('/assets/')) errors.push(`${at}: maps.${kind} must live under /assets/`);
  }
  if (a?.url && catalog.url_prefix && !a.url.startsWith(catalog.url_prefix)) {
    errors.push(`${at}: url does not start with ${catalog.url_prefix}`);
  }
  if (a?.id) {
    if (ids.has(a.id)) errors.push(`${at}: duplicate id`);
    ids.add(a.id);
  }
}

if (errors.length) {
  console.error(`catalog: ${errors.length} problem${errors.length === 1 ? '' : 's'}`);
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
const byLicense = {};
for (const a of catalog.assets) byLicense[a.license] = (byLicense[a.license] || 0) + 1;
console.log(
  `catalog ok: ${catalog.assets.length} assets, ${Object.entries(byLicense)
    .map(([k, v]) => `${k} ${v}`)
    .join(', ')}`,
);
