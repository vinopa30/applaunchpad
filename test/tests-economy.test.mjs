// A test of the economy from the question to the roll-out, in a rehearsal and with a stand-in for the host.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { askState, markAsk, readAsk } from '../lib/desk.mjs';
import { list } from '../lib/learnings.mjs';
import { saveProfile, loadProfile } from '../lib/profile.mjs';
import { addDays, putNumbers } from '../lib/stats.mjs';
import { binomial, random } from '../lib/tests/math.mjs';
import { dailyCheck, takeNumbers } from '../lib/tests/check.mjs';
import { askEconomy, askRollout, rollOut, sendHome, setSwitch, startEconomy } from '../lib/tests/economy.mjs';
import { load } from '../lib/tests/book.mjs';
import { keepSettings, readSettings, withValues } from '../lib/tests/settings.mjs';
import { appFolder } from './fixtures/tests/app.mjs';
import { tmpDir } from './helpers.mjs';

const TODAY = '2027-01-04';
const IDEA = {
  title: 'More coins in the starter pack', why: 'few new players buy it', risk: 'players may buy fewer big packs', goal: 'purchase',
  variants: ['more'], changes: [{ key: 'pack.starter.coins', kind: 'contents', from: 1000, to: { more: 1500 } }],
  baseline: { value: 0.1 }, lift: { to: 0.15 }, playersPerWeek: 1400, valueCents: 300, currency: 'USD', windowDays: 2,
};
const LIVE = { publish: { command: 'true', url: 'https://example.com/settings.json' } };
const root = tmpDir();

// A host that answers with what the publish command was given.
function host() {
  const h = { served: null, runs: 0, broken: false };
  h.net = {
    wait: 0, tries: 2,
    run: (sh, args, options) => {
      h.runs += 1;
      if (!h.broken) h.served = JSON.parse(readFileSync(options.env.SL_SETTINGS_FILE, 'utf8'));
      return { status: h.broken ? 1 : 0 };
    },
    remote: { get: async () => ({ body: structuredClone(h.served) }) },
  };
  return h;
}

function numbers(seed, days, rates, start = addDays(TODAY, 1)) {
  const r = random(seed);
  return {
    through: addDays(start, days - 1),
    days: Array.from({ length: days }, (_, i) => ({ date: addDays(start, i), groups: Object.fromEntries(['original', 'more'].map((g, k) => [g, { players: 100, converted: binomial(r, 100, rates[k]) }])) })),
  };
}

async function started(options = {}) {
  const dir = appFolder(options);
  const profile = loadProfile(dir);
  const asked = askEconomy(dir, profile, IDEA, { today: TODAY, root });
  assert.equal(asked.ok, true);
  const h = host();
  markAsk(dir, `tests.start.${asked.id}`, { state: 'ok' });
  await startEconomy(dir, profile, asked.id, { today: TODAY, net: h.net });
  return { dir, profile, id: asked.id, h };
}

test('nothing starts without the owner, and the question shows the change, the risk and the due date', async () => {
  const dir = appFolder();
  const profile = loadProfile(dir);
  const { id } = askEconomy(dir, profile, IDEA, { today: TODAY, root });
  await assert.rejects(startEconomy(dir, profile, id, { today: TODAY }), /not approved/);
  const facts = Object.fromEntries(readAsk(dir, `tests.start.${id}`).facts.map((f) => [f.label, f.value]));
  assert.match(facts['This is'], /rehearsal/);
  assert.match(facts['pack.starter.coins'], /1,000 now; more: 1,500/);
  assert.match(facts.Risk, /big packs/);
  assert.match(facts['Result due'], /2027-01-/);
  assert.match(facts['Assumed, not measured'], /baseline of 10%.*1400 people/);
  markAsk(dir, `tests.start.${id}`, { state: 'no', note: 'not now' });
  await assert.rejects(startEconomy(dir, profile, id, { today: TODAY }), /not now/);
});

test('a rehearsal writes what would go out, and nothing else', async () => {
  const { dir, id, h } = await started();
  assert.equal(h.runs, 0);
  assert.equal(readSettings(dir).version, 0, 'what players have is untouched');
  const would = JSON.parse(readFileSync(path.join(dir, 'store/tests/rounds', id, 'start.would-send.json'), 'utf8'));
  assert.equal(would.rehearsal, true);
  assert.deepEqual(would.settings.tests[0].groups.map((g) => g.set[0].value), ['1000', '1500']);
  assert.equal(load(dir, id).phase, 'running');
});

