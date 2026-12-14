// Unit tests for the perf-budget classification (pure logic; no WebGL, no renderer).
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, formatTable, measureFrame, runBudget, PRESET_BUDGETS } from '../../src/harness/perf.js';

// Stub renderer/composer pair: render() fills the counters the way three does during a frame.
function fakeFrame(frame, autoReset = false) {
  const info = {
    autoReset,
    render: { calls: 0, triangles: 0 },
    memory: { textures: 0 },
    resets: 0,
    reset() {
      info.resets++;
      info.render.calls = 0;
      info.render.triangles = 0;
    },
  };
  const renderer = { info };
  const composer = {
    rendered: 0,
    render() {
      this.rendered++;
      info.render.calls = frame.calls;
      info.render.triangles = frame.tris;
      info.memory.textures = frame.textures;
    },
  };
  return { renderer, composer };
}

test('preset budgets match the documented spawn budgets', () => {
  // AGENTS.md: <=300 draw calls, <=800k triangles. mobile.md sets the med/low targets.
  assert.deepEqual(PRESET_BUDGETS.high, { calls: 300, tris: 800000 });
  assert.deepEqual(PRESET_BUDGETS.med, { calls: 220, tris: 600000 });
  assert.deepEqual(PRESET_BUDGETS.low, { calls: 160, tris: 350000 });
});

test('a row under every budget passes', () => {
  const v = classify([{ preset: 'high', calls: 120, tris: 400000 }]);
  assert.equal(v.pass, true);
  assert.equal(v.rows[0].ok, true);
  assert.deepEqual(v.rows[0].over, []);
  assert.equal(v.worst.metric, 'tris');
});

test('zero measurements are valid and pass, with no worst offender', () => {
  const v = classify([{ preset: 'low', calls: 0, tris: 0 }]);
  assert.equal(v.pass, true);
  assert.equal(v.worst, null);
});

test('exactly at the limit passes (budgets are inclusive)', () => {
  const v = classify([{ preset: 'high', calls: 300, tris: 800000 }]);
  assert.equal(v.pass, true);
  assert.equal(v.rows[0].checks.calls.ok, true);
  assert.equal(v.rows[0].checks.tris.ratio, 1);
});

test('one over the limit fails and names the offender', () => {
  const v = classify([{ preset: 'high', calls: 301, tris: 800000 }]);
  assert.equal(v.pass, false);
  assert.deepEqual(v.rows[0].over, ['calls']);
  assert.deepEqual(v.worst, { preset: 'high', metric: 'calls', value: 301, budget: 300, ratio: 301 / 300 });
});

test('the worst offender is the highest ratio, not the highest absolute value', () => {
  const v = classify([
    { preset: 'high', calls: 150, tris: 790000 }, // tris is 98.75% of its budget
    { preset: 'med', calls: 219, tris: 100000 }, // calls is 99.5% of its budget
  ]);
  assert.equal(v.pass, true);
  assert.equal(v.worst.preset, 'med');
  assert.equal(v.worst.metric, 'calls');
});

test('a preset without a budget fails instead of passing silently', () => {
  const v = classify([{ preset: 'ultra', calls: 1, tris: 1 }]);
  assert.equal(v.pass, false);
  assert.deepEqual(v.rows[0].over, ['budget']);
  assert.equal(v.worst, null);
});

test('an empty budget is a config error, not a free pass', () => {
  const v = classify([{ preset: 'high', calls: 1 }], { high: {} });
  assert.equal(v.pass, false);
  assert.deepEqual(v.rows[0].over, ['empty']);
});

test('invalid measurements fail: NaN, Infinity and negative values', () => {
  const v = classify([
    { preset: 'high', calls: NaN, tris: 1 },
    { preset: 'med', calls: 1, tris: Infinity },
    { preset: 'low', calls: -1, tris: 1 },
  ]);
  assert.equal(v.pass, false);
  assert.deepEqual(v.rows[0].over, ['calls']);
  assert.deepEqual(v.rows[1].over, ['tris']);
  assert.deepEqual(v.rows[2].over, ['calls']);
  assert.equal(v.rows[0].checks.calls.value, null);
  assert.equal(v.rows[0].checks.calls.ratio, Infinity);
  // invalid measurements rank ahead of any finite ratio
  assert.equal(v.worst.ratio, Infinity);
});

