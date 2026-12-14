// Material name -> lamp role (kindOf in src/render/vehicleModel.js), on the fleet's real material names. Roles:
// 0 trim, 1 paint, 2 glass, 4 tail lamp; a role >= 6 is a lamp material that doesn't say which end it lights, which
// shadeBody cuts into headlamp (forward) and tail lamp (aft) by position. tools/car-lamps-audit.mjs checks the built
// models in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { kindOf, CAR_MODELS } from '../../src/render/vehicleModel.js';

const role = (name, kind) => {
  const k = kindOf({ name }, CAR_MODELS[kind]);
  return k >= 6 ? 'either' : k;
};

test('explicit tail, brake and red-light names are tail lamps, not the generic light', () => {
  assert.equal(role('redlight', 'gt'), 4); // matched /light/ and went through the mid-Z cut before
  assert.equal(role('Brakelights.001', 'retro'), 4);
  assert.equal(role('Red_lights', 'wedge'), 4);
  assert.equal(role('TailLights', 'suv'), 4);
});

test('side and amber markers are trim', () => {
  assert.equal(role('Sidelights', 'retro'), 0);
  assert.equal(role('ambar', 'gt'), 0);
  assert.equal(role('ambar_lights', 'wedge'), 0);
});

test('"tail" inside another word is not a lamp', () => {
  // the retro's detail, chair and interior materials all lit as tail lamps (and headlamps forward of mid)
  for (const name of ['Details 0', 'Details 1.001', 'Chair Details', 'Interior Details 0'])
    assert.equal(role(name, 'retro'), 0);
});

test('a lamp-named material that is not a lamp can be marked unlit per model', () => {
  assert.equal(role('Tailights', 'retro'), 0); // the retro's exhaust tips
  assert.equal(role('Tailights', 'gt'), 4); // the name alone is a tail lamp
});

test('headlights and plain lights stay position-cut (some models light both ends with one material)', () => {
  for (const [name, kind] of [
    ['miner_headlights', 'compact'],
    ['ASTNMINI_headlights_ucb', 'mini'],
    ['light', 'van'],
    ['light', 'gt'],
    ['Headlights', 'retro'],
    ['Yellow_Lights', 'wedge'],
  ]) {
    assert.equal(role(name, kind), 'either', name);
  }
});

test('paint and glass are unchanged', () => {
  assert.equal(role('chasis_NONE', 'gt'), 1);
  assert.equal(role('glass', 'gt'), 2);
  assert.equal(role('Windows', 'retro'), 2);
});