test('an OK for a rehearsal is not one for the real thing, and a changed round loses its OK', async () => {
  const dir = appFolder();
  const { id } = askEconomy(dir, loadProfile(dir), IDEA, { today: TODAY, root });
  markAsk(dir, `tests.start.${id}`, { state: 'ok' });
  const file = path.join(dir, 'store/tests/rounds', id, 'round.json');
  const before = readFileSync(file, 'utf8');
  writeFileSync(file, before.replace('"more": 1500', '"more": 9999'));
  await assert.rejects(startEconomy(dir, loadProfile(dir), id, { today: TODAY }), /not what the owner approved/);
  writeFileSync(file, before);
  const live = { ...loadProfile(dir), live: { tests: true }, tests: { ...loadProfile(dir).tests, ...LIVE } };
  delete live.sample;
  saveProfile(dir, live);
  const h = host();
  await assert.rejects(startEconomy(dir, live, id, { today: TODAY, net: h.net }), /approved as a rehearsal/);
  assert.equal(h.runs, 0);
});

test('refused: real prices, product ids, no analytics, a wrong "now", a goal nobody counts, too long', () => {
  const dir = appFolder({ products: [{ id: 'starter', name: 'Starter', amount: 2.99 }] });
  const profile = loadProfile(dir);
  const ask = (change) => askEconomy(dir, profile, { ...IDEA, ...change }, { today: TODAY, root });
  const swap = (c) => ({ changes: [{ ...IDEA.changes[0], ...c }] });
  assert.throws(() => ask(swap({ kind: 'price' })), /price experiments.*answer\/13343030/s);
  assert.throws(() => ask(swap({ from: 'starter', to: { more: 'starter-b' } })), /real prices/);
  assert.throws(() => ask(swap({ key: 'starter.productId', from: 'a', to: { more: 'b' } })), /real prices/);
  assert.throws(() => ask(swap({ key: 'starter.price', kind: 'cost', from: 2.99, to: { more: 1.99 } })), /real prices/);
  assert.throws(() => ask(swap({ to: { more: 1000 } })), /same as the original/);
  assert.throws(() => ask({ goal: 'dancing' }), /counting plan/);
  assert.throws(() => ask({ metric: 'revenue' }), /per installed copy/);
  assert.throws(() => ask({ baseline: undefined }), /ask the owner/);
  const slow = ask({ playersPerWeek: 50 });
  assert.equal(slow.ok, false);
  assert.ok(slow.alternatives.length > 0);
  assert.equal(existsSync(path.join(dir, 'store/desk/asks')), false, 'nothing was asked');
  const not = appFolder({ analytics: null });
  assert.throws(() => askEconomy(not, loadProfile(not), IDEA, { today: TODAY, root }), /not decided/);
});

test('the traffic is measured where there are numbers', () => {
  const dir = appFolder();
  const stats = tmpDir();
  for (let i = 1; i <= 28; i += 1) putNumbers('sample-app', addDays(TODAY, -i), [{ metric: 'play.events', dims: { event: 'first_run' }, value: 300, source: 'play-kit', asOf: TODAY }], { root: stats });
  const { plan } = askEconomy(dir, loadProfile(dir), { ...IDEA, playersPerWeek: 7 }, { today: TODAY, root: stats });
  assert.ok(Math.abs(plan.rate.perDay - 300) < 1e-9);
  assert.deepEqual(plan.assumed, ['the baseline of 10%']);
});

test('one test at a time on one thing', async () => {
  const { dir, profile } = await started();
  const other = askEconomy(dir, profile, IDEA, { today: TODAY, root });
  markAsk(dir, `tests.start.${other.id}`, { state: 'ok' });
  await assert.rejects(startEconomy(dir, profile, other.id, { today: TODAY }), /one test at a time/);
});

