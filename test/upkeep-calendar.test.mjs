import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { addEntry, list } from '../lib/learnings.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { DEADLINES, buildCalendar, readCalendar, writeCalendar } from '../lib/upkeep/calendar.mjs';
import { proposeLearnings, startLearnings } from '../lib/upkeep/learn.mjs';
import { recordDate } from '../lib/upkeep/settings.mjs';
import { ANSWERS, makeApp } from './fixtures/upkeep/app.mjs';
import { tmpDir } from './helpers.mjs';

const BIN = fileURLToPath(new URL('../bin/sl-upkeep.mjs', import.meta.url));
const CERT = readFileSync(new URL('./fixtures/upkeep/distribution-cert.pem', import.meta.url), 'utf8');
const TODAY = '2027-01-01';
const run = (dir, ...args) => spawnSync(process.execPath, [BIN, ...args, '--dir', dir], { encoding: 'utf8' });
const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));
const mac = (profiles = []) => ({ identities: '  1) 4AC2A00E09DD48800CEEDC0F825FBF9709326A02 "Apple Distribution: Sample Owner (TEAMID0000)"\n', certificates: CERT, profiles });
const site = { domain: 'play.sample.test' };

test('nothing readable: every row says "not known" and none of them is ok', async () => {
  const { dir, profile } = makeApp({ site, posting: { timezone: 'UTC' } });
  const { rows } = await buildCalendar(dir, profile, { today: TODAY });
  const typed = ['apple-membership', 'apple-agreement', 'scheduler', 'apple-certificates', 'apple-profiles', 'mac-signing', 'domain-play-sample-test'];
  for (const id of typed) {
    const row = byId(rows)[id];
    assert.equal(row.value, 'not known', id);
    assert.equal(row.known, false);
    assert.notEqual(row.level, 'ok');
    assert.equal('on' in row, false);
  }
  assert.ok(rows.every((r) => ['ok', 'soon', 'late'].includes(r.level) && r.title && r.value && r.note));
});

test('the account, this Mac and the registry fill their rows; a renewed one replaces the lapsed one', async () => {
  const { dir, profile } = makeApp({ site }, { answers: ANSWERS, mac: mac() });
  const { rows } = await buildCalendar(dir, profile, { today: TODAY });
  const row = byId(rows);
  assert.deepEqual([row['apple-cert-distribution'].on, row['apple-cert-distribution'].level], ['2027-11-30', 'ok']);
  // from the second page
  assert.deepEqual([row['apple-cert-ios-development'].level, row['apple-cert-ios-development'].value], ['late', '2026-12-20 (12 days ago)']);
  assert.deepEqual([row['apple-profile-ios-app-store-com-example-sampleapp'].on, row['apple-profile-ios-app-store-com-example-sampleapp'].level], ['2027-01-20', 'soon']);
  // only an invalid one is left of this kind
  assert.equal(row['apple-profile-ios-app-adhoc-com-example-sampleapp'].level, 'late');
  // another app's profile is not this app's business
  assert.ok(!rows.some((r) => /sampleapptwo/.test(r.id)));
  assert.equal(row['mac-cert-apple-distribution'].on, '2027-04-12');
  assert.match(row['domain-play-sample-test'].title, /^Domain sample\.test$/);
  assert.match(row['domain-play-sample-test'].note, /Within 7 days/);
  // the certificate carries the owner's name and team, and the calendar lies in the app's repo
  assert.doesNotMatch(JSON.stringify(rows), /Sample Owner|TEAMID0000/);
});

test('levels turn on the right day', async () => {
  const at = async (on) => {
    const { dir, profile } = makeApp({ upkeep: { dates: [{ what: 'Music licence', on, breaks: 'the trailer', source: 'invoice' }] } });
    return byId((await buildCalendar(dir, profile, { today: '2028-02-01' })).rows)['music-licence'];
  };
  assert.equal((await at('2028-01-31')).level, 'late');
  assert.deepEqual([(await at('2028-02-01')).level, (await at('2028-02-01')).value], ['soon', '2028-02-01 (today)']);
  assert.match((await at('2028-02-08')).note, /Within 7 days/);
  assert.match((await at('2028-02-09')).note, /Within 30 days/);
  assert.deepEqual([(await at('2028-03-02')).level, (await at('2028-03-02')).days], ['soon', 30]); // over 29 February
  assert.equal((await at('2028-03-03')).level, 'ok');
});

