// Google Play: the report files in the account's storage bucket, and the crash rate.
//   https://support.google.com/googleplay/android-developer/answer/6135870
//   https://developers.google.com/play/developer/reporting/reference/rest
//   https://docs.cloud.google.com/storage/docs/json_api/v1/objects/list
// A day in the sales file is a UTC day; the crash rate goes by Los Angeles time. Files are written for a
// whole month and grow for days, so a month is read again until its earnings file is there.
import { addDays } from '../stats.mjs';
import { googleToken } from '../store-auth.mjs';
import { dimsKey, putDay, tally } from './days.mjs';
import { day, number, table, textOf, unzip } from './files.mjs';
import { addReviews } from './reviews.mjs';
import { days } from './state.mjs';

const STORAGE = 'storage.googleapis.com';
const REPORTING = 'playdeveloperreporting.googleapis.com';
const SCOPES = 'https://www.googleapis.com/auth/devstorage.read_only https://www.googleapis.com/auth/playdeveloperreporting';

export const SALES = 'Google Play sales report';
const PAID_APP = /^paid ?app$/i;
// the help page says "Package ID"; older files say "Product ID"
const PACKAGE = ['Package ID', 'Product ID'];

// One month's estimated sales file, per day: Map date -> sums. `cut` (percent) gives the estimated proceeds;
// without it there are none until the earnings file comes. `file` (the month) stays on every number: a later
// month's file may speak of an earlier day, and must add to it without replacing it.
export function salesDays(text, { apps, asOf, cut, file, paid = {} }) {
  const byDate = new Map();
  const notes = new Set();
  const rows = table(text, {
    name: 'the sales report',
    columns: { date: 'Order Charged Date', status: 'Financial Status', title: 'Product Title', packageName: PACKAGE, type: 'Product Type', currency: 'Currency of Sale', price: 'Item Price', country: 'Country of Buyer' },
  });
  for (const r of rows) {
    const date = day(r.date);
    const price = number(r.price);
    if (!date || price === null) throw new Error('the sales report has a row without a date or a price');
    const isApp = PAID_APP.test(r.type);
    const status = r.status.toLowerCase();
    if (!/^(charged|refund|partial refund)$/.test(status)) { notes.add(`orders marked "${r.status}" are not counted`); continue; }
    if (isApp) paid[r.packageName] = true;
    const key = apps.keyOf('play', { packageName: r.packageName, ...(isApp && r.title ? { name: r.title } : {}) });
    if (!byDate.has(date)) byDate.set(date, tally(SALES, asOf));
    const sums = byDate.get(date);
    const where = { store: 'play', file, ...(r.country ? { country: r.country } : {}) };
    if (status === 'charged') sums.add(key, isApp ? 'sales.units' : 'iap.units', where, 1);
    // a partial refund gives money back, but the buyer keeps the app
    else if (status === 'refund') sums.add(key, 'sales.refunds', { ...where, kind: isApp ? 'app' : 'iap' }, 1);
    if (cut !== undefined && price !== 0) {
      const net = Math.abs(price) * (1 - cut / 100) * (status === 'charged' ? 1 : -1);
      sums.add(key, isApp ? 'sales.proceeds' : 'iap.proceeds', { store: 'play', file, currency: r.currency }, net, true);
    }
  }
  return { byDate, notes: [...notes] };
}

// The closed month: what Google pays, after its fee, in the currency it pays in. Tax rows are the buyer's
// tax, which Google passes on, so charges, fees, refunds and adjustments make the proceeds.
export function earningsDays(text, { apps, asOf, file }) {
  const byDate = new Map();
  const notes = new Set();
  const rows = table(text, {
    name: 'the earnings report',
    columns: { date: 'Transaction Date', type: 'Transaction Type', packageName: PACKAGE, product: 'Product Type', currency: 'Merchant Currency', amount: 'Amount (Merchant Currency)' },
  });
  for (const r of rows) {
    if (/^tax/i.test(r.type)) continue;
    const date = day(r.date);
    const amount = number(r.amount);
    if (!date || amount === null) throw new Error('the earnings report has a row without a date or an amount');
    if (r.packageName === '') { notes.add(`${r.type} of ${r.amount} ${r.currency} names no app and is not in any app's proceeds`); continue; }
    // UNCONFIRMED: Google's page does not say which rows are negative. Fees and refunds lower the
    // proceeds and a refunded fee raises them, whatever sign the file gives.
    const lowers = /^(google fee|charge refund|google fee rebill)$/i.test(r.type);
    const raises = /^(charge|charge rebill|google fee refund)$/i.test(r.type);
    const value = lowers ? -Math.abs(amount) : raises ? Math.abs(amount) : amount;
    if (!byDate.has(date)) byDate.set(date, tally(SALES, asOf));
    const metric = PAID_APP.test(r.product) ? 'sales.proceeds' : 'iap.proceeds';
    const key = apps.keyOf('play', { packageName: r.packageName });
    byDate.get(date).add(key, metric, { store: 'play', file, currency: r.currency }, value);
  }
  return { byDate, notes: [...notes] };
}

