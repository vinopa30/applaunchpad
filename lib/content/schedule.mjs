// Hands approved posts to the scheduler, or lays them out in folders for the platforms' own schedulers.
// Each post goes out once per channel, whichever way it went.
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { askState } from '../desk.mjs';
import { assertLive, modeFor } from '../live-gate.mjs';
import { NothingHappened, once, onceState } from '../once.mjs';
import { loadRound, setRound } from '../rounds.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { channelLimits, surfaceById } from './limits.mjs';
import { addToLog, readLog } from './log.mjs';
import { copyFile } from './media.mjs';
import { kindOf, makePostiz } from './postiz.mjs';
import { recordings, withScheduler } from './connect.mjs';
import { asksOf, postAsk, readyPosts, stillGo } from './queue.mjs';
import { postingOf } from './settings.mjs';
import { batchPaths, PART } from './store.mjs';
import { localOf } from './time.mjs';

// Posts the owner pulled after they were handed on and that are not out yet.
export const pulledLate = (appDir, now) => readLog(appDir).filter((e) => e.at > now && !['REMOVED', 'ERROR', 'PUBLISHED'].includes(e.state)
  && askState(appDir, postAsk(e.batch, e.post, e.channel))?.state === 'no');

const PLACEHOLDER = { id: '<the id the upload gives>', path: '<the address the upload gives>' };

// The line kept of a post that went out, with what the comparison by tag needs later.
const logLine = (post, more) => ({
  key: post.key, batch: post.batch, post: post.post, channel: post.channel, surface: post.surface, at: post.at, text: post.text, title: post.title,
  isNew: post.isNew, learn: post.learn, clips: post.clips, picture: post.picture, sha256: post.sha256, ...more,
});

// A post that is out but missing in the log (a stop between the two) is written down now.
function catchUp(appDir, id) {
  const known = new Set(readLog(appDir).map((e) => e.key));
  for (const { ask } of asksOf(appDir, id)) {
    const key = `content post ${id}/${ask.data.post}/${ask.data.channel}`;
    const done = onceState(appDir, key);
    if (done?.state === 'done' && !known.has(key)) addToLog(appDir, logLine({ ...ask.data, ...done.result.sent, key }, { via: done.result.via, postId: done.result.postId ?? null }));
  }
}

function finish(appDir, id) {
  const open = asksOf(appDir, id).filter(({ ask, state }) => state !== 'no' && onceState(appDir, `content post ${id}/${ask.data.post}/${ask.data.channel}`)?.state !== 'done');
  if (open.length === 0 && loadRound(appDir, PART, id).phase === 'queued') setRound(appDir, PART, id, { phase: 'scheduled' });
}

// Leaves out what is out already, and what was begun and never answered.
function split(appDir, go) {
  const out = { fresh: [], already: [], unknown: [] };
  for (const post of go) {
    const state = onceState(appDir, post.key);
    out[state === null ? 'fresh' : state.state === 'done' ? 'already' : 'unknown'].push(post);
  }
  return out;
}

const withChannel = (profile, post) => ({ ...post, kind: kindOf(post.channel, profile), schedulerId: profile.channels?.[post.channel]?.schedulerId });

