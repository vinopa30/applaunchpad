// The daily look for trouble: a plain script over numbers and files that are already here. Each rule
// trips once for each thing, then stays quiet until that thing is over. Missing data is a note, never an
// alarm, and never ends an open one.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { partDir } from '../paths.mjs';
import { listRounds, loadRound } from '../rounds.mjs';
import { appendJsonl, writeJsonAtomic } from '../run-record.mjs';
import { isDate } from '../schema.mjs';
import { addDays, keyForProfile, readNumbers } from '../stats.mjs';
import { LIMITS, carePaths, clean, readJson, short } from './files.mjs';
import { STORES, STORE_NAMES, isSample } from './open.mjs';

const percent = (v) => `${(v * 100).toFixed(2)}%`;
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const byVersion = new Intl.Collator('en', { numeric: true }).compare;

// The chance of selling this few when `usual` is usual.
function chanceOf(seen, usual) {
  let term = Math.exp(-usual);
  let sum = 0;
  for (let k = 0; k <= seen; k += 1) {
    sum += term;
    term *= usual / (k + 1);
  }
  return sum;
}

// The last days that can be complete, each against the same weekday of the weeks before. Low means both:
// under the share of usual, and too rare to be a slow few days.
function judgeSales(byDay, today, rule) {
  let seen = 0;
  let usual = 0;
  let days = 0;
  for (let back = 0; back < rule.days; back += 1) {
    const date = addDays(today, -rule.lateDays - back);
    const before = Array.from({ length: rule.weeks }, (_, w) => byDay.get(addDays(date, -7 * (w + 1)))).filter((v) => v !== undefined);
    if (!byDay.has(date) || before.length < Math.min(3, rule.weeks)) continue;
    seen += byDay.get(date);
    usual += mean(before);
    days += 1;
  }
  const enough = days * 2 >= rule.days && usual >= rule.minUnits;
  return { low: enough && seen < usual * rule.dropTo && chanceOf(Math.max(0, Math.round(seen)), usual) < 0.01, seen, usual, days };
}

function sales({ numbers, today, rule, profile }) {
  const out = { trips: [], notes: [], unknown: [] };
  for (const store of STORES.filter((s) => profile.devices[s].length > 0)) {
    const from = addDays(today, -7 * rule.weeks - rule.days - rule.lateDays);
    let rows = [];
    for (const metric of ['sales.units', 'sales.downloads']) if (rows.length === 0) rows = numbers({ metric, dims: { store }, from, to: today });
    const byDay = new Map();
    for (const r of rows) byDay.set(r.date, (byDay.get(r.date) ?? 0) + r.value);
    const result = judgeSales(byDay, today, rule);
    if (result.days === 0) {
      out.unknown.push(`sales:${store}`);
      const newest = [...byDay.keys()].sort().at(-1);
      if (!newest) out.notes.push(`No sales numbers from ${STORE_NAMES[store]} yet.`);
      else if (newest < addDays(today, -rule.lateDays)) out.notes.push(`No sales numbers from ${STORE_NAMES[store]} since ${newest}: either nothing was sold or its reports are missing. Look at the store if this goes on.`);
      else out.notes.push(`Sales on ${STORE_NAMES[store]} cannot be compared yet: the same weekdays of earlier weeks are missing.`);
    } else if (result.low) {
      out.trips.push({ key: `sales:${store}`, text: `Sales on ${STORE_NAMES[store]} are well below usual: ${result.seen} in ${result.days} days up to ${addDays(today, -rule.lateDays)}, usually about ${Math.round(result.usual)} on those weekdays.` });
    }
  }
  return out;
}

function rating({ numbers, today, rule }) {
  const out = { trips: [], notes: [], unknown: [] };
  const rows = numbers({ metric: 'rating.average', from: addDays(today, -3 * rule.days), to: today });
  const counts = numbers({ metric: 'rating.count', from: addDays(today, -3 * rule.days), to: today });
  if (rows.length === 0) return { ...out, notes: ['No ratings have been collected lately.'], unknown: ['rating:'] };
  const same = (r) => JSON.stringify([r.dims, r.source]);
  for (const [id, list] of Map.groupBy(rows, same)) {
    const key = `rating:${short(id)}`;
    const now = list.at(-1);
    const then = list.findLast((r) => r.date <= addDays(now.date, -rule.days));
    const count = counts.findLast((c) => same(c) === id)?.value ?? null;
    if (!then || now.date < addDays(today, -rule.days)) {
      out.unknown.push(key);
      continue;
    }
    if (count !== null && count < rule.minCount) continue;
    if (then.value - now.value >= rule.drop - 1e-9) {
      const where = [STORE_NAMES[now.dims.store] ?? now.dims.store, now.dims.country].filter(Boolean).join(', ') || now.source;
      out.trips.push({ key, text: `The rating fell from ${then.value.toFixed(2)} (${then.date}) to ${now.value.toFixed(2)} (${now.date}) on ${where}${count === null ? '; the number of ratings is not known' : `, ${count} ratings`}.` });
    }
  }
  return out;
}

