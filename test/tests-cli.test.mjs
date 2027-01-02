// Before and after, the model, the proposals, the simulator, the page, and the command line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { markAsk, readAsk } from '../lib/desk.mjs';
import { list } from '../lib/learnings.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { addDays, putNumbers } from '../lib/stats.mjs';
import { askBeforeAfter, changed, compare, readBeforeAfter } from '../lib/tests/before-after.mjs';
import { checkPlan } from '../lib/tests/analytics.mjs';
import { load } from '../lib/tests/book.mjs';
import { dailyCheck } from '../lib/tests/check.mjs';
import { askEconomy } from '../lib/tests/economy.mjs';
import { gauss, random } from '../lib/tests/math.mjs';
import { propose, runModel, saveModel } from '../lib/tests/model.mjs';
import { readResult } from '../lib/tests/read.mjs';
import { writeReport } from '../lib/tests/report.mjs';
import { rates, simulate } from '../lib/tests/simulate.mjs';
import { askStore } from '../lib/tests/store.mjs';
import { appFolder } from './fixtures/tests/app.mjs';
import { tmpDir } from './helpers.mjs';

const BIN = fileURLToPath(new URL('../bin/sl-tests.mjs', import.meta.url));
const TODAY = '2027-02-01';
const key = 'sample-app';
const put = (root, date, metric, value, dims = {}) => putNumbers(key, date, [{ metric, value, dims, source: 'test', asOf: TODAY }], { root });

// Visits and buyers of a store page: 10% buy, more at weekends, and `after` from a day on.
function pages(root, { from, days, change = '9999', after = 0.1 }) {
  const r = random(3);
  for (let i = 0; i < days; i += 1) {
    const date = addDays(from, i);
    const views = i % 7 > 4 ? 900 : 500;
    put(root, date, 'page.views', views, { store: 'apple' });
    put(root, date, 'page.buyers', Math.round(views * ((date > change ? after : 0.1) + 0.004 * gauss(r))), { store: 'apple' });
  }
}
const IDEA = { title: 'A new subtitle', thing: 'store.apple', from: 'Calm garden', to: 'Plant and relax', why: 'nobody reads it', risk: 'fewer downloads', hits: 'page.buyers', of: 'page.views', dims: { store: 'apple' } };

test('before and after: same weekdays, and never more than the weaker label', () => {
  const dir = appFolder();
  const profile = loadProfile(dir);
  const root = tmpDir();
  pages(root, { from: '2027-01-01', days: 31 + 20, change: TODAY, after: 0.13 });
  const { id } = askBeforeAfter(dir, profile, IDEA, { today: TODAY, root });
  assert.match(readAsk(dir, `tests.start.${id}`).warning, /weaker/);
  assert.throws(() => changed(dir, profile, id, { on: TODAY, today: TODAY }), /not approved/);
  markAsk(dir, `tests.start.${id}`, { state: 'ok' });
  const { due } = changed(dir, profile, id, { on: TODAY, today: TODAY });
  assert.equal(due, '2027-02-16');
  assert.equal(readBeforeAfter(dir, profile, id, { today: '2027-02-10', root }).status, 'running');
  const found = readBeforeAfter(dir, profile, id, { today: due, root, also: ['a feature by the store'] });
  assert.equal(found.status, 'higher');
  assert.ok(found.low < 0.03 && found.high > 0.03);
  assert.match(found.say, /a feature by the store/);
  const [entry] = list(dir, 'store');
  assert.equal(entry.sureness, 'before-after');
  assert.match(entry.concluded, /weaker evidence/);
});

test('before and after: every pair is the same weekday, the day of the change is out, missing days are not zeros', () => {
  const on = '2027-02-01';
  const values = new Map(Array.from({ length: 29 }, (_, i) => [addDays(on, i - 14), new Date(addDays(on, i - 14)).getUTCDay()]));
  values.set(on, 1000);
  const flat = compare(values, on, 2);
  assert.equal(flat.pairs, 14);
  assert.equal(flat.difference, 0);
  for (let i = 1; i < 7; i += 1) values.delete(addDays(on, i));
  assert.equal(compare(values, on, 2).status, 'no-data');
  const dir = appFolder();
  assert.throws(() => askBeforeAfter(dir, loadProfile(dir), IDEA, { today: TODAY, root: tmpDir() }), /Collect first/);
});

