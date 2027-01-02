// What each ad platform takes and allows. The values live in platforms.json, each with the official page it
// was read on and the day. A round that re-reads a page records what it found in the app's own
// store/ads/platform-facts.json, which wins over an older value here.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { partDir } from '../paths.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { isDate } from '../schema.mjs';

const BASE = JSON.parse(readFileSync(new URL('platforms.json', import.meta.url), 'utf8')).platforms;
export const COUNTRIES = Object.freeze(JSON.parse(readFileSync(new URL('countries.json', import.meta.url), 'utf8')).countries);
export const PLATFORMS = Object.freeze(Object.keys(BASE)); // in the order they are worth testing
export const STALE_DAYS = 60;

export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
export const localDate = () => new Date().toLocaleDateString('en-CA');

const fileOf = (appDir) => path.join(partDir(appDir, 'ads'), 'platform-facts.json');

export function readJson(file, missing) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT' && missing !== undefined) return missing;
    throw new Error(err.code === 'ENOENT' ? `there is no ${file}` : `cannot read ${file}: ${err.message}`);
  }
}

// {<platform>: {name, code, creative, link, shapes, stills, hosts, facts: {<name>: {value, source, checkedOn, confirmed, note?}}}}
export function loadPlatforms(appDir) {
  const all = structuredClone(BASE);
  for (const { platform, fact, ...found } of readJson(fileOf(appDir), [])) {
    const old = all[platform]?.facts[fact];
    if (old && found.checkedOn >= old.checkedOn) all[platform].facts[fact] = found;
  }
  return all;
}

export function staleFacts(platforms, names, today = localDate()) {
  return names.flatMap((id) => Object.entries(platforms[id].facts)
    .filter(([, f]) => daysBetween(f.checkedOn, today) > STALE_DAYS)
    .map(([fact, f]) => ({ platform: id, fact, value: f.value, source: f.source, checkedOn: f.checkedOn })));
}

// Nothing is made or planned on rules nobody has read for 60 days: ad platforms change them without notice.
export function assertFresh(platforms, names, today = localDate()) {
  const old = staleFacts(platforms, names, today);
  if (old.length === 0) return;
  throw new Error(`${old.length} platform facts are older than ${STALE_DAYS} days and must be read again first `
    + `(sl-ads facts lists them; record them with sl-ads facts --from): ${old.slice(0, 6).map((f) => `${f.platform} ${f.fact}`).join(', ')}${old.length > 6 ? ', ...' : ''}`);
}

// The same kind of value with the same field names, so that a badly typed re-read cannot loosen a check.
function sameShape(a, b) {
  if (a === null) return b === null || (typeof b === 'number' && b >= 0); // a limit not found yet
  if (b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b) || typeof a !== typeof b) return false;
  if (Array.isArray(a)) return a.length === 0 || b.every((one) => sameShape(a[0], one));
  if (typeof a === 'number') return Number.isFinite(b) && b >= 0;
  if (typeof a !== 'object') return true;
  return Object.keys(a).every((k) => Object.hasOwn(b, k) && sameShape(a[k], b[k]));
}

// list: [{platform, fact, value, source, checkedOn, confirmed, note?}], as read from the platforms' own pages.
export function recordFacts(appDir, list, { today = localDate() } = {}) {
  if (!Array.isArray(list) || list.length === 0) throw new Error('give a list of facts: [{platform, fact, value, source, checkedOn, confirmed}]');
  const problems = [];
  const clean = list.map((one, i) => {
    const { platform, fact, value, source, checkedOn, confirmed, note } = one ?? {};
    const say = (text) => problems.push(`fact ${i + 1} (${platform} ${fact}): ${text}`);
    const base = Object.hasOwn(BASE, platform ?? '') ? BASE[platform] : null;
    if (!base) say(`unknown platform (use ${PLATFORMS.join(', ')})`);
    else if (!Object.hasOwn(base.facts, fact ?? '')) say(`unknown fact (use ${Object.keys(base.facts).join(', ')})`);
    else if (value === undefined || !sameShape(base.facts[fact].value, value)) say(`the value must look like ${JSON.stringify(base.facts[fact].value)}`);
    else if (fact === 'safe' && !Object.values(value).every((z) => ['top', 'bottom', 'left', 'right'].every((k) => z?.[k] >= 0 && z[k] < 0.5))) say('each shape needs top, bottom, left and right as fractions');
    if (!isDate(String(checkedOn)) || checkedOn > today) say('checkedOn must be the day it was read, not in the future');
    if (typeof confirmed !== 'boolean') say('confirmed must be true or false');
    let host = '';
    try {
      const url = new URL(source);
      if (url.protocol === 'https:') host = url.hostname;
    } catch { /* said below */ }
    if (base && !base.hosts.some((h) => host === h || host.endsWith(`.${h}`))) say(`the source must be a page of the platform itself (${base.hosts.join(', ')})`);
    return { platform, fact, value, source, checkedOn, confirmed, ...(note ? { note } : {}) };
  });
  if (problems.length > 0) throw new Error(`nothing was recorded:\n- ${problems.join('\n- ')}`);
  const kept = readJson(fileOf(appDir), []).filter((o) => !clean.some((n) => n.platform === o.platform && n.fact === o.fact));
  writeJsonAtomic(fileOf(appDir), [...kept, ...clean]);
  return { recorded: clean.length };
}

// A market is one platform, one country and one store: "meta/US/apple". One campaign runs in one of them.
export function parseMarket(text) {
  const [platform, country, store, ...rest] = String(text).split('/');
  if (rest.length > 0 || !PLATFORMS.includes(platform) || !/^[A-Z]{2}$/.test(country ?? '') || !['apple', 'play'].includes(store)) {
    throw new Error(`not a market: "${text}" (write platform/COUNTRY/store, such as meta/US/apple; platforms: ${PLATFORMS.join(', ')})`);
  }
  if (country === 'UK') throw new Error(`not a market: "${text}" (the code of the United Kingdom is GB)`);
  if (platform === 'apple-ads' && store !== 'apple') throw new Error(`not a market: "${text}" (Apple Ads runs only in the App Store)`);
  return { id: `${platform}/${country}/${store}`, platform, country, store };
}
export const slug = (market) => market.replaceAll('/', '-').toLowerCase();
