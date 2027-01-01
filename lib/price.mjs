// The pricing summary (design 6.11): what a sale nets, and whether the owner must be asked.
// It never names a price of its own: every amount shown comes from the profile or a research finding.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { appPaths, runPaths } from './paths.mjs';
import { addDecision, loadProfile, saveProfile } from './profile.mjs';
import { loadRun, writeJsonAtomic } from './run-record.mjs';
import { validate } from './schema.mjs';
import { entries } from './specs.mjs';

// The stores' cuts, in percent, read from specs.json (its store-cut entries carry the source pages).
export const STORE_CUTS = Object.freeze([...new Set(
  entries('store-cut').flatMap((e) => [e.reducedPercent, e.standardPercent]).filter(Number.isFinite),
)].sort((a, b) => a - b));

// Design 6.30: area 8 is "Price", and a finding older than 60 days is re-read before it is used.
const PRICE_AREA = '8';
const STALE_DAYS = 60;

const decimalsOf = (currency) => new Intl.NumberFormat('en', { style: 'currency', currency })
  .resolvedOptions().maximumFractionDigits;

// An amount as a whole number of the currency's smallest unit, so the working is exact.
function toUnits(amount, currency) {
  const scale = 10 ** decimalsOf(currency);
  const units = Math.round(amount * scale);
  if (Math.abs(units / scale - amount) > 1e-9) {
    throw new Error(`${amount} has more decimals than ${currency} has`);
  }
  return units;
}

// value / 10^places as text, with trailing zeros dropped down to "keep" decimals.
function decimal(value, places, keep) {
  const digits = String(value).padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  let fraction = digits.slice(digits.length - places);
  while (fraction.length > keep && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  return fraction ? `${whole}.${fraction}` : whole;
}

const money = (text, currency) => (currency === 'USD' ? `$${text}` : `${currency} ${text}`);

// One line per store cut for one thing that sells.
function netLines({ id, name, amount }, currency) {
  const places = decimalsOf(currency);
  const units = toUnits(amount, currency);
  const show = (value, extra = 0) => money(decimal(value, places + extra, places), currency);
  return STORE_CUTS.map((cut) => {
    const exact = units * (100 - cut); // in hundredths of the smallest unit
    const net = Math.floor((exact + 50) / 100); // half rounds up
    const factor = ((100 - cut) / 100).toFixed(2);
    return {
      id,
      name,
      price: amount,
      cut,
      net: net / 10 ** places,
      text: `${name}, ${cut}% store cut: ${show(units)} × ${factor} = ${show(exact, 2)} → ${show(net)}`,
    };
  });
}

// The same list in any order gives the same mark.
function fingerprint(products) {
  const rows = products.map((p) => JSON.stringify([p.id ?? null, p.name ?? null, p.amount ?? null])).sort();
  return createHash('sha256').update(rows.join('\n')).digest('hex');
}

function askReason({ amount, decidedOn, decidedFor, products }) {
  if (!decidedOn) return 'No price decision is on record.';
  if (amount === null) return `A decision is dated ${decidedOn}, but the profile has no price.`;
  // a decision made before the mark was kept stands for the products there are now
  if (decidedFor !== undefined && decidedFor !== fingerprint(products)) {
    return `The in-app products changed since the decision of ${decidedOn}.`;
  }
  return null;
}

function today(now = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

function contextLines(findings, on) {
  const priced = findings.filter((f) => String(f.area) === PRICE_AREA);
  if (priced.length === 0) return ['No similar-game prices in the research folder.'];
  return ['Prices seen at similar games, for context:', ...priced.map((f) => {
    const old = (Date.parse(on) - Date.parse(f.date)) / 86_400_000 > STALE_DAYS;
    const stale = old ? `, older than ${STALE_DAYS} days: re-read before using it` : '';
    return `- ${f.text} (${f.source}, ${f.date}, ${f.sureness}${stale})`;
  })];
}

export function priceSummary(profile, { findings = [], today: on = today() } = {}) {
  const { amount, currency, decidedOn, products } = profile.price;
  const lines = [];
  const summary = [];
  const state = decidedOn ? `decided ${decidedOn}` : 'not decided yet';

  if (amount === null) summary.push('No price in the profile yet.');
  else if (amount === 0) summary.push(`The app is free (${state}), so a download has no net to work out.`);
  else {
    const app = netLines({ id: 'app', name: 'App', amount }, currency);
    const places = decimalsOf(currency);
    summary.push(`Price in the profile: ${money(decimal(toUnits(amount, currency), places, places), currency)} (${state}).`);
    summary.push(...app.map((l) => l.text));
    lines.push(...app);
  }

  if (products.length === 0) summary.push('No in-app products in the profile.');
  products.forEach((product, i) => {
    const id = product.id ?? `product-${i + 1}`;
    const name = product.name || id;
    if (product.amount === undefined) summary.push(`${name}: no price in the profile yet.`);
    else if (product.amount === 0) summary.push(`${name} is free, so it has no net to work out.`);
    else {
      const own = netLines({ id, name, amount: product.amount }, currency);
      summary.push(...own.map((l) => l.text));
      lines.push(...own);
    }
  });

  summary.push(...contextLines(findings, on));

  const reason = askReason(profile.price);
  return {
    amount,
    currency,
    products,
    lines,
    summary,
    needsDecision: reason !== null,
    reason: reason ?? `Decided on ${decidedOn}; the products have not changed since.`,
  };
}

function filesUnder(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? filesUnder(full) : [full];
    });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

// Every finding in store/research: .json files (one or a list) and .jsonl files.
// What cannot be read as a finding is counted, never passed over in silence.
export function readFindings(appDir) {
  const findings = [];
  let skipped = 0;
  const take = (text) => {
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      skipped += 1;
      return;
    }
    for (const one of [value].flat()) {
      if (validate('finding', one).ok) findings.push(one);
      else skipped += 1;
    }
  };
  for (const file of filesUnder(appPaths(appDir).research).sort()) {
    if (file.endsWith('.json')) take(readFileSync(file, 'utf8'));
    else if (file.endsWith('.jsonl')) {
      readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').forEach(take);
    }
  }
  return { findings, skipped };
}

