// What a buyer may cost, and what a number of buyers can prove. Money is whole cents (the currency's
// smallest unit); the working comes from lib/price.mjs, so it reads the same as the pricing summary.
import { priceSummary } from '../price.mjs';
import { COUNTRIES } from './facts.mjs';

// Below this many buyers the cost per buyer may be off by half or double: nothing is concluded from it.
export const FEWEST_BUYERS = 10;
// Apple shows a campaign tag only from 5 first downloads, so "nothing shown" can be up to this many.
const HIDDEN_BUYERS = 4;
export const LAG_DAYS = 3; // the stores report one to three days late
const LEVEL = 0.9; // of the interval shown everywhere

const scaleOf = (currency) => 10 ** new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
export const show = (cents, currency) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / scaleOf(currency));
export const toCents = (amount, currency) => Math.round(amount * scaleOf(currency));

// "300 USD total" or "20 USD day"
export function parseBudget(text) {
  const found = /^\s*(\d+(?:\.\d+)?)\s+([A-Z]{3})\s+(day|total)\s*$/.exec(String(text));
  if (!found) throw new Error(`not a budget: "${text}" (write it as "300 USD total" or "20 USD day")`);
  const [, amount, currency, per] = found;
  const cents = toCents(Number(amount), currency);
  if (Math.abs(cents / scaleOf(currency) - Number(amount)) > 1e-9) throw new Error(`${amount} has more decimals than ${currency} has`);
  if (cents < 1) throw new Error('the budget must be more than nothing');
  return { cents, currency, per };
}

// The most a buyer may cost in a country before an ad loses money:
// {currency, at15, at30, cents, cut, working: [...], flags: [...]}, or {cents: null, why}.
export function breakEven(profile, country) {
  const { amount, currency, decidedOn } = profile.price;
  if (amount === null || !decidedOn) return { cents: null, why: 'the owner has not decided the price' };
  if (amount === 0) return { cents: null, why: 'the app is free, so a download brings nothing to set against what it costs' };
  const flags = [];
  const working = [];
  const tax = COUNTRIES[country];
  let net = amount;
  if (!tax) flags.push(`whether ${country} prices include sales tax is not on file; if they do, the real break-even is lower`);
  else if (tax.inclusive) {
    // rounded down: a break-even must not be too generous
    net = Math.floor((amount * scaleOf(currency) * 100) / (100 + tax.ratePercent)) / scaleOf(currency);
    working.push(`${tax.name}: the price includes ${tax.ratePercent}% tax: ${amount} ÷ ${(1 + tax.ratePercent / 100).toFixed(2)} = ${net}`);
    if (!tax.confirmed) flags.push(`the ${tax.name} tax handling is not confirmed on an official page`);
  }
  if (tax && tax.currency !== currency) {
    flags.push(`worked out from the ${currency} price; the price shown in ${tax.name} is set in ${tax.currency}, so check it in the store console`);
  }
  const { lines } = priceSummary({ price: { amount: net, currency, decidedOn, products: [] } });
  working.push(...lines.map((l) => l.text));
  const at = (cut) => toCents(lines.find((l) => l.cut === cut).net, currency);
  // 15% only when the owner has confirmed the reduced fee; else the careful one
  const cut = profile.upkeep?.reducedFee ? 15 : 30;
  if (profile.price.products.length > 0) flags.push('in-app purchases are not counted: nobody knows yet how much a buyer spends');
  return { currency, at15: at(15), at30: at(30), cents: at(cut), cut, working, flags };
}

// P(X <= n) for a Poisson count
function atMost(n, mean) {
  if (n < 0) return 0;
  let term = -mean;
  let sum = 0;
  for (let k = 0; k <= n; k += 1) {
    if (k > 0) term += Math.log(mean / k);
    sum += Math.exp(term);
  }
  return Math.min(1, sum);
}
function solve(wanted, low, high) { // the mean at which a falling function reaches "wanted"
  let [a, b] = [low, high];
  for (let i = 0; i < 100; i += 1) {
    const mid = (a + b) / 2;
    if (wanted(mid)) a = mid; else b = mid;
  }
  return (a + b) / 2;
}

// The exact interval for the true number behind n counted buyers.
export function buyersBetween(n) {
  if (!Number.isInteger(n) || n < 0) throw new Error(`not a number of buyers: ${n}`);
  const tail = (1 - LEVEL) / 2;
  const top = n + 10 * Math.sqrt(n + 1) + 10;
  return {
    low: n === 0 ? 0 : solve((mean) => 1 - atMost(n - 1, mean) < tail, 1e-9, top),
    high: solve((mean) => atMost(n, mean) > tail, 1e-9, top),
  };
}

// Cost per buyer with its interval. cents and high are null when nobody bought: no cost can be stated.
export function costPerBuyer(spentCents, buyers) {
  const { low, high } = buyersBetween(buyers);
  return {
    cents: buyers === 0 ? null : Math.round(spentCents / buyers),
    low: Math.round(spentCents / high),
    high: low === 0 ? null : Math.round(spentCents / low),
  };
}

// The rule, fixed before the test starts and used unchanged on its results.
//   stop      even the kindest reading costs more than break-even
//   too-few   fewer buyers than can say anything
//   more      even the harshest reading is within break-even
//   keep      break-even lies inside the interval: run on at the same budget, or end it undecided
export function judge(spentCents, buyers, breakEvenCents) {
  if (spentCents === null || buyers === null || spentCents <= 0) return 'no-data';
  const { low, high } = buyersBetween(buyers); // not the rounded costs, which could tip the verdict
  if (spentCents / high > breakEvenCents) return 'stop';
  if (buyers < FEWEST_BUYERS) return 'too-few';
  return spentCents / low <= breakEvenCents ? 'more' : 'keep';
}

// What spending this much can show, before anything is spent.
export function proves(spendCents, breakEvenCents) {
  const expected = Math.floor(spendCents / breakEvenCents);
  // the spend that already rules break-even out with no buyer at all, and with as many as Apple keeps hidden
  const stopWithNone = Math.ceil(breakEvenCents * buyersBetween(0).high) + 1;
  const stopWithHidden = Math.ceil(breakEvenCents * buyersBetween(HIDDEN_BUYERS).high) + 1;
  let stopAt = null; // at the end: this many buyers or fewer means stop
  for (let n = 0; n <= expected && judge(spendCents, n, breakEvenCents) === 'stop'; n += 1) stopAt = n;
  let moreFrom = Math.max(FEWEST_BUYERS, expected);
  while (judge(spendCents, moreFrom, breakEvenCents) !== 'more') moreFrom += 1;
  return { expected, enough: expected >= FEWEST_BUYERS, stopWithNone, stopWithHidden, stopAt, moreFrom };
}

// A list of whole cents that adds up to exactly the total, as even as it can be.
export function evenSplit(cents, parts) {
  const each = Math.floor(cents / parts);
  return Array.from({ length: parts }, (_, i) => each + (i < cents - each * parts ? 1 : 0));
}