const monthOf = (date) => date.slice(0, 7).replace('-', '');

function monthsFrom(from, to) {
  return [...new Set(days(from, to).map(monthOf))];
}

const objectUrl = (bucket, name) => `https://${STORAGE}/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(name)}?alt=media`;

// Every file under a prefix: [{name, updated}].
async function listFiles(ctx, api, prefix) {
  const out = [];
  for (let token; ; ) {
    const query = new URLSearchParams({ prefix, fields: 'nextPageToken,items(name,updated)', maxResults: '1000', ...(token ? { pageToken: token } : {}) });
    const { body } = await api.get(`https://${STORAGE}/storage/v1/b/${encodeURIComponent(ctx.config.bucket)}/o?${query}`);
    out.push(...(body.items ?? []));
    token = body.nextPageToken;
    if (!token) return out;
  }
}

const read = async (ctx, api, name) => (await api.get(objectUrl(ctx.config.bucket, name), { raw: true })).body;
// a zip holds one table, or several parts of it
const unzipped = (body) => unzip(body).filter((f) => f.name.endsWith('.csv')).map((f) => textOf(f.bytes));

// Joins days of numbers, with the same metric and dims added up.
function join(into, byDate, keep = () => true) {
  for (const [date, sums] of byDate) {
    const day = into.get(date) ?? new Map();
    into.set(date, day);
    for (const [key, numbers] of sums.byApp()) {
      const list = day.get(key) ?? [];
      day.set(key, list);
      for (const n of numbers.filter(keep)) {
        const same = list.find((x) => x.metric === n.metric && dimsKey(x.dims) === dimsKey(n.dims));
        if (same) same.value = Number((same.value + n.value).toFixed(6));
        else list.push(n);
      }
    }
  }
}

// The months to read: those with a wanted day, and every month whose books are still open.
function openMonths(ctx, step, closed) {
  const first = ctx.since ?? (step.covered.length > 0 ? addDays(ctx.today, -40) : addDays(ctx.today, -365));
  return monthsFrom(first, ctx.today).filter((m) => ctx.since !== undefined || !closed.includes(m));
}

async function sales(ctx, step, api) {
  const closed = ctx.state.playClosed ??= [];
  const salesFiles = await listFiles(ctx, api, 'sales/');
  const earnings = await listFiles(ctx, api, 'earnings/');
  for (const month of openMonths(ctx, step, closed)) {
    const sold = salesFiles.filter((f) => f.name.startsWith(`sales/salesreport_${month}`));
    const earned = earnings.filter((f) => f.name.startsWith(`earnings/earnings_${month}`));
    if (sold.length === 0 && earned.length === 0) continue;
    const byDate = new Map();
    const options = { apps: ctx.apps, asOf: ctx.asOf, file: month, cut: ctx.config.cutPercent, paid: ctx.state.playPaid ??= {} };
    for (const f of sold) {
      for (const text of unzipped(await read(ctx, api, f.name))) {
        const { byDate: part, notes } = salesDays(text, options);
        // once the earnings are there, the estimate goes: the two are never added
        join(byDate, part, (n) => earned.length === 0 || !n.metric.endsWith('.proceeds'));
        notes.forEach((n) => step.note(n));
      }
    }
    for (const f of earned) {
      for (const text of unzipped(await read(ctx, api, f.name))) {
        const { byDate: part, notes } = earningsDays(text, options);
        join(byDate, part);
        notes.forEach((n) => step.note(n));
      }
    }
    // the file was last written then, so the days well before that are in it, also those with no sale
    const written = sold.map((f) => f.updated?.slice(0, 10)).filter(Boolean).sort().at(-1);
    const whole = written ? days(`${month.slice(0, 4)}-${month.slice(4)}-01`, addDays(written, -2)).filter((d) => monthOf(d) === month) : [];
    for (const date of new Set([...whole, ...byDate.keys()])) putDay(date, SALES, byDate.get(date) ?? new Map(), { root: ctx.root, dims: { file: month } });
    step.cover(...whole);
    if (earned.length > 0 && !closed.includes(month)) closed.push(month);
  }
  if (ctx.config.cutPercent === undefined) step.note('no estimate of the current month\'s proceeds: play.cutPercent is not set in stats/config.json');
}

