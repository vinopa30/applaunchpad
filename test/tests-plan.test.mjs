import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, putNumbers } from '../lib/stats.mjs';
import { binomial, gauss, normInv, random } from '../lib/tests/math.mjs';
import { dailyRate, measured, planTest, replan, ruleOfThumb, sizeMeans, sizeShares } from '../lib/tests/plan.mjs';
import { tmpDir } from './helpers.mjs';

const near = (got, want, within) => assert.ok(Math.abs(got - want) <= within, `${got} is not within ${within} of ${want}`);
const weekly = (n) => ({ perDay: n / 7, weekdays: Array(7).fill(n / 7), days: 28, assumed: false, source: 'test' });
const example = { metric: 'conversion', baseline: { value: 0.02, source: 'made up' }, lift: { to: 0.025 }, rate: weekly(400), start: '2027-01-04' };

test('the worked example: 12,544 a group, 25,088 in all, 62.72 weeks, with the exact formula beside it', () => {
  const p = planTest(example);
  assert.equal(p.rule.perGroup, 12544);
  assert.equal(p.rule.total, 25088);
  assert.equal(p.rule.weeks, 62.72);
  // 13,809 is the published value for 2% against 2.5% at 80% and 5% (Fleiss, without continuity correction)
  assert.deepEqual(p.groups.map((g) => g.needed), [13809, 13809]);
  assert.equal(p.total, 27618);
});

test('due later than the limit is refused, and the alternatives are worked out', () => {
  const p = planTest(example);
  assert.equal(p.ok, false);
  assert.match(p.refused, /6 weeks/);
  const [bigger, everyone] = p.alternatives;
  assert.equal(bigger.what, 'bigger-change');
  // the lift it names really fits, and one a little smaller does not
  const again = (to) => planTest({ ...example, lift: { to } });
  assert.equal(again(bigger.to).ok, true);
  assert.equal(again(0.02 + (bigger.to - 0.02) * 0.95).ok, false);
  assert.equal(everyone.what, 'before-after');
  assert.match(everyone.say, /weaker/);
});

test('the sizes give the promised power, by simulation', () => {
  const r = random(11);
  const z = normInv(0.975);
  const [n1, n2] = sizeShares({ p1: 0.1, p2: 0.14, alpha: 0.05, power: 0.8, ratio: 0.5 });
  assert.ok(Math.abs(n2 - n1 / 2) <= 1);
  let found = 0;
  for (let i = 0; i < 4000; i += 1) {
    const [a, b] = [binomial(r, n1, 0.1), binomial(r, n2, 0.14)];
    const p = (a + b) / (n1 + n2);
    if (Math.abs(b / n2 - a / n1) / Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2)) > z) found += 1;
  }
  near(found / 4000, 0.8, 0.02);

  // the textbook case: half a standard deviation needs 63 a group with the normal formula
  const [m1] = sizeMeans({ diff: 0.5, sd: 1, alpha: 0.05, power: 0.8 });
  assert.equal(m1, 63);
  found = 0;
  for (let i = 0; i < 4000; i += 1) {
    const mean = (shift) => shift + gauss(r) / Math.sqrt(m1);
    if (Math.abs(mean(0.5) - mean(0)) / Math.sqrt(2 / m1) > z) found += 1;
  }
  near(found / 4000, 0.8, 0.02);
});

test('more groups and an uneven split need more players', () => {
  const two = planTest(example);
  const three = planTest({ ...example, groups: [{ name: 'original', share: 1 / 3 }, { name: 'b', share: 1 / 3 }, { name: 'c', share: 1 / 3 }] });
  assert.ok(three.groups[0].needed > two.groups[0].needed, 'each comparison is held to half of the 5%');
  assert.equal(three.alphaEach, 0.025);
  const uneven = planTest({ ...example, groups: [{ name: 'original', share: 0.9 }, { name: 'b', share: 0.1 }] });
  assert.ok(uneven.total > two.total * 2);
  assert.throws(() => planTest({ ...example, groups: [{ name: 'original', share: 0.9 }, { name: 'b', share: 0.2 }] }), /add up/);
});

test('no measured baseline or traffic is asked for, and an assumed one says so', () => {
  assert.throws(() => planTest({ ...example, baseline: null }), /baseline.*ask/i);
  assert.throws(() => planTest({ ...example, rate: null }), /how many/i);
  const p = planTest({ ...example, baseline: { value: 0.02, assumed: true } });
  assert.deepEqual(p.assumed, ['the baseline of 2%']);
});

test('never due before seven days, and the time to buy is added after the last player joins', () => {
  const quick = { ...example, rate: weekly(700000) };
  assert.equal(planTest(quick).due, '2027-01-11');
  assert.equal(planTest({ ...quick, windowDays: 3 }).due, '2027-01-14');
});

test('the daily rate keeps the weekday pattern, smoothed, and a missing day is not a zero', () => {
  const root = tmpDir();
  // weekends are three times a weekday; one day was not collected
  for (let i = 0; i < 28; i += 1) {
    const date = addDays('2026-12-07', i); // a Monday
    if (i !== 9) putNumbers('app', date, [{ metric: 'sales.units', value: i % 7 > 4 ? 300 : 100, source: 'test', asOf: '2027-01-04' }], { root });
  }
  const rate = dailyRate('app', 'sales.units', { root, today: '2027-01-04' });
  assert.equal(rate.days, 27);
  const [sunday, monday] = rate.weekdays;
  assert.ok(sunday > monday * 1.5 && sunday < 300 && monday > 100, `smoothed: ${sunday} ${monday}`);
  near(rate.weekdays.reduce((a, b) => a + b) / 7, rate.perDay, 1e-9);
  near(rate.perDay, 1100 / 7, 3);
  assert.equal(dailyRate('app', 'page.views', { root, today: '2027-01-04' }), null);
  assert.equal(measured('app', { hits: 'page.buyers', of: 'page.views', root, today: '2027-01-04' }), null);
});

test('a running test is given a new due date from what really came in', () => {
  const plan = planTest({ ...example, lift: { to: 0.04 }, rate: weekly(2000) });
  assert.equal(plan.ok, true);
  const joined = { days: 10, groups: { original: 300, variant: 300 } }; // 60 a day, where 286 were expected
  const late = replan(plan, joined, { today: '2027-01-14' });
  assert.ok(late.due > plan.due);
  const needed = Math.max(...plan.groups.map((g) => g.needed)) - 300;
  near((Date.parse(late.due) - Date.parse('2027-01-14')) / 86400000, needed / 30, 2);
  assert.equal(replan(plan, { days: 10, groups: { original: 0, variant: 0 } }, { today: '2027-01-14' }).due, null);
});

test('the rule of thumb is the design\'s formula', () => {
  assert.equal(ruleOfThumb(0.02, 0.005), 12544);
});

test('a test on money needs the spread, and groups of one size', () => {
  const money = { ...example, metric: 'revenue', baseline: { value: 20, sd: 150, source: 'made up' }, lift: { relative: 0.5 }, rate: weekly(4000) };
  const p = planTest(money);
  // 2 x (1.959964 + 0.841621)^2 x 150^2 / 10^2 = 3,531.99
  assert.equal(p.groups[0].needed, 3532);
  assert.throws(() => planTest({ ...money, baseline: { value: 20, source: 'made up' } }), /spread/);
  assert.throws(() => planTest({ ...money, groups: [{ name: 'original', share: 0.9 }, { name: 'b', share: 0.1 }] }), /same size/);
});
