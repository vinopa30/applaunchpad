import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { askState, markAsk } from '../lib/desk.mjs';
import { unfinished } from '../lib/once.mjs';
import { askResume, askRollout, crashOf, resumeRollout, rolloutAskId, stepRollout } from '../lib/release/rollout.mjs';
import { openRound, startRound, update } from '../lib/release/round.mjs';
import { putNumbers } from '../lib/stats.mjs';
import { makeApp, readProfile, writeProfile } from './fixtures/release/app.mjs';
import { LIVE, fakeFetch, tools } from './fixtures/release/live.mjs';
import { tmpDir } from './helpers.mjs';

const HOUR = 3600000;
const T0 = Date.parse('2027-01-10T12:00:00Z');
const at = (hours) => T0 + hours * HOUR;

// A release on its way out. The public track is a small stand-in that keeps what is committed.
function out({ stores = 'play', change = () => {}, steps = [1, 5, 20, 50, 100], approve = true, track, apple } = {}) {
  const dir = makeApp({ change: (p) => { LIVE(p); p.release.rollout = { steps }; change(p); } });
  const root = tmpDir();
  const { round } = startRound(dir, readProfile(dir), { commit: 'HEAD', version: '1.2.0', stores });
  update(dir, round, { data: { builds: { apple: '7', play: '7' } } });
  const store = { releases: track ?? [{ name: '1.2.0', versionCodes: ['7'], status: 'inProgress', userFraction: 0.01 }, { versionCodes: ['6'], status: 'completed' }], saved: null, commits: 0, phased: apple ?? { state: 'ACTIVE' } };
  const answers = [];
  const base = fakeFetch([]);
  const fetchImpl = async (url, options = {}) => {
    const address = decodeURIComponent(String(url));
    const method = options.method ?? 'GET';
    if (address.includes('oauth2')) return base.fetchImpl(url, options);
    const special = answers.find((a) => a.method === method && address.includes(a.match));
    if (special?.lost) throw new TypeError('fetch failed');
    if (special) return Response.json(special.body ?? {}, { status: special.status ?? 200 });
    store.calls = [...(store.calls ?? []), `${method} ${address}`];
    if (address.endsWith('/edits')) return Response.json({ id: 'e1' });
    if (address.endsWith('/edits/e1/tracks/production')) {
      if (method === 'PUT') store.saved = JSON.parse(options.body).releases;
      return Response.json({ releases: store.releases });
    }
    if (address.includes(':commit')) {
      assert.match(address, /changesInReviewBehavior=ERROR_IF_IN_REVIEW/);
      const changed = store.saved[0];
      store.releases = [changed, ...store.releases.filter((r) => r.versionCodes[0] !== changed.versionCodes[0])];
      store.commits += 1;
      return Response.json({});
    }
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (address.includes('/releases')) return Response.json({ releases: store.waiting ?? [] });
    if (address.includes('/v1/apps?')) return Response.json({ data: [{ id: '9', attributes: { bundleId: 'com.example.sample' } }] });
    if (address.includes('/appStoreVersions?')) {
      return Response.json({
        data: [{ id: 'v', attributes: { versionString: '1.2.0', appVersionState: 'READY_FOR_DISTRIBUTION' }, relationships: { appStoreVersionPhasedRelease: { data: { id: 'p' } } } }],
        included: [{ type: 'appStoreVersionPhasedReleases', id: 'p', attributes: { phasedReleaseState: store.phased.state, currentDayNumber: 3 } }],
      });
    }
    if (method === 'PATCH' && address.endsWith('/appStoreVersionPhasedReleases/p')) {
      store.phased.state = JSON.parse(options.body).data.attributes.phasedReleaseState;
      return Response.json({});
    }
    throw new Error(`unexpected ${method} ${address}`);
  };
  const t = tools();
  const profile = () => readProfile(dir);
  const ask = (options = {}) => {
    askRollout(dir, profile(), openRound(dir), { root, ...options });
    markAsk(dir, rolloutAskId(round), { state: 'ok' });
  };
  if (approve) ask();
  const crash = (date, percent, { version = '7', on = 'play' } = {}) => putNumbers('sample-app', date, [{ metric: 'crash.rate', value: percent / 100, dims: { store: on, version }, source: on, asOf: `${date}T20:00:00Z` }], { root });
  const step = async (now) => (await stepRollout(dir, profile(), openRound(dir), { now, root, ...t.bins, fetchImpl }));
  return { dir, root, round, store, answers, ask, crash, profile, tools: { ...t.bins, fetchImpl, root }, step: async (now) => (await step(now)).stores[0], all: step };
}
const share = (s) => s.store.releases[0].userFraction;

