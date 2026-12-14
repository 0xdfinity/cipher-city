// Headless crowd tests: pedestrian steering/stride on a synthetic FootGraph and the crowd's separation rules.
// No THREE scene, no Rapier world, no browser: the movement core (steer, decayPush) is pure and takes plain
// objects, and Peds.crowd only reads .cur/.yaw/.group and calls .bump. Every input is fixed, so the whole
// suite is deterministic; speed, turn rate and contact radius are taken from the code rather than guessed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { steer, decayPush, RADIUS, TURN_RATE } from '../../src/sim/ped.js';
import { Peds } from '../../src/systems/peds.js';
import { FootGraph } from '../../src/world/footgraph.js';

const DT = 1 / 60;

// Two 0.3 m shoulders plus a hair — Peds.crowd's R2 (systems/peds.js). Derived from RADIUS so the test fails if
// the capsule size changes without the separation radius.
const CONTACT_R2 = 2 * RADIUS + 0.02;

// A 100 m straight sidewalk, built by the real FootGraph constructor. net.edges is empty (no kerbside lines) and
// rowClearance is positive (never on a carriageway), so the one footway stays a sidewalk.
function makeGraph() {
  const paths = {
    nodes: { a: [0, 0, 0], b: [100, 0, 0] },
    edges: [
      {
        class: 'footway',
        footway: 'sidewalk',
        from: 'a',
        to: 'b',
        polyline: [
          [0, 0, 0],
          [100, 0, 0],
        ],
      },
    ],
  };
  const net = { insideBuilding: () => false, edges: [], sample: () => ({ x: 0, z: 0 }), rowClearance: () => 10 };
  return new FootGraph(paths, net);
}

// Ped.fixedUpdate's graph-walking loop without physics: sample 1.2 m ahead, steer, integrate the planar move and
// advance s by the distance walked along the heading (the same projection fixedUpdate uses).
function walk(graph, { ticks, speed = 1.2, yaw = Math.PI / 2 } = {}) {
  const edge = graph.sidewalks[0];
  const p = { cur: { x: 0, z: 0 }, yaw, speed, avoidT: 0, avoidSide: 0, avoidMag: 0, avoidOff: 0 };
  const trail = [];
  let s = 0;
  const out = {};
  for (let i = 0; i < ticks; i++) {
    const target = graph.sample(edge, s + 1.2, out);
    const mv = steer(p, p.cur.x, p.cur.z, target.x, target.z, 0, 0, DT);
    const along = (mv.x * mv.dx + mv.z * mv.dz) / mv.d;
    p.cur.x += mv.x;
    p.cur.z += mv.z;
    s += Math.max(0, along);
    trail.push({ x: p.cur.x, z: p.cur.z, s, yaw: p.yaw, stride: Math.hypot(mv.x, mv.z) });
  }
  return { p, trail, stride: speed * DT };
}

// A plain stand-in for Ped: the fields Peds.crowd reads, and bump()'s contract (one push, quiet brush allowed,
// a 0.8 s cooldown) using a tick clock instead of performance.now so runs compare exactly.
function makePerson(x, z, yaw = 0) {
  return {
    cur: { x, y: 0, z },
    yaw,
    speed: 1.2,
    group: { visible: true },
    reacting: null,
    loiter: false,
    pauseT: 0,
    avoidT: 0,
    avoidSide: 0,
    avoidMag: 0,
    avoidOff: 0,
    push: null,
    bumpCalls: [],
    _clock: 0,
    _bumpAt: -Infinity,
    bump(dx, dz, strength, fromX, fromZ, quiet = false) {
      if (this._clock - this._bumpAt < 0.8) return false;
      this._bumpAt = this._clock;
      this.bumpCalls.push({ dx, dz, strength, quiet });
      this.push = { x: dx * strength, z: dz * strength };
      return true;
    },
  };
}

// Run the real crowd separation for `ticks`, applying each person's shove with the same decay fixedUpdate uses.
function separate(gap, ticks) {
  const a = makePerson(0, 0),
    b = makePerson(gap, 0);
  const ctx = { list: [a, b], g: {} };
  const gaps = [];
  for (let i = 0; i < ticks; i++) {
    a._clock += DT;
    b._clock += DT;
    Peds.prototype.crowd.call(ctx, DT, null, []);
    for (const p of [a, b]) {
      const sh = decayPush(p, DT);
      p.cur.x += sh.x;
      p.cur.z += sh.z;
    }
    gaps.push(Math.hypot(b.cur.x - a.cur.x, b.cur.z - a.cur.z));
  }
  return { a, b, gaps };
}