// Records what the owner decided, with the mark of the product list it was decided for.
export function recordDecision(appDir, { amount, currency, products, on }) {
  const current = loadProfile(appDir).price;
  const list = products ?? current.products;
  if (typeof amount !== 'number' || !(amount >= 0)) throw new Error('a price decision needs an amount of 0 or more');
  if (!/^[A-Z]{3}$/.test(currency ?? '')) throw new Error(`not a currency code: "${currency}" (like USD)`);
  toUnits(amount, currency);
  if (!Array.isArray(list)) throw new Error('the products must be a list');
  const ids = new Set();
  for (const product of list) {
    if (!product?.id || typeof product.amount !== 'number' || !(product.amount >= 0)) {
      throw new Error(`each product needs an id and an amount of 0 or more, got ${JSON.stringify(product)}`);
    }
    if (ids.has(product.id)) throw new Error(`the product "${product.id}" is listed twice`);
    ids.add(product.id);
    toUnits(product.amount, currency);
  }
  const profile = addDecision(appDir, { what: 'price', value: { amount, currency, products: list }, on });
  profile.price.decidedFor = fingerprint(list);
  return saveProfile(appDir, profile);
}

// Writes the run's price.json (what the review page shows) and returns it.
export function writePriceSummary(appDir, runId) {
  loadRun(appDir, runId);
  const profile = loadProfile(appDir);
  // a decision written by hand gets its mark the first time it is seen, so a later change is noticed
  if (profile.price.decidedOn && profile.price.decidedFor === undefined) {
    profile.price.decidedFor = fingerprint(profile.price.products);
    saveProfile(appDir, profile);
  }
  const { findings, skipped } = readFindings(appDir);
  const { summary, lines, amount, currency, needsDecision, reason } = priceSummary(profile, { findings });
  if (skipped > 0) summary.push(`${skipped} research entries could not be read and are not listed.`);
  const value = { summary, lines, decidedOn: profile.price.decidedOn, amount, currency, needsDecision, reason };
  writeJsonAtomic(runPaths(appDir, runId).price, value);
  return value;
}
