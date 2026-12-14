#!/usr/bin/env node
// Car lamp audit (headless Chrome, read-only): for every CAR_MODELS kind, which faces the built body draws as headlamps
// (aKind 3) and tail lamps (aKind 4), how each source material maps to a lamp role, and the tail lamp clusters the
// night glows sit on. GLB loading and texture reads need a browser, so the model pipeline runs in a page served by
// vite (src/render/vehicleModel.js imported as the game imports it).
//
// Suspects (any one fails the run, exit 1):
//   name    a material named like a light that says neither head, tail, brake nor red, and isn't a side/amber marker
//           (only a material that kindOf left ambiguous; models with a shared "light" material are listed with it)
//   rear3   headlamp faces with their centroid in the rear 30 % of the body
//   front4  tail lamp faces with their centroid in the front 30 % of the body
//   odd     a material kindOf makes a lamp although its name says nothing of a lamp and it doesn't glow
//   notail  no tail lamp faces although the model has a material named or coloured like a tail/brake/red lamp
//
// Usage:
//   node tools/car-lamps-audit.mjs                         # starts vite on a free port
//   AUDIT_URL=http://127.0.0.1:5229 node tools/car-lamps-audit.mjs   # use a dev server already running
//   node tools/car-lamps-audit.mjs gt retro                # only these kinds
//   node tools/car-lamps-audit.mjs --json                  # also print one CARLAMPS JSON line per kind
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VITE_BIN = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const PORT = 4800 + Math.floor(Math.random() * 400);
const BASE = process.env.AUDIT_URL || `http://127.0.0.1:${PORT}`;
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const JSON_OUT = process.argv.includes('--json');

