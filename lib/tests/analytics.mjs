// Play analytics: the counting plan and its checker, the owner's yes, the files for the game, what the
// privacy answers become, and the way from collected events to numbers.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProfile, saveProfile } from '../profile.mjs';
import { partDir } from '../paths.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { isDate } from '../schema.mjs';
import { addDays } from '../stats.mjs';

const KITS = fileURLToPath(new URL('../../adapters/analytics/', import.meta.url));
export const ID_KINDS = Object.freeze({
  session: 'a random number per play session, forgotten when the game closes: nobody can tell that two sessions are the same player. Money per player, and how many come back, cannot be counted',
  install: 'a random number per installed copy, kept until the game is removed: sessions of one copy can be joined, so money per player can be tested. Both stores count such a number as an identifier',
});
const EVENT_KINDS = ['session', 'step', 'feature', 'stop', 'earn', 'spend', 'purchase'];
const NAME = /^[a-z][a-z0-9_]{1,39}$/;
// names that suggest something about a person or a device
const PERSONAL = /(^|_)(e?mail|name|phone|address|ip|lat|lng|lon|location|city|birth\w*|age|gender|contact|idfa|idfv|gaid|aaid|imei|mac|device|user|account|text|message)(_|$)/;
export const planFile = (appDir) => path.join(partDir(appDir, 'tests'), 'counting-plan.json');

/**
 * {idKind, existing?: [names], events: [{name, kind, when, question, props?: [{name, type: 'choice'|'whole', values?}]}]}
 * Returns the problems, [] when it can be used. `existing` lists the events an app already sends: none of
 * them may be taken over or renamed.
 */
export function checkPlan(plan) {
  const out = [];
  if (!Object.hasOwn(ID_KINDS, plan?.idKind ?? '')) out.push('idKind must be session or install');
  const events = Array.isArray(plan?.events) ? plan.events : [];
  if (events.length === 0) out.push('there are no events');
  if (events.length > 40) out.push(`${events.length} events are too many to look at: 40 at most`);
  const names = events.map((e) => e.name);
  for (const n of new Set(names.filter((v, i) => names.indexOf(v) !== i))) out.push(`"${n}" is there twice`);
  for (const needed of ['first_run', 'session']) if (!names.includes(needed)) out.push(`"${needed}" is missing: without it nothing can be set against the number of players`);
  for (const e of events) {
    const say = (text) => out.push(`"${e.name}": ${text}`);
    if (!NAME.test(e.name ?? '')) say('the name must be small letters, digits and _');
    if (/^test_/.test(e.name ?? '')) say('names that start with test_ are the kit\'s own');
    if (plan.existing?.includes(e.name)) say('the app already sends this event; the plan may only add');
    if (!EVENT_KINDS.includes(e.kind)) say(`kind must be one of ${EVENT_KINDS.join(', ')}`);
    for (const field of ['when', 'question']) if (typeof e[field] !== 'string' || e[field].trim() === '') say(`"${field}" is missing${field === 'question' ? ': an event that answers no question is not counted' : ''}`);
    for (const p of e.props ?? []) {
      if (!NAME.test(p.name ?? '')) say(`the property "${p.name}" must be small letters, digits and _`);
      else if (PERSONAL.test(p.name)) say(`"${p.name}" sounds like something about a person or a device; that is never counted`);
      if (p.type === 'choice') {
        if (!Array.isArray(p.values) || p.values.length === 0 || p.values.length > 50 || !p.values.every((v) => typeof v === 'string' && /^[\w.-]{1,40}$/.test(v))) say(`"${p.name}" needs its list of values, 50 short ones at most`);
      } else if (p.type !== 'whole') say(`"${p.name}" must be a choice from a list or a whole number: free text is never counted`);
    }
    if (e.kind === 'purchase' && !(e.props ?? []).some((p) => p.name === 'cents' && p.type === 'whole')) say('a purchase needs "cents", a whole number');
    if (e.kind === 'step' && !(e.props ?? []).some((p) => p.name === 'step' && p.type === 'choice')) say('a step needs "step", a choice, in the order players reach them');
  }
  return out;
}

export function readPlan(appDir) {
  let plan;
  try {
    plan = JSON.parse(readFileSync(planFile(appDir), 'utf8'));
  } catch (err) {
    throw new Error(err.code === 'ENOENT' ? 'there is no counting plan yet (store/tests/counting-plan.json)' : `cannot read the counting plan: ${err.message}`);
  }
  const problems = checkPlan(plan);
  if (problems.length > 0) throw new Error(`the counting plan cannot be used:\n- ${problems.join('\n- ')}`);
  return plan;
}

// A band such as "5 and under" or "6-8"; "13-15" is not under 13.
const under13 = (band) => (/under\s*\d/i.test(band) ? Number(/\d+/.exec(band)[0]) <= 13 : Number(/\d+/.exec(band)?.[0]) < 13);

