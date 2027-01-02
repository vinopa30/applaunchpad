// What the ads brought (research area 19), from the collected numbers in lib/stats.mjs. The rule is the one
// the plan fixed before the start. A number nobody collected is "no data", never 0.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { list, saveStart } from '../learnings.mjs';
import { setRound } from '../rounds.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { isDate } from '../schema.mjs';
import { keyForProfile, readNumbers, STATS_DIR } from '../stats.mjs';
import { daysBetween, localDate, readJson } from './facts.mjs';
import { costPerBuyer, FEWEST_BUYERS, judge, LAG_DAYS, show, toCents } from './money.mjs';
import { files, inStore } from './round.mjs';

const planOf = (appDir, id) => readJson(path.join(files(appDir, id).handoff, 'plan.json'));

// Records the day the owner switched the campaigns on, which ends the round's own work.
export function recordStart(appDir, round, { on, today = localDate() }) {
  if (round.phase !== 'handoff') throw new Error(`the round is at "${round.phase}"; the campaigns are switched on after the hand-off`);
  if (!isDate(String(on)) || on > today || on < round.id.slice(0, 10)) throw new Error('--on must be the day the owner switched them on: a date from the start of the round up to today');
  planOf(appDir, round.id); // there must be a plan to judge by
  setRound(appDir, 'ads', round.id, { phase: 'done', data: { startedOn: on } });
  return { round: round.id, startedOn: on };
}

// A number belongs to an ad when one of its labels is exactly the ad's tag, whatever the collector called
// that label (campaign, ad set, ad, tag). Two sources for one thing are never added, nor two levels of one
// source (an ad set and the ads in it): the one with the most days is used.
function sum(numbers, metric, tag, currency) {
  const own = numbers.filter((n) => n.metric === metric && Object.values(n.dims).includes(tag));
  const ofMoney = currency === undefined ? own : own.filter((n) => n.dims.currency === currency);
  if (ofMoney.length === 0) return { value: null, otherCurrency: own.length > 0 };
  const bySource = Map.groupBy(ofMoney, (n) => JSON.stringify([n.source, Object.keys(n.dims).sort()]));
  const days = (rows) => new Set(rows.map((n) => n.date)).size;
  const [, rows] = [...bySource].sort((a, b) => days(b[1]) - days(a[1]) || (a[0] < b[0] ? -1 : 1))[0];
  return {
    value: Number(rows.reduce((s, n) => s + n.value, 0).toFixed(6)),
    source: rows[0].source,
    asOf: rows.map((n) => n.asOf).sort().at(-1),
    estimated: rows.some((n) => n.estimated),
    ignored: [...new Set(ofMoney.map((n) => n.source))].filter((s) => s !== rows[0].source),
  };
}

const WORDS = {
  early: 'the test is still running: nothing is concluded yet',
  'no-data': 'no data yet',
  'too-few': `too few buyers to tell (under ${FEWEST_BUYERS})`,
  stop: 'stop: even the kindest reading costs more than a sale brings',
  more: 'more budget is justified: even the harshest reading is within break-even',
  keep: 'undecided: keep the same budget or end it',
};

// The day after the start from which a market's numbers are whole. A "total" budget runs the markets one
// after another, so a later one ends later.
function wholeFrom(plan, market) {
  const at = plan.markets.findIndex((m) => m.market === market);
  const before = plan.budget.per === 'total' ? plan.markets.slice(0, at).reduce((s, m) => s + m.days, 0) : 0;
  return before + plan.markets[at].days + LAG_DAYS;
}

// Before the end only "stop with no buyer at all" counts: looking daily at the others finds something by luck.
function judged({ spend, buyers, countedBy, breakEvenCents, currency, notes, ended }) {
  const asIs = judge(spend, buyers, breakEvenCents);
  const verdict = ended || asIs === 'no-data' || asIs === 'too-few' || (asIs === 'stop' && buyers === 0) ? asIs : 'early';
  const cost = verdict === 'no-data' ? null : costPerBuyer(spend, buyers);
  return {
    spend,
    buyers,
    countedBy,
    costPerBuyer: cost,
    breakEvenCents,
    verdict,
    words: WORDS[verdict],
    shown: cost === null ? 'no data yet'
      : cost.cents === null ? `no buyer yet; at least ${show(cost.low, currency)} a buyer`
        : `${show(cost.cents, currency)} a buyer, between ${show(cost.low, currency)} and ${cost.high === null ? 'any amount' : show(cost.high, currency)}`,
    notes,
  };
}

// Adds up only when every part is known: one missing number would make the total wrong.
const addAll = (values) => (values.length === 0 || values.includes(null) ? null : values.reduce((a, b) => a + b, 0));