function crash({ dir, numbers, today, rule }) {
  const out = { trips: [], notes: [], unknown: [] };
  const rows = numbers({ metric: 'crash.rate', from: addDays(today, -rule.days), to: today }).filter((r) => r.dims.version);
  if (rows.length === 0) return { ...out, notes: ['No crash rates for the last days.'], unknown: ['crash:'] };
  const users = (r) => readJson(carePaths(dir).crashes, {})[r.dims.store]?.days?.find((d) => d.date === r.date && d.version === r.dims.version)?.users ?? null;
  for (const [store, list] of Map.groupBy(rows, (r) => r.dims.store)) {
    // the newest day of each version; of two sources for one day, the one read last
    const newest = new Map();
    for (const r of list) {
      const known = newest.get(r.dims.version);
      if (!known || known.date < r.date || (known.date === r.date && known.asOf < r.asOf)) newest.set(r.dims.version, r);
    }
    const versions = [...newest.values()].sort((a, b) => byVersion(a.dims.version, b.dims.version));
    versions.forEach((r, i) => {
      const n = users(r);
      if (n !== null && n < rule.minUsers) return;
      const before = versions[i - 1];
      const limit = Math.max(rule.line, before ? before.value * rule.times : 0);
      if (r.value > limit) {
        out.trips.push({
          key: `crash:${store}:${r.dims.version}`,
          text: `Version ${r.dims.version} on ${STORE_NAMES[store] ?? store} crashes for ${percent(r.value)} of its users (${r.date}${n === null ? '' : `, ${n} users`}); the limit is ${percent(limit)}${before ? `, the version before it has ${percent(before.value)}` : ''}.`,
        });
      }
    });
  }
  return out;
}

function adSpend({ numbers, today, rule, profile }) {
  const out = { trips: [], notes: [], unknown: [] };
  const { budget, decidedOn } = profile.ads ?? {};
  const rows = numbers({ metric: 'ads.spend', to: today });
  if (!Number.isInteger(budget?.cents) || !/^[A-Z]{3}$/.test(budget.currency ?? '') || !['day', 'total'].includes(budget.per)) {
    return rows.length > 0 ? { ...out, notes: ['Ads cost money, but the profile has no ads budget to hold them to.'] } : out;
  }
  if (rows.length === 0) return { ...out, unknown: ['adSpend'] };
  const others = [...new Set(rows.map((r) => r.dims.currency))].filter((c) => c !== budget.currency);
  if (others.length > 0) out.notes.push(`Ad spend in ${others.join(', ')} is not compared: the budget is in ${budget.currency}.`);
  const mine = rows.filter((r) => r.dims.currency === budget.currency);
  const sum = (list) => Math.round(list.reduce((a, r) => a + r.value, 0) * 100); // to cents
  const show = (cents) => `${(cents / 100).toFixed(2)} ${budget.currency}`;
  if (budget.per === 'total') {
    const spent = sum(mine.filter((r) => !decidedOn || r.date >= decidedOn));
    if (spent > budget.cents) out.trips.push({ key: 'adSpend', text: `Ads have cost ${show(spent)}; the budget is ${show(budget.cents)} in all.` });
    return out;
  }
  const over = [...Map.groupBy(mine.filter((r) => r.date >= addDays(today, -rule.days)), (r) => r.date)].map(([date, list]) => ({ date, spent: sum(list) })).filter((d) => d.spent > budget.cents).at(-1);
  if (over) out.trips.push({ key: 'adSpend', text: `Ads cost ${show(over.spent)} on ${over.date}; the budget is ${show(budget.cents)} a day.` });
  return out;
}

// Another part's record, in whatever shape it has: every state word and "paused" mark in it, outside lists
// (a list is history).
function states(value, sample, trail = '') {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [];
  // what was seen in a rehearsal never stands for the real thing
  if (typeof value.mode === 'string' && value.mode !== 'live' && !sample) return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const at = trail ? `${trail}.${k}` : k;
    if (k === 'paused' && typeof v === 'boolean') return [{ at, paused: v }];
    if (/^(?:state|status|outcome|result)$/i.test(k) && typeof v === 'string') return [{ at, word: v }];
    return states(v, sample, at);
  });
}

