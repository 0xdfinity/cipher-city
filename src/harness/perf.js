// Perf-budget probe (?test=1): renders the spawn view at each quality preset and classifies the
// frame against its budget. Measures only - the quality preset is restored after a sweep.
//
// The pure helpers (classify, formatTable) have no imports, so the unit test runs them in Node.
// Renderer access and the quality-module import are guarded inside the functions that need them.
//
// Budgets: high is the AGENTS.md spawn budget (<=300 draw calls, <=800k triangles); med/low are
// the mobile targets from .opencode/runs/gt-gpu-feasibility/mobile.md, "Mobile budgets".

/** Per-preset spawn budgets. calls = draw calls, tris = triangles (main + shadow pass). */
export const PRESET_BUDGETS = Object.freeze({
  high: Object.freeze({ calls: 300, tris: 800000 }),
  med: Object.freeze({ calls: 220, tris: 600000 }),
  low: Object.freeze({ calls: 160, tris: 350000 }),
});

// Metrics classify() understands, in tie-break order.
const METRICS = Object.freeze(['calls', 'tris', 'textures']);

const num = (v) => typeof v === 'number' && Number.isFinite(v);

const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

/**
 * Classify measured rows against per-preset budgets. Pure: no renderer, no console.
 *
 * A row passes when every metric the budget sets is a finite, non-negative number at or below
 * the budget (inclusive). Textures are only compared when the budget sets one; timing (ms) is
 * carried through but never judged - it is too noisy to gate on.
 *
 * @param {Array<{preset: string, calls?: number, tris?: number, textures?: number, ms?: number}>} rows
 * @param {Record<string, {calls?: number, tris?: number, textures?: number}>} [budgets]
 * @returns {{pass: boolean, rows: Array<object>, worst: object|null}} each row gains
 *   {ok, over: string[], checks: {metric: {value, budget, ratio, ok}}}; worst is the metric with
 *   the highest value/budget ratio (invalid measurements rank first).
 */
export function classify(rows, budgets = PRESET_BUDGETS) {
  const out = [];
  let worst = null;
  for (const item of Array.isArray(rows) ? rows : []) {
    const row = item ?? {};
    const preset = row.preset;
    const budget = budgets && preset != null ? budgets[preset] : null;
    const checks = {};
    const over = [];
    if (!budget || typeof budget !== 'object') over.push('budget');
    else {
      let compared = 0;
      for (const metric of METRICS) {
        const b = budget[metric];
        if (!num(b)) continue;
        compared++;
        const raw = row[metric];
        const valid = num(raw) && raw >= 0;
        const value = valid ? raw : null;
        const ratio = valid ? raw / b : Infinity;
        const ok = valid && raw <= b;
        checks[metric] = { value, budget: b, ratio, ok };
        if (!ok) over.push(metric);
        // a zero measurement is not an offender; anything else (or invalid) competes for worst
        if (ratio > 0 && (!worst || ratio > worst.ratio)) worst = { preset, metric, value, budget: b, ratio };
      }
      if (!compared) over.push('empty');
    }
    out.push({ ...row, preset, ok: over.length === 0, over, checks });
  }
  return { pass: out.every((r) => r.ok), rows: out, worst };
}

/**
 * One line per classified row, with value/budget cells and `!` on an over-budget metric.
 * Returns strings; the caller decides where they go (runBudget uses console.error).
 *
 * @param {Array<object>} rows classified rows from classify()
 * @returns {string[]}
 */
export function formatTable(rows) {
  const out = ['PERF preset calls tris textures ms verdict'];
  for (const r of Array.isArray(rows) ? rows : []) {
    const cell = (m) => {
      const c = r.checks && r.checks[m];
      if (!c) return '-';
      return `${c.value ?? 'invalid'}/${c.budget}${c.ok ? '' : '!'}`;
    };
    out.push(
      `PERF ${r.preset ?? '?'} ${cell('calls')} ${cell('tris')} ${cell('textures')} ` +
        `${num(r.ms) ? round(r.ms, 1) : '-'} ${r.ok ? 'ok' : `OVER ${r.over.join(',')}`}`,
    );
  }
  return out;
}

const now = () =>
  globalThis.performance && typeof globalThis.performance.now === 'function'
    ? globalThis.performance.now()
    : Date.now();