test('live: it goes out once, is read back, and a winner waits for the owner', async () => {
  const { dir, profile, id, h } = await started({ live: true, tests: LIVE });
  assert.equal(h.runs, 1);
  assert.equal(h.served.tests[0].from, '2027-01-05');
  assert.equal(readSettings(dir).version, 1);
  await assert.rejects(startEconomy(dir, profile, id, { today: TODAY, net: h.net }), /running/);

  takeNumbers(dir, id, numbers(1, 5, [0.1, 0.2]));
  let [seen] = (await dailyCheck(dir, profile, { today: addDays(TODAY, 6), net: h.net })).tests;
  assert.match(seen.say, /too early/);
  assert.equal(h.runs, 1);

  takeNumbers(dir, id, numbers(1, 12, [0.1, 0.2]));
  [seen] = (await dailyCheck(dir, profile, { today: addDays(TODAY, 13), net: h.net })).tests;
  assert.match(seen.say, /"more" is better/);
  assert.equal(h.runs, 1, 'no winner goes out by itself');
  await assert.rejects(rollOut(dir, profile, id, { today: TODAY, net: h.net }), /not approved/);
  const [entry] = list(dir, 'tests');
  assert.equal(entry.sureness, 'split-test');
  assert.ok(entry.numbers.variants[0].worthCentsAMonth > 0);

  markAsk(dir, `tests.rollout.${id}`, { state: 'ok' });
  await rollOut(dir, profile, id, { today: TODAY, net: h.net });
  assert.equal(h.runs, 2);
  assert.deepEqual(h.served.tests, []);
  assert.deepEqual(h.served.values, [{ key: 'pack.starter.coins', value: '1500' }]);
  await assert.rejects(rollOut(dir, profile, id, { today: TODAY, net: h.net }), /done/);
  assert.equal(h.runs, 2);
  // from now on 1,000 is not what players have
  assert.throws(() => askEconomy(dir, profile, IDEA, { today: TODAY, root }), /players have 1500 now/);
});

test('live: a harmful test stops itself without asking, and is tried again until everyone is back', async () => {
  const { dir, profile, id, h } = await started({ live: true, tests: LIVE });
  takeNumbers(dir, id, numbers(2, 5, [0.2, 0.05]));
  h.broken = true;
  const first = await dailyCheck(dir, profile, { today: addDays(TODAY, 6), net: h.net });
  assert.equal(first.tests[0].level, 'late');
  assert.match(first.tests[0].say, /not back on the original/i);
  assert.equal(load(dir, id).phase, 'running');
  h.broken = false;
  const second = await dailyCheck(dir, profile, { today: addDays(TODAY, 7), net: h.net });
  assert.match(second.tests[0].say, /back on the original/);
  assert.deepEqual(h.served.tests, []);
  assert.equal(load(dir, id).phase, 'done');
  assert.equal(list(dir, 'tests').length, 1);
});

test('live: switching live off does not turn a real test into a rehearsal', async () => {
  const { dir, profile, id, h } = await started({ live: true, tests: LIVE });
  const off = { ...profile, live: {} };
  await assert.rejects(sendHome(dir, off, id, { why: 'x', today: TODAY, net: h.net }), /rehearsal/);
  assert.equal(h.served.tests.length, 1);
  assert.equal(load(dir, id).phase, 'running');
});

test('live: a start whose answer was lost is not tried again, but everyone can be sent home', async () => {
  const dir = appFolder({ live: true, tests: LIVE });
  const profile = loadProfile(dir);
  const { id } = askEconomy(dir, profile, IDEA, { today: TODAY, root });
  markAsk(dir, `tests.start.${id}`, { state: 'ok' });
  const h = host();
  h.broken = true;
  await assert.rejects(startEconomy(dir, profile, id, { today: TODAY, net: h.net }), /by hand/);
  h.broken = false;
  await assert.rejects(startEconomy(dir, profile, id, { today: TODAY, net: h.net }), /result is not known/);
  assert.equal(h.runs, 1);
  await sendHome(dir, profile, id, { why: 'the start went wrong', today: TODAY, net: h.net });
  assert.equal(load(dir, id).phase, 'done');
});

test('no fresh numbers from a running test is said: harm could not be seen', async () => {
  const { dir, profile, id } = await started();
  const none = await dailyCheck(dir, profile, { today: addDays(TODAY, 5) });
  assert.equal(none.tests[0].level, 'late');
  assert.match(none.tests[0].say, /no numbers/);
  takeNumbers(dir, id, numbers(3, 3, [0.1, 0.1]));
  assert.equal((await dailyCheck(dir, profile, { today: addDays(TODAY, 4) })).tests[0].level, 'ok');
  assert.equal((await dailyCheck(dir, profile, { today: addDays(TODAY, 9) })).tests[0].level, 'late');
});

