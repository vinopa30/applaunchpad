import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { makeBatch } from '../lib/content/batch.mjs';
import { readLog } from '../lib/content/log.mjs';
import { asksOf, postAsk, queueBatch, readyPosts } from '../lib/content/queue.mjs';
import { handOff, scheduleBatch } from '../lib/content/schedule.mjs';
import { contentStatus } from '../lib/content/status.mjs';
import { batchPaths } from '../lib/content/store.mjs';
import { editAsk, listAsks, markAsk, putAsk, readAsk } from '../lib/desk.mjs';
import { onceState } from '../lib/once.mjs';
import { deskPaths } from '../lib/paths.mjs';
import { addDecision, loadProfile, saveProfile } from '../lib/profile.mjs';
import { loadRound } from '../lib/rounds.mjs';
import { checkVideo } from '../lib/validate-video.mjs';
import { NOW, TODAY, write } from './fixtures/content/app.mjs';
import { A, LIVE_PROFILE, learn, ok, POSTS, QUESTION, queued, service, words } from './fixtures/content/batch.mjs';

test('a whole batch: made, checked, queued, rehearsed, and would-send.json says exactly what would go', async () => {
  const s = await queued();
  const paths = batchPaths(s.dir, s.id);
  const video = path.join(paths.media, 'pond.mp4');
  const { measured } = checkVideo(video, {});
  assert.equal(measured.size, '1080x1920');
  assert.ok(Math.abs(measured.seconds - 3.5) < 0.1);
  for (const f of ['sheets/pond.png', 'sheets/stall.png', 'media/stall.jpg']) assert.ok(existsSync(path.join(paths.dir, f)), f);
  assert.equal(JSON.parse(readFileSync(paths.review, 'utf8')).length, 3);
  assert.equal(s.queue.asked.length, 5);
  const ask = readAsk(s.dir, postAsk(s.id, 'pond', 'youtube'));
  assert.equal(ask.answerBy, '2027-03-02 07:00 America/New_York');
  assert.deepEqual(ask.facts.find((f) => f.label === 'Made for kids'), { label: 'Made for kids', value: 'no' });

  ok(s, 'pond/tiktok', 'pond/youtube', 'stall/facebook');
  markAsk(s.dir, postAsk(s.id, 'pond', 'instagram'), { state: 'no' });
  const result = await scheduleBatch(s.dir, s.p, s.id, { now: NOW });
  assert.equal(result.mode, 'rehearsal');
  const would = JSON.parse(readFileSync(paths.wouldSend, 'utf8'));
  assert.deepEqual(would.posts.map((p) => p.ask), [postAsk(s.id, 'pond', 'tiktok'), postAsk(s.id, 'stall', 'facebook'), postAsk(s.id, 'pond', 'youtube')].sort((a, b) => would.posts.findIndex((p) => p.ask === a) - would.posts.findIndex((p) => p.ask === b)));
  const youtube = would.posts.find((p) => p.channel === 'youtube');
  assert.deepEqual(youtube.request, {
    method: 'POST', url: 'https://api.postiz.com/public/v1/posts',
    body: {
      type: 'schedule', date: '2027-03-02T22:00:00.000Z', shortLink: false, tags: [],
      posts: [{
        integration: { id: 'int-youtube' }, value: [{ content: 'The pond, from empty to full.', image: [{ id: '<the id the upload gives>', path: '<the address the upload gives>' }] }],
        settings: { __type: 'youtube', title: 'A pond comes alive', type: 'public', selfDeclaredMadeForKids: 'no', tags: [{ value: 'garden', label: 'garden' }, { value: 'cozygames', label: 'cozygames' }], made_with_ai: false },
      }],
    },
  });
  const tiktok = would.posts.find((p) => p.channel === 'tiktok').request.body.posts[0];
  assert.equal(tiktok.value[0].content, 'Watch the pond come alive.\n\n#garden #cozygames');
  assert.equal(tiktok.settings.privacy_level, 'PUBLIC_TO_EVERYONE');
  assert.equal(tiktok.settings.brand_organic_toggle, true);
  const why = Object.fromEntries(would.heldBack.map((h) => [h.ask.split('.').slice(2).join('/'), h.why]));
  assert.match(why['pond/instagram'], /pulled/);
  assert.match(why['harvest/tiktok'], /not approved/);
  // a rehearsal leaves nothing behind that would stop the real run
  assert.equal(existsSync(deskPaths(s.dir).ledger), false);
  assert.deepEqual(readLog(s.dir), []);
  assert.equal(loadRound(s.dir, 'content', s.id).phase, 'queued');

  // with recorded answers the same client runs, and sends what the file says
  write(s.dir, 'store/fixture-content.json', [
    { method: 'POST', url: 'https://api.postiz.com/public/v1/upload', body: { id: 'm1', path: 'https://uploads.postiz.com/m1.mp4' } },
    { method: 'POST', url: 'https://api.postiz.com/public/v1/posts', body: [{ postId: 'p1', integration: 'int-tiktok' }] },
  ]);
  assert.equal((await scheduleBatch(s.dir, s.p, s.id, { now: NOW })).wouldSchedule.length, 3);

  const handed = await handOff(s.dir, s.p, s.id, { now: NOW });
  assert.equal(handed.posts.length, 3);
  assert.match(readFileSync(handed.posts.find((p) => p.channel === 'youtube').file, 'utf8'), /REHEARSAL[\s\S]*Title: A pond comes alive[\s\S]*Made for kids: no/);
  assert.equal(existsSync(deskPaths(s.dir).ledger), false);
});