test('before and after: without numbers it does not block the thing for ever', () => {
  const dir = appFolder();
  const profile = loadProfile(dir);
  const root = tmpDir();
  pages(root, { from: '2027-01-01', days: 31 });
  const { id } = askBeforeAfter(dir, profile, IDEA, { today: TODAY, root });
  markAsk(dir, `tests.start.${id}`, { state: 'ok' });
  changed(dir, profile, id, { on: TODAY, today: TODAY });
  assert.equal(readBeforeAfter(dir, profile, id, { today: '2027-02-20', root }).status, 'no-data');
  assert.equal(load(dir, id).phase, 'running');
  readBeforeAfter(dir, profile, id, { today: '2027-04-01', root });
  assert.match(load(dir, id).data.ended.why, /no answer/);
});

test('before and after: no change is rarely called one', () => {
  const r = random(8);
  let wrong = 0;
  for (let i = 0; i < 1000; i += 1) {
    const values = new Map(Array.from({ length: 29 }, (_, d) => [addDays(TODAY, d - 14), 10 + gauss(r)]));
    if (compare(values, TODAY, 2).status !== 'no-difference') wrong += 1;
  }
  assert.ok(wrong / 1000 < 0.02, `${wrong / 1000}`);
});

const MODEL = {
  currency: 'USD', playersPerMonth: { value: 20000 }, payShare: { value: 0.05, source: 'owner' }, centsPerPayer: { value: 400 },
  proposals: [
    { title: 'Bigger starter pack', evidence: 'research', source: 'store pages of five games', low: { pay: -0.1 }, mid: { pay: 0.4 }, high: { pay: 0.6 } },
    { title: 'Dearer hats', evidence: 'guess', low: { spend: -0.2 }, mid: { spend: 0.9 }, high: { spend: 2 } },
  ],
};

test('the model: sums by hand, assumptions named, what can be tested in time first', async () => {
  const dir = appFolder();
  const profile = loadProfile(dir);
  const model = runModel(profile, MODEL, { today: TODAY, root: tmpDir() });
  // 20,000 players x 5% x 4.00 = 4,000.00 a month
  assert.equal(model.monthlyCents, 400000);
  const [pack, hats] = model.proposals;
  assert.deepEqual(pack.gain, { low: -40000, mid: 160000, high: 240000 });
  assert.equal(pack.test.ok, true);
  assert.equal(hats.gain.mid, 360000);
  assert.equal(hats.title, 'Dearer hats', 'a bigger guess that no split test settles comes after');
  assert.ok(model.assumptions.some((a) => /20000 new players.*assumed/.test(a)));
  assert.ok(model.assumptions.some((a) => /5%.*owner/.test(a)));
  const { ask, files } = await saveModel(dir, model);
  assert.ok(files.every((f) => existsSync(f)));
  assert.match(readFileSync(files[1], 'utf8'), /^<svg/);
  const asked = readAsk(dir, ask);
  assert.deepEqual(asked.choices.map((c) => c.id), ['p1', 'p2', 'none']);
  assert.equal(asked.facts.filter((f) => f.label === 'Based on').length, 3);
  assert.throws(() => runModel(profile, { ...MODEL, payShare: undefined }, { today: TODAY, root: tmpDir() }), /payShare/);
  assert.throws(() => runModel(profile, { ...MODEL, proposals: [{ ...MODEL.proposals[0], source: undefined }] }, { today: TODAY, root: tmpDir() }), /source/);
});

