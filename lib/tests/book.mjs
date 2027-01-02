// What every kind of test shares: its round on disk, the question to the owner, the rule of one test at a
// time on a thing, the daily look at its numbers, and how it ends.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { approvedAsk, canonical, putAsk, removeAsk, sha256 } from '../desk.mjs';
import { addEntry, list as learnings } from '../learnings.mjs';
import { assertLive, modeFor } from '../live-gate.mjs';
import { createRound, listRounds, loadRound, roundDir, setRound } from '../rounds.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { addDays } from '../stats.mjs';
import { percent, replan } from './plan.mjs';
import { harmCheck, readResult } from './read.mjs';

const PART = 'tests';
// asked: waits for the owner. sending: begun, not in front of anybody yet. running. done.
export const PHASES = Object.freeze(['asked', 'sending', 'running', 'done']);

export const load = (appDir, id) => loadRound(appDir, PART, id);
export const save = (appDir, id, change) => setRound(appDir, PART, id, change);
export const fileIn = (appDir, id, name) => path.join(roundDir(appDir, PART, id), name);
export const allTests = (appDir) => listRounds(appDir, PART).map((id) => load(appDir, id));
export const openTests = (appDir) => allTests(appDir).filter((t) => t.phase !== 'done');

export function need(appDir, id, type, phases) {
  const round = load(appDir, id);
  if (round.data.type !== type) throw new Error(`${id} is a ${round.data.type} test, not a ${type} one`);
  if (phases && !phases.includes(round.phase)) throw new Error(`${id} is "${round.phase}"${round.data.ended ? ` (${round.data.ended.why})` : ''}; this needs ${phases.join(' or ')}`);
  return round;
}

// One test at a time on any one thing. `things` are names such as "store.apple" or "setting.pack.coins".
// A rehearsal touches nobody, so it only stands in the way of other rehearsals.
export function assertFree(appDir, things, mode, self) {
  const other = openTests(appDir).find((t) => t.id !== self && t.phase !== 'asked' && (t.data.mode === 'rehearsal') === (mode === 'rehearsal') && t.data.things.some((x) => things.includes(x)));
  if (other) throw new Error(`"${other.data.title}" (${other.id}) is still going on for the same thing; one test at a time, so end that one first`);
}

// What the owner's OK covers. Anything in it that changes afterwards makes the OK worthless.
const COVERED = ['type', 'mode', 'title', 'things', 'spec', 'planInput', 'plan', 'harm', 'valueCents', 'currency'];
const printOf = (data) => sha256(canonical(Object.fromEntries(COVERED.map((k) => [k, data[k] ?? null]))));

export const startAskId = (id) => `tests.start.${id}`;

const THIS_IS = {
  live: 'the real thing: players or visitors will see it',
  rehearsal: 'a rehearsal: nothing is sent and nobody sees it',
  measured: 'a change for everyone. This only measures it: you, or the part it belongs to, makes the change itself',
};

// Makes the round and puts its question on the desk.
export function askStart(appDir, profile, { type, title, things, spec, planInput, plan, harm, valueCents = null, currency = null, facts, media = [], warning, why, today, mode = modeFor(profile, 'tests') }) {
  const data = { type, mode, title, things, spec, planInput, plan, harm, valueCents, currency };
  // planned again, after a "change" or a long wait: the older question would only be in the way
  for (const old of openTests(appDir).filter((t) => t.phase === 'asked' && t.data.type === type && t.data.title === title && canonical(t.data.things) === canonical(things))) {
    removeAsk(appDir, startAskId(old.id));
    finish(appDir, old.id, { why: 'planned again', on: today });
  }
  const round = createRound(appDir, PART, { phases: PHASES, data, today });
  const ask = putAsk(appDir, {
    id: startAskId(round.id), part: PART, kind: 'test-start', title,
    facts: [{ label: 'This is', value: THIS_IS[mode] }, ...facts],
    media, ...(warning ? { warning } : {}), ...(why ? { why } : {}),
    data: { round: round.id, print: printOf(data) },
  });
  return { round, ask };
}

// The go-ahead for a start, checked against what is about to be done. Throws without it.
export function startApproved(appDir, profile, round) {
  const { ask, at } = approvedAsk(appDir, startAskId(round.id));
  if (ask.data?.round !== round.id || ask.data.print !== printOf(round.data)) throw new Error(`${round.id} is not what the owner approved any more; plan it again`);
  if (round.data.mode !== 'measured' && modeFor(profile, 'tests') !== round.data.mode) throw new Error(`${round.id} was approved as ${round.data.mode === 'live' ? 'the real thing' : 'a rehearsal'} and the profile now says otherwise; plan it again so that the owner sees what it is`);
  return at;
}