test('it goes one step, after the hours and on healthy numbers for this build, and a second call does nothing', async () => {
  const s = out();
  assert.match((await s.step(at(0))).why, /hours count from here/);
  s.crash('2027-01-11', 0.3);
  assert.match((await s.step(at(23))).why, /23 of 24 hours/);
  const done = await s.step(at(30));
  assert.deepEqual([done.did, done.from, done.percent, share(s), s.store.commits], ['stepped', 1, 5, 0.05, 1]);
  assert.deepEqual(s.store.saved.length, 1);
  for (const hours of [30, 31]) assert.equal((await s.step(at(hours))).did, 'held');
  assert.equal(s.store.commits, 1);
  // two at the same moment: one change
  s.crash('2027-01-13', 0.3);
  const both = await Promise.all([s.step(at(80)), s.step(at(80))]);
  assert.equal(both.filter((r) => r.did === 'stepped').length, 1);
  assert.deepEqual([share(s), s.store.commits], [0.2, 2]);
});

test('missing, old or too early crash numbers hold it, and so do numbers of another build', async () => {
  const s = out();
  await s.step(at(0));
  assert.match((await s.step(at(30))).why, /no numbers is not good numbers/);
  s.crash('2027-01-11', 0.1, { version: '6' });
  assert.match((await s.step(at(30))).why, /no numbers is not good numbers/);
  s.crash('2027-01-10', 0.1);
  assert.match((await s.step(at(30))).why, /a whole day at 1% is needed/);
  s.crash('2027-01-11', 0.1);
  assert.match((await s.step(at(24 * 9))).why, /too old/);
  assert.equal(s.store.commits, 0);
});