/**
 * Render the composer once and read the renderer's frame counters.
 *
 * renderer.info is reset before and after, and autoReset is restored, so the numbers cover
 * exactly this one composer render (every pass of the post chain) and never leak into the frame
 * loop's own counters. ms is CPU submit time, a relative-regression proxy, not GPU time.
 *
 * @param {{info: object}} renderer
 * @param {{render: () => void}} composer
 * @returns {{calls: number, tris: number, textures: number, ms: number}}
 */
export function measureFrame(renderer, composer) {
  if (!renderer || !renderer.info) throw new TypeError('measureFrame: renderer with .info is required');
  if (!composer || typeof composer.render !== 'function') throw new TypeError('measureFrame: composer.render is required');
  const info = renderer.info;
  const autoReset = info.autoReset;
  info.autoReset = false; // keep every pass of the composer in the counters
  info.reset();
  const t0 = now();
  let frame;
  try {
    composer.render();
    frame = {
      calls: info.render.calls,
      tris: info.render.triangles,
      textures: info.memory.textures,
      ms: round(now() - t0, 2),
    };
  } finally {
    info.reset();
    info.autoReset = autoReset;
  }
  return frame;
}

let installed = null;
let qualityOverride = null;
let qualityPromise = null;

/** Inject the quality singleton (tests, or boot when it is not exposed on `game`). */
export function setQuality(q) {
  qualityOverride = q;
  qualityPromise = null;
}

/**
 * Resolve the quality presets: the injected singleton, else `game.quality`, else
 * ../core/quality.js (loaded lazily so this module imports cleanly in Node).
 *
 * @param {object} [game]
 * @returns {Promise<{set: (name: string) => void, current: () => string}>}
 */
export function loadQuality(game) {
  if (qualityOverride) return Promise.resolve(qualityOverride);
  if (game && game.quality) return Promise.resolve(game.quality);
  qualityPromise ??= import('../core/quality.js').then((m) => m.quality ?? m.default);
  return qualityPromise;
}

/**
 * Measure every preset in `matrix` and classify it against its budget.
 *
 * Needs a booted game (installPerfProbe first) with renderer + composer. `matrix` maps preset
 * name to budget and defaults to PRESET_BUDGETS, so a bare call probes every preset. The preset
 * that was active before the sweep is restored even when a measurement throws.
 *
 * @param {Record<string, {calls?: number, tris?: number, textures?: number}>} [matrix]
 * @param {{game?: object, quality?: object}} [opts]
 * @returns {Promise<{pass: boolean, rows: Array<object>, worst: object|null}>}
 */
export async function runBudget(matrix = PRESET_BUDGETS, opts = {}) {
  const game = opts.game ?? installed;
  if (!game || !game.renderer || !game.composer) {
    throw new Error('runBudget: installPerfProbe(game) with a renderer and composer first');
  }
  const quality = opts.quality ?? (await loadQuality(game));
  if (!quality || typeof quality.set !== 'function' || typeof quality.current !== 'function') {
    throw new Error('runBudget: quality with set(name) and current() is required');
  }
  const before = quality.current();
  const rows = [];
  try {
    for (const preset of Object.keys(matrix ?? {})) {
      quality.set(preset);
      rows.push({ preset, ...measureFrame(game.renderer, game.composer) });
    }
  } finally {
    if (before != null) quality.set(before);
  }
  const verdict = classify(rows, matrix);
  for (const line of formatTable(verdict.rows)) console.error(line);
  if (verdict.worst) {
    const w = verdict.worst;
    console.error(`PERF worst ${w.preset}/${w.metric} ${w.value ?? 'invalid'} vs ${w.budget}`);
  }
  return { pass: verdict.pass, rows: verdict.rows, worst: verdict.worst };
}

/**
 * Attach the probe to a booted game. Boot calls this only in TEST_MODE and decides when to run
 * it (`game.perfProbe.run()` after the spawn frame); installing alone measures nothing.
 *
 * @param {object} game booted game with renderer + composer
 * @returns {{budgets: object, measure: () => object, run: (matrix?: object, opts?: object) => Promise<object>}}
 */
export function installPerfProbe(game) {
  if (!game) throw new TypeError('installPerfProbe(game) needs a game');
  installed = game;
  const api = {
    budgets: PRESET_BUDGETS,
    measure: () => measureFrame(game.renderer, game.composer),
    run: (matrix = PRESET_BUDGETS, opts = {}) => runBudget(matrix, { game, ...opts }),
  };
  game.perfProbe = api;
  return api;
}
