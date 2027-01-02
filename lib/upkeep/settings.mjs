// The profile's "upkeep" block: what the owner said about dates, key stores, costs and programmes.
// The schema leaves this block open, so it is checked here. Every write carries the day the owner said it.
import { loadProfile, saveProfile } from '../profile.mjs';
import { isDate } from '../schema.mjs';
import { appKey } from '../stats.mjs';

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isMonth = (v) => typeof v === 'string' && isDate(`${v}-01`);

const CHECKS = {
  dates(d) {
    if (!isText(d.what)) return 'needs "what"';
    if (!['none', 'done'].includes(d.state) && !(typeof d.on === 'string' && isDate(d.on))) return 'needs a real date in "on", written YYYY-MM-DD';
    return null;
  },
  keystores(k) {
    for (const f of ['what', 'file', 'backup', 'keychain']) if (!isText(k[f])) return `needs "${f}"`;
    if (k.alias !== undefined && !isText(k.alias)) return 'has an empty "alias"';
    return null;
  },
  fixedCosts(c) {
    if (!isText(c.what)) return 'needs "what"';
    if (!Number.isSafeInteger(c.cents) || c.cents < 0) return 'needs "cents" as a whole number (no decimals)';
    if (!/^[A-Z]{3}$/.test(c.currency ?? '')) return 'needs "currency" (like USD)';
    if (!['month', 'year'].includes(c.per)) return 'needs "per": month or year';
    for (const f of ['from', 'to']) if (c[f] !== undefined && !isMonth(c[f])) return `has a "${f}" that is not YYYY-MM`;
    if (c.split !== undefined) {
      const parts = isObject(c.split) ? Object.entries(c.split) : [];
      if (parts.length === 0 || !parts.every(([key, n]) => /^[a-z0-9-]+$/.test(key) && Number.isSafeInteger(n) && n > 0 && n <= 1000)) {
        return 'needs "split" as {"<app key>": parts}, with whole parts from 1 to 1000';
      }
    }
    return null;
  },
  domains: (d) => (isText(d) && /^[^\s/:@]+\.[^\s/:@]+$/.test(d) ? null : 'is not a domain name'),
};

function checkList(name, list) {
  if (!Array.isArray(list)) throw new Error(`upkeep.${name} must be a list`);
  const seen = new Set();
  list.forEach((item, i) => {
    const wrong = name === 'domains' ? CHECKS.domains(item) : isObject(item) ? CHECKS[name](item) : 'is not an object';
    if (wrong) throw new Error(`upkeep.${name}[${i}] ${wrong}`);
    const id = appKey(item.what ?? item);
    if (seen.has(id)) throw new Error(`upkeep.${name} has "${item.what ?? item}" twice`);
    seen.add(id);
  });
  return list;
}

// undefined where the owner has not said anything: an empty list means "there are none".
export function settingsOf(profile) {
  const block = profile.upkeep ?? {};
  if (!isObject(block)) throw new Error('the profile\'s upkeep block must be an object');
  const out = { ...block };
  for (const name of Object.keys(CHECKS)) if (block[name] !== undefined) checkList(name, block[name]);
  return out;
}

function dayOf(on) {
  if (typeof on !== 'string' || !isDate(on)) throw new Error('say which day the owner said it: --on YYYY-MM-DD');
  return on;
}

function change(appDir, edit) {
  const profile = loadProfile(appDir);
  profile.upkeep = { ...settingsOf(profile) };
  edit(profile.upkeep);
  settingsOf(profile);
  saveProfile(appDir, profile);
  return profile.upkeep;
}

// value: a date; "none" (it has no end date, or is not needed any more); "done" (a store deadline is met).
// The same "what" again replaces the date: that is how a renewal is recorded.
export function recordDate(appDir, { what, value, breaks, usually = '', source, on }) {
  const saidOn = dayOf(on);
  const id = appKey(what);
  let entry;
  change(appDir, (u) => {
    const dates = [...(u.dates ?? [])];
    const at = dates.findIndex((d) => appKey(d.what) === id);
    const old = at === -1 ? {} : dates[at];
    entry = {
      what: old.what ?? what,
      on: ['none', 'done'].includes(value) ? null : value,
      ...(['none', 'done'].includes(value) ? { state: value } : {}),
      breaks: breaks ?? (old.breaks || usually),
      source: source ?? old.source ?? 'the owner',
      saidOn,
    };
    if (at === -1) dates.push(entry);
    else dates[at] = entry;
    u.dates = dates;
  });
  return entry;
}

const YES_NO = { yes: true, no: false };
function yesNo(text) {
  if (!Object.hasOwn(YES_NO, text)) throw new Error(`say yes or no, not "${text}"`);
  return YES_NO[text];
}

export function recordEnrolled(appDir, { store, answer, on }) {
  if (!['apple', 'play'].includes(store)) throw new Error(`unknown store "${store}" (use apple or play)`);
  const value = { enrolled: yesNo(answer), on: dayOf(on) };
  change(appDir, (u) => { u.feeProgrammes = { ...u.feeProgrammes, [store]: value }; });
  return { store, ...value };
}

export function recordPlaySigning(appDir, { answer, on }) {
  const value = { held: yesNo(answer), on: dayOf(on) };
  change(appDir, (u) => { u.playSigning = value; });
  return value;
}

// Replaces whole lists, so what the owner dropped is gone too.
export function recordLists(appDir, { lists, on }) {
  const names = ['keystores', 'fixedCosts', 'domains'];
  const given = isObject(lists) ? Object.keys(lists) : [];
  const unknown = given.find((n) => !names.includes(n));
  if (given.length === 0 || unknown !== undefined) throw new Error(`the file must be {${names.map((n) => `"${n}": [...]`).join(', ')}}, any of them${unknown ? `; "${unknown}" is not one` : ''}`);
  dayOf(on);
  const upkeep = change(appDir, (u) => {
    for (const name of given) u[name] = lists[name];
    u.listedOn = { ...u.listedOn, ...Object.fromEntries(given.map((n) => [n, on])) };
  });
  return Object.fromEntries(given.map((n) => [n, upkeep[n]]));
}
