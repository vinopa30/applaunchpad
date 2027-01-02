// The collected numbers as the page shows them. Nothing here knows HTML. Two rules run through it: what
// was never read is null, never 0, and every value carries where it came from and up to which day.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { report } from '../learnings.mjs';
import { partDir } from '../paths.mjs';
import { priceSummary } from '../price.mjs';
import { loadProfile } from '../profile.mjs';
import { addDays, readApps, readNumbers } from '../stats.mjs';
import { IMPORTS, PLATFORMS, isOn, loadConfig, sourceName } from './config.mjs';
import { UNMATCHED } from './days.mjs';
import { readReviews } from './reviews.mjs';
import { days, health, readState } from './state.mjs';

export const PERIODS = Object.freeze({ week: 7, month: 30, all: null });
const STORES = ['apple', 'play'];
// The steps whose days say "read, and nothing was there". Only the sales reports are about the whole
// account. Page views and installs come per app and leave small counts out, so a day without them is not 0.
const READ_BY = {
  apple: { sales: ['appstore/sales'], downloads: ['appstore/sales'], pages: [] },
  play: { sales: ['play/sales'], downloads: [], pages: [] },
};
const SAYS = {
  apple: { sales: 'App Store sales report', downloads: 'App Store sales report', pages: 'App Store page views report' },
  play: { sales: 'Google Play sales report', downloads: 'Google Play installs report', pages: 'Google Play store page report' },
};
const KIND = {
  'sales.units': 'sales', 'sales.proceeds': 'sales', 'sales.refunds': 'sales', 'iap.units': 'sales', 'iap.proceeds': 'sales', 'sales.downloads': 'downloads',
  'page.views': 'pages', 'page.buyers': 'pages',
};

const round = (n) => Number(n.toFixed(6));
const newest = (list) => list.filter(Boolean).sort().at(-1) ?? null;
const unique = (list) => [...new Set(list)];

// What a list of numbers adds up to, or null for an empty list.
function add(numbers, window) {
  if (numbers.length === 0) return null;
  return {
    value: round(numbers.reduce((sum, n) => sum + n.value, 0)), ...window,
    estimated: numbers.some((n) => n.estimated), sources: unique(numbers.map((n) => n.source)), asOf: newest(numbers.map((n) => n.asOf)),
  };
}

const windowOf = (end, length, first) => ({ from: length === null ? first : addDays(end, 1 - length), to: end });
// how many days of a period were never read
const unread = (read, w) => days(w.from, w.to).filter((d) => !read.has(d)).length;
const inside = (n, w) => n.date >= w.from && n.date <= w.to;

// {value, missing}: the sum of the parts that are known, and the names of those that are not.
function addParts(parts) {
  const known = Object.entries(parts).filter(([, v]) => v !== null);
  return known.length === 0 ? null : { value: round(known.reduce((s, [, v]) => s + v.value, 0)), missing: Object.keys(parts).filter((k) => parts[k] === null) };
}

