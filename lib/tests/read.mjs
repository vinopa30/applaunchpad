// What a test's numbers say, and whether a test does harm.
//
// The result is read once: at the first day when every group has its planned size and the test has run its
// least number of days. Later days are left out, so looking every day cannot turn luck into a winner.
//
// numbers: {through, days: [{date, groups: {<name>: {players, converted}}}], payers?: {<name>: [{joined, cents}]}}
//   date      the day these players joined; converted counts those of them who did it within the time given
//   through   the last whole day that is in the numbers
//   payers    what each paying player paid in that time; needed for revenue
import { addDays } from '../stats.mjs';
import { chiTail, harmLine, normCdf, normInv } from './math.mjs';
import { percent } from './plan.mjs';

export const SPLIT_LIMIT = 0.001; // the usual limit: a fair split looks this uneven once in 1,000 tests
export const HARM_RATE = 0.025;
const LEAST_EVENTS = 20; // below this the normal curve says too much about counts
const LEAST_PAYERS = 30;
const MONTH = 365 / 12;

// Wilson's interval for one share.
function wilson({ x, n }, z) {
  const p = x / n;
  const mid = (x + (z * z) / 2) / (n + z * z);
  const half = (z * Math.sqrt(n * p * (1 - p) + (z * z) / 4)) / (n + z * z);
  return [mid - half, mid + half];
}

// z of the difference with both groups taken as one, as if there were no difference.
function shareZ(a, b) {
  const p = (a.x + b.x) / (a.n + b.n);
  const se = Math.sqrt(p * (1 - p) * (1 / a.n + 1 / b.n));
  return se === 0 ? 0 : (b.x / b.n - a.x / a.n) / se;
}

// b against a: {difference, low, high, chance}. Newcombe's interval (his method 10), which holds for small
// shares too. chance: how often a gap this big shows up when there is none.
export function shareGap(a, b, alpha) {
  const z = normInv(1 - alpha / 2);
  const [pa, pb] = [a.x / a.n, b.x / b.n];
  const [la, ua] = wilson(a, z);
  const [lb, ub] = wilson(b, z);
  const difference = pb - pa;
  return {
    difference,
    low: difference - Math.hypot(pb - lb, ua - pa),
    high: difference + Math.hypot(ub - pb, pa - la),
    chance: 2 * (1 - normCdf(Math.abs(shareZ(a, b)))),
  };
}

// Mean and its squared error for a group of n players of whom some paid; the rest count as the 0 they paid.
function spreadOf({ n, payers }) {
  const mean = payers.reduce((a, b) => a + b, 0) / n;
  return { mean, error: Math.max(0, payers.reduce((a, b) => a + b * b, 0) / n - mean * mean) / (n - 1) };
}

// Revenue a player, in cents. A few players pay most of it, which makes each group's own average lopsided.
// Between two groups of the same size that cancels out, and the plain interval holds the true gap 95 times in
// 100 (test/tests-read.test.mjs simulates it). Two other ways were tried: redrawing the players (bootstrap-t)
// held it 91 times in 100, and the plain interval with a 9 to 1 split called a harmless variant worse in 8 of
// 100. So planTest() allows a money test only with groups of one size. null: too few payers.
export function revenueGap(a, b, alpha) {
  if (Math.min(a.payers.length, b.payers.length) < LEAST_PAYERS) return null;
  const [sa, sb] = [spreadOf(a), spreadOf(b)];
  const difference = sb.mean - sa.mean;
  const se = Math.sqrt(sa.error + sb.error);
  const half = normInv(1 - alpha / 2) * se;
  return { difference, low: difference - half, high: difference + half, chance: 2 * (1 - normCdf(Math.abs(difference) / se)) };
}

// Were the players really split as planned? If not, something loses players of one group, and no number of
// the test can be trusted.
export function evenSplit(counts, shares) {
  const total = counts.reduce((a, b) => a + b, 0);
  const x = counts.reduce((sum, n, i) => sum + (n - total * shares[i]) ** 2 / (total * shares[i]), 0);
  const chance = chiTail(x, counts.length - 1);
  return { ok: chance >= SPLIT_LIMIT, chance };
}

