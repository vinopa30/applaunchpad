import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { addEntry, report } from '../lib/learnings.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { keyForProfile, putNumbers } from '../lib/stats.mjs';
import { setRound } from '../lib/rounds.mjs';
import { files, openRound, runningRound } from '../lib/ads/round.mjs';
import { adsResults, recordStart, startLearnings } from '../lib/ads/results.mjs';
import { app, BIN, decided, TODAY } from './ads-helpers.mjs';
import { tmpDir } from './helpers.mjs';

const LATER = '2027-01-20';
const GROW = '270101a-meta-usi-grow';
const CALM = '270101a-meta-usi-calm';

// A handed-over round with two ads, as handoff.mjs leaves it.
function running() {
  const { dir, round } = decided();
  const ad = (idea, tag) => ({ id: `${idea}.meta-us-apple`, idea, title: idea, market: 'meta/US/apple', tag, link: null });
  const { handoff } = files(dir, round.id);
  mkdirSync(handoff, { recursive: true });
  writeFileSync(path.join(handoff, 'plan.json'), JSON.stringify({
    round: round.id, budget: round.data.pick.budget, ads: [ad('grow', GROW), ad('calm', CALM)],
    markets: [{ market: 'meta/US/apple', cents: 10000, spend: 10000, days: 14, breakEvenCents: 209 }],
  }));
  setRound(dir, 'ads', round.id, { phase: 'handoff' });
  recordStart(dir, openRound(dir), { on: TODAY, today: TODAY });
  const root = tmpDir();
  const key = keyForProfile(loadProfile(dir), { root });
  const put = (date, metric, value, tag, more = {}) => putNumbers(key, date, [{ metric, value, dims: { campaign: tag, ...(metric === 'ads.spend' ? { currency: 'USD' } : {}), ...more.dims }, source: more.source ?? 'meta', asOf: `${date}T10:00:00Z`, estimated: more.estimated }], { root });
  const results = (today = LATER) => adsResults(dir, runningRound(dir), loadProfile(dir), { root, today });
  return { dir, root, put, results };
}

test('no numbers is no data, never 0, and teaches nothing', () => {
  const { dir, root, results } = running();
  const r = results();
  assert.deepEqual(r.ads.map((a) => [a.spend, a.buyers, a.verdict, a.shown]), [[null, null, 'no-data', 'no data yet'], [null, null, 'no-data', 'no data yet']]);
  assert.equal(r.learning, undefined);
  assert.match(readFileSync(files(dir, r.round).resultsText, 'utf8'), /no data yet/);
  assert.throws(() => startLearnings(dir, runningRound(dir), loadProfile(dir), { root, today: LATER }), /no ad numbers yet/);
});

test('spend with no buyers reported is not "none"', () => {
  const { put, results } = running();
  put('2027-01-03', 'ads.spend', 50, GROW);
  const [grow] = results().ads;
  assert.deepEqual([grow.spend, grow.buyers, grow.verdict], [5000, null, 'no-data']);
  assert.match(grow.notes.join(), /hide small counts/);
});

test('each idea and the market get a cost with an interval and the plan\'s verdict', () => {
  const { dir, root, put, results } = running();
  put('2027-01-03', 'ads.spend', 20, GROW);
  put('2027-01-04', 'ads.spend', 20.5, GROW);
  put('2027-01-04', 'tagged.buyers', 40, GROW, { source: 'app-store' });
  put('2027-01-04', 'ads.buyers', 55, GROW);
  put('2027-01-04', 'ads.spend', 10, CALM);
  put('2027-01-04', 'ads.buyers', 2, CALM);
  put('2026-12-30', 'ads.spend', 999, GROW); // before the start
  const r = results();
  const [grow, calm] = r.ads;
  assert.deepEqual([grow.spend, grow.buyers, grow.countedBy, grow.verdict, grow.costPerBuyer.cents], [4050, 40, 'app-store', 'more', 101]);
  assert.match(grow.notes.join(), /itself claims 55/);
  assert.equal(calm.verdict, 'too-few');
  assert.match(calm.notes.join(), /credit itself/);
  assert.deepEqual([r.markets[0].spend, r.markets[0].buyers], [5050, 42]);
  assert.equal(r.learning.sureness, 'pattern');
  const { file, ...entry } = r.learning;
  addEntry(dir, entry); // what is proposed can be filed as it is
  startLearnings(dir, runningRound(dir), loadProfile(dir), { root, today: LATER });
  assert.match(report(dir, 'ads').text, /first ads round/);
  assert.ok(results().learning.numbers.before);
});

test('two sources are not added, other money is not compared, and half a market is not a market', () => {
  const { put, results } = running();
  put('2027-01-03', 'ads.spend', 20, GROW);
  put('2027-01-03', 'ads.spend', 20, GROW, { source: 'import' });
  put('2027-01-03', 'ads.spend', 12, GROW, { dims: { currency: 'USD', ad: GROW } }); // the ad inside the ad set
  put('2027-01-03', 'tagged.buyers', 12, GROW, { source: 'app-store', estimated: true });
  put('2027-01-03', 'ads.spend', 20, CALM, { dims: { currency: 'EUR' } });
  const r = results();
  assert.equal(r.ads[0].spend, 2000);
  assert.match(r.ads[0].notes.join(), /not added/);
  assert.match(r.ads[0].notes.join(), /still estimated/);
  assert.equal(r.ads[1].spend, null);
  assert.match(r.ads[1].notes.join(), /another currency/);
  assert.equal(r.markets[0].verdict, 'no-data');
  assert.match(r.markets[0].notes.join(), /not added up/);
  const early = results('2027-01-05');
  assert.match(early.notes.join(), /whole from day 17/);
  put('2027-01-04', 'tagged.buyers', 30, GROW, { source: 'app-store' });
  assert.equal(results('2027-01-05').ads[0].verdict, 'early');
  assert.equal(results().ads[0].verdict, 'more');
  assert.equal(results('2027-01-05').learning, undefined);
});

test('before the end, only money spent with no buyer at all stops an ad', () => {
  const { put, results } = running();
  put('2027-01-03', 'ads.spend', 60, GROW);
  put('2027-01-03', 'ads.buyers', 0, GROW);
  put('2027-01-03', 'ads.spend', 60, CALM);
  put('2027-01-03', 'ads.buyers', 3, CALM);
  assert.deepEqual(results('2027-01-06').ads.map((a) => a.verdict), ['stop', 'early']);
  assert.deepEqual(results().ads.map((a) => a.verdict), ['stop', 'stop']);
});

test('the day of switching on is recorded once the hand-off exists', () => {
  const { dir, round } = decided();
  assert.throws(() => recordStart(dir, round, { on: TODAY, today: TODAY }), /after the hand-off/);
  assert.throws(() => runningRound(dir), /switched on/);
});

test('the command line: JSON on success, 1 with the reason, 2 on a wrong call', () => {
  const dir = app();
  const run = (...args) => spawnSync(process.execPath, [BIN('sl-ads'), ...args, '--dir', dir], { encoding: 'utf8' });
  const started = run('start');
  assert.equal(started.status, 0, started.stderr);
  assert.equal(JSON.parse(started.stdout).phase, 'research');
  assert.equal(JSON.parse(run('status').stdout).next.startsWith('sl-ads research'), true);
  for (const [args, why] of [[['decide', '--markets', 'meta/US/apple'], /--budget and --on/], [['handoff'], /comes later/], [['adults'], /no kit yet/], [['results'], /switched on/], [['pick'], /comes later/]]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, why);
  }
  assert.equal(run('launch').status, 2);
});
