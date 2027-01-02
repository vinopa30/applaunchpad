import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { markAsk, readAsk } from '../lib/desk.mjs';
import { unfinished } from '../lib/once.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { askDomain, buyDomain, candidates, domainOptions } from '../lib/site/domains.mjs';
import { CONTACT, patch } from './fixtures/site/app.mjs';
import { tmpDir } from './helpers.mjs';

const today = '2027-01-02';
const NAME = 'sampleapp.com';
const PERSON = { firstName: 'Pat', lastName: 'Example', email: CONTACT, phone: '+15555550100', address1: '1 Example Way', city: 'Town', state: 'CA', zip: '90000', country: 'US' };

function app({ live = true, limit = 2000, sample = false } = {}) {
  const dir = path.join(tmpDir(), 'app');
  execFileSync(process.execPath, [fileURLToPath(new URL('../bin/sl-sample.mjs', import.meta.url)), 'new', dir, '--profile', 'phone']);
  patch(dir, (p) => {
    p.sample = sample;
    p.site = { team: 'team_abc123', ...(limit === null ? {} : { domainLimitCents: limit }) };
    if (live) Object.assign(p, { live: { ...p.live, domain: true }, keychain: { ...p.keychain, vercel: 'token', domainContact: 'person' } });
  });
  return dir;
}
const lendKey = async (name, fn) => {
  const file = path.join(tmpDir(), 'key');
  writeFileSync(file, name === 'person' ? JSON.stringify(PERSON) : 'secret-token-value');
  return fn(file);
};

// A stand-in registrar whose prices can move.
function registrar(now = {}) {
  const state = { price: 11.25, renewal: 12.5, years: 1, available: true, status: 'completed', buy: null, ...now };
  const bought = [];
  const fetchImpl = async (url, { method, body }) => {
    const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
    if (method === 'POST') {
      bought.push({ route: url.pathname, body: JSON.parse(body) });
      return state.buy ? state.buy(json) : json({ orderId: 'ord_1', _links: {} });
    }
    if (url.pathname.endsWith('/availability')) return json({ available: state.available });
    if (url.pathname.endsWith('/price')) return json({ years: state.years, purchasePrice: state.price, renewalPrice: state.renewal, transferPrice: 1 });
    return json({ orderId: 'ord_1', status: state.status, domains: [{ domainName: NAME, status: state.status, price: state.price }] });
  };
  return { state, bought, options: { fetchImpl, lendKey, today } };
}
async function approved(dir, r, choice = 'once') {
  const ask = await askDomain(dir, NAME, r.options);
  markAsk(dir, ask.id, { state: 'ok', choice });
  return ask;
}

test('candidates come from the name and the handle', () => {
  const profile = { name: 'Café Garden', genre: 'puzzle', channels: { handle: '@PlayCafe' } };
  const list = candidates(profile);
  assert.deepEqual(list.slice(0, 2), ['playcafe.com', 'cafegarden.com']);
  assert.ok(list.includes('cafe-garden.com') && list.includes('cafegarden.games'));
  assert.equal(new Set(list).size, list.length);
});

test('options show both prices, source and day; one that cannot be read does not hide the rest', async () => {
  const dir = app({ live: false });
  const r = registrar();
  const { options } = await domainOptions(dir, { names: [NAME], ...r.options });
  assert.deepEqual([options[0].cents, options[0].renewalCents, options[0].readOn], [1125, 1250, today]);
  assert.match(options[0].source, /^https:\/\/api\.vercel\.com/);
  r.state.price = 'unknown';
  assert.equal((await domainOptions(dir, { names: [NAME], ...r.options })).options[0].cents, undefined);
  const none = await domainOptions(app({ live: false, sample: true }), { today, fetchImpl: () => { throw new Error('network'); } });
  assert.ok(none.options.length > 4 && none.options.every((o) => o.available === null));
});

test('the question names the exact price, the renewal and a choice about it', async () => {
  const dir = app({ limit: null });
  const ask = await askDomain(dir, NAME, registrar().options);
  assert.deepEqual(ask.money, { cents: 1125, currency: 'USD' });
  assert.match(JSON.stringify(ask.facts), /\$12\.50/);
  assert.match(ask.warning, /has set no limit/);
  assert.deepEqual(ask.choices.map((c) => c.id), ['renew', 'once']);
  await assert.rejects(askDomain(dir, NAME, registrar({ available: false }).options), /is not free/);
});

test('buys the approved domain once, keeps a receipt without personal data, and sets the address', async () => {
  const dir = app();
  const r = registrar();
  await approved(dir, r);
  const done = await buyDomain(dir, NAME, r.options);
  assert.deepEqual(r.bought.map((b) => [b.route, b.body.expectedPrice, b.body.years, b.body.autoRenew]), [[`/v1/registrar/domains/${NAME}/buy`, 11.25, 1, false]]);
  assert.equal(r.bought[0].body.contactInformation.email, CONTACT);
  const receipt = readFileSync(done.receipt, 'utf8');
  assert.match(receipt, /"orderId": "ord_1"/);
  assert.doesNotMatch(receipt + JSON.stringify(done), /Pat|5555550100|secret-token/);
  assert.equal(loadProfile(dir).site.domain, NAME);
  assert.equal((await buyDomain(dir, NAME, r.options)).already, true);
  assert.equal(r.bought.length, 1);
  await assert.rejects(buyDomain(dir, 'other.com', r.options), /already has the domain|already bought/);
});

