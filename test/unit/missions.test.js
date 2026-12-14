// Unit tests for the pure missions state machine (no scene, no NPCs, no HUD).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGES,
  TALK_DONE_STEP,
  TALK_PROMPT,
  GRAB_DONE_STEP,
  DROP_DONE_STEP,
  CAPTURE_RESPAWN_STEP,
  DEMO_DAY,
  near,
  talkable,
  inDropZone,
  stashableGpu,
  stepTransition,
  evaluateFrame,
} from '../../src/systems/missions.js';

const at = (x, z = 0) => ({ x, z });

/** Plain snapshot for evaluateFrame, on foot at the origin unless overridden. */
const frame = (step, over = {}) => ({
  step,
  here: at(0),
  hasCar: false,
  carSpeed: 0,
  heat: 0,
  interact: false,
  demoT: 0,
  lootTaken: false,
  poachStarted: false,
  positions: {},
  ...over,
});

const TALK_NPCS = [
  ['talkVC', 'vc'],
  ['talkAnon', 'anon'],
  ['talkHype', 'hype'],
  ['talkRecruiter', 'recruiter'],
  ['talkDoomer', 'doomer'],
];

const GRAB_TARGETS = [
  ['grabGPU', 'dockGPU'],
  ['grabCrate', 'crate'],
  ['rack', 'rackLoot'],
];

test('near is a strict ground-plane radius check and tolerates missing points', () => {
  assert.equal(near(at(0), at(3), 4), true);
  assert.equal(near(at(0), at(4), 4), false);
  assert.equal(near(at(0, 0), at(0, 3.9), 4), true);
  assert.equal(near(null, at(0), 10), false);
  assert.equal(near(at(0), null, 10), false);
});

test('talkable needs the founder on foot within 4.6 m', () => {
  assert.equal(talkable(at(0), at(4.5), false), true);
  assert.equal(talkable(at(0), at(4.6), false), false);
  assert.equal(talkable(at(0), at(1), true), false);
  assert.equal(talkable(at(0), null, false), false);
});

test('inDropZone accepts a stopped or absent car only, inside 4.2 m', () => {
  assert.equal(inDropZone(at(0), at(4.1), null), true);
  assert.equal(inDropZone(at(0), at(4.1), 0), true);
  assert.equal(inDropZone(at(0), at(4.1), 3.9), true);
  assert.equal(inDropZone(at(0), at(4.1), 4), false);
  assert.equal(inDropZone(at(0), at(4.2), 0), false);
  assert.equal(inDropZone(at(0), at(5), null), false);
});

test('stage ladder is exported unchanged', () => {
  assert.deepEqual(STAGES, ['GARAGE', 'SEED', 'SERIES A', 'IPO']);
});

test('talk completion reaches every next step', () => {
  for (const [step, next] of Object.entries(TALK_DONE_STEP)) {
    assert.equal(stepTransition(step, 'talk'), next, step);
  }
  // talkDoomer is the only branch: poach when the rival van spawned, else straight to the rack.
  assert.equal(stepTransition('talkDoomer', 'talk', { poachStarted: true }), 'poach');
  assert.equal(stepTransition('talkDoomer', 'talk', { poachStarted: false }), 'rack');
});

test('grab, delivery and capture tables are complete and total', () => {
  for (const [step, next] of Object.entries(GRAB_DONE_STEP)) assert.equal(stepTransition(step, 'grab'), next);
  for (const [step, next] of Object.entries(DROP_DONE_STEP)) assert.equal(stepTransition(step, 'deliver'), next);
  for (const [step, next] of Object.entries(CAPTURE_RESPAWN_STEP)) assert.equal(stepTransition(step, 'captured'), next);

  // Events that do not apply to a step leave it alone.
  assert.equal(stepTransition('free', 'grab'), null);
  assert.equal(stepTransition('free', 'deliver'), null);
  assert.equal(stepTransition('talkVC', 'captured'), null);
  assert.equal(stepTransition('ram', 'poachWon'), null);
  assert.equal(stepTransition('talkVC', 'unknown'), null);
});

