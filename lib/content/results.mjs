// The posts' own numbers: read from the scheduler (or a file the session wrote), kept with the other
// numbers of the app, and compared by tag. A post is measured against the usual of its own account, never
// against another channel, and nothing is called better on a handful of posts.
import { writeFileSync } from 'node:fs';
import { modeFor } from '../live-gate.mjs';
import { saveStart } from '../learnings.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { isDate } from '../schema.mjs';
import { addDays, keyForProfile, METRICS, putNumbers, readNumbers, STATS_DIR } from '../stats.mjs';
import { newPosts } from './batch.mjs';
import { recordings, withScheduler } from './connect.mjs';
import { addToLog, readLog } from './log.mjs';
import { contentPaths, isObject, prepare } from './store.mjs';

export const MIN_POSTS = 5; // with the tag, and on a channel before it has a "usual"
export const SETTLED_DAYS = 7; // a post is read for the comparison once it is a week old
const BETTER = 1.25;
const WORSE = 0.8;
const TAGS = { series: 'series', opening: 'opening', length: 'length', subject: 'subject', sound: 'sound', captionStyle: 'caption style', time: 'time of day' };
const SHOWN = ['post.views', 'post.watchSeconds', 'post.likes', 'post.comments', 'post.shares', 'post.follows'];

// Rehearsal numbers stay in the app's own folder: they must never mix with real ones.
const isRehearsal = (profile) => (profile.sample !== undefined && profile.sample !== false) || modeFor(profile, 'schedule') !== 'live';
export const statsRoot = (appDir, profile) => (isRehearsal(profile) ? contentPaths(appDir).rehearsalStats : STATS_DIR);

const median = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length === 0 ? null : s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const days = (at, today) => (Date.parse(`${today}T23:59:59Z`) - Date.parse(at)) / 86400000;

// Reads the scheduler for every post whose time has come. Returns what was kept and what could not be read.
export async function collect(appDir, profile, { now, root = statsRoot(appDir, profile), fetchImpl, lendKey } = {}) {
  const today = now.slice(0, 10);
  const due = readLog(appDir).filter((e) => e.postId && e.at < now && e.state !== 'REMOVED');
  const out = { read: 0, without: [], unknownLabels: [], failed: [] };
  if (due.length === 0) return out;
  const mode = isRehearsal(profile) ? 'recorded' : 'real';
  if (mode === 'recorded' && !recordings(appDir)) return { ...out, say: 'This is a rehearsal without recorded answers, so nothing was read.' };
  const key = keyForProfile(profile, { root });
  await withScheduler({ appDir, profile, mode, fetchImpl, lendKey }, async (scheduler) => {
    const first = due.map((e) => e.at).sort()[0];
    const states = new Map((await scheduler.posts(new Date(Date.parse(first) - 86400000).toISOString(), now)).map((p) => [p.postId, p]));
    for (const e of due) {
      const state = states.get(e.postId);
      if (state && (state.state !== e.state || state.url !== (e.url ?? null))) addToLog(appDir, { key: e.key, state: state.state, url: state.url });
      if (state?.state === 'ERROR') { out.failed.push({ post: e.post, batch: e.batch, channel: e.channel, why: state.error ?? 'the platform refused it and gave no reason' }); continue; }
      try {
        const { numbers, unknown } = await scheduler.numbers(e.postId, Math.max(7, Math.ceil(days(e.at, today)) + 1));
        for (const label of unknown) if (!out.unknownLabels.includes(label)) out.unknownLabels.push(label);
        if (numbers.length === 0) { out.without.push(`${e.batch}/${e.post} on ${e.channel}`); continue; }
        putNumbers(key, today, numbers.map((n) => ({ ...n, dims: { channel: e.channel, post: e.key }, source: 'scheduler', asOf: now })), { root });
        out.read += 1;
      } catch (err) {
        out.without.push(`${e.batch}/${e.post} on ${e.channel} (${err.message})`);
      }
    }
  });
  return out;
}

