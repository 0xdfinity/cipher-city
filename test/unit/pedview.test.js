// The pedestrian view's pure identity helper: extracted with PedView (render/pedView.js) so the crowd can
// describe a person without constructing a body. No Three.js scene, DOM or assets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lookOf } from '../../src/render/pedView.js';

test('a pedestrian look is the body id plus its clothing colour', () => {
  assert.equal(lookOf('male-adult-02', null), 'male-adult-02:own', 'an untinted body reads as its own colours');
  assert.equal(lookOf('female-adult-01', { to: 123 }), 'female-adult-01:123', 'a tinted body carries its colour');
});
