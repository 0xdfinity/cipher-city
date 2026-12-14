// The Space's session-state sampler: what one per-second snapshot of the world contains.
import test from 'node:test';
import assert from 'node:assert/strict';

import { sampleState, SESSION_STATE_SCHEMA } from '../../src/systems/sessionState.js';

const vec = (x, y, z) => ({ x, y, z });

function fakeGame() {
  const ped = (x, z, extra = {}) => ({
    cur: vec(x, 0, z),
    yaw: 1.234,
    planar: 0,
    loiter: false,
    parked: false,
    reacting: null,
    tags: ['downtown'],
    group: { visible: true },
    ...extra,
  });
  const vehicle = (kind, x, z, speed, visible = true) => ({
    kind,
    speed,
    group: { visible, position: vec(x, 0.4, z) },
    heading: () => 0.5,
  });
  return {
    mode: 'foot',
    sky: { state: { night: 0.25 } },
    heat: { heat: 2.5 },
    founder: { cur: vec(10, 1, 20) },
    player: {
      car: {
        kind: 'muscle',
        speed: -7.5,
        group: { position: vec(12, 0.5, 22) },
        heading: () => 1.5,
      },
    },
    missions: { step: 'grabGPU', objText: 'Grab the <b>GPU</b>', objSub: 'Press <b>F</b>' },
    peds: {
      list: [
        ped(11, 21), // standing still: idle
        ped(12, 22, { planar: 2 }), // walk
        ped(500, 500), // out of range
        ped(13, 23, { loiter: true, tags: [] }),
        ped(14, 24, { reacting: { runover: true } }),
        ped(15, 25, { group: { visible: false } }),
      ],
    },
    vehicles: [
      vehicle('taxi', 15, 25, 3),
      vehicle('police', 16, 26, -9),
      vehicle('bus', 900, 900, 1),
      vehicle('van', 17, 27, 2, false),
    ],
  };
}

test('a sample carries the player, car, mission, heat and night', () => {
  const s = sampleState(fakeGame());
  assert.equal(s.schema, SESSION_STATE_SCHEMA);
  assert.equal(s.mode, 'foot');
  assert.equal(s.night, 0.25);
  assert.equal(s.heat, 2.5);
  assert.deepEqual(s.foot, { x: 10, y: 1, z: 20 });
  assert.deepEqual(s.car, { kind: 'muscle', x: 12, y: 0.5, z: 22, speed: 7.5, heading: 1.5 });
  assert.deepEqual(s.mission, { step: 'grabGPU', objective: 'Grab the GPU', sub: 'Press F' });
});

test('visible pedestrians and vehicles in range are logged with their motion state', () => {
  const s = sampleState(fakeGame());
  // Six pedestrians exist; one is out of range, one is hidden, the other four are logged.
  assert.equal(s.peds.length, 4);
  const states = s.peds.map((p) => p.s);
  assert.deepEqual(states, ['idle', 'walk', 'loiter', 'runover']);
  assert.equal(s.peds[0].tags, 'downtown');
  assert.equal(s.peds[2].tags, null);
  // Only visible, in-range vehicles; the player's own car is flagged.
  assert.deepEqual(
    s.vehicles.map((v) => v.kind),
    ['taxi', 'police'],
  );
  assert.equal(s.vehicles[0].speed, 3);
  assert.equal(s.vehicles[0].player, false);
  assert.equal(s.vehicles[1].player, false);
});

test('events since the last sample ride along, reduced to JSON-safe values', () => {
  const events = [
    { e: 'carjack', a: [{ kind: 'taxi' }] },
    { e: 'heat', a: [3] },
    { e: 'toast', a: ['GPU ACQUIRED', 'Lab security is on you!'] },
  ];
  assert.deepEqual(sampleState(fakeGame(), events).events, events);
});
