// Everything the pages say, read from the profile, the store text and store/site/faq.json. A fact that is
// needed and not there is named and the build refused: nothing on the site is invented.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { readListing } from '../listing.mjs';
import { partDir } from '../paths.mjs';
import { loadProfile } from '../profile.mjs';
import { appKey } from '../stats.mjs';
import { palette } from './colour.mjs';

export const STORE_NAMES = Object.freeze({ apple: 'App Store', play: 'Google Play' });
const UNDER_13 = ['5 and under', '6-8', '9-12'];
const EMAIL = /^[^\s@"<>]+@[^\s@"<>]+\.[a-z]{2,}$/i;
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const DOMAIN = new RegExp(`^(?:${LABEL}\\.)+[a-z]{2,63}$`);
const filled = (v) => typeof v === 'string' && v.trim() !== '';

export const isDomain = (name) => typeof name === 'string' && name.length <= 253 && DOMAIN.test(name);

// Where the site lives. Without a domain it is the project's own address at the host.
export function siteHome(profile) {
  const site = profile.site ?? {};
  const problems = [];
  const home = site.home ?? 'own-domain';
  if (!['own-domain', 'studio'].includes(home)) problems.push(`site.home must be own-domain or studio, not "${home}"`);
  if (site.domain !== undefined && !isDomain(site.domain)) problems.push(`site.domain is not a domain name in small letters: "${site.domain}"`);
  if (home === 'studio' && !site.domain) problems.push('site.home is "studio", and site.domain does not say which of the studio\'s addresses this app gets');
  let project = site.project;
  try {
    project ??= appKey(profile.name);
  } catch {
    problems.push('site.project is missing, and no project name can be made from the app\'s name');
  }
  if (project !== undefined && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(project)) problems.push(`site.project must be small letters, digits and dashes: "${project}"`);
  if (problems.length > 0) throw new Error(problems.join('; '));
  const host = site.domain ?? `${project}.vercel.app`;
  return { home, project, host, base: `https://${host}`, domain: site.domain ?? null };
}

// Store links live in the profile's links beside the others, once the app is on sale there.
function storeLinks(profile, say) {
  const given = { apple: profile.links.apple ?? null, play: profile.links.play ?? null };
  const out = {};
  for (const store of Object.keys(STORE_NAMES)) {
    if (profile.devices[store].length === 0) continue;
    let url = null;
    if (given[store] !== null) {
      const right = URL.canParse(given[store]) ? new URL(given[store]) : null;
      if (store === 'apple') {
        const id = right?.protocol === 'https:' && right.hostname === 'apps.apple.com' ? /\/id(\d+)$/.exec(right.pathname)?.[1] : null;
        if (!id) say('links.apple is not an App Store page (https://apps.apple.com/.../id<number>)');
        else if (profile.ids.ascAppId && profile.ids.ascAppId !== id) say(`links.apple is the page of app ${id}, and the profile's app is ${profile.ids.ascAppId}`);
        else url = right;
      } else if (right?.protocol !== 'https:' || right.hostname !== 'play.google.com' || right.pathname !== '/store/apps/details') {
        say('links.play is not a Google Play page (https://play.google.com/store/apps/details?id=...)');
      } else if (right.searchParams.get('id') !== profile.ids.packageName) {
        say(`links.play is the page of "${right.searchParams.get('id')}", and the profile's app is ${profile.ids.packageName}`);
      } else url = right;
    }
    out[store] = { name: STORE_NAMES[store], url: url?.href ?? null };
  }
  return out;
}

// The same page with the tags by which a store counts who came from the site.
// Apple: https://developer.apple.com/help/app-store-connect-analytics/acquisition/campaign-links/
//   it counts a campaign only together with the account's provider token, which Apple shows with the first
//   campaign link made in App Store Connect.
// Google: https://support.google.com/googleplay/android-developer/answer/6263332 (UTM source, UTM campaign)
// UNCONFIRMED: that page does not show a whole link, so both known spellings are sent: the parameters by
//   themselves, and inside "referrer", which the app itself can read.
export function taggedLink(store, url, { place, providerToken } = {}) {
  const tagged = new URL(url);
  const set = (k, v) => tagged.searchParams.set(k, v);
  if (store === 'apple') {
    if (!providerToken) return tagged.href;
    set('pt', providerToken);
    set('ct', `site-${place}`);
    set('mt', '8');
  } else {
    set('utm_source', 'site');
    set('utm_campaign', `site-${place}`);
    set('referrer', `utm_source=site&utm_campaign=site-${place}`);
  }
  return tagged.href;
}

