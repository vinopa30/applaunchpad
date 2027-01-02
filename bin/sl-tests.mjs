#!/usr/bin/env node
// The testing area: plan, ask for, run and read tests of the store page and of a game's economy.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { cli, readInput, Usage } from '../lib/cli.mjs';
import { listAsks } from '../lib/desk.mjs';
import { report as learned, saveStart } from '../lib/learnings.mjs';
import { writeJsonAtomic } from '../lib/run-record.mjs';
import { partDir } from '../lib/paths.mjs';
import { isDate } from '../lib/schema.mjs';
import { keyForProfile } from '../lib/stats.mjs';
import { decideAnalytics, ID_KINDS, privacyProposal, readEvents, readPlan, testNumbers, whyNotCount, writeKit } from '../lib/tests/analytics.mjs';
import { askBeforeAfter, changed, readBeforeAfter } from '../lib/tests/before-after.mjs';
import { allTests, load } from '../lib/tests/book.mjs';
import { dailyCheck, eventsFolder, importEvents, takeNumbers } from '../lib/tests/check.mjs';
import { askEconomy, rollOut, sendHome, setSwitch, startEconomy } from '../lib/tests/economy.mjs';
import { askWhich, propose, runModel, saveModel } from '../lib/tests/model.mjs';
import { dailyRate, measured, planTest, statedRate } from '../lib/tests/plan.mjs';
import { writeReport } from '../lib/tests/report.mjs';
import { readSettings } from '../lib/tests/settings.mjs';
import { simulate } from '../lib/tests/simulate.mjs';
import { askStore, byHand, startStore, stopStore, storeResults, storeStatus } from '../lib/tests/store.mjs';

const USAGE = `usage:
  sl-tests status                                        every test, and what waits for the owner
  sl-tests plan --from <numbers.json>                    how many people a test needs, and when it is due; asks nothing
  sl-tests propose [--ask]                               likely gains from our own numbers; --ask puts the choice on the desk
  sl-tests model --from <model.json> [--ask]             what changes to the economy could earn, with a chart
  sl-tests store ask --from <idea.json>                  a test of the store page: plans it and puts it on the desk
  sl-tests store start|status <id>                       start goes on where it stopped
  sl-tests store results <id> --from <results.json>      the numbers typed over from the store's own page
  sl-tests store stop <id> --why <text>
  sl-tests store hand <id> started|stopped|applied --on <date>   what the owner did in a console
  sl-tests economy ask --from <idea.json>                a test in the game: plans it and puts it on the desk
  sl-tests economy start|rollout <id>
  sl-tests economy results <id> (--from <numbers.json> | --events <folder>)
  sl-tests economy stop <id> --why <text>                everyone back to the original
  sl-tests before-after ask --from <idea.json>           a change for everyone, compared with the weeks before
  sl-tests before-after changed <id> --on <date>
  sl-tests before-after read <id> [--also <text>]
  sl-tests check                                         the daily look: harm, results, due dates, the panel and the page
  sl-tests analytics check|privacy                       the counting plan, and what the privacy answers would become
  sl-tests analytics decide yes|no --on <date>           the owner's answer about counting play
  sl-tests analytics kit --to <folder> --engine js|unity [--endpoint <https>] [--settings-url <https>]
  sl-tests analytics import --events <folder>            collected events into the stats
  sl-tests settings show|off|on                          the remote settings; off is the kill switch
  sl-tests simulate [--seed <n>] [--runs <n>]            made-up players with a planted effect go through the real code
  sl-tests report                                        writes store/tests/report.html and panel.json
  sl-tests learnings start|show                          the starting snapshot; what was learned
Every command takes --dir <app folder>, --today <date> and --stats <folder> (for rehearsals).`;

const local = () => new Date().toLocaleDateString('en-CA');
const COMMON = ['today', 'stats'];

const needs = (options, ...names) => {
  for (const n of names) if (options[n] === undefined) throw new Usage(`--${n} is missing`);
};
const date = (value, name) => {
  if (!isDate(value)) throw new Usage(`--${name} must be a date, YYYY-MM-DD`);
  return value;
};

