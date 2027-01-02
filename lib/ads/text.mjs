// What an ad may say. Every text of an ad, its captions and its search words go through here; the
// reviewer brief (briefs/ads/ADULT-REVIEWER.md) covers what a word list cannot see.
import { captionProblems } from '../shotlist.mjs';
import { checkField } from '../validate-text.mjs';
import { COUNTRIES, parseMarket } from './facts.mjs';
import { toCents } from './money.mjs';

const whole = (source, flags = 'iu') => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(?:${source})(?![\\p{L}\\p{M}\\p{N}_])`, flags);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const graphemes = (text) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].length;

// [pattern, why it is refused]
const CLAIMS = [
  [/[★⭐]|\b(?:[1-5]|one|two|three|four|five)[- ]?stars?\b|\b\d(?:[.,]\d)?\s*\/\s*5\b|\brat(?:ed|ings?)\b|\breviews?\b|\breviewers?\b|\btestimonials?\b/i, 'speaks of ratings or reviews, and this part has no checked source for any'],
  [/#\s*1\b|\bno\.?\s*1\b|\bnumber one\b|\bbest\b|\btop[- ]?(?:rated|ranked|\d+)\b|\baward|\bmost (?:popular|loved|downloaded)\b|\bbest-?sell|\b(?:loved|played|trusted|enjoyed) by\b|\b(?:thousands|millions?|\d[\d,.]*\s*[km]?\+?) (?:of )?(?:players|people|downloads|fans|parents)\b/i, 'makes a claim about rank or popularity that nothing here proves'],
  [/\bsound(?:s|track|scapes?)?\b|\bmusic\b|\baudio\b|\basmr\b|\bvoice(?:d|s|over)?\b|\bvolume\b|\blisten\b|\bheadphones?\b/i, 'speaks of the sound, which many people see the ad without'],
  [/(?<!-)\bfree\b(?!\s+(?:of|from)\b)|\bno cost\b/i, 'says "free"'],
  [/\bsale\b|\bdiscount|\b\d+\s*% off\b|\bhalf price\b|\blimited[- ]time\b|\blast chance\b|(?<!\b(?:no|without|never) )\bhurry\b|\bonly today\b/i, 'speaks of an offer or of hurry'],
];
// The price an ad may show is the one the owner decided, in the country whose money it is in.

function priceProblem(text, profile, country) {
  const { amount, currency, decidedOn } = profile.price;
  if (!decidedOn || amount === null) return 'names a price, and the owner has not decided one';
  if (COUNTRIES[country]?.currency !== currency) return `names a price in a country where the decided ${currency} price is not what people pay`;
  // only the numbers beside the money sign: "3 ponds for $2.99" is fine
  const sign = '(?:\\p{Sc}|[A-Z]{3})';
  const said = [...text.matchAll(new RegExp(`${sign}\\s*(\\d+(?:[.,]\\d+)?)|(\\d+(?:[.,]\\d+)?)\\s*${sign}`, 'gu'))].map((m) => (m[1] ?? m[2]).replace(',', '.'));
  return said.length > 0 && said.every((n) => toCents(Number(n), currency) === toCents(amount, currency))
    ? null : `names a price other than the decided ${amount} ${currency}`;
}

// Names of other products: what the research found, besides the profile's own banned words. A name of one
// word may be an ordinary word, so it counts only when written as a name.
function otherNames(text, names) {
  return names.filter((name) => {
    const clean = name.trim();
    if (clean.length < 3) return false;
    return whole(clean.split(/\s+/).map(escape).join('\\s+'), /\s/.test(clean) ? 'iu' : 'u').test(text);
  });
}

// Problems of any public words of an ad. country: where the ad runs, or null when it runs in several.
export function wordProblems(text, { profile, names = [], country = null }) {
  const out = [];
  // the store text check knows the banned words and the "for kids" wording; an ad never uses the latter,
  // whatever the audience decision says
  const asStore = checkField('play', 'fullDescription', text, { ...profile, audience: { decidedOn: null } });
  out.push(...asStore.problems.map((p) => p.replace(', and the audience decision does not allow "for kids" wording', '; an ad is made for adults')));
  for (const name of otherNames(text, names)) out.push(`names another product ("${name}")`);
  for (const [pattern, why] of CLAIMS) {
    if (pattern.test(text) && !(why === 'says "free"' && profile.price.amount === 0 && profile.price.decidedOn)) out.push(why);
  }
  const dated = captionProblems(text);
  if (dated.some((p) => p.includes('states a price'))) {
    const why = country === null ? 'names a price in a picture that is used in several places' : priceProblem(text, profile, country);
    if (why) out.push(why);
  }
  if (dated.some((p) => p.includes('states a date'))) out.push('names a date or a day');
  if (/\p{Extended_Pictographic}/u.test(text.replace(/[©®™]/gu, ''))) out.push('has an emoji');
  if (/([!?.,;:*~_-])\s*\1/.test(text.replace(/\.\.\.|…/g, ''))) out.push('repeats a punctuation mark');
  const own = `${profile.name} ${profile.storeNames.apple} ${profile.storeNames.play}`;
  const loud = (text.match(/(?<!\p{L})\p{Lu}{4,}(?!\p{L})/gu) ?? []).filter((w) => !own.includes(w));
  if (loud.length > 0) out.push(`shouts in capitals ("${loud[0]}")`);
  return out;
}

const DEVICE = {
  apple: { phone: /\biPhones?\b/, tablet: /\biPads?\b/ },
  play: { phone: /\b(?:Android )?phones?\b/i, tablet: /\b(?:Android )?tablets?\b/i },
};
export const DEVICE_WORDS = { apple: { phone: 'iPhone', tablet: 'iPad' }, play: { phone: 'phone', tablet: 'tablet' } };

// One variant as a whole has to say what the app is for, the main target first.
function deviceProblems(all, profile, store) {
  const main = profile.devices.mainTarget;
  const has = profile.devices[store];
  const words = DEVICE_WORDS[store];
  const other = main === 'phone' ? 'tablet' : 'phone';
  const at = (device) => all.search(DEVICE[store][device]);
  const out = [];
  const lead = has.includes(main) ? main : other;
  if (at(lead) === -1) out.push(`does not say which device the app is for ("${words[lead]}")`);
  for (const device of ['phone', 'tablet']) {
    if (!has.includes(device) && at(device) !== -1) out.push(`names the ${words[device]}, which the app is not for in this store`);
  }
  const foreign = (store === 'apple' ? /\bAndroid\b|\bGoogle Play\b/i : /\bi(?:Phone|Pad|OS)s?\b|\bApp Store\b/i).exec(all);
  if (foreign) out.push(`names "${foreign[0]}" in an ad for the other store`);
  if (lead === main && at(other) !== -1 && at(main) > at(other)) out.push(`names the ${words[other]} before the ${words[main]}, which is the main target`);
  return out;
}

// One text variant for one market: {problems, notes}.
export function checkVariant(variant, { market, platform, profile, names }) {
  const { country, store } = parseMarket(market);
  const { fields, refused } = platform.facts.text.value;
  const problems = [];
  const notes = [];
  for (const key of Object.keys(variant)) if (!fields.some((f) => f.name === key)) problems.push(`has "${key}", which ${platform.name} does not take (${fields.map((f) => f.name).join(', ')})`);
  for (const { name, label, max, advised } of fields) {
    const text = variant[name];
    if (typeof text !== 'string' || text.trim() === '') { problems.push(`has no ${label}`); continue; }
    if (text !== text.trim() || /[\r\n\t]/.test(text)) problems.push(`${label} has a space at an end, or a line break`);
    const length = graphemes(text);
    const limit = max ?? advised;
    if (length > limit) problems.push(`${label} is ${length} characters; ${max === null ? 'the platform advises at most' : 'the limit is'} ${limit}`);
    else if (advised !== null && length > advised) notes.push(`${label} is ${length} characters; ${advised} is advised`);
    for (const mark of refused) if (text.includes(mark)) problems.push(`${label} has "${mark}", which ${platform.name} does not take`);
    if (/https?:|www\./i.test(text)) problems.push(`${label} has a link in it`);
    if (platform.code === 'goog' && name === 'headline' && text.includes('!')) problems.push(`${label} has an exclamation mark`);
    problems.push(...wordProblems(text, { profile, names, country }).map((p) => `${label} ${p}`));
  }
  const said = fields.map((f) => variant[f.name]).filter((t) => typeof t === 'string').join(' \n ');
  problems.push(...deviceProblems(said, profile, store));
  return { problems: [...new Set(problems)], notes };
}