test('the kill switch goes off at once, and on only with the owner', async () => {
  const dir = appFolder({ live: true, tests: LIVE });
  const profile = loadProfile(dir);
  const h = host();
  await setSwitch(dir, profile, true, { today: TODAY, net: h.net });
  assert.equal(h.served.off, true);
  const { asked } = await setSwitch(dir, profile, false, { today: TODAY, net: h.net });
  await assert.rejects(setSwitch(dir, profile, false, { today: TODAY, net: h.net }), /not approved/);
  markAsk(dir, asked, { state: 'ok' });
  await setSwitch(dir, profile, false, { today: TODAY, net: h.net });
  assert.equal(h.served.off, false);
});

test('a roll-out needs a winner', async () => {
  const { dir, id } = await started();
  assert.throws(() => askRollout(dir, id), /no winner/);
  assert.equal(askState(dir, `tests.rollout.${id}`), null);
});

test('live: a "no" to the winner sends everyone back', async () => {
  const { dir, profile, id, h } = await started({ live: true, tests: LIVE });
  takeNumbers(dir, id, numbers(1, 12, [0.1, 0.2]));
  await dailyCheck(dir, profile, { today: addDays(TODAY, 13), net: h.net });
  markAsk(dir, `tests.rollout.${id}`, { state: 'no' });
  await dailyCheck(dir, profile, { today: addDays(TODAY, 14), net: h.net });
  assert.deepEqual(h.served.tests, []);
  assert.deepEqual(h.served.values, []);
  assert.equal(load(dir, id).phase, 'done');
});

test('an OK does not hold for a start from values that players no longer have', async () => {
  const dir = appFolder();
  const profile = loadProfile(dir);
  const { id } = askEconomy(dir, profile, IDEA, { today: TODAY, root });
  markAsk(dir, `tests.start.${id}`, { state: 'ok' });
  keepSettings(dir, withValues(readSettings(dir), [{ key: 'pack.starter.coins', value: '1200' }]));
  await assert.rejects(startEconomy(dir, profile, id, { today: TODAY }), /plan it again.*1200 now/);
  assert.equal(load(dir, id).phase, 'asked');
});

test('a "no" closes the question at the next check; planning it again replaces it', async () => {
  const dir = appFolder();
  const profile = loadProfile(dir);
  const ask = () => askEconomy(dir, profile, IDEA, { today: TODAY, root }).id;
  const first = ask();
  const second = ask();
  assert.equal(load(dir, first).data.ended.why, 'planned again');
  markAsk(dir, `tests.start.${second}`, { state: 'no' });
  await dailyCheck(dir, profile, { today: TODAY });
  assert.equal(load(dir, second).data.ended.why, 'the owner said no');
});

test('numbers are only taken for a running test, and never from a day to come', async () => {
  const dir = appFolder();
  const profile = loadProfile(dir);
  const { id } = askEconomy(dir, profile, IDEA, { today: TODAY, root });
  assert.throws(() => takeNumbers(dir, id, numbers(1, 2, [0.1, 0.1])), /not running yet/);
  const run = await started();
  takeNumbers(run.dir, run.id, numbers(1, 12, [0.1, 0.2]));
  const { tests: [said] } = await dailyCheck(run.dir, run.profile, { today: addDays(TODAY, 3) });
  assert.match(said.say, /has not been yet/);
  assert.equal(load(run.dir, run.id).data.result, undefined);
});

test('an OK for a rehearsed switch does not switch the real settings on', async () => {
  const dir = appFolder({ live: true, tests: LIVE });
  const profile = loadProfile(dir);
  const h = host();
  await setSwitch(dir, profile, true, { today: TODAY, net: h.net });
  const { asked } = await setSwitch(dir, { ...profile, live: {} }, false, { today: TODAY, net: h.net });
  markAsk(dir, asked, { state: 'ok' });
  const again = await setSwitch(dir, profile, false, { today: TODAY, net: h.net });
  assert.notEqual(again.asked, asked);
  assert.equal(h.served.off, true);
});

test('live: no roll-out while the settings are switched off', async () => {
  const { dir, profile, id, h } = await started({ live: true, tests: LIVE });
  takeNumbers(dir, id, numbers(1, 12, [0.1, 0.2]));
  await dailyCheck(dir, profile, { today: addDays(TODAY, 13), net: h.net });
  markAsk(dir, `tests.rollout.${id}`, { state: 'ok' });
  await setSwitch(dir, profile, true, { today: TODAY, net: h.net });
  await assert.rejects(rollOut(dir, profile, id, { today: addDays(TODAY, 13), net: h.net }), /switched off/);
  assert.equal(load(dir, id).phase, 'running');
});