// The release's states: from its status file, else from its newest round. Not both, or one rejection would
// be told twice. null when there is nothing to read.
function release({ dir, profile }) {
  const sample = isSample(profile);
  const status = states(readJson(path.join(partDir(dir, 'release'), 'status.json'), {}), sample);
  if (status.length > 0) return status;
  const id = listRounds(dir, 'release').at(-1);
  const found = id ? states(loadRound(dir, 'release', id).data, sample).map((s) => ({ ...s, at: `${id}:${s.at}` })) : [];
  return found.length > 0 ? found : null;
}
const NO_RELEASE = 'Nothing is recorded about a review or a rollout (store/release/).';
const storeIn = (at) => Object.entries({ apple: /apple|ios|app.?store/i, play: /play|android|google/i }).find(([, p]) => p.test(at))?.[0];
const onStore = (at) => (storeIn(at) ? ` on ${STORE_NAMES[storeIn(at)]}` : '');

function rejection(ctx) {
  const found = release(ctx);
  if (found) {
    return { trips: found.filter((s) => /reject/i.test(s.word ?? '') && !/not.?reject/i.test(s.word)).map((s) => ({ key: `rejection:${s.at}`, text: `A review was rejected${onStore(s.at)} (${s.word}). The reason is in store/release/.` })) };
  }
  // no states at all: the list of rejections is the next best thing, for a month
  const list = readJson(path.join(partDir(ctx.dir, 'release'), 'known-rejections.json'), null);
  const rows = Array.isArray(list) ? list : list?.rejections ?? list?.entries;
  if (!Array.isArray(rows)) return { trips: [], notes: [NO_RELEASE], unknown: ['rejection:'] };
  const day = (r) => [r?.on, r?.date, r?.at].map((d) => String(d ?? '').slice(0, 10)).find(isDate);
  return { trips: rows.filter((r) => day(r) >= addDays(ctx.today, -30)).map((r) => ({ key: `rejection:${short(JSON.stringify(r))}`, text: `A review was rejected on ${day(r)}. The reason is in store/release/.` })) };
}

function rollout(ctx) {
  const found = release(ctx);
  if (!found) return { trips: [], notes: [NO_RELEASE], unknown: ['rollout:'] };
  const bad = found.filter((s) => s.paused === true || /^(?:paused|halted)$/i.test(s.word ?? ''));
  // one rollout may say it in two fields
  return { trips: [...new Map(bad.map((s) => [s.at.replace(/\.[^.]*$/, ''), s])).entries()].map(([at, s]) => ({ key: `rollout:${at}`, text: `The staged release is paused${onStore(s.at)}. See store/release/.` })) };
}

const entriesOf = (value) => (Array.isArray(value) ? value : null);

function renewal({ dir, today, rule }) {
  const list = entriesOf(readJson(path.join(partDir(dir, 'upkeep'), 'calendar.json'), null));
  if (!list) return { trips: [], notes: ['There is no calendar of renewals (store/upkeep/calendar.json).'], unknown: ['renewal:'] };
  const trips = [];
  for (const e of list.filter((x) => typeof x?.title === 'string')) {
    // a date nobody knows is a question for the owner on the dashboard, not something that is due
    if (e.known === false) continue;
    const on = isDate(e.on ?? '') ? e.on : null;
    const left = on ? daysBetween(today, on) : null;
    // by its date when it has one: the file may be older than today
    const step = left === null ? { soon: 'soon', late: 'late' }[e.level] : left < 0 ? 'late' : left <= rule.again ? 'again' : left <= rule.days ? 'soon' : null;
    if (!step) continue;
    const when = left === null ? (step === 'late' ? 'is overdue' : 'is due soon') : left < 0 ? `has passed (${on})` : left === 0 ? 'is due today' : `is due in ${left} ${left === 1 ? 'day' : 'days'} (${on})`;
    trips.push({ key: `renewal:${short(e.title)}:${on ?? ''}:${step}`, text: `${clean(e.title, 80)} ${when}.${e.note ? ` ${clean(e.note, 120)}` : ''}` });
  }
  return { trips };
}

const HARMED = /\bstopped\b.{0,30}\bharm|\bharm\w*\b.{0,30}\bstopped\b/i;
function harm({ dir }) {
  const panel = entriesOf(readJson(path.join(partDir(dir, 'tests'), 'panel.json'), null));
  if (!panel) return { trips: [], notes: ['There is no list of running tests (store/tests/panel.json).'], unknown: ['harm:'] };
  return {
    trips: panel.filter((e) => typeof e?.title === 'string' && [e.value, e.note].some((t) => HARMED.test(t ?? '') && !/\bnot stopped\b|\bno harm\b/i.test(t)))
      .map((e) => ({ key: `harm:${short(e.title)}`, text: `The test "${clean(e.title, 80)}" was stopped because it did harm.` })),
  };
}

