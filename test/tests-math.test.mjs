// Each formula is checked against a second source: a published table, or a simulation with a fixed seed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { binomial, chiTail, harmLine, normCdf, normInv, random, tCdf, tInv } from '../lib/tests/math.mjs';

const near = (got, want, within) => assert.ok(Math.abs(got - want) <= within, `${got} is not within ${within} of ${want}`);

test('the normal curve matches its published table', () => {
  for (const [z, p] of [[0, 0.5], [1, 0.841345], [1.96, 0.975002], [2.576, 0.995002], [-3, 0.00135]]) near(normCdf(z), p, 1e-5);
  for (const [p, z] of [[0.975, 1.959964], [0.8, 0.841621], [0.995, 2.575829], [0.0001, -3.719016]]) near(normInv(p), z, 1e-5);
});

test('the t and chi-square tables match', () => {
  for (const [df, t] of [[1, 12.706], [6, 2.447], [13, 2.160], [30, 2.042]]) near(tInv(0.975, df), t, 0.001);
  near(tCdf(-2.16, 13), 0.025, 0.0001);
  // 5% points of the chi-square distribution with 1, 2, 3 and 4 degrees of freedom
  for (const [df, x] of [[1, 3.841], [2, 5.991], [3, 7.815], [4, 9.488]]) near(chiTail(x, df), 0.05, 0.0001);
  near(chiTail(10.828, 1), 0.001, 0.00001);
});

test('the harm line matches the published constant boundaries for repeated looks', () => {
  // Pocock's constants for a two-sided 5% (Jennison and Turnbull, Group Sequential Methods, table 2.1):
  // crossing both sides is so rare that one side at 2.5% has the same constant to two decimals
  for (const [looks, c] of [[1, 1.960], [2, 2.178], [5, 2.413], [10, 2.555]]) near(harmLine(looks, 0.025), c, 0.006);
});

test('the random numbers repeat with their seed, and the binomial has the right middle and spread', () => {
  assert.equal(random(7)(), random(7)());
  assert.notEqual(random(7)(), random(8)());
  const r = random(1);
  for (const [n, p] of [[30, 0.1], [400, 0.02], [5000, 0.3]]) {
    const xs = Array.from({ length: 4000 }, () => binomial(r, n, p));
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length;
    near(mean / (n * p), 1, 0.03);
    near(variance / (n * p * (1 - p)), 1, 0.1);
  }
});
