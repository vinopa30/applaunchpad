// The toolkit names no app. Everything about an app comes from its profile.
//
// Two lists are looked for:
//   - the sample app's own marks, which belong only in sample/ and in tests;
//   - real app names. This repo is public, so that list is not kept here: it is read from the two
//     files git ignores, projects.json (the registry) and neutral.local.json ({"names": [...]}).
//     Where neither exists, only the sample's marks and the machine paths are checked.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SELF = 'test/neutral.test.mjs';

const tracked = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
  .split('\0').filter((f) => f !== '' && f !== SELF && existsSync(path.join(ROOT, f)));

// Text only: a picture or a font cannot name an app in a way a reader would see.
function textOf(file) {
  const data = readFileSync(path.join(ROOT, file));
  return data.subarray(0, 8000).includes(0) ? null : data.toString('utf8');
}

function hits(files, patterns) {
  const found = [];
  for (const file of files) {
    const text = textOf(file);
    if (text === null) continue;
    text.split('\n').forEach((line, i) => {
      for (const pattern of patterns) if (pattern.test(line)) found.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  return found;
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// What only the sample app has: its ids, its genre, the made-up product name planted in its notes.
const SAMPLE_MARKS = [/sampleapp/i, /zorbling/i, /sample tablet app/i, /gardening/i];
const SAMPLE_HOMES = ['sample/', 'test/', 'adapters/unity/sample/', 'docs/'];

test('toolkit code carries none of the sample app\'s marks', () => {
  const code = tracked.filter((f) => !SAMPLE_HOMES.some((home) => f.startsWith(home)));
  assert.ok(code.length > 50, 'the list of files to check is too short to be right');
  assert.deepEqual(hits(code, SAMPLE_MARKS), []);
});

function localNames() {
  const names = [];
  for (const [file, pick] of [
    ['projects.json', (v) => (v.apps ?? []).map((a) => a.name)],
    ['neutral.local.json', (v) => v.names ?? []],
  ]) {
    const full = path.join(ROOT, file);
    if (existsSync(full)) names.push(...pick(JSON.parse(readFileSync(full, 'utf8'))));
  }
  return [...new Set(names.filter((n) => typeof n === 'string' && n.trim().length >= 4).map((n) => n.trim()))];
}

test('no file names an app from the local lists', () => {
  const names = localNames();
  // a name may be written with spaces, dashes or nothing between its words
  const patterns = names.map((n) => new RegExp(n.split(/[\s_-]+/).map(escaped).join('[\\s_-]*'), 'i'));
  assert.deepEqual(hits(tracked, patterns), []);
});

test('the local lists themselves are outside git', () => {
  for (const file of ['projects.json', 'neutral.local.json', 'adapters/unity/local.json']) {
    const out = execFileSync('git', ['ls-files', '--', file], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(out, '', `${file} is tracked by git`);
  }
});

test('no file carries a path or host of one machine', () => {
  const MACHINE = [
    /\/Users\/[A-Za-z0-9_-]+\//, // a Mac home folder
    /\/home\/[a-z0-9_-]+\//, // a Linux home folder
    /[A-Z]:\\{1,2}Users\\/, // a Windows home folder
    /\.ts\.net\b/, // a private network's host name
    /\b[A-Za-z0-9._%+-]+@(?!example\.|anthropic\.com|\d+x\d+\.)[A-Za-z0-9-]+\.[a-z]{2,}\b/, // an email address (not name@WxH.png)
  ];
  // lock files and licence texts quote addresses of their own
  const skip = (f) => /(^|\/)(package-lock\.json|Gemfile\.lock)$/.test(f) || /LICEN[CS]E/i.test(f);
  assert.deepEqual(hits(tracked.filter((f) => !skip(f)), MACHINE), []);
});