test('proposals come from our own numbers, and a gap in them is said', () => {
  const dir = appFolder();
  const profile = loadProfile(dir);
  const root = tmpDir();
  assert.deepEqual(propose(dir, profile, { today: TODAY, root }).proposals, []);
  assert.equal(propose(dir, profile, { today: TODAY, root }).missing.length, 3);
  pages(root, { from: '2027-01-01', days: 31 });
  for (let i = 1; i <= 28; i += 1) {
    const at = addDays(TODAY, -i);
    put(root, at, 'play.events', 200, { event: 'first_run' });
    for (const [step, n] of [['welcome', 190], ['plant', 90], ['water', 80], ['sell', 70]]) put(root, at, 'play.events', n, { event: 'tutorial', step });
  }
  const found = propose(dir, profile, { today: TODAY, root });
  const step = found.proposals.find((p) => p.kind === 'play');
  assert.match(step.title, /"welcome" to "plant"/);
  assert.match(step.seen, /50% of new players stop there/);
  assert.equal(step.gain.mid, Math.round(200 * (365 / 12) * 0.5 * 0.25));
  assert.equal(step.evidence, 'own');
  assert.ok(step.test.due);
  assert.equal(found.proposals.find((p) => p.kind === 'store').evidence, 'guess');
  assert.deepEqual(found.missing.map((m) => m.split(':')[0]), ['play']);
});

test('the simulator: a winner is found, nothing is nothing, harm is stopped', async () => {
  const out = await simulate({ seed: 1, runs: 200 });
  assert.deepEqual(out.stories.map((s) => s.got), ['winner', 'no-difference', 'stopped']);
  assert.ok(out.stories[2].day < out.stories[0].day);
  const none = rates('nothing', { runs: 3000, seed: 2 });
  // 2.5% by design, and about 2.7% measured over 24,000 runs
  assert.ok((none.winner ?? 0) < 0.037, JSON.stringify(none));
  assert.ok((none.stopped ?? 0) < 0.025, JSON.stringify(none));
  assert.ok(rates('winner', { runs: 500, seed: 2 }).winner > 0.8);
});