// Whether a round that was begun acts for real. A rehearsal stays one. A real one must not quietly turn into
// a rehearsal: its players would stay in the test while the record says they were sent home.
export function isLive(profile, round) {
  if (round.data.mode !== 'live') return false;
  assertLive(profile, 'tests');
  return true;
}

export const planFacts = (plan) => [
  { label: 'Result due', value: `${plan.due} (at the latest ${plan.lastDay}; then it ends without a winner)` },
  { label: 'Needed', value: `${plan.groups.map((g) => `${g.name} ${g.needed.toLocaleString('en-US')}`).join(', ')} (80% sure to see a real lift from ${plan.metric === 'conversion' ? `${percent(plan.baseline.value)} to ${percent(plan.to)}` : `${Math.round(plan.baseline.value)} to ${Math.round(plan.to)} cents a player`}, 5% risk of a false one)` },
  ...(plan.assumed.length > 0 ? [{ label: 'Assumed, not measured', value: plan.assumed.join('; ') }] : []),
];

export function readNumbersFile(appDir, id) {
  try {
    return JSON.parse(readFileSync(fileIn(appDir, id, 'numbers.json'), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot read the numbers of ${id}: ${err.message}`);
  }
}

// Looks at the numbers once. Returns {result, harm, due, fresh}, and keeps the look. The same day's numbers are
// one look, however often they are handed in; a result that was given is never read again.
export function look(appDir, round, numbers) {
  const { data } = round;
  if (data.result) return { result: data.result, harm: null, due: data.due ?? null };
  const last = data.looks?.at(-1);
  if (last && numbers.through < last.through) throw new Error(`these numbers end on ${numbers.through}, and ${last.through} was seen already`);
  const spec = { plan: data.plan, harm: data.harm, valueCents: data.valueCents, currency: data.currency };
  const result = readResult(spec, numbers);
  const begun = numbers.days.some((d) => d.date >= data.plan.start);
  const again = last?.through === numbers.through;
  const used = data.looks?.length ?? 0;
  const harm = begun && (again || used < data.harm.looks) ? harmCheck(spec, numbers) : { stop: false, z: null, line: data.harm.line, say: 'not looked at' };
  const looks = [...(data.looks ?? []).filter((l) => l.through !== numbers.through), ...(begun ? [{ through: numbers.through, z: harm.z, stop: harm.stop }] : [])];
  writeJsonAtomic(fileIn(appDir, round.id, 'numbers.json'), numbers);

  let due = data.plan.due;
  let late = false;
  const days = numbers.days.filter((d) => d.date >= data.plan.start && d.date <= numbers.through);
  // totals typed over from a store are one row for all the days so far
  const span = numbers.totals ? Math.round((Date.parse(numbers.through) - Date.parse(data.plan.start)) / 86400000) + 1 : days.length;
  if (span >= 3) {
    const groups = Object.fromEntries(data.plan.groups.map(({ name }) => [name, days.reduce((s, d) => s + d.groups[name].players, 0)]));
    ({ due, late } = replan(data.plan, { days: span, groups }, { today: addDays(numbers.through, 1) }));
  }
  const over = !['running', 'no-data'].includes(result.status);
  save(appDir, round.id, { data: { looks, due, late, seen: result, ...(over && !harm.stop ? { result } : {}) } });
  return { result, harm, due, late };
}

// Writes what was learned. A rehearsal's numbers are made up, so they only count for the sample app.
export function learn(appDir, profile, round, { section, date, seen, numbers, source, concluded, sureness, changed }) {
  if (round.data.mode === 'rehearsal' && profile.sample !== true) return null;
  const id = `${section}-test-${round.id}`;
  if (learnings(appDir, section).some((e) => e.id === id)) return null;
  return addEntry(appDir, { id, section, date, seen, numbers, source, concluded, sureness, changed, after: null });
}

export function learnResult(appDir, profile, round, result, { section, date, source, changed }) {
  if (['invalid', 'no-data', 'running'].includes(result.status)) return null; // nothing can be learned from it
  return learn(appDir, profile, round, {
    section, date, source, changed, seen: round.data.title, concluded: result.say,
    numbers: { groups: result.counts, variants: result.variants.map(({ name, difference, low, high, chance, worth }) => ({ name, difference, low, high, chance, worthCentsAMonth: worth.cents, worthLow: worth.low, worthHigh: worth.high, currency: worth.currency })) },
    // a test that ran out of time proves nothing
    sureness: result.status === 'inconclusive' ? 'pattern' : 'split-test',
  });
}

export function finish(appDir, id, { why, on, ...data }) {
  return save(appDir, id, { phase: 'done', data: { ...data, ended: { why, on } } });
}
