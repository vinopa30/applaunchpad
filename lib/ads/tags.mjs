// The campaign tag of each ad, and the store link that carries it. The stores count buyers per tag, so the
// app itself needs no tracking code. One tag per round, platform, country, store and idea.
//
// Apple: https://developer.apple.com/help/app-store-connect-analytics/acquisition/campaign-links/
//   https://apps.apple.com/app/apple-store/id<id>?pt=<provider token>&ct=<tag>&mt=8 ; ct up to 30 characters.
//   A tag shows after 24 hours and from 5 first-time downloads; each number on it also needs 5.
// Play: https://developer.android.com/games/playgames/user-acquisition
//   &referrer=<url-encoded utm string>, 512 characters or less. Play Console shows utm_source and utm_campaign
//   only (https://support.google.com/googleplay/android-developer/answer/9859173), so the idea is in the campaign.
import { parseMarket } from './facts.mjs';

export const APPLE_TAG_MAX = 30;
export const REFERRER_MAX = 512;
export const IDEA_ID = /^[a-z][a-z0-9]{0,9}$/; // ten, so that the longest tag still fits Apple's 30

export function tagFor(roundId, market, idea, platforms) {
  const { platform, country, store } = parseMarket(market);
  if (!IDEA_ID.test(idea)) throw new Error(`an idea id is up to 10 small letters and digits: "${idea}"`);
  const round = roundId.replace(/^\d\d(\d\d)-(\d\d)-(\d\d)-/, '$1$2$3');
  const tag = `${round}-${platforms[platform].code}-${country.toLowerCase()}${store === 'apple' ? 'i' : 'a'}-${idea}`;
  if (tag.length > APPLE_TAG_MAX) throw new Error(`the tag "${tag}" is longer than Apple's ${APPLE_TAG_MAX} characters`);
  return tag;
}

// {url} or {url: null, why}
export function storeLink(profile, market, tag, platforms) {
  const { platform, store } = parseMarket(market);
  const { name, link } = platforms[platform];
  if (!link) return { url: null, why: `${name} sends people to the store itself and counts its own buyers; it takes no link of ours` };
  if (store === 'play') {
    const referrer = encodeURIComponent(`utm_source=${platform}&utm_medium=paid&utm_campaign=${tag}`);
    if (referrer.length > REFERRER_MAX) throw new Error(`the Play referrer is longer than ${REFERRER_MAX} characters`);
    return { url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(profile.ids.packageName)}&referrer=${referrer}` };
  }
  const { ascAppId } = profile.ids;
  const token = profile.ads?.appleProviderToken;
  const absent = [!/^\d+$/.test(ascAppId ?? '') && 'the app\'s Apple ID', !/^\d+$/.test(token ?? '') && 'the provider token'].filter(Boolean);
  if (absent.length > 0) return { url: null, missing: true, why: `${absent.join(' and ')} not recorded (sl-ads apple-link)` };
  return { url: `https://apps.apple.com/app/apple-store/id${ascAppId}?pt=${token}&ct=${encodeURIComponent(tag)}&mt=8` };
}
