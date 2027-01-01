// Reads and writes the store text under store/listing/, one file per field, in the layout fastlane
// reads (checked 2027-01-01). It sits beside the pictures lib/compose.mjs files there.
//   apple/metadata/<locale>/{name,subtitle,keywords,promotional_text,description,release_notes}.txt
//   apple/metadata/review_information/notes.txt       not per language; deliver's metadata_path is
//     store/listing/apple/metadata
//     https://docs.fastlane.tools/actions/deliver/
//     https://github.com/fastlane/fastlane/blob/master/deliver/lib/deliver/upload_metadata.rb
//   play/<locale>/{title,short_description,full_description}.txt     supply's metadata_path is
//     store/listing/play
//     https://docs.fastlane.tools/actions/supply/   (names title.txt and short_description.txt only)
//     https://github.com/fastlane/fastlane/blob/master/supply/lib/supply.rb   (all three)
//     https://github.com/fastlane/fastlane/blob/master/supply/lib/supply/uploader.rb
// An Apple file holds the text and one newline after it: deliver strips the file before it uploads.
// A Play file holds the text and nothing else: supply sends it as it is, so a newline would count
// against the limit (a 30-character title would arrive as 31).
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appPaths } from './paths.mjs';
import { loadProfile } from './profile.mjs';

export const FIELDS = Object.freeze({
  apple: Object.freeze({
    name: 'name.txt',
    subtitle: 'subtitle.txt',
    keywords: 'keywords.txt',
    promotionalText: 'promotional_text.txt',
    description: 'description.txt',
    whatsNew: 'release_notes.txt',
    reviewNotes: 'review_information/notes.txt',
  }),
  play: Object.freeze({
    title: 'title.txt',
    shortDescription: 'short_description.txt',
    fullDescription: 'full_description.txt',
  }),
});

const NOT_LOCALISED = ['reviewNotes'];

// Throws unless the store has this field.
export function checkNames(store, field) {
  if (!Object.hasOwn(FIELDS, store)) {
    throw new Error(`unknown store "${store}" (use ${Object.keys(FIELDS).join(' or ')})`);
  }
  if (field !== undefined && !Object.hasOwn(FIELDS[store], field)) {
    throw new Error(`${store} has no field "${field}" (use one of ${Object.keys(FIELDS[store]).join(', ')})`);
  }
}

export function defaultLocale(appDir) {
  const [first] = loadProfile(appDir).locales;
  if (!first) throw new Error('the profile lists no locale');
  return first;
}

export function fieldFile(appDir, store, field, locale) {
  checkNames(store, field);
  const { listing } = appPaths(appDir);
  const root = store === 'apple' ? path.join(listing, 'apple', 'metadata') : path.join(listing, 'play');
  if (NOT_LOCALISED.includes(field)) return path.join(root, FIELDS[store][field]);
  const language = locale ?? defaultLocale(appDir);
  // the locale becomes a folder name
  if (!/^[A-Za-z0-9-]+$/.test(language)) throw new Error(`not a locale: "${language}"`);
  return path.join(root, language, FIELDS[store][field]);
}

// what is written after the text, and taken off again on reading
const ending = (store) => (store === 'apple' ? '\n' : '');

// The text, or null when the field has not been filed.
export function readField(appDir, store, field, locale) {
  let text;
  try {
    text = readFileSync(fieldFile(appDir, store, field, locale), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  const end = ending(store);
  return end && text.endsWith(end) ? text.slice(0, -end.length) : text;
}

function checkText(store, field, text) {
  checkNames(store, field);
  if (typeof text !== 'string') throw new Error(`${store}/${field} must be text`);
}

export function writeField(appDir, store, field, text, locale) {
  checkText(store, field, text);
  const file = fieldFile(appDir, store, field, locale);
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${text}${ending(store)}`);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return file;
}

export function readListing(appDir, locale) {
  return Object.fromEntries(Object.entries(FIELDS).map(([store, fields]) => [
    store,
    Object.fromEntries(Object.keys(fields).map((field) => [field, readField(appDir, store, field, locale)])),
  ]));
}

// [store, field, text] for every field given; a null field is one readListing found no file for.
export function givenFields(listing) {
  if (listing === null || typeof listing !== 'object' || Array.isArray(listing)) {
    throw new Error('a listing is {"apple": {field: text}, "play": {field: text}}');
  }
  return Object.entries(listing).flatMap(([store, fields]) => {
    checkNames(store);
    if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
      throw new Error(`the ${store} part of a listing must be {field: text}`);
    }
    return Object.entries(fields).flatMap(([field, text]) => {
      checkNames(store, field);
      if (text === null) return [];
      checkText(store, field, text);
      return [[store, field, text]];
    });
  });
}

// Writes the fields given and leaves the others; returns the files written.
export function writeListing(appDir, listing, locale) {
  // every name and value is checked before the first file changes
  return givenFields(listing).map(([store, field, text]) => writeField(appDir, store, field, text, locale));
}
