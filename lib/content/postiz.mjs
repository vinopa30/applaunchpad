// The scheduler, behind a small interface so that another can take its place:
//   channels()                -> [{id, kind, handle, usable, why}]
//   upload(file)              -> {id, path}
//   request(post, media)      -> {method, url, body}, what schedule() sends; a rehearsal shows it
//   schedule(post, media)     -> {postId}
//   remove(postId)            takes a post that is not out yet off the calendar
//   posts(from, to)           -> [{postId, state, url, error}]
//   numbers(postId, days)     -> [{metric, value}]
//
// Written from Postiz's public API pages, read 2027-01-01:
//   https://docs.postiz.com/public-api/introduction (key, address, limits, errors)
//   https://docs.postiz.com/public-api/posts/create, /posts/list, /posts/delete, /uploads/upload-file, /integrations/list,
//   /analytics/post and /providers/{facebook,instagram,youtube,tiktok}
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { RemoteError } from '../remote.mjs';
import { NothingHappened } from '../once.mjs';

export const POSTIZ_HOST = 'api.postiz.com';
const BASE = `https://${POSTIZ_HOST}/public/v1`;
// no page states a size limit for an upload; this is what can be held in memory at once
const MAX_UPLOAD = 1e9;
const TYPES = { '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
// answers that mean the request was turned down before anything was made
const TURNED_DOWN = [400, 401, 403, 404, 413, 422, 429];

// UNCONFIRMED: no page lists the labels each platform's numbers come under. Labels not listed here are
// handed back by name, never counted as something else.
const LABELS = {
  views: 'post.views', 'video views': 'post.views', 'total views': 'post.views', plays: 'post.views',
  likes: 'post.likes', comments: 'post.comments', shares: 'post.shares',
  'subscribers gained': 'post.follows', follows: 'post.follows',
};

export const kindOf = (channel, profile) => (channel === 'instagram' && profile.channels?.instagram?.standalone ? 'instagram-standalone' : channel);

function settingsOf(post, kind) {
  switch (post.channel) {
    // UNCONFIRMED: the page does not say whether an upright video on a Page comes out as a Reel
    case 'facebook': return { __type: kind, post_type: 'post', ...(post.link ? { url: post.link } : {}), ...(post.madeWithAi ? { made_with_ai: true } : {}) };
    case 'instagram': return { __type: kind, post_type: 'post', is_trial_reel: false, collaborators: [], made_with_ai: post.madeWithAi };
    case 'youtube': {
      if (typeof post.madeForKids !== 'boolean') throw new Error('the made-for-kids answer is missing');
      return { __type: kind, title: post.title, type: 'public', selfDeclaredMadeForKids: post.madeForKids ? 'yes' : 'no', tags: post.tags.map((t) => ({ value: t, label: t })), made_with_ai: post.madeWithAi };
    }
    case 'tiktok': return {
      __type: kind, title: '', privacy_level: 'PUBLIC_TO_EVERYONE', duet: true, stitch: true, comment: true, autoAddMusic: 'no',
      // TikTok: true "if the video is promoting the creator's own business", which an app's own channel does
      brand_content_toggle: false, brand_organic_toggle: true,
      video_made_with_ai: post.madeWithAi, content_posting_method: 'DIRECT_POST',
    };
    default: throw new Error(`no settings for "${post.channel}"`);
  }
}

const asNumber = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

// "total" is the value of the whole period; without it the points are added up, which is what the page
// says a missing aggregation means. null where there is nothing to read.
function valueOf(entry) {
  const whole = asNumber(entry.total);
  if (whole !== null) return whole;
  const points = (Array.isArray(entry.data) ? entry.data : []).map((d) => asNumber(d?.total)).filter((v) => v !== null);
  if (points.length === 0) return null;
  if (entry.aggregation === 'latest') return points.at(-1);
  if (entry.aggregation === 'average' || entry.average) return null; // a rate is not a count
  return points.reduce((a, b) => a + b, 0);
}

export function makePostiz(remote) {
  const request = (post, media) => ({
    method: 'POST', url: `${BASE}/posts`,
    body: {
      type: 'schedule', date: new Date(post.at).toISOString(), shortLink: false, tags: [],
      posts: [{ integration: { id: post.schedulerId }, value: [{ content: post.text, image: media ? [{ id: media.id, path: media.path }] : [] }], settings: settingsOf(post, post.kind) }],
    },
  });
  // what is certain not to have happened may be tried again; anything else may not
  const write = async (act) => {
    try {
      return await act();
    } catch (err) {
      if (err instanceof RemoteError && (err.sent === false || TURNED_DOWN.includes(err.status))) {
        const nothing = new NothingHappened(err.message);
        nothing.status = err.status;
        nothing.stop = [401, 403, 429].includes(err.status);
        throw nothing;
      }
      throw err;
    }
  };
  return {
    request,
    async channels() {
      const { body } = await remote.get(`${BASE}/integrations`);
      if (!Array.isArray(body)) throw new Error('the scheduler did not send its list of channels');
      return body.map((c) => ({ id: c.id, kind: c.identifier, handle: c.profile ?? null, usable: c.disabled !== true && c.refreshNeeded !== true, why: c.disabled ? 'switched off in the scheduler' : c.refreshNeeded ? 'has to be connected again in the scheduler' : null }));
    },
    async upload(file) {
      const { size } = statSync(file);
      if (size > MAX_UPLOAD) throw new NothingHappened(`${path.basename(file)} is ${(size / 1e9).toFixed(1)} GB, too large to send from here; hand it over with sl-content handoff`);
      const type = TYPES[path.extname(file).toLowerCase()];
      if (!type) throw new NothingHappened(`${path.basename(file)} is not a picture or an mp4`);
      const mark = `sl-${randomUUID()}`;
      const body = Buffer.concat([
        Buffer.from(`--${mark}\r\nContent-Disposition: form-data; name="file"; filename="post${path.extname(file).toLowerCase()}"\r\nContent-Type: ${type}\r\n\r\n`), readFileSync(file), Buffer.from(`\r\n--${mark}--\r\n`),
      ]);
      const got = await write(() => remote.send('POST', `${BASE}/upload`, body, { headers: { 'content-type': `multipart/form-data; boundary=${mark}` } }));
      if (typeof got.body?.id !== 'string' || typeof got.body?.path !== 'string') throw new Error('the scheduler took the file but did not say where it is');
      return { id: got.body.id, path: got.body.path };
    },
    async schedule(post, media) {
      const { method, url, body } = request(post, media);
      const got = await write(() => remote.send(method, url, body));
      const made = Array.isArray(got.body) ? got.body.find((p) => p?.integration === post.schedulerId) ?? got.body[0] : null;
      if (typeof made?.postId !== 'string') throw new Error('the scheduler answered without a post id; look in its calendar before anything else');
      return { postId: made.postId };
    },
    async remove(postId) {
      try {
        await write(() => remote.send('DELETE', `${BASE}/posts/${encodeURIComponent(postId)}`));
      } catch (err) {
        // the page says 404 always means "already deleted"
        if (!(err instanceof NothingHappened && err.status === 404)) throw err;
      }
      return { removed: true };
    },
    async posts(from, to) {
      const { body } = await remote.get(`${BASE}/posts?startDate=${encodeURIComponent(from)}&endDate=${encodeURIComponent(to)}`);
      if (!Array.isArray(body?.posts)) throw new Error('the scheduler did not send its list of posts');
      return body.posts.map((p) => ({ postId: p.id, state: p.state, url: p.releaseURL || null, error: p.error ?? null }));
    },
    async numbers(postId, days) {
      const { body } = await remote.get(`${BASE}/analytics/post/${encodeURIComponent(postId)}?date=${days}`);
      const entries = Array.isArray(body) ? body : [];
      const numbers = [];
      const unknown = [];
      for (const e of entries) {
        const metric = LABELS[String(e?.label).trim().toLowerCase()];
        const value = valueOf(e);
        if (!metric) unknown.push(String(e?.label));
        else if (value !== null && value >= 0 && !numbers.some((n) => n.metric === metric)) numbers.push({ metric, value });
      }
      return { numbers, unknown };
    },
  };
}
