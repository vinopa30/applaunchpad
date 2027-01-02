// A batch of three posts in the sample app, and a scheduler that answers as its public pages show.
import assert from 'node:assert/strict';
import { cpSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkBatch, makeBatch, newBatch } from '../../../lib/content/batch.mjs';
import { storePlan } from '../../../lib/content/plan.mjs';
import { postAsk, queueBatch } from '../../../lib/content/queue.mjs';
import { markAsk } from '../../../lib/desk.mjs';
import { loadProfile, saveProfile } from '../../../lib/profile.mjs';
import { findingId, forArea } from '../../../lib/research.mjs';
import { tmpDir } from '../../helpers.mjs';
import { contentApp, LIVE, NOW, planOf, TODAY, write } from './app.mjs';

export const learn = (more = {}) => ({ opening: 'finished garden', subject: 'pond', sound: 'theme', captionStyle: 'one line', ...more });
export const music = { file: 'audio/theme.wav', gainDb: -3, fadeOut: 1 };
export const words = (text, more = {}) => ({ text, tags: ['garden', 'cozygames'], ...more });
export const A = 'cut+pond@270x480+off';
export const B = 'cut+harvest@270x480+off';
export const POSTS = () => [
  {
    id: 'pond', series: 'grow', learn: learn(),
    channels: { tiktok: words('Watch the pond come alive.'), instagram: words('Watch the pond come alive.'), youtube: words('The pond, from empty to full.', { title: 'A pond comes alive' }) },
    video: { clips: [{ library: A, in: 0, out: 3.5 }], captions: [{ text: 'From empty to full', from: 0.5, to: 2, place: 'top' }], music },
  },
  {
    id: 'harvest', series: 'grow', new: 'opens with a question', learn: learn({ opening: 'question', subject: 'harvest' }),
    channels: { tiktok: words('How many baskets does one bed give?') }, video: { clips: [{ library: B, in: 1, out: 4.5 }], music },
  },
  { id: 'stall', series: 'day-picture', learn: learn({ subject: 'market stall', sound: 'none' }), channels: { facebook: words('The stall opens at first light.') }, picture: { library: 'still+stall@1200x900+off' } },
];
export const QUESTION = { ...POSTS()[1] };

// One app with an approved plan and an open batch; posts are made once and copied by the tests that need them.
export async function started({ posts = POSTS(), profile = {} } = {}) {
  const dir = await contentApp(profile);
  const ids = [21, 22, 23, 24].map((n) => findingId(forArea(dir, n)[0]));
  storePlan(dir, loadProfile(dir), planOf(ids), { today: TODAY });
  markAsk(dir, 'content.plan', { state: 'ok' });
  const made = newBatch(dir, loadProfile(dir), { now: NOW });
  write(dir, path.relative(dir, made.file), { posts });
  return { dir, id: made.batch, p: loadProfile(dir), made };
}
export const problems = async (posts, profile) => { const s = await started({ posts, profile }); return (await checkBatch(s.dir, s.p, s.id, { now: NOW })).problems.join('\n'); };
let made; // the files of the batch are made once per process
export async function queued({ profile = {} } = {}) {
  if (!made) {
    const s = await started();
    assert.deepEqual((await makeBatch(s.dir, s.p, s.id, { now: NOW })).failed, []);
    made = { ...s, queue: await queueBatch(s.dir, s.p, s.id, { now: NOW }) };
  }
  const dir = path.join(tmpDir(), 'app');
  cpSync(made.dir, dir, { recursive: true, preserveTimestamps: true });
  return { ...made, dir, p: saveProfile(dir, { ...loadProfile(dir), ...profile }) };
}
export const ok = (s, ...names) => names.forEach((n) => markAsk(s.dir, postAsk(s.id, ...n.split('/')), { state: 'ok' }));

// A scheduler on the far side of fetch: keeps what it was sent, and answers as the docs show.
export function service({ posts = () => ({ status: 200 }) } = {}) {
  const seen = { uploads: 0, posts: [], removed: [], keys: new Set() };
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, { method, body, headers }) => {
    seen.keys.add(headers.authorization);
    if (url.pathname.endsWith('/integrations')) return reply(200, ['facebook', 'tiktok', 'instagram', 'youtube'].map((c) => ({ id: `int-${c}`, identifier: c, profile: 'sampleapp', disabled: false, refreshNeeded: c === seen.broken })));
    if (url.pathname.endsWith('/upload')) { seen.uploads += 1; seen.onUpload?.(); assert.match(headers['content-type'], /^multipart\/form-data; boundary=/); return reply(200, { id: `m${seen.uploads}`, path: `https://uploads.postiz.com/m${seen.uploads}.mp4` }); }
    if (method === 'DELETE') { seen.removed.push(url.pathname.split('/').at(-1)); return reply(200, { id: 'x' }); }
    assert.equal(method, 'POST');
    const value = JSON.parse(body);
    const how = posts(seen.posts.length, value);
    if (how.drop) { seen.posts.push(value); throw new TypeError('fetch failed'); }
    if (how.status !== 200) return reply(how.status, { msg: 'no' });
    seen.posts.push(value);
    return reply(200, [{ postId: `post-${seen.posts.length}`, integration: value.posts[0].integration.id }]);
  };
  const keyFile = path.join(tmpDir(), 'key');
  const lendKey = async (name, fn) => { assert.equal(name, 'scheduler-key'); writeFileSync(keyFile, 'secret-key\n'); try { return await fn(keyFile); } finally { rmSync(keyFile, { force: true }); } };
  return { seen, options: { fetchImpl, lendKey } };
}
export const LIVE_PROFILE = { ...LIVE, keychain: { appleKey: null, playServiceAccount: null, scheduler: 'scheduler-key' } };