// Paragraphs and lists out of plain store text.
export function blocks(text) {
  const out = [];
  for (const line of text.split(/\r?\n/).map((l) => l.trim())) {
    const item = /^(?:[-*\u2022\u25CF\u25AA\u2013\u2605\u2714\u2713]\s*)(.+)$/u.exec(line)?.[1];
    if (line === '') out.push(null);
    else if (item) {
      if (out.at(-1)?.list) out.at(-1).list.push(item);
      else out.push({ list: [item] });
    } else if (out.at(-1)?.text) out.at(-1).text += ` ${line}`;
    else out.push({ text: line });
  }
  return out.filter(Boolean);
}

export const faqFile = (appDir) => path.join(partDir(appDir, 'site'), 'faq.json');

export function readFaq(appDir) {
  let value;
  try {
    value = JSON.parse(readFileSync(faqFile(appDir), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new Error(`cannot read store/site/faq.json: ${err.message}`);
  }
  const good = Array.isArray(value) && value.every((f) => filled(f?.id) && filled(f?.question) && filled(f?.answer));
  if (!good) throw new Error('store/site/faq.json must be a list of {id, question, answer, addedOn}');
  return value.map(({ id, question, answer }) => ({ id, question, answer }));
}

export const contactOf = (profile) => profile.site?.contact ?? profile.care?.supportAddress ?? profile.contactEmail ?? null;

function audienceOf({ audience, devices }, say) {
  const needed = [devices.apple.length > 0 && audience.appleKids === null, devices.play.length > 0 && audience.playTargetAges === null];
  if (!audience.decidedOn || needed.some(Boolean)) {
    say('the audience is not decided, so the privacy page cannot say whether the app is for children (sl-profile decide audience)');
    return null;
  }
  return { children: audience.appleKids === true || (audience.playTargetAges ?? []).some((band) => UNDER_13.includes(band)) };
}

// Each thing the app collects, with the owner's own sentence on why and who gets it.
function collected({ collects, site }, say) {
  return collects.map((what) => {
    const use = site?.dataUse?.[what];
    if (!filled(use)) say(`the app collects "${what}", and site.dataUse does not say why, and who receives it`);
    return { what, use: use ?? '' };
  });
}

function priceText({ price }) {
  if (!price.decidedOn || price.amount === null) return null;
  const sells = price.products.length > 0 ? ', with in-app purchases' : '';
  if (price.amount === 0) return `Free${sells}`;
  const digits = new Intl.NumberFormat('en-US', { style: 'currency', currency: price.currency, currencyDisplay: 'code' });
  return `${digits.format(price.amount).replace(/\u00a0/g, ' ')}${sells}`;
}

export function siteFacts(appDir) {
  const profile = loadProfile(appDir);
  const missing = [];
  const say = (text) => missing.push(text);
  const listing = readListing(appDir);
  const site = profile.site ?? {};

  const contact = contactOf(profile);
  if (contact === null) say('there is no public contact address (site.contact)');
  else if (!EMAIL.test(contact)) say(`site.contact is not an email address: "${contact}"`);
  const description = listing.apple.description ?? listing.play.fullDescription;
  if (!filled(description)) say('there is no store description yet (sl-copy)');
  const summary = listing.play.shortDescription ?? profile.description;
  if (!filled(summary)) say('there is no short description, neither in the Play text nor in the profile');
  const tagline = site.tagline ?? listing.apple.subtitle ?? summary;
  const audience = audienceOf(profile, say);
  const collects = collected(profile, say);
  const stores = storeLinks(profile, say);
  if (audience?.children && collects.length > 0 && !filled(site.childrenText)) {
    say('the app is for children under 13 and collects data: site.childrenText must hold the owner\'s own wording on that (ask a lawyer)');
  }
  let home;
  try {
    home = siteHome(profile);
  } catch (err) {
    say(err.message);
  }
  if (missing.length > 0) throw new Error(`the site cannot be built until the owner has settled this:\n- ${missing.join('\n- ')}`);

  return {
    ...home,
    name: profile.name,
    genre: profile.genre ?? null,
    lang: profile.locales[0] ?? 'en',
    languages: profile.locales,
    contact, summary, tagline, collects, stores,
    about: blocks(description),
    audience: { ...audience, text: site.childrenText ?? null },
    price: priceText(profile),
    faq: readFaq(appDir),
    providerToken: site.appleProviderToken ?? null,
    devices: profile.devices,
    orientation: profile.orientation,
    colours: palette(profile.brand.colours),
  };
}