test('a registry that moved the date on by itself is not taken as paid', async () => {
  const answers = structuredClone(ANSWERS);
  Object.assign(answers.at(-1).body, { status: ['auto renew period'], events: [{ eventAction: 'expiration', eventDate: '2028-01-05T00:00:00Z' }] });
  const { dir, profile } = makeApp({ site }, { answers });
  const row = byId((await buildCalendar(dir, profile, { today: TODAY })).rows)['domain-play-sample-test'];
  assert.equal(row.level, 'soon');
  assert.match(row.note, /check at the registrar that it is paid/);
});

test('Vercel and the registry together: the earlier date, and whether it renews itself', async () => {
  const answers = [{ url: 'https://api.vercel.com/v5/domains/sample.test', body: { domain: { expiresAt: Date.parse('2027-01-03T00:00:00Z'), renew: false } } }, ...ANSWERS];
  const { dir, profile } = makeApp({ site }, { answers, vercel: true });
  const row = byId((await buildCalendar(dir, profile, { today: TODAY })).rows)['domain-play-sample-test'];
  assert.equal(row.on, '2027-01-03');
  assert.match(row.note, /renewal is off/);
});

test('a reading that fails keeps last week\'s date with its day, and is "not known" after that', async () => {
  const { dir, profile } = makeApp({ site }, { answers: ANSWERS });
  await writeCalendar(dir, profile, { today: TODAY });
  rmSync(path.join(dir, 'store', 'fixture-upkeep.json'));
  await writeCalendar(dir, profile, { today: '2027-01-04' });
  let row = byId(readCalendar(dir));
  assert.deepEqual([row['apple-cert-distribution'].on, row['apple-cert-distribution'].readOn], ['2027-11-30', TODAY]);
  assert.match(row['apple-cert-distribution'].note, /Could not be read today .* read on 2027-01-01/);
  assert.equal(row['apple-profile-ios-app-adhoc-com-example-sampleapp'].level, 'late', 'an invalid profile stays late');
  await writeCalendar(dir, profile, { today: '2027-01-09' });
  row = byId(readCalendar(dir));
  assert.equal(row['apple-cert-distribution'], undefined);
  assert.equal(row['apple-certificates'].known, false);
});