export async function scheduleBatch(appDir, profile, id, { now, fetchImpl, lendKey } = {}) {
  const live = modeFor(profile, 'schedule') === 'live';
  const { go, held } = await readyPosts(appDir, profile, id, { now });
  catchUp(appDir, id);
  // posts already out are no longer held back for being past
  const isOut = (ask) => { const a = asksOf(appDir, id).find((s) => s.ask.id === ask)?.ask.data; return onceState(appDir, `content post ${id}/${a.post}/${a.channel}`)?.state === 'done'; };
  const heldBack = held.filter((h) => !isOut(h.ask));
  const { fresh, already, unknown } = split(appDir, go);
  for (const p of unknown) heldBack.push({ ask: p.ask, why: 'it was begun before and nobody knows whether it went out: look in the scheduler\'s calendar with the owner' });
  const result = { batch: id, mode: live ? 'live' : 'rehearsal', scheduled: [], already: already.map((p) => p.ask), failed: [], heldBack, takenBack: [], takeBackByHand: [] };

  if (!live) {
    const plain = makePostiz(null);
    const posts = fresh.map((p) => {
      const post = withChannel(profile, p);
      return {
        ask: p.ask, channel: p.channel, when: { ...localOf(p.at, postingOf(profile).timezone), timezone: postingOf(profile).timezone, utc: p.at },
        notConnected: !post.schedulerId, upload: p.path ? { file: `store/${p.file}`, sha256: p.sha256, bytes: statSync(p.path).size } : null,
        request: plain.request({ ...post, schedulerId: post.schedulerId ?? '<not connected yet>' }, p.path ? PLACEHOLDER : null),
      };
    });
    const file = batchPaths(appDir, id).wouldSend;
    writeJsonAtomic(file, { batch: id, mode: 'rehearsal', posts, heldBack });
    // with recorded answers the same client is run too; without them the file alone is the rehearsal
    if (recordings(appDir)) {
      await withScheduler({ appDir, profile, mode: 'recorded', what: 'schedule' }, async (scheduler) => {
        for (const p of fresh) {
          const post = withChannel(profile, p);
          if (post.schedulerId) await scheduler.schedule(post, p.path ? await scheduler.upload(p.path) : null);
        }
      });
    }
    return { ...result, wouldSend: file, wouldSchedule: posts.map((p) => p.ask), say: 'Nothing left this machine.' };
  }

  assertLive(profile, 'schedule');
  const started = Date.now();
  const clock = () => new Date(Date.parse(now) + Date.now() - started).toISOString();
  const late = pulledLate(appDir, now).filter((e) => e.batch === id);
  result.takeBackByHand = late.filter((e) => !e.postId).map((e) => `${e.post} on ${e.channel}: take it out of the platform's own scheduler`);
  const takeBack = late.filter((e) => e.postId);
  const posts = [];
  for (const p of fresh) {
    const post = withChannel(profile, p);
    if (post.schedulerId) posts.push(post);
    else heldBack.push({ ask: p.ask, why: `${p.channel} is not connected to the scheduler yet (sl-content channels connected)` });
  }
  if (posts.length === 0 && takeBack.length === 0) { finish(appDir, id); return result; }
  await withScheduler({ appDir, profile, mode: 'real', what: 'schedule', fetchImpl, lendKey }, async (scheduler) => {
    for (const e of takeBack) {
      try {
        await once(appDir, `content remove ${e.postId}`, () => scheduler.remove(e.postId));
        addToLog(appDir, { key: e.key, state: 'REMOVED' });
        result.takenBack.push(`${e.post} on ${e.channel}`);
      } catch (err) {
        result.failed.push({ ask: postAsk(e.batch, e.post, e.channel), why: `the owner pulled it, and it could not be taken back: ${err.message}. Take it out of the scheduler's calendar by hand, now`, tryAgain: err instanceof NothingHappened });
      }
    }
    if (posts.length === 0) return;
    const there = await scheduler.channels();
    for (const post of posts) {
      const channel = there.find((c) => c.id === post.schedulerId);
      const wrong = !channel ? `the scheduler has no channel ${post.schedulerId}` : channel.kind !== post.kind ? `the scheduler's channel ${post.schedulerId} is ${channel.kind}, not ${post.kind}` : channel.usable ? null : `${post.channel} ${channel.why}`;
      if (wrong) { heldBack.push({ ask: post.ask, why: wrong }); continue; }
      try {
        const media = post.path ? (await once(appDir, `content upload ${post.sha256}`, () => scheduler.upload(post.path))).result : null;
        const no = stillGo(appDir, profile, post, clock());
        if (no) { heldBack.push({ ask: post.ask, why: no }); continue; }
        const { result: done } = await once(appDir, post.key, async () => ({ via: 'scheduler', ...await scheduler.schedule(post, media), sent: { at: post.at, text: post.text } }));
        addToLog(appDir, logLine(post, { via: 'scheduler', postId: done.postId }));
        result.scheduled.push({ ask: post.ask, at: post.at, postId: done.postId });
      } catch (err) {
        const nothing = err instanceof NothingHappened;
        result.failed.push({ ask: post.ask, why: err.message, tryAgain: nothing });
        // a lost answer or a closed door: the next one would go the same way
        if (!nothing || err.stop) { result.stopped = 'the rest was not tried'; break; }
      }
    }
  });
  finish(appDir, id);
  return result;
}