function storeView(store, all, state, config) {
  const mine = all.filter((n) => n.dims.store === store);
  const steps = (kind) => READ_BY[store][kind].map((s) => state.steps[s]).filter(Boolean);
  const read = (kind) => unique(steps(kind).flatMap((s) => s.covered ?? [])).sort();
  const daysRead = { sales: read('sales'), downloads: read('downloads'), pages: read('pages') };
  const asOf = (kind) => newest(steps(kind).map((s) => s.lastOk));

  const sums = (metric, pick = () => true) => {
    const kind = KIND[metric];
    const list = mine.filter((n) => n.metric === metric && pick(n));
    const end = newest([...daysRead[kind], ...list.map((n) => n.date)]);
    const first = [...daysRead[kind], ...list.map((n) => n.date)].sort()[0];
    const known = new Set([...daysRead[kind], ...list.map((n) => n.date)]);
    return Object.fromEntries(Object.entries(PERIODS).map(([name, length]) => {
      if (end === null) return [name, null];
      const w = windowOf(end, length, first);
      w.unread = unread(known, w);
      const found = add(list.filter((n) => inside(n, w)), w);
      if (found) return [name, found];
      // a day that was read and has no row is a true 0; days never read are not
      const wasRead = daysRead[kind].some((d) => d >= w.from && d <= w.to);
      return [name, wasRead ? { value: 0, ...w, estimated: false, sources: [SAYS[store][kind]], asOf: asOf(kind) } : null];
    }));
  };
  const byCurrency = (metric) => {
    const codes = unique(mine.filter((n) => n.metric === metric).map((n) => n.dims.currency));
    return codes.map((currency) => ({ currency, ...sums(metric, (n) => n.dims.currency === currency) }))
      .sort((a, b) => (b.all?.value ?? 0) - (a.all?.value ?? 0));
  };
  const has = (metric) => mine.some((n) => n.metric === metric);
  const ratings = ['rating.average', 'rating.count'].flatMap((metric) => {
    const last = new Map();
    for (const n of mine.filter((x) => x.metric === metric)) last.set(n.dims.country ?? '', n);
    return [...last.values()];
  });
  const places = unique(ratings.map((n) => n.dims.country ?? ''));
  return {
    store, has,
    on: isOn(config, store === 'apple' ? 'appstore' : 'play'),
    units: sums('sales.units'), downloads: sums('sales.downloads'), refunds: sums('sales.refunds', (n) => n.dims.kind !== 'iap'),
    proceeds: byCurrency('sales.proceeds'), iap: byCurrency('iap.proceeds'), iapUnits: has('iap.units') ? sums('iap.units') : null, payouts: payouts(mine),
    views: sums('page.views'), buyers: sums('page.buyers'),
    ratings: places.map((country) => {
      const of = (metric) => ratings.find((n) => n.metric === metric && (n.dims.country ?? '') === country) ?? null;
      return { country, average: of('rating.average'), count: of('rating.count') };
    }).filter((r) => r.average),
    daysRead,
  };
}

// The closed months as the store paid them out, newest last.
const payouts = (mine) => mine.filter((n) => n.metric === 'payout.final').map((n) => ({ to: n.date, currency: n.dims.currency, value: n.value, source: n.source, asOf: n.asOf }));

// What one sale may cost: at the largest and at the smallest store cut. null without a price over 0.
export function breakEven(profile) {
  if (!profile) return null;
  const nets = priceSummary(profile).lines.filter((l) => l.id === 'app').map((l) => ({ cut: l.cut, net: l.net })).sort((a, b) => a.net - b.net);
  return nets.length === 0 ? null : { currency: profile.price.currency, low: nets[0], high: nets.at(-1) };
}

// under: earns at every store cut. near: only at the smaller cut. over: loses. null: cannot be compared.
export function marker(cost, currency, even) {
  if (!even || even.currency !== currency || cost === null) return null;
  if (cost <= even.low.net) return 'under';
  return cost <= even.high.net ? 'near' : 'over';
}

const lower = (text) => String(text ?? '').toLowerCase();

function costView(spend, buyers, currency, even) {
  if (!spend) return { spend: null, buyers, cost: null, mark: null };
  const cost = buyers && buyers.value > 0 ? round(spend.value / buyers.value) : null;
  // money gone without a single buyer is over once it passes what a sale brings
  const none = buyers?.value === 0 && even?.currency === currency && spend.value > even.high.net;
  return { spend, buyers, cost, mark: cost === null ? (none ? 'over' : null) : marker(cost, currency, even) };
}

