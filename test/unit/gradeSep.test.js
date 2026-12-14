// Street bridges kept as drivable decks (src/world/gradeSep.js) and RoadNet routing over them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findStreetOverpasses, markDrivableBridges, MIN_CLEARANCE } from '../../src/world/gradeSep.js';
import { RoadNet, drivableEdge } from '../../src/world/roadnet.js';

const edge = (name, from, to, polyline, extra = {}) => ({
  name,
  class: 'secondary',
  from,
  to,
  polyline,
  width_m: 12,
  ...extra,
});

// An east-west street climbing over a north-south street on a bridge (like Harrison over Beale), with plain street
// edges joining the bridge at both ends, plus look-alikes that must not be kept: a freeway deck, a tunnel, a bridge
// too low to pass under, and a bridge too steep for RoadNet.
function fixture() {
  return {
    nodes: [],
    edges: [
      edge('Upper', 'w', 'a', [
        [-120, 14, 0],
        [-30, 14, 0],
      ]),
      edge(
        'Upper',
        'a',
        'b',
        [
          [-30, 14, 0],
          [30, 16, 0],
        ],
        { bridge: true, layer: true },
      ),
      edge('Upper', 'b', 'e', [
        [30, 16, 0],
        [120, 17, 0],
      ]),
      edge(
        'Lower',
        's',
        'n',
        [
          [0, 5, -100],
          [0, 5, 100],
        ],
        { class: 'residential', width_m: 8 },
      ),
      // freeway over the lower street: stays as it is
      edge(
        'Freeway',
        'f1',
        'f2',
        [
          [-60, 20, 40],
          [60, 20, 40],
        ],
        { class: 'motorway', bridge: true, layer: 2 },
      ),
      edge(
        'Ramp',
        'w',
        'f1',
        [
          [-120, 14, 0],
          [-60, 20, 40],
        ],
        { class: 'motorway_link' },
      ),
      // a tunnel under the lower street: not a bridge
      edge(
        'Bore',
        'w',
        'e',
        [
          [-120, -6, -60],
          [120, -6, -60],
        ],
        { tunnel: true, layer: -1 },
      ),
      // a bridge only 2 m over the street it crosses (embankment noise): not a deck to keep
      edge('Low', 'l0', 'l1', [
        [-90, 7, 70],
        [-30, 7, 70],
      ]),
      edge(
        'Low',
        'l1',
        'l2',
        [
          [-30, 7, 70],
          [30, 7, 70],
        ],
        { bridge: true },
      ),
      edge('Low', 'l2', 'l3', [
        [30, 7, 70],
        [90, 7, 70],
      ]),
      // steeper than RoadNet drives (0.5): left alone
      edge('Steep', 'k0', 'k1', [
        [-90, 5, -30],
        [-20, 5, -30],
      ]),
      edge(
        'Steep',
        'k1',
        'k2',
        [
          [-20, 5, -30],
          [20, 25, -30],
        ],
        { bridge: true },
      ),
      edge('Steep', 'k2', 'k3', [
        [20, 25, -30],
        [90, 25, -30],
      ]),
    ],
  };
}

test('a street bridge over a street is found, with its clearance', () => {
  const found = findStreetOverpasses(fixture());
  assert.equal(found.length, 1);
  const [{ edge: e, crossings }] = found;
  assert.equal(e.from, 'a');
  assert.equal(crossings.length, 1);
  const c = crossings[0];
  assert.equal(c.lower.name, 'Lower');
  assert.ok(Math.abs(c.x) < 1e-6 && Math.abs(c.z) < 1e-6, 'crossing at the street beneath');
  assert.ok(Math.abs(c.upperY - 15) < 1e-6 && Math.abs(c.clearance - 10) < 1e-6);
  assert.ok(c.clearance >= MIN_CLEARANCE);
});

test('freeways, tunnels, low and steep bridges are left alone', () => {
  const s = fixture();
  markDrivableBridges(s);
  const kept = s.edges.filter((e) => e.drivableBridge).map((e) => e.name);
  assert.deepEqual(kept, ['Upper']);
  for (const name of ['Freeway', 'Bore', 'Low', 'Steep']) {
    for (const e of s.edges.filter((q) => q.name === name && (q.bridge || q.tunnel)))
      assert.equal(drivableEdge(e), false, name);
  }
});

test('marking is idempotent', () => {
  const s = fixture();
  const first = markDrivableBridges(s);
  const snap = JSON.stringify(s);
  const second = markDrivableBridges(s);
  assert.equal(JSON.stringify(s), snap);
  assert.equal(second.bridges, first.bridges);
  assert.deepEqual(second.examples, first.examples);
  assert.deepEqual(first.examples, ['Upper over Lower (10.0 m)']);
});

test('RoadNet routes over the kept bridge, with no junction to the street beneath', () => {
  const plain = new RoadNet(fixture(), []);
  assert.equal(
    plain.edges.some((e) => e.from === 'a' && e.to === 'b'),
    false,
    'unmarked: the bridge is skipped',
  );
  assert.equal(plain.deg.get('a'), 1, 'and the street dead-ends at it');
  const s = fixture();
  markDrivableBridges(s);
  const net = new RoadNet(s, []);
  const deck = net.edges.find((e) => e.from === 'a' && e.to === 'b');
  assert.ok(deck && deck.deck, 'the bridge is a drivable deck edge');
  assert.equal(net.deg.get('a'), 2);
  assert.equal(net.deg.get('b'), 2);
  const lower = net.edges.find((e) => e.name === 'Lower');
  assert.ok(
    !net.adj.get(deck.from).includes(lower) && !net.adj.get(deck.to).includes(lower),
    'no shared node with the street beneath',
  );
  assert.equal(
    net.edges.some((e) => e.name === 'Low' && e.from === 'l1'),
    false,
  );
  // a car under the deck re-attaches to its own street, not to the deck over its roof
  assert.equal(net.nearestEdge(2, 0.5, 30, 5.5).e.name, 'Lower');
  assert.equal(net.nearestEdge(0, 0.5, 30, 15.5).e, deck);
});
