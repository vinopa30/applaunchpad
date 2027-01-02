// The economy model: what each proposed change could earn, and what would be worth testing first. Also the
// proposals that follow from our own numbers.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { putAsk, sha256 } from '../desk.mjs';
import { partDir } from '../paths.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { addDays, keyForProfile, readNumbers } from '../stats.mjs';
import { planFile } from './analytics.mjs';
import { rangeChart } from './chart.mjs';
import { limits } from './economy.mjs';
import { dailyRate, measured, percent, planTest, statedRate } from './plan.mjs';

const MONTH = 365 / 12;
// how far each kind of evidence is trusted when the gains are put in order
export const EVIDENCE = Object.freeze({ own: 0.8, research: 0.5, guess: 0.25 });
const WORDS = { own: 'our own numbers', research: 'how similar games do it', guess: 'a guess' };
const ENDS = ['low', 'mid', 'high'];

const inTime = (input, today) => {
  try {
    const plan = planTest({ ...input, start: addDays(today, 1) });
    return { ok: plan.ok, due: plan.due, needed: plan.total, route: plan.ok ? 'split test' : 'before and after' };
  } catch (err) {
    return { ok: false, due: null, needed: null, route: 'before and after', why: err.message };
  }
};

// Tests that fit into the time limit first; among them the surest gain.
const inOrder = (list) => [...list].sort((a, b) => Number(b.test.ok) - Number(a.test.ok) || b.score - a.score);
export const ORDER = `in order: first what a split test can settle in time, then by middle gain times how far the evidence is trusted (${Object.entries(EVIDENCE).map(([k, v]) => `${WORDS[k]} ${v}`).join(', ')})`;

/**
 * input: {currency, playersPerMonth?, payShare: {value, source?}, centsPerPayer: {value, source?},
 *   proposals: [{title, evidence: own|research|guess, source?, low|mid|high: {pay?, spend?}}]}
 * pay and spend are changes: 0.1 is a tenth more, -0.05 a twentieth less. A value without a source is an assumption.
 */
export function runModel(profile, input, { today, root } = {}) {
  if (!/^[A-Z]{3}$/.test(input?.currency ?? '')) throw new Error('the model needs its currency');
  const assumptions = [];
  const value = (name, what, given) => {
    if (!Number.isFinite(given?.value) || given.value <= 0) throw new Error(`the model needs ${name}: {value, source?}. Ask the owner, or collect it first`);
    assumptions.push(`${what}${given.source ? ` (${given.source})` : ' (assumed)'}`);
    return given.value;
  };
  let rate = dailyRate(keyForProfile(profile, root ? { root } : {}), 'play.events', { dims: { event: 'first_run' }, root, today });
  if (rate) assumptions.push(`${Math.round(rate.perDay * MONTH)} new players a month (counted, ${rate.from} to ${rate.to})`);
  else rate = statedRate((value('playersPerMonth', `${input.playersPerMonth?.value} new players a month`, input.playersPerMonth) / MONTH) * 7);
  const players = rate.perDay * MONTH;
  const share = value('payShare', `${percent(input.payShare?.value ?? 0)} of new players pay`, input.payShare);
  if (share >= 1) throw new Error('payShare is a share, such as 0.02');
  const each = value('centsPerPayer', `a paying player brings in ${((input.centsPerPayer?.value ?? 0) / 100).toFixed(2)} ${input.currency} after the store's cut`, input.centsPerPayer);
  const base = players * share * each;
  if (!Array.isArray(input.proposals) || input.proposals.length === 0) throw new Error('the model has no proposals');

  const proposals = input.proposals.map((p) => {
    if (typeof p.title !== 'string' || p.title === '') throw new Error('a proposal has no title');
    if (!Object.hasOwn(EVIDENCE, p.evidence)) throw new Error(`"${p.title}": evidence must be ${Object.keys(EVIDENCE).join(', ')}`);
    if (p.evidence !== 'guess' && !p.source) throw new Error(`"${p.title}": say where the evidence is (source), or call it a guess`);
    const gain = {};
    for (const end of ENDS) {
      const { pay = 0, spend = 0 } = p[end] ?? {};
      if (!p[end] || ![pay, spend].every((v) => Number.isFinite(v) && v > -1)) throw new Error(`"${p.title}": "${end}" needs {pay, spend}, as changes such as 0.1`);
      gain[end] = Math.round(base * ((1 + pay) * (1 + spend) - 1));
    }
    if (!(gain.low <= gain.mid && gain.mid <= gain.high)) throw new Error(`"${p.title}": low, mid and high are not in that order`);
    const lift = p.mid.pay ?? 0;
    const test = lift > 0 ? inTime({ baseline: { value: share, source: 'model' }, lift: { relative: lift }, rate, windowDays: 7, ...limits(profile) }, today)
      : { ok: false, due: null, needed: null, route: 'a test on money, or before and after', why: 'it does not aim at more players paying' };
    return { title: p.title, evidence: p.evidence, source: p.source ?? null, gain, test, score: gain.mid * EVIDENCE[p.evidence] };
  });
  return { currency: input.currency, today, monthlyCents: Math.round(base), assumptions, order: ORDER, proposals: inOrder(proposals) };
}

