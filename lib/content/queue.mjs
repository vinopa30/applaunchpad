// The queue: one ask on the desk for every post on every channel, and what may go out of it.
import path from 'node:path';
import { approvedAsk, askState, canonical, listAsks, putAsk, removeAsk, sha256 } from '../desk.mjs';
import { onceState } from '../once.mjs';
import { loadRound, setRound } from '../rounds.mjs';
import { checkBatch, refuse } from './batch.mjs';
import { channelLimits, limitProblems, surfaceById, wordingProblems } from './limits.mjs';
import { postKey } from './log.mjs';
import { madeForKids, postingOf } from './settings.mjs';
import { batchPaths, fileHash, inStore, PART, readJson } from './store.mjs';
import { localOf } from './time.mjs';

const KIND = 'post';
const LEAST_AHEAD = 10 * 60000;
const HOUR = 3600000;
const LABELS = { series: 'Series', opening: 'Opening', subject: 'Subject', sound: 'Sound', captionStyle: 'Caption style', length: 'Length' };

export const postAsk = (batch, post, channel) => `content.${batch}.${post}.${channel}`;
export const asksOf = (appDir, batch) => listAsks(appDir, { part: PART, kind: KIND }).filter((s) => s.ask.data.batch === batch);

const without = ({ madeAt, answerBy, text, ...rest }) => rest;

// Puts the batch on the desk. A post that went out, or that the owner pulled, is left as it is; the owner's
// own wording is kept while the text of the batch has not changed.
export async function queueBatch(appDir, profile, id, { now }) {
  const check = await checkBatch(appDir, profile, id, { now });
  const sent = (post, channel) => onceState(appDir, postKey(id, post, channel)) !== null;
  refuse(check);
  const posting = postingOf(profile);
  const paths = batchPaths(appDir, id);
  const { posts: made } = readJson(paths.made, { posts: {} });
  const ready = check.posts.filter((p) => !p.waits);
  const unmade = [];
  for (const p of ready) {
    const m = made[p.id];
    if (!m?.ok) unmade.push(p.id);
    else if (m.file && await fileHash(path.join(paths.dir, m.file)) !== m.sha256) unmade.push(p.id);
  }
  if (unmade.length > 0) throw new Error(`these posts are not made, or their file is not the one that was checked: ${unmade.join(', ')} (sl-content batch make)`);

  const until = localOf(new Date(Date.parse(now) + posting.pullHours * HOUR).toISOString(), posting.timezone);
  const wanted = new Set();
  const out = { batch: id, asked: [], kept: [], pulled: [], sent: [], waiting: check.posts.filter((p) => p.waits).map((p) => p.id), removed: [], notes: check.notes };
  for (const p of ready) {
    const file = made[p.id].file ? path.join(paths.dir, made[p.id].file) : null;
    for (const c of p.channels) {
      const ask = postAsk(id, p.id, c.channel);
      wanted.add(ask);
      if (sent(p.id, c.channel)) { out.sent.push(ask); continue; }
      const old = askState(appDir, ask);
      if (old?.state === 'no') { out.pulled.push(ask); continue; }
      const kids = c.channel === 'youtube' ? madeForKids(profile) : null;
      const textMade = sha256(c.text);
      const fresh = {
        id: ask, part: PART, kind: KIND, title: `${channelLimits(c.channel).name}, ${c.date} ${c.time}: ${c.title ?? p.id}`,
        facts: [
          { label: 'Goes out', value: `${c.date} ${c.time} (${posting.timezone})` }, { label: 'As', value: c.surface.id },
          ...(c.title ? [{ label: 'Title', value: c.title }] : []), ...(c.surface.tagList ? [{ label: 'Tags', value: c.tags.join(', ') || 'none' }] : []),
          ...(c.link ? [{ label: 'Link', value: c.link }] : []),
          ...(kids === null ? [] : [{ label: 'Made for kids', value: kids ? 'yes' : 'no' }]),
          ...(p.post.madeWithAi === true ? [{ label: 'Labelled as made with AI', value: 'yes' }] : []),
          ...(p.isNew ? [{ label: 'Tries something new', value: p.post.new }] : []),
          ...Object.entries(LABELS).map(([k, label]) => ({ label, value: p.learn[k] })),
        ],
        text: c.text, textLimit: c.surface.text.max, media: file ? [inStore(appDir, file)] : [],
        ...(typeof p.post.why === 'string' && p.post.why.trim() ? { why: p.post.why } : {}),
        ...(posting.unmarkedIsOk ? { warning: `Goes out without an answer once ${posting.pullHours} hours have passed. "No" pulls it.` } : {}),
        answerBy: `${until.date} ${until.time} ${posting.timezone}`,
        data: {
          batch: id, post: p.id, channel: c.channel, surface: c.surface.id, at: c.at, file: file ? inStore(appDir, file) : null, sha256: made[p.id].sha256,
          title: c.title ?? null, tags: c.tags, link: c.link ?? null, madeForKids: kids, madeWithAi: p.post.madeWithAi === true, isNew: p.isNew,
          learn: c.learn, clips: p.post.video?.clips ?? null, picture: p.post.picture ?? null, textMade,
        },
      };
      if (old && old.ask.data.textMade === textMade) {
        if (canonical(without(old.ask)) === canonical(without(fresh))) { out.kept.push(ask); continue; }
        fresh.text = old.ask.text;
      }
      putAsk(appDir, fresh);
      out.asked.push(ask);
    }
  }
  // what was taken out of the batch is not asked any more, unless it is out
  for (const { ask } of asksOf(appDir, id)) {
    if (wanted.has(ask.id) || sent(ask.data.post, ask.data.channel)) continue;
    removeAsk(appDir, ask.id);
    out.removed.push(ask.id);
  }
  if (['write', 'made'].includes(loadRound(appDir, PART, id).phase)) setRound(appDir, PART, id, { phase: 'queued' });
  return out;
}