test('making again leaves finished files alone, and queueing again keeps marks and the owner\'s words', async () => {
  const s = await queued();
  ok(s, 'harvest/tiktok');
  const mine = postAsk(s.id, 'pond', 'tiktok');
  editAsk(s.dir, mine, 'My own words.');
  markAsk(s.dir, mine, { state: 'ok' });
  const made = readFileSync(batchPaths(s.dir, s.id).made, 'utf8');
  await makeBatch(s.dir, s.p, s.id, { now: NOW });
  assert.equal(readFileSync(batchPaths(s.dir, s.id).made, 'utf8'), made);
  const later = '2027-03-01T15:00:00.000Z';
  assert.deepEqual((await queueBatch(s.dir, s.p, s.id, { now: later })).asked, []);
  const { go } = await readyPosts(s.dir, s.p, s.id, { now: later });
  assert.deepEqual(go.map((g) => [g.post, g.text]).sort(), [['harvest', 'How many baskets does one bed give?\n\n#garden #cozygames'], ['pond', 'My own words.']]);
  // taken out of the batch: not asked any more
  write(s.dir, path.relative(s.dir, batchPaths(s.dir, s.id).batch), { posts: POSTS().slice(0, 1).concat(QUESTION) });
  assert.deepEqual((await queueBatch(s.dir, s.p, s.id, { now: later })).removed, [postAsk(s.id, 'stall', 'facebook')]);
});

test('a changed file, a passed time, a too long edit and a changed audience each hold an approved post back', async () => {
  const s = await queued();
  ok(s, 'pond/tiktok', 'pond/youtube', 'harvest/tiktok');
  const why = async (now = NOW, p = s.p) => Object.fromEntries((await readyPosts(s.dir, p, s.id, { now })).held.map((h) => [h.ask.split('.').slice(2).join('/'), h.why]));
  assert.match((await why('2027-03-02T22:55:00.000Z'))['pond/tiktok'], /past or too soon/);
  addDecision(s.dir, { what: 'audience', value: { appleKids: true, playTargetAges: ['6-8'] }, on: '2027-03-01' });
  assert.match((await why(NOW, loadProfile(s.dir)))['pond/youtube'], /audience decision changed/);
  writeFileSync(path.join(batchPaths(s.dir, s.id).media, 'harvest.mp4'), 'other');
  assert.match((await why())['harvest/tiktok'], /changed after/);
  await assert.rejects(queueBatch(s.dir, s.p, s.id, { now: NOW }), /not made[\s\S]*harvest/);
});