test('a planted spike pauses at once, without hours and without a fresh mark', async () => {
  for (const approve of [true, false]) {
    const s = out({ approve });
    s.crash('2027-01-10', 1.2);
    const result = await s.step(at(0));
    assert.deepEqual([result.did, s.store.releases[0].status, share(s)], ['paused', 'halted', 0.01]);
    assert.match(result.why, /1\.2% on 2027-01-10, above 1\.09%/);
    const status = JSON.parse(readFileSync(path.join(s.dir, 'store/release/status.json'), 'utf8'));
    assert.equal(status.rollout.play.state, 'paused');
    // later good numbers do not start it again
    s.crash('2027-01-12', 0.1);
    assert.match((await s.step(at(72))).why, /needs the owner's yes/);
    assert.equal(s.store.commits, 1);
  }
});

test('a pause that does not go through is said loudly, and is tried again', async () => {
  const s = out();
  s.crash('2027-01-10', 3);
  s.answers.push({ method: 'POST', match: ':commit', lost: true });
  const bad = await s.step(at(0));
  assert.equal(bad.did, 'failed');
  assert.match(bad.why, /THE CRASH RATE IS 3%.*by hand now/);
  s.answers.length = 0;
  assert.equal((await s.step(at(1))).did, 'paused');
});

test('nothing is widened without the approval, or with one for something else', async () => {
  const s = out({ approve: false });
  s.crash('2027-01-11', 0.1);
  assert.match((await s.step(at(30))).why, /nothing called/);
  askRollout(s.dir, s.profile(), openRound(s.dir), { root: s.root });
  assert.match((await s.step(at(30))).why, /has not approved/);
  markAsk(s.dir, rolloutAskId(s.round), { state: 'ok' });
  update(s.dir, openRound(s.dir), { data: { builds: { play: '8' } } });
  s.store.releases[0].versionCodes = ['8'];
  assert.match((await s.step(at(30))).why, /for another build/);
  assert.equal(s.store.commits, 0);
});

test('an approval given for a rehearsal does not open the real thing', async () => {
  const s = out({ approve: false });
  writeProfile(s.dir, (p) => { p.live.rollout = false; });
  s.ask();
  writeProfile(s.dir, (p) => { p.live.rollout = true; });
  assert.match((await s.step(at(0))).why, /approved a rehearsal/);
});

test('it never goes beyond the approved steps', async () => {
  const s = out({ steps: [1, 5], track: [{ versionCodes: ['7'], status: 'inProgress', userFraction: 0.05 }] });
  s.crash('2027-01-11', 0);
  await s.step(at(0));
  assert.match((await s.step(at(30))).why, /approved plan ends at 5%/);
  // a longer plan in the profile is not an approved one
  writeProfile(s.dir, (p) => { p.release.rollout.steps = [1, 5, 50]; });
  assert.match((await s.step(at(30))).why, /approved plan ends at 5%/);
  assert.equal(s.store.commits, 0);
});

test('the last step finishes it, and a finished one is left alone', async () => {
  const s = out({ track: [{ versionCodes: ['7'], status: 'inProgress', userFraction: 0.5 }, { versionCodes: ['6'], status: 'completed' }] });
  await s.step(at(0));
  s.crash('2027-01-11', 0.2);
  assert.equal((await s.step(at(30))).state, 'finished');
  assert.deepEqual(s.store.saved, [{ versionCodes: ['7'], status: 'completed' }]);
  s.crash('2027-01-12', 9);
  const late = await s.step(at(60));
  assert.equal(late.did, 'finished');
  assert.match(late.why, /the owner decides in Play Console now/);
  assert.equal(s.store.commits, 1);
});

test('the first public release is never started here', async () => {
  for (const track of [[], [{ versionCodes: ['7'], status: 'draft' }], [{ versionCodes: ['6'], status: 'completed' }]]) {
    const s = out({ track });
    s.crash('2027-01-11', 0);
    const result = await s.step(at(30));
    assert.deepEqual([result.did, s.store.saved, s.store.commits], ['nothing', null, 0]);
    assert.match(result.why, /Submit starts it/);
  }
});

test('a lost answer is never made again; a clear refusal may be', async () => {
  const s = out();
  await s.step(at(0));
  s.crash('2027-01-11', 0.1);
  s.answers.push({ method: 'POST', match: ':commit', status: 400 });
  assert.equal((await s.step(at(30))).did, 'failed');
  assert.deepEqual(unfinished(s.dir), []);
  s.answers[0] = { method: 'POST', match: ':commit', lost: true };
  assert.equal((await s.step(at(30))).did, 'failed');
  s.answers.length = 0;
  assert.match((await s.step(at(30))).why, /result is not known/);
  assert.equal(s.store.commits, 0);
});

test('a review that is going on holds the step', async () => {
  const s = out();
  await s.step(at(0));
  s.crash('2027-01-11', 0.1);
  s.store.waiting = [{ releaseLifecycleState: 'RELEASE_LIFECYCLE_STATE_IN_REVIEW', activeArtifacts: [] }];
  assert.match((await s.step(at(30))).why, /would cancel that review/);
  assert.equal(s.store.commits, 0);
});

test('the limit is the larger of the line and twice the rate before, and is fixed by the approval', async () => {
  const s = out({ approve: false });
  s.crash('2027-01-09', 0.8, { version: '6' });
  s.ask({ previous: '6' });
  assert.match(JSON.stringify(askState(s.dir, rolloutAskId(s.round)).ask.facts), /1\.6% \(the larger of 1\.09% and twice/);
  s.crash('2027-01-10', 1.5);
  assert.notEqual((await s.step(at(0))).did, 'paused');
  s.crash('2027-01-11', 1.7);
  assert.equal((await s.step(at(1))).did, 'paused');
  assert.equal(crashOf(s.profile(), 'play', { version: '9.9.9', build: '99' }, { root: s.root }), null);
});

test('a paused rollout goes on only by its own approval, and a newer spike forbids it', async () => {
  const s = out();
  assert.throws(() => askResume(s.dir, s.profile(), openRound(s.dir), { store: 'play', why: 'fixed', root: s.root }), /did not show/);
  s.crash('2027-01-10', 2);
  await s.step(at(0));
  const resume = () => resumeRollout(s.dir, s.profile(), openRound(s.dir), { store: 'play', now: at(5), ...s.tools });
  await assert.rejects(resume(), /nothing called/);
  const id = askResume(s.dir, s.profile(), openRound(s.dir), { store: 'play', why: 'a server fault, now mended', root: s.root });
  await assert.rejects(resume(), /has not approved/);
  markAsk(s.dir, id, { state: 'ok' });
  s.crash('2027-01-11', 2);
  await assert.rejects(resume(), /it stays paused/);
  s.crash('2027-01-11', 0.1);
  assert.equal((await resume()).did, 'resumed');
  assert.deepEqual([s.store.releases[0].status, share(s)], ['inProgress', 0.01]);
  // one approval, one resume
  await assert.rejects(resume(), /nothing called/);
  assert.equal((await s.step(at(6))).did, 'held');
  s.crash('2027-01-12', 2);
  assert.equal((await s.step(at(7))).did, 'paused');
});

test('Apple\'s phased release is only paused and resumed', async () => {
  const s = out({ stores: 'apple' });
  const quiet = await s.step(at(0));
  assert.equal(quiet.did, 'held');
  assert.match(quiet.why, /by itself \(day 3 of 7\).*a spike would not be seen here/);
  s.crash('2027-01-10', 2, { on: 'apple' });
  assert.equal((await s.step(at(1))).did, 'paused');
  assert.equal(s.store.phased.state, 'PAUSED');
  const id = askResume(s.dir, s.profile(), openRound(s.dir), { store: 'apple', why: 'looked at', root: s.root });
  markAsk(s.dir, id, { state: 'ok' });
  await resumeRollout(s.dir, s.profile(), openRound(s.dir), { store: 'apple', now: at(2), ...s.tools });
  assert.equal(s.store.phased.state, 'ACTIVE');
});

test('a rehearsal shows the requests, and one without recordings says so', async () => {
  const dir = makeApp();
  const root = tmpDir();
  const { round } = startRound(dir, readProfile(dir), { commit: 'HEAD', version: '1.2.0', stores: 'play' });
  update(dir, round, { data: { builds: { play: '7' } } });
  askRollout(dir, readProfile(dir), openRound(dir), { root });
  markAsk(dir, rolloutAskId(round), { state: 'ok' });
  const recorded = JSON.parse(readFileSync(new URL('./fixtures/release/answers.json', import.meta.url), 'utf8'));
  const step = (now, more = { recorded }) => stepRollout(dir, readProfile(dir), openRound(dir), { now, root, ...more });
  assert.match((await step(at(0), {})).stores[0].why, /no recorded answers/);
  await step(at(0));
  putNumbers('sample-app', '2027-01-11', [{ metric: 'crash.rate', value: 0.001, dims: { store: 'play', version: '7' }, source: 'play', asOf: '2027-01-11T20:00:00Z' }], { root });
  const result = await step(at(30));
  assert.deepEqual([result.mode, result.stores[0].did, result.stores[0].percent], ['rehearsal', 'stepped', 5]);
  const { requests } = JSON.parse(readFileSync(path.join(dir, result.wouldSend), 'utf8'));
  assert.deepEqual(requests.map((r) => r.method), ['POST', 'PUT', 'POST']);
  assert.equal(requests[1].body.releases[0].userFraction, 0.05);
  assert.ok(!existsSync(path.join(dir, 'store/desk/ledger')));
});
