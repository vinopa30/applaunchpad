import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { priceSummary, readFindings, recordDecision } from '../lib/price.mjs';
import { loadProfile, saveProfile } from '../lib/profile.mjs';
import { createRun } from '../lib/run-record.mjs';
import { tmpDir } from './helpers.mjs';

const BIN = fileURLToPath(new URL('../bin/sl-price.mjs', import.meta.url));
const good = JSON.parse(readFileSync(new URL('./fixtures/shapes/profile.good.json', import.meta.url), 'utf8'));
const TODAY = '2027-01-01';
const PACK = { id: 'extra_levels', name: 'Extra levels', amount: 0.99 };

const profileWith = (price) => ({
  ...structuredClone(good),
  price: { amount: 2.99, currency: 'USD', decidedOn: null, products: [], ...price },
});

function appWith(price) {
  const dir = tmpDir();
  saveProfile(dir, profileWith(price));
  return dir;
}

const finding = (more) => ({
  area: 8, date: '2026-12-20', source: 'https://example.com/game', sureness: 'seen',
  text: 'A similar puzzle game sells for $4.49.', ...more,
});

const text = (result) => result.summary.join('\n');
const money = (string) => string.match(/\$\d+(\.\d+)?/g) ?? [];

test('$2.99 nets $2.54 at 15% and $2.09 at 30%, with the working shown', () => {
  const result = priceSummary(profileWith({}), { today: TODAY });
  assert.ok(text(result).includes('$2.99 × 0.85 = $2.5415 → $2.54'), text(result));
  assert.ok(text(result).includes('$2.99 × 0.70 = $2.093 → $2.09'), text(result));
  assert.deepEqual(result.lines.map((l) => [l.cut, l.net]), [[15, 2.54], [30, 2.09]]);
});

test('a half cent rounds up, where floating point would round it down', () => {
  const up = priceSummary(profileWith({ amount: 1.5, products: [{ id: 'tip', name: 'Tip', amount: 0.35 }] }), { today: TODAY });
  assert.ok(text(up).includes('$1.50 × 0.85 = $1.275 → $1.28'), text(up));
  assert.ok(text(up).includes('$0.35 × 0.70 = $0.245 → $0.25'), text(up));
});

test('a currency with no cents rounds to whole units', () => {
  const result = priceSummary(profileWith({ amount: 150, currency: 'JPY' }), { today: TODAY });
  assert.ok(text(result).includes('JPY 150 × 0.85 = JPY 127.5 → JPY 128'), text(result));
});

test('an amount with more decimals than the currency has is refused', () => {
  assert.throws(() => priceSummary(profileWith({ amount: 2.995 })), /2\.995/);
});

test('each in-app product gets the same working', () => {
  const result = priceSummary(profileWith({ products: [PACK] }), { today: TODAY });
  assert.ok(text(result).includes('$0.99 × 0.85 = $0.8415 → $0.84'));
  assert.ok(text(result).includes('$0.99 × 0.70 = $0.693 → $0.69'));
  assert.equal(result.lines.filter((l) => l.id === 'extra_levels').length, 2);
});

test('a free app shows no net lines and says so', () => {
  const result = priceSummary(profileWith({ amount: 0, decidedOn: TODAY }), { today: TODAY });
  assert.deepEqual(result.lines, []);
  assert.match(text(result), /free/i);
  assert.doesNotMatch(text(result), /×/);
});

test('a free app with a product shows net lines for the product only', () => {
  const result = priceSummary(profileWith({ amount: 0, products: [PACK] }), { today: TODAY });
  assert.deepEqual([...new Set(result.lines.map((l) => l.id))], ['extra_levels']);
});

test('needsDecision is true until a decision is on record', () => {
  const result = priceSummary(profileWith({}));
  assert.equal(result.needsDecision, true);
  assert.match(result.reason, /no price decision/i);
});

