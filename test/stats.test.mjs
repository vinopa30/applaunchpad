import assert from 'node:assert/strict';
import test from 'node:test';
import { createRound, latestRound, listRounds, loadRound, setRound } from '../lib/rounds.mjs';
import { addDays, appKey, keyForProfile, latest, putNumbers, readNumbers, total, writeApps } from '../lib/stats.mjs';
import { tmpDir } from './helpers.mjs';

const asOf = '2026-05-03T08:00:00Z';
const n = (metric, value, dims = {}, more = {}) => ({ metric, value, dims, source: 'test', asOf, ...more });

test('a corrected number replaces the old one; different dims are kept apart', () => {
  const root = tmpDir();
  putNumbers('a', '2026-05-01', [n('sales.units', 3, { store: 'apple' }), n('sales.units', 2, { store: 'play' })], { root });
  putNumbers('a', '2026-05-01', [n('sales.units', 4, { store: 'apple' })], { root });
  assert.equal(total('a', 'sales.units', { root }).value, 6);
  assert.equal(total('a', 'sales.units', { root, dims: { store: 'apple' } }).value, 4);
});

test('totals add days, keep currencies apart, and say nothing rather than 0', () => {
  const root = tmpDir();
  putNumbers('a', '2026-05-01', [n('sales.proceeds', 0.1, { currency: 'USD' }), n('sales.proceeds', 5, { currency: 'EUR' })], { root });
  putNumbers('a', '2026-05-02', [n('sales.proceeds', 0.2, { currency: 'USD' }, { estimated: true })], { root });
  const t = total('a', 'sales.proceeds', { root, dims: { currency: 'USD' } });
  assert.deepEqual([t.value, t.days, t.from, t.to, t.estimated], [0.3, 2, '2026-05-01', '2026-05-02', true]);
  assert.throws(() => total('a', 'sales.proceeds', { root }), /name the currency/);
  assert.equal(total('a', 'page.views', { root }), null);
  assert.deepEqual(readNumbers('nobody', { root }), []);
});

test('a state on a day is never added up', () => {
  const root = tmpDir();
  putNumbers('a', '2026-05-01', [n('rating.average', 4.5)], { root });
  putNumbers('a', '2026-05-02', [n('rating.average', 4.4)], { root });
  assert.throws(() => total('a', 'rating.average', { root }), /latest/);
  assert.equal(latest('a', 'rating.average', { root }).value, 4.4);
});

test('bad numbers, names and dates are refused', () => {
  const root = tmpDir();
  for (const bad of [n('made.up', 1), n('sales.units', NaN), n('sales.units', null), n('sales.proceeds', 1), { ...n('sales.units', 1), source: '' }, { ...n('sales.units', 1), asOf: 'x' }]) {
    assert.throws(() => putNumbers('a', '2026-05-01', [bad], { root }));
  }
  assert.throws(() => putNumbers('../a', '2026-05-01', [], { root }), /not an app key/);
  assert.throws(() => putNumbers('a', '2026-02-30', [], { root }), /not a date/);
});

test('an app key comes from the store id when the app is known, else from its name', () => {
  const root = tmpDir();
  const profile = { name: 'Some App: Two!', ids: { bundleId: 'x.y', packageName: 'z' } };
  assert.equal(keyForProfile(profile, { root }), 'some-app-two');
  writeApps([{ key: 'known', name: 'K', apple: { bundleId: 'x.y' } }], { root });
  assert.equal(keyForProfile(profile, { root }), 'known');
  assert.throws(() => appKey('!!!'), /no folder name/);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('rounds: new letters, resumed until the last phase', () => {
  const dir = tmpDir();
  const phases = ['research', 'kit', 'done'];
  const a = createRound(dir, 'ads', { phases, today: '2026-05-01' });
  const b = createRound(dir, 'ads', { phases, today: '2026-05-01' });
  assert.deepEqual([a.id, b.id], ['2026-05-01-a', '2026-05-01-b']);
  setRound(dir, 'ads', b.id, { phase: 'done', data: { x: 1 } });
  assert.equal(loadRound(dir, 'ads', b.id).data.x, 1);
  assert.equal(latestRound(dir, 'ads').id, a.id);
  assert.throws(() => setRound(dir, 'ads', a.id, { phase: 'nope' }), /unknown phase/);
  assert.throws(() => createRound(dir, 'store', { phases }), /unknown part/);
  assert.deepEqual(listRounds(dir, 'site'), []);
});