// Numbers the session read off the platforms' own pages: [{batch, post, channel, date, views?, likes?, ...}].
// A number the page does not show is left out, never written as 0.
export function addByHand(appDir, profile, list, { now, root = statsRoot(appDir, profile) }) {
  if (!Array.isArray(list)) throw new Error('the numbers must be a list');
  const log = readLog(appDir);
  const fields = Object.fromEntries(SHOWN.map((m) => [m.slice(5), m]));
  const ready = list.map((row, i) => {
    const { batch, post, channel, date, ...numbers } = isObject(row) ? row : {};
    const e = log.find((x) => x.batch === batch && x.post === post && x.channel === channel);
    if (!e) throw new Error(`line ${i + 1}: no post "${post}" of ${batch} went out on ${channel}`);
    if (!isDate(String(date)) || date > now.slice(0, 10) || date < e.at.slice(0, 10)) throw new Error(`line ${i + 1}: the date must be a day between the post and today`);
    const wrong = Object.entries(numbers).find(([k, v]) => !fields[k] || !(Number.isFinite(v) && v >= 0));
    if (wrong || Object.keys(numbers).length === 0) throw new Error(`line ${i + 1}: give numbers from 0 for ${Object.keys(fields).join(', ')}; leave out what the page does not show`);
    return { date, numbers: Object.entries(numbers).map(([k, value]) => ({ metric: fields[k], value, dims: { channel, post: e.key }, source: 'page', asOf: now })) };
  });
  const key = keyForProfile(profile, { root });
  for (const r of ready) putNumbers(key, r.date, r.numbers, { root });
  return { read: ready.length };
}

// Every post that is out with its numbers, and the comparison by tag.
export function compare(appDir, profile, { now, root = statsRoot(appDir, profile) }) {
  const key = keyForProfile(profile, { root });
  const today = now.slice(0, 10);
  const all = readNumbers(key, { root }).filter((n) => METRICS[n.metric] && n.metric.startsWith('post.'));
  const posts = readLog(appDir).filter((e) => e.at < now && !['ERROR', 'REMOVED'].includes(e.state)).map((e) => {
    const mine = all.filter((n) => n.dims.post === e.key);
    const newest = Object.fromEntries(SHOWN.map((m) => [m, mine.filter((n) => n.metric === m).at(-1)?.value ?? null]));
    // the first reading after a week, so that old posts do not win by having been up longer
    const settled = mine.find((n) => n.metric === 'post.views' && n.date >= addDays(e.at.slice(0, 10), SETTLED_DAYS));
    return { ...e, numbers: newest, settled: settled?.value ?? null };
  });
  const channels = {};
  for (const channel of new Set(posts.map((p) => p.channel))) {
    const views = posts.filter((p) => p.channel === channel && p.settled !== null).map((p) => p.settled);
    channels[channel] = { posts: posts.filter((p) => p.channel === channel).length, counted: views.length, usual: views.length >= MIN_POSTS ? median(views) : null };
  }
  const scored = posts.filter((p) => p.settled !== null && channels[p.channel].usual > 0).map((p) => ({ ...p, times: p.settled / channels[p.channel].usual }));
  const tags = [];
  for (const tag of Object.keys(TAGS)) {
    for (const value of new Set(posts.map((p) => p.learn?.[tag]).filter((v) => v !== undefined))) {
      const having = scored.filter((p) => p.learn?.[tag] === value);
      const rest = scored.filter((p) => p.learn?.[tag] !== value);
      // one video on three channels is one try, not three
      const tries = (list) => new Set(list.map((p) => `${p.batch}/${p.post}`)).size;
      const n = tries(having);
      const enough = n >= MIN_POSTS && tries(rest) >= MIN_POSTS;
      const times = having.length > 0 ? median(having.map((p) => p.times)) : null;
      const others = rest.length > 0 ? median(rest.map((p) => p.times)) : null;
      const verdict = !enough ? 'too few' : times >= BETTER && times > others ? 'better' : times <= WORSE && times < others ? 'worse' : 'usual';
      tags.push({ tag, value, posts: n, times: times === null ? null : Number(times.toFixed(2)), others: others === null ? null : Number(others.toFixed(2)), verdict });
    }
  }
  return { today, posts, channels, tags };
}

// Most of the next batch to what does best, 3 in 10 to something new. With no proof yet it says so.
export function nextBatch({ tags, posts }, size) {
  const last = [...posts].sort((a, b) => (a.batch < b.batch ? -1 : 1)).at(-1)?.batch;
  const count = size ?? (new Set(posts.filter((p) => p.batch === last).map((p) => p.post)).size || 10);
  const fresh = newPosts(count);
  const best = (tag) => tags.filter((t) => t.tag === tag && t.verdict === 'better').sort((a, b) => b.times - a.times);
  const lead = best('series');
  const proven = count - fresh;
  return {
    posts: count, new: fresh, proven,
    series: lead.length > 0 ? lead.map((t, i) => ({ series: t.value, posts: Math.floor(proven / lead.length) + (i < proven % lead.length ? 1 : 0) })) : null,
    lean: Object.keys(TAGS).filter((t) => t !== 'series').flatMap(best).map((t) => ({ tag: t.tag, value: t.value })),
    avoid: tags.filter((t) => t.verdict === 'worse').map((t) => ({ tag: t.tag, value: t.value })),
    say: lead.length > 0 ? `${proven} posts to what did best so far, ${fresh} to something new.` : `No series has shown itself better yet. Keep the ${proven} posts spread as the plan says, and ${fresh} to something new.`,
  };
}

