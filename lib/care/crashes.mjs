// What the stores know about crashes. Google Play gives a rate per version and the top crashes with a
// trace. Apple's API gives counts per version from people who share their data: no rate and no trace.
import { gunzipSync } from 'node:zlib';
import { writeJsonAtomic } from '../run-record.mjs';
import { addDays, keyForProfile, putNumbers } from '../stats.mjs';
import { carePaths, clean, keepPrivate, readJson } from './files.mjs';
import { APPLE, NotSetUp, VITALS, appleId, isSample, openRemote } from './open.mjs';

const DAYS = 28;
const TOP = 10;
const PACIFIC = { id: 'America/Los_Angeles' }; // the only zone Play has daily rates in
const APPLE_LACKS = 'Apple gives only counts through its API, from people who share their data and once five users are in a report; there is no crash rate and no trace. Traces are in Xcode, under Organizer.';

const two = (v) => String(v).padStart(2, '0');
const dateOf = (d) => (d?.year && d.month && d.day ? `${d.year}-${two(d.month)}-${two(d.day)}` : null);
const parts = (date) => { const [year, month, day] = date.split('-').map(Number); return { year, month, day }; };

// A number, or null where Google sent none. An empty decimal is 0 by its definition.
function decimal(row, metric) {
  const value = row.metrics?.find((m) => m.metric === metric)?.decimalValue?.value;
  if (typeof value !== 'string') return null;
  const n = value === '' ? 0 : Number(value);
  return Number.isFinite(n) ? n : null;
}

// https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.crashrate
async function playRates(remote, query, base) {
  const { body: set } = await remote.get(`${base}/crashRateMetricSet`);
  const upTo = dateOf(set?.freshnessInfo?.freshnesses?.find((f) => f.aggregationPeriod === 'DAILY')?.latestEndTime);
  if (!upTo) throw new Error('Google Play does not say up to which day it has crash rates');
  const ask = {
    timelineSpec: { aggregationPeriod: 'DAILY', startTime: { ...parts(addDays(upTo, -DAYS)), timeZone: PACIFIC }, endTime: { ...parts(upTo), timeZone: PACIFIC } },
    dimensions: ['versionCode'], metrics: ['userPerceivedCrashRate', 'distinctUsers'], pageSize: 10000,
  };
  const days = [];
  for (let pageToken; ;) {
    const body = await query(`${base}/crashRateMetricSet:query`, { ...ask, ...(pageToken ? { pageToken } : {}) });
    for (const row of body?.rows ?? []) {
      const rate = decimal(row, 'userPerceivedCrashRate');
      const version = row.dimensions?.find((d) => d.dimension === 'versionCode')?.int64Value;
      const date = dateOf(row.startTime);
      if (rate === null || version === undefined || !date) continue; // no number is not 0
      if (rate > 1) throw new Error(`Google Play sent a crash rate of ${rate}; a share between 0 and 1 was expected`);
      days.push({ date, version: String(version), rate, users: decimal(row, 'distinctUsers') });
    }
    pageToken = body?.nextPageToken;
    if (!pageToken) return { upTo, days };
  }
}

const span = (from, to) => {
  const q = new URLSearchParams();
  for (const [name, date] of [['startTime', from], ['endTime', to]]) for (const [k, v] of Object.entries(parts(date))) q.set(`interval.${name}.${k}`, v);
  return q;
};
const last = (name) => String(name ?? '').split('/').at(-1);

// https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.errors.issues/search
async function playIssues(remote, base, today) {
  const interval = span(addDays(today, -DAYS), today);
  const search = async (what, more) => (await remote.get(`${base}/${what}:search?${new URLSearchParams([...interval, ...Object.entries(more)])}`)).body;
  const { errorIssues = [] } = await search('errorIssues', { filter: 'errorIssueType = CRASH', orderBy: 'distinctUsers desc', pageSize: TOP, sampleErrorReportLimit: 1 });
  const out = [];
  for (const issue of errorIssues) {
    const sample = last(issue.sampleErrorReports?.[0]);
    let trace = null;
    if (/^[\w-]+$/.test(sample)) {
      try {
        trace = clean((await search('errorReports', { filter: `errorReportId = ${sample}`, pageSize: 1 })).errorReports?.[0]?.reportText ?? '') || null;
      } catch { /* the crash still counts without its trace */ }
    }
    const count = (v) => (v === undefined ? null : Number(v));
    out.push({
      id: last(issue.name), cause: clean(issue.cause, 300), location: clean(issue.location, 300), users: count(issue.distinctUsers), reports: count(issue.errorReportCount),
      versions: [issue.firstAppVersion?.versionCode, issue.lastAppVersion?.versionCode].filter(Boolean), lastSeen: issue.lastErrorReportTime?.slice(0, 10) ?? null,
      link: issue.issueUri ?? null, trace,
    });
  }
  return out;
}