function adsView(all, state, even) {
  const ads = all.filter((n) => n.metric.startsWith('ads.'));
  const tagged = all.filter((n) => n.metric === 'tagged.buyers');
  const platforms = unique(ads.map((n) => n.dims.platform)).map((platform) => {
    const mine = ads.filter((n) => n.dims.platform === platform);
    const covered = Object.values(state.steps).filter((s) => s.source === platform).flatMap((s) => s.covered ?? []);
    const end = newest([...covered, ...mine.map((n) => n.date)]);
    const counts = mine.some((n) => n.metric === 'ads.buyers');
    const names = new Set(mine.flatMap((n) => [lower(n.dims.campaign), lower(n.dims.ad)]).filter(Boolean));
    // a platform that cannot count buyers itself: the stores count them by the tag in the ad's link
    const buyersOf = (w, pick, tags) => {
      const own = add(mine.filter((n) => n.metric === 'ads.buyers' && inside(n, w) && pick(n)), w);
      if (counts) return own;
      const found = add(tagged.filter((n) => inside(n, w) && tags.has(lower(n.dims.campaign))), w);
      return found && { ...found, byTag: true };
    };
    const currencies = unique(mine.filter((n) => n.metric === 'ads.spend').map((n) => n.dims.currency));
    const period = (length) => {
      const w = windowOf(end, length, null);
      return currencies.map((currency) => {
        const spend = add(mine.filter((n) => n.metric === 'ads.spend' && n.dims.currency === currency && inside(n, w)), w);
        // buyers carry no currency, so with two of them a cost per buyer would be made up
        const buyers = currencies.length === 1 ? buyersOf(w, () => true, names) : null;
        return { currency, ...costView(spend, buyers, currency, even) };
      });
    };
    const w = windowOf(end, PERIODS.month, null);
    const nameOf = (n) => n.dims.ad ?? n.dims.campaign;
    const each = currencies.length !== 1 ? [] : unique(mine.map((n) => JSON.stringify([n.dims.campaign, n.dims.ad ?? null]))).map((id) => {
      const [campaign, ad] = JSON.parse(id);
      const pick = (n) => n.dims.campaign === campaign && (n.dims.ad ?? null) === ad;
      const spend = add(mine.filter((n) => n.metric === 'ads.spend' && inside(n, w) && pick(n)), w);
      const clicks = add(mine.filter((n) => n.metric === 'ads.clicks' && inside(n, w) && pick(n)), w);
      return { platform, name: nameOf({ dims: { campaign, ad: ad ?? undefined } }), campaign, currency: currencies[0], clicks, ...costView(spend, buyersOf(w, pick, new Set([lower(ad ?? campaign)])), currencies[0], even) };
    }).filter((a) => a.spend);
    return { platform, name: PLATFORMS[platform] ?? platform, end, week: period(PERIODS.week), month: period(PERIODS.month), each };
  });
  const list = platforms.flatMap((p) => p.each);
  const ranked = list.filter((a) => a.cost !== null).sort((a, b) => a.cost - b.cost);
  const oneCurrency = unique(ranked.map((a) => a.currency)).length === 1;
  // spend that brought nobody is worse than any cost per buyer
  const nobody = list.filter((a) => a.buyers?.value === 0 && a.spend.value > 0).sort((a, b) => b.spend.value - a.spend.value)[0];
  const best = oneCurrency ? ranked[0] : null;
  const worst = nobody ?? (oneCurrency && ranked.length > 1 ? ranked.at(-1) : null);
  const total = (name) => unique(platforms.flatMap((p) => p[name].map((c) => c.currency))).map((currency) => ({
    currency, value: round(platforms.flatMap((p) => p[name]).filter((c) => c.currency === currency && c.spend).reduce((s, c) => s + c.spend.value, 0)),
  }));
  return { platforms, best, worst, total: { week: total('week'), month: total('month') }, tags: tagsView(all) };
}

// Store visits and buyers per campaign tag, 30 days to the newest day there is.
function tagsView(all) {
  const mine = all.filter((n) => n.metric.startsWith('tagged.'));
  const end = newest(mine.map((n) => n.date));
  if (end === null) return [];
  const w = windowOf(end, PERIODS.month, null);
  return unique(mine.filter((n) => inside(n, w)).map((n) => n.dims.campaign)).map((tag) => {
    const of = (metric) => add(mine.filter((n) => n.metric === metric && n.dims.campaign === tag && inside(n, w)), w);
    return { tag, views: of('tagged.views'), buyers: of('tagged.buyers') };
  }).sort((a, b) => (b.views?.value ?? 0) - (a.views?.value ?? 0)).slice(0, 10);
}

