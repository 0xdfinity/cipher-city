// Unit tests for tunnel-mouth detection (pure street-graph helper used for the barricades).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tunnelPortals } from '../../src/world/roadnet.js';

const edge = (name, polyline, extra = {}) => ({ name, class: 'residential', polyline, width_m: 10, ...extra });

test('a mouth is reported where a bore opens below the surface street', () => {
  const surface = edge('Street', [
    [-10, 40, 60],
    [-10, 40, 0],
  ]);
  const bore = edge(
    'Tunnel',
    [
      [-10, 34, 0],
      [-10, 34, -200],
    ],
    { tunnel: true },
  );
  const portals = tunnelPortals([surface, bore]);
  assert.equal(portals.length, 1);
  const p = portals[0];
  assert.equal(p.y, 40);
  assert.ok(Math.abs(p.drop - 6) < 1e-6);
  assert.ok(Math.hypot(p.x + 10, p.z) < 3, 'barricade stands on the surface side of the lip');
});

test('a bore that meets the street at grade is not a mouth', () => {
  const surface = edge('Street', [
    [0, 40, 60],
    [0, 40, 0],
  ]);
  const bore = edge(
    'Tunnel',
    [
      [0, 40, 0],
      [0, 40, -200],
    ],
    { tunnel: true },
  );
  assert.deepEqual(tunnelPortals([surface, bore]), []);
});

test('one mouth is reported once even when a stub repeats its point', () => {
  const surface = edge('Street', [
    [0, 40, 60],
    [0, 40, 0],
  ]);
  const bore = edge(
    'Tunnel',
    [
      [0, 34, 0],
      [0, 34, -200],
    ],
    { tunnel: true },
  );
  const stub = edge('Street', [
    [0, 34, 0],
    [3, 32, 25],
  ]);
  assert.equal(tunnelPortals([surface, bore, stub]).length, 1);
});