// The defaults; care.alerts.rules in the profile overrides single values, and false switches a rule off.
export const RULES = Object.freeze({
  sales: { run: sales, judge: judgeSales, defaults: { dropTo: 0.5, minUnits: 10, weeks: 4, days: 3, lateDays: 2 } },
  rating: { run: rating, defaults: { drop: 0.2, minCount: 20, days: 7 } },
  crash: { run: crash, defaults: { line: LIMITS.crashRate.line, times: 2, minUsers: 50, days: 7 } },
  adSpend: { run: adSpend, defaults: { days: 3 } },
  rejection: { run: rejection, defaults: {} },
  rollout: { run: rollout, defaults: {} },
  renewal: { run: renewal, defaults: { days: 30, again: 7 } },
  harm: { run: harm, defaults: {} },
});

function settings(profile, notes) {
  const given = profile.care?.alerts?.rules ?? {};
  const fields = Object.keys(given).filter((name) => !Object.hasOwn(RULES, name));
  for (const name of fields) notes.push(`care.alerts.rules has "${name}", which is no rule (use ${Object.keys(RULES).join(', ')}).`);
  return Object.entries(RULES).filter(([name]) => given[name] !== false).map(([name, { run, defaults }]) => {
    const rule = { ...defaults };
    for (const [k, v] of Object.entries(typeof given[name] === 'object' && given[name] !== null ? given[name] : {})) {
      const whole = Number.isInteger(defaults[k]) && k !== 'times';
      if (!Object.hasOwn(defaults, k) || typeof v !== 'number' || !(v > 0) || (whole && !Number.isInteger(v))) notes.push(`care.alerts.rules.${name}.${k} is not a setting this can use; the default stays.`);
      else rule[k] = v;
    }
    return { name, run, rule };
  });
}

// Title and text are arguments of the script, never part of it, and the fixed title comes first so no
// text can be read as an option.
const notificationArgs = (title, text) => [
  '-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, text,
];
const osascript = (args) => spawnSync('/usr/bin/osascript', args, { stdio: 'ignore', timeout: 10000 }).status === 0;

// {tripped, open, cleared, notes, mac}. Written to store/care/alerts.json (now) and alerts.jsonl (history).
export function runAlerts({ dir, profile, today, root, platform = process.platform, notify = osascript }) {
  const { alerts: file, alertLog } = carePaths(dir);
  const was = readJson(file, { open: [] }).open;
  const notes = [];
  const trips = [];
  const unknown = [];
  const key = keyForProfile(profile, { root });
  const numbers = (query) => readNumbers(key, { ...query, root });
  for (const { name, run, rule } of settings(profile, notes)) {
    try {
      const out = run({ dir, profile, today, rule, numbers });
      trips.push(...out.trips.map((t) => ({ rule: name, ...t })));
      notes.push(...out.notes ?? []);
      unknown.push(...out.unknown ?? []);
    } catch (err) {
      notes.push(`The rule "${name}" could not be checked: ${err.message}`);
      unknown.push(name);
    }
  }
  const at = new Date().toISOString();
  const tripped = trips.filter((t) => !was.some((o) => o.key === t.key)).map((t) => ({ ...t, since: today, told: false }));
  const still = was.filter((o) => trips.some((t) => t.key === o.key) || unknown.some((u) => o.key.startsWith(u)));
  // a renewal that moves from 30 days to 7 is not over
  const thing = (o) => o.key.replace(/:[^:]*$/, '');
  const cleared = was.filter((o) => !still.includes(o) && !(o.rule === 'renewal' && trips.some((t) => t.rule === 'renewal' && thing(t) === thing(o))));
  // on disk before anyone is told: a crash in between repeats nothing and loses nothing
  const open = [...still, ...tripped];
  const unique = [...new Set(notes)];
  const save = () => writeJsonAtomic(file, { checkedAt: at, today, open, notes: unique });
  save();
  for (const t of tripped) appendJsonl(alertLog, { at, what: 'tripped', rule: t.rule, key: t.key, text: t.text });
  for (const c of cleared) appendJsonl(alertLog, { at, what: 'cleared', rule: c.rule, key: c.key, text: c.text });

  const waiting = open.filter((o) => !o.told);
  const to = profile.care?.alerts?.to ?? ['mac'];
  let mac = 'nothing new';
  if (!to.includes('mac')) mac = 'off in the profile (care.alerts.to)';
  else if (platform !== 'darwin') mac = 'skipped: this is not a Mac';
  else if (waiting.length > 0) {
    const text = clean(waiting.map((o) => o.text).join(' '), 240).replace(/\s+/g, ' ');
    const shown = notify(notificationArgs(`${clean(profile.name, 60)}: ${waiting.length} ${waiting.length === 1 ? 'alert' : 'alerts'}`, text));
    mac = shown ? 'shown' : 'failed';
    if (shown) {
      for (const o of waiting) o.told = true;
      save();
    }
  }
  return { tripped: tripped.map(({ rule, key: k, text }) => ({ rule, key: k, text })), open, cleared, notes: unique, mac, file };
}
