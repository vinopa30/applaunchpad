// The daily run on recorded answers, written from the services' own format descriptions.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readApps, readNumbers, total, writeApps } from '../lib/stats.mjs';
import { addFound } from '../lib/stats/apps.mjs';
import { fiscalMonth, salesNumbers } from '../lib/stats/collect-appstore.mjs';
import { appleAdsToken } from '../lib/stats/collect-appleads.mjs';
import { collect, findApps } from '../lib/stats/collect.mjs';
import { loadConfig } from '../lib/stats/config.mjs';
import { readReviews } from '../lib/stats/reviews.mjs';
import { health, locked, readState, wantedDays } from '../lib/stats/state.mjs';
import { tmpDir } from './helpers.mjs';

const FIXTURES = fileURLToPath(new URL('./fixtures/stats/', import.meta.url));
const answers = () => JSON.parse(readFileSync(path.join(FIXTURES, 'answers.json'), 'utf8'));
const registry = path.join(tmpDir(), 'none.json');
const today = '2026-12-10';
const now = new Date('2026-12-10T18:00:00Z');
const never = () => { throw new Error('the network was used'); };

function folder(config) {
  const root = tmpDir();
  if (config) writeFileSync(path.join(root, 'config.json'), JSON.stringify(config));
  else copyFileSync(path.join(FIXTURES, 'config.json'), path.join(root, 'config.json'));
  return root;
}
const run = (root, more = {}) => collect(root, { today, now, registry, recorded: answers(), fetchImpl: never, ...more });
const sum = (root, key, metric, dims = {}, more = {}) => total(key, metric, { root, dims, ...more })?.value ?? null;

const root = folder();
const first = await run(root);

test('every step worked, and the apps of both stores are one list', () => {
  assert.deepEqual(first.steps.filter((s) => !s.ok), []);
  const apps = readApps({ root });
  assert.deepEqual(apps.map((a) => [a.key, a.apple?.id ?? null, a.play?.packageName ?? null]), [
    ['paid-one', '1001', 'com.example.paid'], ['free-two', '1002', 'com.example.freedroid'], ['com-example-only', null, 'com.example.only'],
  ]);
  assert.deepEqual(first.merges.map((m) => m.why), ['both stores use the id com.example.paid', 'both stores call it "Free Two"']);
});

test('App Store: sales, free copies, refunds and in-app apart; re-downloads and updates are no sales', () => {
  const apple = { store: 'apple' };
  const on = { from: '2026-12-08', to: '2026-12-08' };
  assert.equal(sum(root, 'paid-one', 'sales.units', apple, on), 4);
  assert.equal(sum(root, 'paid-one', 'sales.downloads', apple, on), 1);
  assert.equal(sum(root, 'paid-one', 'sales.refunds', apple, on), 1);
  assert.equal(sum(root, 'paid-one', 'sales.proceeds', { ...apple, currency: 'USD' }, on), 5.08);
  assert.equal(sum(root, 'paid-one', 'sales.proceeds', { ...apple, currency: 'EUR' }, on), 2.14);
  assert.equal(sum(root, 'free-two', 'sales.downloads', apple), 10);
  assert.equal(sum(root, 'free-two', 'iap.proceeds', { ...apple, currency: 'USD' }), 1.68);
  assert.equal(sum(root, 'free-two', 'sales.units', apple), null);
});

test('a day without sales was read; a day not ready is not, and is asked for again', () => {
  const step = readState(root).steps['appstore/sales'];
  assert.ok(step.covered.includes('2026-12-07'));
  assert.ok(!step.covered.includes('2026-12-09'));
  assert.match(step.notes.join(), /no report yet for .*2026-12-09/);
  assert.ok(wantedDays(step, { today, back: 365, again: 5 }).includes('2026-12-09'));
  // what the store will never give again is not asked for every day
  assert.ok(!wantedDays(step, { today, back: 365, again: 5 }).includes('2026-06-01'));
});

