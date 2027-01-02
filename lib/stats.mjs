// The collected numbers: one file per app per day in the toolkit's stats/ folder (never in git). Every
// number says where it came from and which day it is for. All parts read their own results from here.
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic } from './run-record.mjs';
import { isDate } from './schema.mjs';

export const STATS_DIR = fileURLToPath(new URL('../stats/', import.meta.url));

// metric -> unit. "money" values are in the currency named by dims.currency. "level" metrics are a state
// on a day (a rating), so they are never added up across days.
const m = (unit, level = false) => Object.freeze({ unit, level });
export const METRICS = Object.freeze({
  'sales.units': m('count'), 'sales.downloads': m('count'), 'sales.refunds': m('count'),
  'sales.proceeds': m('money'), 'iap.units': m('count'), 'iap.proceeds': m('money'), 'payout.final': m('money'),
  'page.views': m('count'), 'page.buyers': m('count'),
  'rating.average': m('stars', true), 'rating.count': m('count', true),
  'crash.count': m('count'), 'crash.rate': m('share', true), 'play.sessions': m('count'), 'play.users': m('count'),
  'play.events': m('count'),
  'ads.spend': m('money'), 'ads.impressions': m('count'), 'ads.clicks': m('count'), 'ads.buyers': m('count'),
  'site.visits': m('count'), 'site.storeClicks': m('count'),
  'post.views': m('count', true), 'post.watchSeconds': m('seconds', true), 'post.likes': m('count', true),
  'post.comments': m('count', true), 'post.shares': m('count', true), 'post.follows': m('count', true),
  'tagged.views': m('count'), 'tagged.buyers': m('count'),
});

const KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;
export function appKey(name) {
  const key = String(name).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
  if (!KEY.test(key)) throw new Error(`no folder name can be made from "${name}"`);
  return key;
}

function checkKey(key) {
  if (!KEY.test(key ?? '')) throw new Error(`not an app key: "${key}"`);
  return key;
}

function readJson(file, missing) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return missing;
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
}

const sorted = (dims = {}) => Object.fromEntries(Object.keys(dims).sort().map((k) => [k, dims[k]]));
const identity = (n) => JSON.stringify([n.metric, sorted(n.dims), n.source]);

function checkNumber(n) {
  const spec = Object.hasOwn(METRICS, n?.metric ?? '') ? METRICS[n.metric] : null;
  if (!spec) throw new Error(`unknown metric "${n?.metric}"`);
  // a source that gave nothing is left out, never written as 0
  if (typeof n.value !== 'number' || !Number.isFinite(n.value)) throw new Error(`${n.metric}: the value must be a number`);
  if (typeof n.source !== 'string' || n.source === '') throw new Error(`${n.metric}: the source is missing`);
  if (Number.isNaN(Date.parse(n.asOf))) throw new Error(`${n.metric}: asOf (when it was read) is missing`);
  if (spec.unit === 'money' && !/^[A-Z]{3}$/.test(n.dims?.currency ?? '')) throw new Error(`${n.metric}: dims.currency is missing`);
  const { metric, value, source, asOf, estimated = false } = n;
  return { metric, value, dims: sorted(n.dims), source, asOf, estimated };
}

// The apps known to the stats folder: [{key, name, apple?: {id, bundleId}, play?: {packageName}, dir?}].
export function readApps({ root = STATS_DIR } = {}) {
  return readJson(path.join(root, 'apps.json'), []);
}

export function writeApps(apps, { root = STATS_DIR } = {}) {
  const keys = apps.map((a) => checkKey(a.key));
  if (new Set(keys).size !== keys.length) throw new Error('two apps have the same key');
  writeJsonAtomic(path.join(root, 'apps.json'), apps);
}

// The key of a profile's app: matched by store id, else made from its name.
export function keyForProfile(profile, { root = STATS_DIR } = {}) {
  const known = readApps({ root }).find((a) => (
    (a.apple?.bundleId && a.apple.bundleId === profile.ids.bundleId)
    || (a.play?.packageName && a.play.packageName === profile.ids.packageName)
  ));
  return known?.key ?? appKey(profile.name);
}

// Adds numbers to a day. The same metric, dims and source replaces what was there: stores correct
// themselves for days afterwards.
export function putNumbers(key, date, numbers, { root = STATS_DIR } = {}) {
  checkKey(key);
  if (!isDate(date)) throw new Error(`not a date: "${date}"`);
  const fresh = numbers.map(checkNumber);
  const file = path.join(root, key, `${date}.json`);
  const day = readJson(file, { app: key, date, numbers: [] });
  const byId = new Map(day.numbers.map((n) => [identity(n), n]));
  for (const n of fresh) byId.set(identity(n), n);
  mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomic(file, { app: key, date, numbers: [...byId.values()] });
  return fresh.length;
}

const fits = (dims, wanted) => Object.entries(wanted).every(([k, v]) => dims[k] === v);

// Every number that fits, oldest first, each with its date.
export function readNumbers(key, { from, to, metric, dims = {}, source, root = STATS_DIR } = {}) {
  checkKey(key);
  let names;
  try {
    names = readdirSync(path.join(root, key));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names.filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort()
    .map((n) => n.slice(0, 10))
    .filter((d) => (from === undefined || d >= from) && (to === undefined || d <= to))
    .flatMap((date) => readJson(path.join(root, key, `${date}.json`)).numbers.map((n) => ({ date, ...n })))
    .filter((n) => (metric === undefined || n.metric === metric) && (source === undefined || n.source === source) && fits(n.dims, dims));
}

// {value, days, from, to, asOf, estimated, sources} or null when nothing was collected: no data is not 0.
// Money needs a currency in dims, so that two currencies are never added.
export function total(key, metric, options = {}) {
  const spec = METRICS[metric];
  if (!spec) throw new Error(`unknown metric "${metric}"`);
  if (spec.level) throw new Error(`${metric} is a state on a day; use latest()`);
  if (spec.unit === 'money' && !options.dims?.currency) throw new Error(`${metric}: name the currency`);
  const found = readNumbers(key, { ...options, metric });
  if (found.length === 0) return null;
  return {
    value: Number(found.reduce((sum, n) => sum + n.value, 0).toFixed(6)),
    days: new Set(found.map((n) => n.date)).size,
    from: found[0].date,
    to: found.at(-1).date,
    asOf: found.map((n) => n.asOf).sort().at(-1),
    estimated: found.some((n) => n.estimated),
    sources: [...new Set(found.map((n) => n.source))],
  };
}

export function latest(key, metric, options = {}) {
  return readNumbers(key, { ...options, metric }).at(-1) ?? null;
}

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
