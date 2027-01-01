// Checks store text against the limits in specs.json and the profile's own rules. The session writes
// the text; this only judges it.
//
// "characters" are counted as a person counts them (grapheme clusters), "bytes" as UTF-8. Neither
// store's page says how it counts an emoji or a combined accent, so a field full of them that is at
// its limit here could still be refused by the store.
//
// No price or date rule: design 6.10 gives none for store text.
import { checkNames, FIELDS } from './listing.mjs';
import { limit } from './specs.mjs';

const REQUIRED = {
  apple: ['name', 'subtitle', 'keywords', 'description'],
  play: ['title', 'shortDescription', 'fullDescription'],
};
// the field that has to be the store name in the profile
const NAME_FIELD = { apple: 'name', play: 'title' };
// only the store's reviewer reads these, so the rules about public wording do not apply
const PRIVATE = ['reviewNotes'];

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
const count = (text, unit) => (unit === 'bytes' ? Buffer.byteLength(text, 'utf8') : [...segmenter.segment(text)].length);

// One spelling for accents, apostrophes and hyphens, so the word lists below cannot be slipped past.
const plain = (text) => text.normalize('NFC').replace(/[\u2018\u2019]/g, "'").replace(/[\u2010\u2011]/g, '-');

// whole words only: nothing that is part of a word may touch either end
const wholeWords = (source) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(?:${source})(?![\\p{L}\\p{M}\\p{N}_])`, 'iu');

const CHILD = '(?:kids?|child(?:ren)?|toddlers?|pre-?schoolers?)';
const KIDS_WORDING = [
  // "for kids", "for the kids", "for your little child"
  `for\\s+(?:(?:the|your|our|a|little|young|small)\\s+){0,2}${CHILD}`,
  `(?:kids?|child|toddler)[-\\s]?(?:friendly|safe)`,
  `safe\\s+for\\s+${CHILD}`,
  `(?:kids?'?|children(?:'s)?|child's)\\s+(?:games?|apps?)`,
  'toddlers?',
  'pre-?school(?:ers?)?',
  'kindergart(?:en|ner)(?:ers?|s)?',
].map(wholeWords);
// keywords are single terms, so no phrase above can form there
const KIDS_KEYWORDS = ['kid', 'kids', 'child', 'children'];

const keywordList = (text) => text.split(/[,\u3001\uFF0C]/);

function kidsWording(field, text) {
  const found = KIDS_WORDING.map((pattern) => pattern.exec(text)?.[0]).filter(Boolean);
  if (field === 'keywords') {
    found.push(...keywordList(text).map((k) => k.trim()).filter((k) => KIDS_KEYWORDS.includes(k.toLowerCase())));
  }
  return [...new Set(found)];
}

// A band such as "5 and under", "6-8" or "under 13"; "13-15" and "18 and over" are not under 13.
function under13(band) {
  const age = Number(/\d+/.exec(band)?.[0]);
  return /under\s*\d/i.test(band) ? age <= 13 : age < 13;
}

// Undecided, including a value with no decision date, means not allowed.
function kidsAllowed(store, { audience }) {
  if (!audience.decidedOn) return false;
  return store === 'apple' ? audience.appleKids === true : (audience.playTargetAges ?? []).some(under13);
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The profile's list is the only list of other products' names there is in Phase 1.
function banned(text, words) {
  return words
    .map((word) => word.trim())
    .filter((word) => word !== '' && wholeWords(plain(word).split(/\s+/).map(escape).join('\\s+')).test(text));
}

// Things worth fixing that do not fail the field.
function keywordNotes(text, name) {
  const notes = [];
  const spaces = (text.match(/\s+(?=[,\u3001\uFF0C])|(?<=[,\u3001\uFF0C])\s+/g) ?? []).join('');
  if (spaces) notes.push(`${Buffer.byteLength(spaces)} bytes are spent on spaces beside commas`);
  const list = keywordList(text);
  if (list.length === 1 && /\s/.test(text.trim())) notes.push('the keywords are not separated by commas');
  if (list.length > 1 && list.some((k) => k.trim() === '')) notes.push('there is an empty keyword (a comma too many)');
  const words = (value) => plain(value).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const inName = new Set(words(name));
  for (const word of new Set(words(text))) {
    if (inName.has(word)) notes.push(`"${word}" is already in the app name, which the store searches anyway`);
  }
  return notes;
}

// {store, field, ok, problems, notes, count, max, unit}; text is null or '' when there is none.
export function checkField(store, field, text, profile) {
  checkNames(store, field);
  const { max, unit, min } = limit(store, field);
  const value = text ?? '';
  const result = { store, field, ok: true, problems: [], notes: [], count: count(value, unit), max, unit };
  const say = (problem) => result.problems.push(problem);

  if (value.trim() === '') {
    if (REQUIRED[store].includes(field)) say('it is required and empty');
  } else {
    if (result.count > max) say(`it is ${result.count} ${unit}; the limit is ${max}`);
    if (min !== undefined && result.count < min) say(`it is ${result.count} ${unit}; it needs at least ${min}`);
    if (field === NAME_FIELD[store] && value !== profile.storeNames[store]) {
      say(`it is "${value}" but the profile's store name is "${profile.storeNames[store]}"`);
    }
    const read = plain(value);
    const shown = !PRIVATE.includes(field);
    // a review note may have to name another product
    if (shown) for (const word of banned(read, profile.bannedWords)) say(`it uses the banned word "${word}"`);
    if (shown && !kidsAllowed(store, profile)) {
      for (const wording of kidsWording(field, read)) {
        say(`it says "${wording}", and the audience decision does not allow "for kids" wording`);
      }
    }
    if (field === 'keywords') result.notes = keywordNotes(value, profile.storeNames.apple);
  }
  result.ok = result.problems.length === 0;
  return result;
}

// {ok, fields, problems, notes} for the stores asked for; an optional field left out is not listed.
export function checkListing(listing, profile, { stores = Object.keys(FIELDS) } = {}) {
  for (const store of stores) checkNames(store);
  for (const [store, given] of Object.entries(listing)) {
    checkNames(store);
    for (const field of Object.keys(given ?? {})) checkNames(store, field);
  }
  const fields = stores.flatMap((store) => Object.keys(FIELDS[store])
    .filter((field) => REQUIRED[store].includes(field) || typeof listing[store]?.[field] === 'string')
    .map((field) => checkField(store, field, listing[store]?.[field] ?? null, profile)));
  const lines = (key) => fields.flatMap((f) => f[key].map((text) => `${f.store}/${f.field}: ${text}`));
  const problems = lines('problems');
  return { ok: problems.length === 0, fields, problems, notes: lines('notes') };
}
