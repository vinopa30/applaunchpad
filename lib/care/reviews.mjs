// The stores' written reviews, one line each in store/care/reviews.jsonl. An edit keeps what was there
// before in `history`. Reviewer names are neither asked for (Apple) nor kept (Play): a reply needs none.
import { removeAsk } from '../desk.mjs';
import { carePaths, clean, keepPrivate, readLines, short, writeLines } from './files.mjs';
import { APPLE, NotSetUp, PLAY, STORES, appleId, openRemote } from './open.mjs';

const MAX_PAGES = 50;
const NOTES = {
  play: 'Google Play gives only reviews with text, written or changed in the last week, so read them at least weekly. Older ones are in the Play Console.',
};

const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const versionOf = (r) => short(JSON.stringify([r.rating, r.title, r.text]));
export const replyAskId = (r) => `care.reply.${r.store}-${short(`${r.key}:${r.version}`)}`;

function finish(raw) {
  const r = { key: `${raw.store}:${raw.reviewId}`, ...raw, title: clean(raw.title), text: clean(raw.text) };
  return { ...r, version: versionOf(r) };
}

// https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-customerreviews
const APPLE_FIELDS = 'fields[customerReviews]=rating,title,body,createdDate,territory,response'
  + '&fields[customerReviewResponses]=responseBody,lastModifiedDate,state&include=response';

function fromApple(row, included = []) {
  const a = row.attributes ?? {};
  const id = row.relationships?.response?.data?.id;
  const reply = id && included.find((i) => i.type === 'customerReviewResponses' && i.id === id)?.attributes;
  return finish({
    store: 'apple', reviewId: row.id, rating: a.rating ?? null, title: a.title, text: a.body,
    at: iso(Date.parse(a.createdDate)), language: null, territory: a.territory ?? null, appVersion: null,
    reply: reply ? { text: clean(reply.responseBody), at: iso(Date.parse(reply.lastModifiedDate)) } : null,
  });
}

const newest = (list) => list.sort((a, b) => Number(a.lastModified?.seconds ?? 0) - Number(b.lastModified?.seconds ?? 0)).at(-1);
const seconds = (stamp) => iso(Number(stamp?.seconds ?? NaN) * 1000);

// https://developers.google.com/android-publisher/api-ref/rest/v3/reviews
function fromPlay(row) {
  const user = newest((row.comments ?? []).map((c) => c.userComment).filter(Boolean));
  if (!user) return null;
  const reply = newest((row.comments ?? []).map((c) => c.developerComment).filter(Boolean));
  const text = user.text ?? '';
  const tab = text.indexOf('\t'); // a title, where there is one, stands before a tab
  return finish({
    store: 'play', reviewId: row.reviewId, rating: user.starRating ?? null,
    title: tab === -1 ? '' : text.slice(0, tab), text: text.slice(tab + 1),
    at: seconds(user.lastModified), language: user.reviewerLanguage ?? null, territory: null,
    appVersion: user.appVersionName ?? user.appVersionCode?.toString() ?? null,
    reply: reply ? { text: clean(reply.text), at: seconds(reply.lastModified) } : null,
  });
}

const playUrl = (profile) => `https://${PLAY}/androidpublisher/v3/applications/${encodeURIComponent(profile.ids.packageName)}/reviews`;

const READ = {
  async apple(remote, profile) {
    const out = [];
    let url = `https://${APPLE}/v1/apps/${encodeURIComponent(appleId(profile))}/customerReviews?${APPLE_FIELDS}&sort=-createdDate&limit=200`;
    for (let page = 0; url; page += 1) {
      if (page >= MAX_PAGES) return { reviews: out, cut: true };
      const { body } = await remote.get(url);
      if (!Array.isArray(body?.data)) throw new Error('the App Store\'s answer holds no list of reviews');
      out.push(...body.data.map((row) => fromApple(row, body.included)));
      url = body.links?.next ?? null;
    }
    return { reviews: out };
  },
  async play(remote, profile) {
    const out = [];
    let token = null;
    for (let page = 0; page === 0 || token; page += 1) {
      if (page >= MAX_PAGES) return { reviews: out, cut: true };
      const { body } = await remote.get(`${playUrl(profile)}?maxResults=100${token ? `&token=${encodeURIComponent(token)}` : ''}`);
      // an app with no recent reviews gets an answer without the list
      if (body === null || typeof body !== 'object') throw new Error('Google Play\'s answer could not be read');
      out.push(...(body.reviews ?? []).map(fromPlay).filter(Boolean));
      token = body.tokenPagination?.nextPageToken ?? null;
    }
    return { reviews: out };
  },
};

