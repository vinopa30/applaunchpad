// A batch: one or two weeks of posts. The session writes batch.json; this finds the free times, holds the
// batch to the rules, makes the files and says what footage is missing.
import { rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { FPS } from '../adapter.mjs';
import { canonical, sha256 } from '../desk.mjs';
import { onceState } from '../once.mjs';
import { appPaths } from '../paths.mjs';
import { createRound, latestRound, loadRound, setRound } from '../rounds.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { isDate } from '../schema.mjs';
import { captionProblems } from '../shotlist.mjs';
import { addDays } from '../stats.mjs';
import { checkFile, finalText, limitProblems, limitsAge, surfaceOf, wordingProblems } from './limits.mjs';
import { postKey, readLog } from './log.mjs';
import { appFile, captionFits, footage, frameAt, makePicture, makeSheet, makeVideo, sameShape } from './media.mjs';
import { approvedPlan } from './plan.mjs';
import { madeForKids, postingOf } from './settings.mjs';
import { batchPaths, fileHash, isObject, isText, PART, prepare, readJson } from './store.mjs';
import { localOf, momentOf, weekOf } from './time.mjs';

export const PHASES = ['write', 'made', 'queued', 'scheduled'];
export const NEW_SHARE = 0.3;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HOUR = 3600000;
const ALIKE_TEXT = 0.6;
const ALIKE_DAYS = 60;
const MASTER = { short: 'master-9x16', long: 'master-16x9' };
const MASTER_SECONDS = { min: 5, max: 60 };
const LEARN = ['opening', 'subject', 'sound', 'captionStyle'];

export const newPosts = (n) => Math.round(n * NEW_SHARE);

export function batchId(appDir, id) {
  if (id !== undefined) return loadRound(appDir, PART, id).id;
  const found = latestRound(appDir, PART);
  if (!found) throw new Error('no batch is open (start one with sl-content batch new)');
  return found.id;
}

// The times still free on a channel from `earliest` on: the week's posts spread over its days.
export function freeTimes(posting, channel, { earliest, taken, weeks = 5 }) {
  const perWeek = posting.perWeek[channel] ?? 0;
  if (perWeek === 0) return [];
  const times = posting.times[channel];
  const out = [];
  const first = weekOf(localOf(earliest, posting.timezone).date);
  for (let w = 0; w < weeks; w += 1) {
    const monday = addDays(first, 7 * w);
    let left = perWeek - taken.filter((t) => weekOf(t.date) === monday).length;
    const onDay = new Map();
    for (let i = 0; i < perWeek; i += 1) {
      const day = Math.floor(((i + 0.5) * 7) / perWeek);
      const nth = onDay.get(day) ?? 0;
      onDay.set(day, nth + 1);
      const date = addDays(monday, day);
      const time = perWeek <= 7 ? times[i % times.length] : times[nth];
      const at = momentOf(date, time, posting.timezone);
      if (left <= 0 || at === null || at < earliest || taken.some((t) => t.date === date && t.time === time)) continue;
      out.push({ date, time });
      left -= 1;
    }
  }
  return out;
}

const earliestFor = (posting, now) => new Date(Date.parse(now) + (posting.pullHours + 1) * HOUR).toISOString();
const takenOn = (log, channel, posting, batch) => log.filter((e) => e.channel === channel && e.batch !== batch).map((e) => localOf(e.at, posting.timezone));

export function newBatch(appDir, profile, { now }) {
  const posting = postingOf(profile);
  const plan = approvedPlan(appDir);
  prepare(appDir);
  const today = localOf(now, posting.timezone).date;
  const round = createRound(appDir, PART, { phases: PHASES, today });
  const paths = batchPaths(appDir, round.id);
  writeJsonAtomic(paths.batch, { posts: [] });
  const log = readLog(appDir);
  return {
    batch: round.id, file: paths.batch, timezone: posting.timezone,
    freeTimes: Object.fromEntries(Object.keys(posting.perWeek).map((c) => [c, freeTimes(posting, c, { earliest: earliestFor(posting, now), taken: takenOn(log, c, posting, round.id), weeks: 3 })])),
    series: plan.series.map(({ id, form, channels }) => ({ id, form, channels })),
    library: footage(appDir).map(({ id, scene, size, seconds, interface: ui, still, tags }) => ({ id, scene, size, seconds, interface: ui, still, tags })),
    next: readJson(path.join(paths.dir, '..', '..', 'next-batch.json'), null),
  };
}

const words = (text) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []));
function alikeText(a, b) {
  const [x, y] = [words(a), words(b)];
  if (x.size === 0 || y.size === 0) return false;
  const both = [...x].filter((w) => y.has(w)).length;
  return both / (x.size + y.size - both) >= ALIKE_TEXT;
}
// the share of the shorter one's footage that the other one shows too
function alikeFootage(a = [], b = []) {
  const long = (clips) => clips.reduce((s, c) => s + (c.out - c.in), 0);
  const shared = a.reduce((s, x) => s + b.filter((y) => y.library === x.library).reduce((t, y) => t + Math.max(0, Math.min(x.out, y.out) - Math.max(x.in, y.in)), 0), 0);
  const least = Math.min(long(a), long(b));
  return least > 0 && shared / least > 0.7;
}