test('a decided profile with no fingerprint counts as decided for its current products', () => {
  assert.equal(priceSummary(profileWith({ decidedOn: TODAY, products: [PACK] })).needsDecision, false);
});

test('an unchanged product list does not ask again; a changed one does', () => {
  const dir = appWith({ amount: null });
  recordDecision(dir, { amount: 2.99, currency: 'USD', products: [PACK, { id: 'b', amount: 1.99 }], on: TODAY });
  const profile = loadProfile(dir);
  assert.equal(profile.price.decidedOn, TODAY);
  assert.equal(typeof profile.price.decidedFor, 'string');
  assert.equal(priceSummary(profile).needsDecision, false);
  // order in the file is not a change
  profile.price.products.reverse();
  assert.equal(priceSummary(profile).needsDecision, false);

  for (const products of [
    [PACK],
    [...profile.price.products, { id: 'c', amount: 0.99 }],
    profile.price.products.map((p) => ({ ...p, amount: 3.99 })),
  ]) {
    const changed = priceSummary({ ...profile, price: { ...profile.price, products } });
    assert.equal(changed.needsDecision, true, JSON.stringify(products));
    assert.match(changed.reason, /products changed/i);
  }
});

test('recordDecision refuses what it cannot record, and changes nothing', () => {
  const dir = appWith({ amount: null });
  const before = readFileSync(appPaths(dir).profile, 'utf8');
  const decision = { amount: 2.99, currency: 'USD', on: TODAY };
  for (const bad of [
    { amount: -1 }, { amount: null }, { amount: 2.999 }, { currency: 'usd' }, { on: '2027-02-30' },
    { products: [{ name: 'no id', amount: 1 }] }, { products: [{ id: 'a' }] }, { products: [PACK, PACK] },
  ]) {
    assert.throws(() => recordDecision(dir, { ...decision, ...bad }), Error, JSON.stringify(bad));
  }
  assert.equal(readFileSync(appPaths(dir).profile, 'utf8'), before);
});

test('recordDecision keeps the products on record when none are given', () => {
  const dir = appWith({ products: [PACK] });
  recordDecision(dir, { amount: 2.99, currency: 'USD', on: TODAY });
  assert.deepEqual(loadProfile(dir).price.products, [PACK]);
});

test('similar games are listed as context with source and date, and only pricing findings', () => {
  const result = priceSummary(profileWith({}), {
    today: TODAY,
    findings: [finding(), finding({ area: 1, text: 'Not about price.' }), finding({ area: '8', date: '2026-10-01', text: 'Older one.' })],
  });
  assert.match(text(result), /A similar puzzle game sells for \$4\.49\..*https:\/\/example\.com\/game.*2026-12-20/);
  assert.doesNotMatch(text(result), /Not about price/);
  assert.match(result.summary.find((l) => l.includes('Older one.')), /older than 60 days/);
  assert.doesNotMatch(result.summary.find((l) => l.includes('$4.49')), /older than/);
});

test('an undecided price shows no amount the profile or the findings did not give, and recommends nothing', () => {
  const blank = priceSummary(profileWith({ amount: null }), { today: TODAY, findings: [finding()] });
  assert.deepEqual(money(text(blank)), ['$4.49']);
  assert.deepEqual(blank.lines, []);

  const none = priceSummary(profileWith({ amount: null }), { today: TODAY });
  assert.deepEqual(money(text(none)), []);

  // a price not yet decided: only it and its own working
  const proposed = priceSummary(profileWith({}), { today: TODAY });
  const allowed = ['$2.99', '$2.5415', '$2.54', '$2.093', '$2.09'];
  assert.deepEqual(money(text(proposed)).filter((m) => !allowed.includes(m)), []);

  for (const result of [blank, none, proposed]) {
    assert.doesNotMatch(text(result), /recommend|suggest|should|advis|\bbest\b|propose|ideal/i);
  }
});