test('textures are only judged when the budget sets one', () => {
  const loose = classify([{ preset: 'high', calls: 1, tris: 1, textures: 9999 }]);
  assert.equal(loose.pass, true);
  assert.equal(loose.rows[0].checks.textures, undefined);
  const tight = classify([{ preset: 'high', calls: 1, tris: 1, textures: 61 }], { high: { textures: 60 } });
  assert.equal(tight.pass, false);
  assert.deepEqual(tight.rows[0].over, ['textures']);
});

test('timing and measured fields are carried through for the log', () => {
  const v = classify([{ preset: 'med', calls: 10, tris: 20, textures: 3, ms: 4.2 }]);
  assert.equal(v.rows[0].ms, 4.2);
  assert.equal(v.rows[0].textures, 3);
  assert.equal(v.rows[0].checks.calls.value, 10);
});

test('empty and malformed input passes vacuously', () => {
  for (const rows of [[], null, undefined, 'nope']) {
    const v = classify(rows);
    assert.equal(v.pass, true);
    assert.deepEqual(v.rows, []);
    assert.equal(v.worst, null);
  }
  // a null row is still a row: no preset, no budget
  const v = classify([null]);
  assert.equal(v.pass, false);
  assert.deepEqual(v.rows[0].over, ['budget']);
});

test('measureFrame renders once, reads the counters, then resets and restores autoReset', () => {
  const { renderer, composer } = fakeFrame({ calls: 42, tris: 1234, textures: 7 }, true);
  const f = measureFrame(renderer, composer);
  assert.equal(composer.rendered, 1);
  assert.equal(f.calls, 42);
  assert.equal(f.tris, 1234);
  assert.equal(f.textures, 7);
  assert.ok(f.ms >= 0);
  assert.equal(renderer.info.render.calls, 0); // counters reset after the read
  assert.equal(renderer.info.autoReset, true); // flag restored
});

test('measureFrame rejects a missing renderer or composer', () => {
  const { renderer, composer } = fakeFrame({ calls: 1, tris: 1, textures: 1 });
  assert.throws(() => measureFrame(null, composer), TypeError);
  assert.throws(() => measureFrame(renderer, null), TypeError);
  assert.throws(() => measureFrame({}, composer), TypeError);
});

test('runBudget sweeps the matrix, logs the table and restores the previous preset', async () => {
  const { renderer, composer } = fakeFrame({ calls: 5, tris: 50, textures: 1 });
  const seen = [];
  const quality = { current: () => 'high', set: (n) => seen.push(n) };
  const errs = [];
  const orig = console.error;
  console.error = (line) => errs.push(line);
  try {
    const v = await runBudget({ med: { calls: 10 }, low: { calls: 1 } }, { game: { renderer, composer }, quality });
    assert.equal(v.pass, false); // 5 calls is fine for med, over for low
    assert.deepEqual(
      v.rows.map((r) => r.preset),
      ['med', 'low'],
    );
    assert.deepEqual(seen, ['med', 'low', 'high']); // previous preset restored
    assert.equal(composer.rendered, 2);
    assert.ok(errs[0].startsWith('PERF preset'));
    assert.match(errs[errs.length - 1], /^PERF worst low\/calls /);
  } finally {
    console.error = orig;
  }
});

test('runBudget restores the preset even when a render throws', async () => {
  const seen = [];
  const quality = { current: () => 'high', set: (n) => seen.push(n) };
  const game = {
    renderer: { info: { autoReset: false, render: {}, memory: {}, reset() {} } },
    composer: {
      render() {
        throw new Error('boom');
      },
    },
  };
  await assert.rejects(() => runBudget({ low: { calls: 1 } }, { game, quality }), /boom/);
  assert.deepEqual(seen, ['low', 'high']);
});

test('runBudget needs an installed game', async () => {
  await assert.rejects(
    () => runBudget({ high: { calls: 1 } }, { quality: { current: () => 'high', set() {} } }),
    /installPerfProbe/,
  );
});

test('formatTable renders value/budget cells and flags over-budget rows', () => {
  const lines = formatTable(classify([{ preset: 'high', calls: 300, tris: 900000 }]).rows);
  assert.equal(lines[0], 'PERF preset calls tris textures ms verdict');
  assert.match(lines[1], /^PERF high 300\/300 900000\/800000! - - OVER tris$/);
  assert.equal(lines.length, 2);
});