// A command with words of its own: {word: [how many more words, run]}.
function words(list, options = [], flags = []) {
  return {
    args: [1, 3], options: [...COMMON, ...options], flags,
    run(ctx) {
      const [word, ...rest] = ctx.args;
      const found = Object.hasOwn(list, word) ? list[word] : null;
      if (!found || rest.length !== found[0]) throw new Usage(`say ${Object.keys(list).join(', ')}, with what belongs to it`);
      return found[1]({ ...ctx, ...common(ctx), args: rest });
    },
  };
}
const common = ({ options }) => ({ today: options.today === undefined ? local() : date(options.today, 'today'), root: options.stats === undefined ? undefined : path.resolve(options.stats) });
const single = (run, options = [], flags = []) => ({ args: [0, 0], options: [...COMMON, ...options], flags, run: (ctx) => run({ ...ctx, ...common(ctx) }) });

const brief = (t) => ({ id: t.id, type: t.data.type, title: t.data.title, mode: t.data.mode, phase: t.phase, due: t.data.due ?? t.data.plan?.due ?? null, result: t.data.result?.say ?? null, ended: t.data.ended ?? null });

function planned({ profile, options, today, root }) {
  needs(options, 'from');
  const given = readInput(options.from);
  const key = keyForProfile(profile, root ? { root } : {});
  const at = { root, today, dims: given.dims };
  return planTest({
    maxWeeks: profile.tests?.maxWeeks ?? 6, minDays: profile.tests?.minDays ?? 7, ...given, start: given.start ?? today,
    baseline: given.baseline?.value ? { ...given.baseline, assumed: true } : given.baseline?.hits ? measured(key, { ...at, hits: given.baseline.hits, of: given.baseline.of }) : null,
    rate: given.perWeek > 0 ? statedRate(given.perWeek) : given.rateFrom ? dailyRate(key, given.rateFrom, at) : null,
  });
}

