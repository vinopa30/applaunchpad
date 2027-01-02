// App Store Connect: sales and trends, closed months, page views, reviews; and the public rating.
//   https://developer.apple.com/documentation/appstoreconnectapi/get-v1-salesreports
//   https://developer.apple.com/help/app-store-connect/reference/reporting/summary-sales-report
//   https://developer.apple.com/help/app-store-connect/reference/reporting/product-type-identifiers
//   https://developer.apple.com/documentation/appstoreconnectapi/downloading-analytics-reports
// A day is a day in Pacific Time. Daily reports come the next day and are kept for one year.
import { addDays } from '../stats.mjs';
import { appleToken } from '../store-auth.mjs';
import { closeDays, putDay, tally } from './days.mjs';
import { day, number, table, textOf } from './files.mjs';
import { addReviews } from './reviews.mjs';
import { wantedDays } from './state.mjs';

const HOST = 'api.appstoreconnect.apple.com';
const API = `https://${HOST}/v1`;
const YEAR = 365;

// Product types. Re-downloads (3...), updates (7...) and restored purchases (IA3) are not sales.
const APP = new Set(['1', '1-B', '1F', '1T', '1E', '1EP', '1EU', 'F1', 'F1-B']);
const IAP = new Set(['IA1', 'IA1-M', 'FI1', 'IA9', 'IA9-M', 'IAY', 'IAY-M', 'IAC', 'IAC-M']);
const NOT_A_SALE = /^(3|7|F3|F7|IA3)/;

const SALES = 'App Store sales report';
const TSV = {
  sku: 'SKU', title: 'Title', type: 'Product Type Identifier', units: 'Units', proceeds: 'Developer Proceeds', begin: 'Begin Date',
  country: 'Country Code', currency: 'Currency of Proceeds', id: 'Apple Identifier', price: 'Customer Price', parent: 'Parent Identifier',
};

// One day's sales report as numbers per app. Refunds are rows with negative units.
export function salesNumbers(text, { date, apps, asOf, closed = false, products = {} }) {
  const sums = tally(SALES, asOf);
  const notes = new Set();
  for (const r of table(text, { columns: TSV, separator: '\t', name: 'the sales report' })) {
    if (day(r.begin, { us: true }) !== date) throw new Error(`the sales report for ${date} has a row for ${r.begin}`);
    if (NOT_A_SALE.test(r.type)) continue;
    const units = number(r.units);
    const each = number(r.proceeds);
    if (units === null || each === null) throw new Error(`the sales report for ${date} has a row without units or proceeds`);
    const inApp = IAP.has(r.type);
    if (!inApp && !APP.has(r.type)) { notes.add(`product type "${r.type}" is not known and not counted`); continue; }
    const key = inApp ? apps.bySku(r.parent) : apps.keyOf('apple', { id: r.id, sku: r.sku, name: r.title });
    if (key === null) { notes.add(`an in-app purchase belongs to the app with SKU "${r.parent}", which is not known; its income is missing`); continue; }
    if (inApp) products[r.id] = key;
    const where = { store: 'apple', ...(r.country ? { country: r.country } : {}) };
    if (units < 0) sums.add(key, 'sales.refunds', { ...where, kind: inApp ? 'iap' : 'app' }, -units);
    else if (inApp) sums.add(key, 'iap.units', where, units);
    // a paid app given away with a code costs 0 and is a download, not a sale
    else sums.add(key, number(r.price) ? 'sales.units' : 'sales.downloads', where, units);
    if (each !== 0) {
      const dims = { store: 'apple', currency: r.currency };
      sums.add(key, inApp ? 'iap.proceeds' : 'sales.proceeds', dims, Math.sign(units) * Math.abs(units * each), !closed);
    }
  }
  return { byApp: sums.byApp(), notes: [...notes] };
}

const said = (err) => JSON.stringify(err.body ?? '');