// The rule that stops a harmful test, fixed before it starts.
// The choice: one constant line for every look (Pocock's shape). A line that starts far out and comes in
// (O'Brien-Fleming) saves strength for the end, but it lets a bad change run for weeks. Here early stopping
// is what the rule is for, and the final reading does not use it, so the constant line costs nothing.
export function harmRule(plan, { rate = HARM_RATE } = {}) {
  const looks = plan.maxWeeks * 7;
  const each = rate / (plan.groups.length - 1);
  return {
    looks, rate, line: harmLine(looks, each), on: plan.metric,
    say: `looked at once a day, at most ${looks} times. Stopped when a variant is ${harmLine(looks, each)} standard errors or more below the original. A test that does no harm is stopped by this in at most ${percent(rate, 1)} of cases.`,
  };
}

function check(plan, numbers) {
  const names = plan.groups.map((g) => g.name);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(numbers?.through ?? '') || !Array.isArray(numbers.days)) throw new Error('the numbers must be {through, days: [{date, groups}]}');
  if (new Set(numbers.days.map((d) => d.date)).size !== numbers.days.length) throw new Error('a day is in the numbers twice');
  for (const day of numbers.days) {
    for (const name of names) {
      const g = day.groups?.[name];
      if (!g || ![g.players, g.converted].every((v) => Number.isInteger(v) && v >= 0)) throw new Error(`${day.date}: players and converted are missing for "${name}"`);
      if (g.converted > g.players) throw new Error(`${day.date}: more of "${name}" converted than joined`);
    }
    const other = Object.keys(day.groups).find((k) => !names.includes(k));
    if (other) throw new Error(`${day.date}: "${other}" is not a group of this test`);
  }
}

const rowsOf = (plan, numbers) => numbers.days.filter((d) => d.date >= plan.start && d.date <= numbers.through)
  .sort((a, b) => (a.date < b.date ? -1 : 1));

const add = (plan, rows) => Object.fromEntries(plan.groups.map(({ name }) => [name, {
  n: rows.reduce((s, d) => s + d.groups[name].players, 0),
  x: rows.reduce((s, d) => s + d.groups[name].converted, 0),
}]));

const paid = (numbers, name, dates) => (numbers.payers?.[name] ?? []).filter((p) => dates.has(p.joined)).map((p) => p.cents);

// {stop, variant?, z, line}. Every player counts here, also those who joined yesterday: both groups had the
// same time, and waiting would only prolong the harm.
export function harmCheck({ plan, harm }, numbers) {
  check(plan, numbers);
  const rows = rowsOf(plan, numbers);
  const sums = add(plan, rows);
  const dates = new Set(rows.map((d) => d.date));
  const [original, ...others] = plan.groups.map((g) => g.name);
  const looked = [];
  for (const name of others) {
    const [a, b] = [sums[original], sums[name]];
    if (a.n < 2 || b.n < 2) continue;
    if (harm.on === 'revenue') {
      if (!numbers.payers) throw new Error('revenue needs what each payer paid (payers)');
      const [pa, pb] = [original, name].map((g) => paid(numbers, g, dates));
      if (pa.length < LEAST_PAYERS) continue;
      const [sa, sb] = [spreadOf({ n: a.n, payers: pa }), spreadOf({ n: b.n, payers: pb })];
      looked.push({ name, z: (sb.mean - sa.mean) / Math.sqrt(sa.error + sb.error) });
    } else if (a.x + b.x >= LEAST_EVENTS) looked.push({ name, z: shareZ(a, b) });
  }
  const worst = looked.sort((a, b) => a.z - b.z)[0];
  if (!worst) return { stop: false, z: null, line: harm.line, say: 'too few so far to see harm' };
  const stop = worst.z <= -harm.line;
  return {
    stop, variant: worst.name, z: Number(worst.z.toFixed(3)), line: harm.line,
    say: stop ? `"${worst.name}" is clearly doing harm (${Math.abs(worst.z).toFixed(2)} standard errors below the original, the line was ${harm.line})` : 'no clear harm',
  };
}

const cents = (v) => `${(v / 100).toFixed(2)}`;

function gapWords(metric, v) {
  const f = metric === 'conversion' ? (x) => `${Number((x * 100).toFixed(2))} points` : (x) => `${cents(x)} a player`;
  return `${f(v.difference)} (between ${f(v.low)} and ${f(v.high)})`;
}

