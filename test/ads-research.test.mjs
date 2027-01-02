import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { approvedAsk, editAsk, markAsk, readAsk } from '../lib/desk.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { forArea } from '../lib/research.mjs';
import { assertFresh, loadPlatforms, parseMarket, PLATFORMS, recordFacts, staleFacts } from '../lib/ads/facts.mjs';
import { appleLink, askPick, decide, pickId } from '../lib/ads/plan.mjs';
import { groupAds, makeWork, readResearch, takeResearch } from '../lib/ads/research.mjs';
import { files, openRound, startRound } from '../lib/ads/round.mjs';
import { storeLink, tagFor } from '../lib/ads/tags.mjs';
import { app, fixture, researched, TODAY } from './ads-helpers.mjs';

test('every platform fact has its source on the platform\'s own site, its day and whether it is confirmed', () => {
  const all = loadPlatforms(app());
  for (const id of PLATFORMS) {
    for (const [name, f] of Object.entries(all[id].facts)) {
      const host = new URL(f.source).hostname;
      assert.ok(all[id].hosts.some((h) => host === h || host.endsWith(`.${h}`)), `${id} ${name}: ${host}`);
      assert.match(f.checkedOn, /^\d{4}-\d\d-\d\d$/);
      assert.equal(typeof f.confirmed, 'boolean');
    }
    assert.equal(all[id].facts.paidApps.confirmed, false); // no platform says it
  }
});

test('facts older than 60 days stop the round until they are read again', () => {
  const dir = app();
  assertFresh(loadPlatforms(dir), ['reddit'], '2027-03-02');
  assert.throws(() => assertFresh(loadPlatforms(dir), ['reddit'], '2027-03-03'), /read again/);
  const again = Object.entries(loadPlatforms(dir).reddit.facts).map(([fact, f]) => ({ platform: 'reddit', fact, value: f.value, source: f.source, checkedOn: '2027-03-03', confirmed: true }));
  recordFacts(dir, again, { today: '2027-03-03' });
  assert.deepEqual(staleFacts(loadPlatforms(dir), ['reddit'], '2027-03-03'), []);
  const one = again[0];
  assert.throws(() => recordFacts(dir, [{ ...one, source: 'https://blog.example.com/x' }], { today: '2027-03-03' }), /platform itself/);
  assert.throws(() => recordFacts(dir, [{ ...one, value: 'anything' }], { today: '2027-03-03' }), /must look like/);
  const safe = again.find((f) => f.fact === 'safe');
  assert.throws(() => recordFacts(dir, [{ ...safe, value: { '4:5': { top: 20 } } }], { today: '2027-03-03' }), /as fractions/);
  assert.throws(() => recordFacts(dir, [{ ...one, value: null }], { today: '2027-03-03' }), /must look like/);
  assert.throws(() => recordFacts(dir, [{ ...one, checkedOn: '2027-04-01' }], { today: '2027-03-03' }), /future/);
});

test('ads are grouped by idea; kept is 30 days, strong 90, and all-new means still testing', () => {
  const { ads, readOn } = fixture('found.json');
  const { ideas, testing, undated } = groupAds(ads, readOn);
  const [top] = ideas;
  assert.deepEqual([top.kept, top.strong, top.longest, top.games.length, top.signal], [2, 1, 122, 2, 'shared-pattern']);
  const of = (name) => ideas.find((i) => i.idea === name);
  assert.equal(of('A quiet evening').longest, 33); // up to the day it was last shown, not today
  assert.equal(of('No timers').signal, 'many-variants');
  assert.equal(of('Visitors').signal, null);
  assert.deepEqual(testing, ['Leaf Rush']);
  assert.equal(undated, 1);
});

test('the work file tells the researcher nothing private', () => {
  const dir = app();
  const { round } = startRound(dir, { today: TODAY });
  const work = makeWork(dir, round, loadProfile(dir), { today: TODAY });
  const text = readFileSync(work.file, 'utf8');
  for (const word of ['Sample App', 'com.example', '654321', '123456789']) assert.ok(!text.includes(word), word);
  assert.deepEqual(work.countries, ['US', 'GB', 'CA', 'AU', 'NZ', 'IE']);
});

test('research gives a verdict per market, with estimates called estimates', () => {
  const { dir, round } = researched();
  const report = readFileSync(files(dir, round.id).research, 'utf8');
  assert.match(report, /\$2\.54 at a 15% store cut, \$2\.09 at 30%/);
  assert.match(report, /Estimate: \$3\.00 to \$5\.00 for an install, mostly of free apps/);
  assert.match(report, /expect to lose money/);
  assert.match(report, /2\.99 ÷ 1\.20 = 2\.49/);
  assert.match(report, /no source found/);
  const { markets, ideas } = readResearch(dir, round.id);
  assert.deepEqual(markets.map((m) => m.verdict), ['first', 'first', 'later', 'skip']);
  assert.ok(ideas[0].finding);
  assert.equal(forArea(dir, 13).length, 3); // only ideas with a signal
  assert.match(readFileSync(path.join(dir, 'store', 'research', 'ads.md'), 'utf8'), /Still testing.*Leaf Rush/);
  assert.equal(round.phase, 'pick');
});