test('a closed month is no longer an estimate; an open one is', () => {
  const usd = { store: 'apple', currency: 'USD' };
  assert.equal(total('paid-one', 'sales.proceeds', { root, dims: usd, to: '2026-10-31' }).estimated, false);
  assert.equal(total('paid-one', 'sales.proceeds', { root, dims: usd, from: '2026-12-01' }).estimated, true);
  assert.equal(sum(root, 'paid-one', 'payout.final', usd), 2.54);
  assert.match(readState(root).steps['appstore/months'].notes.join(), /1 rows .* no app is known for/);
  assert.deepEqual([fiscalMonth('2026-10'), fiscalMonth('2026-12'), fiscalMonth('2026-09')], ['2027-01', '2027-03', '2026-12']);
});

test('page views: the later file replaces the earlier one for the same day', () => {
  assert.equal(sum(root, 'paid-one', 'page.views', { store: 'apple' }, { from: '2026-12-07' }), 40);
  assert.equal(sum(root, 'paid-one', 'page.views', { store: 'apple' }), 90);
  assert.equal(sum(root, 'paid-one', 'page.buyers', { store: 'apple' }), 4);
  assert.match(readState(root).steps['appstore/pages'].notes.join(), /Free Two/);
});

test('ratings and reviews: none is not 0, and no reviewer is named', () => {
  assert.equal(readNumbers('paid-one', { root, metric: 'rating.average', dims: { store: 'apple' } })[0].value, 4.5);
  assert.deepEqual(readNumbers('free-two', { root, metric: 'rating.average' }), []);
  assert.deepEqual(readReviews(root, 'paid-one').map((r) => [r.store, r.stars, r.text]), [['apple', 5, '<b>Lovely</b>'], ['play', 4, 'Nice, "really"']]);
  assert.doesNotMatch(readFileSync(path.join(root, 'paid-one', 'reviews.json'), 'utf8'), /somebody/);
});

test('Google Play: the earnings replace the estimate, and a later file adds to an earlier day', () => {
  const play = { store: 'play' };
  const nov = { to: '2026-11-30' };
  assert.equal(sum(root, 'paid-one', 'sales.units', play, nov), 1);
  assert.equal(sum(root, 'paid-one', 'sales.refunds', play, nov), 1);
  // November is closed: 2.90 - 0.43, tax left out; its EUR estimate is gone, the refund in December's open file is there
  assert.deepEqual(readNumbers('paid-one', { root, metric: 'sales.proceeds', dims: play, ...nov }).map((n) => [n.value, n.dims.currency, n.estimated]), [[2.47, 'USD', false], [-2.125, 'EUR', true]]);
  assert.equal(sum(root, 'paid-one', 'sales.proceeds', { ...play, currency: 'USD' }, { from: '2026-12-01' }), 5.083);
  assert.equal(sum(root, 'free-two', 'iap.proceeds', { ...play, currency: 'USD' }), 850);
});

test('Google Play: installs are downloads for a free app only; a day with none stays 0', () => {
  assert.equal(sum(root, 'free-two', 'sales.downloads', { store: 'play' }), 7);
  assert.equal(sum(root, 'paid-one', 'sales.downloads', { store: 'play' }), null);
  assert.deepEqual(['page.views', 'page.buyers', 'tagged.views', 'tagged.buyers', 'crash.count'].map((m) => sum(root, 'paid-one', m, { store: 'play' })), [40, 3, 12, 1, 2]);
  assert.equal(readNumbers('paid-one', { root, metric: 'crash.rate' })[0].value, 0.0042);
});

test('ads: first-time downloads are the buyers; what no app is known for is kept apart', () => {
  assert.equal(sum(root, 'paid-one', 'ads.spend', { platform: 'appleads', currency: 'USD' }), 4);
  assert.equal(sum(root, 'paid-one', 'ads.buyers', { platform: 'appleads' }), 2);
  assert.equal(sum(root, 'unmatched-ads', 'ads.spend', { currency: 'USD' }), 1.5);
  assert.equal(sum(root, 'paid-one', 'ads.spend', { platform: 'meta', currency: 'USD' }), 5);
  assert.equal(sum(root, 'paid-one', 'ads.clicks', { platform: 'meta' }), 22);
  assert.equal(sum(root, 'paid-one', 'ads.buyers', { platform: 'meta' }), null);
});

