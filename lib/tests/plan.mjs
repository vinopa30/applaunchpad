// How many players or visitors a test needs, and the day its result is due. It never makes up a number:
// without a measured or stated baseline it says what to ask for, and a stated one is marked as assumed.
import { addDays, readNumbers } from '../stats.mjs';
import { normInv } from './math.mjs';

export const DEFAULTS = Object.freeze({ maxWeeks: 6, minDays: 7, alpha: 0.05, power: 0.8 });
const MAX_DAYS = 3650;

// "16 p (1-p) / d squared", the usual rule for 80% and 5%.
export const ruleOfThumb = (p, d) => up((16 * p * (1 - p)) / d ** 2);
// a hair below a whole number is that number, whatever the last binary digit says
const up = (n) => Math.ceil(n - 1e-6);
export const percent = (v, digits = 2) => `${Number((v * 100).toFixed(digits))}%`;

// [original, variant] for two shares; ratio is how big the variant is beside the original.
export function sizeShares({ p1, p2, alpha, power, ratio = 1 }) {
  const mean = (p1 + ratio * p2) / (1 + ratio);
  const a = normInv(1 - alpha / 2) * Math.sqrt(mean * (1 - mean) * (1 + 1 / ratio));
  const b = normInv(power) * Math.sqrt(p1 * (1 - p1) + (p2 * (1 - p2)) / ratio);
  const n = (a + b) ** 2 / (p2 - p1) ** 2;
  return [up(n), up(n * ratio)];
}

export function sizeMeans({ diff, sd, alpha, power, ratio = 1 }) {
  const n = ((normInv(1 - alpha / 2) + normInv(power)) ** 2 * sd ** 2 * (1 + 1 / ratio)) / diff ** 2;
  return [up(n), up(n * ratio)];
}

const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

// {perDay, weekdays: [Sunday..Saturday], days, from, to} over the last four whole weeks, or null without data.
// Days nothing was collected for are left out. Each weekday is pulled towards the average, the more so the
// fewer times it was seen, so that one odd Saturday does not move a due date.
export function dailyRate(key, metric, { dims, source, root, today, days = 28 }) {
  const found = readNumbers(key, { from: addDays(today, -days), to: addDays(today, -1), metric, dims, source, ...(root ? { root } : {}) });
  if (found.length === 0) return null;
  const byDay = new Map();
  for (const n of found) byDay.set(n.date, (byDay.get(n.date) ?? 0) + n.value);
  const seen = Array.from({ length: 7 }, () => []);
  for (const [date, value] of byDay) seen[weekday(date)].push(value);
  const means = seen.filter((v) => v.length > 0).map((v) => v.reduce((a, b) => a + b, 0) / v.length);
  const overall = means.reduce((a, b) => a + b, 0) / means.length;
  const weekdays = seen.map((v) => (v.reduce((a, b) => a + b, 0) + 2 * overall) / (v.length + 2));
  return {
    perDay: weekdays.reduce((a, b) => a + b, 0) / 7, weekdays, days: byDay.size,
    from: found[0].date, to: found.at(-1).date, assumed: false, source: `${metric} (${[...new Set(found.map((n) => n.source))].join(', ')})`,
  };
}

// A rate somebody stated.
export const statedRate = (perWeek) => ({ perDay: perWeek / 7, weekdays: Array(7).fill(perWeek / 7), days: 0, assumed: true, source: 'stated' });

// The share of `of` that became `hits`, over the days that have both; null without data.
export function measured(key, { hits, of, dims, root, today, days = 28 }) {
  const range = { from: addDays(today, -days), to: addDays(today, -1), dims, ...(root ? { root } : {}) };
  const sums = [hits, of].map((metric) => {
    const byDay = new Map();
    for (const n of readNumbers(key, { ...range, metric })) byDay.set(n.date, (byDay.get(n.date) ?? 0) + n.value);
    return byDay;
  });
  const both = [...sums[0].keys()].filter((d) => sums[1].has(d)).sort();
  const [x, n] = sums.map((m) => both.reduce((s, d) => s + m.get(d), 0));
  if (both.length === 0 || n <= 0) return null;
  return { value: x / n, hits: x, of: n, days: both.length, from: both[0], to: both.at(-1), assumed: false, source: `${hits} / ${of}` };
}

// Days until so many have come in, from a day on; null when that never happens.
function daysFor(total, rate, start, traffic = 1) {
  let sum = 0;
  for (let d = 0; d < MAX_DAYS; d += 1) {
    sum += rate.weekdays[weekday(addDays(start, d))] * traffic;
    if (sum >= total - 1e-6) return d + 1;
  }
  return null;
}

