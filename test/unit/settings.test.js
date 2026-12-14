// Pure tests for the persisted settings store: defaults, round-trip, validation and the
// reduced-motion default. No DOM: storage and matchMedia are injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIONS,
  DEFAULT_KEYMAP,
  SECONDARY_BINDINGS,
  STORAGE_KEY,
  createMemoryStorage,
  createSettings,
  isPlausibleCode,
  keyLabel,
  prefersReducedMotion,
} from '../../src/core/settings.js';

const noReduce = () => ({ matches: false });
const reduce = () => ({ matches: true });

test('defaults reproduce the original bindings', () => {
  const s = createSettings({ storage: createMemoryStorage(), matchMedia: noReduce });
  assert.deepEqual(s.get().keymap, {
    forward: 'KeyW',
    back: 'KeyS',
    left: 'KeyA',
    right: 'KeyD',
    jump: 'Space',
    sprint: 'ShiftLeft',
    drift: 'Space',
    boost: 'ShiftLeft',
    interact: 'KeyF',
    reset: 'KeyR',
    camera: 'KeyC',
  });
  assert.equal(s.get().reducedMotion, false);
  assert.deepEqual(Object.keys(DEFAULT_KEYMAP), ACTIONS);
  // arrows and the right-hand Shift stay as fixed secondary bindings
  for (const action of ['forward', 'back', 'left', 'right']) {
    assert.ok(SECONDARY_BINDINGS[action].some((code) => code.startsWith('Arrow')));
  }
  assert.deepEqual(SECONDARY_BINDINGS.sprint, ['ShiftRight']);
  assert.deepEqual(SECONDARY_BINDINGS.boost, ['ShiftRight']);
  // E is the pre-remap interact key and stays a fixed alias of the interact verb
  assert.deepEqual(SECONDARY_BINDINGS.interact, ['KeyE']);
});

test('the interact verb answers to its bound key and the E alias', () => {
  const pressed = new Set();
  const input = { down: (c) => pressed.has(c), hit: (c) => pressed.has(c) };
  const s = createSettings({ storage: createMemoryStorage(), matchMedia: noReduce, input });
  pressed.add('KeyF');
  assert.equal(s.actionHit('interact'), true);
  pressed.clear();
  pressed.add('KeyE');
  assert.equal(s.actionHit('interact'), true);
  s.set({ keymap: { interact: 'KeyG' } });
  pressed.clear();
  assert.equal(s.actionHit('interact'), false);
  pressed.add('KeyG');
  assert.equal(s.actionHit('interact'), true);
});

test('settings persist and survive a reload', () => {
  const storage = createMemoryStorage();
  const first = createSettings({ storage, matchMedia: noReduce });
  first.set({ keymap: { forward: 'KeyI', camera: 'KeyV' }, reducedMotion: true });

  const raw = JSON.parse(storage.getItem(STORAGE_KEY));
  assert.equal(raw.keymap.forward, 'KeyI');
  assert.equal(raw.keymap.camera, 'KeyV');
  assert.equal(raw.reducedMotion, true);

  const second = createSettings({ storage, matchMedia: noReduce });
  assert.equal(second.actionCode('forward'), 'KeyI');
  assert.equal(second.actionCode('camera'), 'KeyV');
  assert.equal(second.get().reducedMotion, true);
});

test('a corrupt or partial saved document falls back per field', () => {
  const storage = createMemoryStorage();
  storage.setItem(STORAGE_KEY, 'not json');
  const broken = createSettings({ storage, matchMedia: noReduce });
  assert.deepEqual(broken.get().keymap, DEFAULT_KEYMAP);

  storage.setItem(STORAGE_KEY, JSON.stringify({ keymap: { forward: 'KeyI', back: 42 }, reducedMotion: 'yes' }));
  const partial = createSettings({ storage, matchMedia: reduce });
  assert.equal(partial.actionCode('forward'), 'KeyI');
  assert.equal(partial.actionCode('back'), 'KeyS'); // invalid code -> default
  assert.equal(partial.get().reducedMotion, true); // non-boolean -> derived default
});

test('invalid and duplicate rebinds are rejected', () => {
  const s = createSettings({ storage: createMemoryStorage(), matchMedia: noReduce });
  assert.equal(isPlausibleCode('KeyI'), true);
  assert.equal(isPlausibleCode('ArrowUp'), true);
  assert.equal(isPlausibleCode('F12'), true);
  assert.equal(isPlausibleCode(''), false);
  assert.equal(isPlausibleCode('not a key'), false);
  assert.equal(isPlausibleCode('escape'), false); // lowercase is not a KeyboardEvent.code
  assert.equal(isPlausibleCode('Escape'), false); // reserved for cancelling a rebind
  assert.equal(isPlausibleCode(null), false);

  s.set({ keymap: { forward: 'not a key' } });
  assert.equal(s.actionCode('forward'), 'KeyW');

  // back already owns KeyS: ignore rather than silently stealing the binding
  s.set({ keymap: { forward: 'KeyS' } });
  assert.equal(s.actionCode('forward'), 'KeyW');
  assert.equal(s.actionCode('back'), 'KeyS');

  // ArrowUp is a fixed alias of forward, so binding back to it would fire both verbs
  s.set({ keymap: { back: 'ArrowUp' } });
  assert.equal(s.actionCode('back'), 'KeyS');

  // unknown action and a non-boolean reducedMotion are ignored
  s.set({ keymap: { moonwalk: 'KeyM' }, reducedMotion: 'yes' });
  assert.equal(s.actionCode('moonwalk'), null);
  assert.equal(s.get().reducedMotion, false);

  // a free key still rebinds
  s.set({ keymap: { forward: 'KeyI' } });
  assert.equal(s.actionCode('forward'), 'KeyI');
});

