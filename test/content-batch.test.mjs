import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { checkBatch, freeTimes, makeBatch, newBatch, newPosts } from '../lib/content/batch.mjs';
import { makePicture, makeSheet, makeVideo } from '../lib/content/media.mjs';
import { addToLog } from '../lib/content/log.mjs';
import { queueBatch } from '../lib/content/queue.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { add } from '../lib/library.mjs';
import { checkVideo, toolPath } from '../lib/validate-video.mjs';
import { makeFrames, tmpDir } from './helpers.mjs';
import { contentApp, NOW, TODAY } from './fixtures/content/app.mjs';
import { A, learn, music, POSTS, problems, QUESTION, started, words } from './fixtures/content/batch.mjs';

test('free times spread over the week, keep to the owner\'s number and skip what is taken', () => {
  const posting = { timezone: 'America/New_York', perWeek: { tiktok: 3, youtube: 9 }, times: { tiktok: ['18:00'], youtube: ['09:00', '17:00'] } };
  const free = freeTimes(posting, 'tiktok', { earliest: '2027-03-02T12:00:00.000Z', taken: [{ date: '2027-03-09', time: '18:00' }], weeks: 2 });
  assert.deepEqual(free.map((f) => f.date), ['2027-03-02', '2027-03-04', '2027-03-06', '2027-03-11', '2027-03-13']);
  const many = freeTimes(posting, 'youtube', { earliest: '2027-03-01T12:00:00.000Z', taken: [], weeks: 1 });
  assert.equal(many.length, 9);
  assert.equal(new Set(many.map((f) => `${f.date} ${f.time}`)).size, 9);
  assert.deepEqual([1, 2, 7, 10, 14].map(newPosts), [0, 1, 2, 3, 4]);
});

test('a batch needs the owner\'s plan and posting times first', async () => {
  const dir = await contentApp();
  assert.throws(() => newBatch(dir, loadProfile(dir), { now: NOW }), /no content plan/);
  assert.throws(() => newBatch(dir, { ...loadProfile(dir), posting: undefined }, { now: NOW }), /owner has not decided/);
});

test('times are given once and kept, in the owner\'s zone', async () => {
  const s = await started();
  const first = await checkBatch(s.dir, s.p, s.id, { now: NOW });
  assert.deepEqual(first.problems, []);
  const [pond, harvest] = first.posts;
  assert.deepEqual(pond.channels.map((c) => `${c.channel} ${c.date} ${c.time} ${c.at}`), [
    'tiktok 2027-03-02 18:00 2027-03-02T23:00:00.000Z', 'instagram 2027-03-02 18:30 2027-03-02T23:30:00.000Z', 'youtube 2027-03-02 17:00 2027-03-02T22:00:00.000Z',
  ]);
  assert.equal(harvest.channels[0].date, '2027-03-04');
  const again = await checkBatch(s.dir, s.p, s.id, { now: '2027-03-02T12:00:00.000Z' });
  assert.deepEqual(again.posts[0].channels[0].at, pond.channels[0].at);
  // after the clock change the wall time stays and the moment moves
  const posts = POSTS();
  Object.assign(posts[0].channels.tiktok, { date: '2027-03-16', time: '18:00' });
  const later = await started({ posts });
  assert.equal((await checkBatch(later.dir, later.p, later.id, { now: NOW })).posts[0].channels[0].at, '2027-03-16T22:00:00.000Z');
});