// Why this app may not count play, or null. Anything undecided is a no.
export function whyNotCount(profile) {
  const { audience } = profile;
  if (!audience.decidedOn || audience.appleKids === null || audience.playTargetAges === null) {
    return 'who the app is for is not decided yet, and an app for children may not be counted this way: decide the audience first';
  }
  if (audience.appleKids === true || audience.playTargetAges.some(under13)) {
    return 'the app is for children. Apple\'s Kids Category allows third-party analytics only in narrow cases, Play\'s Families policy restricts what is taken from children, and laws on children\'s data treat a lasting number as personal. This kit is not made for that, so it stays out';
  }
  const made = profile.tests?.analytics;
  if (made?.allowed === true && isDate(made.decidedOn ?? '')) return null;
  return made?.allowed === false ? `the owner decided against play analytics on ${made.decidedOn}` : 'the owner has not decided about play analytics';
}

// The owner's answer, with the day it was given.
export function decideAnalytics(appDir, allowed, on) {
  if (typeof on !== 'string' || !isDate(on)) throw new Error('a decision needs its date, --on YYYY-MM-DD');
  const profile = loadProfile(appDir);
  const next = { ...profile, tests: { ...profile.tests, analytics: { ...profile.tests?.analytics, allowed, decidedOn: on } } };
  const why = allowed ? whyNotCount(next) : null;
  if (why) throw new Error(why);
  saveProfile(appDir, next);
  return next.tests.analytics;
}

// What the store answers become, as a proposal: the owner's declaration, so nothing is changed here.
//   https://developer.apple.com/app-store/app-privacy-details/
//   https://support.google.com/googleplay/android-developer/answer/10787469
export function privacyProposal(plan) {
  const install = plan.idKind === 'install';
  const buys = plan.events.some((e) => e.kind === 'purchase');
  const plays = plan.events.some((e) => ['earn', 'spend', 'stop'].includes(e.kind));
  return {
    status: 'a proposal: the owner decides and answers the forms',
    collects: [
      'Usage data: which parts of the app are used, as counts, to improve the app. Not linked to a person, not used for tracking',
      ...(buys ? ['Purchase history: that something was bought and for how much. Not linked to a person, not used for tracking'] : []),
      ...(install ? ['A random number for each installed copy. Not an advertising id'] : []),
    ],
    apple: {
      dataTypes: ['Usage Data: Product Interaction', ...(buys ? ['Purchases: Purchase History'] : []), ...(plays ? ['User Content: Gameplay Content (the owner\'s call: progress in the game is counted, saves are not sent)'] : []), ...(install ? ['Identifiers: Device ID (the random number is a "device-level ID")'] : [])],
      purpose: 'Analytics', linked: install ? 'no, as long as the number is never joined with an account, a mail or a purchase receipt' : 'no', tracking: 'no',
    },
    play: {
      dataTypes: ['App activity: App interactions', ...(buys ? ['Financial info: Purchase history'] : []), ...(install ? ['Device or other IDs'] : [])],
      collected: 'yes', shared: 'no', purpose: 'Analytics', encryptedInTransit: 'yes', optional: 'yes, if the game shows the player the switch (setEnabled)',
      note: 'Play asks for data that is only tied to a random number too; "anonymous" is no reason to leave it out',
    },
    alsoNeeded: [
      'the privacy policy must say the same before the build goes out',
      'the answers must be changed in both stores before the build with the kit is released',
      'in some countries storing a number on a device for counting needs the player\'s yes first: a question for the owner\'s legal advice',
    ],
  };
}

// The files for the game. It can be put in before the owner said yes, and then it is off.
export function writeKit(appDir, folder, { engine, endpoint, settingsUrl, sink = false }) {
  const profile = loadProfile(appDir);
  const plan = readPlan(appDir);
  if (!['js', 'unity'].includes(engine)) throw new Error('engine must be js or unity');
  for (const url of [endpoint, settingsUrl]) if (url !== undefined && !/^https:\/\/[^\s/]+\S*$/.test(url)) throw new Error(`not an https address: ${url}`);
  const why = whyNotCount(profile);
  if (why && /for children/.test(why) && !/not decided/.test(why)) throw new Error(why);
  const target = path.resolve(appDir, folder);
  const kit = engine === 'js' ? 'kit.js' : 'SlKit.cs';
  if (!existsSync(target)) mkdirSync(target, { recursive: true });
  copyFileSync(path.join(KITS, kit), path.join(target, kit));
  const config = {
    enabled: why === null, idKind: plan.idKind, ...(endpoint ? { endpoint } : {}), ...(settingsUrl ? { settingsUrl } : {}),
    plan: plan.events.map(({ name, props = [] }) => ({ name, props: props.map(({ name: n, type, values }) => ({ name: n, type, ...(values ? { values } : {}) })) })),
  };
  const file = path.join(target, 'sl-kit-config.json');
  writeJsonAtomic(file, config);
  return { kit: path.join(target, kit), config: file, enabled: config.enabled, ...(why ? { off: why } : {}), privacy: privacyProposal(plan) };
}