const run = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args, '--dir', dir], { encoding: 'utf8' });
const json = (dir, ...args) => {
  const r = run(dir, ...args);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
function file(dir, value) {
  const f = path.join(tmpDir(), 'in.json');
  writeFileSync(f, JSON.stringify(value));
  return f;
}

test('the command line: a whole test in the game, rehearsed', () => {
  const dir = appFolder();
  const stats = tmpDir();
  const at = (today) => ['--today', today, '--stats', stats];
  const idea = { title: 'More <coins>', why: 'w', risk: 'r', goal: 'purchase', variants: ['more'], changes: [{ key: 'pack.coins', kind: 'contents', from: 1000, to: { more: 1500 } }], baseline: { value: 0.1 }, lift: { to: 0.2 }, playersPerWeek: 1400, windowDays: 0 };
  const { id } = json(dir, 'economy', 'ask', '--from', file(dir, idea), ...at('2027-01-04'));
  assert.equal(run(dir, 'economy', 'start', id, ...at('2027-01-04')).status, 1);
  markAsk(dir, `tests.start.${id}`, { state: 'ok' });
  json(dir, 'economy', 'start', id, ...at('2027-01-04'));
  const numbers = { through: '2027-01-12', days: Array.from({ length: 8 }, (_, i) => ({ date: addDays('2027-01-05', i), groups: { original: { players: 100, converted: 10 }, more: { players: 101, converted: 21 } } })) };
  const seen = json(dir, 'economy', 'results', id, '--from', file(dir, numbers), ...at('2027-01-13'));
  assert.match(seen.say, /is better/);
  const { page } = json(dir, 'check', ...at('2027-01-13'));
  const html = readFileSync(page, 'utf8');
  assert.match(html, /More &#60;coins&#62;/);
  assert.equal(html.split('>Learned<')[0].split('is better by').length, 2, 'the result is said once');
  assert.doesNotMatch(html, /in 0% of tests/);
  assert.match(html, /prefers-color-scheme:dark/);
  assert.match(html, /width=device-width/);
  assert.doesNotMatch(html, /<script|https?:\/\/(?!www\.w3\.org)/);
  const [row] = JSON.parse(readFileSync(path.join(dir, 'store/tests/panel.json'), 'utf8'));
  assert.deepEqual(Object.keys(row), ['title', 'value', 'note', 'level']);
  assert.match(row.note, /^Rehearsal/);
  assert.equal(json(dir, 'status', ...at('2027-01-13')).tests[0].phase, 'running');
});

test('the command line: a live test that is read from collected events takes no numbers by hand', () => {
  const events = tmpDir();
  const dir = appFolder({ live: true, analytics: { allowed: true, decidedOn: '2027-01-01', events } });
  const idea = { title: 'More', why: 'w', risk: 'r', goal: 'purchase', variants: ['more'], changes: [{ key: 'pack.coins', kind: 'contents', from: 1, to: { more: 2 } }], baseline: { value: 0.1 }, lift: { to: 0.2 }, playersPerWeek: 1400 };
  const { id } = json(dir, 'economy', 'ask', '--from', file(dir, idea), '--stats', tmpDir());
  const r = run(dir, 'economy', 'results', id, '--from', file(dir, {}));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /collected events/);
});

test('the command line: plan, refusals and wrong calls', () => {
  const dir = appFolder();
  const slow = json(dir, 'plan', '--from', file(dir, { baseline: { value: 0.02 }, lift: { to: 0.025 }, perWeek: 400 }), '--today', TODAY);
  assert.equal(slow.rule.perGroup, 12544);
  assert.equal(slow.ok, false);
  assert.equal(run(dir, 'plan', '--from', file(dir, { lift: { to: 0.03 }, perWeek: 400 })).status, 1);
  for (const args of [[], ['store'], ['store', 'dance'], ['economy', 'start'], ['plan'], ['check', '--today', 'soon'], ['simulate', '--runs', 'many']]) assert.equal(run(dir, ...args).status, 2, args.join(' '));
  const kids = appFolder({ analytics: null, audience: { appleKids: true, playTargetAges: [], decidedOn: '2027-01-01' } });
  const no = run(kids, 'analytics', 'decide', 'yes', '--on', '2027-01-02');
  assert.equal(no.status, 1);
  assert.match(no.stderr, /^sl-tests: .*children/);
});

test('an empty app gets a page and a panel, not a crash or a made-up number', async () => {
  const dir = appFolder();
  const { panel, file: page } = writeReport(dir, { name: 'Sample App', today: TODAY });
  assert.deepEqual(panel, [{ title: 'Tests', value: 'none yet', note: '', level: 'ok' }]);
  assert.match(readFileSync(page, 'utf8'), /No test is running/);
  assert.deepEqual((await dailyCheck(dir, loadProfile(dir), { today: TODAY })).tests, []);
  assert.throws(() => load(dir, '2027-01-01-a'), /no tests round/);
});

test('the examples in the instructions are ones the code takes', async () => {
  const text = readFileSync(new URL('../commands/parts/tests.md', import.meta.url), 'utf8');
  const [model, store, results, counting, economy, numbers, before] = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  const dir = appFolder();
  const profile = loadProfile(dir);
  const root = tmpDir();
  const at = { today: TODAY, root };
  assert.equal(runModel(profile, model, at).proposals.length, 1);
  assert.deepEqual(checkPlan(counting), []);
  // the example's picture is a placeholder, so everything up to it has to be right
  await assert.rejects(askStore(dir, profile, store, at), /there is no picture/);
  const { ok, plan } = askEconomy(dir, profile, economy, at);
  assert.equal(ok, true);
  assert.equal(readResult({ plan: { ...plan, start: '2027-01-05' } }, numbers).status, 'running');
  assert.deepEqual(Object.keys(results.groups), ['original', store.variants[0].name]);
  pages(root, { from: '2027-01-01', days: 31 });
  assert.ok(askBeforeAfter(dir, profile, before, at).due);
});
