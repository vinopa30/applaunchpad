import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRound } from '../lib/release/build.mjs';
import { releaseProblems } from '../lib/release/config.mjs';
import { closeRound, openRound, startRound } from '../lib/release/round.mjs';
import { makeScrubber } from '../lib/release/scrub.mjs';
import { compareBuilds, setVersions } from '../lib/release/version.mjs';
import { RELEASE, git, makeApp, readProfile, writeProfile } from './fixtures/release/app.mjs';

const start = (dir, more = {}) => startRound(dir, readProfile(dir), { commit: 'HEAD', version: '1.2.0', ...more }).round;
const read = (dir, name) => readFileSync(path.join(dir, name), 'utf8');
function versioned(dir) {
  const round = start(dir);
  setVersions(dir, readProfile(dir), round, { check: true });
  setVersions(dir, readProfile(dir), openRound(dir));
  return openRound(dir);
}

test('a release starts only from a real commit that is checked out clean', () => {
  const dir = makeApp();
  const gold = git(dir, 'rev-parse', 'HEAD');
  assert.throws(() => start(dir, { commit: 'nope' }), /no commit "nope"/);
  assert.throws(() => start(dir, { commit: '--help' }), /name the commit/);
  assert.throws(() => start(dir, { version: '1.2' }), /x\.y\.z/);
  assert.throws(() => start(dir, { stores: 'apple,steam' }), /stores must be/);
  writeFileSync(path.join(dir, 'new.txt'), 'x');
  assert.throws(() => start(dir), /not clean \(1 files: new\.txt\)/);
  git(dir, 'add', 'new.txt');
  assert.throws(() => start(dir), /not clean/);
  git(dir, 'commit', '-qm', 'later');
  assert.throws(() => start(dir, { commit: gold }), /check that commit out first/);
  const round = start(dir);
  assert.deepEqual([round.data.version, round.data.stores, round.phase], ['1.2.0', ['apple', 'play'], 'start']);
  assert.throws(() => start(dir), /not finished/);
  // the round's own files in store/ do not make the tree unclean
  closeRound(dir, openRound(dir), { as: 'stopped', why: 'test' });
  assert.ok(start(dir));
});

test('the numbers are shown first, then written, and nothing else in the file changes', () => {
  const dir = makeApp();
  const profile = readProfile(dir);
  const before = read(dir, 'app.json');
  const round = start(dir);
  assert.throws(() => setVersions(dir, profile, round), /show these edits first/);
  const shown = setVersions(dir, profile, round, { check: true });
  assert.equal(read(dir, 'app.json'), before);
  assert.deepEqual(shown.builds, { apple: '7', play: '7' });
  assert.deepEqual(shown.edits[1], { file: 'app.json', line: 4, before: '    "ios": { "buildNumber": "6", "list": [1, 2] },', after: '    "ios": { "buildNumber": "7", "list": [1, 2] },' });
  setVersions(dir, profile, openRound(dir));
  assert.equal(read(dir, 'app.json'), before.replace('1.1.0', '1.2.0').replace('"6"', '"7"').replace('versionCode": 6', 'versionCode": 7'));
  assert.equal(git(dir, 'rev-list', '--count', 'HEAD'), '1', 'nothing was committed');
  // again: nothing more happens
  assert.equal(setVersions(dir, profile, openRound(dir)).state, 'in place');
  assert.throws(() => setVersions(dir, profile, openRound(dir), { build: '9' }), /new release round/);
});

test('a file changed between showing and writing stops the writing', () => {
  const dir = makeApp();
  const round = start(dir);
  setVersions(dir, readProfile(dir), round, { check: true });
  writeFileSync(path.join(dir, 'app.json'), read(dir, 'app.json').replace('Sample', 'Other'));
  assert.throws(() => setVersions(dir, readProfile(dir), openRound(dir)), /show these edits first/);
});

test('build numbers only go up, past earlier rounds as well', () => {
  const dir = makeApp();
  const profile = readProfile(dir);
  for (const build of ['6', '5', '0', 'x', '7.1']) assert.throws(() => setVersions(dir, profile, openOr(dir), { check: true, build }), /only go up|not a build number|one whole number/, build);
  versionedFrom(dir);
  closeRound(dir, openRound(dir), { as: 'stopped', why: 'a bug' });
  git(dir, 'checkout', '-q', '--', 'app.json');
  assert.deepEqual(setVersions(dir, profile, start(dir), { check: true }).builds, { apple: '8', play: '8' });
  assert.ok(compareBuilds('1.10', '1.9') > 0 && compareBuilds('2', '2.0.0') === 0);
});
const openOr = (dir) => { try { return openRound(dir); } catch { return start(dir); } };
function versionedFrom(dir) {
  setVersions(dir, readProfile(dir), openRound(dir), { check: true });
  setVersions(dir, readProfile(dir), openRound(dir));
}