// The per-app files of one kind: [{packageName, month, name}].
async function appFiles(ctx, api, folder, kind, end) {
  const pattern = new RegExp(`^${folder}/${kind}_(.+)_(\\d{6})${end}\\.csv$`);
  return (await listFiles(ctx, api, `${folder}/`)).map((f) => ({ name: f.name, found: pattern.exec(f.name) })).filter((f) => f.found)
    .map(({ name, found }) => ({ name, packageName: found[1], month: found[2] }))
    .filter((f) => !ctx.config.packages || ctx.config.packages.includes(f.packageName));
}

// Reads files that have one row per day for one app, and writes each day.
async function daily(ctx, step, api, { folder, kind, end = '_overview', source, columns, numbers }) {
  const first = ctx.since ?? addDays(ctx.today, step.covered.length > 0 ? -40 : -365);
  const months = monthsFrom(first, ctx.today);
  for (const file of (await appFiles(ctx, api, folder, kind, end)).filter((f) => months.includes(f.month))) {
    const key = ctx.apps.keyOf('play', { packageName: file.packageName });
    const byDate = new Map();
    for (const r of table(textOf(await read(ctx, api, file.name)), { columns: { date: 'Date', ...columns }, name: file.name })) {
      const date = day(r.date);
      if (!date) throw new Error(`${file.name} has a row without a date`);
      if (!byDate.has(date)) byDate.set(date, tally(source, ctx.asOf));
      for (const [metric, value, dims] of numbers(r, file.packageName)) if (value !== null) byDate.get(date).add(key, metric, { store: 'play', ...dims }, value);
    }
    for (const [date, sums] of byDate) {
      putDay(date, source, sums.byApp(), { root: ctx.root, only: [key] });
      step.cover(date);
    }
  }
}

// UNCONFIRMED: Google's page does not define "Daily User Installs"; of its columns it is the nearest to new
// downloads. A paid app's installs are its sales, which the sales file counts, so they are left out.
const installs = (ctx, step, api) => daily(ctx, step, api, {
  folder: 'stats/installs', kind: 'installs', source: 'Google Play installs report', columns: { users: 'Daily User Installs' },
  numbers: (r, packageName) => (ctx.state.playPaid?.[packageName] ? [] : [['sales.downloads', number(r.users), {}]]),
});

const ratings = (ctx, step, api) => daily(ctx, step, api, {
  folder: 'stats/ratings', kind: 'ratings', source: 'Google Play ratings report', columns: { average: 'Total Average Rating' },
  numbers: (r) => [['rating.average', number(r.average) || null, {}]], // 0 or "NA" is an app without ratings
});

const crashes = (ctx, step, api) => daily(ctx, step, api, {
  folder: 'stats/crashes', kind: 'crashes', source: 'Google Play crashes report', columns: { crashes: 'Daily Crashes' },
  numbers: (r) => [['crash.count', number(r.crashes), {}]],
});

async function views(ctx, step, api) {
  await daily(ctx, step, api, {
    folder: 'stats/store_performance', kind: 'store_performance', end: '_country', source: 'Google Play store page report',
    columns: { views: 'Store listing visitors', buyers: 'Store listing acquisitions' },
    numbers: (r) => [['page.views', number(r.views), {}], ['page.buyers', number(r.buyers), {}]],
  });
  await daily(ctx, step, api, {
    folder: 'stats/store_performance', kind: 'store_performance', end: '_traffic_source', source: 'Google Play store page report, by campaign',
    columns: { campaign: 'UTM campaign', views: 'Store listing visitors', buyers: 'Store listing acquisitions' },
    numbers: (r) => (r.campaign === '' ? [] : [['tagged.views', number(r.views), { campaign: r.campaign }], ['tagged.buyers', number(r.buyers), { campaign: r.campaign }]]),
  });
}

async function reviews(ctx, step, api) {
  const months = monthsFrom(addDays(ctx.today, -90), ctx.today);
  for (const file of (await appFiles(ctx, api, 'reviews', 'reviews', '')).filter((f) => months.includes(f.month))) {
    const rows = table(textOf(await read(ctx, api, file.name)), {
      name: file.name, columns: { at: 'Review Submit Date and Time', stars: 'Star Rating', title: 'Review Title', text: 'Review Text', language: 'Reviewer Language', ms: 'Review Submit Millis Since Epoch' }, optional: { link: 'Review Link' },
    });
    // ratings without words are in the file too; only words are shown
    addReviews(ctx.root, ctx.apps.keyOf('play', { packageName: file.packageName }), 'play', rows.filter((r) => r.text !== '' && number(r.stars)).map((r) => ({
      id: r.link || `${r.ms}-${r.stars}`, at: r.at, stars: number(r.stars), title: r.title, text: r.text, from: r.language,
    })));
  }
}