// spec: {plan, valueCents?, currency?}. valueCents: what one conversion brings in, after the store's cut.
export function readResult({ plan, valueCents = null, currency = null }, numbers) {
  check(plan, numbers);
  const rows = rowsOf(plan, numbers);
  if (rows.length === 0) return { status: 'no-data', say: 'no numbers from this test yet' };
  const ripe = rows.filter((d) => addDays(d.date, plan.windowDays) <= numbers.through);
  const enough = (part) => {
    const sums = add(plan, part);
    return plan.groups.every((g) => sums[g.name].n >= g.needed);
  };
  // the first day that completes both the size and the least number of days
  const end = ripe.findIndex((d, i) => d.date >= addDays(plan.start, plan.minDays - 1) && enough(ripe.slice(0, i + 1)));
  const over = numbers.through >= addDays(plan.lastDay, -1);
  const used = end >= 0 ? ripe.slice(0, end + 1) : ripe;
  const sums = add(plan, used);
  const counts = plan.groups.map((g) => ({ name: g.name, players: sums[g.name].n, converted: sums[g.name].x, needed: g.needed }));
  const base = { through: used.at(-1)?.date ?? null, days: used.length, counts };
  if (end < 0 && !over) {
    const least = Math.min(...counts.map((c) => c.players / c.needed));
    return { ...base, status: 'running', progress: Math.min(1, least), say: `too early: ${percent(Math.min(1, least), 0)} of the planned players are in. No result is given yet, whichever way it looks` };
  }
  if (counts.some((c) => c.players < 2)) return { ...base, status: 'inconclusive', variants: [], say: 'the time is over with next to no players in a group: nothing can be said' };

  const split = evenSplit(counts.map((c) => c.players), plan.groups.map((g) => g.share));
  if (!split.ok) {
    return { ...base, status: 'invalid', split, say: `the players were not split as planned (${counts.map((c) => `${c.name} ${c.players}`).join(', ')}). Something loses or adds players in one group, so this result cannot be used. Find the cause and run it again` };
  }

  const dates = new Set(used.map((d) => d.date));
  const [original, ...others] = plan.groups.map((g) => g.name);
  if (plan.metric === 'revenue' && !numbers.payers) throw new Error('revenue needs what each payer paid (payers)');
  const variants = [];
  for (const name of others) {
    const gap = plan.metric === 'conversion'
      ? shareGap(sums[original], sums[name], plan.alphaEach)
      : revenueGap({ n: sums[original].n, payers: paid(numbers, original, dates) }, { n: sums[name].n, payers: paid(numbers, name, dates) }, plan.alphaEach);
    if (!gap) return { ...base, status: 'inconclusive', split, variants: [], say: `fewer than ${LEAST_PAYERS} players paid in a group: too few to compare money` };
    // both ways of asking must agree before anything is called real
    const real = gap.chance < plan.alphaEach && (gap.low > 0 || gap.high < 0);
    const month = plan.rate.perDay * MONTH;
    const each = plan.metric === 'revenue' ? 1 : valueCents;
    const money = (v) => (each === null ? null : Math.round(v * month * each));
    variants.push({
      name, ...gap, verdict: !real ? 'no-difference' : gap.difference > 0 ? 'better' : 'worse',
      worth: { cents: money(gap.difference), low: money(gap.low), high: money(gap.high), currency, more: plan.metric === 'conversion' ? Math.round(gap.difference * month) : null },
    });
  }
  const sure = `${Number(((1 - plan.alphaEach) * 100).toFixed(2))}%`;
  const range = variants.map((v) => `"${v.name}": ${gapWords(plan.metric, v)}`).join('; ');
  if (end < 0) return { ...base, status: 'inconclusive', split, variants, say: `the time is over with fewer players than planned. No winner is named. What was seen, at ${sure}: ${range}` };
  const better = variants.filter((v) => v.verdict === 'better').sort((a, b) => b.difference - a.difference);
  if (better.length > 0) {
    const [v] = better;
    return { ...base, status: 'winner', winner: v.name, split, variants, say: `"${v.name}" is better by ${gapWords(plan.metric, v)} at ${sure}. With no real difference a gap this big shows up in ${v.chance < 0.0001 ? 'fewer than 1 in 10,000' : percent(v.chance, 2)} of tests` };
  }
  if (variants.every((v) => v.verdict === 'worse')) return { ...base, status: 'worse', split, variants, say: `the original is better. ${range}` };
  return {
    ...base, status: 'no-difference', split, variants,
    say: `no difference found. Ruled out at ${sure}: ${variants.map((v) => {
      const f = plan.metric === 'conversion' ? (x) => `${Number((Math.abs(x) * 100).toFixed(2))} points` : (x) => `${cents(Math.abs(x))} a player`;
      return v.verdict === 'worse' ? `"${v.name}" being better at all (it is worse)` : `"${v.name}" being better by more than ${f(Math.max(0, v.high))} or worse by more than ${f(Math.min(0, v.low))}`;
    }).join('; ')}`,
  };
}
