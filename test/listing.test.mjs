import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIELDS, readField, readListing, writeField, writeListing } from '../lib/listing.mjs';
import { tmpDir } from './helpers.mjs';

const GOOD = JSON.parse(readFileSync(new URL('./fixtures/shapes/profile.good.json', import.meta.url), 'utf8'));
const CLI = fileURLToPath(new URL('../bin/sl-copy.mjs', import.meta.url));

function app(changes = {}) {
  const dir = tmpDir();
  mkdirSync(path.join(dir, 'store'), { recursive: true });
  const profile = {
    ...GOOD,
    storeNames: { apple: 'Sample App', play: 'Sample App' },
    bannedWords: ['Blockcraft'],
    locales: ['en-US', 'de-DE'],
    devices: { ...GOOD.devices, apple: ['phone'], play: ['phone'], mainTarget: 'phone' },
    ...changes,
  };
  writeFileSync(path.join(dir, 'store', 'profile.json'), JSON.stringify(profile));
  return dir;
}

const good = () => ({
  apple: { name: 'Sample App', subtitle: 'Shapes that move', keywords: 'shapes,toy,calm', description: 'A calm toy.' },
  play: { title: 'Sample App', shortDescription: 'Shapes that move', fullDescription: 'A calm toy.' },
});

// every file under store/listing with its text
function tree(dir) {
  const root = path.join(dir, 'store', 'listing');
  if (!existsSync(root)) return {};
  return Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .sort()
    .map((file) => [path.relative(root, file), readFileSync(file, 'utf8')]));
}

test('each field goes to the file fastlane reads', () => {
  const dir = app();
  for (const [store, fields] of Object.entries(FIELDS)) {
    for (const field of Object.keys(fields)) writeField(dir, store, field, field);
  }
  assert.deepEqual(Object.keys(tree(dir)).sort(), [
    'apple/metadata/en-US/description.txt',
    'apple/metadata/en-US/keywords.txt',
    'apple/metadata/en-US/name.txt',
    'apple/metadata/en-US/promotional_text.txt',
    'apple/metadata/en-US/release_notes.txt',
    'apple/metadata/en-US/subtitle.txt',
    'apple/metadata/review_information/notes.txt',
    'play/en-US/full_description.txt',
    'play/en-US/short_description.txt',
    'play/en-US/title.txt',
  ]);
});

test('every field round-trips, with blank lines and non-ASCII text', () => {
  const dir = app();
  const texts = ['plain', 'ends with a blank line\n\n', 'ends with one newline\n', 'Ünïcode — 日本語 \u{1F600} e\u0301', '  spaced  ', 'a\r\nb\r\n', ''];
  for (const [store, fields] of Object.entries(FIELDS)) {
    for (const field of Object.keys(fields)) {
      for (const text of texts) {
        writeField(dir, store, field, text);
        assert.equal(readField(dir, store, field), text, `${store}/${field}: ${JSON.stringify(text)}`);
      }
    }
  }
  assert.equal(tree(dir)['play/en-US/title.txt'], '');
  assert.equal(tree(dir)['apple/metadata/en-US/name.txt'], '\n');
  assert.ok(Object.keys(tree(dir)).every((file) => file.endsWith('.txt')), 'no temporary file is left');
});

// supply sends a Play file as it is, so a newline would count against the limit; deliver strips one
test('Play files hold the text alone, Apple files one newline after it', () => {
  const dir = app();
  writeField(dir, 'play', 'title', 'a'.repeat(30));
  writeField(dir, 'apple', 'name', 'Sample App');
  assert.equal(tree(dir)['play/en-US/title.txt'], 'a'.repeat(30));
  assert.equal(tree(dir)['apple/metadata/en-US/name.txt'], 'Sample App\n');
  // a newline someone else put in a Play file would be sent, so it is read
  writeFileSync(path.join(dir, 'store/listing/play/en-US/title.txt'), 'Sample App\n');
  assert.equal(readField(dir, 'play', 'title'), 'Sample App\n');
});

test('a whole listing round-trips, by locale, and a missing field reads as null', () => {
  const dir = app();
  assert.equal(readListing(dir).apple.name, null);
  writeListing(dir, good());
  writeListing(dir, { play: { title: 'Beispiel' } }, 'de-DE');
  const read = readListing(dir);
  assert.deepEqual(read.apple, { ...good().apple, promotionalText: null, whatsNew: null, reviewNotes: null });
  assert.deepEqual(read.play, good().play);
  assert.equal(readListing(dir, 'de-DE').play.title, 'Beispiel');
  assert.equal(readListing(dir, 'de-DE').apple.name, null);
  // what was read can be written back: a null field is left alone
  const before = tree(dir);
  writeListing(dir, read);
  assert.deepEqual(tree(dir), before);
});