// One folder per platform, with each post's file and words, for the platform's own scheduler. Live, a post
// laid out here counts as out: the scheduler will not send it again.
export async function handOff(appDir, profile, id, { now }) {
  const live = modeFor(profile, 'schedule') === 'live';
  const { go, held } = await readyPosts(appDir, profile, id, { now });
  catchUp(appDir, id);
  const { fresh, already, unknown } = split(appDir, go);
  // laid out before and still ahead: shown again, so a lost folder can be made anew
  const again = already.filter((p) => onceState(appDir, p.key).result.via === 'handoff');
  const zone = postingOf(profile).timezone;
  const root = batchPaths(appDir, id).handoff;
  rmSync(root, { recursive: true, force: true });
  const out = { batch: id, mode: live ? 'live' : 'rehearsal', folder: root, posts: [], heldBack: [...held, ...unknown.map((p) => ({ ask: p.ask, why: 'it was begun with the scheduler and nobody knows whether it went out' }))], already: already.filter((p) => !again.includes(p)).map((p) => p.ask) };
  for (const post of [...fresh, ...again]) {
    const when = localOf(post.at, zone);
    const name = `${when.date}-${when.time.replace(':', '')}-${post.post}`;
    const folder = path.join(root, post.channel);
    mkdirSync(folder, { recursive: true });
    if (post.path) copyFile(post.path, path.join(folder, `${name}${path.extname(post.path)}`));
    writeFileSync(path.join(folder, `${name}.txt`), [
      ...(live ? [] : ['REHEARSAL: do not post this.', '']),
      `Channel: ${channelLimits(post.channel).name}`, `As: ${surfaceById(post.surface).id}`, `Goes out: ${when.date} ${when.time} (${zone})`,
      ...(post.title ? [`Title: ${post.title}`] : []), ...(surfaceById(post.surface).tagList ? [`Tags: ${post.tags.join(', ')}`] : []), ...(post.link ? [`Link: ${post.link}`] : []),
      ...(post.channel === 'youtube' ? [`Made for kids: ${post.madeForKids ? 'yes' : 'no'}`, 'Visibility: public, at the time above'] : []),
      ...(post.channel === 'tiktok' ? ['Disclose: promotes your own business ("Your brand")'] : []), ...(post.madeWithAi ? ['Label: made with AI'] : []),
      '', 'Text:', '', post.text, '',
    ].join('\n'));
    if (live) {
      const { result } = await once(appDir, post.key, async () => ({ via: 'handoff', postId: null, sent: { at: post.at, text: post.text } }));
      if (!readLog(appDir).some((e) => e.key === post.key)) addToLog(appDir, logLine(post, { via: result.via, postId: null }));
    }
    out.posts.push({ ask: post.ask, channel: post.channel, when: `${when.date} ${when.time}`, file: path.join(folder, `${name}.txt`) });
  }
  if (live) finish(appDir, id);
  return out;
}

export const TRIAL = Object.freeze({
  before: [
    'The free trial lasts 7 days and asks for a card. The owner starts it, and ends it or keeps it; nobody else does.',
    'Connect all four channels, then write their ids down: sl-content channels ids, sl-content channels connected.',
    'Write the day it ends on the owner\'s calendar on the first day.',
  ],
  checks: [
    { id: 'tiktok-public', what: 'TikTok posts go out publicly', how: 'Schedule one approved TikTok post. After its time, open its address in a browser that is not signed in.', pass: 'The video plays there. Seen only by the owner, or waiting in the app\'s inbox, is a fail.' },
    { id: 'numbers', what: 'View counts come back for every channel', how: 'Two days after one post on each of the four channels, run sl-content results.', pass: 'Every channel has a view count, and it is near what the platform itself shows. Also read "unknownLabels" in the answer: a number under a new name must be added.' },
    { id: 'limit', what: 'The request limit is enough', how: 'Count the posts of your largest batch: one request makes one post. The pages disagree: 100 an hour in one place, 30 in another.', pass: 'A whole batch is scheduled without "answered 429". After a 429, running sl-content schedule again an hour later sends only the rest.' },
  ],
  fail: 'If one fails: do not pay. Use sl-content handoff, which lays the posts out for each platform\'s own scheduler.',
  sources: ['https://docs.postiz.com/cloud/trial', 'https://docs.postiz.com/public-api/introduction'],
});