test('readFindings reads json and jsonl files under store/research and counts what it cannot read', () => {
  const dir = appWith({});
  const research = appPaths(dir).research;
  mkdirSync(path.join(research, 'deeper'), { recursive: true });
  writeFileSync(path.join(research, 'a.json'), JSON.stringify([finding({ text: 'one' }), { area: 8 }]));
  writeFileSync(path.join(research, 'deeper', 'b.jsonl'), `${JSON.stringify(finding({ text: 'two' }))}\n{"cut`);
  writeFileSync(path.join(research, 'note.md'), '# not a finding');
  const { findings, skipped } = readFindings(dir);
  assert.deepEqual(findings.map((f) => f.text).sort(), ['one', 'two']);
  assert.equal(skipped, 2);
  assert.deepEqual(readFindings(tmpDir()), { findings: [], skipped: 0 });
});

const run = (...args) => JSON.parse(execFileSync(process.execPath, [BIN, ...args], { encoding: 'utf8' }));
const exit = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });

test('sl-price writes the run price.json and prints it, and exits 0 either way', () => {
  const dir = appWith({ amount: null });
  const { id } = createRun(dir, { app: 'Sample App' });
  const asked = run('--dir', dir);
  assert.equal(asked.needsDecision, true);
  assert.deepEqual(JSON.parse(readFileSync(runPaths(dir, id).price, 'utf8')), asked);
  assert.deepEqual(Object.keys(asked).sort(),
    ['amount', 'currency', 'decidedOn', 'lines', 'needsDecision', 'reason', 'summary']);

  const productsFile = path.join(dir, 'products.json');
  writeFileSync(productsFile, JSON.stringify([PACK]));
  run('decide', '--dir', dir, '--amount', '2.99', '--currency', 'USD', '--on', TODAY, '--products', productsFile);
  const shown = run('--dir', dir, '--run', id);
  assert.equal(shown.needsDecision, false);
  assert.equal(shown.decidedOn, TODAY);
  assert.equal(shown.amount, 2.99);
});

// the review page shows price.json, so a decision must not leave the old "no price yet" in it
test('sl-price decide rewrites the summary the unfinished run already has, and makes none where there is none', () => {
  const dir = appWith({ amount: null });
  const { id } = createRun(dir, { app: 'Sample App' });
  const decide = () => run('decide', '--dir', dir, '--amount', '2.99', '--currency', 'USD', '--on', TODAY);
  decide();
  assert.equal(existsSync(runPaths(dir, id).price), false);
  run('--dir', dir);
  run('decide', '--dir', dir, '--amount', '3.99', '--currency', 'USD', '--on', TODAY);
  assert.equal(JSON.parse(readFileSync(runPaths(dir, id).price, 'utf8')).amount, 3.99);
});

test('sl-price keeps the products of a hand-written decision, so a later change asks again', () => {
  const dir = appWith({ decidedOn: TODAY });
  createRun(dir, { app: 'Sample App' });
  assert.equal(run('--dir', dir).needsDecision, false);
  const profile = loadProfile(dir);
  profile.price.products = [PACK];
  saveProfile(dir, profile);
  assert.equal(run('--dir', dir).needsDecision, true);
});

test('sl-price exits 2 on bad usage and 1 on an error', () => {
  const dir = appWith({});
  assert.equal(exit('--nope').status, 2);
  assert.equal(exit('decide', '--dir', dir, '--amount', '2.99').status, 2);
  assert.equal(exit('--dir', dir, '--amount', '2.99').status, 2);
  const noRun = exit('--dir', dir);
  assert.equal(noRun.status, 1);
  assert.match(noRun.stderr, /^sl-price:/);
  assert.equal(exit('--dir', dir, '--run', '2027-01-01-z').status, 1);
  assert.equal(exit('decide', '--dir', dir, '--amount', 'cheap', '--currency', 'USD', '--on', TODAY).status, 1);
  assert.match(exit('--bad').stderr, /owner has said the price/);
});
