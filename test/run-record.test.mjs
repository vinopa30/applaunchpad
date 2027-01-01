import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './helpers.mjs';
import { runPaths } from '../lib/paths.mjs';
import {
  PHASES, createRun, loadRun, setPhase, latestRun, appendNote,
  writeJsonAtomic, appendJsonl, readJsonl,
} from '../lib/run-record.mjs';

const today = '2027-01-01';
const cli = fileURLToPath(new URL('../bin/sl-run.mjs', import.meta.url));

test('the phases are the planned ones, in order', () => {
  assert.deepEqual([...PHASES], ['ready', 'research', 'plan', 'shoot', 'shots', 'icon', 'video', 'copy',
    'price', 'review', 'push', 'browser', 'summary', 'done']);
});

test('a new run starts at ready with defaults', () => {
  const app = tmpDir();
  const run = createRun(app, { app: 'Sample App', today });
  assert.equal(run.id, '2027-01-01-a');
  assert.equal(run.app, 'Sample App');
  assert.equal(run.phase, 'ready');
  assert.deepEqual(run.answers, { stores: ['apple', 'play'], pcOk: false, feature: '' });
  assert.deepEqual(run.produced, {});
  assert.deepEqual(run.blockers, []);
  assert.equal(run.rehearsal, true);
  assert.deepEqual(run.history.map((h) => h.phase), ['ready']);
  assert.deepEqual(loadRun(app, run.id), run);
});

test('a second run on the same day gets the next letter', () => {
  const app = tmpDir();
  assert.equal(createRun(app, { app: 'Sample App', today }).id, '2027-01-01-a');
  assert.equal(createRun(app, { app: 'Sample App', today }).id, '2027-01-01-b');
  assert.equal(createRun(app, { app: 'Sample App', today: '2027-01-02' }).id, '2027-01-02-a');
});

test('the letter after z is aa, and aa is newer than z', () => {
  const app = tmpDir();
  mkdirSync(runPaths(app, '2027-01-01-z').dir, { recursive: true });
  assert.equal(createRun(app, { app: 'Sample App', today }).id, '2027-01-01-aa');
  assert.equal(createRun(app, { app: 'Sample App', today }).id, '2027-01-01-ab');
  assert.equal(latestRun(app).id, '2027-01-01-ab');
});

test('createRun uses the local date when none is given', () => {
  const d = new Date();
  const local = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  assert.equal(createRun(tmpDir(), { app: 'Sample App' }).id, `${local}-a`);
});

test('setPhase keeps history and rejects an unknown phase', () => {
  const app = tmpDir();
  const { id } = createRun(app, { app: 'Sample App', today });
  setPhase(app, id, 'research');
  const run = setPhase(app, id, 'plan');
  assert.equal(run.phase, 'plan');
  assert.deepEqual(run.history.map((h) => h.phase), ['ready', 'research', 'plan']);
  assert.ok(run.history.every((h) => !Number.isNaN(Date.parse(h.at))));
  assert.throws(() => setPhase(app, id, 'polish'), /unknown phase "polish"/);
  assert.deepEqual(loadRun(app, id), run);
});

test('a resumed run reports the recorded phase', () => {
  const app = tmpDir();
  const { id } = createRun(app, { app: 'Sample App', today });
  setPhase(app, id, 'video');
  assert.equal(loadRun(app, id).phase, 'video');
  assert.equal(latestRun(app).phase, 'video');
});

test('latestRun finds the newest unfinished run', () => {
  const app = tmpDir();
  assert.equal(latestRun(app), null);
  createRun(app, { app: 'Sample App', today: '2026-12-31' });
  const middle = createRun(app, { app: 'Sample App', today });
  const newest = createRun(app, { app: 'Sample App', today });
  assert.equal(latestRun(app).id, newest.id);
  setPhase(app, newest.id, 'done');
  assert.equal(latestRun(app).id, middle.id);
  mkdirSync(runPaths(app, '2027-02-01-a').dir);
  assert.equal(latestRun(app).id, middle.id);
});

