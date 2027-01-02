import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { askState, editAsk, markAsk } from '../lib/desk.mjs';
import { unfinished } from '../lib/once.mjs';
import { buildRound } from '../lib/release/build.mjs';
import { checkRound } from '../lib/release/check.mjs';
import { LANES, LANES_DIR, checkLane, laneArgs } from '../lib/release/fastlane.mjs';
import { dirOf, openRound, startRound } from '../lib/release/round.mjs';
import { askId, askTesters, sendTesters } from '../lib/release/testers.mjs';
import { setVersions } from '../lib/release/version.mjs';
import { makeApp, readProfile, writeProfile } from './fixtures/release/app.mjs';
import { LIVE, SECRETS, fakeFetch, tools } from './fixtures/release/live.mjs';
import { tmpDir } from './helpers.mjs';

const FASTFILE = path.join(LANES_DIR, 'fastlane', 'Fastfile');
const RUN_LANE = fileURLToPath(new URL('./fixtures/release/run-lane.rb', import.meta.url));

let template;
before(async () => {
  template = makeApp();
  const profile = readProfile(template);
  const { round } = startRound(template, profile, { commit: 'HEAD', version: '1.2.0' });
  setVersions(template, profile, round, { check: true });
  setVersions(template, profile, openRound(template));
  await buildRound(template, profile, openRound(template));
  assert.equal((await checkRound(template, profile, openRound(template), { today: '2027-01-01' })).ok, true);
});

// A checked release, asked and marked the way the desk page marks.
function app({ change = () => {}, ask = { notes: 'Try the new level' }, mark = ['apple', 'play'] } = {}) {
  const dir = path.join(tmpDir(), 'app');
  cpSync(template, dir, { recursive: true });
  writeProfile(dir, change);
  const round = openRound(dir);
  if (ask) askTesters(dir, readProfile(dir), round, ask);
  for (const store of ask ? mark : []) markAsk(dir, askId(round, store), { state: 'ok' });
  return { dir, round, send: (more) => sendTesters(dir, readProfile(dir), round, more) };
}
const GROUPS = { match: '/betaGroups', body: { data: [
  { attributes: { name: 'Team', isInternalGroup: true } }, { attributes: { name: 'Everyone', isInternalGroup: true, hasAccessToAllBuilds: true } },
  { attributes: { name: 'Public', isInternalGroup: false } },
] } };
const APPS = { match: '/v1/apps?', body: { data: [{ id: '1', attributes: { bundleId: 'com.example.sample.more' } }, { id: '9', attributes: { bundleId: 'com.example.sample' } }] } };
const QUIET = [APPS, GROUPS, { match: '/releases', body: { releases: [] } }];
const option = (args, name) => args.find((a) => a.startsWith(`${name}:`))?.slice(name.length + 1);
const states = (r) => r.stores.map((s) => [s.store, s.state]);

test('the ask names version, build, hash, groups and what was not checked', () => {
  const { dir, round } = app();
  const { ask } = askState(dir, askId(round, 'apple'));
  const text = JSON.stringify(ask.facts);
  for (const part of ['1.2.0', '"7"', round.data.artifacts.apple.sha256, 'Team', 'rehearsal', 'External review']) assert.ok(text.includes(part), part);
  assert.equal(ask.text, 'Try the new level');
  assert.match(JSON.stringify(askState(dir, askId(round, 'play')).ask.facts), /testing track: internal/);
});

test('without an approval nothing is sent, in either mode', async () => {
  for (const change of [() => {}, LIVE]) {
    const { send } = app({ change, mark: [] });
    const t = tools();
    const f = fakeFetch([]);
    const result = await send({ ...t.bins, fetchImpl: f.fetchImpl });
    assert.deepEqual(states(result), [['apple', 'failed'], ['play', 'failed']]);
    assert.match(result.stores[0].why, /has not approved/);
    assert.deepEqual([t.lanes(), f.calls], [[], []]);
  }
});