const plain = (v) => (v === null ? 'no data' : Number.isInteger(v) ? String(v) : v.toFixed(1));
const cell = (t) => String(t).replace(/\s+/g, ' ').replaceAll('|', '\\|');
const say = (t) => ({
  'too few': `too few posts to say (${t.posts}; at least ${MIN_POSTS} with it and ${MIN_POSTS} without are needed)`,
  better: 'did better than usual so far. A pattern, not proof',
  worse: 'did worse than usual so far. A pattern, not proof',
  usual: 'about as usual',
}[t.verdict]);

export function writeResults(appDir, profile, { now, size, root = statsRoot(appDir, profile) }) {
  const found = compare(appDir, profile, { now, root });
  const next = nextBatch(found, size);
  prepare(appDir);
  const paths = contentPaths(appDir);
  const text = [
    '# Results of the posts', '', `Read ${found.today}.${isRehearsal(profile) ? ' REHEARSAL: these are not real numbers.' : ''}`, '',
    `"Usual" is the middle value of an account's own posts, each read once when it is at least ${SETTLED_DAYS} days old. "1.5 times" is one and a half times that.`, '',
    '## Channels', '', '| Channel | Posts out | Counted | Usual views |', '|---|---|---|---|',
    ...Object.entries(found.channels).map(([c, v]) => `| ${c} | ${v.posts} | ${v.counted} | ${v.usual === null ? `too few posts (${MIN_POSTS} are needed)` : plain(v.usual)} |`), '',
    '## By tag', '', '| Tag | Value | Posts | Against usual | What it says |', '|---|---|---|---|---|',
    ...found.tags.map((t) => `| ${TAGS[t.tag]} | ${cell(t.value)} | ${t.posts} | ${t.times === null ? 'no data' : `${t.times} times`} | ${say(t)} |`), '',
    '## Next batch', '', next.say, ...(next.series ?? []).map((s) => `- ${s.posts} of series ${s.series}`), ...next.lean.map((t) => `- lean to ${TAGS[t.tag]}: ${t.value}`), ...next.avoid.map((t) => `- less of ${TAGS[t.tag]}: ${t.value}`), '',
    '## Every post', '', '| Date | Channel | Post | Views | Watch seconds | Likes | Comments | Shares | Follows |', '|---|---|---|---|---|---|---|---|---|',
    ...[...found.posts].sort((a, b) => (a.at < b.at ? 1 : -1)).map((p) => `| ${p.at.slice(0, 10)} | ${p.channel} | ${p.batch}/${p.post} | ${SHOWN.map((m) => plain(p.numbers[m])).join(' | ')} |`), '',
  ].join('\n');
  writeFileSync(paths.results, text);
  writeJsonAtomic(paths.next, { ...next, writtenOn: found.today });
  return { results: paths.results, channels: found.channels, tags: found.tags.filter((t) => t.verdict !== 'too few'), tooFew: found.tags.filter((t) => t.verdict === 'too few').length, next };
}

// Where the section started: each channel's usual, once the first posts can be counted.
export function startSnapshot(appDir, profile, { now, root = statsRoot(appDir, profile) }) {
  const { channels, today, posts } = compare(appDir, profile, { now, root });
  const counted = Object.entries(channels).filter(([, c]) => c.counted > 0);
  if (counted.length === 0) throw new Error(`there is nothing to start from yet: no post is ${SETTLED_DAYS} days old with a view count`);
  return saveStart(appDir, 'content', {
    date: today,
    numbers: Object.fromEntries(counted.map(([c, v]) => [c, { posts: v.counted, medianViews: median(posts.filter((p) => p.channel === c && p.settled !== null).map((p) => p.settled)) }])),
    note: `${isRehearsal(profile) ? 'REHEARSAL. ' : ''}Middle value of the views of each post at ${SETTLED_DAYS} days or the first reading after.`,
  });
}

// Entries for sl-learnings add, one for each tag that stands out. Posts were not assigned by chance, so
// none of this is more than a pattern.
export function proposeLearnings(appDir, profile, { now, root = statsRoot(appDir, profile) }) {
  const { tags, today } = compare(appDir, profile, { now, root });
  return tags.filter((t) => ['better', 'worse'].includes(t.verdict)).map((t) => ({
    section: 'content', date: today,
    seen: `${t.posts} posts with ${TAGS[t.tag]} "${t.value}" got ${t.times} times their account's usual views; the others ${t.others} times`,
    numbers: { before: t.others, after: t.times, unit: 'times the usual views of the account', posts: t.posts },
    source: `store/content/results.md, ${today}`,
    concluded: `${TAGS[t.tag]} "${t.value}" seems to do ${t.verdict}; other things differed too`,
    sureness: 'pattern', changed: '',
  }));
}

