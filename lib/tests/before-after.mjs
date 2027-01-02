// A change made for everyone, and the same weekdays before and after it. The weaker way: whatever else
// changed in those weeks is in the numbers too, so it is never called more than "seen before and after".
import { METRICS, addDays, keyForProfile, readNumbers } from '../stats.mjs';
import { allTests, assertFree, askStart, finish, learn, load, need, save, startApproved } from './book.mjs';
import { tInv } from './math.mjs';

// Days that follow each other are alike, which makes a plain 95% too sure of itself. 99% makes up for a part of it.
const SURE = 0.99;
const CAVEAT = 'weaker evidence: a season, a feature by the store, an update, an ad or a competitor in the same weeks would look the same';
const LEAST_PAIRS = 7;

const perDay = (key, metric, { from, to, dims, root }) => {
  const days = new Map();
  for (const n of readNumbers(key, { from, to, metric, dims, ...(root ? { root } : {}) })) days.set(n.date, (days.get(n.date) ?? 0) + n.value);
  return days;
};

// One value a day: a share when `of` is given, else the count. Days without numbers are not there.
function series(key, { hits, of }, range) {
  const top = perDay(key, hits, range);
  if (!of) return top;
  const all = perDay(key, of, range);
  return new Map([...top].filter(([d]) => all.get(d) > 0).map(([d, v]) => [d, v / all.get(d)]));
}

const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const deviation = (v, m = mean(v)) => Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));

// Each day after the change beside the same weekday before it; the day of the change is in neither.
function pairsOf(values, on, weeks) {
  const pairs = [];
  for (let i = 1; i <= weeks * 7; i += 1) {
    const day = addDays(on, i);
    const same = addDays(day, -7 * weeks);
    const before = same < on ? same : addDays(on, -7 * weeks);
    if (values.has(day) && values.has(before)) pairs.push({ day, before, a: values.get(before), b: values.get(day) });
  }
  return pairs;
}

export function compare(values, on, weeks) {
  const pairs = pairsOf(values, on, weeks);
  if (pairs.length < Math.max(LEAST_PAIRS, Math.ceil(weeks * 7 * 0.7))) return { status: 'no-data', pairs: pairs.length, say: `only ${pairs.length} of ${weeks * 7} days have numbers on both sides` };
  const gaps = pairs.map((p) => p.b - p.a);
  const difference = mean(gaps);
  const half = (tInv(1 - (1 - SURE) / 2, gaps.length - 1) * deviation(gaps, difference)) / Math.sqrt(gaps.length);
  const [low, high] = [difference - half, difference + half];
  return { status: low > 0 ? 'higher' : high < 0 ? 'lower' : 'no-difference', pairs: pairs.length, before: mean(pairs.map((p) => p.a)), after: mean(pairs.map((p) => p.b)), difference, low, high };
}

/** idea: {title, thing, from, to, why, risk, hits, of?, dims?, weeks?}; hits and of are metrics of lib/stats.mjs */
export function askBeforeAfter(appDir, profile, idea, { today, root } = {}) {
  for (const f of ['title', 'thing', 'from', 'to', 'why', 'risk']) if (typeof idea?.[f] !== 'string' || idea[f].trim() === '') throw new Error(`the idea needs "${f}"`);
  for (const m of [idea.hits, ...(idea.of ? [idea.of] : [])]) {
    if (!Object.hasOwn(METRICS, m ?? '')) throw new Error(`"${m}" is not a number that is collected`);
    if (METRICS[m].level) throw new Error(`"${m}" is a state, not a count per day`);
    if (METRICS[m].unit === 'money' && !idea.dims?.currency) throw new Error(`"${m}" needs dims.currency, so that two currencies are never added`);
  }
  const weeks = idea.weeks ?? 2;
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 8) throw new Error('weeks must be 1 to 8, on each side');
  const spec = { thing: idea.thing, from: idea.from, to: idea.to, hits: idea.hits, of: idea.of ?? null, dims: idea.dims ?? {}, weeks };
  const values = series(keyForProfile(profile, root ? { root } : {}), spec, { from: addDays(today, -7 * weeks), to: addDays(today, -1), dims: spec.dims, root });
  if (values.size < LEAST_PAIRS) throw new Error(`there are numbers for ${values.size} of the last ${weeks * 7} days: without a "before" nothing can be compared. Collect first`);
  const now = [...values.values()];
  const visible = (tInv(1 - (1 - SURE) / 2, weeks * 7 - 1) * deviation(now) * Math.SQRT2) / Math.sqrt(weeks * 7);
  const share = mean(now) > 0 ? `${Math.round((100 * visible) / mean(now))}%` : 'not known';
  const due = addDays(today, weeks * 7 + 1);
  const { round } = askStart(appDir, profile, {
    mode: 'measured', type: 'before-after', title: idea.title, things: [idea.thing], spec, planInput: null, plan: null, harm: null, today, why: idea.why, warning: `Everyone gets the change at once. This is ${CAVEAT}.`,
    facts: [
      { label: 'Now', value: idea.from }, { label: 'Becomes', value: idea.to },
      { label: 'Compared', value: `${idea.hits}${idea.of ? ` of ${idea.of}` : ''}: ${weeks} weeks before against ${weeks} weeks after, same weekdays` },
      { label: 'Can only see', value: `a change of about ${share} or more` }, { label: 'Result due', value: `${due}, if it is changed today` }, { label: 'Risk', value: idea.risk },
    ],
  });
  return { id: round.id, due, visible: mean(now) > 0 ? visible / mean(now) : null };
}

