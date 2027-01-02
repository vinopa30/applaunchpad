// Visits and store presses: from the site's counter into the collected numbers, and what they teach.
// The counter's store is an Upstash Redis database, connected to the project by the owner in Vercel's
// Marketplace. It is read over its own address with the read-only token:
// https://upstash.com/docs/redis/features/restapi (GET /mget/<key>/<key>, answer {"result": [...]})
import { readFileSync } from 'node:fs';
import { withKey } from '../keys.mjs';
import { addEntry, saveStart } from '../learnings.mjs';
import { loadProfile } from '../profile.mjs';
import { STATS_DIR, addDays, keyForProfile, putNumbers, total } from '../stats.mjs';
import { siteHome } from './facts.mjs';
import { versions } from './hosting.mjs';
import { readRemote, recordedAnswers } from './vercel.mjs';

const STORES = ['apple', 'play'];
export const SOURCE = 'site counter';
const MOST_DAYS = 400;

export const today = () => new Date().toISOString().slice(0, 10); // the counter's days are UTC days

export async function collect(appDir, { since, to = today(), root = STATS_DIR, lendKey = withKey, fetchImpl } = {}) {
  const profile = loadProfile(appDir);
  const { project } = siteHome(profile);
  const { host, keychain } = profile.site?.counts ?? {};
  // the last days are read again: the day of the last reading was not over
  const from = since ?? addDays(to, -7);
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  if (days.length === 0 || days.length > MOST_DAYS) throw new Error(`from ${from} to ${to} is not 1 to ${MOST_DAYS} days`);
  const recorded = recordedAnswers(appDir) !== null;
  const nothing = (text) => ({ from, to, days: 0, text });
  if (!host) return nothing('The site\'s counter has no store yet (site.counts), so there are no numbers: not 0, none.');
  if (!/^[a-z0-9-]+\.upstash\.io$/.test(host)) throw new Error(`site.counts.host must be the database's own address, like name-12345.upstash.io, not "${host}"`);
  if (!recorded && !keychain) throw new Error('site.counts names no Keychain entry for the read-only token (site.counts.keychain)');

  const read = async (headers) => {
    const remote = readRemote(appDir, profile, [host], { fetchImpl, headers });
    if (!remote) return null;
    const names = ['visits', ...STORES.map((s) => `clicks-${s}`)];
    const found = [];
    for (let i = 0; i < days.length; i += 30) {
      const keys = days.slice(i, i + 30).flatMap((day) => names.map((name) => ({ day, name })));
      const { body } = await remote.get(`https://${host}/mget/${keys.map((k) => encodeURIComponent(`${project}:${k.name}:${k.day}`)).join('/')}`);
      if (!Array.isArray(body?.result) || body.result.length !== keys.length) throw new Error('the counter\'s store gave an answer that does not fit the question');
      keys.forEach((k, n) => found.push({ ...k, value: body.result[n] }));
    }
    return found;
  };
  const found = recorded || profile.sample ? await read() : await lendKey(keychain, (file) => read({ authorization: `Bearer ${readFileSync(file, 'utf8').trim()}` }));
  if (found === null) return nothing('This is a sample without recorded answers, so nothing was read.');

  const asOf = new Date().toISOString();
  // recorded answers are a rehearsal: they never get among the real numbers
  const keep = !recorded || root !== STATS_DIR;
  const key = keyForProfile(profile, { root });
  const filled = new Set();
  for (const day of days) {
    const numbers = found.filter((f) => f.day === day && f.value !== null).map(({ name, value }) => {
      const count = Number(value);
      if (!Number.isInteger(count) || count < 0) throw new Error(`the counter's store holds "${value}" for ${name} on ${day}, which is not a count`);
      const store = name.startsWith('clicks-') ? name.slice(7) : null;
      return { metric: store ? 'site.storeClicks' : 'site.visits', value: count, dims: store ? { store } : {}, source: SOURCE, asOf, estimated: day >= today() };
    });
    if (numbers.length === 0) continue;
    if (keep) putNumbers(key, day, numbers, { root });
    filled.add(day);
  }
  const sum = (name) => {
    const given = found.filter((f) => f.name === name && f.value !== null);
    return given.length === 0 ? null : given.reduce((n, f) => n + Number(f.value), 0);
  };
  return {
    from, to, days: filled.size, visits: sum('visits'), storeClicks: Object.fromEntries(STORES.map((s) => [s, sum(`clicks-${s}`)])),
    ...(keep ? {} : { rehearsal: true }),
    text: filled.size === 0 ? 'The counter has no numbers for these days.' : `Numbers for ${filled.size} of ${days.length} days.`,
  };
}