test('demoDay transitions: arrival, timeout, and arrival precedence', () => {
  assert.equal(stepTransition('demoDay', 'demoArrived'), 'talkRecruiter');
  assert.equal(stepTransition('demoDay', 'demoTimeout'), 'talkHype');
  assert.equal(stepTransition('talkHype', 'demoArrived'), null);
  assert.equal(stepTransition('talkHype', 'demoTimeout'), null);

  // Both conditions on the same frame: arrival wins, as in update().
  const both = evaluateFrame(frame('demoDay', { demoT: -1, positions: { demo: at(5) } }));
  assert.equal(both.kind, 'demoArrived');
  assert.equal(both.next, DEMO_DAY.arrivalStep);

  assert.equal(evaluateFrame(frame('demoDay', { demoT: 0, positions: { demo: at(50) } })).kind, 'demoTimeout');
  assert.equal(evaluateFrame(frame('demoDay', { demoT: 10, positions: { demo: at(50) } })).kind, 'none');
  // 6 m is outside the strict arrival radius.
  assert.equal(evaluateFrame(frame('demoDay', { demoT: 0, positions: { demo: at(6) } })).kind, 'demoTimeout');
});

test('poach victory promotes to the rack step', () => {
  assert.equal(stepTransition('poach', 'poachWon'), 'rack');
  assert.equal(stepTransition('rack', 'poachWon'), null);
});

test('looted transitions: the opening vault starts the chase, the payday returns to the ladder', () => {
  assert.equal(stepTransition('lootVC', 'looted'), 'escape');
  assert.equal(stepTransition('payday', 'looted', { paydayNext: 'talkAnon' }), 'talkAnon');
  assert.equal(stepTransition('payday', 'looted'), null);
  assert.equal(stepTransition('talkVC', 'looted', { paydayNext: 'free' }), null);
});

test('payday vault prompts near the crate and slips away without a record', () => {
  const present = evaluateFrame(frame('payday', { paydayVaultPresent: true, positions: { paydayVault: at(2) } }));
  assert.equal(present.kind, 'payday');
  assert.equal(present.prompt, '<b>E</b> Crack the payday vault');
  assert.equal(present.next, null);

  const absent = evaluateFrame(frame('payday', { paydayNext: 'talkAnon', positions: { paydayVault: at(2) } }));
  assert.equal(absent.prompt, '<b>E</b> Slip away');
  assert.equal(absent.next, 'talkAnon');

  assert.equal(evaluateFrame(frame('payday', { positions: { paydayVault: at(9) } })).kind, 'none');
  assert.equal(evaluateFrame(frame('payday', { hasCar: true, positions: { paydayVault: at(2) } })).kind, 'none');
});

test('every talk step prompts, offers interaction in range, and returns its next step', () => {
  for (const [step, npc] of TALK_NPCS) {
    const d = evaluateFrame(frame(step, { interact: true, positions: { [npc]: at(2) } }));
    assert.equal(d.kind, 'talk', step);
    assert.equal(d.npc, npc, step);
    assert.equal(d.prompt, TALK_PROMPT[step], step);
    assert.equal(d.interact, true, step);
    assert.equal(d.next, step === 'talkDoomer' ? 'rack' : TALK_DONE_STEP[step], step);
  }
});

test('talk steps are blocked in a car, out of range, or with an unspawned NPC', () => {
  assert.equal(evaluateFrame(frame('talkVC', { hasCar: true, positions: { vc: at(1) } })).kind, 'none');
  assert.equal(evaluateFrame(frame('talkVC', { positions: { vc: at(9) } })).kind, 'none');
  assert.equal(evaluateFrame(frame('talkDoomer', { positions: {} })).kind, 'none');
});

