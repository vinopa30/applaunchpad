import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from '../lib/stats.mjs';
import { binomial, gauss, random } from '../lib/tests/math.mjs';
import { planTest, statedRate } from '../lib/tests/plan.mjs';
import { evenSplit, harmCheck, harmRule, readResult, revenueGap, shareGap } from '../lib/tests/read.mjs';

const near = (got, want, within) => assert.ok(Math.abs(got - want) <= within, `${got} is not within ${within} of ${want}`);
const START = '2027-01-04';
const plan = planTest({ baseline: { value: 0.1, source: 'made up' }, lift: { to: 0.15 }, rate: statedRate(1400), start: START });
const spec = { plan, harm: harmRule(plan), valueCents: 300 };

// n days of two groups, 100 a day each, at two rates
function numbers(r, days, [p1, p2], players = [100, 100]) {
  return {
    through: addDays(START, days - 1),
    days: Array.from({ length: days }, (_, i) => ({
      date: addDays(START, i),
      groups: {
        original: { players: players[0], converted: binomial(r, players[0], p1) },
        variant: { players: players[1], converted: binomial(r, players[1], p2) },
      },
    })),
  };
}

test('the gap between two shares has the published interval', () => {
  // Newcombe (1998), example (a): 56/70 against 48/80 gives 0.0524 to 0.3339
  const gap = shareGap({ x: 48, n: 80 }, { x: 56, n: 70 }, 0.05);
  near(gap.difference, 0.2, 1e-9);
  near(gap.low, 0.0524, 0.0001);
  near(gap.high, 0.3339, 0.0001);
  assert.ok(gap.chance < 0.05);
});

test('the revenue interval holds the true gap about 95 times in 100 with a few very big payers', () => {
  const r = random(5);
  const group = (n, share) => ({ n, payers: Array.from({ length: binomial(r, n, share) }, () => Math.round(100 * Math.exp(1 + 1.1 * gauss(r)))) });
  const each = 100 * Math.exp(1 + 1.1 ** 2 / 2);
  let held = 0;
  let wrong = 0;
  const runs = 3000;
  for (let i = 0; i < runs; i += 1) {
    const gap = revenueGap(group(2000, 0.05), group(2000, 0.065), 0.05);
    if (gap.low <= 0.015 * each && gap.high >= 0.015 * each) held += 1;
    const none = revenueGap(group(2000, 0.05), group(2000, 0.05), 0.05);
    if (none.low > 0 || none.high < 0) wrong += 1;
  }
  assert.ok(held / runs > 0.935 && held / runs < 0.965, `held ${held / runs}`);
  assert.ok(wrong / runs < 0.06, `wrong ${wrong / runs}`);
  assert.equal(revenueGap(group(2000, 0.001), group(2000, 0.05), 0.05), null, 'too few payers to say anything');
});

test('an uneven split makes the result invalid, whatever it says', () => {
  assert.ok(evenSplit([1000, 1010], [0.5, 0.5]).ok);
  // 10,000 against 10,500 where half and half was meant: p = 0.0005
  const off = evenSplit([10000, 10500], [0.5, 0.5]);
  assert.equal(off.ok, false);
  near(off.chance, 0.00048, 0.00002);
  const result = readResult(spec, numbers(random(1), 10, [0.1, 0.2], [100, 130]));
  assert.equal(result.status, 'invalid');
  assert.match(result.say, /split/);
  assert.equal(result.winner, undefined);
});

test('no winner before the planned size and seven days, however good it looks', () => {
  const early = readResult(spec, numbers(random(1), 5, [0.1, 0.3]));
  assert.equal(early.status, 'running');
  assert.match(early.say, /not.*yet|too early/i);
  // plenty of players, but four days only
  const many = readResult(spec, numbers(random(1), 4, [0.1, 0.3], [5000, 5000]));
  assert.equal(many.status, 'running');
  const result = readResult(spec, numbers(random(1), 9, [0.1, 0.2]));
  assert.equal(result.status, 'winner');
  assert.equal(result.winner, 'variant');
});

test('days after the planned size change nothing: the result is read once', () => {
  const short = numbers(random(3), 8, [0.1, 0.16]);
  const long = structuredClone(short);
  for (let i = 8; i < 20; i += 1) long.days.push({ date: addDays(START, i), groups: { original: { players: 100, converted: 30 }, variant: { players: 100, converted: 0 } } });
  long.through = addDays(START, 19);
  assert.deepEqual(readResult(spec, long).variants, readResult(spec, short).variants);
});

