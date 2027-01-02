import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadProfile } from '../lib/profile.mjs';
import { entries } from '../lib/specs.mjs';
import { putNumbers, writeApps } from '../lib/stats.mjs';
import { net, show, toCents } from '../lib/upkeep/cash.mjs';
import { FEES, feesReport } from '../lib/upkeep/fees.mjs';
import { costInMonth, writeMonth } from '../lib/upkeep/money.mjs';
import { recordEnrolled, recordLists } from '../lib/upkeep/settings.mjs';
import { makeApp } from './fixtures/upkeep/app.mjs';
import { tmpDir } from './helpers.mjs';

const TODAY = '2027-02-20';
const KEY = 'sample-app';
const BIN = fileURLToPath(new URL('../bin/sl-upkeep.mjs', import.meta.url));
const n = (metric, value, dims = {}, more = {}) => ({ metric, value, dims, source: 'test', asOf: '2027-02-10T00:00:00Z', ...more });
const usd = (store) => ({ store, currency: 'USD' });
const sum = (list) => list.reduce((a, b) => a + b, 0);
const MONTHS = Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, '0')}`);
const costs = [
  { what: 'Apple membership', cents: 9900, currency: 'USD', per: 'year', split: { 'sample-app': 1, other: 2 } },
  { what: 'Scheduler', cents: 2901, currency: 'USD', per: 'month' },
  { what: 'Domain', cents: 1099, currency: 'EUR', per: 'year' },
];

test('amounts are exact and every currency keeps its own decimals', () => {
  assert.equal(toCents(2.54, 'USD'), 254);
  assert.equal(toCents(1.005 * 100, 'USD'), 10050);
  assert.equal(toCents(500, 'JPY'), 500);
  assert.deepEqual([show(-5, 'USD'), show(254, 'EUR'), show(500, 'JPY')], ['-$0.05', 'EUR 2.54', 'JPY 500']);
  assert.deepEqual([net(299, 15), net(299, 30), net(299, 25)], [254, 209, 224]);
});

test('a yearly cost adds up over its twelve months, and a shared one over its apps', () => {
  for (const cents of [9900, 1, 11, 100003]) {
    const cost = { cents, currency: 'USD', per: 'year' };
    assert.equal(sum(MONTHS.map((m) => costInMonth(cost, 'a', m))), cents);
    const split = { ...cost, split: { a: 1, b: 3, c: 3 } };
    assert.equal(sum(['a', 'b', 'c'].flatMap((k) => MONTHS.map((m) => costInMonth(split, k, m)))), cents);
    const monthly = { ...split, per: 'month' };
    assert.equal(sum(['a', 'b', 'c'].map((k) => costInMonth(monthly, k, '2027-05'))), cents);
  }
  assert.equal(costInMonth({ ...costs[0] }, 'stranger', '2027-05'), null);
  assert.equal(costInMonth({ ...costs[1], from: '2027-03' }, 'a', '2027-02'), null);
  assert.equal(costInMonth({ ...costs[1], from: '2027-03', to: '2027-04' }, 'a', '2027-04'), 2901);
});

test('a month with one store missing is not closed: no profit, and never a 0', () => {
  const root = tmpDir();
  const { dir, profile } = makeApp({ upkeep: { fixedCosts: costs } });
  putNumbers(KEY, '2027-01-05', [n('sales.proceeds', 25.4, usd('apple')), { ...n('sales.proceeds', 5.08, usd('play')), estimated: true }], { root });
  putNumbers(KEY, '2027-01-31', [n('payout.final', 24.13, usd('apple'))], { root });
  const report = writeMonth(dir, profile, { month: '2027-01', today: TODAY, root });
  const [app] = report.apps;
  assert.equal(report.closed, false);
  assert.deepEqual(app.open, ['Google Play: not closed yet']);
  assert.ok(app.profit.every((p) => p.total === null));
  const play = app.compared.find((c) => c.store === 'play');
  assert.deepEqual([play.estimated, play.final, play.difference], [508, null, null]);
  const text = readFileSync(report.markdown, 'utf8');
  assert.match(text, /Google Play \| USD \| \$5\.08 \| not closed yet/);
  assert.match(text, /\*\*Profit\*\* \| \*\*not closed yet\*\*/);
  assert.match(text, /Not tax advice\./);

  // the payout comes in: the same folder is finished, and a later look gets a folder of its own
  putNumbers(KEY, '2027-01-31', [n('payout.final', 5.08, usd('play'))], { root });
  const closed = writeMonth(dir, profile, { month: '2027-01', today: TODAY, root });
  assert.deepEqual([closed.round, closed.closed], [report.round, true]);
  assert.notEqual(writeMonth(dir, profile, { month: '2027-01', today: TODAY, root }).round, report.round);
});

test('every total is the sum of its rows, currencies are never mixed, and a difference is explained', () => {
  const root = tmpDir();
  const { dir, profile } = makeApp({ upkeep: { fixedCosts: costs } });
  for (let d = 1; d <= 9; d += 1) putNumbers(KEY, `2027-01-0${d}`, [n('sales.proceeds', 0.1 * d, usd('apple')), n('iap.proceeds', 0.105, usd('apple')), n('sales.proceeds', 3.33, { store: 'play', currency: 'EUR' })], { root });
  putNumbers(KEY, '2027-01-09', [n('sales.refunds', 2, { store: 'apple' }), n('ads.spend', 1.23, { platform: 'apple-ads', currency: 'USD' }), n('ads.spend', 4, { platform: 'meta', currency: 'EUR' })], { root });
  putNumbers(KEY, '2027-01-31', [n('payout.final', 5, usd('apple')), n('payout.final', 29.97, { store: 'play', currency: 'EUR' })], { root });
  const { apps: [app], markdown, totals } = writeMonth(dir, profile, { month: '2027-01', today: TODAY, root });
  assert.equal(app.closed, true);
  for (const p of app.profit) assert.equal(p.total, sum(p.rows.map((r) => r.cents)));
  for (const t of totals) assert.equal(t.total, sum(t.rows.map((r) => r.cents)));
  const [eur, dollars] = app.profit;
  assert.deepEqual(eur.rows.map((r) => r.cents), [2997, -400, -91]);
  assert.deepEqual(dollars.rows.map((r) => r.cents), [500, -123, -275, -2901]);
  assert.equal(dollars.total, -2799);
  const apple = app.compared.find((c) => c.store === 'apple');
  assert.deepEqual([apple.estimated, apple.final, apple.difference], [545, 500, -45]); // 4.50 + 0.945
  assert.match(apple.why.join(' '), /9 of 31 days.*2 refunds.*fiscal months.*not known/);
  assert.deepEqual(app.compared.find((c) => c.store === 'play').why, []);
  // the printed page adds up too
  const printed = [...readFileSync(markdown, 'utf8').matchAll(/^\| [^|]+ \| \*{0,2}(-?)\$([\d.]+)\*{0,2} \|$/gm)].map((m) => (m[1] ? -1 : 1) * Math.round(Number(m[2]) * 100));
  assert.equal(sum(printed.slice(0, -1)), printed.at(-1));
});

test('the months as the stores close them: Apple\'s April can end in May, Google replaces its estimates', () => {
  const root = tmpDir();
  const { dir, profile } = makeApp();
  const month = (m) => writeMonth(dir, profile, { month: m, today: '2027-07-20', root, noPayout: [] }).apps[0];
  putNumbers(KEY, '2027-05-01', [n('payout.final', 40, usd('apple'))], { root });
  putNumbers(KEY, '2027-05-29', [n('payout.final', 7, usd('apple'))], { root });
  for (const m of ['2027-04', '2027-05']) putNumbers(KEY, `${m}-12`, [n('sales.proceeds', 3, usd('play'))], { root });
  assert.deepEqual(['2027-04', '2027-05'].map((m) => month(m).profit[0].total), [4300, 1000]);
  // one day still estimated, and Google's month is open
  putNumbers(KEY, '2027-05-13', [{ ...n('sales.proceeds', 3, usd('play')), estimated: true }], { root });
  assert.deepEqual(month('2027-05').open, ['Google Play: not closed yet']);
});

test('what nobody collected is said, and holds the result back where it must', () => {
  const root = tmpDir();
  const withAds = makeApp({ ads: { markets: ['US'] }, upkeep: { fixedCosts: [] } });
  const pay = [n('payout.final', 5, usd('apple')), n('payout.final', 5, usd('play'))];
  putNumbers(KEY, '2027-01-31', pay, { root });
  const held = writeMonth(withAds.dir, withAds.profile, { month: '2027-01', today: TODAY, root }).apps[0];
  assert.deepEqual([held.closed, held.open, held.profit[0].total], [false, ['ad spend: not collected'], null]);
  const plain = makeApp();
  const app = writeMonth(plain.dir, plain.profile, { month: '2027-01', today: TODAY, root }).apps[0];
  assert.equal(app.profit[0].total, 1000);
  assert.match(app.notes.join(' '), /before fixed costs/);

  // an estimated payout closes nothing, nor does one in a month that is still running
  putNumbers(KEY, '2027-02-10', pay.map((p) => ({ ...p })), { root });
  assert.match(writeMonth(plain.dir, plain.profile, { month: '2027-02', today: TODAY, root }).apps[0].open[0], /not over/);
  const other = tmpDir();
  putNumbers(KEY, '2027-01-31', pay.map((p) => ({ ...p, estimated: true })), { root: other });
  assert.equal(writeMonth(plain.dir, plain.profile, { month: '2027-01', today: TODAY, root: other }).closed, false);
  assert.throws(() => writeMonth(plain.dir, plain.profile, { month: '2027-03', today: TODAY, root }), /not begun/);
  assert.throws(() => writeMonth(plain.dir, plain.profile, { month: '2027-13', today: TODAY, root }), /not a month/);
});

test('a store that paid nothing closes only on the owner\'s word, and not against a payout', () => {
  const root = tmpDir();
  const { dir, profile } = makeApp({ upkeep: { fixedCosts: [] } });
  putNumbers(KEY, '2027-01-31', [n('payout.final', 5, usd('apple'))], { root });
  const report = writeMonth(dir, profile, { month: '2027-01', today: TODAY, root, noPayout: ['play'] });
  assert.deepEqual([report.closed, report.apps[0].profit[0].total], [true, 500]);
  assert.throws(() => writeMonth(dir, profile, { month: '2027-01', today: TODAY, root, noPayout: ['apple', 'play'] }), /has a payout/);
});

test('all apps together: each from its own folder, and the ones left out are named', () => {
  const root = tmpDir();
  const a = makeApp({ upkeep: { fixedCosts: [costs[0]] } });
  const b = makeApp({ name: 'Other', ids: { bundleId: 'com.example.other', packageName: 'com.example.other' }, upkeep: { fixedCosts: [costs[0]] } });
  writeApps([{ key: KEY, name: 'Sample App', play: { packageName: 'com.example.sampleapp' } }, { key: 'other', name: 'Other', dir: b.dir }, { key: 'third', name: 'Third' }], { root });
  for (const key of [KEY, 'other']) putNumbers(key, '2027-01-31', [n('payout.final', 10, usd('apple')), n('payout.final', 2, usd('play'))], { root });
  const report = writeMonth(a.dir, a.profile, { month: '2027-01', today: TODAY, root, all: true });
  assert.deepEqual(report.totals[0].rows.map((r) => r.cents), [1200 - 275, 1200 - 550]);
  assert.equal(report.totals[0].total, 2400 - 825);
  assert.equal(report.skipped.length, 1);
});

test('fees: the worked example per store, from the dated facts', () => {
  const root = tmpDir();
  const { dir, profile } = makeApp();
  profile.price = { ...profile.price, amount: 2.99 };
  const report = feesReport(profile, { today: '2027-01-02', root });
  const [apple, play] = report.stores;
  assert.deepEqual(apple.perSale[0].notEnrolled.map((x) => x.text), ['$2.99: $2.54 at 15% - $2.09 at 30% = $0.45 a sale']);
  assert.deepEqual(play.perSale[0].notEnrolled.map((x) => x.difference), [30, 45, 45]);
  assert.equal(apple.enrolled, null);
  assert.match(apple.says, /Ask the owner/);
  assert.equal(apple.worth.low, null);
  assert.match(apple.worth.text, /No sales numbers/);
  assert.equal(apple.threshold.usdCents, null, 'no numbers is not $0 used');
  assert.equal(report.warning, undefined);
  assert.match(feesReport(profile, { today: '2027-06-01', root }).warning, /Read them again/);
  // the two places that hold the cut agree
  for (const store of ['apple', 'play']) assert.equal(FEES[store].reducedPercent, entries('store-cut').find((e) => e.store === store).reducedPercent);
  recordEnrolled(dir, { store: 'apple', answer: 'no', on: '2027-01-01' });
  assert.match(feesReport(loadProfile(dir), { today: '2027-01-02', root }).stores[0].says, /^NOT enrolled/);
});

test('fees: what it is worth comes from real sales, and the limit from this year only', () => {
  const root = tmpDir();
  const { profile } = makeApp();
  profile.price = { ...profile.price, amount: 2.99, products: [{ id: 'gems', name: 'Gems', amount: 0.99 }] };
  putNumbers(KEY, '2026-12-30', [n('sales.units', 100, { store: 'apple' }), n('sales.units', 10, { store: 'play' }), n('sales.proceeds', 999, usd('apple'))], { root });
  putNumbers(KEY, '2027-01-02', [n('iap.units', 10, { store: 'apple', product: 'gems' }), n('iap.units', 4, { store: 'apple', product: 'gone' }), n('sales.proceeds', 50.8, usd('apple')), n('sales.proceeds', 7, { store: 'apple', currency: 'EUR' })], { root });
  const [apple, play] = feesReport(profile, { today: '2027-01-03', root }).stores;
  assert.equal(apple.worth.low, 100 * 45 + 10 * (84 - 69));
  assert.match(apple.worth.text, /4 in-app purchases could not be matched/);
  assert.deepEqual([play.worth.low, play.worth.high], [300, 450]);
  assert.equal(apple.threshold.usdCents, 5080);
  assert.deepEqual(apple.threshold.notCounted, ['EUR']);
  const free = { ...profile, price: { ...profile.price, amount: 0, products: [] } };
  assert.match(feesReport(free, { today: '2027-01-03', root }).stores[0].worth.text, /free/);
});

test('the command: lists are checked before they are kept', () => {
  const { dir } = makeApp();
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args, '--dir', dir], { encoding: 'utf8' });
  const file = path.join(dir, 'lists.json');
  const give = (value) => { writeFileSync(file, JSON.stringify(value)); return run('lists', '--from', file, '--on', '2027-01-01'); };
  assert.equal(give({ fixedCosts: costs, domains: ['example.com'] }).status, 0);
  assert.equal(loadProfile(dir).upkeep.fixedCosts.length, 3);
  for (const [value, why] of [
    [{ fixedCosts: [{ ...costs[1], cents: 29.01 }] }, /whole number/],
    [{ fixedCosts: [costs[1], costs[1]] }, /twice/],
    [{ fixedCosts: [{ ...costs[0], split: {} }] }, /"split"/],
    [{ domains: ['https://example.com/x'] }, /not a domain name/],
    [{ renewals: 'x' }, /"renewals" is not one/],
  ]) {
    const ran = give(value);
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, why);
  }
  assert.equal(loadProfile(dir).upkeep.fixedCosts.length, 3);
  assert.throws(() => recordLists(dir, { lists: { domains: [] } }), /--on/);
  assert.equal(run('money').status, 2);
  assert.equal(run('enrolled', 'apple', 'maybe', '--on', '2027-01-01').status, 1);
  assert.equal(run('play-signing', 'yes', '--on', '2027-01-01').status, 0);
  for (const args of [['fees'], ['keys'], ['money', '--month', '2026-12']]) {
    const ran = run(...args);
    assert.equal(ran.status, 0, ran.stderr);
  }
});
