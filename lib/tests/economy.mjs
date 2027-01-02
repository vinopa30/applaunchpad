// Tests of a game's economy through the settings file: what a pack holds, what things cost in the game,
// rewards and pacing.
import path from 'node:path';
import { approvedAsk, askState, putAsk } from '../desk.mjs';
import { modeFor } from '../live-gate.mjs';
import { once } from '../once.mjs';
import { partDir } from '../paths.mjs';
import { addDays, keyForProfile } from '../stats.mjs';
import { playBaseline, readEvents, readPlan, whyNotCount } from './analytics.mjs';
import { assertFree, askStart, fileIn, finish, isLive, learn, learnResult, load, need, planFacts, save, startApproved } from './book.mjs';
import { dailyRate, planTest, statedRate } from './plan.mjs';
import { harmRule } from './read.mjs';
import { checkChanges, checkPublisher, keepSettings, pairs, publish, readSettings, switched, withTest, withValues, withoutTest } from './settings.mjs';

const NAME = /^[a-z][a-z0-9-]{0,30}$/;
export const limits = (profile) => ({ maxWeeks: profile.tests?.maxWeeks ?? 6, minDays: Math.max(7, profile.tests?.minDays ?? 7) });
const show = (v) => (typeof v === 'number' ? v.toLocaleString('en-US') : String(v));

// "from" has to be what players have now: the original group is given it.
function moved(appDir, changes) {
  const { values } = readSettings(appDir);
  return changes.flatMap((c) => {
    const signed = values.find((v) => v.key === c.key);
    return signed && signed.value !== String(c.from) ? [`"${c.key}": players have ${signed.value} now, not ${c.from}`] : [];
  });
}

/**
 * idea: {title, why, risk, goal, metric?, windowDays?, lift, variants: [names], changes: [{key, kind, from, to: {<variant>: value}}],
 *        baseline?: {value, sd?, assumed: true}, playersPerWeek?, valueCents?, currency?}
 * Plans it, and asks the owner. A test that would take too long comes back refused, with the alternatives, and nothing is asked.
 */
export function askEconomy(appDir, profile, idea, { today, root } = {}) {
  const why = whyNotCount(profile);
  if (why) throw new Error(`a test of the economy is read from play analytics, and ${why}`);
  const counting = readPlan(appDir);
  for (const f of ['title', 'why', 'risk', 'goal']) if (typeof idea?.[f] !== 'string' || idea[f].trim() === '') throw new Error(`the idea needs "${f}"`);
  if (!Array.isArray(idea.variants) || idea.variants.length === 0 || !idea.variants.every((v) => NAME.test(v) && v !== 'original')) throw new Error('variants is a list of short names, without "original"');
  const event = counting.events.find((e) => e.name === idea.goal);
  if (!event) throw new Error(`the goal "${idea.goal}" is not an event of the counting plan`);
  const metric = idea.metric ?? 'conversion';
  if (metric === 'revenue' && counting.idKind !== 'install') throw new Error('money per player needs a number per installed copy; the counting plan only has one per session. Test the share of players who buy, or ask the owner about the other kind');
  if (metric === 'revenue' && event.kind !== 'purchase') throw new Error('a test on money needs a purchase event as its goal');
  const problems = checkChanges(profile, idea.changes, idea.variants);
  problems.push(...moved(appDir, idea.changes ?? []));
  if (problems.length > 0) throw new Error(`this cannot be tested:\n- ${problems.join('\n- ')}`);

  const key = keyForProfile(profile, root ? { root } : {});
  const windowDays = idea.windowDays ?? 7;
  const rate = dailyRate(key, 'play.events', { dims: { event: 'first_run' }, root, today })
    ?? (idea.playersPerWeek > 0 ? statedRate(idea.playersPerWeek) : null);
  // a stated baseline is always an assumption: only counted plays make a measured one
  const collected = profile.tests.analytics.events;
  const baseline = idea.baseline ? { ...idea.baseline, source: 'stated', assumed: true }
    : collected && counting.idKind === 'install' ? playBaseline(readEvents(path.resolve(appDir, collected)), { goal: idea.goal, metric, windowDays }) : null;
  const size = 1 / (idea.variants.length + 1);
  const planInput = {
    metric, baseline, lift: idea.lift, rate, windowDays, ...limits(profile),
    groups: ['original', ...idea.variants].map((name) => ({ name, share: size })),
  };
  const plan = planTest({ ...planInput, start: addDays(today, 1) });
  if (!plan.ok) return { ok: false, refused: plan.refused, alternatives: plan.alternatives, plan };
  const things = idea.changes.map((c) => `setting.${c.key}`);
  const harm = harmRule(plan);
  const { round } = askStart(appDir, profile, {
    type: 'economy', title: idea.title, things, planInput, plan, harm, today, why: idea.why,
    spec: { goal: idea.goal, changes: idea.changes, variants: idea.variants, risk: idea.risk },
    valueCents: idea.valueCents ?? null, currency: idea.currency ?? null,
    warning: idea.changes.some((c) => c.kind === 'contents') ? 'While it runs, players pay the same for a pack and get different contents.' : undefined,
    facts: [
      ...idea.changes.map((c) => ({ label: c.key, value: `${show(c.from)} now; ${idea.variants.map((v) => `${v}: ${show(c.to[v])}`).join('; ')}` })),
      { label: 'Who', value: 'new players only, split by chance; each stays in one group' },
      { label: 'Counted', value: `${metric === 'revenue' ? 'money per player' : `players who do "${idea.goal}"`} within ${windowDays} days of joining` },
      { label: 'Risk', value: idea.risk },
      ...planFacts(plan),
      { label: 'Stops itself', value: harm.say },
      { label: 'At the end', value: 'without a winner, and when it does harm, everyone goes back to the original by itself. With a winner the groups stay as they are until you decide' },
    ],
  });
  return { ok: true, id: round.id, mode: round.data.mode, due: plan.due, plan };
}