test('only players who had their days to buy are counted', () => {
  const waiting = { ...spec, plan: { ...plan, windowDays: 5 } };
  const data = numbers(random(1), 9, [0.1, 0.2]);
  assert.equal(readResult(waiting, data).status, 'running');
  assert.equal(readResult(waiting, { ...data, through: addDays(START, 13) }).status, 'winner');
});

test('no difference says what size was ruled out, and a winner what it is worth a month', () => {
  const same = readResult(spec, numbers(() => 0.5, 8, [0.1, 0.1]));
  // the same count in both groups every day
  assert.equal(same.status, 'no-difference');
  assert.match(same.say, /Ruled out/);
  const won = readResult(spec, numbers(random(1), 9, [0.1, 0.2]));
  const [v] = won.variants;
  const month = (200 * 365) / 12;
  near(v.worth.cents, v.difference * month * 300, 1);
  near(v.worth.low, v.low * month * 300, 1);
  assert.ok(v.worth.low > 0 && v.worth.high > v.worth.cents);
  // no value known: conversions only, and no money made up
  assert.equal(readResult({ ...spec, valueCents: null }, numbers(random(1), 9, [0.1, 0.2])).variants[0].worth.cents, null);
});

test('at the time limit without the planned size there is no winner', () => {
  const data = numbers(random(1), 42, [0.1, 0.3], [10, 10]);
  const result = readResult(spec, data);
  assert.equal(result.status, 'inconclusive');
  assert.match(result.say, /fewer/);
});

test('missing numbers are not zeros, and impossible ones are refused', () => {
  assert.equal(readResult(spec, { through: START, days: [] }).status, 'no-data');
  const bad = numbers(random(1), 9, [0.1, 0.1]);
  bad.days[0].groups.variant.converted = 101;
  assert.throws(() => readResult(spec, bad), /more.*than/);
  delete bad.days[1].groups.variant;
  bad.days[0].groups.variant.converted = 1;
  assert.throws(() => readResult(spec, bad), /variant/);
});

test('no more than 1 test in 20 finds a winner or a loser that is not there', () => {
  const r = random(21);
  let found = 0;
  for (let i = 0; i < 2000; i += 1) if (readResult(spec, numbers(r, 7, [0.1, 0.1])).status !== 'no-difference') found += 1;
  assert.ok(found / 2000 < 0.06, `${found / 2000}`);
});

test('harm: a harmless test is stopped at most as often as stated, a harmful one soon', () => {
  const r = random(4);
  assert.equal(spec.harm.looks, 42);
  const stopDay = (rates, players) => {
    const all = numbers(r, 42, rates, [players, players]);
    for (let d = 1; d <= 42; d += 1) {
      const seen = { through: addDays(START, d - 1), days: all.days.slice(0, d) };
      if (harmCheck(spec, seen).stop) return d;
    }
    return null;
  };
  const runs = 2000;
  let falseStops = 0;
  for (let i = 0; i < runs; i += 1) if (stopDay([0.05, 0.05], 60) !== null) falseStops += 1;
  // stated: 2.5%. 2,000 runs can be off by 0.7 points
  assert.ok(falseStops / runs < 0.032, `${falseStops / runs}`);
  assert.ok(falseStops > 0, 'the line can be crossed at all');
  const days = Array.from({ length: 200 }, () => stopDay([0.1, 0.05], 100));
  assert.ok(days.filter((d) => d !== null).length > 195);
  assert.ok(days.sort((a, b) => (a ?? 99) - (b ?? 99))[100] <= 14);
});

test('harm in money: big payers do not stop a harmless test more often than stated', () => {
  const r = random(9);
  const money = { plan: { ...plan, metric: 'revenue' }, harm: harmRule({ ...plan, metric: 'revenue' }) };
  let stops = 0;
  const runs = 600;
  for (let i = 0; i < runs; i += 1) {
    const payers = { original: [], variant: [] };
    const days = [];
    for (let d = 0; d < 42; d += 1) {
      const groups = {};
      for (const g of ['original', 'variant']) {
        const converted = binomial(r, 100, 0.05);
        groups[g] = { players: 100, converted };
        for (let k = 0; k < converted; k += 1) payers[g].push({ joined: addDays(START, d), cents: Math.round(100 * Math.exp(1 + 1.1 * gauss(r))) });
      }
      days.push({ date: addDays(START, d), groups });
      if (harmCheck(money, { through: addDays(START, d), days, payers }).stop) {
        stops += 1;
        break;
      }
    }
  }
  assert.ok(stops / runs < 0.04, `${stops / runs}`);
});