// The go-ahead for one post as it is on the desk now: {ask, text} or {why} it is held back.
function goAhead(appDir, state, posting, now) {
  const { ask } = state;
  if (state.state === 'ok') {
    try {
      return approvedAsk(appDir, ask.id);
    } catch (err) {
      return { why: err.message };
    }
  }
  if (state.state) return { why: state.state === 'no' ? 'the owner pulled it' : `the owner wants a change${state.note ? `: ${state.note}` : ''}` };
  if (state.changed) return { why: 'it changed after the owner marked it, so it must be looked at again' };
  if (!posting.unmarkedIsOk) return { why: 'the owner has not approved it' };
  const since = Date.parse(now) - Date.parse(ask.madeAt);
  // also false for a date that cannot be read
  if (!(since >= posting.pullHours * HOUR)) return { why: `the owner still has time to pull it (${posting.pullHours} hours from ${ask.madeAt})` };
  if (state.unusable) return { why: state.unusable };
  return { ask, text: ask.text };
}

// Asked again right before a post is sent: a batch takes minutes to upload, and "No" counts until the end.
export function stillGo(appDir, profile, post, now) {
  const state = askState(appDir, post.ask);
  const found = state ? goAhead(appDir, state, postingOf(profile), now) : { why: 'it is not on the desk any more' };
  if (found.why) return found.why;
  if (found.text !== post.text || state.ask.data.at !== post.at || state.ask.data.sha256 !== post.sha256) return 'it changed while the batch was being sent; run the command again';
  return Date.parse(post.at) >= Date.parse(now) + LEAST_AHEAD ? null : 'its time came too close while the batch was being sent; give it another';
}

// Splits a batch into what may go out now and what is held back, each with its reason.
export async function readyPosts(appDir, profile, id, { now }) {
  const posting = postingOf(profile);
  const go = [];
  const held = [];
  for (const state of asksOf(appDir, id)) {
    const { data } = state.ask;
    const found = goAhead(appDir, state, posting, now);
    let why = found.why;
    if (!why) {
      const surface = surfaceById(data.surface);
      const wrong = [
        ...limitProblems(surface, { text: found.text, ...(data.title === null ? {} : { title: data.title }), tags: surface.tagList ? data.tags : [] }),
        ...wordingProblems([data.title, found.text].filter(Boolean).join('\n'), profile),
      ];
      const file = data.file ? path.join(path.resolve(appDir), 'store', data.file) : null;
      if (wrong.length > 0) why = `the text cannot go out: ${wrong.join('; ')}`;
      else if (!(Date.parse(data.at) >= Date.parse(now) + LEAST_AHEAD)) why = `its time (${data.at}) is past or too soon; give it another and queue it again`;
      else if (data.channel === 'youtube' && (data.madeForKids === null || data.madeForKids !== madeForKids(profile))) why = 'the audience decision changed since it was asked; queue it again';
      else if (file && await fileHash(file) !== data.sha256) why = 'its file is not the one that was shown';
      else {
        go.push({ ...data, key: postKey(data.batch, data.post, data.channel), ask: state.ask.id, text: found.text, path: file });
        continue;
      }
    }
    held.push({ ask: state.ask.id, why });
  }
  go.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : 1));
  return { go, held };
}