test('refused, with nothing bought: every reason', async () => {
  const cases = [
    ['not approved', {}, async (dir, r) => { await askDomain(dir, NAME, r.options); }, /has not approved/],
    ['one cent over the approved price', {}, async (dir, r) => { await approved(dir, r); r.state.price = 11.26; }, /now costs \$11\.26, and the owner approved \$11\.25/],
    ['one cent over the limit', { limit: 1124 }, approved, /above the limit of \$11\.24/],
    ['a limit lowered since', {}, async (dir, r) => { await approved(dir, r); patch(dir, (p) => { p.site.domainLimitCents = 1000; }); }, /above the limit/],
    ['no limit', { limit: null }, approved, /has set no limit/],
    ['a limit that is not whole cents', { limit: 20.5 }, approved, /must be whole cents/],
    ['a dearer renewal', {}, async (dir, r) => { await approved(dir, r); r.state.renewal = 60; }, /renewing .* now costs \$60/],
    ['another length', {}, async (dir, r) => { await approved(dir, r); r.state.years = 2; }, /for 2 years/],
    ['taken since', {}, async (dir, r) => { await approved(dir, r); r.state.available = false; }, /not free any more/],
    ['another domain in the profile', {}, async (dir, r) => { await approved(dir, r); patch(dir, (p) => { p.site.domain = 'mine.example'; }); }, /already has the domain mine\.example/],
    ['under the studio', {}, async (dir, r) => { await approved(dir, r); patch(dir, (p) => { p.site.home = 'studio'; }); }, /studio's own address/],
    ['a limit in another currency', {}, async (dir, r) => { await approved(dir, r); patch(dir, (p) => { p.site.currency = 'EUR'; }); }, /limit is in EUR/],
    ['no registrant', {}, async (dir, r) => { await approved(dir, r); patch(dir, (p) => { delete p.keychain.domainContact; }); }, /domainContact/],
  ];
  for (const live of [true, false]) {
    for (const [name, setup, prepare, why] of cases) {
      if (!live && name === 'no registrant') continue;
      const dir = app({ ...setup, live });
      const r = registrar();
      await prepare(dir, r);
      await assert.rejects(buyDomain(dir, NAME, r.options), why, `${name}, ${live ? 'live' : 'rehearsal'}`);
      assert.deepEqual(r.bought, [], name);
      assert.deepEqual(unfinished(dir), [], name);
    }
  }
  const dir = app();
  const r = registrar();
  await approved(dir, r);
  await assert.rejects(buyDomain(dir, 'other.com', r.options), /nothing called "site\.domain\.other\.com"/);
  assert.equal(r.bought.length, 0);
});

test('recorded prices never stand for real ones when a purchase is live', async () => {
  const dir = app();
  const r = registrar();
  await approved(dir, r);
  writeFileSync(path.join(dir, 'store', 'fixture-site.json'), '[]');
  await assert.rejects(buyDomain(dir, NAME, r.options), /remove the recordings/);
  await assert.rejects(askDomain(dir, NAME, r.options), /remove the recordings/);
  assert.equal(r.bought.length, 0);
});

test('a lost answer never buys twice, not even another name; a clear refusal may be tried again', async () => {
  const dir = app();
  const r = registrar({ buy: (json) => json({ code: 'expected_price_mismatch', message: 'for Pat Example' }, 400) });
  await approved(dir, r);
  await assert.rejects(buyDomain(dir, NAME, r.options), (e) => /expected_price_mismatch/.test(e.message) && !/Pat/.test(e.message));
  for (const lose of [() => { throw new TypeError('gone'); }]) {
    r.state.buy = lose;
    await assert.rejects(buyDomain(dir, NAME, r.options));
  }
  assert.equal(r.bought.length, 2);
  r.state.buy = null;
  await assert.rejects(buyDomain(dir, NAME, r.options), /the answer was lost/);
  await assert.rejects(askDomain(dir, 'other.com', r.options), /the answer was lost/);
  assert.equal(r.bought.length, 2);
  assert.equal(loadProfile(dir).site.domain, undefined);
});

test('an unfinished or failed order is said and does not become the address', async () => {
  const dir = app();
  const r = registrar({ status: 'pending' });
  await approved(dir, r, 'renew');
  assert.match((await buyDomain(dir, NAME, r.options)).text, /not finished/);
  assert.equal(r.bought[0].body.autoRenew, true);
  assert.equal(loadProfile(dir).site.domain, undefined);
  r.state.status = 'failed';
  assert.match((await buyDomain(dir, NAME, r.options)).text, /order failed/);
  r.state.status = 'completed';
  await buyDomain(dir, NAME, r.options);
  assert.equal(loadProfile(dir).site.domain, NAME);
  assert.equal(r.bought.length, 1);
});

test('rehearsal: nothing is bought, a second purchase is refused there too, and a live one is not blocked by it', async () => {
  const dir = app({ live: false });
  const r = registrar();
  await approved(dir, r);
  const done = await buyDomain(dir, NAME, { ...r.options, lendKey: () => { throw new Error('a key was read'); } });
  assert.equal(done.rehearsal, true);
  const [request] = JSON.parse(readFileSync(done.wouldSend, 'utf8')).requests;
  assert.equal(request.body.expectedPrice, 11.25);
  assert.match(request.body.contactInformation, /from the Keychain/);
  assert.equal(r.bought.length, 0);
  assert.equal(loadProfile(dir).site.domain, undefined);
  await assert.rejects(buyDomain(dir, 'other.com', r.options), /already bought for this app/);
  patch(dir, (p) => { p.live.domain = true; p.keychain.vercel = 'token'; p.keychain.domainContact = 'person'; });
  await buyDomain(dir, NAME, r.options);
  assert.equal(r.bought.length, 1);
  assert.ok(existsSync(path.join(dir, 'store', 'site', 'domain-receipt.json')));
  assert.ok(readAsk(dir, `site.domain.${NAME}`));
});