test('bad research is refused whole: nothing is filed', () => {
  const dir = app();
  const { round } = startRound(dir, { today: TODAY });
  const bad = (change) => () => takeResearch(dir, round, loadProfile(dir), change(fixture('found.json')), { today: TODAY });
  assert.throws(bad((f) => { f.ads[0].startedOn = '2027-02-01'; return f; }), /startedOn/);
  assert.throws(bad((f) => { f.markets[1].cost.source = 'a friend'; return f; }), /cost must be/);
  assert.throws(bad((f) => { f.markets[0].market = 'meta/UK'; return f; }), /not a market/);
  assert.throws(bad((f) => { f.findings[0].text = 'This works.'; return f; }), /it works/);
  assert.throws(bad((f) => ({ ...f, readOn: '2026-10-01' })), /60 days/);
  assert.throws(bad(() => null), /readOn/);
  assert.equal(forArea(dir, 13).length + forArea(dir, 16).length, 0);
  assert.ok(!existsSync(files(dir, round.id).found));
  assert.ok(!existsSync(path.join(files(dir, round.id).dir, '.trial')));
});

test('nothing goes on without the owner\'s decision, and it is recorded with its day', () => {
  const { dir, round } = researched();
  const say = (more) => decide(dir, round, { markets: ['meta/US/apple', 'apple-ads/US/apple'], budget: '300 USD total', on: TODAY, ...more }, { today: TODAY });
  assert.throws(() => say({ on: undefined }), /--on/);
  assert.throws(() => say({ on: '2027-01-02' }), /future/);
  assert.throws(() => say({ markets: ['reddit/US/apple'] }), /not researched/);
  assert.throws(() => say({ budget: '300 EUR total' }), /USD/);
  assert.throws(() => say({ markets: ['tiktok/US/apple'], budget: '100 USD total' }), /does not reach/);
  assert.equal(loadProfile(dir).ads.decidedOn, undefined);
  const said = say({});
  assert.deepEqual(said.markets, ['apple-ads/US/apple', 'meta/US/apple']); // test order
  assert.deepEqual(loadProfile(dir).ads, { appleProviderToken: '654321', markets: said.markets, budget: { cents: 30000, currency: 'USD', per: 'total' }, decidedOn: TODAY });
  assert.equal(openRound(dir).phase, 'kit');
});

test('the desk asks without naming a budget, and its answer cannot be contradicted', () => {
  const { dir, round } = researched();
  askPick(dir, round, loadProfile(dir));
  const id = pickId(round);
  assert.doesNotMatch(readAsk(dir, id).text, /Budget: \d/);
  const say = (budget) => decide(dir, round, { markets: ['meta/US/apple'], budget, on: TODAY }, { today: TODAY });
  editAsk(dir, id, 'Markets: meta/US/apple\nBudget: 100 USD total');
  markAsk(dir, id, { state: 'ok' });
  assert.ok(approvedAsk(dir, id));
  assert.throws(() => say('500 USD total'), /something else on the desk/);
  assert.equal(say('100 USD total').split[0].share, '$100.00');
  markAsk(dir, id, { state: 'no' });
  assert.throws(() => say('100 USD total'), /has not approved/);
});

test('a free app or an undecided price cannot be given a test budget', () => {
  const { dir, round } = researched({ change: { price: { amount: null, currency: 'USD', decidedOn: null, products: [] } } });
  assert.throws(() => decide(dir, round, { markets: ['meta/US/apple'], budget: '100 USD total', on: TODAY }, { today: TODAY }), /has not decided the price/);
});

test('store links carry the tag inside the stores\' limits', () => {
  const dir = app();
  const all = loadPlatforms(dir);
  const profile = loadProfile(dir);
  const longest = tagFor('2027-12-31-z', 'reddit/US/apple', 'abcdefghij', all);
  assert.ok(longest.length <= 30, longest);
  for (const id of PLATFORMS) assert.ok(tagFor('2027-12-31-z', `${id}/US/apple`, 'abcdefghij', all).length <= 30);
  assert.equal(storeLink(profile, 'meta/US/apple', 'a-b', all).url, 'https://apps.apple.com/app/apple-store/id123456789?pt=654321&ct=a-b&mt=8');
  const play = new URL(storeLink(profile, 'meta/US/play', 'a-b', all).url);
  assert.equal(play.searchParams.get('id'), 'com.example.sampleapp');
  assert.equal(new URLSearchParams(play.searchParams.get('referrer')).get('utm_campaign'), 'a-b');
  assert.equal(storeLink(profile, 'apple-ads/US/apple', 'a-b', all).url, null);
  assert.equal(storeLink({ ...profile, ads: {} }, 'meta/US/apple', 'a', all).missing, true);
  assert.throws(() => tagFor('2027-01-01-a', 'meta/US/apple', 'Bad Idea', all));
  assert.throws(() => parseMarket('meta/UK/apple'), /GB/);
  assert.throws(() => parseMarket('apple-ads/US/play'), /only in the App Store/);
  assert.throws(() => appleLink(dir, { appId: '999999999', providerToken: '1234', on: TODAY }), /another Apple ID/);
});

test('a round is resumed, not doubled', () => {
  const dir = app();
  const first = startRound(dir, { today: TODAY });
  assert.deepEqual(startRound(dir, { today: TODAY }), { round: first.round, resumed: true });
  writeFileSync(path.join(files(dir, first.round.id).dir, 'note.txt'), '');
  assert.equal(openRound(dir).id, first.round.id);
});