test('a pattern must fit exactly one place, and one shared number serves both stores', () => {
  const spot = (pattern, holds) => ({ file: 'settings.txt', kind: 'regex', pattern, holds, store: 'both' });
  const text = 'bundleVersion: 1.1.0\ncode: 41\nother: 41\n';
  const app = (versionFiles) => makeApp({ files: { 'settings.txt': text }, change: (p) => { p.release = { ...RELEASE, versionFiles }; } });
  const good = app([spot('^bundleVersion: (\\S+)$', 'version'), spot('^code: (\\d+)$', 'build')]);
  const round = start(good);
  setVersions(good, readProfile(good), round, { check: true });
  assert.deepEqual(setVersions(good, readProfile(good), openRound(good)).builds, { apple: '42', play: '42' });
  assert.equal(read(good, 'settings.txt'), 'bundleVersion: 1.2.0\ncode: 42\nother: 41\n');
  for (const [pattern, why] of [[': (\\d+)$', /2 times/], ['nothing: (\\d+)', /0 times/], ['^code: \\d+$', /one group/], ['(', /not a valid one/]]) {
    const dir = app([spot('^bundleVersion: (\\S+)$', 'version'), spot(pattern, 'build')]);
    assert.throws(() => setVersions(dir, readProfile(dir), start(dir), { check: true }), why);
  }
  const none = app([spot('^bundleVersion: (\\S+)$', 'version')]);
  assert.throws(() => setVersions(none, readProfile(none), start(none), { check: true }), /does not say where the build number for Apple lives/);
});

test('the release block is checked in plain words, and the public track is not a value', () => {
  assert.deepEqual(releaseProblems(RELEASE), []);
  const wrong = (change) => releaseProblems({ ...RELEASE, ...change }).join();
  assert.match(wrong({ testers: { playTrack: 'production' } }), /never goes to the public track/);
  assert.match(wrong({ testers: { appleGroups: ['a,b'] } }), /without commas/);
  assert.match(wrong({ rollout: { steps: [5, 1] } }), /rising/);
  assert.match(wrong({ rollout: { maxCrashRate: 0 } }), /percentage/);
  assert.match(wrong({ versionFiles: [{ file: 'a', kind: 'json', key: 'b', store: 'both' }] }), /holds must be/);
  assert.throws(() => startRound('/nowhere', { ids: {} }, {}), /no "release" block/);
});

test('both stores are built, and the new artifacts are measured', async () => {
  const dir = makeApp();
  versioned(dir);
  const results = await buildRound(dir, readProfile(dir), openRound(dir));
  assert.deepEqual(results.map((r) => [r.store, r.state, r.file]), [['apple', 'built', 'out/app.ipa'], ['play', 'built', 'out/app.aab']]);
  const { data } = openRound(dir);
  assert.match(data.artifacts.play.sha256, /^[0-9a-f]{64}$/);
  assert.match(read(dir, results[0].log), /built/);
});

test('a build that fails, hangs, writes nothing new or also uploads is a failure', async () => {
  const cases = [
    ['echo "no good" >&2; exit 3', 'ended with 3'],
    ['true', 'wrote no new'],
    ['mkdir -p out; echo a > out/a.aab; echo b > out/b.aab', 'wrote 2 files'],
    ['sleep 30 & sleep 30', 'stopped (over 0.005 minutes)'],
  ];
  for (const [command, why] of cases) {
    const dir = makeApp({ change: (p) => { p.release = { ...RELEASE, build: { play: command } }; } });
    mkdirSync(path.join(dir, 'out'));
    writeFileSync(path.join(dir, 'out/old.aab'), 'from before');
    versioned(dir);
    const [result] = await buildRound(dir, readProfile(dir), openRound(dir), { store: 'play', minutes: 0.005 });
    assert.equal(result.state, 'failed');
    assert.ok(result.why.includes(why), result.why);
    assert.equal(openRound(dir).data.artifacts.play, undefined);
  }
  const dir = makeApp({ change: (p) => { p.release = { ...RELEASE, build: { play: 'eas build && eas submit' } }; } });
  versioned(dir);
  await assert.rejects(buildRound(dir, readProfile(dir), openRound(dir), { store: 'play' }), /may only build/);
});

test('a source that is not the named commit any more is not built', async () => {
  const dir = makeApp();
  await assert.rejects(buildRound(dir, readProfile(dir), start(dir)), /run sl-release version first/);
  setVersions(dir, readProfile(dir), openRound(dir), { check: true });
  setVersions(dir, readProfile(dir), openRound(dir));
  // the owner may commit the version edit
  git(dir, 'commit', '-qam', 'version');
  await buildRound(dir, readProfile(dir), openRound(dir), { store: 'apple' });
  writeFileSync(path.join(dir, 'build.mjs'), 'changed');
  await assert.rejects(buildRound(dir, readProfile(dir), openRound(dir)), /not the commit of this release any more: build\.mjs/);
});

test('key-like text is taken out of the log and of what is said', async () => {
  process.env.TEST_SIGNING_PASSWORD = 'hunter2hunter2';
  const command = 'echo "-----BEGIN PRIVATE KEY-----"; echo QUJDREVG; echo "-----END PRIVATE KEY----- after"; '
    + 'echo "storePassword=abc123 ok"; echo "jarsigner -storepass topsecret1 x.aab"; echo "using $TEST_SIGNING_PASSWORD"; '
    + 'echo "https://me:pw12345@host/x"; exit 1';
  const dir = makeApp({ change: (p) => { p.release = { ...RELEASE, build: { play: command } }; } });
  versioned(dir);
  const [result] = await buildRound(dir, readProfile(dir), openRound(dir), { store: 'play' });
  delete process.env.TEST_SIGNING_PASSWORD;
  const said = result.said.join('\n') + read(dir, result.log);
  for (const secret of ['QUJDREVG', 'abc123', 'topsecret1', 'hunter2', 'pw12345']) assert.ok(!said.includes(secret), secret);
  assert.match(said, /after/);
  assert.equal(makeScrubber({})('Compiled 12 files: ok'), 'Compiled 12 files: ok');
});
