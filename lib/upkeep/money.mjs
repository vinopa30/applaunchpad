// The monthly money report: what the stores paid against what was estimated, ad spend, fixed costs, and
// what is left per app. Each currency stands alone; nothing is converted. A number nobody has is null and
// reads "not closed yet" or "not collected", never 0. Every total is the sum of the rows shown above it.
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadProfile } from '../profile.mjs';
import { createRound, listRounds, loadRound, roundDir, setRound } from '../rounds.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { isDate } from '../schema.mjs';
import { addDays, keyForProfile, readApps, readNumbers } from '../stats.mjs';
import { show, sum, toCents } from './cash.mjs';
import { settingsOf } from './settings.mjs';

const NAMES = { apple: 'App Store', play: 'Google Play' };
const PHASES = ['open', 'closed'];

// Divides so that the parts add up to the whole again: part i is the difference of two rounded-down sums.
const part = (whole, before, size, all) => Number((BigInt(whole) * BigInt(before + size)) / BigInt(all) - (BigInt(whole) * BigInt(before)) / BigInt(all));

// This app's part of one cost in one month, or null when the cost does not fall on it. A shared cost is
// split first and then spread over the year, so an app's twelve months add up to its part, and the apps'
// parts add up to the cost.
export function costInMonth(cost, key, month) {
  if ((cost.from && month < cost.from) || (cost.to && month > cost.to)) return null;
  let cents = cost.cents;
  if (cost.split) {
    const keys = Object.keys(cost.split).sort();
    if (!keys.includes(key)) return null;
    const before = sum(keys.slice(0, keys.indexOf(key)).map((k) => cost.split[k]));
    cents = part(cents, before, cost.split[key], sum(Object.values(cost.split)));
  }
  return cost.per === 'year' ? part(cents, Number(month.slice(5)) - 1, 1, 12) : cents;
}

// currency -> cents, from numbers that carry amounts in the currency itself.
function byCurrency(numbers) {
  const sums = new Map();
  for (const n of numbers) sums.set(n.dims.currency, (sums.get(n.dims.currency) ?? 0) + n.value);
  return new Map([...sums].map(([currency, amount]) => [currency, toCents(amount, currency)]));
}

const lastDay = (month) => {
  const next = addDays(`${month}-28`, 4).slice(0, 7);
  return addDays(`${next}-01`, -1);
};

// The payouts for one calendar month. Apple's months end on a Saturday from the 26th up to the 2nd of the next
// month (its April can end on 1 May), so a payout dated in the first days of a month is for the one before.
const LATE_END = 7;
function paidFor(key, { store, month, root }) {
  const late = store === 'apple' ? LATE_END : 0;
  return readNumbers(key, { root, metric: 'payout.final', dims: { store }, from: addDays(`${month}-01`, late), to: addDays(lastDay(month), late) });
}

function why({ store, estimated, final, days, daysInMonth, refunds, otherCurrency }) {
  if (final === null) return ['The store\'s payout report for this month is not in yet.'];
  if (estimated === null) return [otherCurrency ? 'The store paid in a currency the estimates are not in, so the two are not compared.' : 'No estimates were collected for this month, so there is nothing to compare.'];
  if (final === estimated) return [];
  return [
    ...(days < daysInMonth ? [`Estimates were collected for ${days} of ${daysInMonth} days; a day without sales may have none.`] : []),
    ...(refunds ? [`${refunds} refunds were counted in the month; what they cost is not known here.`] : []),
    ...(store === 'apple' ? ['Apple pays by its own fiscal months, which begin and end on other days than the calendar month.'] : []),
    'Tax kept back, refunds of earlier sales and exchange rates can also play a part. How much each makes up is not known.',
  ];
}