test('store deadlines: late once passed until the app meets them; an expected one is called that; an old list says so', async () => {
  const { dir, profile } = makeApp();
  const rows = async (today) => byId((await buildCalendar(dir, loadProfile(dir), { today })).rows);
  assert.equal((await rows(TODAY))['play-target-2026'].level, 'late');
  assert.match((await rows(TODAY))['play-target-2027'].value, /^expected 2027-08-31/);
  assert.equal((await rows(TODAY))['store-deadlines'], undefined);
  recordDate(dir, { what: 'play-target-2026', value: 'done', on: TODAY });
  assert.deepEqual([(await rows(TODAY))['play-target-2026'].level, (await rows(TODAY))['play-target-2026'].value], ['ok', 'done']);
  const later = await rows('2027-09-15');
  assert.equal(later['store-deadlines'].known, false);
  assert.equal(later['play-target-2027'].known, false, 'an expected day that passed was never confirmed');
  const tablet = { ...profile, devices: { ...profile.devices, apple: ['tablet'], play: [] } };
  const ids = (await buildCalendar(dir, tablet, { today: TODAY })).rows.map((r) => r.id);
  assert.ok(!ids.includes('apple-duo-screenshots-2027') && !ids.includes('play-target-2026') && ids.includes('apple-sdk-2027'));
  for (const d of DEADLINES.entries) assert.match(d.source, /^https:\/\/(developer\.apple\.com|support\.google\.com)\//);
});

test('a live reading sends only GETs, to the named hosts, and never shows the key', async () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const secret = JSON.stringify({ key_id: 'KID', issuer_id: 'ISS', key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  const tools = tmpDir();
  writeFileSync(path.join(tools, 'secret'), secret);
  writeFileSync(path.join(tools, 'cert.pem'), CERT);
  writeFileSync(path.join(tools, 'security'), `#!/bin/sh
here=$(dirname "$0")
echo "$1" >> "$here/asked"
case "$1" in
  find-generic-password) cat "$here/secret" ;;
  find-identity) echo '  1) 4AC2A00E09DD48800CEEDC0F825FBF9709326A02 "Apple Distribution: Sample Owner (TEAMID0000)"' ;;
  find-certificate) cat "$here/cert.pem" ;;
esac
`);
  chmodSync(path.join(tools, 'security'), 0o755);
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ method: options.method, host: url.hostname, auth: options.headers.authorization });
    return new Response('{"errors":[]}', { status: 403, headers: { 'content-type': 'application/json' } });
  };
  const { dir, profile } = makeApp({ sample: false, site, keychain: { appleKey: 'a-key', playServiceAccount: null } });
  const { rows } = await buildCalendar(dir, profile, { today: TODAY, fetchImpl, securityBin: path.join(tools, 'security'), home: tools });
  assert.deepEqual(calls.map((c) => [c.method, c.host]), [['GET', 'api.appstoreconnect.apple.com'], ['GET', 'api.appstoreconnect.apple.com'], ['GET', 'data.iana.org']]);
  assert.match(calls[0].auth, /^Bearer ey/);
  assert.equal(calls[2].auth, undefined, 'the sign-in goes to Apple only');
  const row = byId(rows);
  assert.match(row['apple-certificates'].note, /answered 403/);
  assert.equal(row['mac-cert-apple-distribution'].on, '2027-04-12');
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE KEY|Bearer|ISS"/);
  assert.deepEqual(readFileSync(path.join(tools, 'asked'), 'utf8').trim().split('\n'), ['find-generic-password', 'find-generic-password', 'find-identity', 'find-certificate']);
});

test('a provisioning profile on this Mac is read from its file', async () => {
  const text = (id, end) => `\u0000junk<?xml version="1.0"?><plist version="1.0"><dict><key>Entitlements</key><dict><key>application-identifier</key><string>TEAMID0000.${id}</string></dict><key>ExpirationDate</key><date>${end}</date></dict></plist>junk`;
  const { dir, profile } = makeApp({}, { mac: { identities: '', certificates: '', profiles: [text('com.example.sampleapp', '2027-01-10T00:00:00Z'), text('com.example.other', '2026-01-10T00:00:00Z')] } });
  const rows = (await buildCalendar(dir, profile, { today: TODAY })).rows.filter((r) => r.group === 'mac-signing');
  assert.deepEqual(rows.map((r) => [r.on, r.level]), [['2027-01-10', 'soon']]);
});

test('renewals are noticed once, and a lapse is claimed only when it was seen', async () => {
  const { dir } = makeApp();
  const said = (what, value, on) => recordDate(dir, { what, value, breaks: 'x', on });
  const look = (today) => writeCalendar(dir, loadProfile(dir), { today });
  said('near', '2027-01-10', TODAY);
  said('seen', '2027-01-02', TODAY);
  said('unseen', '2027-01-05', TODAY);
  said('early', '2027-02-20', TODAY);
  await look('2027-01-04'); // "seen" is late here
  for (const what of ['near', 'seen', 'unseen', 'early']) said(what, '2028-01-10', '2027-01-06');
  await look('2027-01-06');
  await look('2027-01-07');
  const { proposed, unclear } = proposeLearnings(dir);
  assert.deepEqual(proposed.map((p) => p.id).sort(), ['upkeep-near-2027-01-10', 'upkeep-seen-2027-01-02']);
  assert.match(proposed.find((p) => p.id.includes('seen')).seen, /lapsed on 2027-01-02/);
  assert.deepEqual(unclear.length, 1);
  assert.match(unclear[0], /^unseen: .*not known/);
  addEntry(dir, proposed[0]);
  assert.equal(list(dir, 'upkeep').length, 1);
  assert.equal(proposeLearnings(dir).proposed.length, 1, 'what is recorded is not proposed again');
  startLearnings(dir, { today: '2027-01-07' });
  assert.throws(() => startLearnings(dir, { today: '2027-01-08' }), /already has a starting snapshot/);
});

