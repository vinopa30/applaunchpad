import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECTIONS, addEntry, chase, list, recordAfter, report, saveStart } from '../lib/learnings.mjs';
import { appPaths } from '../lib/paths.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'sl-learnings.mjs');

const entry = (more = {}) => ({
  section: 'store', date: '2027-01-02', seen: 'Few viewers installed.', numbers: { rate: 2.1 },
  source: 'console export', concluded: 'The first picture is weak.', sureness: 'pattern',
  changed: 'New first picture.', ...more,
});
const file = (dir, name) => path.join(appPaths(dir).learnings, name);

test('the known sections', () => {
  assert.deepEqual(SECTIONS, ['store', 'site', 'release', 'dashboard', 'care', 'content', 'ads', 'upkeep', 'tests']);
});

test('an entry is checked, given an id and added to its section file', () => {
  const dir = tmpDir();
  const a = addEntry(dir, entry());
  const b = addEntry(dir, entry());
  assert.ok(a.id);
  assert.notEqual(a.id, b.id);
  assert.equal(readFileSync(file(dir, 'store.jsonl'), 'utf8').trim().split('\n').length, 2);
  assert.throws(() => addEntry(dir, entry({ sureness: 'sure' })), /sureness/);
  assert.throws(() => addEntry(dir, entry({ id: a.id, section: 'ads' })), /already/);
  assert.throws(() => addEntry(dir, entry({ section: '../x' })), /unknown section.*store, site/);
  assert.equal(list(dir).length, 2);
  assert.deepEqual(list(dir, 'ads'), []);
});

test('a second starting snapshot for a section is refused and the first stays', () => {
  const dir = tmpDir();
  saveStart(dir, 'store', { date: '2027-01-01', numbers: { rate: 2 }, note: 'first listing' });
  assert.throws(() => saveStart(dir, 'store', { date: '2027-02-01', numbers: { rate: 9 } }), /already has a starting snapshot/);
  assert.equal(JSON.parse(readFileSync(file(dir, 'store.start.json'), 'utf8')).numbers.rate, 2);
  saveStart(dir, 'site', { date: '2027-01-01', numbers: 'none yet' });
  assert.throws(() => saveStart(dir, 'nope', { date: '2027-01-01', numbers: {} }), /unknown section/);
  assert.throws(() => saveStart(dir, 'ads', { date: '2027-02-30', numbers: {} }), /date/);
  assert.throws(() => saveStart(dir, 'ads', { date: '2027-01-01' }), /numbers/);
  assert.equal(existsSync(file(dir, 'ads.start.json')), false);
});

test('an entry with no after shows in the chase list, oldest first, until it has one', () => {
  const dir = tmpDir();
  const late = addEntry(dir, entry({ date: '2027-03-01' }));
  const early = addEntry(dir, entry({ section: 'ads', date: '2027-01-05' }));
  const measured = addEntry(dir, entry({ after: 'rose to 3' }));
  const empty = addEntry(dir, entry({ date: '2027-02-01', after: null }));
  assert.deepEqual(chase(dir).map((e) => e.id), [early.id, empty.id, late.id]);
  // a line cut off by a crash is left as it was found
  appendFileSync(file(dir, 'store.jsonl'), '{"cut');
  recordAfter(dir, late.id, { date: '2027-04-01', numbers: { rate: 3.4 } });
  assert.deepEqual(chase(dir).map((e) => e.id), [early.id, empty.id]);
  assert.match(readFileSync(file(dir, 'store.jsonl'), 'utf8'), /\{"cut/);
  assert.equal(list(dir, 'store').find((e) => e.id === late.id).after.numbers.rate, 3.4);
  assert.throws(() => recordAfter(dir, measured.id, 'again'), /already/);
  assert.throws(() => recordAfter(dir, 'nope', 'x'), /no learning "nope"/);
  assert.throws(() => recordAfter(dir, early.id, ''), /what happened/);
});

test('the report says where we started, where we are now and what was changed', () => {
  const dir = tmpDir();
  assert.deepEqual(report(dir).sections, []);
  assert.match(report(dir).text, /No learnings yet/);
  saveStart(dir, 'store', { date: '2027-01-01', numbers: { rate: 1.5 }, note: 'first listing' });
  const ids = [];
  for (let day = 2; day <= 8; day++) {
    ids.push(addEntry(dir, entry({ date: `2027-01-0${day}`, numbers: { rate: day } })).id);
  }
  let r = report(dir);
  assert.deepEqual(r.sections.map((s) => s.section), ['store']);
  const [store] = r.sections;
  assert.equal(store.started.numbers.rate, 1.5);
  assert.deepEqual([store.now.date, store.now.numbers], ['2027-01-08', { rate: 8 }]);
  assert.deepEqual(store.latest.map((e) => e.id), ids.slice(2).reverse());
  for (const words of ['Where we started', 'Where we are now', 'What we learned and changed', 'rate: 1.5', 'New first picture.']) {
    assert.ok(r.text.includes(words), words);
  }
  recordAfter(dir, ids[0], { date: '2027-03-01', numbers: { rate: 12 } });
  r = report(dir, 'store');
  assert.deepEqual([r.sections[0].now.date, r.sections[0].now.numbers], ['2027-03-01', { rate: 12 }]);
  assert.deepEqual(report(dir, 'ads').sections, [{ section: 'ads', started: null, now: null, latest: [] }]);
});

test('the command: start, add, list, chase, after, report, and bad usage', () => {
  const dir = path.join(tmpDir(), 'app');
  cpSync(path.join(ROOT, 'test', 'fixtures', 'run'), dir, { recursive: true });
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', dir], { encoding: 'utf8' });
  const json = (...args) => {
    const done = cli(...args);
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout);
  };
  json('start', 'store', '--json', JSON.stringify({ date: '2027-01-01', numbers: { rate: 1 } }));
  const from = path.join(tmpDir(), 'entry.json');
  writeFileSync(from, JSON.stringify(entry()));
  const added = json('add', '--from', from);
  assert.equal(json('list', 'store').length, 1);
  assert.equal(json('chase').length, 1);
  json('after', added.id, '--json', '"rose"');
  assert.deepEqual(json('chase'), []);
  assert.match(json('report').text, /Where we started/);
  for (const args of [[], ['add'], ['start'], ['after'], ['nonsense'], ['add', '--json', '{}', '--from', from]]) {
    assert.equal(cli(...args).status, 2, args.join(' '));
  }
  const again = cli('start', 'store', '--json', JSON.stringify({ date: '2027-01-01', numbers: {} }));
  assert.equal(again.status, 1);
  assert.match(again.stderr, /^sl-learnings: .*already/);
  const nowhere = spawnSync(process.execPath, [CLI, 'add', '--json', JSON.stringify(entry()), '--dir', tmpDir()], { encoding: 'utf8' });
  assert.equal(nowhere.status, 1);
  assert.match(nowhere.stderr, /no profile/);
});