test('a walker strides at exactly speed * dt along a synthetic footway', () => {
  const { trail, stride } = walk(makeGraph(), { ticks: 600 });
  for (const [i, f] of trail.entries()) {
    assert.ok(Math.abs(f.stride - stride) < 1e-9, `tick ${i}: stride ${f.stride} != ${stride}`);
    assert.ok(Math.abs(f.z) < 1e-9, `tick ${i}: drifted ${f.z} m off the straight line`);
  }
  assert.ok(Math.abs(trail.at(-1).x - 600 * stride) < 1e-9, 'distance walked = one stride per fixed step');
  assert.ok(Math.abs(trail.at(-1).s - 600 * stride) < 1e-9, 'path progress follows the stride');
});

test('steering turns at most TURN_RATE rad/s but still takes a full stride', () => {
  const p = { cur: { x: 0, z: 0 }, yaw: 0, speed: 1.2, avoidT: 0, avoidSide: 0, avoidMag: 0, avoidOff: 0 };
  const mv = steer(p, 0, 0, 10, 0, 0, 0, DT); // target due +x, walker facing +z
  assert.ok(Math.abs(p.yaw - TURN_RATE * DT) < 1e-12, `turned ${p.yaw}, expected the ${TURN_RATE} rad/s clamp`);
  assert.ok(Math.abs(Math.hypot(mv.x, mv.z) - 1.2 * DT) < 1e-12, 'the step length is speed * dt');
  assert.ok(mv.x > 0, 'the move follows the clamped heading');
});

test('crowd separation pushes overlapping walkers just clear of the contact radius', () => {
  assert.ok(Math.abs(CONTACT_R2 - 0.62) < 1e-12, `contact radius derived as ${CONTACT_R2}`);
  const { a, b, gaps } = separate(0.4, 60);
  // one quiet brush each, in opposite directions, with the same strength
  assert.equal(a.bumpCalls.length, 1);
  assert.equal(b.bumpCalls.length, 1);
  assert.equal(a.bumpCalls[0].quiet, true);
  assert.equal(b.bumpCalls[0].quiet, true);
  assert.equal(a.bumpCalls[0].strength, b.bumpCalls[0].strength);
  assert.ok(Math.abs(a.bumpCalls[0].dx + b.bumpCalls[0].dx) < 1e-12, 'the pushes are opposite');
  assert.ok(a.bumpCalls[0].dx < 0 && b.bumpCalls[0].dx > 0, 'each is pushed away from the other');
  // the shoves only ever increase the gap, and it ends clear of R2
  for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] >= gaps[i - 1] - 1e-12, `gap shrank at tick ${i}`);
  assert.ok(gaps.at(-1) > CONTACT_R2, `still overlapping: ${gaps.at(-1)} <= ${CONTACT_R2}`);
});

test('walkers beyond the contact radius get no brush', () => {
  const { a, b, gaps } = separate(CONTACT_R2 + 0.1, 30);
  assert.equal(a.bumpCalls.length, 0);
  assert.equal(b.bumpCalls.length, 0);
  assert.ok(Math.abs(gaps.at(-1) - (CONTACT_R2 + 0.1)) < 1e-12, 'nobody moved');
});

test('a walker sidesteps someone directly in their path', () => {
  const p = makePerson(0, 0, 0); // facing +z
  const ahead = makePerson(0, 1.0, 0);
  const ctx = { list: [p, ahead], g: {} };
  Peds.prototype.crowd.call(ctx, DT, null, []);
  assert.ok(p.avoidT > 0, 'a sidestep was requested');
  assert.equal(p.avoidSide, 1, 'pass on the right when the other person is dead ahead');
  assert.ok(p.avoidMag > 0, 'the sidestep has a width');
  // steering aims off the path while the sidestep is active (at yaw 0 the walker's right is world -x)
  const mv = steer(p, 0, 0, 0, 1.2, 0, 0, DT);
  assert.ok(mv.x < 0, 'the sidestep shifts the walker sideways');
  assert.equal(ahead.avoidT, 0, 'the person behind is not sidestepped');
});

test('the movement and separation runs are deterministic across repeats', () => {
  const one = walk(makeGraph(), { ticks: 120 }),
    two = walk(makeGraph(), { ticks: 120 });
  assert.deepEqual(two.trail, one.trail);
  const s1 = separate(0.4, 60),
    s2 = separate(0.4, 60);
  assert.deepEqual(s2.gaps, s1.gaps);
  assert.deepEqual(s2.a.cur, s1.a.cur);
  assert.deepEqual(s2.b.cur, s1.b.cur);
});