const liveFile = (round, from) => ({
  id: `t-${round.id}`, goal: round.data.spec.goal, from, windowDays: round.data.plan.windowDays,
  groups: round.data.plan.groups.map((g) => ({ name: g.name, share: g.share, set: g.name === 'original' ? round.data.spec.changes.map((c) => ({ key: c.key, value: String(c.from) })) : pairs(round.data.spec.changes, g.name) })),
});

const where = (appDir, id, name) => ({ settingsFile: fileIn(appDir, id, `${name}.settings.json`), wouldSend: fileIn(appDir, id, `${name}.would-send.json`) });

export async function startEconomy(appDir, profile, id, { today, net = {} } = {}) {
  let round = need(appDir, id, 'economy', ['asked', 'sending']);
  startApproved(appDir, profile, round);
  const why = whyNotCount(profile);
  if (why) throw new Error(`this cannot start: ${why}`);
  assertFree(appDir, round.data.things, round.data.mode, id);
  const live = isLive(profile, round);
  if (live) checkPublisher(profile);
  // whole days only: it begins with the next one
  const start = addDays(today, 1);
  const plan = planTest({ ...round.data.planInput, start });
  if (readSettings(appDir).off) throw new Error('the remote settings are switched off, so no player would be in a test');
  // a roll-out since the question was asked; not once this start itself was begun
  const stale = round.phase === 'asked' ? moved(appDir, round.data.spec.changes) : [];
  if (stale.length > 0) throw new Error(`this cannot start, plan it again: ${stale.join('; ')}`);
  round = save(appDir, id, { phase: 'sending' });
  const { result } = await once(appDir, `tests.start.${id}`, async () => {
    const settings = withTest(readSettings(appDir), liveFile(round, start));
    const sent = await publish(appDir, profile, settings, { live, ...where(appDir, id, 'start'), ...net });
    if (live) keepSettings(appDir, settings);
    return { ...sent, start, plan };
  });
  save(appDir, id, { phase: 'running', data: { startedOn: today, plan: result.plan } });
  return { id, mode: round.data.mode, from: result.start, due: result.plan.due, ...(result.wouldSend ? { wouldSend: result.wouldSend } : {}) };
}

// Everyone back to the original. Needs no mark from the owner: it is the safe direction. Publishing it again
// is harmless, so it is not held to one try: a lost answer must never leave players in a harmful test.
export async function sendHome(appDir, profile, id, { why, today, net = {} }) {
  const round = need(appDir, id, 'economy', ['sending', 'running']);
  save(appDir, id, { data: { stopWanted: why } });
  const live = isLive(profile, round);
  const settings = withoutTest(readSettings(appDir), `t-${id}`);
  const sent = await publish(appDir, profile, settings, { live, ...where(appDir, id, 'stop'), ...net });
  if (live) keepSettings(appDir, settings);
  finish(appDir, id, { why, on: today, stopWanted: null });
  return { id, ended: why, mode: round.data.mode, ...(sent.wouldSend ? { wouldSend: sent.wouldSend } : {}) };
}