// All ad spend over all sales, for the 30 days that every store and every platform has been read for.
function blended(all, stores, ads, even, sold) {
  const metric = sold ? 'sales.units' : 'sales.downloads';
  const ends = [...stores.map((s) => newest([...s.daysRead[sold ? 'sales' : 'downloads'], ...all.filter((n) => n.metric === metric && n.dims.store === s.store).map((n) => n.date)])), ...ads.platforms.map((p) => p.end)];
  if (ads.platforms.length === 0 || ends.length === ads.platforms.length || ends.includes(null)) return null;
  const w = windowOf(ends.sort()[0], PERIODS.month, null);
  const spend = all.filter((n) => n.metric === 'ads.spend' && inside(n, w));
  const currencies = unique(spend.map((n) => n.dims.currency));
  const sales = all.filter((n) => n.metric === metric && inside(n, w));
  if (currencies.length !== 1 || sales.length === 0) return null;
  return { currency: currencies[0], ...costView(add(spend, w), add(sales, w), currencies[0], even) };
}

function trend(all, stores, sold) {
  const metric = sold ? 'sales.units' : 'sales.downloads';
  const read = (s) => s.daysRead[sold ? 'sales' : 'downloads'];
  const ends = stores.map((s) => newest([...read(s), ...all.filter((n) => n.metric === metric && n.dims.store === s.store).map((n) => n.date)])).filter(Boolean);
  if (ends.length === 0) return [];
  // stores report at different speeds: past the slower one the sum would only seem to fall
  const end = ends.sort()[0];
  return days(addDays(end, -29), end).map((date) => {
    const found = all.filter((n) => n.date === date && n.metric === metric);
    const wasRead = stores.some((s) => read(s).includes(date));
    return { date, value: found.length > 0 ? round(found.reduce((s, n) => s + n.value, 0)) : wasRead ? 0 : null };
  });
}

function postsView(all) {
  const last = new Map();
  for (const n of all.filter((x) => x.metric.startsWith('post.'))) last.set(JSON.stringify([n.dims.channel, n.dims.post, n.metric]), n);
  const numbers = [...last.values()];
  return unique(numbers.map((n) => n.dims.channel ?? 'unknown channel')).map((channel) => {
    const mine = numbers.filter((n) => (n.dims.channel ?? 'unknown channel') === channel);
    const of = (metric) => add(mine.filter((n) => n.metric === metric), {});
    const views = mine.filter((n) => n.metric === 'post.views').sort((a, b) => b.value - a.value);
    return { channel, posts: unique(mine.map((n) => n.dims.post)).length, views: of('post.views'), likes: of('post.likes'), comments: of('post.comments'), follows: of('post.follows'), best: views[0] ? { post: views[0].dims.post, views: views[0].value } : null, asOf: newest(mine.map((n) => n.asOf)) };
  });
}

function siteView(all) {
  const mine = all.filter((n) => n.metric.startsWith('site.'));
  const end = newest(mine.map((n) => n.date));
  if (end === null) return null;
  const of = (metric) => Object.fromEntries(Object.entries(PERIODS).map(([name, length]) => {
    const w = windowOf(end, length, mine[0].date);
    return [name, add(mine.filter((n) => n.metric === metric && inside(n, w)), w)];
  }));
  return { visits: of('site.visits'), clicks: of('site.storeClicks') };
}

const LEVELS = ['ok', 'soon', 'late'];
const rank = (level) => (level === null ? 0.5 : LEVELS.indexOf(level));

// A panel another part writes: [{title, value, note, level}]. null without a file. What does not fit that
// shape is counted, so that a broken file is not taken for "nothing due".
export function readPanel(file) {
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return { rows: [], problem: 'this file cannot be read' };
  }
  if (!Array.isArray(value)) return { rows: [], problem: 'this file is not a list' };
  const fits = value.filter((r) => typeof r?.title === 'string');
  const text = (v) => (['string', 'number'].includes(typeof v) ? String(v) : '');
  return {
    rows: fits.map((r) => ({ title: r.title, value: text(r.value), note: text(r.note), level: r.known === false ? null : LEVELS.includes(r.level) ? r.level : null }))
      // what nobody knows is no alarm, but it is a question, so it stands before what is fine
      .sort((a, b) => rank(b.level) - rank(a.level)),
    problem: fits.length < value.length ? `${value.length - fits.length} entries cannot be read` : null,
  };
}