test('a bad store, field, text or locale is refused and nothing is written', () => {
  const dir = app();
  assert.throws(() => writeField(dir, 'web', 'title', 'x'), /unknown store "web"/);
  assert.throws(() => writeField(dir, 'play', 'name', 'x'), /no field "name"/);
  assert.throws(() => writeField(dir, 'play', 'toString', 'x'), /no field/);
  assert.throws(() => writeField(dir, 'play', 'title', 7), /must be text/);
  assert.throws(() => writeField(dir, 'play', 'title', 'x', '../..'), /locale/);
  assert.throws(() => writeListing(dir, { play: { title: 'x' }, apple: { title: 'x' } }), /no field "title"/);
  assert.deepEqual(tree(dir), {});
});

const run = (dir, args) => spawnSync(process.execPath, [CLI, ...args, '--dir', dir], { encoding: 'utf8' });

function draft(listing) {
  const file = path.join(tmpDir(), 'copy.json');
  writeFileSync(file, JSON.stringify(listing));
  return file;
}

test('sl-copy write files a passing listing, and check reads it back', () => {
  const dir = app({ locales: ['en-US'] });
  const written = run(dir, ['write', '--from', draft(good())]);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(JSON.parse(written.stdout).filed, true);
  assert.equal(readField(dir, 'apple', 'subtitle'), 'Shapes that move');
  const checked = JSON.parse(execFileSync(process.execPath, [CLI, 'check', '--dir', dir], { encoding: 'utf8' }));
  assert.equal(checked.ok, true);
});

test('sl-copy write refuses a failing listing and leaves the folders unchanged', () => {
  const dir = app();
  writeListing(dir, good());
  const before = tree(dir);
  const bad = good();
  bad.apple.subtitle = 'A new subtitle';
  bad.play.fullDescription = 'Like Blockcraft.';
  const result = run(dir, ['write', '--from', draft(bad)]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^sl-copy: /);
  assert.match(JSON.parse(result.stdout).problems.join('\n'), /Blockcraft/);
  assert.deepEqual(tree(dir), before);

  const forced = run(dir, ['write', '--from', draft(bad), '--force']);
  assert.equal(forced.status, 1);
  assert.equal(JSON.parse(forced.stdout).filed, true);
  assert.equal(readField(dir, 'apple', 'subtitle'), 'A new subtitle');
});

test('sl-copy write checks a partial change against what is already filed', () => {
  const dir = app();
  writeListing(dir, good());
  assert.equal(run(dir, ['write', '--from', draft({ apple: { subtitle: 'Calm shapes' } })]).status, 0);
  assert.equal(readField(dir, 'apple', 'subtitle'), 'Calm shapes');
  assert.equal(run(dir, ['write', '--from', draft({ apple: { description: '' } })]).status, 1);
  assert.equal(readField(dir, 'apple', 'description'), 'A calm toy.');
});

test('sl-copy check covers every locale of the profile and exits 1 on a failing field', () => {
  const dir = app();
  writeListing(dir, good());
  const result = run(dir, ['check']);
  assert.equal(result.status, 1);
  const out = JSON.parse(result.stdout);
  assert.ok(out.problems.every((p) => p.startsWith('de-DE ')), out.problems.join('\n'));
  assert.equal(run(dir, ['check', '--locale', 'en-US']).status, 0);
});

test("sl-copy checks only the run's stores, or the one asked for", () => {
  const dir = app({ locales: ['en-US'] });
  writeListing(dir, { apple: good().apple });
  assert.equal(run(dir, ['check']).status, 1);
  assert.equal(run(dir, ['check', '--store', 'apple']).status, 0);
  const id = '2027-01-01-a';
  mkdirSync(path.join(dir, 'store', 'runs', id), { recursive: true });
  writeFileSync(path.join(dir, 'store', 'runs', id, 'run.json'),
    JSON.stringify({ id, phase: 'copy', answers: { stores: ['apple'] } }));
  assert.equal(run(dir, ['check']).status, 0);
});

test('sl-copy exits 2 on bad usage and 1 on an error', () => {
  const dir = app();
  assert.equal(run(dir, []).status, 2);
  assert.equal(run(dir, ['write']).status, 2);
  assert.equal(run(dir, ['check', '--nope']).status, 2);
  assert.equal(run(dir, ['check', '--force']).status, 2);
  const result = run(dir, ['write', '--from', draft({ web: {} })]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^sl-copy: .*web/);
  assert.equal(run(dir, ['write', '--from', draft({})]).status, 1);
  assert.deepEqual(tree(dir), {});
});