async function sales(ctx, step, api) {
  const wanted = wantedDays(step, { ...ctx, back: YEAR, again: 5 });
  const notReady = [];
  for (const date of wanted) {
    const query = new URLSearchParams({
      'filter[frequency]': 'DAILY', 'filter[reportType]': 'SALES', 'filter[reportSubType]': 'SUMMARY', 'filter[version]': '1_0',
      'filter[vendorNumber]': ctx.config.vendor, 'filter[reportDate]': date,
    });
    let body;
    try {
      ({ body } = await api.get(`${API}/salesReports?${query}`, { raw: true }));
    } catch (err) {
      if (err.status !== 404) throw err;
      // UNCONFIRMED: Apple's pages do not say how "nothing sold" and "not ready" are told apart. Only the
      // words "no sales" count as a day with nothing sold; every other 404 stays a day without data.
      if (/no sales/i.test(said(err))) {
        putDay(date, SALES, new Map(), { root: ctx.root });
        step.cover(date);
      } else if (date < addDays(ctx.today, -30)) step.leave(date);
      else notReady.push(date);
      continue;
    }
    const closed = (ctx.state.closed ?? []).some((m) => date >= m.from && date <= m.to);
    const { byApp, notes } = salesNumbers(textOf(body), { date, apps: ctx.apps, asOf: ctx.asOf, closed, products: ctx.state.appleProducts ??= {} });
    putDay(date, SALES, byApp, { root: ctx.root });
    notes.forEach((n) => step.note(n));
    step.cover(date);
  }
  if (notReady.length > 0) step.note(`no report yet for ${notReady.length > 3 ? `${notReady.length} days, the newest ` : ''}${notReady.slice(-3).join(', ')}`);
}

const FINANCE = 'App Store financial report';

// The fiscal month whose report covers most of a calendar month: Apple's year begins about 1 October.
export function fiscalMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return m >= 10 ? `${y + 1}-${String(m - 9).padStart(2, '0')}` : `${y}-${String(m + 3).padStart(2, '0')}`;
}

export function financeNumbers(text, { products, apps, asOf }) {
  const lines = text.split(/\r?\n/);
  const start = Math.max(0, lines.findIndex((l) => /\bExtended Partner Share\b/.test(l)));
  const rows = table(text, {
    separator: '\t', start, name: 'the financial report',
    columns: { from: 'Start Date', to: 'End Date', id: 'Apple Identifier', share: 'Extended Partner Share', currency: 'Partner Share Currency', kind: 'Sale or Return' },
  }).filter((r) => day(r.from, { us: true })); // the totals below the rows have no date
  if (rows.length === 0) return null;
  const from = rows.map((r) => day(r.from, { us: true })).sort()[0];
  const to = rows.map((r) => day(r.to, { us: true })).sort().at(-1);
  const sums = tally(FINANCE, asOf);
  let unknown = 0;
  for (const r of rows) {
    const share = number(r.share);
    if (share === null) throw new Error('the financial report has a row without an amount');
    const key = apps.apps.find((a) => a.apple?.id === r.id)?.key ?? products[r.id];
    if (!key) { unknown += 1; continue; }
    sums.add(key, 'payout.final', { store: 'apple', currency: r.currency }, r.kind === 'R' ? -Math.abs(share) : share);
  }
  return { from, to, byApp: sums.byApp(), unknown };
}