const lengthTag = (seconds) => {
  if (seconds === null) return 'no video';
  if (seconds > 180) return 'over 3 minutes';
  return seconds < 10 ? 'under 10 s' : seconds < 20 ? '10 to 20 s' : seconds < 40 ? '20 to 40 s' : '40 s to 3 minutes';
};
const timeTag = (time) => (time < '12:00' ? 'morning' : time < '17:00' ? 'afternoon' : 'evening');

// Problems and missing footage of one post's video; also its length.
async function videoOf(appDir, profile, post, size, form, library, scenes) {
  const problems = [];
  const missing = [];
  const { clips, captions = [], music, voice = [] } = post.video ?? {};
  if (!Array.isArray(clips) || clips.length === 0) return { problems: ['it needs video.clips'], missing, seconds: 0 };
  let frames = 0;
  for (const clip of clips) {
    if (isObject(clip?.need)) {
      const { scene, seconds, note } = clip.need;
      const known = scenes.find((s) => s.name === scene);
      if (!(seconds > 0)) problems.push('a missing clip needs its seconds');
      else if (!known) problems.push(`scene "${scene}" is not in scenes.json`);
      else if (!known.interface.includes('off') || !known.kinds.includes('frames')) problems.push(`scene "${scene}" cannot be shot as clean moving footage`);
      else {
        missing.push({ scene, seconds: Math.min(MASTER_SECONDS.max, Math.max(MASTER_SECONDS.min, Math.ceil(seconds))), preset: MASTER[form], ...(isText(note) ? { note } : {}) });
        frames += frameAt(seconds);
      }
      continue;
    }
    const item = library.find((f) => f.id === clip?.library);
    if (!item) { problems.push(`the library has no "${clip?.library}" on this machine: pick another, or ask for it with "need"`); continue; }
    if (item.still) { problems.push(`"${item.id}" is a still, not a video`); continue; }
    if (!sameShape(item.size, size)) problems.push(`"${item.id}" is ${item.size}, a ${form} video is ${size}; it would be stretched`);
    if (!(clip.in >= 0) || !(frameAt(clip.out) > frameAt(clip.in))) problems.push(`a clip of "${item.id}": "out" must be after "in"`);
    else if (item.seconds !== null && clip.out > item.seconds + 0.02) problems.push(`a clip of "${item.id}" ends at ${clip.out}, it is ${item.seconds} seconds long`);
    else if (item.seconds === null) problems.push(`the library does not say how long "${item.id}" is`);
    frames += Math.max(0, frameAt(clip.out) - frameAt(clip.in)) || 0;
  }
  for (const c of captions) {
    if (!isText(c?.text)) { problems.push('a caption has no text'); continue; }
    problems.push(...captionProblems(c.text), ...wordingProblems(c.text, profile).map((p) => `caption "${c.text}": ${p}`));
    if (!['top', 'bottom'].includes(c.place)) problems.push(`caption "${c.text}": the place must be top or bottom`);
    if (!(c.from >= 0) || !(frameAt(c.to) > frameAt(c.from)) || frameAt(c.to) > frames) problems.push(`caption "${c.text}": its times do not fit the video`);
    try {
      if (!await captionFits(appDir, profile, c.text, size)) problems.push(`caption "${c.text}" is too long to be drawn`);
    } catch (err) {
      problems.push(`caption "${c.text}" cannot be drawn: ${err.message}`);
    }
  }
  for (const [a, b] of captions.flatMap((x, i) => captions.slice(i + 1).map((y) => [x, y]))) if (a.place === b.place && a.from < b.to && b.from < a.to) problems.push(`the captions "${a.text}" and "${b.text}" lie over each other`);
  const heard = [...(music ? [['music', music.file, profile.audio.music]] : []), ...voice.map((v) => ['voice', v?.file, profile.audio.voice])];
  if (heard.length === 0) problems.push('it has no sound: give it music or a voice');
  for (const [kind, file, listed] of heard) {
    if (!listed.includes(file)) problems.push(`the ${kind} "${file}" is not in the profile, so nothing says it may be used`);
    else if (!appFile(appDir, file)) problems.push(`the ${kind} file "${file}" does not exist`);
    if (profile.licences.some((l) => l.what === file && !l.allowsSelling)) problems.push(`the licence of "${file}" does not allow commercial use`);
  }
  if (music && ((music.gainDb !== undefined && !Number.isFinite(music.gainDb)) || (music.fadeOut !== undefined && !(music.fadeOut >= 0)))) problems.push('music.gainDb and music.fadeOut must be numbers');
  if (voice.some((v) => !(v?.at >= 0))) problems.push('a voice needs "at", its start in seconds');
  return { problems, missing, seconds: frames / FPS };
}

