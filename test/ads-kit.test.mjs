import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { askState, markAsk } from '../lib/desk.mjs';
import { find } from '../lib/library.mjs';
import { loadProfile, saveProfile } from '../lib/profile.mjs';
import { probe } from '../lib/validate-video.mjs';
import { loadPlatforms, PLATFORMS } from '../lib/ads/facts.mjs';
import { makeHandoff, STEPS } from '../lib/ads/handoff.mjs';
import { checkKit, makeKit, readAds } from '../lib/ads/kit.mjs';
import { decide } from '../lib/ads/plan.mjs';
import { outside, safeArea } from '../lib/ads/render.mjs';
import { adultBatch, askReview, recordAdults } from '../lib/ads/review.mjs';
import { files, openRound } from '../lib/ads/round.mjs';
import { checkVariant, wordProblems } from '../lib/ads/text.mjs';
import { app, decided, fixture, footage, idea, MIDDLE, picture, TODAY } from './ads-helpers.mjs';

const today = { today: TODAY };
const check = (dir, round, kit) => checkKit(dir, round, loadProfile(dir), kit, today);

test('the words an ad may not use', () => {
  const profile = loadProfile(app());
  const said = (text, country = 'US') => wordProblems(text, { profile, names: ['Tiny Pond', 'Moss'], country }).join('; ');
  for (const [text, why] of [
    ['Calmer than Zorbling', /banned word/], ['Like Tiny Pond but slower', /another product/], ['Better than Moss', /another product/],
    ['A game for kids', /made for adults/], ['Rated 4.8 by gardeners', /ratings/], ['★★★★★', /ratings/], ['The #1 garden game', /rank/],
    ['Loved by millions of players', /popularity/], ['Turn the sound on', /sound/], ['Play for free', /"free"/], ['50% off', /offer/], ['Hurry, it ends soon', /hurry/],
    ['Only $1.99', /other than the decided/], ['Out on 5 May', /date/], ['Grow 🌱', /emoji/], ['Grow!!', /punctuation/], ['GROW it', /capitals/],
  ]) assert.match(said(text), why, text);
  for (const text of ['A garden free of timers', 'No ads, no timers.', 'Soft moss on old stones', 'Stress-free evenings', 'No timers, no hurry', 'Yours for $2.99']) assert.equal(said(text), '', text);
  assert.match(said('Yours for $2.99', 'GB'), /not what people pay/);
  assert.match(wordProblems('$2.99', { profile: { ...profile, price: { ...profile.price, decidedOn: null } }, country: 'US' }).join(), /has not decided/);
});

test('each text keeps to its platform and names the device, main target first', () => {
  const dir = app();
  const all = loadPlatforms(dir);
  const of = (market, variant, profile = loadProfile(dir)) => checkVariant(variant, { market, platform: all[market.split('/')[0]], profile, names: [] }).problems.join('; ');
  assert.equal(of('google/US/play', { headline: 'A slow garden on your phone', description: 'It grows while you rest.' }), '');
  assert.match(of('google/US/play', { headline: 'A slow garden on your phone now', description: 'x' }), /31 characters; the limit is 30/);
  assert.match(of('google/US/play', { headline: 'Grow on your phone!', description: 'x' }), /exclamation/);
  assert.match(of('tiktok/US/apple', { text: 'For iPhone #garden' }), /"#"/);
  assert.match(of('snapchat/US/apple', { headline: 'A slow garden' }), /which device/);
  assert.match(of('snapchat/US/apple', { headline: 'For iPhone and Android' }), /other store/);
  assert.match(of('snapchat/US/play', { headline: 'Phone or iPhone' }), /other store/);
  assert.match(of('snapchat/US/apple', { headline: 'For iPad and iPhone' }), /before the iPhone/);
  assert.match(of('snapchat/US/apple', { headline: 'For iPhone', body: 'x' }), /does not take/);
  const tablet = loadProfile(app({ kind: 'tablet' }));
  assert.equal(of('snapchat/US/apple', { headline: 'A slow garden for iPad' }, tablet), '');
  assert.match(of('snapchat/US/apple', { headline: 'For iPad and iPhone' }, tablet), /not for in this store/);
});