// noPayout: stores whose page the owner looked at and found nothing paid for this month.
export function appMonth(profile, { key, month, today, root, noPayout = [] }) {
  const settings = settingsOf(profile);
  const range = { root, from: `${month}-01`, to: lastDay(month) };
  const over = today > range.to;
  const read = (metric, dims = {}) => readNumbers(key, { ...range, metric, dims });
  const stores = ['apple', 'play'].filter((s) => profile.devices[s].length);
  for (const s of noPayout) if (!stores.includes(s)) throw new Error(`the app is not on "${s}" (use one of ${stores.join(', ')})`);
  const notes = [];

  const compared = [];
  const payouts = [];
  const waiting = [];
  for (const store of stores) {
    const proceeds = ['sales.proceeds', 'iap.proceeds'].flatMap((m) => read(m, { store }));
    let finals = over ? paidFor(key, { store, month, root }).filter((n) => !n.estimated) : [];
    // Google's earnings file takes the place of the estimates, so a month without an estimate left is closed
    const inPlace = over && store === 'play' && finals.length === 0 && proceeds.length > 0 && proceeds.every((n) => !n.estimated);
    if (inPlace) finals = proceeds;
    if (finals.length && noPayout.includes(store)) throw new Error(`${NAMES[store]} has a payout for ${month}, so it cannot be marked as having none`);
    const [final, estimated] = [byCurrency(finals), byCurrency(inPlace ? [] : proceeds)];
    if (finals.length === 0 && !noPayout.includes(store)) waiting.push(store);
    const refundRows = read('sales.refunds', { store });
    for (const currency of [...new Set([...final.keys(), ...estimated.keys()])].sort()) {
      const row = { store, currency, estimated: estimated.get(currency) ?? null, final: final.get(currency) ?? null };
      // the store has closed, only not in this currency
      const elsewhere = row.final === null && finals.length > 0;
      compared.push({
        ...row,
        difference: row.final === null || row.estimated === null ? null : row.final - row.estimated,
        why: inPlace ? ['Google\'s earnings report has taken the place of the estimates, so there is nothing left to compare it with.'] : elsewhere ? ['The store closed the month and paid nothing in this currency; it may have changed it into another.']
          : row.final === null && noPayout.includes(store) ? ['The owner looked: the store paid nothing for this month.']
            : why({
              store, ...row, otherCurrency: estimated.size > 0, daysInMonth: Number(range.to.slice(8)),
              days: new Set(proceeds.filter((n) => n.dims.currency === currency).map((n) => n.date)).size,
              refunds: sum(refundRows.map((n) => n.value)),
            }),
      });
    }
    for (const [currency, cents] of final) payouts.push({ currency, what: `${NAMES[store]} payout`, cents });
  }
  const strays = read('payout.final').filter((n) => !stores.includes(n.dims.store));
  if (strays.length) notes.push(`${strays.length} payout numbers name no store this app is on; they are not counted.`);

  const spend = read('ads.spend');
  const ads = [];
  for (const platform of [...new Set(spend.map((n) => n.dims.platform))].sort()) {
    for (const [currency, cents] of byCurrency(spend.filter((n) => n.dims.platform === platform))) {
      ads.push({ currency, what: `Ads${platform ? `: ${platform}` : ''}`, cents: -cents });
    }
  }
  const adsMissing = Boolean(profile.ads) && ads.length === 0;
  if (adsMissing) notes.push('The app has an ads plan, but no ad spend is collected for this month. Nothing is assumed.');
  else if (ads.length === 0) notes.push('No ad spend is collected for this month, and the profile has no ads plan.');

  const costs = [];
  for (const cost of settings.fixedCosts ?? []) {
    const cents = costInMonth(cost, key, month);
    if (cents !== null) costs.push({ currency: cost.currency, what: `${cost.what}${cost.per === 'year' ? ' (1/12 of the year)' : ''}${cost.split ? ' (this app\'s part)' : ''}`, cents: -cents });
    else if (cost.split && !Object.hasOwn(cost.split, key)) notes.push(`"${cost.what}" is shared, but this app ("${key}") is not in its split, so nothing is counted here.`);
  }
  if (settings.fixedCosts === undefined) notes.push('The owner has not listed any fixed costs, so the result is before fixed costs.');

  const open = [
    ...(over ? waiting.map((s) => `${NAMES[s]}: not closed yet`) : ['the month is not over']),
    ...(adsMissing ? ['ad spend: not collected'] : []),
  ];
  const all = [...payouts, ...ads, ...costs];
  const profit = [...new Set(all.map((r) => r.currency))].sort().map((currency) => {
    const rows = all.filter((r) => r.currency === currency).map(({ what, cents }) => ({ what, cents }));
    return { currency, rows, total: open.length ? null : sum(rows.map((r) => r.cents)) };
  });
  return { app: profile.name, key, month, closed: open.length === 0, open, compared, profit, notes };
}

// The apps one after the other, then one line per app and currency with its sum.
export function monthReport(apps, { month, today, skipped = [] }) {
  const totals = [...new Set(apps.flatMap((a) => a.profit.map((p) => p.currency)))].sort().map((currency) => {
    const rows = apps.flatMap((a) => a.profit.filter((p) => p.currency === currency).map((p) => ({ what: a.app, cents: p.total })));
    return { currency, rows, total: rows.some((r) => r.cents === null) ? null : sum(rows.map((r) => r.cents)) };
  });
  return { month, asOf: today, closed: apps.length > 0 && apps.every((a) => a.closed), apps, totals, skipped, disclaimer: 'Not tax advice.' };
}