test('times outside the owner\'s, in the past or over the week\'s number are refused', async () => {
  const at = (date, time) => { const posts = POSTS(); Object.assign(posts[0].channels.tiktok, { date, time }); return posts; };
  assert.match(await problems(at('2027-03-05', '03:00')), /not one of the owner's times/);
  assert.match(await problems(at('2027-02-26', '18:00')), /past or too soon/);
  const posts = ['02', '03', '04', '05'].map((d, i) => ({ ...QUESTION, id: `p${i}`, new: i === 0 ? 'x' : undefined, channels: { tiktok: words(`Words ${'abcd'[i]} number ${i} ${'efgh'[i]}`, { date: `2027-03-${d}`, time: '18:00' }) } }));
  assert.match(await problems(posts), /already has the 3 posts/);
});

test('3 in 10 posts try something new, and really do', async () => {
  const none = POSTS();
  delete none[1].new;
  assert.match(await problems(none), /0 of 3 posts try something new; it must be 1/);
  const fake = POSTS();
  fake[1].learn = learn();
  assert.match(await problems(fake), /every one of its tags was used before/);
});

test('posts too alike are refused, in the batch and against what went out', async () => {
  const posts = POSTS();
  posts[1].channels.tiktok.text = 'Watch the pond come alive now.';
  posts[1].video.clips = [{ library: A, in: 0.5, out: 4 }];
  const said = await problems(posts);
  assert.match(said, /nearly the same as "pond"/);
  assert.match(said, /same footage as "pond"/);
  const s = await started();
  addToLog(s.dir, { key: 'k', batch: '2027-02-15-a', post: 'old', channel: 'tiktok', at: '2027-02-16T23:00:00.000Z', text: 'Watch the pond come alive.\n\n#garden #cozygames', clips: [], learn: {} });
  assert.match((await checkBatch(s.dir, s.p, s.id, { now: NOW })).problems.join(), /nearly the same as "old" of 2027-02-15-a/);
});

test('wrong footage, unlisted music, a hidden price and an open audience question are all said', async () => {
  const posts = POSTS();
  posts[0].video = { clips: [{ library: 'cut+tour@480x270+off', in: 0, out: 9 }], captions: [{ text: 'Only $3', from: 0, to: 1, place: 'top' }], music: { file: 'audio/hit.mp3' } };
  const said = await problems(posts, { audience: { appleKids: null, playTargetAges: null, decidedOn: null } });
  for (const wanted of [/would be stretched/, /ends at 9, it is 8/, /states a price/, /"audio\/hit.mp3" is not in the profile/, /never guessed/]) assert.match(said, wanted);
  const silent = POSTS();
  delete silent[1].video.music;
  assert.match(await problems(silent), /no sound/);
});

test('missing footage becomes a shot list, and only its post waits', async () => {
  const posts = POSTS();
  posts[1].video.clips = [{ need: { scene: 'night-garden', seconds: 4 } }];
  const s = await started({ posts });
  const made = await makeBatch(s.dir, s.p, s.id, { now: NOW });
  assert.equal(made.made, 2);
  assert.deepEqual(made.waiting, ['harvest']);
  const [shot] = JSON.parse(readFileSync(made.shotlist, 'utf8')).scenes;
  assert.deepEqual([shot.scene, shot.seconds, shot.interface, shot.settings.presets], ['night-garden', 5, 'off', ['master-9x16']]);
  const queue = await queueBatch(s.dir, s.p, s.id, { now: NOW });
  assert.deepEqual(queue.waiting, ['harvest']);
  assert.equal(queue.asked.length, 4);
  posts[1].video.clips = [{ need: { scene: 'seed-shop', seconds: 4 } }];
  assert.match(await problems(posts), /cannot be shot as clean moving footage/);
});

test('footage from a folder of frames, a picture out of a video, and the sheet of a long video', async () => {
  const dir = await contentApp();
  const work = tmpDir();
  await makeFrames(path.join(work, 'frames'), { w: 108, h: 192, count: 60 });
  add(dir, { file: path.join(work, 'frames'), kind: 'frames', scene: 'bed', size: '108x192', seconds: 2, interface: 'off', run: '2027-03-01-a', today: TODAY });
  const out = path.join(work, 'v.mp4');
  await makeVideo(dir, loadProfile(dir), { video: { clips: [{ library: 'frames+bed@108x192+off', in: 0.5, out: 2 }, { library: A, in: 2, out: 3 }], music, voice: [] }, size: '270x480', out });
  const { measured } = checkVideo(out, {});
  assert.deepEqual([measured.size, Number(measured.seconds.toFixed(1)), measured.audioCodec], ['270x480', 2.5, 'aac']);
  const still = path.join(work, 's.jpg');
  assert.equal((await makePicture(dir, { library: A, at: 1 }, { out: still })).size, '270x480');
  await assert.rejects(makePicture(dir, { library: A, at: 20 }, { out: still }), /no picture at 20/);
  const long = path.join(work, 'long.mp4');
  execFileSync(toolPath('ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=5:duration=100', '-pix_fmt', 'yuv420p', long]);
  assert.equal((await makeSheet(long, path.join(work, 'sheet.png'), 100)).count, 60);
});
