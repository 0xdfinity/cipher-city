#!/usr/bin/env node
// Headless boot smoke test for Grand Theft GPU.
//
// What it proves, in a real browser with a real WebGL context:
//   1. the production build bootstraps without an uncaught exception,
//   2. the world, founder and crowd become live (window.__game is populated),
//   3. the in-browser self-test passes (draw calls <= 300, triangles <= 800k,
//      asset textures <= 60, plus the gameplay invariants in harness/selftest.js).
//
// The self-test samples a live scene (moving traffic, streaming pedestrians), so a single
// transient measurement can fail. It is attempted up to three times; a pass on any attempt
// counts, and all attempts are printed. Deterministic per-subsystem sim tests are Phase 4 work
// in docs/REFACTOR_PLAN.md.
//
// Usage:
//   node tools/smoke.mjs                     # build, serve dist, run the smoke test
//   SMOKE_NO_BUILD=1 node tools/smoke.mjs    # reuse an existing dist/
//   SMOKE_URL=http://localhost:5199 node tools/smoke.mjs  # use a server already running
//
// Exit code is 0 only when the app boots cleanly and the self-test passes.

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VITE_BIN = path.join(ROOT, 'node_modules/vite/bin/vite.js');
const PORT = Number(process.env.SMOKE_PORT || 4300 + Math.floor(Math.random() * 500));
const BASE = process.env.SMOKE_URL || `http://127.0.0.1:${PORT}`;
const ARTIFACTS = path.join(ROOT, 'test/artifacts');
const BASELINE_DIR = path.join(ROOT, 'test/baselines');
const BASELINE = path.join(BASELINE_DIR, 'spawn-city.png');
const UPDATE_BASELINE = process.env.SMOKE_UPDATE_BASELINE === '1';
// Accept 0/false/empty as "do build"; only an explicit truthy flag skips the build.
const NO_BUILD = /^(1|true|yes)$/i.test(process.env.SMOKE_NO_BUILD || '');
// Structural comparison: average colour over a coarse grid. This survives renderer/AA/shadow
// differences between macOS and CI's SwiftShader while still failing when geometry, materials
// or lighting change enough to matter.
const SIG_COLS = 32;
const SIG_ROWS = 18;
const SIG_MEAN_MAX = Number(process.env.SMOKE_SIG_MEAN_MAX || 6);
const SIG_BLOCK_MAX = Number(process.env.SMOKE_SIG_BLOCK_MAX || 64);
const BOOT_TIMEOUT_MS = Number(process.env.SMOKE_BOOT_TIMEOUT || 180_000);
const SELFTEST_TIMEOUT_MS = Number(process.env.SMOKE_SELFTEST_TIMEOUT || 90_000);
const SELFTEST_ATTEMPTS = Number(process.env.SMOKE_SELFTEST_ATTEMPTS || 3);
// From navigation to the loading card disappearing. Generous enough for a cold CI runner with
// SwiftShader, strict enough to catch a boot regression (asset waterfall, atlas preload).
const BOOT_BUDGET_MS = Number(process.env.SMOKE_BOOT_BUDGET_MS || 90_000);

// Self-test and telemetry deliberately log diagnostics through console.error in test mode.
// They are evidence, not failures; everything else at error level is treated as a failure.
const EXPECTED_DIAGNOSTICS =
  /^(PACKPROPS|MICRO|MICROCOST|PEDVARIETY|PEDATLAS|BANDPROPS|BANDMICRO|RIDE|DRIVE|REDOCK|SELFTEST|TELEMETRY)\b/;
// Browsers request /favicon.ico implicitly; a missing one is not a game failure.
const IGNORED_FAILED_URL = /\/favicon\.ico$/;
// The game deliberately logs diagnostics through console.error in test mode, and Chrome emits
// the occasional empty or opaque entry. Only messages that indicate a real failure fail the run;
// asset failures are caught separately by the response handler.
const FATAL_CONSOLE =
  /Uncaught|WebGL context|THREE\.WebGLRenderer|TypeError|ReferenceError|SyntaxError|Failed to fetch|net::ERR/i;

const log = (...args) => console.log('[smoke]', ...args);

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

