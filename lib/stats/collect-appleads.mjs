// Apple Ads, through the Apple Ads Platform API (the older Campaign Management API ends on 2027-01-26).
//   https://developer.apple.com/documentation/apple-ads-platform-api/reports
//   https://developer.apple.com/documentation/apple-ads-platform-api/appsreportingrequest
//   https://developer.apple.com/documentation/apple-ads-platform-api/implementing-oauth-for-the-apple-ads-platform-api
// The Keychain entry holds {"client_id", "team_id", "key_id", "private_key"}. Days are in the ad account's
// time zone. Every campaign names its app. Buyers are first-time downloads, not re-downloads.
import { createPrivateKey, sign } from 'node:crypto';
import { addDays } from '../stats.mjs';
import { appOfCampaign } from './campaigns.mjs';
import { putDay, tally } from './days.mjs';
import { number } from './files.mjs';
import { days, wantedDays } from './state.mjs';

const HOST = 'api.ads.apple.com';
const TOKEN_URL = 'https://appleid.apple.com/auth/oauth2/token';
const SOURCE = 'Apple Ads report';
const SPAN = 90; // the most days one daily report may have
const PAGE = 1000;

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');

// Trades the key for a token of one hour. Signing in changes nothing in the account.
export async function appleAdsToken(text, { fetchImpl = fetch, now = Date.now() } = {}) {
  let key;
  try {
    key = JSON.parse(text);
  } catch {
    throw new Error('the Apple Ads key is not JSON');
  }
  for (const f of ['client_id', 'team_id', 'key_id', 'private_key']) if (typeof key?.[f] !== 'string' || key[f] === '') throw new Error(`the Apple Ads key has no "${f}"`);
  const iat = Math.floor(now / 1000);
  const body = `${b64({ alg: 'ES256', kid: key.key_id })}.${b64({ iss: key.team_id, sub: key.client_id, aud: 'https://appleid.apple.com', iat, exp: iat + 3600 })}`;
  let secret;
  try {
    secret = `${body}.${sign('sha256', Buffer.from(body), { key: createPrivateKey(key.private_key), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  } catch {
    throw new Error('the Apple Ads key cannot sign');
  }
  let res;
  try {
    res = await fetchImpl(TOKEN_URL, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: key.client_id, client_secret: secret, scope: 'searchadsorg' }),
    });
  } catch (err) {
    throw new Error(`Apple Ads sign-in failed (${err.cause?.code ?? err.name})`);
  }
  const answer = await res.json().catch(() => ({}));
  if (!res.ok || typeof answer.access_token !== 'string') throw new Error(`Apple Ads sign-in answered ${res.status}`);
  return answer.access_token;
}

async function account(ctx, step, api, id) {
  const wanted = wantedDays(step, { ...ctx, back: 365, again: 30 });
  for (let from = wanted[0]; from && from <= wanted.at(-1); from = addDays(from, SPAN)) {
    const to = [addDays(from, SPAN - 1), wanted.at(-1)].sort()[0];
    const byDate = new Map(days(from, to).map((d) => [d, tally(SOURCE, ctx.asOf)]));
    for (let offset = 0, all = Infinity; offset < all; offset += PAGE) {
      const { body } = await api.query(`https://${HOST}/v1/reports/apps/campaigns/query`, {
        timeRange: { start: from, end: to, timeZone: 'ORTZ', granularity: 'DAILY' }, pagination: { offset, pageSize: PAGE },
      }, { headers: { 'x-ap-context': `adAccountId=${id}` } });
      if (body.error) throw new Error(`Apple Ads answered with an error (${body.error.code ?? 'no code'})`);
      const rows = body.result?.rows ?? [];
      all = body.pagination?.totalCount ?? (rows.length === PAGE ? Infinity : 0);
      for (const { metadata: m, granularMetrics = [] } of rows) {
        const key = appOfCampaign(ctx.apps.apps, { id: String(m.id), name: m.name, appleId: m.promotedObjectId }, ctx.config.campaigns);
        const dims = { platform: 'appleads', account: id, campaign: m.name };
        for (const g of granularMetrics) {
          const sums = byDate.get(g.date);
          if (!sums) continue;
          const spend = number(g.localSpend?.amount);
          if (spend !== null) sums.add(key, 'ads.spend', { ...dims, currency: g.localSpend.currency }, spend);
          for (const [metric, value] of [['ads.impressions', g.impressions], ['ads.clicks', g.taps], ['ads.buyers', g.totalNewDownloads]]) if (Number.isFinite(value)) sums.add(key, metric, dims, value);
        }
      }
      if (rows.length === 0) {
        if (Number.isFinite(all) && offset < all) throw new Error('Apple Ads gave fewer campaigns than it counted');
        break;
      }
    }
    for (const [date, sums] of byDate) {
      putDay(date, SOURCE, sums.byApp(), { root: ctx.root, dims: { account: id } });
      step.cover(date);
    }
  }
}

export async function collect(ctx, key) {
  let made = null;
  const api = ctx.open([HOST], async () => {
    if (key === null) return {};
    if (!made || Date.now() - made.at > 1_800_000) made = { at: Date.now(), token: await appleAdsToken(key) };
    return { authorization: `Bearer ${made.token}` };
  });
  for (const [i, id] of ctx.config.accounts.entries()) await ctx.step(`account-${i + 1}`, ctx.config.accounts.length > 1 ? `Account ${i + 1}` : 'Ads', (s) => account(ctx, s, api, id));
}