// Checks the whole batch and gives a time to every post that has none. Resolves to
// {ok, problems, notes, missing, posts}, posts being what make and queue work from.
export async function checkBatch(appDir, profile, id, { now }) {
  const posting = postingOf(profile);
  const plan = approvedPlan(appDir);
  const paths = batchPaths(appDir, id);
  const batch = readJson(paths.batch, null);
  if (!isObject(batch) || !Array.isArray(batch.posts) || batch.posts.length === 0) throw new Error(`there are no posts in ${paths.batch}`);
  const problems = [];
  const notes = [];
  const missing = [];
  const posts = [];
  const library = footage(appDir);
  const scenes = readJson(appPaths(appDir).scenes, []);
  const log = readLog(appDir).filter((e) => e.state !== 'REMOVED');
  const kids = madeForKids(profile);
  const soon = new Date(Date.parse(now) + HOUR).toISOString();
  const window = earliestFor(posting, now);
  const taken = {};
  const takenFor = (c) => (taken[c] ??= takenOn(log, c, posting, id));
  const ids = new Set();

  for (const post of batch.posts) {
    const say = (text) => problems.push(`post "${post?.id}": ${text}`);
    if (!ID.test(post?.id ?? '') || post.id.length > 60) { say('its id must be small letters, digits and dashes'); continue; }
    if (ids.has(post.id)) { say('this id is used twice'); continue; }
    ids.add(post.id);
    const series = plan.series.find((s) => s.id === post.series);
    if (!series) { say(`there is no series "${post.series}" in the plan`); continue; }
    const { form } = series;
    for (const key of LEARN) if (!isText(post.learn?.[key])) say(`learn.${key} is missing (say "none" when there is none)`);
    if (post.new !== undefined && post.new !== null && !isText(post.new)) say('"new" says in words what is being tried, or is left out');
    if (!isObject(post.channels) || Object.keys(post.channels).length === 0) { say('it goes to no channel'); continue; }

    const channels = [];
    for (const [channel, c] of Object.entries(post.channels)) {
      const tell = (text) => say(`${channel}: ${text}`);
      const surface = surfaceOf(form, channel);
      if (!series.channels.includes(channel) || !surface) { tell(`series "${series.id}" does not go there`); continue; }
      const { text = '', title, tags = [], link } = isObject(c) ? c : {};
      if (typeof text !== 'string' || !Array.isArray(tags) || !tags.every((t) => typeof t === 'string')) { tell('text must be text and tags a list'); continue; }
      const final = finalText(surface, { text, tags });
      limitProblems(surface, { text: final, title, tags }).forEach(tell);
      wordingProblems([title, final].filter(isText).join('\n'), profile).forEach(tell);
      if (link !== undefined && (form !== 'text' || !/^https:\/\/[^\s/]+\S*$/.test(link))) tell('a link is for a text post only, and is a https address');
      if (channel === 'youtube' && kids === null) tell('the owner has not said whether this is made for kids (sl-profile decide audience, or madeForKids in sl-content posting); it is never guessed');
      channels.push({ channel, surface, text: final, title, tags, link, entry: c });
    }

    let seconds = null;
    const size = channels[0]?.surface.size ?? null;
    if (form === 'short' || form === 'long') {
      if (size) {
        const video = await videoOf(appDir, profile, post, size, form, library, scenes);
        video.problems.forEach(say);
        missing.push(...video.missing.map((m) => ({ post: post.id, ...m })));
        seconds = video.seconds;
        for (const { channel, surface } of channels) {
          if (seconds < surface.seconds.min || seconds > surface.seconds.max) say(`${channel}: it is ${seconds.toFixed(1)} seconds long, ${surface.id} takes ${surface.seconds.min} to ${surface.seconds.max}`);
          if (seconds > surface.seconds.unverifiedMax) notes.push(`post "${post.id}": over ${surface.seconds.unverifiedMax / 60} minutes needs a YouTube account verified by phone; ask the owner`);
        }
      }
    } else if (form === 'picture') {
      const item = library.find((f) => f.id === post.picture?.library);
      if (!item) say(`the library has no "${post.picture?.library}" for its picture`);
      else if (!item.still && !(post.picture.at >= 0 && (item.seconds === null || post.picture.at < item.seconds))) say(`say which moment of "${item.id}" to take (picture.at, in seconds)`);
      else {
        const [w, h] = item.size.split('x').map(Number);
        const { minSide } = surfaceOf('picture', 'facebook').picture;
        if (Math.min(w, h) < minSide) say(`"${item.id}" is ${item.size}, a picture post needs at least ${minSide} on a side`);
      }
    }
    posts.push({ id: post.id, series: series.id, form, size, seconds, post, channels, isNew: isText(post.new), waits: missing.some((m) => m.post === post.id), learn: { series: series.id, length: lengthTag(seconds), ...Object.fromEntries(LEARN.map((k) => [k, post.learn?.[k]])) } });
  }

  // times: the ones given are checked first, so that a free one is never given away twice
  const all = posts.flatMap((p) => p.channels.map((c) => ({ ...c, id: p.id, owner: c })));
  for (const c of all.filter((x) => x.entry.date !== undefined || x.entry.time !== undefined)) {
    const tell = (text) => problems.push(`post "${c.id}": ${c.channel}: ${text}`);
    const { date, time } = c.entry;
    if (!isDate(String(date)) || !posting.times[c.channel]?.includes(time)) { tell(`"${date} ${time}" is not one of the owner's times for it (${(posting.times[c.channel] ?? []).join(', ') || 'none'})`); continue; }
    const at = momentOf(date, time, posting.timezone);
    if (at === null) { tell(`the clocks jump over ${time} on ${date}`); continue; }
    if (at < soon && onceState(appDir, postKey(id, c.id, c.channel)) === null) tell(`${date} ${time} is past or too soon`);
    else if (at < window) notes.push(`post "${c.id}" on ${c.channel} goes out before the owner has had ${posting.pullHours} hours to look: it needs the owner's OK in time`);
    if (takenFor(c.channel).some((t) => t.date === date && t.time === time)) tell(`${date} ${time} is taken`);
    if (takenFor(c.channel).filter((t) => weekOf(t.date) === weekOf(date)).length >= (posting.perWeek[c.channel] ?? 0)) tell(`the week of ${weekOf(date)} already has the ${posting.perWeek[c.channel] ?? 0} posts the owner set`);
    takenFor(c.channel).push({ date, time });
    Object.assign(c.owner, { date, time, at });
  }
  let given = false;
  for (const c of all.filter((x) => x.entry.date === undefined && x.entry.time === undefined)) {
    const [free] = freeTimes(posting, c.channel, { earliest: window, taken: takenFor(c.channel) });
    if (!free) { problems.push(`post "${c.id}": ${c.channel}: no time is free in the next weeks (the owner set ${posting.perWeek[c.channel] ?? 0} posts a week)`); continue; }
    takenFor(c.channel).push(free);
    Object.assign(c.owner, { ...free, at: momentOf(free.date, free.time, posting.timezone) });
    Object.assign(c.entry, free);
    given = true;
  }
  // kept in the batch, so that the next check finds the same times
  if (given) writeJsonAtomic(paths.batch, batch);

  const fresh = posts.filter((p) => p.isNew);
  if (posts.length === batch.posts.length && fresh.length !== newPosts(posts.length)) problems.push(`${fresh.length} of ${posts.length} posts try something new; it must be ${newPosts(posts.length)} (3 in 10)`);
  const tried = [...posts.filter((p) => !p.isNew).map((p) => p.learn), ...log.map((e) => e.learn ?? {})];
  for (const p of fresh) if (!Object.entries(p.learn).some(([k, v]) => !tried.some((t) => t[k] === v))) problems.push(`post "${p.id}" says it tries something new, but every one of its tags was used before`);

  const recent = log.filter((e) => e.batch !== id && e.at >= `${addDays(now.slice(0, 10), -ALIKE_DAYS)}`);
  posts.forEach((p, i) => {
    for (const c of p.channels) {
      const same = (who, text, clips, picture) => {
        if (alikeText(c.text, text)) problems.push(`post "${p.id}" on ${c.channel} says nearly the same as ${who}`);
        if (alikeFootage(p.post.video?.clips?.filter((x) => x.library), clips?.filter((x) => x.library)) || (picture && canonical(picture) === canonical(p.post.picture ?? null))) problems.push(`post "${p.id}" on ${c.channel} shows nearly the same footage as ${who}`);
      };
      for (const q of posts.slice(0, i)) {
        const other = q.channels.find((x) => x.channel === c.channel);
        if (other) same(`"${q.id}"`, other.text, q.post.video?.clips, q.post.picture);
      }
      for (const e of recent) if (e.channel === c.channel) same(`"${e.post}" of ${e.batch}`, e.text ?? '', e.clips, e.picture);
    }
  });
  const { stale } = limitsAge(now.slice(0, 10));
  if (stale.length > 0) notes.push(`the platform limits were last read over 60 days ago (${stale.join(', ')}): read them again and report what changed`);

  for (const p of posts) for (const c of p.channels) { c.learn = { ...p.learn, ...(c.time ? { time: timeTag(c.time) } : {}) }; delete c.entry; }
  return { batch: id, ok: problems.length === 0, problems, notes, missing, posts };
}

