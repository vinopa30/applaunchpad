// The ad platforms that are read from a file the owner exports, not through an API: Google Ads, TikTok,
// Snapchat and Reddit. One row per day per campaign or ad.
//
// Google Ads needs an approved project even for one's own account (https://developers.google.com/google-ads/api/docs/access-levels).
// UNCONFIRMED: none of the four publishes its export's exact headers, so each column has the names the
// platform's own screens and API pages use; a file without one of the needed columns is refused by name.
import { readFileSync } from 'node:fs';
import { appOfCampaign } from './campaigns.mjs';
import { IMPORTS, loadConfig } from './config.mjs';
import { putDay, tally } from './days.mjs';
import { cells, day, number, table, textOf } from './files.mjs';
import { readApps } from '../stats.mjs';

const DATE = ['Day', 'Date', 'By Day', 'Start Time', 'Start Date'];
const CURRENCY = ['Currency code', 'Currency'];
const COLUMNS = {
  'google-ads': { campaign: ['Campaign', 'Campaign name'], ad: ['Ad name'], spend: ['Cost'], impressions: ['Impr.', 'Impressions'], clicks: ['Clicks', 'Interactions'], buyers: ['Installs', 'Conversions'] },
  tiktok: { campaign: ['Campaign name'], ad: ['Ad name'], spend: ['Cost', 'Spend', 'Total cost'], impressions: ['Impressions', 'Impression'], clicks: ['Clicks (destination)', 'Clicks', 'Click'], buyers: ['App installs', 'App install', 'Installs', 'Conversions', 'Conversion'] },
  snapchat: { campaign: ['Campaign Name'], ad: ['Ad Name'], spend: ['Amount Spent', 'Spend'], impressions: ['Paid Impressions', 'Impressions'], clicks: ['Swipe Ups', 'Swipes', 'Clicks'], buyers: ['App Installs', 'Total Installs', 'Installs'] },
  reddit: { campaign: ['Campaign Name', 'Campaign'], ad: ['Ad Name'], spend: ['Amount Spent', 'Spend'], impressions: ['Impressions'], clicks: ['Clicks'], buyers: ['App Installs', 'Installs', 'App Install Count'] },
};

const plain = (text) => text.trim().toLowerCase();
const amountOf = (text) => number(String(text).replace(/^\s*(?:[A-Z]{3}\s?|[A-Z]{0,2}[$€£¥])/, ''));

// Lines such as the report's title and its dates may stand above the header: it is the first line with a
// date column and a cost column.
function headerAt(text, columns) {
  const separator = text.split(/\r?\n/).slice(0, 10).some((l) => l.split('\t').length > 2) ? '\t' : ',';
  const has = (row, names) => names.some((n) => row.some((c) => plain(c) === plain(n)));
  const start = cells(text, separator).slice(0, 20).findIndex((row) => has(row, DATE) && has(row, columns.spend));
  return { separator, start };
}

// {apps, date range, rows, unmatched} after writing; throws before writing anything when a row is unclear.
export function importAds(root, platform, file, { app, currency, now = new Date() } = {}) {
  const columns = COLUMNS[platform];
  if (!columns) throw new Error(`unknown source "${platform}" (use ${Object.keys(COLUMNS).join(', ')})`);
  const apps = readApps({ root });
  if (app !== undefined && !apps.some((a) => a.key === app)) throw new Error(`no app "${app}" (known: ${apps.map((a) => a.key).join(', ') || 'none'})`);
  if (currency !== undefined && !/^[A-Z]{3}$/.test(currency)) throw new Error(`not a currency code: "${currency}" (like USD)`);
  const campaigns = loadConfig(root).sources[platform]?.campaigns;
  const text = textOf(readFileSync(file));
  const { separator, start } = headerAt(text, columns);
  if (start < 0) throw new Error(`no header line with a day ("${DATE[0]}", "${DATE[1]}") and a cost ("${columns.spend[0]}") in ${file}; export one row per day`);
  const { campaign, spend, ...rest } = columns;
  const rows = table(text, { separator, start, name: file, columns: { date: DATE, campaign, spend }, optional: { ...rest, currency: CURRENCY } });

  const source = `${IMPORTS[platform]} export`;
  const byKey = new Map(); // "date campaign" -> sums
  const unmatched = new Set();
  const used = new Set();
  const dates = new Set();
  for (const [i, r] of rows.entries()) {
    const date = day(r.date);
    if (!date) {
      // totals stand under the rows, without a day
      if (/^\W*total/i.test(r.date) || ['', '-', '--'].includes(r.date)) continue;
      throw new Error(`row ${i + 1}: "${r.date}" is not a clear date; export dates as YYYY-MM-DD`);
    }
    if (r.campaign === '' || r.campaign === '--') throw new Error(`row ${i + 1}: no campaign name`);
    const cost = amountOf(r.spend);
    if (cost === null) throw new Error(`row ${i + 1}: "${r.spend}" is not a clear amount; export with a point for decimals`);
    const unit = r.currency || currency;
    if (!/^[A-Z]{3}$/.test(unit ?? '')) throw new Error('the file names no currency; give --currency <code>');
    const key = app ?? appOfCampaign(apps, { name: r.campaign }, campaigns);
    if (!apps.some((a) => a.key === key)) unmatched.add(r.campaign);
    used.add(key);
    dates.add(date);
    const id = JSON.stringify([date, r.campaign]);
    if (!byKey.has(id)) byKey.set(id, tally(source, now.toISOString()));
    const dims = { platform, campaign: r.campaign, ...(r.ad && r.ad !== '--' ? { ad: r.ad } : {}) };
    byKey.get(id).add(key, 'ads.spend', { ...dims, currency: unit }, cost);
    for (const [metric, value] of [['ads.impressions', r.impressions], ['ads.clicks', r.clicks], ['ads.buyers', r.buyers]]) {
      if (value !== undefined && number(value) !== null) byKey.get(id).add(key, metric, dims, number(value));
    }
  }
  if (dates.size === 0) throw new Error(`no rows with a day in ${file}`);
  // replaced per day and campaign: the next export may hold other campaigns
  for (const [id, sums] of byKey) {
    const [date, name] = JSON.parse(id);
    putDay(date, source, sums.byApp(), { root, dims: { campaign: name } });
  }
  const sorted = [...dates].sort();
  return { source, from: sorted[0], to: sorted.at(-1), days: dates.size, rows: rows.length, apps: [...used], unmatched: [...unmatched] };
}