// Every event in a folder of batches, each batch once, with the last day something was received.
export function readEvents(folder) {
  let names;
  try {
    names = readdirSync(folder).filter((n) => /^[0-9a-f]{32}\.json$/.test(n)).sort();
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`there is no folder of collected events at ${folder}`);
    throw err;
  }
  const events = [];
  let received = null;
  for (const n of names) {
    let batch;
    try {
      batch = JSON.parse(readFileSync(path.join(folder, n), 'utf8'));
    } catch (err) {
      throw new Error(`cannot read the batch ${n}: ${err.message}`);
    }
    for (const e of batch.events) events.push(e); // not push(...): a batch list can be long
    if (received === null || batch.received > received) received = batch.received;
  }
  return { events, received, batches: names.length };
}

// The numbers lib/tests/read.mjs takes, for one test. The day of the last batch is not over, so it is left
// out. A day on which nothing at all arrived is left out too: it is not known, not empty.
export function testNumbers({ events, received }, { id, groups, start }) {
  const through = received === null ? start : addDays(received, -1);
  const days = new Map();
  for (const e of events) if (e.day >= start && e.day <= through && !days.has(e.day)) days.set(e.day, Object.fromEntries(groups.map((g) => [g, { players: 0, converted: 0 }])));
  const paying = Object.fromEntries(groups.map((g) => [g, new Map()]));
  let money = false;
  let nameless = false;
  for (const e of events) {
    const { test, group, joined, first, cents } = e.props ?? {};
    if (test !== id || !['test_join', 'test_goal'].includes(e.name) || !days.has(joined) || !groups.includes(group)) continue;
    const row = days.get(joined)[group];
    if (e.name === 'test_join') row.players += 1;
    else if (e.day <= through) {
      if (first) row.converted += 1;
      if (cents > 0) {
        money = true;
        if (!e.install) nameless = true;
        else {
          const known = paying[group].get(e.install) ?? { joined, cents: 0 };
          known.cents += cents;
          paying[group].set(e.install, known);
        }
      }
    }
  }
  return {
    through,
    days: [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, g]) => ({ date, groups: g })),
    // with session ids nobody can say which player paid twice
    ...(money && !nameless ? { payers: Object.fromEntries(groups.map((g) => [g, [...paying[g].values()]])) } : {}),
  };
}

// What new players do today, for planning: {value, sd?, players}, or null without enough of them. It needs a
// number per installed copy, because a count of events does not say how many players they came from.
export function playBaseline({ events, received }, { goal, metric, windowDays }) {
  const players = new Map();
  for (const e of events) if (e.name === 'first_run' && e.install && addDays(e.day, windowDays) < received) players.set(e.install, { day: e.day, did: false, cents: 0 });
  for (const e of events) {
    const p = players.get(e.install);
    if (!p || e.name !== goal || e.day < p.day || e.day > addDays(p.day, windowDays)) continue;
    p.did = true;
    p.cents += e.props?.cents ?? 0;
  }
  const all = [...players.values()];
  if (all.length < 100) return null;
  const source = `${all.length} new players counted up to ${received}`;
  if (metric === 'conversion') return { value: all.filter((p) => p.did).length / all.length, players: all.length, source, assumed: false };
  const value = all.reduce((s, p) => s + p.cents, 0) / all.length;
  return { value, sd: Math.sqrt(all.reduce((s, p) => s + (p.cents - value) ** 2, 0) / (all.length - 1)), players: all.length, source, assumed: false };
}

// Counts per day for lib/stats.mjs: one number for each event with each of its choices, so that adding them
// up gives the event's total.
export function dayNumbers({ events, received }, { asOf }) {
  const byDay = new Map();
  const add = (day, metric, dims, by) => {
    const key = JSON.stringify([metric, dims]);
    if (!byDay.has(day)) byDay.set(day, new Map());
    const known = byDay.get(day).get(key) ?? { metric, dims, value: 0, source: 'play-kit', asOf };
    known.value += by;
    byDay.get(day).set(key, known);
  };
  const users = new Map();
  for (const e of events) {
    if (e.day >= received || /^test_/.test(e.name)) continue;
    const dims = { event: e.name, ...Object.fromEntries(Object.entries(e.props ?? {}).filter(([, v]) => typeof v === 'string')) };
    add(e.day, 'play.events', dims, 1);
    if (e.name === 'session') add(e.day, 'play.sessions', {}, 1);
    if (e.install) users.set(e.day, (users.get(e.day) ?? new Set()).add(e.install));
  }
  for (const [day, set] of users) add(day, 'play.users', {}, set.size);
  return [...byDay].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, m]) => ({ date, numbers: [...m.values()] }));
}