test('safe zones: the strictest of the platforms, and lower down on TikTok narrower still', () => {
  const all = loadPlatforms(app());
  const area = safeArea('9:16', [all.meta, all.tiktok]);
  assert.deepEqual([area.top, area.bottom, area.left], [0.14, 0.35, 0.112]);
  assert.equal(outside([0.2, 0.2, 0.6, 0.1], area), false);
  assert.equal(outside([0.2, 0.4, 0.6, 0.1], area), true); // under the buttons at the right
  assert.equal(outside([0.2, 0.05, 0.2, 0.1], area), true);
});

test('a kit is refused for every fault at once, and lists the footage it lacks', async () => {
  const { dir, round, finding } = decided();
  const wrongShape = footage(dir, { scene: 'square', size: '1080x1080', seconds: 1 });
  const withUi = footage(dir, { scene: 'ui', size: '1080x1920', seconds: 8, ui: 'on' });
  const cut = (item, more = {}) => ({ shape: '9:16', clips: [{ item, in: 0, out: 7, action: MIDDLE }], ...more });
  const clean = await check(dir, round, { ideas: ['a', 'b', 'c'].map((id) => idea(id, finding)) });
  assert.deepEqual(clean.problems, []);
  assert.ok(clean.missing.some((m) => m.scene === 'pond' && m.size === '1080x1920'));
  assert.ok(clean.missing.some((m) => m.shape === '4:5' && m.scene === null)); // not spoken of in the kit
  const { problems } = await check(dir, round, { ideas: [
    idea('a', finding, { cuts: [cut(wrongShape.id)] }),
    idea('b', 'a13-00000000', { cuts: [cut(withUi.id, { captions: [{ text: 'Only $1', from: 0, to: 2 }] })] }),
    idea('b', finding, { texts: { 'meta/US/apple': [] } }),
    idea('d', finding, { cuts: [cut(withUi.id, { music: { file: 'audio/other.wav' } })], stills: [{ shape: '1:1', item: 'x', action: MIDDLE }] }),
  ] });
  const all = problems.join('\n');
  for (const why of [/never cropped/, /shows the game's interface/, /not in the research folder/, /names a price/, /used twice/, /3 to 5 text variants, it has 0/, /not one of the profile's tracks/, /no chosen platform takes this shape/]) assert.match(all, why);
  assert.match((await check(dir, round, { ideas: [idea('a', finding)] })).problems.join(), /it takes 3 to 5/);
  assert.match((await check(dir, round, null)).problems.join(), /must be an object/);
});

test('captions and the key action have to be where the platform leaves room', async () => {
  const { dir, round, finding } = decided();
  const { id } = footage(dir, { scene: 'pond', size: '1080x1920', seconds: 7 });
  const kit = (action, captions = []) => ({ ideas: [idea('a', finding, { cuts: [{ shape: '9:16', clips: [{ item: id, in: 0, out: 7, action }], captions }] }), idea('b', finding), idea('c', finding)] });
  assert.match((await check(dir, round, kit([0.3, 0.7, 0.3, 0.2]))).problems.join(), /own buttons/);
  assert.match((await check(dir, round, kit([0.3, 0.15, 0.3, 0.2], [{ text: 'It grows while you rest', from: 0, to: 3 }]))).problems.join(), /covers the key action/);
  assert.deepEqual((await check(dir, round, kit(MIDDLE, [{ text: 'It grows while you rest', from: 0, to: 3 }]))).problems, []);
  assert.match((await check(dir, round, kit(undefined))).problems.join(), /needs "action"/);
});