const arrivals = (rate, start, days, traffic) => Array.from({ length: days }, (_, d) => rate.weekdays[weekday(addDays(start, d))] * traffic)
  .reduce((a, b) => a + b, 0);

function checkGroups(groups) {
  if (!Array.isArray(groups) || groups.length < 2) throw new Error('a test needs the original and at least one other group');
  if (new Set(groups.map((g) => g.name)).size !== groups.length) throw new Error('two groups have the same name');
  if (!groups.every((g) => g.share > 0)) throw new Error('every group needs a share above 0');
  if (Math.abs(groups.reduce((s, g) => s + g.share, 0) - 1) > 0.001) throw new Error('the shares of the groups must add up to 1');
}

// What the lift goes to, from {to}, {relative} or {absolute}.
function target(baseline, lift) {
  const to = lift?.to ?? (lift?.relative !== undefined ? baseline * (1 + lift.relative) : baseline + (lift?.absolute ?? NaN));
  if (!Number.isFinite(to)) throw new Error('say the smallest lift worth finding: {to}, {relative} or {absolute}');
  if (!(to > baseline)) throw new Error('the lift worth finding must be above the baseline');
  return to;
}

// How many each group needs, every comparison with the original held to its part of the 5%.
function sizes({ metric, from, to, sd, groups, alphaEach, power }) {
  const [original, ...others] = groups;
  const totals = others.map((g) => {
    const ratio = g.share / original.share;
    const [n] = metric === 'conversion'
      ? sizeShares({ p1: from, p2: to, alpha: alphaEach, power, ratio })
      : sizeMeans({ diff: to - from, sd, alpha: alphaEach, power, ratio });
    return n / original.share;
  });
  const total = Math.max(...totals);
  return groups.map((g) => ({ ...g, needed: up(total * g.share) }));
}

/**
 * metric: 'conversion' (a share) or 'revenue' (cents a player, which needs sd).
 * baseline: {value, sd?, assumed?, source}; lift: {to} | {relative} | {absolute}; rate: dailyRate() or statedRate().
 * windowDays: how long each player is given to do it after joining. traffic: the part of everyone who is in the test.
 */
export function planTest({
  metric = 'conversion', baseline, lift, rate, start, windowDays = 0, traffic = 1,
  groups = [{ name: 'original', share: 0.5 }, { name: 'variant', share: 0.5 }],
  maxWeeks = DEFAULTS.maxWeeks, minDays = DEFAULTS.minDays, alpha = DEFAULTS.alpha, power = DEFAULTS.power,
}) {
  if (!['conversion', 'revenue'].includes(metric)) throw new Error('metric must be conversion or revenue');
  if (!baseline || !Number.isFinite(baseline.value) || baseline.value <= 0) {
    throw new Error('there is no measured baseline: ask the owner for it, or collect it first (an assumed one is given as {value, assumed: true})');
  }
  if (metric === 'conversion' && baseline.value >= 1) throw new Error('the baseline is a share, such as 0.02 for 2 in 100');
  if (metric === 'revenue' && !(baseline.sd > 0)) throw new Error('revenue a player needs the spread (sd) of what players pay, in cents');
  if (!rate || !(rate.perDay >= 0)) throw new Error('how many come in a week is not known: ask the owner for it, or collect it first');
  if (!(traffic > 0 && traffic <= 1)) throw new Error('traffic is the share of people in the test, above 0 and up to 1');
  if (!Number.isInteger(windowDays) || windowDays < 0) throw new Error('windowDays must be a whole number of days');
  if (minDays < DEFAULTS.minDays) throw new Error(`a test runs for at least ${DEFAULTS.minDays} days`);
  checkGroups(groups);
  // why: see revenueGap() in read.mjs
  if (metric === 'revenue' && groups.some((g) => Math.abs(g.share - groups[0].share) > 0.001)) {
    throw new Error('a test on money needs groups of the same size: with an uneven split a few big payers make the result wrong too often');
  }

  const from = baseline.value;
  const to = target(from, lift);
  if (metric === 'conversion' && to >= 1) throw new Error('a share cannot go above 1');
  const alphaEach = alpha / (groups.length - 1);
  const spec = { metric, from, sd: baseline.sd, groups, alphaEach, power };
  const sized = sizes({ ...spec, to });
  const total = sized.reduce((s, g) => s + g.needed, 0);
  const joining = daysFor(total, rate, start, traffic);
  const days = joining === null ? null : Math.max(joining, minDays);
  const limit = maxWeeks * 7;
  // the day after the last one that counts: then every number is in
  const due = days === null ? null : addDays(start, days + windowDays);
  const ok = days !== null && days + windowDays <= limit;

  const plan = {
    metric, ok, start, due, days, lastDay: addDays(start, limit), maxWeeks, minDays, windowDays, traffic, alpha, alphaEach, power,
    baseline: { ...baseline, assumed: baseline.assumed === true }, to, rate,
    groups: sized, total, weeks: Number((total / (rate.perDay * traffic * 7)).toFixed(2)),
    assumed: [
      ...(baseline.assumed ? [`the baseline of ${metric === 'conversion' ? percent(from) : `${from} cents a player`}`] : []),
      ...(rate.assumed ? [`${Number((rate.perDay * 7).toFixed(1))} people a week`] : []),
    ],
  };
  if (!Number.isFinite(plan.weeks)) plan.weeks = null;
  if (metric === 'conversion') {
    const perGroup = ruleOfThumb(from, to - from);
    const weeks = (2 * perGroup) / (rate.perDay * traffic * 7);
    plan.rule = { perGroup, total: 2 * perGroup, weeks: Number.isFinite(weeks) ? Number(weeks.toFixed(2)) : null };
  }
  if (!ok) {
    plan.refused = due === null
      ? 'with so few people this test would never end'
      : `the result would be due on ${due}, past the limit of ${maxWeeks} weeks`;
    plan.alternatives = alternatives(spec, { to, rate, start, traffic, limit, windowDays, groups, total });
  }
  return plan;
}