test('the one-day window: only with the owner\'s switch, only unmarked, only once the time is over', async () => {
  const s = await queued();
  const [pulled, wanted, edited, free] = [['pond', 'tiktok'], ['pond', 'instagram'], ['pond', 'youtube'], ['harvest', 'tiktok']].map((x) => postAsk(s.id, ...x));
  // the ask says when it was put; the window runs from there
  const since = Date.parse(readAsk(s.dir, free).madeAt);
  const hours = (n) => new Date(since + n * 3600000).toISOString();
  for (const { ask } of listAsks(s.dir, { kind: 'post' })) putAsk(s.dir, { ...Object.fromEntries(Object.entries(ask).filter(([k]) => k !== 'madeAt')), data: { ...ask.data, at: hours(100) } });
  markAsk(s.dir, pulled, { state: 'no' });
  markAsk(s.dir, wanted, { state: 'change', note: 'louder' });
  markAsk(s.dir, edited, { state: 'no' });
  editAsk(s.dir, edited, 'Other words.'); // clears the mark, which must not read as "never marked"
  const go = async (p, n) => (await readyPosts(s.dir, p, s.id, { now: hours(n) })).go.map((g) => g.ask);
  const open = { ...s.p, posting: { ...s.p.posting, unmarkedIsOk: true } };
  assert.deepEqual(await go(s.p, 30), []);
  assert.deepEqual(await go(open, 23), []);
  assert.deepEqual((await go(open, 30)).sort(), [free, postAsk(s.id, 'stall', 'facebook')].sort());
  writeFileSync(path.join(batchPaths(s.dir, s.id).media, 'harvest.mp4'), 'other');
  assert.deepEqual(await go(open, 30), [postAsk(s.id, 'stall', 'facebook')]);
});

test('live: each post goes out once, one upload serves every channel, and the key stays hidden', async () => {
  const s = await queued({ profile: LIVE_PROFILE });
  ok(s, 'pond/tiktok', 'pond/instagram', 'pond/youtube', 'stall/facebook');
  const { seen, options } = service();
  const first = await scheduleBatch(s.dir, s.p, s.id, { now: NOW, ...options });
  assert.equal(first.scheduled.length, 4);
  assert.equal(seen.uploads, 2);
  assert.deepEqual([...seen.keys], ['secret-key']);
  assert.ok(seen.posts.every((p) => p.type === 'schedule'));
  const again = await scheduleBatch(s.dir, s.p, s.id, { now: NOW, ...options });
  assert.deepEqual([again.scheduled.length, again.already.length, seen.posts.length], [0, 4, 4]);
  assert.equal(readLog(s.dir).length, 4);
  assert.doesNotMatch(JSON.stringify([first, readLog(s.dir), onceState(s.dir, readLog(s.dir)[0].key)]), /secret-key/);
  // the batch can go on after the first post's time is past, and the folders leave out what is out
  const later = '2027-03-03T12:00:00.000Z';
  assert.equal((await queueBatch(s.dir, s.p, s.id, { now: later })).sent.length, 4);
  ok(s, 'harvest/tiktok');
  const handed = await handOff(s.dir, s.p, s.id, { now: later });
  assert.deepEqual(handed.posts.map((p) => p.channel).sort(), ['tiktok']);
  assert.equal((await scheduleBatch(s.dir, s.p, s.id, { now: later, ...options })).scheduled.length, 0);
  assert.equal(seen.posts.length, 4);
  assert.equal(loadRound(s.dir, 'content', s.id).phase, 'scheduled');
});