test('loading a run that is not there says which', () => {
  assert.throws(() => loadRun(tmpDir(), '2027-01-01-a'), /no run 2027-01-01-a/);
});

test('appendNote adds one line per note to notes.txt', () => {
  const app = tmpDir();
  const { id } = createRun(app, { app: 'Sample App', today });
  appendNote(app, id, 'a new build is needed');
  appendNote(app, id, 'two\nlines');
  assert.equal(readFileSync(runPaths(app, id).notes, 'utf8'), 'a new build is needed\ntwo lines\n');
  assert.throws(() => appendNote(app, '2027-01-01-q', 'x'), /no run/);
});

test('an atomic write leaves no temporary file', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'sub', 'a.json');
  writeJsonAtomic(file, { n: 1 });
  writeJsonAtomic(file, { n: 2 });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { n: 2 });
  assert.deepEqual(readdirSync(path.dirname(file)), ['a.json']);
});

test('a failed atomic write keeps the old file and leaves no temporary file', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'a.json');
  writeJsonAtomic(file, { n: 1 });
  assert.throws(() => writeJsonAtomic(file, undefined), /cannot write/);
  assert.throws(() => writeJsonAtomic(file, { n: 1n }), TypeError);
  mkdirSync(path.join(dir, 'taken.json'));
  writeFileSync(path.join(dir, 'taken.json', 'x'), '');
  assert.throws(() => writeJsonAtomic(path.join(dir, 'taken.json'), {}));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { n: 1 });
  assert.deepEqual(readdirSync(dir).sort(), ['a.json', 'taken.json']);
});

test('readJsonl skips a cut-off last line and counts it', () => {
  const file = path.join(tmpDir(), 'a.jsonl');
  appendJsonl(file, { n: 1 });
  appendJsonl(file, { n: 2 });
  appendFileSync(file, '{"n":');
  assert.deepEqual(readJsonl(file), { entries: [{ n: 1 }, { n: 2 }], skipped: 1 });
});

test('a record appended after a cut-off line is not lost', () => {
  const file = path.join(tmpDir(), 'a.jsonl');
  appendJsonl(file, { n: 1 });
  appendFileSync(file, '{"n":');
  appendJsonl(file, { n: 3 });
  assert.deepEqual(readJsonl(file), { entries: [{ n: 1 }, { n: 3 }], skipped: 1 });
});

test('a jsonl file that does not exist is empty', () => {
  assert.deepEqual(readJsonl(path.join(tmpDir(), 'none.jsonl')), { entries: [], skipped: 0 });
});

test('sl-run new, phase, show and latest', () => {
  const app = tmpDir();
  const sl = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--dir', app], { encoding: 'utf8' }));
  assert.equal(sl('latest'), null);
  const made = sl('new', '--app', 'Sample App', '--stores', 'play', '--pc-ok', '--feature', 'new level');
  assert.deepEqual(made.answers, { stores: ['play'], pcOk: true, feature: 'new level' });
  assert.equal(sl('phase', made.id, 'research').phase, 'research');
  assert.equal(sl('show', made.id).phase, 'research');
  assert.equal(sl('show').id, made.id);
  assert.equal(sl('latest').id, made.id);
});

test('sl-run names the app after its folder when none is given', () => {
  const app = tmpDir();
  const out = execFileSync(process.execPath, [cli, 'new'], { cwd: app, encoding: 'utf8' });
  assert.equal(JSON.parse(out).app, path.basename(app));
});

test('sl-run fails with a plain message', () => {
  const app = tmpDir();
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--dir', app], { encoding: 'utf8' });
  const noRun = run('show', '2027-01-01-a');
  assert.equal(noRun.status, 1);
  assert.match(noRun.stderr, /^sl-run: no run 2027-01-01-a/);
  const badStore = run('new', '--stores', 'steam');
  assert.equal(badStore.status, 1);
  assert.match(badStore.stderr, /unknown store "steam"/);
  const usage = run('dance');
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /usage:/);
});
