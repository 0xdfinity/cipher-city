// Neighbourhood tagger + motion decks: pure data, no renderer. The deck GLBs themselves are checked by
// tools/check against the pinned asset pack (both f- and m- variants).
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildDistrictIndex, districtAt } from '../../src/world/district.js';
import { pickLoiter, pickStopIdle, LOITER_DECKS, STOP_DECKS } from '../../src/systems/pedMood.js';

const square = (r) => [
  [-r, -r],
  [r, -r],
  [r, r],
  [-r, r],
];

function town() {
  return buildDistrictIndex({
    footprints: [{ cx: 0, cz: 0, type: 'office', h: 60, fp: square(12) }],
    pois: [
      { kind: 'amenity', amenity: 'bar', position: [120, 0, 0] },
      { kind: 'public_transport', public_transport: 'platform', position: [-120, 0, 0] },
      { kind: 'public_transport', public_transport: 'platform', position: [-110, 0, 10] },
    ],
    parks: [{ x: 0, z: 120, r: 20 }],
    streets: null,
    spawn: { x: 0, z: 0 },
  });
}

test('an office block tags office and downtown', () => {
  const d = districtAt(town(), 0, 0);
  assert.equal(d.primary, 'office');
  assert.ok(d.tags.includes('downtown'));
  assert.ok(d.scores.office > d.scores.nightlife);
});

test('a bar frontage tags nightlife, a park tags park, a station tags transit', () => {
  const idx = town();
  assert.equal(districtAt(idx, 120, 0).primary, 'nightlife');
  assert.equal(districtAt(idx, 0, 120).primary, 'park');
  assert.equal(districtAt(idx, -120, 0).primary, 'transit');
});

test('an unremarkable fringe street falls back to default', () => {
  const d = districtAt(town(), 900, 900);
  assert.deepEqual(d.tags, ['default']);
  assert.equal(d.primary, 'default');
});

test('loiter and stop picks come from the tag deck and carry the sex prefix', () => {
  assert.equal(
    pickLoiter(['office'], 'f', () => 0),
    'f-documents-idle',
  );
  assert.equal(
    pickLoiter(['nightlife'], 'm', () => 0),
    'm-drink-idle',
  );
  assert.equal(
    pickLoiter(['park'], 'f', () => 0),
    'f-gestic-listen-relaxed-01',
  );
  assert.equal(
    pickStopIdle(['office'], 'f', () => 0),
    'f-cell-phone-textmessage',
  );
  assert.equal(
    pickStopIdle(['park'], 'm', () => 0),
    'm-idle-look-around-03',
  );
  // a tag with no deck (the fallback) uses the default deck rather than an empty pick
  assert.equal(
    pickLoiter(['unknown-tag'], 'm', () => 0),
    'm-cell-phone-textmessage',
  );
});

test('every deck is non-empty and has weighted entries', () => {
  for (const [tag, deck] of Object.entries(LOITER_DECKS)) {
    assert.ok(deck.length > 0, `empty loiter deck ${tag}`);
    for (const [base, w] of deck) {
      assert.match(base, /^[a-z0-9]+(?:-[a-z0-9]+)+$/);
      assert.ok(w > 0);
    }
  }
  for (const [tag, deck] of Object.entries(STOP_DECKS)) {
    assert.ok(deck.length > 0, `empty stop deck ${tag}`);
    for (const [base, w] of deck) {
      assert.match(base, /^[a-z0-9]+(?:-[a-z0-9]+)+$/);
      assert.ok(w > 0);
    }
  }
});