test('a second run changes no number', async () => {
  const all = () => ['paid-one', 'free-two', 'com-example-only', 'unmatched-ads'].map((k) => readNumbers(k, { root }));
  const before = all();
  await run(root);
  assert.deepEqual(all(), before);
});

test('one source that fails does not stop the others, and its old numbers stay', async () => {
  const dir = folder();
  await run(dir);
  const broken = answers().map((a) => (/salesReports|graph\.facebook/.test(a.url) ? { ...a, status: 500, body: null } : a));
  const result = await run(dir, { recorded: broken });
  assert.deepEqual(result.steps.filter((s) => !s.ok).map((s) => s.step), ['appstore/sales', 'meta/account-1']);
  assert.equal(sum(dir, 'paid-one', 'sales.units', { store: 'apple' }), 6);
  assert.match(readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').trim().split('\n')[1], /"ok":false/);
});

test('a corrected report takes away what it no longer says', async () => {
  const dir = folder();
  await run(dir);
  const fixed = answers();
  const day = fixed.find((a) => a.url.endsWith('2026-12-08'));
  day.body.$gzip = day.body.$gzip.split('\n').filter((l) => !/\tDE\t/.test(l)).join('\n');
  await run(dir, { recorded: fixed });
  assert.equal(sum(dir, 'paid-one', 'sales.proceeds', { store: 'apple', currency: 'EUR' }), null);
});

test('without the switch nothing is read, and a key that cannot be read is one failed source', async () => {
  const off = folder({ sources: { appstore: { key: 'k', vendor: '1' } } });
  assert.deepEqual((await run(off)).steps, []);
  const dir = folder();
  const result = await collect(dir, { today, now, registry, fetchImpl: never, securityBin: path.join(dir, 'no-such-program') });
  assert.deepEqual(result.steps.map((s) => [s.step, s.ok]), ['appstore', 'play', 'appleads', 'meta'].map((s) => [`${s}/key`, false]));
});

test('the settings are checked, and a key pasted in the place of its name is refused without showing it', () => {
  assert.throws(() => loadConfig(folder({ sources: { appstore: { on: true, key: 'k' } } })), /appstore\.vendor must be/);
  assert.throws(() => loadConfig(folder({ sources: { shop: { on: true } } })), /unknown source "shop"/);
  assert.throws(() => loadConfig(folder({ sources: { play: { key: '{"private_key":"SECRET"}' } } })), (e) => /holds a key/.test(e.message) && !/SECRET/.test(e.message));
});

test('an unknown product type is told, and a report of another day or shape is refused', () => {
  const text = answers().find((a) => a.url.endsWith('2026-12-08')).body.$gzip;
  const apps = { keyOf: () => 'a', bySku: () => 'a' };
  const read = (t, date = '2026-12-08') => salesNumbers(t, { date, apps, asOf: now.toISOString() });
  assert.match(read(text.replace('\tIA1\t', '\tZZ9\t')).notes.join(), /"ZZ9" is not known/);
  assert.throws(() => read(text, '2026-12-07'), /has a row for 12\/08\/2026/);
  assert.throws(() => read(text.replace('Developer Proceeds', 'Something')), /no column "Developer Proceeds"/);
});

test('only one run at a time; a lock left by a dead one is taken over', async () => {
  const dir = tmpDir();
  await locked(dir, () => assert.rejects(locked(dir, () => {}), /another run/));
  assert.ok(!existsSync(path.join(dir, 'collect.lock')));
  writeFileSync(path.join(dir, 'collect.lock'), '999999999');
  assert.equal(await locked(dir, () => 'ran'), 'ran');
});

test('silent for three days is stale', () => {
  const step = (lastOk, covered = []) => ({ firstTry: '2026-12-01T00:00:00Z', lastOk, covered });
  assert.equal(health(step('2026-12-09T00:00:00Z'), today).state, 'ok');
  assert.equal(health(step('2026-12-07T00:00:00Z'), today).state, 'stale');
  assert.equal(health(step(undefined), today).state, 'stale');
  assert.equal(health(step('2026-12-10T00:00:00Z', ['2026-12-04']), today).state, 'stale');
});

test('apps.json corrected by hand: two apps kept apart, and the numbers go along', async () => {
  const dir = folder();
  await run(dir);
  const apps = readApps({ root: dir });
  const both = apps.find((a) => a.key === 'free-two');
  writeApps([...apps.filter((a) => a !== both), { key: both.key, name: both.name, apple: both.apple, separate: true }, { key: 'free-droid', name: both.name, play: both.play, separate: true }], { root: dir });
  const result = await findApps(dir, { today, now, registry, recorded: answers() });
  assert.deepEqual(result.moved, [{ id: 'play:com.example.freedroid', from: 'free-two', to: 'free-droid' }]);
  assert.equal(readApps({ root: dir }).length, 4);
  assert.equal(sum(dir, 'free-droid', 'sales.downloads'), 7);
  assert.equal(sum(dir, 'free-two', 'sales.downloads'), 10);
});

test('two apps of one name are not guessed together, and a known app is never dropped', () => {
  const apps = [{ key: 'old', name: 'Gone', apple: { id: '1' } }];
  addFound(apps, 'apple', [{ id: '2', bundleId: 'a.a', name: 'Twin' }, { id: '3', bundleId: 'a.b', name: 'Twin' }]);
  assert.deepEqual(addFound(apps, 'play', [{ packageName: 'p.p', name: 'Twin' }]), []);
  assert.deepEqual(apps.map((a) => a.key), ['old', 'twin', 'twin-2', 'twin-3']);
});

test('the Apple Ads sign-in never shows its key', async () => {
  const key = JSON.stringify({ client_id: 'c', team_id: 't', key_id: 'k', private_key: 'PRIVATE-STUFF' });
  await assert.rejects(appleAdsToken(key, { fetchImpl: never }), (e) => /cannot sign/.test(e.message) && !/PRIVATE/.test(e.message));
});

test('profiles: an app with a folder is listed before any store knows it', async () => {
  const dir = folder({ sources: {} });
  const app = tmpDir();
  mkdirSync(path.join(app, 'store'));
  const profile = JSON.parse(readFileSync(new URL('../sample/template/store/profile.phone.json', import.meta.url), 'utf8'));
  writeFileSync(path.join(app, 'store', 'profile.json'), JSON.stringify({ ...profile, sample: false, name: 'My App' }));
  const list = path.join(dir, 'projects.json');
  writeFileSync(list, JSON.stringify({ apps: [{ name: 'My App', dir: app }, { name: 'Lost', dir: path.join(dir, 'nowhere') }] }));
  const result = await findApps(dir, { today, now, registry: list, recorded: [] });
  assert.deepEqual(result.apps.map((a) => [a.key, a.dir]), [['my-app', app]]);
  assert.match(result.problems.join(), /Lost: no profile/);
});

test('a key without the Finance role is told, and is not a failure', async () => {
  const dir = folder();
  const result = await run(dir, { recorded: answers().map((a) => (/financeReports/.test(a.url) ? { ...a, status: 403, body: null } : a)) });
  const step = result.steps.find((s) => s.step === 'appstore/months');
  assert.equal(step.ok, true);
  assert.match(step.notes.join(), /no Finance role/);
});

test('ad campaigns that were counted but not given stop the day from being written', async () => {
  const dir = folder();
  const short = answers().map((a) => (/api\.ads\.apple/.test(a.url) ? { ...a, body: { result: {}, pagination: { totalCount: 2 } } } : a));
  const result = await run(dir, { recorded: short });
  assert.match(result.steps.find((s) => s.step === 'appleads/account-1').error, /fewer campaigns/);
  assert.equal(sum(dir, 'paid-one', 'ads.spend', { platform: 'appleads', currency: 'USD' }), null);
});
