import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { RULES, runAlerts } from '../lib/care/alerts.mjs';
import { carePaths, readLines } from '../lib/care/files.mjs';
import { createRound, setRound } from '../lib/rounds.mjs';
import { addDays, putNumbers } from '../lib/stats.mjs';
import { TODAY, app, put } from './fixtures/care/kit.mjs';
import { tmpDir } from './helpers.mjs';

const KEY = 'sample-app';
const n = (metric, value, dims) => ({ metric, value, dims, source: 'test', asOf: '2026-12-31T00:00:00Z' });

function scene(more = {}) {
  const a = app({ care: { alerts: { rules: more.rules ?? {} } }, ...more.profile });
  const root = tmpDir();
  const told = [];
  const run = (today = TODAY) => runAlerts({ ...a, today, root, platform: 'darwin', notify: (args) => { told.push(args); return true; } });
  const store = (rel, value) => put(path.join(a.dir, 'store', rel), value);
  const numbers = (date, list) => putNumbers(KEY, date, list, { root });
  // what a healthy app looks like: weekends sell double
  const normal = ({ until = addDays(TODAY, -2), sold = () => null } = {}) => {
    for (let d = -45; addDays(TODAY, d) <= until; d += 1) {
      const date = addDays(TODAY, d);
      const weekend = [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
      const units = sold(date) ?? (weekend ? 20 : 10);
      numbers(date, [n('sales.units', units, { store: 'apple' }), n('sales.units', units, { store: 'play' }),
        n('rating.average', 4.6, { store: 'apple' }), n('rating.count', 300, { store: 'apple' }),
        n('ads.spend', 4, { platform: 'meta', currency: 'USD' }),
        n('crash.rate', 0.004, { store: 'play', version: '11' }), n('crash.rate', 0.005, { store: 'play', version: '12' })]);
    }
    store('upkeep/calendar.json', [{ title: 'Developer membership', value: '2027-09-01', note: '', level: 'ok', on: '2027-09-01' }]);
    store('tests/panel.json', [{ title: 'Price of hats', value: 'running', note: 'no harm seen', level: 'ok' }]);
    const r = createRound(a.dir, 'release', { phases: ['rollout', 'done'], today: '2026-12-20' });
    setRound(a.dir, 'release', r.id, { data: { review: { apple: { state: 'APPROVED' } }, rollout: { state: 'inProgress', paused: false } } });
    return r.id;
  };
  return { ...a, root, told, run, store, numbers, normal };
}
const budget = { ads: { budget: { cents: 1000, currency: 'USD', per: 'day' }, decidedOn: '2026-12-01' } };
const ids = (out) => out.tripped.map((t) => t.rule);

test('normal data trips nothing', () => {
  const s = scene({ profile: budget });
  s.normal();
  const out = s.run();
  assert.deepEqual([out.tripped, out.open, out.notes], [[], [], []]);
  assert.equal(s.told.length, 0);
});

test('every rule trips on its own planted trouble, once, and only that rule', () => {
  const day = addDays(TODAY, -2);
  const planted = {
    sales: (s) => { for (const d of [-2, -3, -4]) s.numbers(addDays(TODAY, d), [n('sales.units', 1, { store: 'apple' })]); },
    rating: (s) => s.numbers(day, [n('rating.average', 4.2, { store: 'apple' })]),
    crash: (s) => s.numbers(day, [n('crash.rate', 0.03, { store: 'play', version: '12' })]),
    adSpend: (s) => s.numbers(day, [n('ads.spend', 10.01, { platform: 'meta', currency: 'USD' })]),
    rejection: (s, r) => setRound(s.dir, 'release', r, { data: { review: { apple: { state: 'METADATA_REJECTED' } } } }),
    rollout: (s, r) => setRound(s.dir, 'release', r, { data: { rollout: { state: 'halted' } } }),
    renewal: (s) => s.store('upkeep/calendar.json', [{ title: 'Domain', value: '', note: 'the site goes dark', level: 'soon', on: '2027-01-20' }]),
    harm: (s) => s.store('tests/panel.json', [{ title: 'Price of hats', value: 'stopped for harm', note: '', level: 'late' }]),
  };
  assert.deepEqual(Object.keys(planted).sort(), Object.keys(RULES).sort());
  for (const [rule, plant] of Object.entries(planted)) {
    const s = scene({ profile: budget });
    plant(s, s.normal());
    assert.deepEqual(ids(s.run()), [rule], rule);
    const again = s.run();
    assert.deepEqual([again.tripped.length, again.open.length], [0, 1], `${rule} stays quiet`);
    assert.equal(s.told.length, 1);
    assert.equal(readLines(carePaths(s.dir).alertLog).length, 1);
  }
});

test('an alert clears when the trouble ends, can trip again, and missing data does not clear it', () => {
  const s = scene({ profile: budget });
  s.normal();
  const panel = (value) => s.store('tests/panel.json', value);
  const bad = [{ title: 'T', value: 'stopped for harm', note: '', level: 'late' }];
  panel(bad);
  assert.equal(s.run().tripped.length, 1);
  panel('{broken');
  const blind = s.run();
  assert.deepEqual([blind.open.length, blind.cleared.length], [1, 0]);
  assert.match(blind.notes.join(), /cannot read/);
  panel([{ title: 'T', value: 'running', note: '', level: 'ok' }]);
  assert.equal(s.run().cleared.length, 1);
  panel(bad);
  assert.equal(s.run().tripped.length, 1);
});

test('no data at all is notes, not alarms', () => {
  const s = scene();
  const out = s.run();
  assert.equal(out.tripped.length, 0);
  assert.ok(out.notes.length >= 4);
  assert.match(out.notes.join('\n'), /no sales numbers/i);
  assert.equal(s.told.length, 0);
});

test('sales: late reports wait, tiny shops do not alarm, weekdays are compared with themselves', () => {
  const late = scene();
  late.normal({ until: addDays(TODAY, -6) });
  const out = late.run();
  assert.deepEqual(ids(out), []);
  assert.match(out.notes.join('\n'), /no sales numbers.*either/i);
  const tiny = scene();
  tiny.normal({ sold: (d) => (d >= addDays(TODAY, -4) ? 0 : 1) });
  assert.deepEqual(ids(tiny.run()), []);
  // a Monday after a weekend is half of it, and that is usual
  const monday = scene();
  monday.normal({ until: '2026-12-28' });
  assert.deepEqual(ids(monday.run('2026-12-30')), []);
});

test('sales: chance alone rarely alarms a steady shop', () => {
  let seed = 7;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const poisson = (mean) => { let k = 0; for (let p = random(); p > Math.exp(-mean); p *= random()) k += 1; return k; };
  let alarms = 0;
  for (let i = 0; i < 300; i += 1) {
    const byDay = new Map(Array.from({ length: 40 }, (_, d) => [addDays(TODAY, -d), poisson(8)]));
    alarms += RULES.sales.judge(byDay, TODAY, RULES.sales.defaults).low ? 1 : 0;
  }
  assert.ok(alarms <= 3, `${alarms} false alarms in 300`);
});

test('crash: a small version is not judged, twice the version before counts, versions sort as numbers', () => {
  const s = scene();
  const d = addDays(TODAY, -2);
  s.numbers(d, [n('crash.rate', 0.5, { store: 'play', version: '12' }), n('crash.rate', 0.02, { store: 'play', version: '9' }), n('crash.rate', 0.03, { store: 'play', version: '10' })]);
  s.store('care/crashes.json', { play: { days: [{ date: d, version: '12', users: 4, rate: 0.5 }] } });
  const out = s.run();
  // 9 is over Play's line; 10 is over the line but not twice version 9; 12 has four users
  assert.deepEqual(out.tripped.map((t) => t.key), ['crash:play:9']);
  assert.match(out.tripped[0].text, /2\.00%.*1\.09%/);
});

test('ad spend: a total budget adds up since the decision, other currencies are not compared', () => {
  const s = scene({ profile: { ads: { budget: { cents: 1000, currency: 'USD', per: 'total' }, decidedOn: '2026-12-20' } } });
  s.numbers('2026-12-10', [n('ads.spend', 500, { platform: 'meta', currency: 'USD' })]);
  s.numbers('2026-12-21', [n('ads.spend', 6, { platform: 'meta', currency: 'USD' }), n('ads.spend', 900, { platform: 'x', currency: 'EUR' })]);
  assert.deepEqual(ids(s.run()), []);
  assert.match(s.run().notes.join('\n'), /EUR/);
  s.numbers('2026-12-22', [n('ads.spend', 4.5, { platform: 'meta', currency: 'USD' })]);
  assert.match(s.run().tripped[0].text, /10\.50 USD.*10\.00 USD/);
});

test('renewal: once at 30 days, again at 7, and by the date even when the file is old', () => {
  const s = scene();
  s.store('upkeep/calendar.json', [{ title: 'Domain', value: '', note: '', level: 'ok', on: '2027-02-10' }]);
  assert.equal(s.run('2027-01-01').tripped.length, 0);
  assert.equal(s.run('2027-01-15').tripped.length, 1);
  assert.equal(s.run('2027-01-20').tripped.length, 0);
  const near = s.run('2027-02-04');
  assert.deepEqual([near.tripped.length, near.cleared.length, near.open.length], [1, 0, 1]);
  assert.match(s.run('2027-02-11').tripped[0].text, /passed/);
});

test('rules can be changed or switched off; a wrong setting is said and the default kept', () => {
  const s = scene({ rules: { harm: false, renewal: { days: 5 }, rating: { drop: 'x' }, sale: {} } });
  s.normal();
  s.store('tests/panel.json', [{ title: 'T', value: 'stopped for harm', note: '', level: 'late' }]);
  const out = s.run();
  assert.equal(out.tripped.length, 0);
  assert.match(out.notes.join('\n'), /rating\.drop/);
  assert.match(out.notes.join('\n'), /"sale"/);
});

test('the notification passes text as arguments, never as script; a failed one is tried again', () => {
  const a = app();
  put(path.join(a.dir, 'store', 'tests', 'panel.json'), [{ title: 'T" & do shell script "x\u0007', value: 'stopped for harm', note: '', level: 'late' }]);
  const calls = [];
  const go = (ok, platform = 'darwin') => runAlerts({ ...a, today: TODAY, root: tmpDir(), platform, notify: (args) => { calls.push(args); return ok; } });
  assert.match(go(true, 'linux').mac, /not a Mac/);
  assert.equal(go(false).mac, 'failed');
  assert.equal(go(true).mac, 'shown');
  go(true);
  assert.equal(calls.length, 2);
  const script = calls[0].slice(0, calls[0].lastIndexOf('end run') + 1).join('\n');
  assert.doesNotMatch(script, /do shell/);
  assert.match(calls[0].at(-1), /do shell/);
  assert.doesNotMatch(calls[0].at(-1), /\u0007/);
  const only = app({ care: { alerts: { to: ['file'] } } });
  put(path.join(only.dir, 'store', 'tests', 'panel.json'), [{ title: 'T', value: 'stopped for harm', level: 'late' }]);
  const out = runAlerts({ ...only, today: TODAY, root: tmpDir(), platform: 'darwin', notify: () => assert.fail('not wanted') });
  assert.match(out.mac, /off/);
  assert.equal(JSON.parse(readFileSync(carePaths(only.dir).alerts, 'utf8')).open.length, 1);
});