test('talkDoomer carries the poach-spawned result in the snapshot', () => {
  const d = evaluateFrame(frame('talkDoomer', { positions: { doomer: at(1) }, poachStarted: true }));
  assert.equal(d.next, 'poach');
});

test('every grab step prompts and returns its next step, then refuses a taken or carried pickup', () => {
  for (const [step, key] of GRAB_TARGETS) {
    const d = evaluateFrame(frame(step, { interact: true, positions: { [key]: at(3) } }));
    assert.equal(d.kind, 'grab', step);
    assert.equal(d.prompt, '<b>E</b> Grab the GPU', step);
    assert.equal(d.interact, true, step);
    assert.equal(d.next, GRAB_DONE_STEP[step], step);

    assert.equal(evaluateFrame(frame(step, { lootTaken: true, positions: { [key]: at(3) } })).kind, 'none');
    assert.equal(evaluateFrame(frame(step, { hasCar: true, positions: { [key]: at(3) } })).kind, 'none');
    assert.equal(evaluateFrame(frame(step, { positions: { [key]: at(4.2) } })).kind, 'none');
  }
});

test('escape waits for heat to reach zero before handing off the delivery', () => {
  const hot = evaluateFrame(frame('escape', { heat: 1 }));
  assert.equal(hot.kind, 'escape');
  assert.equal(hot.next, null);
  const cold = evaluateFrame(frame('escape', { heat: 0 }));
  assert.equal(cold.kind, 'escape');
  assert.equal(cold.next, 'deliver1');
});

test('GPU stash needs the getaway, the stolen GPU and an own vault in reach', () => {
  const base = { step: 'escape', gpus: 1, gpuTaken: true, here: at(0), ownVault: at(3) };
  assert.equal(stashableGpu(base), true);
  assert.equal(stashableGpu({ ...base, step: 'deliver1' }), false);
  assert.equal(stashableGpu({ ...base, gpus: 0 }), false);
  assert.equal(stashableGpu({ ...base, gpuTaken: false }), false);
  assert.equal(stashableGpu({ ...base, ownVault: at(4.2) }), false);
  assert.equal(stashableGpu({ ...base, ownVault: null }), false);
  assert.equal(stashableGpu({ ...base, here: null }), false);
});

test('every delivery step requires the HQ ring, no heat, and a stopped car', () => {
  for (const [step, next] of Object.entries(DROP_DONE_STEP)) {
    const ok = evaluateFrame(frame(step, { positions: { hq: at(2) } }));
    assert.equal(ok.kind, 'deliver', step);
    assert.equal(ok.next, next, step);

    const blocked = evaluateFrame(frame(step, { heat: 2, positions: { hq: at(2) } }));
    assert.equal(blocked.kind, 'deliverBlocked', step);
    assert.equal(blocked.prompt, 'Lose the heat before you drop it at HQ', step);
    assert.equal(blocked.next, null, step);

    assert.equal(evaluateFrame(frame(step, { positions: { hq: at(5) } })).kind, 'none', step);
    assert.equal(
      evaluateFrame(frame(step, { hasCar: true, carSpeed: 3, positions: { hq: at(2) } })).kind,
      'deliver',
      step,
    );
    assert.equal(
      evaluateFrame(frame(step, { hasCar: true, carSpeed: 4, positions: { hq: at(2) } })).kind,
      'none',
      step,
    );
  }
});

test('ram and poach expose their moving objective targets; other steps have none', () => {
  const courier = at(11);
  const ram = evaluateFrame(frame('ram', { positions: { courier } }));
  assert.equal(ram.kind, 'ram');
  assert.equal(ram.target, courier);
  assert.equal(evaluateFrame(frame('ram')).target, null);

  const van = at(22);
  const poach = evaluateFrame(frame('poach', { positions: { poachVan: van } }));
  assert.equal(poach.kind, 'poach');
  assert.equal(poach.target, van);

  assert.equal(evaluateFrame(frame('free')).kind, 'none');
});