function folderView(dir) {
  const out = { profile: null, learnings: [], renewals: null, tests: null, problems: [] };
  if (!dir) return out;
  const attempt = (what, fn) => {
    try {
      fn();
    } catch {
      out.problems.push(`${what} cannot be read`);
    }
  };
  attempt('the app\'s profile', () => { out.profile = loadProfile(dir); });
  attempt('the learnings', () => { out.learnings = report(dir).sections; });
  out.renewals = readPanel(path.join(partDir(dir, 'upkeep'), 'calendar.json'));
  out.tests = readPanel(path.join(partDir(dir, 'tests'), 'panel.json'));
  return out;
}

function appView(app, root, state, config) {
  const all = readNumbers(app.key, { root });
  const folder = folderView(app.dir);
  const even = breakEven(folder.profile);
  const stores = STORES.filter((s) => app[s] || all.some((n) => n.dims.store === s)).map((s) => storeView(s, all, state, config));
  const sold = stores.some((s) => s.has('sales.units')) || even !== null;
  const downloads = stores.some((s) => s.has('sales.downloads'));
  const both = (field) => Object.fromEntries(Object.keys(PERIODS).map((p) => [p, addParts(Object.fromEntries(stores.map((s) => [s.store, s[field][p]])))]));
  const ads = adsView(all, state, even);
  return {
    key: app.key, name: app.name, stores, sold, downloads: downloads || !sold,
    totals: { units: both('units'), downloads: both('downloads') },
    even, ads, blended: blended(all, stores, ads, even, sold), trend: trend(all, stores, sold),
    reviews: readReviews(root, app.key).slice(0, 5), posts: postsView(all), site: siteView(all),
    learnings: folder.learnings, renewals: folder.renewals, tests: folder.tests, problems: folder.problems, hasFolder: Boolean(app.dir),
  };
}

function sourcesView(state, config, byApp, today) {
  const steps = Object.entries(state.steps).filter(([, s]) => isOn(config, s.source)).map(([id, s]) => ({
    id, source: sourceName(s.source), label: s.label, newest: s.covered?.at(-1) ?? null, lastOk: s.lastOk ?? null, error: s.error ?? null, notes: s.notes ?? [], ...health(s, today),
  }));
  const imports = Object.entries(IMPORTS).map(([id, name]) => {
    const mine = byApp.flat().filter((n) => n.dims.platform === id);
    return { id, source: name, label: 'Ads, from a file', newest: newest(mine.map((n) => n.date)), lastOk: newest(mine.map((n) => n.asOf)), error: null, notes: [], state: 'ok', why: '' };
  }).filter((s) => s.newest);
  return [...steps, ...imports];
}

export function buildView(root, { today, now = new Date() } = {}) {
  const config = loadConfig(root);
  const state = readState(root);
  const list = readApps({ root });
  const apps = list.map((a) => appView(a, root, state, config)).sort((a, b) => (
    (b.totals.units.month?.value ?? 0) + (b.totals.downloads.month?.value ?? 0) - (a.totals.units.month?.value ?? 0) - (a.totals.downloads.month?.value ?? 0) || (a.name < b.name ? -1 : 1)
  ));
  const loose = readNumbers(UNMATCHED, { root });
  return {
    madeAt: now.toISOString(), today, sample: state.demo === true, apps,
    unmatched: loose.length > 0 ? adsView(loose, state, null) : null,
    sources: sourcesView(state, config, [...list.map((a) => readNumbers(a.key, { root })), loose], today),
    anyOn: Object.keys(config.sources).some((s) => isOn(config, s)),
  };
}