test('a rehearsal says exactly what would be sent, reads no key and starts nothing', async () => {
  const { dir, send } = app();
  const t = tools();
  const result = await send(t.bins);
  assert.deepEqual([result.mode, states(result)], ['rehearsal', [['apple', 'rehearsed'], ['play', 'rehearsed']]]);
  const { stores: [apple, play] } = JSON.parse(readFileSync(path.join(dir, result.wouldSend), 'utf8'));
  assert.deepEqual(['groups', 'build_number', 'submit_beta_review', 'distribute_external'].map((k) => option(apple.args, k)), ['Team', '7', 'false', 'false']);
  assert.deepEqual(['track', 'release_status', 'validate_only'].map((k) => option(play.args, k)), ['internal', 'completed', 'false']);
  assert.deepEqual(t.lanes(), []);
  assert.ok(!existsSync(path.join(dir, 'store/desk/ledger')), 'a rehearsal uses up nothing');
});

test('a live run sends each store once, with the key lent and taken back', async () => {
  const { dir, round, send } = app({ change: LIVE });
  const t = tools();
  const f = fakeFetch(QUIET);
  const result = await send({ ...t.bins, fetchImpl: f.fetchImpl });
  assert.deepEqual(states(result), [['apple', 'sent'], ['play', 'sent']], JSON.stringify(result));
  assert.deepEqual(t.lanes().map((c) => [c.args[0], option(c.args, 'validate_only')]), [['apple_testers', undefined], ['play_testers', 'true'], ['play_testers', 'false']]);
  assert.ok(t.lanes().every((c) => c.keyMode === 0o600 && !existsSync(c.keyFile)));
  assert.equal(f.writes().length, 0);
  // again, and once more after the round forgot about it
  await send({ ...t.bins, fetchImpl: f.fetchImpl });
  assert.equal(t.lanes().filter((c) => c.args[0] === 'apple_testers' || option(c.args, 'validate_only') === 'false').length, 2);
  assert.ok(!existsSync(path.join(dirOf(dir, round), 'send', 'apple')));
  for (const file of readdirSync(path.join(dir, 'store'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())) {
    const text = readFileSync(path.join(file.parentPath, file.name), 'utf8');
    for (const secret of SECRETS) assert.ok(!text.includes(secret), file.name);
  }
});

test('an upload whose end is not known is never tried again', async () => {
  const { dir, send } = app({ change: LIVE });
  for (const fake of [{ failOn: '^apple_testers' }, { says: 'hm' }]) {
    const t = tools(fake);
    const first = await send({ ...t.bins, store: 'apple', fetchImpl: fakeFetch(QUIET).fetchImpl });
    assert.equal(first.stores[0].state, 'failed');
    assert.equal(unfinished(dir).length, 1);
    const good = tools();
    const second = await send({ ...good.bins, store: 'apple', fetchImpl: fakeFetch(QUIET).fetchImpl });
    assert.match(second.stores[0].why, /result is not known/);
    assert.deepEqual(good.lanes(), []);
  }
});

test('a fastlane that hangs is stopped, its key is gone and the upload counts as unknown', async () => {
  const { dir, send } = app({ change: LIVE });
  const t = tools({ hangOn: '^apple_testers' });
  const result = await send({ ...t.bins, store: 'apple', timeoutMs: 1000, fetchImpl: fakeFetch(QUIET).fetchImpl });
  assert.match(result.stores[0].why, /was stopped \(SIGKILL\)/);
  assert.ok(!existsSync(t.lanes()[0].keyFile));
  assert.equal(unfinished(dir).length, 1);
});

test('what certainly did not happen may be tried again', async () => {
  const { dir, send } = app({ change: LIVE });
  const f = fakeFetch(QUIET);
  const missing = await send({ ...tools().bins, fastlaneBin: '/no/such/fastlane', store: 'apple', fetchImpl: f.fetchImpl });
  assert.match(missing.stores[0].why, /could not run/);
  const refused = await send({ ...tools({ failOn: 'validate_only:true', says: 'Only releases with status draft may be created on draft app.' }).bins, store: 'play', fetchImpl: f.fetchImpl });
  assert.match(refused.stores[0].why, /by hand in Play Console/);
  assert.deepEqual(unfinished(dir), []);
  assert.deepEqual(states(await send({ ...tools().bins, fetchImpl: f.fetchImpl })), [['apple', 'sent'], ['play', 'sent']]);
});

test('a review that is going on, or a release that waits to be sent, is not disturbed', async () => {
  for (const state of ['IN_REVIEW', 'NOT_SENT_FOR_REVIEW']) {
    const { send } = app({ change: LIVE });
    const t = tools();
    const f = fakeFetch([{ match: '/production/releases', body: { releases: [{ releaseLifecycleState: `RELEASE_LIFECYCLE_STATE_${state}` }] } }, ...QUIET]);
    const result = await send({ ...t.bins, store: 'play', fetchImpl: f.fetchImpl });
    assert.match(result.stores[0].why, /on the production track/);
    assert.deepEqual(t.lanes(), []);
  }
});

test('an external or unknown TestFlight group stops the upload, unless the external review was approved', async () => {
  for (const [groups, external, want] of [[['Public'], false, /external review, which was not asked for/], [['Nobody'], false, /no group called "Nobody"/], [['Team'], true, /none of the groups is external/]]) {
    const { send } = app({ change: (p) => { LIVE(p); p.release.testers.appleGroups = groups; }, ask: { notes: 'Try it', external } });
    const t = tools();
    const result = await send({ ...t.bins, store: 'apple', fetchImpl: fakeFetch(QUIET).fetchImpl });
    assert.match(result.stores[0].why, want);
    assert.deepEqual(t.lanes(), []);
  }
  const { send } = app({ change: (p) => { LIVE(p); p.release.testers.appleGroups = ['Public', 'Everyone']; }, ask: { notes: 'Try it', external: true } });
  const t = tools();
  assert.deepEqual(states(await send({ ...t.bins, store: 'apple', fetchImpl: fakeFetch(QUIET).fetchImpl })), [['apple', 'sent']]);
  const [{ args }] = t.lanes();
  assert.deepEqual([args[0], option(args, 'submit_beta_review'), option(args, 'groups')], ['apple_external_testers', 'true', 'Public']);
});

test('a file, a mode or a text that is not what was approved is not sent', async () => {
  const other = app({ change: LIVE });
  writeFileSync(path.join(other.dir, 'out/app.ipa'), 'another file');
  const t = tools();
  assert.match((await other.send({ ...t.bins, store: 'apple', fetchImpl: fakeFetch(QUIET).fetchImpl })).stores[0].why, /changed after it was approved/);
  const mode = app();
  writeProfile(mode.dir, LIVE);
  assert.match((await mode.send({ ...t.bins, fetchImpl: fakeFetch(QUIET).fetchImpl })).stores[0].why, /approved a rehearsal/);
  const text = app({ change: LIVE });
  editAsk(text.dir, askId(text.round, 'apple'), 'a <b> c');
  markAsk(text.dir, askId(text.round, 'apple'), { state: 'ok' });
  assert.match((await text.send({ ...t.bins, store: 'apple', fetchImpl: fakeFetch(QUIET).fetchImpl })).stores[0].why, /takes no "<"/);
  assert.deepEqual(t.lanes(), []);
});

test('an unchecked, failed or unnamed release cannot be asked', () => {
  const { dir, round } = app({ ask: null });
  const ask = (data, options) => askTesters(dir, readProfile(dir), { ...round, data: { ...round.data, ...data } }, options);
  assert.throws(() => ask({ check: null }), /not built and checked/);
  assert.throws(() => ask({ check: { ...round.data.check, print: 'x' } }), /built again after the check/);
  assert.throws(() => ask({ check: { ...round.data.check, ok: false } }), /check failed/);
  assert.throws(() => ask({}, { external: true }), /needs a text/);
  writeProfile(dir, (p) => { p.release.testers = {}; });
  assert.throws(() => ask({}), /has not named the TestFlight groups/);
});

test('no lane takes the public track, a promotion, a submission or an option it does not know', () => {
  const play = laneArgs('play_testers', { json_key: 'k', package_name: 'p', aab: 'a.aab', track: 'internal', validate_only: false });
  const apple = laneArgs('apple_testers', { api_key_path: 'k', ipa: 'a.ipa' });
  for (const track of ['production', 'PRODUCTION', 'wear:production', '', 'internal,production']) {
    assert.throws(() => checkLane(play.map((a) => a.replace('track:internal', `track:${track}`))), /testing track|missing/, track);
  }
  for (const extra of ['track_promote_to:production', 'rollout:0.5', 'metadata_path:x', 'track:beta']) assert.throws(() => checkLane([...play, extra]), /may not give|twice/, extra);
  for (const [from, to] of [['submit_beta_review:false', 'submit_beta_review:true'], ['expire_previous_builds:false', 'expire_previous_builds:true']]) {
    assert.throws(() => checkLane(apple.map((a) => a.replace(from, to))), /must give/);
  }
  for (const args of [play, apple]) for (const pinned of Object.keys(LANES[args[0]].pinned)) assert.throws(() => checkLane(args.filter((a) => !a.startsWith(`${pinned}:`))), /must give/);
  assert.throws(() => checkLane(['deliver', 'submit_build']), /may not run/);
  assert.throws(() => checkLane(['apple_testers', '--ipa=x']), /not an option/);
});

test('the Fastfile holds the same pinned options', () => {
  const text = readFileSync(FASTFILE, 'utf8');
  const table = (name) => {
    const block = new RegExp(`${name} = (?:PINNED_APPLE_TESTERS\\.merge\\(|\\{)([\\s\\S]*?)[})]\\.freeze`).exec(text)[1];
    return Object.fromEntries([...block.matchAll(/^ {2}([a-z_]+): (true|false|'[^']+')/gm)].map(([, k, v]) => [k, v === 'true' ? true : v === 'false' ? false : v.slice(1, -1)]));
  };
  assert.deepEqual(table('PINNED_APPLE_TESTERS'), LANES.apple_testers.pinned);
  assert.deepEqual({ ...table('PINNED_APPLE_TESTERS'), ...table('PINNED_APPLE_EXTERNAL_TESTERS') }, LANES.apple_external_testers.pinned);
  assert.deepEqual(table('PINNED_PLAY_TESTERS'), LANES.play_testers.pinned);
  for (const [name, lane] of [['GIVEN_APPLE_TESTERS', 'apple_testers'], ['GIVEN_PLAY_TESTERS', 'play_testers']]) {
    assert.deepEqual(new RegExp(`${name} = %i\\[(.*?)\\]`).exec(text)[1].split(' '), LANES[lane].given);
  }
});

const noRuby = spawnSync('ruby', ['-v']).error ? 'there is no Ruby on this machine' : false;
test('the lanes refuse a wrong call themselves', { skip: noRuby }, () => {
  const run = (args) => spawnSync('ruby', [RUN_LANE, FASTFILE, ...args], { encoding: 'utf8' });
  const calls = {
    play_testers: laneArgs('play_testers', { json_key: 'k', package_name: 'p', aab: 'a.aab', track: 'internal', validate_only: false }),
    apple_testers: laneArgs('apple_testers', { api_key_path: 'k', ipa: 'a.ipa', groups: 'Team' }),
    apple_external_testers: laneArgs('apple_external_testers', { api_key_path: 'k', ipa: 'a.ipa', groups: 'Public', changelog: 'Try it' }),
  };
  for (const [name, args] of Object.entries(calls)) {
    const ran = run(args);
    assert.equal(ran.status, 0, ran.stderr);
    for (const pinned of Object.keys(LANES[name].pinned)) assert.equal(run(args.filter((a) => !a.startsWith(`${pinned}:`))).status, 1, pinned);
    assert.match(run([...args, 'track_promote_to:production']).stderr, /not allowed here/);
  }
  assert.match(run(calls.play_testers.map((a) => a.replace('internal', 'production'))).stderr, /must be one of/);
});
