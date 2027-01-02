// The stores' lower-fee programmes: enrolled or not, what that is worth, and the page to open.
// Enrolling is the owner's own declaration; nothing here does it.
import { readFileSync } from 'node:fs';
import { addDays, keyForProfile, readApps, readNumbers, total } from '../stats.mjs';
import { net, show, sum, toCents } from './cash.mjs';
import { daysBetween } from './calendar.mjs';
import { settingsOf } from './settings.mjs';

export const FEES = JSON.parse(readFileSync(new URL('./fees.json', import.meta.url), 'utf8'));

const STALE = 60;
const YEAR = 365;

function perSale(price, currency, programme) {
  const kept = net(price, programme.reducedPercent);
  return {
    price,
    enrolled: kept,
    notEnrolled: programme.standard.map(({ where, percent }) => {
      const left = net(price, percent);
      return {
        where, percent, net: left, difference: kept - left,
        text: `${show(price, currency)}: ${show(kept, currency)} at ${programme.reducedPercent}% - ${show(left, currency)} at ${percent}% = ${show(kept - left, currency)} a sale`,
      };
    }),
  };
}

// What was sold in the last year, times the difference. Where a rate depends on the buyer, lowest and highest.
function worth(items, currency, { key, store, today, root }) {
  const from = addDays(today, 1 - YEAR);
  const rows = [];
  for (const item of items) {
    const sold = total(key, item.metric, { root, from, to: today, dims: { store, ...item.dims } });
    if (!sold) continue;
    const differences = item.sale.notEnrolled.map((n) => n.difference);
    rows.push({
      what: item.name, metric: item.metric, units: sold.value, from: sold.from, to: sold.to,
      low: Math.round(sold.value * Math.min(...differences)), high: Math.round(sold.value * Math.max(...differences)),
    });
  }
  // purchases the numbers do not name cannot be priced, and that is said
  const named = sum(rows.filter((r) => r.metric === 'iap.units').map((r) => r.units));
  const unnamed = (total(key, 'iap.units', { root, from, to: today, dims: { store } })?.value ?? 0) - named;
  const left = unnamed > 0 ? ` ${unnamed} in-app purchases could not be matched to a product and are not in it.` : '';
  if (rows.length === 0 && left) return { rows, low: null, high: null, text: `No total can be given.${left}` };
  if (rows.length === 0) return { rows, low: null, high: null, text: 'No sales numbers are collected for this store yet, so no total can be given.' };
  const [low, high] = [sum(rows.map((r) => r.low)), sum(rows.map((r) => r.high))];
  return {
    rows, low, high,
    text: `About ${low === high ? show(low, currency) : `${show(low, currency)} to ${show(high, currency)}`} on the sales collected from ${rows.map((r) => r.from).sort()[0]} to ${rows.map((r) => r.to).sort().at(-1)}, at today's price. Sales tax, other countries' prices and refunds are not taken into account.${left}`,
  };
}

// The limit counts the whole account, so every app in the stats folder is added up. Only USD can be
// set against it here; other currencies are named, not converted.
function yearSoFar({ key, store, today, root }) {
  const keys = [...new Set([key, ...readApps({ root }).map((a) => a.key)])];
  const found = keys.flatMap((k) => ['sales.proceeds', 'iap.proceeds'].flatMap((metric) => (
    readNumbers(k, { root, metric, from: `${today.slice(0, 4)}-01-01`, to: today, dims: { store } }))));
  const usd = found.filter((n) => n.dims.currency === 'USD');
  return {
    usdCents: usd.length ? toCents(sum(usd.map((n) => n.value)), 'USD') : null,
    notCounted: [...new Set(found.map((n) => n.dims.currency))].filter((c) => c !== 'USD').sort(),
  };
}

export function feesReport(profile, { today, root, fees = FEES } = {}) {
  const { amount, currency, products } = profile.price;
  const said = settingsOf(profile).feeProgrammes ?? {};
  const key = keyForProfile(profile, { root });
  const priced = [
    ...(amount ? [{ name: 'App', amount, metric: 'sales.units', dims: {} }] : []),
    ...products.filter((p) => p.amount).map((p) => ({ name: p.name || p.id, amount: p.amount, metric: 'iap.units', dims: { product: p.id } })),
  ];
  const stores = ['apple', 'play'].filter((s) => profile.devices[s].length).map((store) => {
    const programme = fees[store];
    const items = priced.map((p) => ({ ...p, sale: perSale(toCents(p.amount, currency), currency, programme) }));
    const answer = said[store];
    const year = yearSoFar({ key, store, today, root });
    return {
      store,
      programme: programme.name,
      enrolled: typeof answer?.enrolled === 'boolean' ? answer.enrolled : null,
      says: typeof answer?.enrolled !== 'boolean' ? `Not known. Ask the owner once, then: sl-upkeep enrolled ${store} yes|no --on <date>.`
        : answer.enrolled ? `Enrolled (the owner said so on ${answer.on}).` : `NOT enrolled (the owner said so on ${answer.on}).`,
      perSale: items.map((i) => ({ what: i.name, ...i.sale })),
      worth: items.length ? worth(items, currency, { key, store, today, root })
        : { rows: [], low: null, high: null, text: amount === 0 ? 'The app is free and sells nothing, so the programme changes nothing today.' : 'No price is decided yet.' },
      threshold: {
        usdCents: programme.thresholdUsd * 100,
        ...year,
        text: `${year.usdCents === null ? 'No USD proceeds are collected for this year yet' : `${show(year.usdCents, 'USD')} in USD collected this year`}, against the limit of ${show(programme.thresholdUsd * 100, 'USD')}.${year.notCounted.length ? ` Not counted: ${year.notCounted.join(', ')}.` : ''}`,
      },
      conditions: programme.conditions,
      notes: programme.notes,
      open: programme.open,
      ...(programme.openNote ? { openNote: programme.openNote } : {}),
      sources: programme.sources,
    };
  });
  const old = daysBetween(fees.checkedOn, today) > STALE;
  return {
    asOf: today, currency, factsReadOn: fees.checkedOn,
    ...(old ? { warning: `The stores' pages were read on ${fees.checkedOn}, more than ${STALE} days ago. Read them again before relying on this.` } : {}),
    stores,
  };
}