// What to do after a look at the numbers. Returns {say, level, ...}.
export async function actOnLook(appDir, profile, id, { result, harm }, { today, net }) {
  const round = load(appDir, id);
  if (harm?.stop) {
    learn(appDir, profile, round, {
      section: 'tests', date: today, source: `test ${id}, numbers to ${result.through ?? today}`, seen: round.data.title, sureness: 'split-test',
      numbers: { standardErrors: harm.z, line: harm.line, variant: harm.variant },
      concluded: `${harm.say}. A test stopped early makes the harm look bigger than it is`, changed: 'everyone went back to the original',
    });
    await sendHome(appDir, profile, id, { why: `stopped itself: ${harm.say}`, today, net });
    return { level: 'late', say: `stopped itself: ${harm.say}. Everyone is back on the original` };
  }
  if (['running', 'no-data'].includes(result.status)) return { level: 'ok', say: result.say };
  const won = result.status === 'winner';
  learnResult(appDir, profile, round, result, { section: 'tests', date: today, source: `test ${id}, numbers to ${result.through ?? today}`, changed: won ? 'nothing yet: the owner decides about the roll-out' : 'nothing; everyone is back on the original' });
  if (won) {
    if (!askState(appDir, rolloutAskId(id))) askRollout(appDir, id);
    return { level: 'soon', say: `${result.say}. The roll-out is on the desk` };
  }
  await sendHome(appDir, profile, id, { why: result.status, today, net });
  return { level: result.status === 'invalid' ? 'late' : 'ok', say: `${result.say}. Everyone is back on the original` };
}

export const rolloutAskId = (id) => `tests.rollout.${id}`;
const money = (v, currency) => (v === null ? null : `${(v / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ''}`);
export const worthWords = ({ cents, low, high, currency, more }) => (cents === null
  ? `${more} more a month at today's number of players; what one is worth is not known`
  : `${money(cents, currency)} a month at today's number of players (between ${money(low, currency)} and ${money(high, currency)})`);

export function askRollout(appDir, id) {
  const { data } = need(appDir, id, 'economy', ['running']);
  if (data.result?.status !== 'winner') throw new Error(`${id} has no winner to give to everyone`);
  const v = data.result.variants.find((x) => x.name === data.result.winner);
  const set = pairs(data.spec.changes, v.name);
  return putAsk(appDir, {
    id: rolloutAskId(id), part: 'tests', kind: 'test-rollout', title: `Give everyone the winner of "${data.title}"`,
    facts: [
      { label: 'This is', value: data.mode === 'live' ? 'the real thing: every player gets it' : 'a rehearsal: nothing is sent' },
      ...data.spec.changes.map((c) => ({ label: c.key, value: `${show(c.from)} becomes ${show(c.to[v.name])}` })),
      { label: 'Result', value: data.result.say }, { label: 'Worth', value: worthWords(v.worth) },
      { label: 'If you say no', value: 'the test is ended and everyone goes back to the original' },
    ],
    data: { round: id, set },
  });
}

export async function rollOut(appDir, profile, id, { today, net = {} } = {}) {
  const round = need(appDir, id, 'economy', ['running']);
  const { ask } = approvedAsk(appDir, rolloutAskId(id));
  const live = isLive(profile, round);
  if (live) checkPublisher(profile);
  if (readSettings(appDir).off) throw new Error('the remote settings are switched off, so nobody would get it. Switch them on first');
  const { result } = await once(appDir, `tests.rollout.${id}`, async () => {
    const settings = withoutTest(withValues(readSettings(appDir), ask.data.set), `t-${id}`);
    const sent = await publish(appDir, profile, settings, { live, ...where(appDir, id, 'rollout'), ...net });
    if (live) keepSettings(appDir, settings);
    return sent;
  });
  finish(appDir, id, { why: `"${round.data.result.winner}" went to everyone`, on: today, rolledOut: ask.data.set });
  return { id, rolledOut: ask.data.set, mode: round.data.mode, ...(result.wouldSend ? { wouldSend: result.wouldSend } : {}) };
}

// The kill switch. Off: every game uses its built-in values and no test runs, at its next start. Turning it
// off is the safe direction; turning it on again changes the game, so the owner is asked.
export async function setSwitch(appDir, profile, off, { today, net = {} }) {
  const settings = readSettings(appDir);
  if (settings.off === off) return { off, already: true };
  const live = modeFor(profile, 'tests') === 'live';
  // the kind is in the name: an OK for a rehearsal must never do for the real thing
  const id = `tests.settings.on.${settings.version}.${live ? 'live' : 'rehearsal'}`;
  if (!off) {
    if (!askState(appDir, id)) {
      putAsk(appDir, {
        id, part: 'tests', kind: 'settings-on', title: 'Switch the remote settings on again',
        facts: [{ label: 'This is', value: live ? 'the real thing' : 'a rehearsal' }, { label: 'Values players get', value: settings.values.map((v) => `${v.key} = ${v.value}`).join('; ') || 'the built-in ones' }, { label: 'Tests that go on', value: settings.tests.length }],
      });
      return { off: true, asked: id };
    }
    approvedAsk(appDir, id);
  }
  const folder = partDir(appDir, 'tests');
  const next = switched(settings, off);
  const sent = await publish(appDir, profile, next, { live, settingsFile: path.join(folder, `switch-${today}.settings.json`), wouldSend: path.join(folder, `switch-${today}.would-send.json`), ...net });
  if (live) keepSettings(appDir, next);
  return { off, ...sent };
}