export function adsResults(appDir, round, profile, { today = localDate(), root = STATS_DIR } = {}) {
  const plan = planOf(appDir, round.id);
  const { currency } = plan.budget;
  const from = round.data.startedOn;
  const daysIn = daysBetween(from, today);
  const numbers = readNumbers(keyForProfile(profile, { root }), { from, to: today, root });
  const ads = plan.ads.map((ad) => {
    const market = plan.markets.find((m) => m.market === ad.market);
    const notes = [];
    const spent = sum(numbers, 'ads.spend', ad.tag, currency);
    const counted = sum(numbers, 'tagged.buyers', ad.tag);
    const claimed = sum(numbers, 'ads.buyers', ad.tag);
    // the store's own count of the tag first; the ad platform's claim only when there is none
    const buyers = counted.value !== null ? counted : claimed;
    if (spent.otherCurrency) notes.push(`there is spend in another currency than ${currency}; it is not compared`);
    if (counted.value === null && claimed.value !== null) notes.push('the buyers are the ad platform\'s own count, which may credit itself too much');
    if (counted.value !== null && claimed.value !== null && counted.value !== claimed.value) notes.push(`the ad platform itself claims ${claimed.value}`);
    if (buyers.value === null && spent.value !== null) notes.push('money was spent and no buyers are reported: the stores hide small counts, so this is not "none"');
    for (const s of [spent, buyers]) {
      if (s.estimated) notes.push(`the ${s === spent ? 'spend' : 'buyers'} are still estimated`);
      if (s.ignored?.length > 0) notes.push(`also reported by ${s.ignored.join(', ')}; not added`);
    }
    const n = buyers.value;
    if (n !== null && (!Number.isInteger(n) || n < 0)) notes.push(`the buyers add up to ${n}, which cannot be right; not used`);
    return {
      id: ad.id, idea: ad.idea, title: ad.title, market: ad.market, tag: ad.tag,
      ...judged({
        spend: spent.value === null ? null : toCents(spent.value, currency),
        buyers: n !== null && Number.isInteger(n) && n >= 0 ? n : null,
        countedBy: buyers.source ?? null,
        breakEvenCents: market.breakEvenCents,
        currency,
        notes,
        ended: daysIn >= wholeFrom(plan, ad.market),
      }),
      asOf: [spent.asOf, buyers.asOf].filter(Boolean).sort()[0] ?? null,
    };
  });
  const markets = plan.markets.map((m) => {
    const own = ads.filter((a) => a.market === m.market);
    const notes = [];
    if (own.some((a) => a.spend === null || a.buyers === null) && own.some((a) => a.verdict !== 'no-data')) notes.push('not every idea has its numbers, so the market as a whole is not added up');
    return { market: m.market, planned: m.spend, ...judged({ spend: addAll(own.map((a) => a.spend)), buyers: addAll(own.map((a) => a.buyers)), countedBy: null, breakEvenCents: m.breakEvenCents, currency, notes, ended: daysIn >= wholeFrom(plan, m.market) }) };
  });
  const notes = [];
  const last = Math.max(...plan.markets.map((m) => wholeFrom(plan, m.market)));
  if (daysIn < last) notes.push(`Day ${daysIn}; the numbers are whole from day ${last}. Before the end of its test a market or idea is judged only when it has no buyer at all.`);
  const result = { round: round.id, from, to: today, currency, ads, markets, notes };
  const at = files(appDir, round.id);
  writeJsonAtomic(at.results, result);
  writeFileSync(at.resultsText, text(result));
  const proposed = propose(appDir, result);
  if (proposed) writeJsonAtomic(at.learning, proposed);
  return { ...result, report: inStore(appDir, at.resultsText), ...(proposed ? { learning: { file: inStore(appDir, at.learning), ...proposed } } : {}) };
}

function text({ round, from, to, currency, ads, markets, notes }) {
  const money = (c) => (c === null ? 'no data yet' : show(c, currency));
  const row = (name, r) => `| ${name} | ${money(r.spend)} | ${r.buyers ?? 'no data yet'} | ${r.shown} | ${show(r.breakEvenCents, currency)} | ${r.words} |`;
  const head = (what) => [`| ${what} | Spent | Buyers | Cost | Break-even | Verdict |`, '|---|---|---|---|---|---|'];
  return [
    `# Ads results, round ${round}`, '', `${from} to ${to}. The range is a 90% interval.`, ...notes.map((n) => `\n${n}`), '',
    '## Markets', '', ...head('Market'), ...markets.map((m) => row(m.market, m)), '',
    '## Ideas', '', ...head('Ad'), ...ads.map((a) => row(`${a.title} (${a.market})`, a)), '',
    ...[...markets.map((m) => [m.market, m.notes]), ...ads.map((a) => [a.id, a.notes])].flatMap(([id, n]) => n.map((t) => `- ${id}: ${t}`)), '',
  ].join('\n');
}

// A learning to look at, never filed by itself. "pattern" is all an ad test like this can claim: the
// platforms choose who sees which idea, so it is no split test.
function propose(appDir, { round, to, currency, ads, markets }) {
  const told = [...markets, ...ads].filter((r) => ['more', 'stop', 'keep'].includes(r.verdict));
  if (told.length === 0) return null;
  const name = (r) => (r.title ? `"${r.title}" in ${r.market}` : r.market);
  const before = list(appDir, 'ads').at(-1);
  return {
    section: 'ads',
    date: to,
    seen: told.map((r) => `${name(r)}: ${r.shown}, break-even ${show(r.breakEvenCents, currency)}`).join('; '),
    numbers: { ...Object.fromEntries(told.map((r) => [r.id ?? r.market, { spendCents: r.spend, buyers: r.buyers, cents: r.costPerBuyer.cents, lowCents: r.costPerBuyer.low, highCents: r.costPerBuyer.high }])), ...(before ? { before: { learning: before.id, numbers: before.numbers } } : {}) },
    source: `ads round ${round}, collected numbers up to ${to}`,
    concluded: told.map((r) => `${name(r)}: ${r.words}`).join('; '),
    sureness: 'pattern',
    changed: '',
  };
}

// Where we started: the first ads round with any numbers, saved once.
export function startLearnings(appDir, round, profile, options = {}) {
  const r = adsResults(appDir, round, profile, options);
  const known = r.ads.filter((a) => a.verdict !== 'no-data');
  if (known.length === 0) throw new Error('there are no ad numbers yet, so there is nothing to start from');
  return saveStart(appDir, 'ads', {
    date: r.to,
    numbers: Object.fromEntries(known.map((a) => [a.id, { spendCents: a.spend, buyers: a.buyers, centsPerBuyer: a.costPerBuyer.cents, currency: r.currency }])),
    note: `first ads round, ${r.round}`,
  });
}