await cli('tests', USAGE, {
  status: single(({ dir }) => ({
    tests: allTests(dir).map(brief),
    asks: listAsks(dir, { part: 'tests' }).map(({ ask, state, changed: c, choice, note }) => ({ id: ask.id, title: ask.title, state, changed: c, choice, note })),
  })),
  plan: single(planned, ['from']),
  propose: single(({ dir, profile, options, today, root }) => {
    const found = propose(dir, profile, { today, root });
    writeJsonAtomic(path.join(partDir(dir, 'tests'), 'proposals.json'), found);
    if (!options.ask) return found;
    if (found.proposals.length === 0) throw new Error(`there is nothing to choose from: ${found.missing.join('; ')}`);
    const { id } = askWhich(dir, {
      title: 'Which likely gain to go after first', assumptions: found.missing.map((m) => `not known: ${m}`), order: found.order,
      rows: found.proposals.map((p) => ({ title: p.title, note: `${p.gain.low} to ${p.gain.high} ${p.unit}. ${p.seen}. ${p.test.ok ? `A split test started now would be due ${p.test.due}` : p.test.route}` })),
    });
    return { ...found, ask: id };
  }, [], ['ask']),
  model: single(async ({ dir, profile, options, today, root }) => {
    needs(options, 'from');
    const model = runModel(profile, readInput(options.from), { today, root });
    return options.ask ? { ...model, ...(await saveModel(dir, model)) } : model;
  }, ['from'], ['ask']),
  store: words({
    ask: [0, ({ dir, profile, options, today, root }) => (needs(options, 'from'), askStore(dir, profile, readInput(options.from), { today, root }))],
    start: [1, ({ dir, profile, args, today }) => startStore(dir, profile, args[0], { today })],
    status: [1, ({ dir, profile, args }) => storeStatus(dir, profile, args[0])],
    results: [1, ({ dir, profile, args, options, today }) => (needs(options, 'from'), storeResults(dir, profile, args[0], readInput(options.from), { today }))],
    stop: [1, ({ dir, profile, args, options, today }) => (needs(options, 'why'), stopStore(dir, profile, args[0], { why: options.why, today }))],
    hand: [2, ({ dir, profile, args, options, today }) => (needs(options, 'on'), byHand(dir, profile, args[0], args[1], { on: date(options.on, 'on'), today }))],
  }, ['from', 'why', 'on']),
  economy: words({
    ask: [0, ({ dir, profile, options, today, root }) => (needs(options, 'from'), askEconomy(dir, profile, readInput(options.from), { today, root }))],
    start: [1, ({ dir, profile, args, today }) => startEconomy(dir, profile, args[0], { today })],
    rollout: [1, ({ dir, profile, args, today }) => rollOut(dir, profile, args[0], { today })],
    stop: [1, ({ dir, profile, args, options, today }) => (needs(options, 'why'), sendHome(dir, profile, args[0], { why: options.why, today }))],
    results: [1, async ({ dir, profile, args: [id], options, today }) => {
      if ((options.from === undefined) === (options.events === undefined)) throw new Usage('give --from or --events');
      const { data } = load(dir, id);
      if (data.type !== 'economy') throw new Error(`${id} is not a test in the game`);
      const folder = eventsFolder(dir, profile);
      if (data.mode === 'live' && folder && existsSync(folder)) throw new Error(`${id} is read from the collected events the profile names (tests.analytics.events); run sl-tests check`);
      takeNumbers(dir, id, options.from ? readInput(options.from) : testNumbers(readEvents(options.events), { id: `t-${id}`, groups: data.plan.groups.map((g) => g.name), start: data.plan.start }));
      const { tests } = await dailyCheck(dir, profile, { today });
      return tests.find((t) => t.id === id) ?? { id, say: 'it is not running' };
    }],
  }, ['from', 'events', 'why']),
  'before-after': words({
    ask: [0, ({ dir, profile, options, today, root }) => (needs(options, 'from'), askBeforeAfter(dir, profile, readInput(options.from), { today, root }))],
    changed: [1, ({ dir, profile, args, options, today }) => (needs(options, 'on'), changed(dir, profile, args[0], { on: date(options.on, 'on'), today }))],
    read: [1, ({ dir, profile, args, options, today, root }) => readBeforeAfter(dir, profile, args[0], { today, root, also: options.also ? [options.also] : [] })],
  }, ['from', 'on', 'also']),
  check: single(async ({ dir, profile, today }) => {
    const checked = await dailyCheck(dir, profile, { today });
    const { file } = writeReport(dir, { name: profile.name, today, checked });
    return { ...checked, page: file };
  }),
  analytics: words({
    check: [0, ({ dir, profile }) => {
      const plan = readPlan(dir);
      return { ok: true, events: plan.events.length, idKind: plan.idKind, meaning: ID_KINDS[plan.idKind], mayCount: whyNotCount(profile) ?? 'yes' };
    }],
    privacy: [0, ({ dir }) => privacyProposal(readPlan(dir))],
    decide: [1, ({ dir, args, options }) => {
      if (!['yes', 'no'].includes(args[0])) throw new Usage('say yes or no');
      needs(options, 'on');
      return decideAnalytics(dir, args[0] === 'yes', options.on);
    }],
    kit: [0, ({ dir, options }) => (needs(options, 'to', 'engine'), writeKit(dir, options.to, { engine: options.engine, endpoint: options.endpoint, settingsUrl: options['settings-url'] }))],
    import: [0, ({ dir, profile, options, root }) => (needs(options, 'events'), importEvents(dir, profile, options.events, { root }))],
  }, ['on', 'to', 'engine', 'endpoint', 'settings-url', 'events']),
  settings: words({
    show: [0, ({ dir }) => readSettings(dir)],
    off: [0, ({ dir, profile, today }) => setSwitch(dir, profile, true, { today })],
    on: [0, ({ dir, profile, today }) => setSwitch(dir, profile, false, { today })],
  }),
  simulate: single(async ({ options }) => {
    const whole = (v, name, least) => {
      if (v !== undefined && !(Number.isInteger(Number(v)) && Number(v) >= least)) throw new Usage(`--${name} must be a whole number`);
      return v === undefined ? undefined : Number(v);
    };
    const out = await simulate({ seed: whole(options.seed, 'seed', 0), runs: whole(options.runs, 'runs', 1) });
    if (!out.ok) process.exitCode = 1;
    return out;
  }, ['seed', 'runs']),
  report: single(({ dir, profile, today }) => writeReport(dir, { name: profile.name, today })),
  learnings: words({
    start: [0, ({ dir, profile, today, root }) => {
      const found = propose(dir, profile, { today, root });
      const numbers = Object.fromEntries([...found.proposals.map((p) => [p.title, p.seen]), ...found.missing.map((m, i) => [`not known ${i + 1}`, m])]);
      if (found.proposals.length === 0) throw new Error(`there are no numbers to start from yet: ${found.missing.join('; ')}`);
      return saveStart(dir, 'tests', { date: today, numbers, note: 'before any test' });
    }],
    show: [0, ({ dir }) => learned(dir, 'tests')],
  }),
});