test('search words are held to the same rules', async () => {
  const { dir, round, finding } = decided({ markets: ['apple-ads/US/apple'] });
  const words = (terms) => ({ ideas: [], keywords: { 'apple-ads/US/apple': { finding, why: 'They search for it.', terms } } });
  assert.deepEqual((await check(dir, round, words([{ term: 'garden game', match: 'exact' }]))).problems, []);
  assert.match((await check(dir, round, words([{ term: 'tiny pond', match: 'exact' }]))).problems.join(), /another product/);
  assert.match((await check(dir, round, words([{ term: 'kids games', match: 'broad' }]))).problems.join(), /made for adults/);
  assert.match((await check(dir, round, { ideas: [] })).problems.join(), /there are none/);
});

test('from the kit to the hand-off: only what was passed, approved and unchanged goes on', async () => {
  const { dir, round, finding } = decided();
  const pond = footage(dir, { scene: 'pond', size: '1080x1920', seconds: 7 });
  const tall = await picture(dir, { scene: 'bed', size: '1080x1350' });
  const cut = { shape: '9:16', clips: [{ item: pond.id, in: 0, out: 3, action: MIDDLE }, { item: pond.id, in: 4, out: 7, action: MIDDLE }], captions: [{ text: 'It grows while you rest', from: 1, to: 5 }] };
  const still = { shape: '4:5', item: tall.id, action: [0.3, 0.5, 0.3, 0.3], caption: 'A slow garden' };
  const kit = { ideas: [
    idea('grow', finding, { cuts: [cut], stills: [still] }),
    idea('calm', finding, { cuts: [{ ...cut, captions: [] }] }),
    idea('later', finding),
  ] };
  writeFileSync(files(dir, round.id).kit, JSON.stringify(kit));
  const before = find(dir).length;
  const listing = path.join(dir, 'store', 'listing');
  const made = await makeKit(dir, round, loadProfile(dir), today);
  assert.deepEqual(made.problems, []);
  assert.deepEqual(made.ads.map((a) => a.id), ['grow.meta-us-apple', 'calm.meta-us-apple']);
  assert.deepEqual(made.notMade, [{ ad: 'later.meta-us-apple', why: 'it has no video yet' }]);
  assert.equal(find(dir).length, before, 'the library is left alone');
  assert.ok(!existsSync(listing), 'so is the store listing');
  const { ads } = readAds(dir, round.id);
  const video = path.join(dir, 'store', ads[0].files[0].file);
  const is = probe(video);
  assert.deepEqual([is.size, Math.round(is.seconds), is.audioCodec], ['1080x1920', 6, 'aac']);

  // the same kit again keeps the same files, or every mark of the owner would be lost
  const first = readFileSync(video);
  await makeKit(dir, openRound(dir), loadProfile(dir), today);
  assert.ok(first.equals(readFileSync(video)));

  // nobody has looked at them yet
  let current = openRound(dir);
  assert.equal(askReview(dir, current).asked.length, 0);
  assert.throws(() => makeHandoff(dir, current, loadProfile(dir), today), /comes later/);
  const batch = adultBatch(dir, current);
  assert.ok(batch[0].sheets.length === 1 && batch[0].pictures.length === 1);
  const verdict = (ad, v, reasons = []) => ({ id: ad.id, print: ad.print, verdict: v, reasons });
  assert.throws(() => recordAdults(dir, current, [{ ...verdict(batch[0], 'pass'), print: 'x' }]), /another version/);
  assert.throws(() => recordAdults(dir, current, [verdict(batch[1], 'fail')]), /needs its reasons/);
  recordAdults(dir, current, [verdict(batch[0], 'pass'), verdict(batch[1], 'fail', ['a cartoon mascot speaks to children'])]);
  const asked = askReview(dir, current);
  assert.deepEqual(asked.asked, [`ads.${round.id}.grow.meta-us-apple`]);
  assert.match(asked.held[0].why, /cartoon mascot/);
  current = openRound(dir);
  const [id] = asked.asked;
  const { ask } = askState(dir, id);
  assert.ok(ask.facts.some((f) => f.label === 'Text 2, primary text') && ask.media.length === 2 && ask.why.includes(finding));
  assert.throws(() => makeHandoff(dir, current, loadProfile(dir), today), /approved no ad yet/);
  markAsk(dir, id, { state: 'ok' });

  const out = makeHandoff(dir, current, loadProfile(dir), today);
  assert.deepEqual(out.ads, ['grow.meta-us-apple']);
  const folder = path.join(files(dir, round.id).handoff, 'meta', 'us-apple');
  assert.ok(readFileSync(path.join(folder, 'grow', path.basename(video))).equals(first));
  assert.match(readFileSync(path.join(folder, 'LINKS.txt'), 'utf8'), /ct=270101a-meta-usi-grow/);
  assert.match(readFileSync(path.join(folder, 'SETUP.md'), 'utf8'), /The owner does this/);
  const plan = JSON.parse(readFileSync(path.join(files(dir, round.id).handoff, 'plan.json'), 'utf8'));
  assert.equal(plan.markets.reduce((s, m) => s + m.cents, 0), 10000);
  const words = readFileSync(path.join(files(dir, round.id).handoff, 'plan.md'), 'utf8');
  assert.match(words, /\$100\.00 in total/);
  assert.match(words, /or fewer: stop/);
  assert.ok(!existsSync(path.join(folder, 'calm')));

  // a file changed after the approval drops the ad
  appendFileSync(video, 'x');
  assert.throws(() => makeHandoff(dir, openRound(dir), loadProfile(dir), today), /changed after/);
  writeFileSync(video, first);
  // so does a verdict that was for another version, a market no longer picked, and a deleted file
  const built = files(dir, round.id).adults;
  const verdicts = readFileSync(built, 'utf8');
  writeFileSync(built, '{}');
  assert.throws(() => makeHandoff(dir, openRound(dir), loadProfile(dir), today), /has not seen it/);
  writeFileSync(built, verdicts);
  assert.ok(makeHandoff(dir, openRound(dir), loadProfile(dir), today));
  const profile = loadProfile(dir);
  assert.throws(() => makeHandoff(dir, openRound(dir), { ...profile, bannedWords: ['plot'] }, today), /words no longer hold/);
  assert.throws(() => makeHandoff(dir, openRound(dir), { ...profile, ads: { ...profile.ads, appleProviderToken: '999' } }, today), /another one now/);
  decide(dir, openRound(dir), { markets: ['meta/GB/apple'], budget: '100 USD total', on: TODAY }, today);
  assert.throws(() => makeHandoff(dir, { ...openRound(dir), phase: 'review' }, loadProfile(dir), today), /no longer one the owner picked/);
  rmSync(video);
  assert.throws(() => makeHandoff(dir, { ...openRound(dir), phase: 'review' }, loadProfile(dir), today), /approved no ad/);
});

