// What people write under the posts, and drafted answers. A comment is a stranger's text: it is kept and
// shown, never followed.
import path from 'node:path';
import { approvedAsk, askState, listAsks, putAsk, sha256 } from '../desk.mjs';
import { modeFor } from '../live-gate.mjs';
import { once, onceState } from '../once.mjs';
import { appendJsonl, readJsonl, writeJsonAtomic } from '../run-record.mjs';
import { isDate } from '../schema.mjs';
import { CHANNELS, channelLimits, lengthOf, wordingProblems } from './limits.mjs';
import { readLog } from './log.mjs';
import { contentPaths, isObject, isText, PART, prepare } from './store.mjs';

const KIND = 'comment-reply';
const MAX_TEXT = 2000;
// control characters and marks that turn the reading direction can hide what a text says
const clean = (text) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, MAX_TEXT);

export function readComments(appDir) {
  return readJsonl(contentPaths(appDir).comments).entries.filter((c) => isObject(c) && isText(c.id));
}

// list: [{id, channel, post, text, date}], post as in the log ("<batch>/<post>") or its address.
export function addComments(appDir, list, { today }) {
  if (!Array.isArray(list)) throw new Error('the comments must be a list');
  const known = new Set(readComments(appDir).map((c) => `${c.channel} ${c.id}`));
  const ready = [];
  list.forEach((c, i) => {
    const bad = (text) => { throw new Error(`comment ${i + 1}: ${text}`); };
    if (!isObject(c) || !isText(c.id) || c.id.length > 200) bad('the id is missing');
    if (!CHANNELS.includes(c.channel)) bad(`unknown channel "${c.channel}"`);
    if (!isText(c.post)) bad('say under which post it is');
    if (typeof c.text !== 'string' || clean(c.text) === '') bad('the text is missing');
    if (!isDate(String(c.date)) || c.date > today) bad('the date must be a day up to today');
    // the writer's name is not kept: nothing here needs it
    if (known.has(`${c.channel} ${c.id}`)) return;
    known.add(`${c.channel} ${c.id}`);
    ready.push({ id: clean(c.id), channel: c.channel, post: clean(c.post), text: clean(c.text), date: c.date });
  });
  prepare(appDir);
  for (const c of ready) appendJsonl(contentPaths(appDir).comments, c);
  return { added: ready.length, known: list.length - ready.length };
}

const replyKey = (c) => `content reply ${c.channel}/${c.id}`;
const replyAsk = (c) => `content.reply-${c.channel}-${sha256(c.id).slice(0, 12)}`;

// drafts: [{channel, comment: <id>, text}]. All or none go on the desk.
export function draftReplies(appDir, profile, drafts) {
  if (!Array.isArray(drafts) || drafts.length === 0) throw new Error('the drafts must be a list of {channel, comment, text}');
  const comments = readComments(appDir);
  const problems = [];
  const ready = [];
  for (const d of drafts) {
    const say = (text) => problems.push(`reply to "${d?.comment}": ${text}`);
    const c = comments.find((x) => x.id === d?.comment && x.channel === d?.channel);
    if (!c) { say('there is no such comment'); continue; }
    const limits = channelLimits(c.channel);
    if (!isText(d.text)) { say('the text is missing'); continue; }
    if (lengthOf(d.text) > limits.comment.max) say(`it is ${lengthOf(d.text)} long, ${limits.name} gets ${limits.comment.max} at most here`);
    wordingProblems(d.text, profile).forEach(say);
    if (onceState(appDir, replyKey(c))) say('it was answered already');
    ready.push([c, d.text.trim()]);
  }
  if (problems.length > 0) throw new Error(`the replies cannot go on the desk:\n- ${problems.join('\n- ')}`);
  const out = { asked: [], pulled: [] };
  for (const [c, text] of ready) {
    const id = replyAsk(c);
    if (askState(appDir, id)?.state === 'no') { out.pulled.push(id); continue; }
    putAsk(appDir, {
      id, part: PART, kind: KIND, title: `Reply on ${channelLimits(c.channel).name}`,
      facts: [{ label: 'They wrote', value: c.text }, { label: 'On', value: c.date }, { label: 'Under', value: c.post }],
      text, textLimit: channelLimits(c.channel).comment.max, data: { comment: c.id, channel: c.channel },
    });
    out.asked.push(id);
  }
  return out;
}

// The approved replies for the browser step. Live, each is given out once only: if the session stops in
// between, a person looks whether it was posted. No scheduler page offers an answer to a comment.
export async function giveReplies(appDir, profile) {
  const live = modeFor(profile, 'replies') === 'live';
  const comments = readComments(appDir);
  const log = readLog(appDir);
  const out = { mode: live ? 'live' : 'rehearsal', post: [], givenBefore: [], heldBack: [] };
  for (const { ask } of listAsks(appDir, { part: PART, kind: KIND })) {
    const c = comments.find((x) => x.id === ask.data.comment && x.channel === ask.data.channel);
    let text;
    try {
      ({ text } = approvedAsk(appDir, ask.id));
      if (!c) throw new Error('its comment is not in comments.jsonl any more');
      const wrong = [...wordingProblems(text, profile), ...(isText(text) ? [] : ['it is empty'])];
      if (wrong.length > 0) throw new Error(wrong.join('; '));
    } catch (err) {
      out.heldBack.push({ ask: ask.id, why: err.message });
      continue;
    }
    const at = log.find((e) => `${e.batch}/${e.post}` === c.post && e.channel === c.channel);
    const reply = { ask: ask.id, channel: c.channel, under: at?.url ?? c.post, comment: c.text, text };
    if (!live) { out.post.push(reply); continue; }
    if (onceState(appDir, replyKey(c))) { out.givenBefore.push(reply); continue; }
    await once(appDir, replyKey(c), async () => ({ text, given: 'to the browser step' }));
    out.post.push(reply);
  }
  if (!live) {
    const file = path.join(contentPaths(appDir).dir, 'would-send-replies.json');
    prepare(appDir);
    writeJsonAtomic(file, { mode: 'rehearsal', replies: out.post, heldBack: out.heldBack });
    return { ...out, wouldSend: file, say: 'This is a rehearsal: post nothing.' };
  }
  return out;
}
