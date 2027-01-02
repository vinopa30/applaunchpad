// Meta (Facebook and Instagram ads), through the Marketing API's insights.
//   https://developers.facebook.com/docs/marketing-api/insights
//   https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/insights
//   https://developers.facebook.com/docs/graph-api/changelog
// The Keychain entry holds an access token with ads_read for the owner's own ad account. Days are in the ad
// account's time zone; Meta may change a day's numbers for 28 days, so that much is read again.
import { addDays } from '../stats.mjs';
import { appOfCampaign } from './campaigns.mjs';
import { putDay, tally } from './days.mjs';
import { number } from './files.mjs';
import { days, wantedDays } from './state.mjs';

const HOST = 'graph.facebook.com';
const VERSION = 'v27.0'; // introduced 2026-11-04
const SOURCE = 'Meta ads report';
const FIELDS = 'ad_id,ad_name,adset_id,campaign_id,campaign_name,spend,impressions,clicks,inline_link_clicks,actions,account_currency,date_start';
const SPAN = 30;
// the same install is listed under several of these names; the first one there is taken, never their sum
const INSTALLS = ['omni_app_install', 'mobile_app_install', 'app_install'];

const tokenOf = (text) => {
  try {
    return JSON.parse(text).access_token ?? text;
  } catch {
    return text;
  }
};

// Meta documents its token as a query parameter. lib/remote.mjs leaves the query out of every message.
const withToken = (url, token) => {
  const u = new URL(url);
  if (token) u.searchParams.set('access_token', token);
  return u.href;
};

async function pages(api, first, token) {
  const out = [];
  for (let url = first; url; ) {
    const { body } = await api.get(withToken(url, token));
    if (body.error) throw new Error(`Meta answered with an error (${body.error.code ?? 'no code'})`);
    out.push(...(body.data ?? []));
    url = body.paging?.next;
  }
  return out;
}

async function account(ctx, step, api, token, id) {
  const act = id.startsWith('act_') ? id : `act_${id}`;
  const base = `https://${HOST}/${VERSION}/${act}`;
  const stores = new Map((await pages(api, `${base}/adsets?fields=id,promoted_object&limit=200`, token)).map((s) => [s.id, s.promoted_object?.object_store_url]));
  const wanted = wantedDays(step, { ...ctx, back: 365, again: 28 });
  for (let from = wanted[0]; from && from <= wanted.at(-1); from = addDays(from, SPAN)) {
    const to = [addDays(from, SPAN - 1), wanted.at(-1)].sort()[0];
    const byDate = new Map(days(from, to).map((d) => [d, tally(SOURCE, ctx.asOf)]));
    const query = new URLSearchParams({ level: 'ad', time_increment: '1', time_range: JSON.stringify({ since: from, until: to }), fields: FIELDS, limit: '200' });
    for (const r of await pages(api, `${base}/insights?${query}`, token)) {
      const sums = byDate.get(r.date_start);
      if (!sums) continue;
      const key = appOfCampaign(ctx.apps.apps, { id: r.campaign_id, name: r.campaign_name, storeUrl: stores.get(r.adset_id) }, ctx.config.campaigns);
      const dims = { platform: 'meta', account: id, campaign: r.campaign_name, ad: r.ad_name };
      const spend = number(r.spend);
      if (spend !== null) sums.add(key, 'ads.spend', { ...dims, currency: r.account_currency }, spend);
      const installs = INSTALLS.map((t) => r.actions?.find((a) => a.action_type === t)).find(Boolean);
      // no installs named is "not counted", not 0: without tracking code Meta cannot know them
      for (const [metric, text] of [['ads.impressions', r.impressions], ['ads.clicks', r.inline_link_clicks ?? r.clicks], ['ads.buyers', installs?.value]]) {
        if (number(text) !== null) sums.add(key, metric, dims, number(text));
      }
    }
    for (const [date, sums] of byDate) {
      putDay(date, SOURCE, sums.byApp(), { root: ctx.root, dims: { account: id } });
      step.cover(date);
    }
  }
}

export async function collect(ctx, key) {
  const token = key === null ? null : tokenOf(key).trim();
  const api = ctx.open([HOST]);
  for (const [i, id] of ctx.config.accounts.entries()) await ctx.step(`account-${i + 1}`, ctx.config.accounts.length > 1 ? `Account ${i + 1}` : 'Ads', (s) => account(ctx, s, api, token, id));
}
