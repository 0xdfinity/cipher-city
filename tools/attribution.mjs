#!/usr/bin/env node
// Generate the repository's ATTRIBUTION.md from tools/catalog.json.
//
// Every asset entry carries `license`, `source` and `source_url`. This script groups them so
// contributors and players can see exactly what third-party work the game ships and under what
// terms. Run `npm run attribution` after changing the catalog; do not hand-edit the output.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(path.join(ROOT, 'tools/catalog.json'), 'utf8'));
const assets = catalog.assets || [];

// The radio stations live in src/systems/audio.js. Read the STATIONS array literal from that file
// instead of importing it (the module touches `window` only lazily, but importing gameplay code
// into a build tool is avoidable coupling). The literal holds only strings, so evaluating it in an
// empty VM context is safe.
function readArrayLiteral(source, name) {
  const anchor = source.indexOf(`const ${name} = `);
  if (anchor === -1) throw new Error(`could not find ${name} in src/systems/audio.js`);
  const start = source.indexOf('[', anchor);
  if (start === -1) throw new Error(`could not find the ${name} array literal`);
  let depth = 0;
  let quote = null;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '/' && source[i + 1] === '/') i = source.indexOf('\n', i);
    else if (ch === '/' && source[i + 1] === '*') i = source.indexOf('*/', i + 2) + 1;
    else if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unterminated ${name} array literal`);
}

const audioSource = readFileSync(path.join(ROOT, 'src/systems/audio.js'), 'utf8');
const STATIONS = vm.runInNewContext(`(${readArrayLiteral(audioSource, 'STATIONS')})`);

// Music entries carry the path the runtime loads under `hf_path`; station tracks use the same
// relative path (for example `music-cc0/dreamers/dreamers.mp3`). Match on that first, then on the
// file name and finally on the Free Music Archive / OpenGameArt page URL.
const musicAssets = assets.filter((a) => a.kind === 'music');
const stripAssetPrefix = (p) =>
  String(p || '')
    .replace(/^\/?assets\/gt-gpu\//, '')
    .replace(/^\/+/, '');
const musicByPath = new Map();
const musicByName = new Map();
const musicByUrl = new Map();
for (const a of musicAssets) {
  if (a.hf_path) musicByPath.set(stripAssetPrefix(a.hf_path), a);
  if (a.source_url) musicByUrl.set(a.source_url, a);
  const base = path.basename(a.hf_path || a.url || '');
  if (base) musicByName.set(base, musicByName.has(base) ? null : a); // null = ambiguous
}
function resolveMusic(track) {
  const key = stripAssetPrefix(track.file);
  return musicByPath.get(key) || musicByName.get(path.basename(key)) || musicByUrl.get(track.source) || null;
}

// The catalog names read like "Dreamers (triphop station): slow, hazy trip-hop ...". Drop the
// station tag and description to recover the track title; station records win when they have one.
function catalogTitle(a) {
  const raw = String(a?.name || '');
  return raw.replace(/\s*\([^()]*\bstation\b[^()]*\)\s*:?.*$/i, '').trim() || raw;
}
function catalogArtist(a) {
  return String(a?.source || '')
    .split('·')[0]
    .trim();
}
function trackCredits(track, entry) {
  const title = track.title || catalogTitle(entry);
  const artist = track.artist || catalogArtist(entry);
  return {
    title:
      title ||
      path
        .basename(track.file)
        .replace(/\.[^.]+$/, '')
        .replace(/-/g, ' '),
    artist: artist || 'Unknown artist',
    titleDerived: !track.title,
    artistDerived: !track.artist,
  };
}

// Licenses that require a notice or credit. Everything else is CC0 (public domain).
const ATTRIBUTION_REQUIRED = ['MIT', 'Apache-2.0', 'CC-BY-4.0', 'CC-BY-3.0', 'OFL-1.1', 'ODbL-1.0'];

const licenseNotes = {
  MIT: 'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files, to deal in the Software without restriction, provided the copyright and permission notices are included. See the upstream source for the full text.',
  'Apache-2.0':
    'Licensed under the Apache License, Version 2.0. You may obtain a copy at https://www.apache.org/licenses/LICENSE-2.0. Retain any NOTICE file and license text shipped with the upstream work.',
  'CC-BY-4.0':
    'Licensed under Creative Commons Attribution 4.0 International. Credit the named artist and link the license: https://creativecommons.org/licenses/by/4.0/',
  'CC-BY-3.0':
    'Licensed under Creative Commons Attribution 3.0. Credit the named creator and link the license: https://creativecommons.org/licenses/by/3.0/',
  'OFL-1.1':
    'SIL Open Font License 1.1. Retain the license text and copyright notice; reserved font names must not be used for modified versions. https://openfontlicense.org/',
  'ODbL-1.0':
    'Open Database License 1.0. The derived map/database is made available under the same license; attribution to OpenStreetMap contributors is required. https://opendatacommons.org/licenses/odbl/1-0/',
};

const esc = (s) =>
  String(s ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');
const byGroup = new Map();
for (const a of assets) {
  const key = `${a.license || 'UNKNOWN'}\u0000${a.source || 'Unknown source'}`;
  if (!byGroup.has(key))
    byGroup.set(key, {
      license: a.license || 'UNKNOWN',
      source: a.source || 'Unknown source',
      url: a.source_url || '',
      items: [],
    });
  byGroup.get(key).items.push(a);
}
const groups = [...byGroup.values()].sort((a, b) => {
  const ar = ATTRIBUTION_REQUIRED.includes(a.license) ? 0 : 1;
  const br = ATTRIBUTION_REQUIRED.includes(b.license) ? 0 : 1;
  return ar - br || a.license.localeCompare(b.license) || a.source.localeCompare(b.source);
});

const counts = new Map();
for (const a of assets) counts.set(a.license || 'UNKNOWN', (counts.get(a.license || 'UNKNOWN') || 0) + 1);

const out = [];
out.push('# Third-Party Asset Attribution');
out.push('');
out.push('<!-- Generated by tools/attribution.mjs from tools/catalog.json. Do not edit by hand. -->');
out.push('');
out.push('This file covers **third-party assets** only. The game source code is licensed under the');
out.push('`LICENSE` file in the repository root. Asset files are not distributed in git; they are');
out.push(`fetched from the pinned dataset \`${catalog.dataset}@${catalog.revision}\` documented in the README.`);
out.push('');
out.push(`Catalog version: ${catalog.version} · assets: ${assets.length} · generated from \`tools/catalog.json\`.`);
out.push('');
out.push('## License summary');
out.push('');
out.push('| License | Assets | Attribution required |');
out.push('|---|---:|---|');
for (const [lic, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
  out.push(`| ${esc(lic)} | ${n} | ${ATTRIBUTION_REQUIRED.includes(lic) ? 'yes' : 'no'} |`);
}
out.push('');
out.push('## Attribution-required assets');
out.push('');

let wroteRequired = false;
for (const g of groups) {
  if (!ATTRIBUTION_REQUIRED.includes(g.license)) continue;
  wroteRequired = true;
  out.push(`### ${esc(g.license)} — ${esc(g.source)} (${g.items.length} asset${g.items.length === 1 ? '' : 's'})`);
  out.push('');
  if (licenseNotes[g.license]) {
    out.push(`> ${licenseNotes[g.license]}`);
    out.push('');
  }
  if (g.url) {
    out.push(`Source: <${g.url}>`);
    out.push('');
  }
  if (g.license === 'ODbL-1.0') {
    out.push('The map geometry and derived city meshes in `public/assets/gt-gpu/sf-city` are a Produced Work');
    out.push('of this database. Attribution: © OpenStreetMap contributors, ODbL 1.0. Elevation: USGS 3DEP.');
    out.push('');
  }
  out.push('<details><summary>Assets in this group</summary>');
  out.push('');
  for (const a of g.items) out.push(`- \`${a.id}\` — ${esc(a.name)}`);
  out.push('');
  out.push('</details>');
  out.push('');
}
if (!wroteRequired) out.push('_None._');
out.push('');
out.push('## Public-domain assets (CC0)');
out.push('');
out.push('CC0 work requires no attribution. It is listed here for provenance and to make audits easy.');
out.push('');
out.push('| Source | Assets |');
out.push('|---|---:|');
for (const g of groups) {
  if (ATTRIBUTION_REQUIRED.includes(g.license)) continue;
  out.push(`| ${esc(g.source)}${g.url ? ` — <${g.url}>` : ''} | ${g.items.length} |`);
}
out.push('');
// Music: resolve every track the in-game radio can play to its catalog entry. Tracks that do not
// match a catalog entry are still listed, explicitly, so a missing credit is visible in review.
const stationsWithTracks = STATIONS.filter((s) => s.tracks?.length);
const musicRows = [];
const referencedMusic = new Set();
for (const station of stationsWithTracks) {
  musicRows.push({ station, tracks: [] });
  for (const track of station.tracks) {
    const entry = resolveMusic(track);
    if (entry) referencedMusic.add(entry);
    const credits = trackCredits(track, entry);
    musicRows[musicRows.length - 1].tracks.push({ track, entry, credits });
  }
}
const resolvedCount = musicRows.reduce((n, r) => n + r.tracks.filter((t) => t.entry).length, 0);
const unresolvedRows = musicRows.flatMap((r) =>
  r.tracks.filter((t) => !t.entry).map((t) => ({ ...t, station: r.station })),
);
const totalTracks = musicRows.reduce((n, r) => n + r.tracks.length, 0);

out.push('## Music');
out.push('');
out.push('The radio stations in `src/systems/audio.js` load tracks by file path. Each track below is matched');
out.push('to its `tools/catalog.json` entry; metadata that appears only in the catalog is marked.');
out.push('');
out.push(
  `${stationsWithTracks.length} stations · ${totalTracks} tracks · ${resolvedCount} resolved to catalog entries · ${unresolvedRows.length} unresolved.`,
);
out.push('');
for (const { station, tracks } of musicRows) {
  out.push(`### ${esc(station.name)}`);
  out.push('');
  for (const { track, entry, credits } of tracks) {
    const notes = [];
    if (credits.titleDerived) notes.push('title from file name');
    if (credits.artistDerived) notes.push('artist from catalog source');
    if (!entry) {
      out.push(`- **${esc(credits.title)}** — ${esc(credits.artist)} — \`${esc(track.file)}\``);
      out.push(`  - **Unresolved:** no catalog entry matches this file path; source/license must be confirmed.`);
      continue;
    }
    out.push(
      `- **${esc(credits.title)}** — ${esc(credits.artist)} · ${esc(entry.license)} · <${entry.source_url || track.source}> · catalog \`${esc(entry.id)}\``,
    );
    if (notes.length) out.push(`  - ${notes.join('; ')}`);
  }
  out.push('');
}
if (unresolvedRows.length) {
  out.push('### Unresolved station tracks');
  out.push('');
  for (const { station, track, credits } of unresolvedRows) {
    out.push(`- ${esc(station.name)} — **${esc(credits.title)}** — ${esc(credits.artist)} — \`${esc(track.file)}\``);
  }
  out.push('');
}

const unreferencedMusic = musicAssets.filter((a) => !referencedMusic.has(a)).sort((a, b) => a.id.localeCompare(b.id));
if (unreferencedMusic.length) {
  out.push(`### Catalog music not referenced by a station (${unreferencedMusic.length})`);
  out.push('');
  out.push('<details><summary>Show tracks</summary>');
  out.push('');
  for (const a of unreferencedMusic) {
    out.push(
      `- \`${esc(a.id)}\` — ${esc(catalogTitle(a))} — ${esc(catalogArtist(a) || 'Unknown artist')} · ${esc(a.license)}`,
    );
  }
  out.push('');
  out.push('</details>');
  out.push('');
}
out.push('## Adding an asset');
out.push('');
out.push('Every catalog entry must carry `license` and `source_url`. Permitted licenses are CC0-1.0,');
out.push('MIT, Apache-2.0, CC-BY-3.0, CC-BY-4.0, OFL-1.1 and ODbL-1.0. Non-commercial or');
out.push('no-derivatives assets are not accepted. Regenerate this file with `npm run attribution`.');
out.push('');

const text = out.join('\n');
writeFileSync(path.join(ROOT, 'ATTRIBUTION.md'), text);
console.log(
  `wrote ATTRIBUTION.md (${assets.length} assets, ${groups.length} license/source groups, ${text.length} bytes)`,
);