// Visits and store presses over some days; null where nothing was collected.
function measure(key, from, to, root) {
  const visits = total(key, 'site.visits', { from, to, source: SOURCE, root });
  const clicks = total(key, 'site.storeClicks', { from, to, source: SOURCE, root });
  if (!visits) return null;
  return {
    from, to, days: visits.days, visits: visits.value, storeClicks: clicks?.value ?? null,
    // only when a button was there on every day that is counted
    clicksPer100Visits: clicks && clicks.days === visits.days && visits.value > 0 ? Number(((clicks.value / visits.value) * 100).toFixed(1)) : null,
  };
}

const LEAST = { days: 7, visits: 100 };

export function startSnapshot(appDir, { to = today(), days = 28, root = STATS_DIR } = {}) {
  const last = addDays(to, -1); // whole days only
  const numbers = measure(keyForProfile(loadProfile(appDir), { root }), addDays(to, -days), last, root);
  if (!numbers) throw new Error('no visits were collected yet, so there is no start to save (sl-site stats)');
  return saveStart(appDir, 'site', { date: to, numbers, note: `The ${numbers.days} days with numbers up to ${last}, from the ${SOURCE}.` });
}

// What the last change of the site did: the same number of whole days before and after it went live.
export function propose(appDir, { to = today(), add = false, root = STATS_DIR } = {}) {
  const list = versions(appDir);
  if (list.length < 2) return { entry: null, text: 'There is no change to measure: it takes a second live version.' };
  const { liveOn, what, round } = list.at(-1);
  const since = list.at(-2).liveOn;
  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  // the day it changed belongs to neither side, and "before" must not reach into an older version
  const span = Math.min(28, daysBetween(liveOn, to) - 1, daysBetween(since, liveOn) - 1);
  if (span < LEAST.days) return { entry: null, text: `Too early: each side needs ${LEAST.days} whole days with one version.` };
  const key = keyForProfile(loadProfile(appDir), { root });
  const before = measure(key, addDays(liveOn, -span), addDays(liveOn, -1), root);
  const after = measure(key, addDays(liveOn, 1), addDays(liveOn, span), root);
  const thin = [before, after].some((m) => !m || m.days < LEAST.days || m.visits < LEAST.visits || m.clicksPer100Visits === null);
  if (thin) return { entry: null, before, after, text: `Too little to say: each side needs ${LEAST.days} days with numbers, ${LEAST.visits} visits and a store button.` };

  const [p, q] = [before.storeClicks / before.visits, after.storeClicks / after.visits];
  const pooled = (before.storeClicks + after.storeClicks) / (before.visits + after.visits);
  const error = Math.sqrt(pooled * (1 - pooled) * (1 / before.visits + 1 / after.visits));
  const clear = error > 0 && Math.abs(q - p) / error >= 1.96;
  const entry = {
    id: `site-version-${round}`, section: 'site', date: to, source: `${SOURCE}, ${before.from} to ${after.to}`, numbers: { before, after },
    seen: `Store presses per 100 visits went from ${before.clicksPer100Visits} to ${after.clicksPer100Visits} after this change: ${what}.`,
    concluded: clear
      ? `More than chance explains, and ${q > p ? 'better' : 'worse'} since the change. Other things changed over the same days too, so the change is not proven to be the cause.`
      : 'No clear difference: a change of this size happens by chance.',
    sureness: 'before-after', changed: `Site version ${round}: ${what}`,
  };
  return { entry: add ? addEntry(appDir, entry) : entry, added: add, text: entry.seen };
}
