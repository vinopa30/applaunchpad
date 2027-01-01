#!/usr/bin/env node
// Check the store text in an app's listing folders, or check new text and file it there.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { defaultLocale, givenFields, readListing, writeListing } from '../lib/listing.mjs';
import { findApp, loadProfile } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';
import { checkListing } from '../lib/validate-text.mjs';

const USAGE = 'usage:\n  sl-copy check [--store apple|play] [--locale <locale>] [--dir <app folder>]\n'
  + '  sl-copy write --from <file.json> [--force] [--locale <locale>] [--dir <app folder>]';

function usage() {
  console.error(USAGE);
  process.exit(2);
}

function readJson(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`no such file: ${file}`);
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`not valid JSON: ${file}`);
  }
}

// The unfinished run says which stores it covers; with none, the stores the app has devices for.
function storesFor(dir, profile) {
  return latestRun(dir)?.answers.stores
    ?? ['apple', 'play'].filter((store) => profile.devices[store].length > 0);
}

// Every locale of the profile, because every one of them gets pushed.
function check(dir, values) {
  const profile = loadProfile(dir);
  const stores = values.store ? [values.store] : storesFor(dir, profile);
  const locales = values.locale ? [values.locale] : profile.locales;
  if (locales.length === 0) throw new Error('the profile lists no locale');
  const checked = locales.map((locale) => ({ locale, ...checkListing(readListing(dir, locale), profile, { stores }) }));
  const lines = (key) => checked.flatMap((c) => c[key].map((text) => `${c.locale} ${text}`));
  return {
    ok: checked.every((c) => c.ok),
    problems: lines('problems'),
    notes: lines('notes'),
    fields: checked.flatMap((c) => c.fields.map((f) => ({ locale: c.locale, ...f }))),
  };
}

function write(dir, values) {
  const profile = loadProfile(dir);
  const listing = readJson(values.from);
  const given = givenFields(listing);
  if (given.length === 0) throw new Error(`there is no text in ${values.from}`);
  const locale = values.locale ?? defaultLocale(dir);
  // a change to one field is judged together with what is already filed beside it
  const merged = readListing(dir, locale);
  for (const [store, field, text] of given) merged[store][field] = text;
  const stores = [...new Set(given.map(([store]) => store))];
  const result = checkListing(merged, profile, { stores });
  const filed = result.ok || values.force === true;
  const written = filed ? writeListing(dir, listing, locale) : [];
  return { ok: result.ok, filed, locale, written, problems: result.problems, notes: result.notes, fields: result.fields };
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: process.cwd() },
      locale: { type: 'string' },
      store: { type: 'string' },
      from: { type: 'string' },
      force: { type: 'boolean' },
    },
  });
  const [command, ...rest] = positionals;
  const writing = command === 'write';
  if (!['check', 'write'].includes(command) || rest.length > 0 || writing !== (values.from !== undefined)
    || (writing ? values.store !== undefined : values.force !== undefined)) usage();

  const dir = findApp(values.dir)?.dir ?? values.dir;
  const result = writing ? write(dir, values) : check(dir, values);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    const done = writing ? (result.filed ? ' (filed anyway, because of --force)' : ' (nothing was filed)') : '';
    console.error(`sl-copy: the listing fails its checks${done}`);
    process.exitCode = 1;
  }
}

try {
  main();
} catch (err) {
  console.error(`sl-copy: ${err.message}`);
  process.exit(err.code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1);
}