// What to hand on of a check: short, in the order the posts go out.
export const calendarOf = (posts) => posts.flatMap((p) => p.channels.map((c) => ({ post: p.id, channel: c.channel, date: c.date, time: c.time, at: c.at, new: p.isNew })))
  .sort((a, b) => (String(a.at) < String(b.at) ? -1 : 1));

export const refuse = (check) => {
  if (!check.ok) throw new Error(`the batch is not ready:\n- ${check.problems.join('\n- ')}`);
};

// A draft of shotlist.json for a Store run that shoots what is missing, each scene once at its longest.
function shotlistFor(missing) {
  const scenes = new Map();
  for (const m of missing) {
    const key = `${m.scene} ${m.preset}`;
    const before = scenes.get(key);
    scenes.set(key, { ...m, seconds: Math.max(m.seconds, before?.seconds ?? 0), posts: [...(before?.posts ?? []), m.post] });
  }
  return [...scenes.values()].map((m, i) => ({ id: `content-${m.scene}-${m.preset.slice(7)}`, scene: m.scene, use: 'master', interface: 'off', order: i + 1, seconds: m.seconds, settings: { presets: [m.preset] }, sizes: [] }));
}

// Makes every file that is not there yet or whose recipe changed. A post with missing footage waits.
export async function makeBatch(appDir, profile, id, { now }) {
  const check = await checkBatch(appDir, profile, id, { now });
  refuse(check);
  prepare(appDir);
  const paths = batchPaths(appDir, id);
  const before = readJson(paths.made, { posts: {} }).posts;
  const library = footage(appDir);
  const posts = {};
  for (const p of check.posts) {
    if (p.waits) continue;
    if (p.form === 'text') { posts[p.id] = { file: null, sha256: null, seconds: null, ok: true, problems: [] }; continue; }
    const video = p.form !== 'picture';
    const sources = [...new Set(video ? p.post.video.clips.map((c) => c.library) : [p.post.picture.library])].map((x) => library.find((f) => f.id === x));
    const sounds = video ? [p.post.video.music, ...(p.post.video.voice ?? [])].filter(Boolean).map((s) => appFile(appDir, s.file)) : [];
    const stamp = (file) => { const s = statSync(file); return [path.relative(path.resolve(appDir), file), s.size, Math.round(s.mtimeMs)]; };
    const recipe = sha256(canonical({ make: video ? p.post.video : p.post.picture, size: p.size, brand: video ? profile.brand : null, from: [...sources.map((s) => s.file), ...sounds].map(stamp) }));
    const name = `${p.id}.${video ? 'mp4' : 'jpg'}`;
    const file = path.join(paths.media, name);
    const old = before[p.id];
    if (old?.recipe === recipe && old.ok && await fileHash(file) === old.sha256) { posts[p.id] = old; continue; }
    const problems = [];
    let seconds = null;
    const sheet = path.join(paths.sheets, `${p.id}.png`);
    try {
      if (video) ({ seconds } = await makeVideo(appDir, profile, { video: p.post.video, size: p.size, out: file }));
      else await makePicture(appDir, p.post.picture, { out: file });
      for (const surface of p.channels.map((c) => c.surface)) problems.push(...(await checkFile(surface, file)).problems.map((t) => `${surface.id}: ${t}`));
      await makeSheet(file, sheet, seconds);
    } catch (err) {
      if (err.message.startsWith('cannot run ')) throw err; // a missing tool is not a bad post
      problems.push(err.message);
      rmSync(file, { force: true });
    }
    posts[p.id] = { file: `media/${name}`, sha256: await fileHash(file), recipe, seconds, sheet: `sheets/${p.id}.png`, ok: problems.length === 0, problems };
    writeJsonAtomic(paths.made, { posts: { ...before, ...posts } }); // a long batch can be stopped and taken up again
  }
  writeJsonAtomic(paths.made, { posts });
  for (const old of Object.keys(before)) if (!posts[old] && before[old].file) for (const f of [before[old].file, before[old].sheet]) rmSync(path.join(paths.dir, f), { force: true });
  const review = check.posts.filter((p) => posts[p.id]?.ok).map((p) => ({
    item: `post/${p.id}`, sheet: posts[p.id].sheet ? path.join(paths.dir, posts[p.id].sheet) : null, form: p.form, captions: p.post.video?.captions ?? [],
    words: p.channels.map(({ channel, title, text }) => ({ channel, ...(title ? { title } : {}), text })),
  }));
  writeJsonAtomic(paths.review, review);
  const shotlist = shotlistFor(check.missing);
  if (shotlist.length > 0) writeJsonAtomic(paths.shotlist, { scenes: shotlist, missing: check.missing });
  else rmSync(paths.shotlist, { force: true });
  const failed = Object.entries(posts).filter(([, m]) => !m.ok).map(([post, m]) => ({ post, problems: m.problems }));
  if (loadRound(appDir, PART, id).phase === 'write' && failed.length === 0) setRound(appDir, PART, id, { phase: 'made' });
  return {
    batch: id, ok: failed.length === 0, made: Object.keys(posts).length - failed.length, failed, waiting: [...new Set(check.missing.map((m) => m.post))],
    shotlist: shotlist.length > 0 ? paths.shotlist : null, review: paths.review, notes: check.notes, calendar: calendarOf(check.posts),
  };
}