const cell = (text) => String(text).replace(/[\r\n]+/g, ' ').replaceAll('|', '\\|');
const row = (...cells) => `| ${cells.map(cell).join(' | ')} |`;
const head = (...cells) => [row(...cells), `|${cells.map((_, i) => (i === 0 ? '---' : '---:')).join('|')}|`];
const amount = (cents, currency, none) => (cents === null ? none : show(cents, currency));

export function renderMonth(report) {
  const out = [`# Money: ${report.month}`, '', `As of ${report.asOf}. ${report.closed ? 'Every number of the month is in.' : 'The month is not closed yet.'} ${report.disclaimer}`];
  for (const app of report.apps) {
    out.push('', `## ${cell(app.app)}`);
    if (app.open.length) out.push('', `Still open: ${app.open.join('; ')}.`);
    out.push('', '### What the stores paid against the estimate', '');
    if (app.compared.length === 0) out.push('No estimates and no payouts are collected for this month.');
    else {
      out.push(...head('Store', 'Currency', 'Estimated', 'Paid', 'Difference'));
      for (const c of app.compared) {
        out.push(row(NAMES[c.store], c.currency, amount(c.estimated, c.currency, 'not collected'), amount(c.final, c.currency, app.open.length ? 'not closed yet' : 'none'), amount(c.difference, c.currency, '-')));
      }
      for (const c of app.compared.filter((x) => x.why.length)) out.push('', `${NAMES[c.store]}, ${c.currency}: ${c.why.join(' ')}`);
    }
    out.push('', '### What is left');
    if (app.profit.length === 0) out.push('', 'No payout, ad spend or cost is known for this month.');
    for (const p of app.profit) {
      out.push('', ...head(p.currency, 'Amount'), ...p.rows.map((r) => row(r.what, show(r.cents, p.currency))), row('**Profit**', `**${amount(p.total, p.currency, 'not closed yet')}**`));
    }
    if (app.notes.length) out.push('', ...app.notes.map((n) => `- ${cell(n)}`));
  }
  if (report.apps.length > 1) {
    out.push('', '## All apps');
    for (const t of report.totals) {
      out.push('', ...head(t.currency, 'Profit'), ...t.rows.map((r) => row(r.what, amount(r.cents, t.currency, 'not closed yet'))), row('**Total**', `**${amount(t.total, t.currency, 'not closed yet')}**`));
    }
  }
  if (report.skipped.length) out.push('', 'Not in this report:', '', ...report.skipped.map((s) => `- ${cell(s)}`));
  return `${out.join('\n')}\n`;
}

function writeText(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text);
  try {
    renameSync(`${file}.tmp`, file);
  } finally {
    rmSync(`${file}.tmp`, { force: true });
  }
}

// all: every app in the stats folder that has a folder with a profile, not only this one.
export function writeMonth(appDir, profile, { month, today, root, all = false, noPayout = [] }) {
  if (typeof month !== 'string' || !isDate(`${month}-01`)) throw new Error(`not a month: "${month}" (expected YYYY-MM)`);
  if (month > today.slice(0, 7)) throw new Error(`${month} has not begun yet`);
  if (all && noPayout.length) throw new Error('say which store paid nothing for one app at a time, without --all');
  const own = keyForProfile(profile, { root });
  const apps = [appMonth(profile, { key: own, month, today, root, noPayout })];
  const skipped = [];
  if (all) {
    for (const known of readApps({ root }).filter((a) => a.key !== own)) {
      if (!known.dir) skipped.push(`${known.name}: no app folder is known for it`);
      else {
        try {
          apps.push(appMonth(loadProfile(known.dir), { key: known.key, month, today, root }));
        } catch (err) {
          skipped.push(`${known.name}: ${err.message}`);
        }
      }
    }
  }
  const report = monthReport(apps, { month, today, skipped });
  // a month that is still open is worked on in one folder; a closed one is kept as it was
  const open = listRounds(appDir, 'upkeep').map((id) => loadRound(appDir, 'upkeep', id))
    .findLast((r) => r.data.month === month && r.data.all === all && r.phase === 'open');
  const round = open ?? createRound(appDir, 'upkeep', { phases: PHASES, data: { month, all }, today });
  const dir = roundDir(appDir, 'upkeep', round.id);
  writeJsonAtomic(path.join(dir, 'money.json'), report);
  writeText(path.join(dir, 'money.md'), renderMonth(report));
  if (report.closed) setRound(appDir, 'upkeep', round.id, { phase: 'closed' });
  return { round: round.id, json: path.join(dir, 'money.json'), markdown: path.join(dir, 'money.md'), ...report };
}