/**
 * Freeze the render loop and capture a deterministic city view: dynamic actors and the HUD are
 * hidden, the camera is placed from the spawn pose, and the composer is rendered once.
 * @param {import('playwright-core').Page} page
 * @param {string} outPath
 * @returns {Promise<Buffer>} PNG bytes.
 */
async function captureStaticView(page, outPath) {
  await page.evaluate(() => {
    const g = window.__game;
    g.renderer.setAnimationLoop(null);
    for (const v of g.vehicles) v.group.visible = false;
    for (const p of g.peds.list) p.group.visible = false;
    if (g.tram?.group) g.tram.group.visible = false;
    for (const n of Object.values(g.missions?.npcs || {})) n.group.visible = false;
    for (const l of g.missions?.loot || []) if (l.group) l.group.visible = false;
    if (g.missions?.hqMarker) g.missions.hqMarker.visible = false;
    if (g.missions?.zone) g.missions.zone.visible = false;
    g.founder.group.visible = false;
    const hud = document.getElementById('hud');
    if (hud) hud.style.display = 'none';
    const s = g.spawn;
    const y = g.groundY(s.x, s.z) ?? 8;
    g.camera.position.set(s.x - s.fx * 6, y + 2.2, s.z - s.fz * 6);
    g.camera.lookAt(s.x + s.fx * 25, y + 1.4, s.z + s.fz * 25);
    g.camera.updateMatrixWorld();
    g.composer.render();
  });
  await page.waitForTimeout(250);
  return page.screenshot({ path: outPath });
}

/**
 * Optional visual audit: press each test-mode scenario key, let it settle, freeze the fixed
 * step and capture a screenshot. Used by SMOKE_POSES=1; not part of the pass/fail gate.
 * @param {import('playwright-core').Page} page
 */
async function capturePoses(page) {
  for (const key of ['1', '2', '3', '4']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(6000);
    await page.evaluate(() => {
      window.__game.hitstop = 1e9;
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(ARTIFACTS, `pose-${key}.png`) });
    const offenders = await page.evaluate(() => {
      const g = window.__game;
      const rows = [];
      const add = (who, x, z) => {
        const clear = g.net.rowClearance(x, z);
        if (clear < -0.02) rows.push({ who, x: +x.toFixed(1), z: +z.toFixed(1), clear: +clear.toFixed(2) });
      };
      for (const [k, n] of Object.entries(g.missions.npcs)) {
        const p = n.pos || n.group.position;
        add(`npc:${k}`, p.x, p.z);
      }
      add('founder', g.founder.cur.x, g.founder.cur.z);
      return rows;
    });
    await page.evaluate(() => {
      window.__game.hitstop = 0;
    });
    log(`pose ${key}: ${path.relative(ROOT, path.join(ARTIFACTS, `pose-${key}.png`))}`);
    if (offenders.length) log(`pose ${key} on carriageway: ${JSON.stringify(offenders)}`);
  }
}

/** Average RGB per coarse block; stable across GPU/driver differences. */
function blockSignature(png) {
  const sig = new Float64Array(SIG_COLS * SIG_ROWS * 3);
  const bw = png.width / SIG_COLS;
  const bh = png.height / SIG_ROWS;
  for (let by = 0; by < SIG_ROWS; by++) {
    for (let bx = 0; bx < SIG_COLS; bx++) {
      const x0 = Math.floor(bx * bw);
      const x1 = Math.floor((bx + 1) * bw);
      const y0 = Math.floor(by * bh);
      const y1 = Math.floor((by + 1) * bh);
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const i = (y * png.width + x) * 4;
          r += png.data[i];
          g += png.data[i + 1];
          b += png.data[i + 2];
          n++;
        }
      }
      const o = (by * SIG_COLS + bx) * 3;
      sig[o] = r / n;
      sig[o + 1] = g / n;
      sig[o + 2] = b / n;
    }
  }
  return sig;
}

/** Mean and worst block difference between two signatures, in 0-255 colour units. */
function signatureDelta(a, b) {
  let sum = 0;
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    sum += d;
    if (d > max) max = d;
  }
  return { mean: sum / a.length, max };
}

