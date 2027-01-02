import assert from 'node:assert/strict';
import test from 'node:test';
import { loadProfile } from '../lib/profile.mjs';
import { breakEven, buyersBetween, costPerBuyer, evenSplit, judge, parseBudget, proves } from '../lib/ads/money.mjs';
import { splitBudget } from '../lib/ads/plan.mjs';
import { loadPlatforms } from '../lib/ads/facts.mjs';
import { app } from './ads-helpers.mjs';

const near = (a, b, by = 0.01) => assert.ok(Math.abs(a - b) < by, `${a} is not near ${b}`);

test('break-even follows lib/price.mjs, and tax-inclusive prices lose the tax first', () => {
  const profile = loadProfile(app());
  const us = breakEven(profile, 'US');
  assert.deepEqual([us.at15, us.at30, us.cents, us.cut], [254, 209, 209, 30]);
  assert.equal(breakEven({ ...profile, upkeep: { reducedFee: '2027-01-01' } }, 'US').cents, 254);
  const gb = breakEven(profile, 'GB'); // 2.99 / 1.20 = 2.49; x 0.85 = 2.1165, x 0.70 = 1.743
  assert.deepEqual([gb.at15, gb.at30], [212, 174]);
  assert.match(gb.working[0], /20% tax/);
  assert.match(gb.flags.join(), /GBP/);
  assert.match(breakEven(profile, 'SE').flags.join(), /not on file/);
});

test('no decided price, and a free app, give no break-even rather than 0', () => {
  const profile = loadProfile(app());
  assert.equal(breakEven({ ...profile, price: { ...profile.price, decidedOn: null } }, 'US').cents, null);
  assert.match(breakEven({ ...profile, price: { ...profile.price, amount: 0 } }, 'US').why, /free/);
});

test('the interval is the exact Poisson one', () => {
  near(buyersBetween(0).high, 2.996);
  assert.equal(buyersBetween(0).low, 0);
  near(buyersBetween(10).low, 5.425);
  near(buyersBetween(10).high, 16.962);
  near(buyersBetween(400).low, 367.7, 0.2);
  assert.throws(() => buyersBetween(-1));
});

test('the verdict needs proof in either direction', () => {
  assert.equal(judge(null, 5, 200), 'no-data');
  assert.equal(judge(5000, null, 200), 'no-data');
  assert.equal(judge(300, 0, 200), 'too-few');
  assert.equal(judge(1000, 0, 200), 'stop');
  assert.equal(judge(200, 9, 200), 'too-few'); // cheap so far, and still too few
  assert.equal(judge(2000, 10, 200), 'keep');
  assert.equal(judge(2000, 30, 200), 'more');
  assert.equal(judge(10000, 20, 200), 'stop');
  assert.equal(costPerBuyer(500, 0).cents, null);
});

test('what a budget proves agrees with the verdict on the results', () => {
  for (const [spend, even] of [[10000, 209], [300, 209], [50000, 254], [2100, 209]]) {
    const p = proves(spend, even);
    assert.equal(judge(spend, p.moreFrom, even), 'more');
    assert.notEqual(judge(spend, p.moreFrom - 1, even), 'more');
    if (p.stopAt !== null) assert.equal(judge(spend, p.stopAt, even), 'stop');
    assert.notEqual(judge(spend, (p.stopAt ?? -1) + 1, even), 'stop');
    assert.equal(judge(p.stopWithNone, 0, even), 'stop');
  }
  assert.equal(proves(300, 209).enough, false);
});

test('a budget is read exactly and split to the cent', () => {
  assert.deepEqual(parseBudget('300 USD total'), { cents: 30000, currency: 'USD', per: 'total' });
  assert.deepEqual(parseBudget('19.99 EUR day'), { cents: 1999, currency: 'EUR', per: 'day' });
  for (const bad of ['300', '300 USD', '1.999 USD day', '0 USD day', '-5 USD day', '$300 USD total']) assert.throws(() => parseBudget(bad));
  for (const [cents, n] of [[10000, 3], [10001, 7], [5, 3]]) assert.equal(evenSplit(cents, n).reduce((a, b) => a + b), cents);
});

test('a share under the platform minimum is a problem, and a small one says it proves nothing', () => {
  const dir = app();
  const given = { profile: loadProfile(dir), platforms: loadPlatforms(dir) };
  const usd = (cents, per = 'total') => ({ cents, currency: 'USD', per });
  const [tiktok] = splitBudget(usd(10000), ['tiktok/US/apple'], given);
  assert.match(tiktok.problem, /60\.03/); // three ad groups above $20
  const [meta] = splitBudget(usd(1500), ['meta/US/apple'], given);
  assert.equal(meta.problem, null);
  assert.equal(meta.days, 5); // $3 a day for three ad sets
  assert.match(meta.notes.join(), /too small to tell/);
  const rows = splitBudget(usd(1001, 'day'), ['meta/US/apple', 'apple-ads/US/apple'], given);
  assert.deepEqual(rows.map((r) => r.cents), [501, 500]);
  assert.equal(rows[0].spend, 501 * 14);
});