// What could be done instead, each worked out.
function alternatives(spec, { to, rate, start, traffic, limit, windowDays, groups, total }) {
  const out = [];
  const { from, metric } = spec;
  const room = arrivals(rate, start, Math.max(0, limit - windowDays), traffic);
  const needs = (value) => sizes({ ...spec, to: value }).reduce((s, g) => s + g.needed, 0);
  const most = metric === 'conversion' ? Math.min(0.999, from * 20) : from * 20;
  if (needs(most) <= room) {
    let [low, high] = [to, most];
    for (let i = 0; i < 60; i += 1) {
      const mid = (low + high) / 2;
      if (needs(mid) <= room) high = mid; else low = mid;
    }
    const shown = metric === 'conversion' ? `${percent(from)} to ${percent(high)}` : `${Math.round(from)} to ${Math.ceil(high)} cents a player`;
    out.push({ what: 'bigger-change', to: high, relative: high / from - 1, say: `test a bolder change: a lift from ${shown} (${percent(high / from - 1, 0)} more) is the smallest that could be found in time` });
  }
  if (groups.length > 2) out.push({ what: 'fewer-groups', say: `test one variant instead of ${groups.length - 1}` });
  if (traffic < 1) {
    const weeks = total / (rate.perDay * 7);
    out.push({ what: 'more-traffic', weeks: Number(weeks.toFixed(2)), say: `put everyone in the test: about ${weeks.toFixed(1)} weeks` });
  }
  out.push({ what: 'before-after', say: 'make the change for everyone and compare the weeks before and after (weaker evidence: anything else that changed in those weeks counts too)' });
  return out;
}

// The due date again, from what has come in. joined: {days, groups: {name: count}}.
export function replan(plan, joined, { today }) {
  const waiting = plan.groups.map((g) => ({ left: Math.max(0, g.needed - (joined.groups[g.name] ?? 0)), share: g.share }));
  const came = Object.values(joined.groups).reduce((a, b) => a + b, 0);
  // the slowest group sets the day
  const left = Math.max(...waiting.map((w) => w.left / w.share));
  const earliest = addDays(plan.start, plan.minDays);
  const measuredRate = joined.days > 0 ? came / joined.days : 0;
  const scale = plan.rate.perDay > 0 && plan.traffic > 0 ? measuredRate / (plan.rate.perDay * plan.traffic) : 0;
  const rate = { ...plan.rate, weekdays: plan.rate.weekdays.map((v) => v * scale) };
  const days = left <= 0 ? 0 : daysFor(left, rate, today, plan.traffic);
  if (days === null) return { due: null, late: true, perDay: measuredRate };
  const full = addDays(today, days);
  const due = addDays(full > earliest ? full : earliest, plan.windowDays);
  return { due, late: due > plan.lastDay, perDay: measuredRate };
}
