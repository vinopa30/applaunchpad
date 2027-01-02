// Posts the approved replies: each once per wording of a review, exactly as approved, and only while the
// review is still the one the owner saw.
import path from 'node:path';
import { approvedAsk, listAsks } from '../desk.mjs';
import { modeFor } from '../live-gate.mjs';
import { NothingHappened, once, onceState } from '../once.mjs';
import { appendJsonl, writeJsonAtomic } from '../run-record.mjs';
import { LIMITS, carePaths, clean, readLines, roundFor, writeLines } from './files.mjs';
import { openRemote } from './open.mjs';
import { currentReview, replyRequest, reviewHost } from './reviews.mjs';

// A 4xx says the service refused; anything else after sending leaves the result open.
export function certainly(err) {
  return err.sent === false || (Number.isInteger(err.status) && err.status >= 400 && err.status < 500 && err.status !== 408);
}

// Runs a write so that once() may only try it again when nothing can have happened.
export async function firmly(act) {
  try {
    return await act();
  } catch (err) {
    throw certainly(err) ? new NothingHappened(err.message) : err;
  }
}

function unfit(text, store) {
  if (text.length > LIMITS.reply[store].max) return `it is longer than the store takes (${text.length} of ${LIMITS.reply[store].max})`;
  return /<\/?[a-z][^>]*>/i.test(text) ? 'it has HTML tags, which the store would remove' : null;
}

async function notAsSeen(remote, { store, reviewId, version, replyThere }, profile) {
  const now = await currentReview(remote, store, reviewId, profile);
  if (!now || now.version !== version) return 'the review was edited since; read the reviews again';
  if ((now.reply?.text ?? null) !== replyThere) return 'the review already has a reply that the owner did not see here; read the reviews again';
  return null;
}

function keep(appDir, ask, result, today) {
  const { reviews, replies } = carePaths(appDir);
  const { key, version } = ask.data;
  if (readLines(replies).some((r) => r.key === key && r.version === version)) return;
  const rows = readLines(reviews);
  const row = rows.find((r) => r.key === key);
  appendJsonl(replies, { key, version, rating: row?.rating ?? null, text: result.text, sentOn: result.on ?? today });
  if (row?.version === version) {
    row.reply = { text: clean(result.text), at: result.at, ours: true };
    writeLines(reviews, rows);
  }
}

// {mode, sent, already, held: [{id, why}], wouldSend?}
export async function sendReplies({ dir, profile, today, open = openRemote }) {
  const mode = modeFor(profile, 'replies');
  const out = { mode, sent: [], already: [], held: [] };
  const would = [];
  for (const { ask, state } of listAsks(dir, { part: 'care', kind: 'reply' })) {
    if (state !== 'ok') continue;
    const { text } = approvedAsk(dir, ask.id);
    const { store, reviewId, version, key } = ask.data;
    const hold = (why) => out.held.push({ id: ask.id, why });
    const problem = unfit(text, store);
    if (problem) {
      hold(problem);
      continue;
    }
    const request = replyRequest(store, reviewId, text, profile);
    if (mode !== 'live') {
      would.push({ id: ask.id, ...request });
      continue;
    }
    if (ask.data.mode !== 'live') {
      hold('it was approved as a rehearsal; take the draft in again so the owner can approve the real one');
      continue;
    }
    const act = `care.reply:${key}:${version}`;
    const known = onceState(dir, act);
    if (known?.state === 'done') {
      keep(dir, ask, known.result, today);
      out.already.push(ask.id);
      continue;
    }
    if (known) {
      hold('it was started and its result is not known; look at the store before anything else');
      continue;
    }
    try {
      await open({ dir, profile, host: reviewHost(store), hosts: [reviewHost(store)], what: 'replies' }, async (remote) => {
        const changed = await notAsSeen(remote, ask.data, profile);
        if (changed) {
          hold(changed);
          return;
        }
        const { result } = await once(dir, act, async () => {
          const { body } = await firmly(() => remote.send(request.method, request.url, request.body));
          const stored = store === 'play' ? body?.result?.replyText : body?.data?.attributes?.responseBody;
          return { text, stored: stored ?? null, on: today, at: new Date().toISOString() };
        });
        keep(dir, ask, result, today);
        out.sent.push({ id: ask.id, ...(result.stored !== null && result.stored !== text ? { note: 'the store kept a different text', stored: result.stored } : {}) });
      });
    } catch (err) {
      hold(err.message);
    }
  }
  if (mode !== 'live') {
    out.wouldSend = path.join(roundFor(dir, 'send', today).dir, 'would-send.json');
    writeJsonAtomic(out.wouldSend, would);
    out.say = `Rehearsal: nothing was sent. ${would.length} approved ${would.length === 1 ? 'reply is' : 'replies are'} written in would-send.json.`;
  }
  return out;
}