const textOf = (body) => (body instanceof Uint8Array ? (body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body) : Buffer.from(body)).toString('utf8') : String(body));

// The "App Crashes" report: https://developer.apple.com/documentation/analytics-reports/app-crashes
// A later instance replaces whole days of an earlier one; the two are never added up.
async function appleCounts(remote, download, app) {
  const api = `https://${APPLE}/v1`;
  const list = async (url) => (await remote.get(url)).body?.data ?? [];
  const request = (await list(`${api}/apps/${encodeURIComponent(app)}/analyticsReportRequests?filter[accessType]=ONGOING&limit=200`))
    .find((r) => r.attributes?.stoppedDueToInactivity !== true);
  // asking for reports is a write to the account, and not this part's to make
  if (!request) throw new NotSetUp('no running analytics report request exists for the app; the owner (Admin role) has to start one, and the first report comes 1 to 2 days later');
  const report = (await list(`${api}/analyticsReportRequests/${request.id}/reports?filter[name]=App%20Crashes`)).find((r) => r.attributes?.name === 'App Crashes');
  if (!report) return [];
  const instances = (await list(`${api}/analyticsReports/${report.id}/instances?filter[granularity]=DAILY&limit=200`))
    .sort((a, b) => (a.attributes.processingDate < b.attributes.processingDate ? -1 : 1)).slice(-DAYS);
  const byDate = new Map();
  for (const instance of instances) {
    const fresh = new Map();
    for (const segment of await list(`${api}/analyticsReportInstances/${instance.id}/segments?limit=200`)) {
      const [head, ...rows] = textOf(await download(segment.attributes.url)).trim().split(/\r?\n/).map((l) => l.split('\t'));
      const at = (name) => {
        const i = head.indexOf(name);
        if (i === -1) throw new Error(`Apple's crash report has no column "${name}"`);
        return i;
      };
      const [date, version, crashes] = ['Date', 'App Version', 'Crashes'].map(at);
      for (const row of rows) {
        if (!Number.isInteger(Number(row[crashes])) || !row[crashes]) continue;
        const day = fresh.get(row[date]) ?? fresh.set(row[date], new Map()).get(row[date]);
        day.set(row[version], (day.get(row[version]) ?? 0) + Number(row[crashes]));
      }
    }
    for (const [date, day] of fresh) byDate.set(date, day);
  }
  return [...byDate].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([date, day]) => [...day].map(([version, crashes]) => ({ date, version, crashes })));
}

// Reads both stores into store/care/crashes.json, and Play's rates into the shared numbers.
export async function collectCrashes({ dir, profile, today, root, open = openRemote }) {
  const { crashes: file } = carePaths(dir);
  const kept = readJson(file, {});
  const out = { play: null, apple: null };
  keepPrivate(dir);
  const attempt = async (store, act) => {
    try {
      if (profile.devices[store].length === 0) throw new NotSetUp('the app is not for this store');
      const { data, say } = await act();
      kept[store] = { readOn: today, ...data };
      out[store] = say;
    } catch (err) {
      const why = err instanceof NotSetUp ? { skipped: err.message } : { failed: err.message };
      // what was known stays, with a note that it is not fresh
      kept[store] = { ...kept[store], trouble: err.message };
      out[store] = why;
    }
  };
  await attempt('play', () => open({ dir, profile, host: VITALS, hosts: [VITALS] }, async (remote, { query }) => {
    const base = `https://${VITALS}/v1beta1/apps/${profile.ids.packageName}`;
    const { upTo, days } = await playRates(remote, query, base);
    const issues = await playIssues(remote, base, today);
    const asOf = new Date().toISOString();
    for (const [date, rows] of Map.groupBy(days, (d) => d.date)) {
      putNumbers(keyForProfile(profile, { root }), date, rows.map((r) => ({
        metric: 'crash.rate', value: r.rate, dims: { store: 'play', version: r.version }, source: isSample(profile) ? 'recorded' : 'play-vitals', asOf,
      })), { root });
    }
    return { data: { upTo, days, issues }, say: { upTo, versions: new Set(days.map((d) => d.version)).size, topCrashes: issues.length, ...(days.length === 0 ? { note: 'Google Play has no crash rates for this app yet (it shows none below a number of users)' } : {}) } };
  }));
  await attempt('apple', () => {
    const app = appleId(profile);
    return open({ dir, profile, host: APPLE, hosts: [APPLE] }, async (remote, { download }) => {
      const days = await appleCounts(remote, download, app);
      return { data: { days }, say: { days: new Set(days.map((d) => d.date)).size, crashes: days.length ? days.reduce((sum, d) => sum + d.crashes, 0) : null, notGiven: APPLE_LACKS } };
    });
  });
  writeJsonAtomic(file, kept);
  return out;
}
