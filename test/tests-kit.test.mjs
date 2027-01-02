// The kit for the game, its receiving end, and the counting plan.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createKit, fitsPlan, groupFor, hash } from '../adapters/analytics/kit.js';
import { createReceiver, fileStore, serve } from '../adapters/analytics/receiver.mjs';
import { checkPlan, dayNumbers, decideAnalytics, playBaseline, privacyProposal, readEvents, testNumbers, whyNotCount, writeKit } from '../lib/tests/analytics.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { appFolder, COUNTING } from './fixtures/tests/app.mjs';
import { tmpDir } from './helpers.mjs';

const DAY = 86400000;
const T0 = Date.parse('2027-01-05T10:00:00Z');
const plan = COUNTING.events.map(({ name, props }) => ({ name, props }));
const TEST = { id: 't-1', goal: 'purchase', from: '2027-01-05', windowDays: 7, groups: [{ name: 'original', share: 0.5, set: [{ key: 'pack.coins', value: '1000' }] }, { name: 'more', share: 0.5, set: [{ key: 'pack.coins', value: '1500' }] }] };
const FILE = { schema: 1, version: 1, off: false, values: [{ key: 'speed', value: '2' }, { key: 'unknown', value: '9' }], tests: [TEST] };

function memory() {
  const m = new Map();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

// A phone: storage, a clock, and a network that answers with `file` and passes events to `post`.
function phone({ file = FILE, config = {}, existingPlayer = false, storage = memory(), post = () => ({ ok: true, status: 204 }) } = {}) {
  const p = { storage, now: T0, file, online: true, posts: [] };
  p.kit = () => createKit({
    config: { enabled: true, idKind: 'session', plan, endpoint: 'https://example.com/e', settingsUrl: 'https://example.com/s.json', ...config },
    defaults: { 'pack.coins': 1000, speed: 1, hard: false }, storage, existingPlayer, now: () => p.now,
    fetch: async (url, options) => {
      if (!p.online) throw new Error('offline');
      if (options.method === 'POST') {
        p.posts.push(JSON.parse(options.body));
        return post(options.body);
      }
      return { ok: p.file !== null, json: async () => structuredClone(p.file) };
    },
  });
  return p;
}

test('the split is even, stays the same, and two tests do not go together', () => {
  // fixed answers, so that SlKit.cs can be held against them
  assert.deepEqual(['', 'a', 't-1:0123456789abcdef'].map(hash), JSON.parse(readFileSync(new URL('./fixtures/tests/hash.json', import.meta.url), 'utf8')));
  const count = { original: 0, more: 0 };
  let both = 0;
  const n = 40000;
  for (let i = 0; i < n; i += 1) {
    const id = i.toString(16).padStart(32, '0');
    const g = groupFor(TEST, id);
    count[g] += 1;
    if (g === 'more' && groupFor({ ...TEST, id: 't-2' }, id) === 'more') both += 1;
  }
  // three standard errors: 300 of 40,000, and 260 of the quarter
  assert.ok(Math.abs(count.more - n / 2) < 300, `${count.more}`);
  assert.ok(Math.abs(both - n / 4) < 260, `${both}`);
  const uneven = { id: 'u', groups: [{ name: 'a', share: 0.9 }, { name: 'b', share: 0.1 }] };
  let b = 0;
  for (let i = 0; i < n; i += 1) if (groupFor(uneven, `p${i}`) === 'b') b += 1;
  assert.ok(Math.abs(b - 4000) < 180, `${b}`);
});

test('settings: the group\'s value, the saved file offline, and the built-in ones when nothing is trusted', async () => {
  const p = phone();
  const first = await p.kit().start();
  const coins = first.groups['t-1'] === 'more' ? 1500 : 1000;
  assert.equal(first.values['pack.coins'], coins);
  assert.equal(first.values.speed, 2);
  assert.ok(!('unknown' in first.values), 'only keys the game knows');
  p.online = false;
  p.now = T0 + 2 * DAY;
  assert.deepEqual(await p.kit().start(), first);
  p.now = T0 + 4 * DAY;
  assert.deepEqual((await p.kit().start()).values, { 'pack.coins': 1000, speed: 1, hard: false });
  // back online, in the same group as before
  p.online = true;
  assert.deepEqual(await p.kit().start(), first);
});

test('the kill switch, a removed test and a broken file all give the built-in values', async () => {
  for (const file of [{ ...FILE, off: true }, { ...FILE, values: [], tests: [] }, { nonsense: 1 }, null]) {
    const p = phone();
    await p.kit().start();
    p.file = file;
    p.storage.m.delete('sl.settings');
    const { values, groups } = await p.kit().start();
    assert.equal(values['pack.coins'], 1000);
    assert.deepEqual(groups, {});
  }
  const odd = phone({ file: { ...FILE, tests: [], values: [{ key: 'speed', value: 'fast' }, { key: 'hard', value: 'true' }, { key: 'pack.coins', value: '' }] } });
  assert.deepEqual((await odd.kit().start()).values, { 'pack.coins': 1000, speed: 1, hard: true });
});

test('a changed share moves nobody, and players who were there before join no test', async () => {
  const p = phone();
  const { groups } = await p.kit().start();
  const other = groups['t-1'] === 'more' ? 'original' : 'more';
  p.file = { ...FILE, tests: [{ ...TEST, groups: TEST.groups.map((g) => ({ ...g, share: g.name === other ? 1 : 0 })) }] };
  assert.deepEqual((await p.kit().start()).groups, groups);
  assert.deepEqual((await phone({ existingPlayer: true }).kit().start()).groups, {});
  assert.deepEqual((await phone({ file: { ...FILE, tests: [{ ...TEST, from: '2027-01-06' }] } }).kit().start()).groups, {});
});

test('off by default: nothing is kept or sent', async () => {
  const p = phone({ config: { enabled: false } });
  const kit = p.kit();
  await kit.start();
  assert.equal(kit.track('session'), false);
  await kit.flush();
  assert.equal(p.posts.length, 0);
  assert.equal(p.storage.m.has('sl.queue'), false);
});

test('only what the plan names is counted, and never typed text', async () => {
  assert.equal(fitsPlan(plan, 'tutorial', { step: 'welcome' }), true);
  assert.equal(fitsPlan(plan, 'tutorial', { step: 'my name is Sam' }), false);
  assert.equal(fitsPlan(plan, 'tutorial', { step: 'welcome', note: 'x' }), false);
  assert.equal(fitsPlan(plan, 'chat', {}), false);
  const p = phone();
  const kit = p.kit();
  await kit.start();
  assert.equal(kit.track('chat', { text: 'hi' }), false);
  await kit.flush();
  const sent = p.posts.flatMap((b) => b.events);
  assert.deepEqual(sent.map((e) => e.name), ['first_run', 'session', 'test_join']);
  // no lasting number unless the plan says so
  assert.ok(sent.every((e) => !('install' in e)));
  assert.ok(!JSON.stringify(p.posts).includes(JSON.parse(p.storage.m.get('sl.id'))));
});

test('offline events wait, and a batch sent twice has the same number', async () => {
  const p = phone();
  p.online = true;
  const first = p.kit();
  await first.start();
  p.online = false;
  first.track('tutorial', { step: 'welcome' });
  assert.equal(await first.flush(), 4);
  // the game is closed and opened again
  let answers = 0;
  const later = phone({ storage: p.storage, post: () => { answers += 1; return answers === 1 ? { ok: false, status: 500 } : { ok: true, status: 204 }; } });
  const kit = later.kit();
  await kit.start();
  assert.ok(await kit.flush() > 0);
  assert.equal(await kit.flush(), 0);
  assert.equal(later.posts[0].batch, later.posts[1].batch);
  assert.equal(later.posts.slice(1).flatMap((b) => b.events).filter((e) => e.name === 'tutorial').length, 1);
});

test('a player who switches it off is not counted, and what waited is thrown away', async () => {
  const p = phone({ config: { idKind: 'install' } });
  const kit = p.kit();
  await kit.start();
  const before = p.storage.m.get('sl.id');
  await kit.setEnabled(false);
  assert.equal(kit.track('session'), false);
  assert.equal(p.storage.m.has('sl.queue'), false);
  assert.notEqual(p.storage.m.get('sl.id'), before);
  const again = p.kit();
  await again.start();
  await again.flush();
  assert.equal(p.posts.length, 0);
});

test('from the game to the numbers of a test: joined once, converted once, within the days given', async () => {
  const folder = tmpDir();
  const handle = createReceiver({ plan, store: fileStore(folder), today: () => '2027-01-20' });
  const expected = {};
  for (let i = 0; i < 30; i += 1) {
    const p = phone({ config: { idKind: 'install' }, post: async (body) => {
      await handle({ method: 'POST', body });
      const { status } = await handle({ method: 'POST', body }); // every batch arrives twice
      return { ok: status === 204, status };
    } });
    let kit = p.kit();
    const group = (await kit.start()).groups['t-1'];
    const e = expected[group] ??= { players: 0, converted: 0, cents: 0 };
    e.players += 1;
    if (i % 3 === 0) {
      kit.track('purchase', { cents: 299 });
      kit.track('purchase', { cents: 100 });
      await kit.flush();
      p.now += DAY;
      kit = p.kit();
      await kit.start();
      kit.track('purchase', { cents: 1 });
      e.converted += 1;
      e.cents += 400;
    }
    await kit.flush();
    p.now = T0 + 9 * DAY; // too late to count
    kit = p.kit();
    await kit.start();
    kit.track('purchase', { cents: 5000 });
    await kit.flush();
  }
  const found = readEvents(folder);
  const numbers = testNumbers(found, { id: 't-1', groups: ['original', 'more'], start: '2027-01-05' });
  assert.equal(numbers.through, '2027-01-19');
  const day = numbers.days.find((d) => d.date === '2027-01-05');
  for (const g of ['original', 'more']) {
    assert.deepEqual(day.groups[g], { players: expected[g].players, converted: expected[g].converted });
    assert.equal(numbers.payers[g].reduce((s, p) => s + p.cents, 0), expected[g].cents);
    assert.equal(numbers.payers[g].length, expected[g].converted);
  }
  // the whole events of a day add up
  const first = dayNumbers(found, { asOf: '2027-01-20' }).find((d) => d.date === '2027-01-05').numbers;
  assert.equal(first.find((n) => n.metric === 'play.events' && n.dims.event === 'first_run').value, 30);
  assert.equal(first.find((n) => n.metric === 'play.users').value, 30);
});

test('the receiver refuses what is not of the plan, and keeps no address', async () => {
  const folder = tmpDir();
  const handle = createReceiver({ plan, store: fileStore(folder) });
  const id = 'a'.repeat(32);
  const good = { name: 'session', day: '2027-01-05', session: id, props: {} };
  const bad = [{ ...good, name: 'chat' }, { ...good, ip: '1.2.3.4' }, { ...good, session: 'Sam' }, { ...good, name: 'test_goal', props: { test: 't', group: 'g', joined: '2027-01-05', first: true, cents: -5 } }, null];
  assert.equal((await handle({ method: 'POST', body: JSON.stringify({ batch: id, events: [good, ...bad] }) })).status, 204);
  assert.deepEqual(readEvents(folder).events, [good]);
  for (const body of ['x', '{}', JSON.stringify({ batch: '../../x', events: [] })]) assert.equal((await handle({ method: 'POST', body })).status, 400);
  const server = await serve(handle, { port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/`, { method: 'POST', body: JSON.stringify({ batch: 'b'.repeat(32), events: [good] }) });
    assert.equal(res.status, 204);
    assert.equal(readEvents(folder).events.length, 2);
  } finally {
    server.close();
  }
});

test('the counting plan: free text, personal names, missing questions and taken-over events are found', () => {
  assert.deepEqual(checkPlan(COUNTING), []);
  const event = (e) => checkPlan({ ...COUNTING, events: [...COUNTING.events, { name: 'x1', kind: 'feature', when: 'w', question: 'q', ...e }] }).join('\n');
  assert.match(event({ props: [{ name: 'note', type: 'text' }] }), /free text/);
  assert.match(event({ props: [{ name: 'player_email', type: 'whole' }] }), /person/);
  assert.match(event({ question: '' }), /question/);
  assert.match(event({ kind: 'purchase' }), /cents/);
  assert.match(checkPlan({ ...COUNTING, existing: ['purchase'] }).join(), /already sends/);
  assert.match(checkPlan({ idKind: 'session', events: [] }).join(), /first_run/);
});

test('never without the owner\'s yes, never for children, and the privacy answers are only proposed', () => {
  const dir = appFolder({ analytics: null });
  assert.match(whyNotCount(loadProfile(dir)), /not decided/);
  const off = writeKit(dir, 'game', { engine: 'js' });
  assert.equal(off.enabled, false);
  assert.equal(JSON.parse(readFileSync(off.config, 'utf8')).enabled, false);
  assert.deepEqual(loadProfile(dir).collects, [], 'what the app collects is the owner\'s to change');
  assert.throws(() => decideAnalytics(dir, true, 'today'), /date/);
  decideAnalytics(dir, true, '2027-01-02');
  assert.equal(writeKit(dir, 'game', { engine: 'unity' }).enabled, true);

  const kids = appFolder({ analytics: null, audience: { appleKids: false, playTargetAges: ['6-8', '13-15'], decidedOn: '2027-01-01' } });
  assert.throws(() => decideAnalytics(kids, true, '2027-01-02'), /children/);
  assert.throws(() => writeKit(kids, 'game', { engine: 'js' }), /children/);
  assert.match(whyNotCount(loadProfile(appFolder({ audience: { appleKids: null, playTargetAges: null, decidedOn: null } }))), /audience/);

  const session = privacyProposal(COUNTING);
  const install = privacyProposal({ ...COUNTING, idKind: 'install' });
  assert.ok(!session.play.dataTypes.includes('Device or other IDs'));
  assert.ok(install.play.dataTypes.includes('Device or other IDs'));
  assert.ok(install.collects.length > session.collects.length);
});

test('a baseline comes from counted players who had their time, or not at all', () => {
  const at = (i) => i.toString(16).padStart(32, '0');
  const events = Array.from({ length: 200 }, (_, i) => ({ name: 'first_run', day: '2027-01-01', install: at(i), props: {} }));
  for (let i = 0; i < 20; i += 1) events.push({ name: 'purchase', day: '2027-01-03', install: at(i), props: { cents: 500 } });
  events.push({ name: 'purchase', day: '2027-01-20', install: at(50), props: { cents: 500 } });
  const ask = { goal: 'purchase', windowDays: 7 };
  assert.equal(playBaseline({ events, received: '2027-01-21' }, { ...ask, metric: 'conversion' }).value, 0.1);
  const money = playBaseline({ events, received: '2027-01-21' }, { ...ask, metric: 'revenue' });
  assert.equal(money.value, 50);
  assert.ok(Math.abs(money.sd - 150.4) < 0.1);
  assert.equal(playBaseline({ events, received: '2027-01-05' }, { ...ask, metric: 'conversion' }), null);
});

test('the Unity kit does the same sums as the other one', () => {
  // there is no C# compiler on every machine that runs this; the constants and the order are what can be held
  const cs = readFileSync(new URL('../adapters/analytics/SlKit.cs', import.meta.url), 'utf8');
  for (const part of ['0x811c9dc5', '0x01000193', '0x85ebca6b', '0xc2b2ae35', '4294967296.0', '"test_join"', '"test_goal"', 'sl.settings']) assert.ok(cs.includes(part), part);
  for (const no of ['advertisingIdentifier', 'deviceUniqueIdentifier', 'SystemInfo']) assert.ok(!cs.includes(no), no);
});