async function waitForServer(url, timeoutMs = 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      if ((await fetch(url + '/', { method: 'HEAD' })).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no dev server at ${url}`);
}

let server = null;
if (!process.env.AUDIT_URL) {
  server = spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: 'ignore',
  });
}
let browser = null;
let failed = false;
try {
  await waitForServer(BASE);
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('[audit] page error:', e.message));
  // any same-origin document will do: the page only needs to import the game's modules through vite
  await page.goto(BASE + '/package.json');
  const rows = await page.evaluate(async (only) => {
    const VM = await import('/src/render/vehicleModel.js');
    const { loadGLTF } = await import('/src/core/assets.js');
    const out = [];
    for (const kind of Object.keys(VM.CAR_MODELS)) {
      if (only.length && !only.includes(kind)) continue;
      const def = VM.CAR_MODELS[kind];
      const tpl = await VM.loadTemplate(kind);
      const g = tpl.bodyGeo;
      const P = g.attributes.position.array;
      const K = g.attributes.aKind.array;
      let z0 = Infinity;
      let z1 = -Infinity;
      for (let i = 2; i < P.length; i += 3) {
        z0 = Math.min(z0, P[i]);
        z1 = Math.max(z1, P[i]);
      }
      const L = z1 - z0;
      const n = { 3: 0, 4: 0 };
      let rear3 = 0;
      let front4 = 0;
      for (let t = 0; t < K.length / 3; t++) {
        const k = K[t * 3];
        if (k !== 3 && k !== 4) continue;
        n[k]++;
        const cz = (P[t * 9 + 2] + P[t * 9 + 5] + P[t * 9 + 8]) / 3;
        if (k === 3 && cz < z0 + 0.3 * L) rear3++;
        if (k === 4 && cz > z1 - 0.3 * L) front4++;
      }
      // source materials: kindOf's role, and how many of its faces lie forward / aft of the model's mid-Z (the line
      // shadeBody splits an ambiguous lamp material on)
      const gltf = await loadGLTF(def.url);
      const root = gltf.scene.clone(true);
      root.updateMatrixWorld(true);
      const mats = new Map();
      let mz0 = Infinity;
      let mz1 = -Infinity;
      const faces = [];
      root.traverse((o) => {
        if (!o.isMesh) return;
        const geo = o.geometry;
        const pos = geo.attributes.position;
        const idx = geo.index;
        const v = o.position.clone();
        const z = (i) => v.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(o.matrixWorld).z;
        const count = idx ? idx.count : pos.count;
        const groups = geo.groups.length ? geo.groups : [{ start: 0, count, materialIndex: 0 }];
        for (const gr of groups) {
          const m = [].concat(o.material)[gr.materialIndex] || [].concat(o.material)[0];
          for (let a = gr.start; a + 2 < Math.min(count, gr.start + gr.count); a += 3) {
            const cz = (z(a) + z(a + 1) + z(a + 2)) / 3;
            mz0 = Math.min(mz0, cz);
            mz1 = Math.max(mz1, cz);
            faces.push([m, cz]);
          }
        }
      });
      const mid = (mz0 + mz1) / 2;
      for (const [m, cz] of faces) {
        let e = mats.get(m);
        if (!e) {
          const c = m.color;
          const em = m.emissive;
          const red = (x) => x && x.r > 0.2 && x.g < 0.2 * x.r && x.b < 0.3 * x.r;
          mats.set(
            m,
            (e = {
              name: m.name || '',
              kind: VM.kindOf ? VM.kindOf(m, def) : null,
              red: red(c) || (em && Math.max(em.r, em.g, em.b) > 0.3 && red(em)),
              glow: !!em && Math.max(em.r, em.g, em.b) > 0.3,
              front: 0,
              rear: 0,
            }),
          );
        }
        if (cz > mid) e.front++;
        else e.rear++;
      }
      const clusters = (tpl.lamps.tail || []).map((s) => s.map((x) => +x.toFixed(2)));
      out.push({ kind, tris: n, rear3, front4, mats: [...mats.values()], clusters, L: +L.toFixed(2) });
    }
    return out;
  }, only);

  // kindOf roles: 0 trim, 1 paint, 2 glass, 3 headlamp, 4 tail lamp, 'split' an ambiguous lamp cut at mid-Z
  const role = (k) => (k === null ? '?' : k >= 6 ? 'split' : String(k));
  const MARKER = /side.?light|side.?marker|amber|ambar|indicator|blinker/i;
  const CLEAR = /head|tail|tai?light|brake|red.?light|rear.?light|backlight/i;
  const lines = [];
  for (const r of rows) {
    const sus = [];
    const lampMats = r.mats.filter((m) => /light|lamp/i.test(m.name) || m.kind >= 3);
    const vague = lampMats.filter((m) => /light/i.test(m.name) && !CLEAR.test(m.name) && !MARKER.test(m.name));
    if (vague.length) sus.push('name:' + vague.map((m) => m.name).join(','));
    // a lamp role on a material whose name says nothing of a lamp and that doesn't glow (a substring match gone wrong)
    const odd = r.mats.filter((m) => m.kind >= 3 && !m.glow && !/light|lamp|(?<![a-z])(tail|brake)/i.test(m.name));
    if (odd.length) sus.push('odd:' + odd.map((m) => m.name).join(','));
    if (r.rear3) sus.push(`rear3:${r.rear3}`);
    if (r.front4) sus.push(`front4:${r.front4}`);
    const tailish = r.mats.some((m) => /tail|tai?light|brake|red.?light|rear.?light/i.test(m.name) || m.red);
    if (!r.tris[4] && tailish) sus.push('notail');
    r.suspects = sus;
    // a shared ambiguous light is expected on some models: name-only suspects warn, geometry suspects fail
    if (sus.some((s) => !s.startsWith('name:'))) failed = true;
    const map = lampMats.map((m) => `${m.name}=${role(m.kind)}(f${m.front}/r${m.rear})`).join(' ') || '-';
    lines.push([
      r.kind,
      String(r.tris[3]),
      String(r.tris[4]),
      String(r.clusters.length),
      r.clusters.map((c) => c.join(',')).join(' ') || '-',
      map,
      sus.join(' ') || 'ok',
    ]);
    if (JSON_OUT) console.log('CARLAMPS ' + JSON.stringify(r));
  }
  const head = [
    'kind',
    'aK3',
    'aK4',
    'tails',
    'tail clusters (x,y,z)',
    'lamp materials (role, faces fwd/aft)',
    'suspects',
  ];
  const w = head.map((h, i) => Math.max(h.length, ...lines.map((l) => (i < 5 ? l[i].length : 0))));
  const fmt = (l) => l.map((c, i) => (i < 5 ? c.padEnd(w[i]) : c)).join('  ');
  console.log(fmt(head));
  for (const l of lines) console.log(fmt(l));
  const nSus = rows.filter((r) => r.suspects.length).length;
  console.log(`\n${rows.length} kinds, ${nSus} with suspects${failed ? ' (geometry suspects: FAIL)' : ''}`);
} catch (e) {
  console.error('[audit]', e);
  failed = true;
} finally {
  if (browser) await browser.close();
  if (server) server.kill();
}
process.exit(failed ? 1 : 0);
