import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { limitProblems, limitsAge, finalText, surfaceOf, wordingProblems } from '../lib/content/limits.mjs';
import { handleIn, madeForKids, postingOf, recordChannel, recordPosting } from '../lib/content/settings.mjs';
import { localOf, momentOf, weekOf } from '../lib/content/time.mjs';
import { loadProfile, saveProfile } from '../lib/profile.mjs';
import { tmpDir } from './helpers.mjs';

const SAMPLE = JSON.parse(readFileSync(new URL('../sample/template/store/profile.phone.json', import.meta.url), 'utf8'));
const app = (more = {}) => { const d = tmpDir(); mkdirSync(path.join(d, 'store')); saveProfile(d, { ...SAMPLE, ...more }); return d; };
const POSTING = { timezone: 'America/New_York', perWeek: { tiktok: 3 }, times: { tiktok: ['18:00'] } };

test('a wall clock time is the right moment on both sides of a clock change', () => {
  assert.equal(momentOf('2027-03-13', '18:00', 'America/New_York'), '2027-03-13T23:00:00.000Z');
  assert.equal(momentOf('2027-03-14', '18:00', 'America/New_York'), '2027-03-14T22:00:00.000Z');
  assert.equal(momentOf('2027-03-14', '02:30', 'America/New_York'), null, 'the clocks jump over it');
  assert.equal(momentOf('2027-11-07', '01:30', 'America/New_York'), '2027-11-07T05:30:00.000Z', 'the first of the two');
  assert.equal(momentOf('2027-06-01', '00:15', 'Asia/Kathmandu'), '2027-05-31T18:30:00.000Z');
  assert.equal(momentOf('2027-10-03', '00:30', 'Pacific/Auckland'), '2027-10-02T11:30:00.000Z');
  assert.deepEqual(localOf('2027-03-14T22:00:00.000Z', 'America/New_York'), { date: '2027-03-14', time: '18:00' });
  assert.equal(weekOf('2027-01-03'), '2026-12-28');
});

test('each surface holds the words to its own limits', () => {
  const tiktok = surfaceOf('short', 'tiktok');
  assert.deepEqual(limitProblems(tiktok, { text: 'a'.repeat(2200) }), []);
  assert.match(limitProblems(tiktok, { text: '🌱'.repeat(1101) })[0], /2202 long/); // counted in UTF-16 there
  const reel = surfaceOf('short', 'instagram');
  const many = Array.from({ length: 31 }, (_, i) => `tag${i}`);
  assert.match(limitProblems(reel, { text: finalText(reel, { text: 'x', tags: many }), tags: many }).join(), /31 hashtags/);
  const short = surfaceOf('short', 'youtube');
  assert.match(limitProblems(short, { text: 'x' }).join(), /title is 0/);
  assert.match(limitProblems(short, { text: 'a < b', title: 'Fine' }).join(), /"<"/);
  assert.match(limitProblems(short, { text: '', title: 'Fine', tags: Array.from({ length: 51 }, (_, i) => `tag number${i}`) }).join(), /tags are/);
  assert.equal(finalText(short, { text: 'x', tags: ['garden'] }), 'x');
  assert.equal(surfaceOf('long', 'tiktok'), null);
  assert.match(limitProblems(tiktok, { text: 'x', tags: ['two words'] }).join(), /cannot be a hashtag/);
});

test('banned words, wording for children and an undecided price are found in any text', () => {
  assert.match(wordingProblems('Better than zorbling', SAMPLE).join(), /banned word/);
  assert.match(wordingProblems('A garden for kids', SAMPLE).join(), /for kids/);
  assert.match(wordingProblems('Only $4.99', SAMPLE).join(), /price/);
  assert.deepEqual(wordingProblems('Only $4.99', { ...SAMPLE, price: { ...SAMPLE.price, amount: 4.99, decidedOn: '2027-01-01' } }), []);
  assert.deepEqual(wordingProblems('Grow a calm garden.', SAMPLE), []);
});

test('limits say when they are old and what was never confirmed', () => {
  assert.deepEqual(limitsAge('2027-02-01').stale, []);
  assert.ok(limitsAge('2027-06-01').stale.includes('tiktok'));
  assert.ok(limitsAge('2027-02-01').unconfirmed.includes('facebook-text.text'));
});

test('posting: a gap is said, and the switch for unmarked posts is never set by a command', () => {
  assert.throws(() => postingOf(SAMPLE), /owner has not decided/);
  const dir = app();
  const opts = { on: '2027-01-01', today: '2027-01-02' };
  assert.throws(() => recordPosting(dir, { ...POSTING, unmarkedIsOk: true }, opts), /owner sets it/);
  assert.throws(() => recordPosting(dir, { ...POSTING, timezone: 'Mars/Base' }, opts), /not a time zone/);
  assert.throws(() => recordPosting(dir, { ...POSTING, perWeek: { tiktok: 9 } }, opts), /at least 2 times/);
  assert.throws(() => recordPosting(dir, POSTING, { ...opts, on: '2027-01-03' }), /future/);
  recordPosting(dir, POSTING, opts);
  const got = postingOf(loadProfile(dir));
  assert.equal(got.pullHours, 24);
  assert.equal(got.unmarkedIsOk, false);
});

test('a channel is recorded only with its own kind of address', () => {
  const dir = app();
  const opts = { on: '2027-01-01', today: '2027-01-01' };
  for (const url of ['https://www.tiktok.com/', 'https://tiktok.example.com/@a', 'http://www.tiktok.com/@a', 'nonsense']) assert.throws(() => recordChannel(dir, 'tiktok', { url, ...opts }));
  const made = recordChannel(dir, 'tiktok', { url: 'https://www.tiktok.com/@sampleapp', schedulerId: 'abc', ...opts });
  assert.equal(made.handle, 'sampleapp');
  assert.equal(loadProfile(dir).channels.handle, 'sampleapp');
  assert.throws(() => recordChannel(dir, 'instagram', { url: 'https://www.instagram.com/sampleapp/', schedulerId: 'abc', ...opts }), /already the one of tiktok/);
  assert.equal(handleIn('youtube', 'https://www.youtube.com/channel/UC123'), null);
});

test('made for kids follows the audience decision and is never guessed', () => {
  const is = (audience, posting) => madeForKids({ ...SAMPLE, audience, posting });
  const on = { decidedOn: '2027-01-01', appleKids: false };
  assert.equal(madeForKids(SAMPLE), null);
  assert.equal(is({ ...on, playTargetAges: ['13-15', '18 and over'] }), false);
  assert.equal(is({ ...on, playTargetAges: ['5 and under', '6-8'] }), true);
  assert.equal(is({ ...on, playTargetAges: ['9-12', '18 and over'] }), null, 'a mix is the owner\'s to answer');
  assert.equal(is({ ...on, playTargetAges: ['9-12', '18 and over'] }, { madeForKids: false }), false);
  assert.equal(is({ ...on, appleKids: true, playTargetAges: null }), true);
  assert.equal(is({ ...on, appleKids: true, playTargetAges: null }, { madeForKids: false }), null, 'the two answers disagree');
  assert.equal(is({ ...on, playTargetAges: null }), null);
});