// The share of daily users who saw a crash: the number Play's own limit is about.
// https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.crashrate/query
async function crashRate(ctx, step, api) {
  const parts = (date, n = 0) => {
    const [year, month, d] = addDays(date, n).split('-').map(Number);
    return { year, month, day: d, timeZone: { id: 'America/Los_Angeles' } };
  };
  const failed = [];
  for (const app of ctx.apps.apps.filter((a) => a.play?.packageName)) {
    const base = `https://${REPORTING}/v1beta1/apps/${app.play.packageName}/crashRateMetricSet`;
    try {
      const { body: about } = await api.get(base);
      const end = about.freshnessInfo?.freshnesses?.find((f) => f.aggregationPeriod === 'DAILY')?.latestEndTime;
      if (!end) continue; // too few users for Google to say anything
      const until = `${end.year}-${String(end.month).padStart(2, '0')}-${String(end.day).padStart(2, '0')}`;
      const from = ctx.since ?? addDays(until, -30);
      if (from >= until) continue;
      for (let pageToken; ; ) {
        const { body } = await api.query(`${base}:query`, {
          timelineSpec: { aggregationPeriod: 'DAILY', startTime: parts(from), endTime: parts(until) }, // the end is not included
          metrics: ['userPerceivedCrashRate'], pageSize: 1000, ...(pageToken ? { pageToken } : {}),
        });
        for (const row of body.rows ?? []) {
          const date = `${row.startTime.year}-${String(row.startTime.month).padStart(2, '0')}-${String(row.startTime.day).padStart(2, '0')}`;
          // UNCONFIRMED: the field names of a value; the page of MetricValue could not be read
          const value = number(row.metrics?.find((m) => m.metric === 'userPerceivedCrashRate')?.decimalValue?.value);
          if (value === null) continue;
          const sums = tally('Google Play vitals', ctx.asOf);
          sums.add(app.key, 'crash.rate', { store: 'play' }, value);
          putDay(date, 'Google Play vitals', sums.byApp(), { root: ctx.root, only: [app.key] });
          step.cover(date);
        }
        pageToken = body.nextPageToken;
        if (!pageToken) break;
      }
    } catch (err) {
      if (![403, 404].includes(err.status)) throw err; // an app this account may not read does not stop the others
      failed.push(app.name);
    }
  }
  if (failed.length > 0) step.note(`no crash numbers may be read for ${failed.join(', ')}`);
}

// Google's only official list of an account's apps is this search in the reporting API; the publishing
// API has none. Packages named by the report files are added, in case the search leaves one out.
// https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/apps/search
export async function appsOnPlay(ctx, api) {
  const found = new Map((ctx.config.packages ?? []).map((p) => [p, { packageName: p }]));
  for (let token; ; ) {
    const { body } = await api.get(`https://${REPORTING}/v1beta1/apps:search?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
    for (const a of body.apps ?? []) found.set(a.packageName, { packageName: a.packageName, name: a.displayName });
    token = body.nextPageToken;
    if (!token) break;
  }
  for (const f of await appFiles(ctx, api, 'stats/installs', 'installs', '_overview')) if (!found.has(f.packageName)) found.set(f.packageName, { packageName: f.packageName });
  return [...found.values()];
}

export function openPlay(ctx, key) {
  let made = null;
  return ctx.open([STORAGE, REPORTING], async () => {
    if (key === null) return {};
    if (!made || Date.now() - made.at > 1_800_000) made = { at: Date.now(), token: await googleToken(key, SCOPES) };
    return { authorization: `Bearer ${made.token}` };
  });
}

export async function collect(ctx, key) {
  const api = openPlay(ctx, key);
  // sales first: they say which apps are paid, which the installs need to know
  await ctx.step('sales', 'Sales', (s) => sales(ctx, s, api));
  await ctx.step('installs', 'Installs', (s) => installs(ctx, s, api));
  await ctx.step('pages', 'Page views', (s) => views(ctx, s, api));
  await ctx.step('ratings', 'Ratings', (s) => ratings(ctx, s, api));
  await ctx.step('reviews', 'Reviews', (s) => reviews(ctx, s, api));
  await ctx.step('crashes', 'Crashes', (s) => crashes(ctx, s, api));
  await ctx.step('crash-rate', 'Crash rate', (s) => crashRate(ctx, s, api));
}
