import assert from 'node:assert/strict';
import test from 'node:test';
import { blocks, siteFacts, siteHome, taggedLink } from '../lib/site/facts.mjs';
import { patch, siteApp, writeFaq } from './fixtures/site/app.mjs';

const app = (options) => siteApp('phone', { video: false, stills: 0, ...options });

test('every missing fact is named at once, and nothing is invented for it', async () => {
  const dir = await app({ facts: false });
  assert.throws(() => siteFacts(dir), (e) => /no public contact address/.test(e.message) && /audience is not decided/.test(e.message));
});

test('what the app collects needs the owner\'s reason, and more when it is for children', async () => {
  const dir = await app();
  assert.deepEqual(siteFacts(dir).collects, []);
  patch(dir, (p) => { p.collects = ['Crash reports']; });
  assert.throws(() => siteFacts(dir), /collects "Crash reports", and site\.dataUse does not say why/);
  patch(dir, (p) => { p.site.dataUse = { 'Crash reports': 'To fix crashes. Only we see them.' }; });
  assert.equal(siteFacts(dir).collects[0].use, 'To fix crashes. Only we see them.');
  patch(dir, (p) => { p.audience.playTargetAges = ['6-8', '9-12']; });
  assert.throws(() => siteFacts(dir), /site\.childrenText/);
});

test('a store link must be this app\'s own page', async () => {
  const dir = await app();
  assert.deepEqual(Object.values(siteFacts(dir).stores).map((s) => s.url), [null, null]);
  for (const [links, why] of [
    [{ play: 'https://play.google.com/store/apps/details?id=com.example.other' }, /is the page of "com\.example\.other"/],
    [{ apple: 'https://apps.apple.com.evil.test/app/id123' }, /not an App Store page/],
    [{ apple: 'javascript:alert(1)' }, /not an App Store page/],
  ]) {
    const before = patch(dir, (p) => { p.links = { ...p.links, apple: null, play: null, ...links }; });
    assert.ok(before);
    assert.throws(() => siteFacts(dir), why);
  }
  patch(dir, (p) => { p.ids.ascAppId = '999'; p.links = { ...p.links, play: null, apple: 'https://apps.apple.com/us/app/x/id123' }; });
  assert.throws(() => siteFacts(dir), /is the page of app 123/);
});

test('store links carry a tag; Apple\'s only with the provider token it needs', () => {
  const play = new URL(taggedLink('play', 'https://play.google.com/store/apps/details?id=a.b', { place: 'home' }));
  assert.equal(play.searchParams.get('id'), 'a.b');
  assert.equal(play.searchParams.get('utm_campaign'), 'site-home');
  assert.equal(new URLSearchParams(play.searchParams.get('referrer')).get('utm_source'), 'site');
  assert.equal(taggedLink('apple', 'https://apps.apple.com/app/id1', { place: 'home' }), 'https://apps.apple.com/app/id1');
  assert.equal(taggedLink('apple', 'https://apps.apple.com/app/id1', { place: 'home', providerToken: '77' }), 'https://apps.apple.com/app/id1?pt=77&ct=site-home&mt=8');
});

test('the address comes from the domain, or from the project until there is one', () => {
  const p = { name: 'Sample App' };
  assert.equal(siteHome(p).base, 'https://sample-app.vercel.app');
  assert.equal(siteHome({ ...p, site: { domain: 'sample.example' } }).base, 'https://sample.example');
  assert.throws(() => siteHome({ ...p, site: { home: 'studio' } }), /which of the studio's addresses/);
  assert.throws(() => siteHome({ ...p, site: { domain: 'Sample.example/x' } }), /not a domain name/);
});

test('store text becomes paragraphs and lists, and a broken FAQ file is said', async () => {
  assert.deepEqual(blocks('One\ntwo\n\n- a\n\u2022 b\nEnd'), [{ text: 'One two' }, { list: ['a', 'b'] }, { text: 'End' }]);
  const dir = await app();
  writeFaq(dir, '{');
  assert.throws(() => siteFacts(dir), /faq\.json/);
  writeFaq(dir, [{ id: 'a', question: 'Q?' }]);
  assert.throws(() => siteFacts(dir), /list of/);
});

test('a price is given only once the owner has decided it', async () => {
  const dir = await app();
  assert.equal(siteFacts(dir).price, null);
  patch(dir, (p) => { p.price.amount = 2.99; });
  assert.equal(siteFacts(dir).price, null);
  patch(dir, (p) => { p.price.decidedOn = '2027-01-01'; });
  assert.equal(siteFacts(dir).price, 'USD 2.99');
  patch(dir, (p) => { p.price.amount = 0; p.price.products = [{ id: 'x', amount: 1 }]; });
  assert.equal(siteFacts(dir).price, 'Free, with in-app purchases');
});