const HOSTS = { apple: APPLE, play: PLAY };
export const reviewHost = (store) => HOSTS[store];

// One review as the store has it at this moment.
export async function currentReview(remote, store, reviewId, profile) {
  if (store === 'apple') {
    const { body } = await remote.get(`https://${APPLE}/v1/customerReviews/${encodeURIComponent(reviewId)}?${APPLE_FIELDS}`);
    return fromApple(body.data, body.included);
  }
  return fromPlay((await remote.get(`${playUrl(profile)}/${encodeURIComponent(reviewId)}`)).body);
}

// The request that answers a review. Both stores overwrite a reply that is already there.
export function replyRequest(store, reviewId, text, profile) {
  if (store === 'play') {
    return { method: 'POST', url: `${playUrl(profile)}/${encodeURIComponent(reviewId)}:reply`, body: { replyText: text } };
  }
  // https://developer.apple.com/documentation/appstoreconnectapi/post-v1-customerreviewresponses
  return {
    method: 'POST',
    url: `https://${APPLE}/v1/customerReviewResponses`,
    body: { data: { type: 'customerReviewResponses', attributes: { responseBody: text }, relationships: { review: { data: { type: 'customerReviews', id: reviewId } } } } },
  };
}

// Waiting for an answer: none yet, or the one there was to an earlier wording.
export const needsReply = (r) => !r.reply || r.reply.stale === true;

function merge(appDir, fresh, today) {
  const { reviews: file } = carePaths(appDir);
  const rows = readLines(file);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const count = { read: fresh.length, added: 0, edited: 0 };
  for (const r of fresh) {
    const old = byKey.get(r.key);
    const edited = old !== undefined && old.version !== r.version;
    if (!old) count.added += 1;
    if (edited) {
      count.edited += 1;
      removeAsk(appDir, replyAskId(old)); // it answers words that are gone
    }
    // a reply older than the review, or one that was there before this edit, is to the earlier wording
    const stale = r.reply !== null && ((r.reply.at !== null && r.at !== null && r.reply.at < r.at)
      || (edited && old.reply?.text === r.reply.text) || (!edited && old?.reply?.stale === true && old.reply.text === r.reply.text));
    // a reply we posted can take a day to show: until then ours stands
    const ours = !edited && r.reply === null && old?.reply?.ours ? old.reply : null;
    byKey.set(r.key, {
      ...r,
      reply: r.reply ? { ...r.reply, ...(stale ? { stale: true } : {}) } : ours,
      firstSeen: old?.firstSeen ?? today,
      ...(old && !edited && old.sort ? { sort: old.sort } : {}),
      ...(old?.noReply ? { noReply: old.noReply } : {}), // wordings the session chose not to answer
      history: edited ? [...old.history, { version: old.version, rating: old.rating, title: old.title, text: old.text, at: old.at, replacedOn: today }] : old?.history ?? [],
    });
  }
  if (fresh.length > 0) writeLines(file, [...byKey.values()]);
  return count;
}

// {apple: {read, added, edited, note?} | {skipped} | {failed}, play: ..., waiting}. One store's trouble
// never hides the other's reviews.
export async function collectReviews({ dir, profile, today, open = openRemote }) {
  const out = {};
  keepPrivate(dir);
  for (const store of STORES) {
    try {
      if (profile.devices[store].length === 0) throw new NotSetUp('the app is not for this store');
      if (store === 'apple') appleId(profile);
      const { reviews, cut } = await open({ dir, profile, host: HOSTS[store], hosts: [HOSTS[store]] }, (remote) => READ[store](remote, profile));
      const note = [NOTES[store], cut && `only the first ${MAX_PAGES} pages were read`].filter(Boolean).join(' ');
      out[store] = { ...merge(dir, reviews, today), ...(note ? { note } : {}) };
    } catch (err) {
      out[store] = err instanceof NotSetUp ? { skipped: err.message } : { failed: err.message };
    }
  }
  return { ...out, waiting: readLines(carePaths(dir).reviews).filter(needsReply).length };
}