export const amount = (cents, currency) => `${cents < 0 ? '-' : ''}${Math.abs(Math.round(cents / 100)).toLocaleString('en-US')} ${currency}`;
const range = (p, currency) => `${amount(p.gain.low, currency)} to ${amount(p.gain.high, currency)}, middle ${amount(p.gain.mid, currency)}`;

export const modelChart = (model, colours) => rangeChart(model.proposals.map((p) => ({ label: p.title, low: p.gain.low, mid: p.gain.mid, high: p.gain.high, text: range(p, model.currency) })), {
  title: `What each change could earn a month (today: ${amount(model.monthlyCents, model.currency)})`, format: (v) => amount(v, model.currency), colours,
});

const inPart = (appDir, name) => path.join(partDir(appDir, 'tests'), name);
export function readJsonOr(appDir, name, missing) {
  try {
    return JSON.parse(readFileSync(inPart(appDir, name), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return missing;
    throw new Error(`cannot read store/tests/${name}: ${err.message}`);
  }
}

// Writes the model and its chart, and puts the choice on the desk.
export async function saveModel(appDir, model) {
  mkdirSync(partDir(appDir, 'tests'), { recursive: true });
  const svg = modelChart(model);
  writeJsonAtomic(inPart(appDir, 'model.json'), model);
  writeFileSync(inPart(appDir, 'model.svg'), svg);
  // the desk shows png and jpeg only
  await sharp(Buffer.from(svg), { density: 144 }).png().toFile(inPart(appDir, 'model.png'));
  const ask = askWhich(appDir, {
    title: 'Which change to the economy to prepare first', media: ['tests/model.png'], assumptions: model.assumptions, order: model.order,
    rows: model.proposals.map((p) => ({ title: p.title, note: `${range(p, model.currency)} a month; evidence: ${WORDS[p.evidence]}; ${testWords(p.test)}` })),
  });
  return { files: ['model.json', 'model.svg', 'model.png'].map((n) => inPart(appDir, n)), ask: ask.id };
}

const testWords = (t) => (t.ok ? `a split test started now would be due ${t.due}` : `${t.route}${t.due ? ` (a split test would take until ${t.due})` : ''}`);

// A choice, not a go-ahead: the test that comes of it is asked about by itself.
export function askWhich(appDir, { title, rows, media = [], assumptions, order }) {
  const shown = rows.slice(0, 8);
  return putAsk(appDir, {
    id: `tests.which.${sha256(JSON.stringify([title, shown])).slice(0, 12)}`, part: 'tests', kind: 'proposal', title, media,
    facts: [{ label: 'Nothing starts from this', value: 'the one you pick is prepared and then asked about by itself' }, { label: 'The list is', value: order }, ...assumptions.map((value) => ({ label: 'Based on', value }))],
    choices: [...shown.map((r, i) => ({ id: `p${i + 1}`, label: r.title, note: r.note })), { id: 'none', label: 'None of these' }],
  });
}

// What our own numbers point at. Each gain is in people a month: money is only worked out in the model,
// where its assumptions are stated.
const PAGE_LIFTS = { low: 0, mid: 0.1, high: 0.25 };
export function propose(appDir, profile, { today, root } = {}) {
  const key = keyForProfile(profile, root ? { root } : {});
  const at = { root, today };
  const found = [];
  const missing = [];
  const put = (p) => found.push({ ...p, score: p.gain.mid * EVIDENCE[p.evidence] });

  for (const store of ['apple', 'play']) {
    if (profile.devices[store].length === 0) continue;
    const dims = { store };
    const baseline = measured(key, { hits: 'page.buyers', of: 'page.views', dims, ...at });
    const rate = dailyRate(key, 'page.views', { dims, ...at });
    if (!baseline || !rate || baseline.value <= 0 || baseline.value >= 1) {
      missing.push(`${store}: no visits and buyers of the store page were collected in the last four weeks`);
      continue;
    }
    const buyers = rate.perDay * baseline.value * MONTH;
    put({
      title: `New first screenshots on ${store === 'apple' ? 'the App Store' : 'Google Play'}`, kind: 'store', unit: 'more buyers a month', evidence: 'guess',
      gain: Object.fromEntries(ENDS.map((e) => [e, Math.round(buyers * PAGE_LIFTS[e])])),
      seen: `${percent(baseline.value)} of visitors buy (${baseline.hits} of ${baseline.of}, ${baseline.from} to ${baseline.to}). The lifts of 0, 10 and 25% are assumed`,
      test: inTime({ baseline, lift: { relative: PAGE_LIFTS.mid }, rate, ...limits(profile) }, today),
    });
  }

  let plan = null;
  try {
    plan = JSON.parse(readFileSync(planFile(appDir), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const counted = readNumbers(key, { metric: 'play.events', from: addDays(today, -28), to: addDays(today, -1), ...(root ? { root } : {}) });
  const count = (dims) => counted.filter((n) => Object.entries(dims).every(([k, v]) => n.dims[k] === v)).reduce((s, n) => s + n.value, 0);
  const rate = dailyRate(key, 'play.events', { dims: { event: 'first_run' }, ...at });
  if (!plan || !rate || rate.perDay === 0) {
    missing.push('play: nothing was counted in the game in the last four weeks');
    return { today, order: ORDER, proposals: inOrder(found), missing };
  }
  const players = rate.perDay * MONTH;
  for (const event of plan.events.filter((e) => e.kind === 'step')) {
    const steps = event.props.find((p) => p.name === 'step').values;
    const first = count({ event: 'first_run' });
    let before = { name: 'the first start', share: 1 };
    let worst = null;
    for (const step of steps) {
      const share = Math.min(1, count({ event: event.name, step }) / first);
      const lost = before.share - share;
      if (lost > 0 && (!worst || lost > worst.lost)) worst = { lost, share, from: before.name, to: step };
      before = { name: step, share };
    }
    if (!worst) continue;
    put({
      title: `Make it easier to get from "${worst.from}" to "${worst.to}"`, kind: 'play', unit: 'more players a month who get past it', evidence: 'own',
      gain: { low: 0, mid: Math.round(players * worst.lost * 0.25), high: Math.round(players * worst.lost * 0.5) },
      seen: `${percent(worst.lost, 0)} of new players stop there, more than at any other step of "${event.name}". Winning back a quarter (middle) or half (high) is assumed`,
      test: worst.share > 0 && worst.share < 1 ? inTime({ baseline: { value: worst.share, source: 'counted' }, lift: { absolute: worst.lost * 0.25 }, rate, windowDays: 1, ...limits(profile) }, today) : { ok: false, due: null, needed: null, route: 'before and after' },
    });
  }
  const unused = plan.events.filter((e) => ['feature', 'purchase'].includes(e.kind)).flatMap((e) => (e.props ?? []).filter((p) => p.type === 'choice')
    .flatMap((p) => p.values.filter((v) => count({ event: e.name, [p.name]: v }) === 0).map((v) => `${e.name}: ${v}`)));
  return { today, order: ORDER, proposals: inOrder(found), missing, ...(unused.length > 0 ? { neverSeen: unused } : {}) };
}