// The months Apple has closed: their proceeds stop being estimates. Needs a key with the Finance role.
async function months(ctx, step, api) {
  const closed = ctx.state.closed ??= [];
  const month = ctx.today.slice(0, 7);
  for (let back = 13; back >= 1; back -= 1) {
    const d = new Date(`${month}-15T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - back);
    const name = fiscalMonth(d.toISOString().slice(0, 7));
    if (closed.some((m) => m.name === name)) continue;
    const query = new URLSearchParams({
      'filter[regionCode]': 'ZZ', 'filter[reportDate]': name, 'filter[reportType]': 'FINANCIAL', 'filter[vendorNumber]': ctx.config.vendor,
    });
    let body;
    try {
      ({ body } = await api.get(`${API}/financeReports?${query}`, { raw: true }));
    } catch (err) {
      if (err.status === 404) continue; // not closed yet, or nothing was sold in it
      if (err.status === 403) {
        // the owner's choice of role, not a fault: the sales still come in
        step.note('the key has no Finance role, so the App Store proceeds stay estimates');
        return;
      }
      throw err;
    }
    const read = financeNumbers(textOf(body), { products: ctx.state.appleProducts ?? {}, apps: ctx.apps, asOf: ctx.asOf });
    if (!read) continue;
    putDay(read.to, FINANCE, read.byApp, { root: ctx.root });
    closeDays(SALES, read.from, read.to, { root: ctx.root });
    closed.push({ name, from: read.from, to: read.to });
    if (read.unknown > 0) step.note(`${read.unknown} rows of the month ending ${read.to} are for products no app is known for`);
  }
}

async function pages(api, first) {
  const out = [];
  for (let url = first; url; ) {
    const { body } = await api.get(url);
    out.push(...(body.data ?? []));
    url = body.links?.next;
  }
  return out;
}

// Which analytics reports are read. Apple's page names them with and without "App Store" in front.
const REPORTS = [
  { name: /^App Store Discovery and Engagement( Standard)?$/, source: 'App Store page views report', read: viewRows },
  { name: /^App( Store)? Downloads( Standard)?$/, source: 'App Store downloads report', read: buyerRows },
  { name: /^App Store Discovery and Engagement Detailed$/, source: 'App Store page views report, by campaign', read: taggedViews },
  { name: /^App( Store)? Downloads Detailed$/, source: 'App Store downloads report, by campaign', read: taggedBuyers },
];
const VIEWS = { date: 'Date', event: 'Event', page: 'Page Type', unique: 'Unique Counts' };
const DOWNLOADS = { date: 'Date', kind: 'Download Type', page: 'Page Type', count: 'Counts' };
const at = (r, metric, value, dims = {}) => ({ date: day(r.date), metric, value: number(value), dims: { store: 'apple', ...dims } });

// People who saw the product page, and the first-time downloads made on it: together the share that buys.
function viewRows(text) {
  return table(text, { columns: VIEWS, name: 'the page views report' })
    .filter((r) => /^page view$/i.test(r.event) && /^product page$/i.test(r.page)).map((r) => at(r, 'page.views', r.unique));
}
function buyerRows(text) {
  return table(text, { columns: DOWNLOADS, name: 'the downloads report' })
    .filter((r) => /^first-time download$/i.test(r.kind) && /^product page$/i.test(r.page)).map((r) => at(r, 'page.buyers', r.count));
}
function taggedViews(text) {
  return table(text, { columns: { ...VIEWS, campaign: 'Campaign' }, name: 'the page views report' })
    .filter((r) => r.campaign !== '' && /^page view$/i.test(r.event)).map((r) => at(r, 'tagged.views', r.unique, { campaign: r.campaign }));
}
function taggedBuyers(text) {
  return table(text, { columns: { ...DOWNLOADS, campaign: 'Campaign' }, name: 'the downloads report' })
    .filter((r) => r.campaign !== '' && /^first-time download$/i.test(r.kind)).map((r) => at(r, 'tagged.buyers', r.count, { campaign: r.campaign }));
}

async function segment(ctx, url) {
  // UNCONFIRMED: Apple's pages do not name the host of the files. Its own answer gives the address; it is
  // followed only to Apple or to Amazon's storage, and without the sign-in.
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'https:' || !/(^|\.)(apple\.com|amazonaws\.com)$/.test(hostname)) throw new Error(`the report file is on an unexpected host (${hostname})`);
  return textOf((await ctx.open([hostname]).get(url, { raw: true })).body);
}

async function analytics(ctx, step, api) {
  const from = ctx.since ?? (step.covered.length > 0 ? addDays(ctx.today, -7) : addDays(ctx.today, -35));
  const without = [];
  for (const app of ctx.apps.apps.filter((a) => a.apple?.id)) {
    const requests = await pages(api, `${API}/apps/${app.apple.id}/analyticsReportRequests?filter[accessType]=ONGOING`);
    const request = requests.find((r) => r.attributes?.stoppedDueToInactivity !== true);
    if (!request) { without.push(app.name); continue; }
    const reports = await pages(api, `${API}/analyticsReportRequests/${request.id}/reports?limit=200`);
    for (const { name, source, read } of REPORTS) {
      const report = reports.find((r) => name.test(r.attributes?.name ?? ''));
      if (!report) continue;
      const instances = (await pages(api, `${API}/analyticsReports/${report.id}/instances?filter[granularity]=DAILY&limit=200`))
        .filter((i) => i.attributes.processingDate >= from)
        .sort((a, b) => (a.attributes.processingDate < b.attributes.processingDate ? -1 : 1));
      // a later file replaces an earlier one for the dates it speaks of; the two are never added
      for (const instance of instances) {
        const byDate = new Map();
        for (const s of await pages(api, `${API}/analyticsReportInstances/${instance.id}/segments`)) {
          const text = await segment(ctx, s.attributes.url);
          for (const date of table(text, { columns: { date: 'Date' } }).map((r) => day(r.date))) if (date && !byDate.has(date)) byDate.set(date, tally(source, ctx.asOf));
          for (const r of read(text)) if (r.date && r.value !== null) byDate.get(r.date).add(app.key, r.metric, r.dims, r.value);
        }
        for (const [date, sums] of byDate) {
          putDay(date, source, sums.byApp(), { root: ctx.root, only: [app.key] });
          step.cover(date);
        }
      }
    }
  }
  if (without.length > 0) step.note(`Apple makes no page view reports yet for ${without.join(', ')}: they have to be asked for once (see the command file)`);
}

async function reviews(ctx, step, api) {
  for (const app of ctx.apps.apps.filter((a) => a.apple?.id)) {
    const { body } = await api.get(`${API}/apps/${app.apple.id}/customerReviews?sort=-createdDate&limit=50`);
    addReviews(ctx.root, app.key, 'apple', (body.data ?? []).map(({ id, attributes: a }) => ({
      id, at: a.createdDate, stars: a.rating, title: a.title ?? '', text: a.body ?? '', from: a.territory ?? '',
    })));
  }
}

const RATINGS = 'App Store public page';

// App Store Connect's API gives reviews but no average. The public lookup of the store does, per country.
// https://performance-partners.apple.com/search-api
// UNCONFIRMED: that page shows the address, not the two fields averageUserRating and userRatingCount.
async function ratings(ctx, step) {
  const api = ctx.open(['itunes.apple.com']);
  const byId = new Map(ctx.apps.apps.filter((a) => a.apple?.id).map((a) => [String(a.apple.id), a.key]));
  if (byId.size === 0) return;
  const sums = tally(RATINGS, ctx.asOf);
  for (const country of ctx.config.countries ?? ['us']) {
    const { body } = await api.get(`https://itunes.apple.com/lookup?id=${[...byId.keys()].join(',')}&country=${encodeURIComponent(country)}`);
    const list = (typeof body === 'string' ? JSON.parse(body) : body).results ?? [];
    for (const r of list) {
      const key = byId.get(String(r.trackId));
      if (!key || !(r.userRatingCount > 0)) continue; // no ratings yet is not a rating of 0
      const dims = { store: 'apple', country: country.toUpperCase() };
      sums.add(key, 'rating.average', dims, r.averageUserRating);
      sums.add(key, 'rating.count', dims, r.userRatingCount);
    }
  }
  putDay(ctx.today, RATINGS, sums.byApp(), { root: ctx.root });
}

// https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps
export async function appsOnAppStore(api) {
  return (await pages(api, `${API}/apps?limit=200`)).map(({ id, attributes: a }) => ({ id, bundleId: a.bundleId, sku: a.sku, name: a.name }));
}

// The token lasts 15 minutes and a first run is longer, so it is made again in time.
export function openAppStore(ctx, key) {
  let made = null;
  return ctx.open([HOST], () => {
    if (key === null) return {};
    if (!made || Date.now() - made.at > 600_000) made = { at: Date.now(), token: appleToken(key) };
    return { authorization: `Bearer ${made.token}` };
  });
}

export async function collect(ctx, key) {
  const api = openAppStore(ctx, key);
  await ctx.step('sales', 'Sales', (s) => sales(ctx, s, api));
  await ctx.step('months', 'Closed months', (s) => months(ctx, s, api));
  await ctx.step('pages', 'Page views', (s) => analytics(ctx, s, api));
  await ctx.step('reviews', 'Reviews', (s) => reviews(ctx, s, api));
  await ctx.step('ratings', 'Ratings', (s) => ratings(ctx, s));
}