// The change has been made, on this day.
export function changed(appDir, profile, id, { on, today }) {
  const round = need(appDir, id, 'before-after', ['asked']);
  startApproved(appDir, profile, round);
  if (on > today) throw new Error(`${on} has not been yet`);
  assertFree(appDir, round.data.things, round.data.mode, id);
  save(appDir, id, { phase: 'running', data: { startedOn: on, due: addDays(on, round.data.spec.weeks * 7 + 1) } });
  return { id, due: load(appDir, id).data.due };
}

// also: what else happened in those weeks, as far as anybody knows.
export function readBeforeAfter(appDir, profile, id, { today, root, also = [] }) {
  const round = need(appDir, id, 'before-after', ['running']);
  const { spec, startedOn: on, due } = round.data;
  if (today < due) return { status: 'running', due, say: `too early: the weeks after the change are complete on ${due}` };
  const values = series(keyForProfile(profile, root ? { root } : {}), spec, { from: addDays(on, -7 * spec.weeks), to: addDays(on, 7 * spec.weeks), dims: spec.dims, root });
  const found = compare(values, on, spec.weeks);
  if (found.status === 'no-data') {
    // numbers can come in late, but not for ever: it would stand in the way of every later test of this thing
    if (today > addDays(due, 30)) finish(appDir, id, { why: `no answer: ${found.say}`, on: today });
    return { ...found, due };
  }
  // tests of our own in the same weeks are known without asking
  const end = addDays(on, 7 * spec.weeks);
  const ours = allTests(appDir).filter((t) => t.id !== id && t.data.mode !== 'rehearsal' && t.data.startedOn && t.data.startedOn <= end && (t.data.ended?.on ?? '9999') >= addDays(on, -7 * spec.weeks)).map((t) => `our own test "${t.data.title}"`);
  const others = [...also, ...ours];
  const show = (v) => (spec.of ? `${Number((v * 100).toFixed(2))}%` : Number(v.toFixed(2)).toLocaleString('en-US'));
  const verdict = { higher: 'higher after the change', lower: 'lower after the change', 'no-difference': 'no clear difference' }[found.status];
  const say = `${verdict}: ${show(found.before)} a day before, ${show(found.after)} after (the difference is between ${show(found.low)} and ${show(found.high)}). Seen before and after only; ${CAVEAT}${others.length > 0 ? `. Known in those weeks: ${others.join('; ')}` : ''}`;
  const result = { ...found, sureness: 'before-after', also: others, say };
  learn(appDir, profile, round, {
    section: /^store\./.test(spec.thing) ? 'store' : 'tests', date: today, source: `collected numbers (${spec.hits}${spec.of ? ` / ${spec.of}` : ''}), ${spec.weeks} weeks on each side of ${on}`,
    seen: round.data.title, concluded: say, sureness: 'before-after', changed: `${spec.from} became ${spec.to}`,
    numbers: { before: found.before, after: found.after, low: found.low, high: found.high, days: found.pairs },
  });
  finish(appDir, id, { why: verdict, on: today, result });
  return result;
}