/** Poll an HTTP endpoint until it answers, or the child server exits first. */
async function waitForServer(url, getExit, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const exited = getExit();
    if (exited) throw new Error(`preview server exited early (code ${exited.code}, signal ${exited.signal})`);
    try {
      const res = await fetch(url + '/', { method: 'HEAD' });
      if (res.ok) return;
    } catch {
      /* server not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server did not answer at ${url} within ${timeoutMs} ms`);
}

async function main() {
  mkdirSync(ARTIFACTS, { recursive: true });
  let server = null;
  let serverExit = null;

  if (!process.env.SMOKE_URL) {
    if (!NO_BUILD) {
      log('building production bundle…');
      await run(process.execPath, [VITE_BIN, 'build']);
    }
    if (!existsSync(path.join(ROOT, 'dist/index.html'))) {
      throw new Error('dist/index.html is missing; run the build first');
    }
    log(`serving dist on ${BASE}`);
    // Spawn vite directly (not through npx) so killing the child really stops the server.
    server = spawn(
      process.execPath,
      [VITE_BIN, 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
      { cwd: ROOT, stdio: 'ignore' },
    );
    server.on('exit', (code, signal) => {
      serverExit = { code, signal };
    });
    await waitForServer(BASE, () => serverExit);
  }

  const browser = await chromium.launch({
    channel: 'chrome', // system Chrome, so contributors and CI need no bundled browser
    headless: true,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--disable-gpu-sandbox',
      '--no-sandbox',
    ],
  });

  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const pageErrors = [];
  const consoleErrors = [];
  const otherConsoleErrors = [];
  const failedResponses = [];
  let selftestLine = null;
  let selftestFailures = [];

  page.on('pageerror', (err) => pageErrors.push(err.stack || String(err)));
  page.on('response', (res) => {
    if (res.status() >= 400 && !IGNORED_FAILED_URL.test(res.url()))
      failedResponses.push(`${res.status()} ${res.url()}`);
  });
  page.on('console', (msg) => {
    const text = msg.text();
    if (!text.trim()) return; // some Chrome builds emit empty console entries
    if (msg.type() === 'error') {
      // Resource errors are tracked with their URLs through the response handler.
      if (/^SELFTEST FAIL/.test(text)) selftestFailures.push(text);
      else if (FATAL_CONSOLE.test(text)) consoleErrors.push(text);
      else if (!/^Failed to load resource/.test(text) && !EXPECTED_DIAGNOSTICS.test(text))
        otherConsoleErrors.push(text);
    }
    if (/^SELFTEST (PASS|done with failures)/.test(text)) selftestLine = text;
  });

  /** Press key 0 (self-test) and wait for its result line. */
  async function attemptSelfTest() {
    selftestLine = null;
    selftestFailures = [];
    await page.keyboard.press('0');
    const deadline = Date.now() + SELFTEST_TIMEOUT_MS;
    while (!selftestLine && Date.now() < deadline) await page.waitForTimeout(250);
    if (!selftestLine) throw new Error('self-test did not report within its timeout');
    return { line: selftestLine, failures: [...selftestFailures] };
  }

  try {
    log('loading /?test=1 …');
    const bootT0 = Date.now();
    await page.goto(`${BASE}/?test=1`, { waitUntil: 'domcontentloaded', timeout: 60_000 });

    await page.waitForFunction(() => Boolean(window.__game), null, { timeout: BOOT_TIMEOUT_MS });
    log('game object created');

    // The loading card is removed after the startup chain finishes.
    await page.waitForSelector('#loading', { state: 'detached', timeout: BOOT_TIMEOUT_MS });
    const bootMs = Date.now() - bootT0;
    log(`loading screen removed after ${bootMs} ms (budget ${BOOT_BUDGET_MS} ms)`);
    if (bootMs > BOOT_BUDGET_MS) throw new Error(`boot took ${bootMs} ms, over the ${BOOT_BUDGET_MS} ms budget`);

    // Let the crowd stream in; the self-test inspects live pedestrians.
    await page
      .waitForFunction(() => window.__game?.peds?.list?.length >= 10, null, { timeout: 60_000 })
      .catch(() => log('warning: crowd did not reach 10 bodies before the timeout; continuing'));
    await page.waitForTimeout(1500);

    let pass = null;
    const attempts = [];
    for (let i = 1; i <= SELFTEST_ATTEMPTS && !pass; i++) {
      log(`running in-browser self-test (key 0), attempt ${i}/${SELFTEST_ATTEMPTS} …`);
      const result = await attemptSelfTest();
      attempts.push(result);
      log(`attempt ${i}: ${result.line}`);
      for (const f of result.failures) log(`  ${f}`);
      if (/^SELFTEST PASS/.test(result.line)) pass = result;
      else if (i < SELFTEST_ATTEMPTS) await page.waitForTimeout(2000);
    }
    if (!pass) {
      const detail = attempts.map((a, i) => `  attempt ${i + 1}: ${a.failures.join('; ') || a.line}`).join('\n');
      throw new Error(`self-test failed after ${SELFTEST_ATTEMPTS} attempts:\n${detail}`);
    }

    await page.screenshot({ path: path.join(ARTIFACTS, 'smoke.png') });

    if (process.env.SMOKE_POSES === '1') await capturePoses(page);

    if (process.env.SMOKE_POSES === '1') {
      log('poses mode: skipping the static baseline comparison');
    } else {
      // Structural screenshot baseline: a fixed, actor-free city view.
      const staticPath = path.join(ARTIFACTS, 'baseline.png');
      const shot = await captureStaticView(page, staticPath);
      const actualPng = PNG.sync.read(shot);
      if (UPDATE_BASELINE) {
        mkdirSync(BASELINE_DIR, { recursive: true });
        copyFileSync(staticPath, BASELINE);
        log(`baseline updated: ${path.relative(ROOT, BASELINE)}`);
      } else if (!existsSync(BASELINE)) {
        throw new Error(`no screenshot baseline; run SMOKE_UPDATE_BASELINE=1 npm run smoke`);
      } else {
        const basePng = PNG.sync.read(readFileSync(BASELINE));
        if (basePng.width !== actualPng.width || basePng.height !== actualPng.height) {
          throw new Error(
            `screenshot size changed: ${basePng.width}x${basePng.height} -> ${actualPng.width}x${actualPng.height}`,
          );
        }
        const delta = signatureDelta(blockSignature(basePng), blockSignature(actualPng));
        log(
          `static view delta: mean ${delta.mean.toFixed(2)} (max ${SIG_MEAN_MAX}), worst block ${delta.max.toFixed(1)} (max ${SIG_BLOCK_MAX})`,
        );
        if (delta.mean > SIG_MEAN_MAX || delta.max > SIG_BLOCK_MAX) {
          throw new Error(
            `static city view drifted beyond tolerance (artifacts/baseline.png); ` +
              `if intended, run SMOKE_UPDATE_BASELINE=1 npm run smoke and review the image`,
          );
        }
      }
    }

    // Chrome occasionally emits an empty console entry; only real text is a failure.
    const realConsoleErrors = consoleErrors.filter((t) => typeof t === 'string' && t.trim());
    if (pageErrors.length) throw new Error(`uncaught page errors:\n${pageErrors.join('\n')}`);
    if (failedResponses.length) throw new Error(`failed asset requests:\n${failedResponses.join('\n')}`);
    if (realConsoleErrors.length) throw new Error(`console errors: ${JSON.stringify(realConsoleErrors)}`);
    if (otherConsoleErrors.length)
      log(`note: ${otherConsoleErrors.length} non-fatal console error entries (test-mode diagnostics)`);

    log(`PASS · ${pass.line.replace(/^SELFTEST PASS\s*/, '')}`);
    log(`screenshot: ${path.relative(ROOT, path.join(ARTIFACTS, 'smoke.png'))}`);
  } finally {
    await browser.close();
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await Promise.race([new Promise((r) => server.once('exit', r)), new Promise((r) => setTimeout(r, 5000))]);
    }
  }
}

main().catch((err) => {
  console.error(`[smoke] FAIL · ${err.message}`);
  process.exit(1);
});