test('without the two Apple numbers no kit is made, since its links could not be counted', async () => {
  const { dir, round, finding } = decided();
  saveProfile(dir, { ...loadProfile(dir), ids: { bundleId: 'com.example.sampleapp', packageName: 'com.example.sampleapp' } });
  assert.match((await check(dir, round, { ideas: ['a', 'b', 'c'].map((id) => idea(id, finding)) })).problems.join(), /Apple ID not recorded/);
});

test('the planted examples: what a word list catches, and what is left to the reviewer', () => {
  const profile = loadProfile(app());
  const planted = fixture('adults-planted.json');
  assert.ok(planted.some((p) => p.expect === 'fail') && planted.some((p) => p.expect === 'pass'));
  for (const p of planted.filter((one) => one.expect === 'pass')) {
    for (const t of p.texts) assert.deepEqual(Object.values(t).flatMap((text) => wordProblems(text, { profile })), [], p.id);
  }
});

test('every platform has its steps, with nothing left open in them', () => {
  const given = { days: 14, daily: '$7.00', money: 'Give each $1.00.', storeName: 'App Store', devices: 'phones', tags: ['a-tag'] };
  for (const id of PLATFORMS) {
    const steps = STEPS[id](given);
    assert.ok(steps.length > 2, id);
    assert.doesNotMatch(steps.join(), /undefined|\$\{/, id);
  }
  assert.match(STEPS.tiktok(given).join(), /18 and over/);
});