test('reduced motion defaults to the OS preference and can be overridden', () => {
  assert.equal(prefersReducedMotion(reduce), true);
  assert.equal(prefersReducedMotion(noReduce), false);
  assert.equal(prefersReducedMotion(undefined), false);
  assert.equal(
    prefersReducedMotion(() => {
      throw new Error('unavailable');
    }),
    false,
  );

  const on = createSettings({ storage: createMemoryStorage(), matchMedia: reduce });
  assert.equal(on.get().reducedMotion, true);

  // an explicit persisted value wins over matchMedia on later loads
  const storage = createMemoryStorage();
  const off = createSettings({ storage, matchMedia: reduce });
  off.set({ reducedMotion: false });
  const reloaded = createSettings({ storage, matchMedia: reduce });
  assert.equal(reloaded.get().reducedMotion, false);
});

test('reset restores the default keymap and re-derives reduced motion', () => {
  const storage = createMemoryStorage();
  const s = createSettings({ storage, matchMedia: reduce });
  s.set({ keymap: { forward: 'KeyI' }, reducedMotion: false });
  s.reset();
  assert.deepEqual(s.get().keymap, DEFAULT_KEYMAP);
  assert.equal(s.get().reducedMotion, true);

  const reloaded = createSettings({ storage, matchMedia: reduce });
  assert.deepEqual(reloaded.get().keymap, DEFAULT_KEYMAP);
  assert.equal(reloaded.get().reducedMotion, true);
});

test('action helpers resolve primaries, fixed aliases and input.sim', () => {
  const s = createSettings({ storage: createMemoryStorage(), matchMedia: noReduce });
  const keys = new Set();
  const pressed = new Set();
  const sim = new Set();
  s.bindInput({ keys, pressed, sim, down: (c) => keys.has(c) || sim.has(c), hit: (c) => pressed.has(c) });

  assert.equal(s.actionDown('forward'), false);
  keys.add('KeyW');
  assert.equal(s.actionDown('forward'), true);
  keys.clear();
  keys.add('ArrowUp');
  assert.equal(s.actionDown('forward'), true, 'arrow alias still moves');
  keys.clear();
  sim.add('KeyW');
  assert.equal(s.actionDown('forward'), true, 'test harness injection counts');
  sim.clear();

  pressed.add('KeyC');
  assert.equal(s.actionHit('camera'), true);
  pressed.clear();
  sim.add('KeyC');
  assert.equal(s.actionHit('camera'), true, 'a simulated code is an action input');
  sim.clear();

  // the rebound primary wins and the old one stops driving the action
  s.set({ keymap: { forward: 'KeyI' } });
  assert.equal(s.actionCode('forward'), 'KeyI');
  keys.add('KeyW');
  assert.equal(s.actionDown('forward'), false);
  keys.clear();
  keys.add('KeyI');
  assert.equal(s.actionDown('forward'), true);
  keys.clear();
  keys.add('ArrowUp');
  assert.equal(s.actionDown('forward'), true, 'remapping never breaks the arrow alias');

  // sprint/boost keep the right-hand Shift alias
  keys.add('ShiftRight');
  assert.equal(s.actionDown('sprint'), true);
  assert.equal(s.actionDown('boost'), true);
});

test('subscribers hear real changes only and can unsubscribe', () => {
  const s = createSettings({ storage: createMemoryStorage(), matchMedia: noReduce });
  let calls = 0;
  const off = s.subscribe(() => {
    calls++;
  });
  s.set({ reducedMotion: true });
  assert.equal(calls, 1);
  s.set({ reducedMotion: true }); // no change
  assert.equal(calls, 1);
  s.set({ keymap: { forward: 'KeyS' } }); // rejected duplicate
  assert.equal(calls, 1);
  off();
  s.set({ reducedMotion: false });
  assert.equal(calls, 1);
});

test('key labels are display-ready', () => {
  assert.equal(keyLabel('KeyW'), 'W');
  assert.equal(keyLabel('Digit1'), '1');
  assert.equal(keyLabel('ArrowUp'), 'UP');
  assert.equal(keyLabel('ShiftLeft'), 'SHIFT');
  assert.equal(keyLabel('Numpad4'), 'NUM 4');
  assert.equal(keyLabel(null), '—');
});