test('the command: a date is typed once, replaced when renewed, and bad words are refused', () => {
  const { dir } = makeApp();
  const on = ['--on', TODAY];
  assert.equal(run(dir, 'calendar').status, 0);
  assert.equal(run(dir, 'date', 'apple-membership', '2027-06-01', ...on).status, 0);
  const renewed = run(dir, 'date', 'Apple Membership', '2028-06-01', ...on);
  assert.equal(renewed.status, 0, renewed.stderr);
  const dates = loadProfile(dir).upkeep.dates;
  assert.deepEqual(dates.map((d) => [d.what, d.on, d.saidOn]), [['apple-membership', '2028-06-01', TODAY]]);
  assert.match(dates[0].breaks, /can no longer be downloaded/);
  // what the owner said breaks is kept when only the date is renewed
  run(dir, 'date', 'apple-membership', '2028-07-01', '--breaks', 'both games', ...on);
  assert.equal(JSON.parse(run(dir, 'date', 'apple-membership', '2029-07-01', ...on).stdout).breaks, 'both games');
  assert.equal(JSON.parse(run(dir, 'date', 'apple-key', 'none', '--breaks', 'x', ...on).stdout).on, null);

  const refused = [
    [['date', 'apple-membership', '2028-06-01'], 2, /--on is missing/],
    [['date', 'apple-membership', '2028-06-31', ...on], 1, /real date/],
    [['date', 'apple-membership', '2028-06-01', '--on', '2999-01-01'], 1, /still to come/],
    [['date', 'Something', '2028-06-01', ...on], 1, /--breaks/],
    [['date', 'apple-membership', 'done', ...on], 1, /store deadline/],
    [['date', 'play-target-2027', 'done', ...on], 1, /announced/],
    [['date', 'play-target-2026', '2029-01-01', ...on], 1, /store's own deadline/],
    [['nonsense'], 2, /unknown command/],
  ];
  const before = readFileSync(path.join(dir, 'store', 'profile.json'), 'utf8');
  for (const [args, code, why] of refused) {
    const ran = run(dir, ...args);
    assert.equal(ran.status, code, args.join(' '));
    assert.match(ran.stderr, why);
  }
  assert.equal(readFileSync(path.join(dir, 'store', 'profile.json'), 'utf8'), before);
  assert.ok(existsSync(path.join(dir, 'store', 'upkeep', 'calendar.json')));
  assert.equal(JSON.parse(run(dir, 'learnings').stdout).proposed.length, 0);
});

test('a certificate that lapsed and is not needed any more can be put to rest, until a newer one comes', async () => {
  const { dir } = makeApp({}, { answers: ANSWERS });
  recordDate(dir, { what: 'apple-cert-ios-development', value: 'none', on: TODAY });
  const row = async () => byId((await buildCalendar(dir, loadProfile(dir), { today: '2027-06-01' })).rows);
  assert.equal((await row())['apple-cert-ios-development'].level, 'ok');
  const answers = structuredClone(ANSWERS);
  answers[0].body.data[0].attributes.expirationDate = '2027-05-20T00:00:00Z';
  writeFileSync(path.join(dir, 'store', 'fixture-upkeep.json'), JSON.stringify({ answers }));
  assert.equal((await row())['apple-cert-ios-development'].level, 'late');
});