test('live: a lost answer is never tried again, a refusal is', async () => {
  const s = await queued({ profile: LIVE_PROFILE });
  ok(s, 'pond/tiktok', 'harvest/tiktok');
  const lost = service({ posts: () => ({ drop: true }) });
  const first = await scheduleBatch(s.dir, s.p, s.id, { now: NOW, ...lost.options });
  assert.equal(first.failed[0].tryAgain, false);
  assert.match(first.stopped, /not tried/);
  const full = service({ posts: () => ({ status: 429 }) });
  const second = await scheduleBatch(s.dir, s.p, s.id, { now: NOW, ...full.options });
  assert.match(second.heldBack.map((h) => h.why).join(), /nobody knows whether it went out/);
  assert.equal(second.failed[0].tryAgain, true);
  const fine = service();
  const third = await scheduleBatch(s.dir, s.p, s.id, { now: NOW, ...fine.options });
  assert.deepEqual(third.scheduled.map((x) => x.ask), [postAsk(s.id, 'harvest', 'tiktok')]);
});

test('live: a channel the scheduler lost, or that is not written down, holds its posts back', async () => {
  const s = await queued({ profile: LIVE_PROFILE });
  ok(s, 'pond/tiktok', 'stall/facebook');
  const { seen, options } = service();
  seen.broken = 'tiktok';
  const p = { ...s.p, channels: { ...s.p.channels, facebook: { url: 'https://www.facebook.com/sampleapp', connectedOn: TODAY } } };
  saveProfile(s.dir, p);
  const result = await scheduleBatch(s.dir, p, s.id, { now: NOW, ...options });
  assert.equal(seen.posts.length, 0);
  assert.match(result.heldBack.map((h) => h.why).join(), /facebook is not connected[\s\S]*tiktok has to be connected again/);
  await assert.rejects(scheduleBatch(s.dir, { ...s.p, keychain: {} }, s.id, { now: NOW }), /names no key/);
});

test('live: what went out before the log was written is caught up, not sent again', async () => {
  const s = await queued({ profile: LIVE_PROFILE });
  ok(s, 'pond/tiktok');
  const { seen, options } = service();
  await scheduleBatch(s.dir, s.p, s.id, { now: NOW, ...options });
  const log = path.join(s.dir, 'store/content/posts.jsonl');
  rmSync(log);
  await scheduleBatch(s.dir, s.p, s.id, { now: NOW, ...options });
  assert.equal(seen.posts.length, 1);
  const [line] = readLog(s.dir);
  assert.deepEqual([line.postId, line.channel, line.learn.subject], ['post-1', 'tiktok', 'pond']);
  assert.ok(asksOf(s.dir, s.id).length > 0);
});

test('live: "No" counts while the batch is being sent, and after it was', async () => {
  const s = await queued({ profile: LIVE_PROFILE });
  ok(s, 'pond/tiktok', 'harvest/tiktok');
  const [pond, harvest] = [postAsk(s.id, 'pond', 'tiktok'), postAsk(s.id, 'harvest', 'tiktok')];
  const { seen, options } = service();
  seen.onUpload = () => { if (seen.uploads === 2) markAsk(s.dir, harvest, { state: 'no' }); };
  const first = await scheduleBatch(s.dir, s.p, s.id, { now: NOW, ...options });
  assert.deepEqual(first.scheduled.map((x) => x.ask), [pond]);
  assert.match(first.heldBack.find((h) => h.ask === harvest).why, /pulled/);
  markAsk(s.dir, pond, { state: 'no' });
  assert.deepEqual(contentStatus(s.dir, s.p, { now: NOW }).pulledButStillScheduled, [`${s.id}/pond on tiktok`]);
  assert.deepEqual((await scheduleBatch(s.dir, s.p, s.id, { now: NOW, ...options })).takenBack, ['pond on tiktok']);
  await scheduleBatch(s.dir, s.p, s.id, { now: NOW, ...options });
  assert.deepEqual(seen.removed, ['post-1'], 'once');
  assert.equal(seen.posts.length, 1);
  const status = contentStatus(s.dir, s.p, { now: NOW });
  assert.deepEqual([status.pulledButStillScheduled, status.channels.find((c) => c.channel === 'tiktok').postsAhead], [[], 0]);
});
