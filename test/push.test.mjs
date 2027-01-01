import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeAssets } from '../lib/assets.mjs';
import { applyChoice } from '../lib/icon.mjs';
import { writeField } from '../lib/listing.mjs';
import { runPaths } from '../lib/paths.mjs';
import { loadProfile, saveProfile } from '../lib/profile.mjs';
import { KEY_PLACEHOLDER, PINNED, checkArgs, pushRun, strayConfig } from '../lib/push.mjs';
import { readJsonl, writeJsonAtomic } from '../lib/run-record.mjs';
import { entry, slotsFor } from '../lib/specs.mjs';
import { reviewState, startReview } from '../review/server.mjs';
import { makePng, tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FAKES = path.join(ROOT, 'test', 'fixtures', 'fake-bin');
const FASTFILE = path.join(ROOT, 'fastlane', 'Fastfile');
const CLI = path.join(ROOT, 'bin', 'sl-push.mjs');
const PUSH = new URL('../lib/push.mjs', import.meta.url).href;
const RUN = '2027-01-01-a';
const SECRET = 'FAKE-SECRET-do-not-show-7f3a91';
const KEY = JSON.stringify({ key_id: 'FAKEKEYID1', issuer_id: 'fake-issuer', key: SECRET });
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const push = (dir, name) => path.join(runPaths(dir, RUN).pushDir, name);
const sha = (data) => createHash('sha256').update(data).digest('hex');

// An app whose listing passes sl-validate, phone only so that it needs few pictures. Made once, copied.
let template;
before(async () => {
  const dir = path.join(tmpDir(), 'app');
  cpSync(path.join(ROOT, 'test', 'fixtures', 'run'), dir, { recursive: true });
  const listing = path.join(dir, 'store', 'listing');
  const run = runPaths(dir, RUN);
  const profile = loadProfile(dir);
  profile.devices = { apple: ['phone'], play: ['phone'], mainTarget: 'phone', confirmedOn: '2027-01-01' };
  profile.price = { amount: 2.99, currency: 'USD', decidedOn: '2026-12-31', products: [] };
  saveProfile(dir, profile);

  rmSync(path.join(listing, 'assets.json'));
  const pictures = [];
  const picture = async (file, slot, size) => {
    const [w, h] = size.split('x').map(Number);
    await makePng(path.join(listing, file), { w, h, rects: [{ x: pictures.length * 9, y: 9, w: 99, h: 99, colour: '#f0b020' }] });
    pictures.push({ file, slot });
  };
  for (const { id, size } of slotsFor('apple', 'phone', 'landscape')) await picture(`apple/screenshots/en-US/01_${id}.png`, id, size);
  const [phone] = slotsFor('play', 'phone', 'landscape');
  for (const n of ['01', '02']) await picture(`play/en-US/images/phoneScreenshots/${n}.png`, phone.id, phone.size);
  await picture('play/en-US/images/featureGraphic.png', 'play-feature-graphic', entry('play-feature-graphic').size);
  mergeAssets(dir, { pictures });

  for (const [name, bg] of [['current', '#606060'], ['a', '#20c020'], ['b', '#2020c0']]) {
    await makePng(path.join(run.iconDir, `${name}.png`), { w: 1024, h: 1024, bg });
  }
  const cut = (id, preset, ok) => {
    writeFileSync(path.join(run.cutsDir, `${id}.mp4`), `video ${id}`);
    return { id, preset, file: `${id}.mp4`, seconds: 20, ok, problems: ok ? [] : ['too dark'], measured: null, renderSeconds: 1 };
  };
  writeJsonAtomic(run.cuts, {
    run: RUN, cuts: [cut('intro', 'preview-phone', true), cut('bad', 'preview-phone', false), cut('promo', 'promo-wide', true)],
  });
  const row = (field, answer) => ({ field, answer, from: 'collects' });
  writeJsonAtomic(run.answers, {
    apple: {
      privacy: [row('dataCollected', false)],
      'age-rating': [row('madeForKids', false), row('violenceCartoonOrFantasy', 'NONE'), row('gambling', false)],
    },
    play: { 'data-safety': [row('PSL_DATA_COLLECTION_COLLECTS_PERSONAL_DATA', false)] },
  });
  await approveByPage(dir);
  await applyChoice(dir, RUN);
  template = dir;
});

const items = (dir) => reviewState(dir, RUN).sections.flatMap((s) => s.groups.flatMap((g) => g.items));

// Marked and approved the way the owner does it, so that each mark records what it saw.
async function approveByPage(dir, marks = {}) {
  const review = await startReview(dir, RUN, { port: 0 });
  const post = async (route, body) => {
    const res = await fetch(`${review.url}api/${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, await res.text());
  };
  try {
    await post('icon-choice', { id: 'a' });
    for (const { id, blockedBy } of items(dir)) {
      if (!blockedBy) await post('decision', { itemId: id, state: marks[id] ?? 'ok' });
    }
    await post('approve', {});
  } finally {
    await review.close();
  }
}

// A copy of the app, and stand-ins in a folder of their own. Every pushRun here is given the stand-ins, even
// in rehearsal, so that a broken gate shows up as a recorded call and not as a real one. live: a profile that may really push.
function setUp({ live = false, fake = {}, change = () => {} } = {}) {
  const top = tmpDir();
  const dir = path.join(top, 'app');
  cpSync(template, dir, { recursive: true });
  const profile = loadProfile(dir);
  if (live) {
    Object.assign(profile, {
      sample: false, live: { push: true, browser: false }, keychain: { appleKey: 'fake-apple', playServiceAccount: 'fake-play' },
    });
  }
  change(profile);
  saveProfile(dir, profile);
  const bin = path.join(top, 'bin');
  const temp = path.join(top, 'temp');
  mkdirSync(bin);
  mkdirSync(temp);
  process.env.TMPDIR = temp;
  for (const name of ['security', 'fastlane']) copyFileSync(path.join(FAKES, name), path.join(bin, name));
  const record = path.join(top, 'record.jsonl');
  writeFileSync(path.join(bin, 'fake.json'), JSON.stringify({ record, secret: KEY, ...fake }));
  const calls = (name) => readJsonl(record).entries.filter((c) => !name || c.bin === name);
  return { dir, temp, record, calls, bins: { fastlaneBin: path.join(bin, 'fastlane'), securityBin: path.join(bin, 'security') } };
}

// No file of the app and no text given may hold any part of the key.
function assertNoKey(dir, ...texts) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name));
  assert.ok(files.length > 0);
  for (const file of files) assert.ok(!readFileSync(file).includes(SECRET), file);
  for (const text of texts) assert.ok(!String(text).includes(SECRET));
}

const option = (args, name) => args.map((a) => new RegExp(`^(?:--)?${name}[:=](.*)$`).exec(a)?.[1]).find((v) => v !== undefined);

const SAFE = {
  apple: { submit_for_review: 'false', skip_binary_upload: 'true', skip_app_version_update: 'true', automatic_release: 'false', reject_if_possible: 'false' },
  play: { skip_upload_apk: 'true', skip_upload_aab: 'true', skip_upload_changelogs: 'true', changes_not_sent_for_review: 'true', rescue_changes_not_sent_for_review: 'false' },
};
// written out here on purpose, not taken from the table that is being tested
function assertSafe(store, args) {
  for (const [name, value] of Object.entries(SAFE[store])) {
    const given = args.filter((a) => new RegExp(`^(--)?${name}[:=]`).test(a));
    assert.deepEqual(given.map((a) => a.split(/[:=]/)[1]), [value], `${name} in ${args.join(' ')}`);
  }
  for (const bad of [/track_promote/, /release_status/, /rollout/, /version_code/, /phased_release/, /auto_release_date/,
    /reset_ratings/, /build_number/, /(^|-)(ipa|pkg|apk|aab)(_paths)?[:=]/, /submit_build/, /app_version[:=]/]) {
    assert.ok(!args.some((a) => bad.test(a)), `${bad} in ${args.join(' ')}`);
  }
}

test('without an approval nothing is pushed', async () => {
  for (const live of [false, true]) {
    const { dir, record, bins } = setUp({ live });
    const file = runPaths(dir, RUN).decisions;
    writeFileSync(file, JSON.stringify({ ...read(file), approvedAt: null }));
    await assert.rejects(pushRun(dir, RUN, bins), /nothing was sent: the owner has not approved/);
    assert.ok(!existsSync(record));
    assert.ok(!existsSync(push(dir, 'would-send.json')) && !existsSync(push(dir, 'result.json')));
  }
});

test('a blocked store is skipped and named, and the other one goes', async () => {
  const { dir, calls, bins } = setUp({ live: true });
  const file = runPaths(dir, RUN).readiness;
  const value = read(file);
  value.lines.push({ id: 'play-record', store: 'play', level: 'BLOCKER', text: 'The Play app does not exist yet.' });
  writeFileSync(file, JSON.stringify(value));
  await approveByPage(dir);
  const result = await pushRun(dir, RUN, bins);
  assert.deepEqual(result.stores.map((s) => [s.store, s.state]), [['apple', 'sent'], ['play', 'skipped']]);
  assert.match(result.stores[1].why, /does not exist yet/);
  assert.ok(result.blockedItems.includes('copy/play/title'));
  assert.ok(calls().length > 0);
  assert.ok(!calls().some((c) => c.args.join(' ').match(/play|supply/)));
  assert.deepEqual(read(push(dir, 'result.json')), result);
});

test('a rehearsal writes what would be sent, reads no key and starts nothing', async () => {
  const { dir, temp, record, bins } = setUp();
  const result = await pushRun(dir, RUN, bins);
  assert.equal(result.mode, 'rehearsal');
  assert.deepEqual(result.stores.map((s) => [s.store, s.state]), [['apple', 'rehearsed'], ['play', 'rehearsed']]);
  assert.ok(!existsSync(record));
  assert.deepEqual(readdirSync(temp), []);

  const would = read(push(dir, 'would-send.json'));
  assert.deepEqual(would.stores.map((s) => s.problems), [[], []]);
  const [apple, play] = would.stores;
  assert.deepEqual(apple.files.map((f) => f.file), [
    'metadata/en-US/name.txt', 'metadata/en-US/subtitle.txt', 'metadata/en-US/keywords.txt', 'metadata/en-US/description.txt',
    'screenshots/en-US/01_apple-shot-iphone-large.png', 'screenshots/en-US/01_apple-shot-iphone-medium.png',
    'previews/en-US/01_IPHONE_67.mp4', 'age-rating.json',
  ]);
  assert.deepEqual(play.files.map((f) => f.file), [
    'metadata/en-US/title.txt', 'metadata/en-US/short_description.txt', 'metadata/en-US/full_description.txt',
    'metadata/en-US/images/phoneScreenshots/01.png', 'metadata/en-US/images/phoneScreenshots/02.png',
    'metadata/en-US/images/featureGraphic.png', 'metadata/en-US/images/icon.png',
  ]);
  for (const store of would.stores) {
    for (const { file, size, sha256 } of store.files) {
      const bytes = readFileSync(path.join(store.folder, file));
      assert.deepEqual([bytes.length, sha(bytes)], [size, sha256]);
    }
  }
  assert.equal(option(apple.args, 'api_key_path'), KEY_PLACEHOLDER);
  assert.equal(option(play.args, 'json_key'), KEY_PLACEHOLDER);
  assert.equal(option(apple.args, 'price'), '2.99');
  assert.equal(option(apple.args, 'price_base_territory'), 'USA');
  assert.equal(play.text.title, read(path.join(dir, 'store/profile.json')).storeNames.play);
  assert.deepEqual(read(path.join(apple.folder, 'age-rating.json')), { violenceCartoonOrFantasy: 'NONE', gambling: false });
  assert.equal(option(play.args, 'validate_only'), 'false');
  assert.equal(option(play.checkArgs, 'validate_only'), 'true');
});

test('what fastlane cannot do is handed over as steps', async () => {
  const { dir, bins } = setUp();
  const { handSteps } = await pushRun(dir, RUN, bins);
  const steps = handSteps.map((h) => `${h.store} ${h.item}`).sort();
  assert.deepEqual(steps, [
    'apple form/apple/age-rating', 'apple form/apple/privacy', 'apple icon', 'apple previews', 'apple video/bad',
    'play form/play/data-safety', 'play price', 'play video/promo',
  ]);
  assert.match(handSteps.find((h) => h.item === 'form/apple/age-rating').why, /madeForKids/);
});

test('a file in the listing that the owner was not shown is not sent', async () => {
  const { dir, bins } = setUp();
  const listing = path.join(dir, 'store', 'listing');
  for (const file of ['apple/metadata/copyright.txt', 'apple/metadata/de-DE/name.txt', 'apple/metadata/review_information/demo_user.txt',
    'play/en-US/video.txt', 'play/de-DE/title.txt']) {
    mkdirSync(path.dirname(path.join(listing, file)), { recursive: true });
    writeFileSync(path.join(listing, file), 'not shown');
  }
  await pushRun(dir, RUN, bins);
  for (const { folder } of read(push(dir, 'would-send.json')).stores) assert.ok(!spawnSync('grep', ['-rl', 'not shown', folder], { encoding: 'utf8' }).stdout);
});

test('every list of arguments holds the no-submit, no-build and no-track settings, in both modes', async () => {
  const rehearsed = setUp();
  await pushRun(rehearsed.dir, RUN, rehearsed.bins);
  const would = read(push(rehearsed.dir, 'would-send.json')).stores;
  const live = setUp({ live: true });
  await pushRun(live.dir, RUN, live.bins);
  const ran = live.calls('fastlane').map((c) => c.args);
  const lists = [...would.flatMap((s) => [s.args, s.checkArgs].filter(Boolean)), ...ran];
  assert.deepEqual(ran.map((a) => a.filter((x) => !/[:=]/.test(x)).join(' ')), [
    'deliver download_metadata', 'deliver download_screenshots', 'apple_listing', 'supply init', 'play_listing', 'play_listing',
  ]);
  assert.equal(lists.length, 3 + 6);
  for (const args of lists) assertSafe(option(args, 'json_key') ? 'play' : 'apple', args);
  // what was rehearsed is what is sent, but for the folders and the key
  const plain = (args, dir) => args.map((a) => a.replaceAll(dir, '').replace(/(api_key_path|json_key):.*/, '$1'));
  assert.deepEqual(plain(ran[2], live.dir), plain(would[0].args, rehearsed.dir));
  assert.deepEqual(plain(ran[5], live.dir), plain(would[1].args, rehearsed.dir));
});

test('checkArgs refuses a changed, missing, doubled or unknown option', () => {
  const good = { apple: ['apple_listing'], play: ['play_listing'] };
  for (const store of ['apple', 'play']) {
    for (const [k, v] of Object.entries(PINNED[store])) good[store].push(`${k}:${v}`);
    checkArgs(store, good[store]);
    for (const at of good[store].slice(1)) {
      assert.throws(() => checkArgs(store, good[store].filter((a) => a !== at)), /must give fastlane/);
      assert.throws(() => checkArgs(store, [...good[store], at]), /twice/);
    }
  }
  assert.throws(() => checkArgs('apple', good.apple.map((a) => a.replace('submit_for_review:false', 'submit_for_review:true'))), /submit_for_review/);
  assert.throws(() => checkArgs('apple', good.apple.map((a) => a.replace('skip_binary_upload:true', 'skip_binary_upload:false'))), /skip_binary_upload/);
  for (const extra of ['track_promote_to:production', 'rollout:0.5', 'release_status:completed', '--aab=x.aab']) {
    assert.throws(() => checkArgs('play', [...good.play, extra]), /may not give/, extra);
  }
  assert.throws(() => checkArgs('apple', ['deliver', 'submit_build', ...good.apple.slice(1)]), /may not run/);
});

test('a live push saves what is there, checks, then sends; the key is 0600 and gone', async () => {
  const { dir, temp, calls, bins } = setUp({ live: true });
  process.env.DELIVER_SUBMIT_FOR_REVIEW = 'true';
  process.env.SUPPLY_TRACK_PROMOTE_TO = 'production';
  let result;
  try {
    result = await pushRun(dir, RUN, bins);
  } finally {
    delete process.env.DELIVER_SUBMIT_FOR_REVIEW;
    delete process.env.SUPPLY_TRACK_PROMOTE_TO;
  }
  assert.equal(result.mode, 'live');
  assert.deepEqual(result.stores.map((s) => [s.store, s.state]), [['apple', 'sent'], ['play', 'sent']]);
  for (const call of calls('fastlane')) {
    assert.deepEqual([call.keyMode, call.folderMode], [0o600, 0o700]);
    assert.ok(!existsSync(path.dirname(call.keyFile)));
    assert.deepEqual(Object.keys(call.env).filter((k) => /^(DELIVER|SUPPLY)_/.test(k)), []);
    assert.ok(!JSON.stringify(call).includes(SECRET));
  }
  assert.deepEqual(calls('security').map((c) => c.args[2]), ['fake-apple', 'fake-apple', 'fake-apple', 'fake-play', 'fake-play', 'fake-play']);
  assert.deepEqual(calls('fastlane').slice(-2).map((c) => option(c.args, 'validate_only')), ['true', 'false']);
  assert.deepEqual(readdirSync(temp), []);
  assert.equal(readFileSync(push(dir, 'before/apple/metadata/en-US/name.txt'), 'utf8'), 'Before\n');
  assert.equal(readFileSync(push(dir, 'before/play/en-US/title.txt'), 'utf8'), 'Before');
  assert.match(readFileSync(push(dir, 'apple.log'), 'utf8'), /\[key removed\]/);
  assertNoKey(dir, JSON.stringify(result));

  // a second push keeps the first copy
  await pushRun(dir, RUN, bins);
  assert.ok(existsSync(push(dir, 'before/apple-2')) && existsSync(push(dir, 'before/play-2')));
});

test('check only signs in and checks, and sends nothing', async () => {
  const { dir, calls, bins } = setUp({ live: true });
  const result = await pushRun(dir, RUN, { ...bins, checkOnly: true });
  assert.deepEqual(result.stores.map((s) => s.state), ['checked', 'checked']);
  const ran = calls('fastlane').map((c) => c.args);
  assert.ok(!ran.some((a) => a[0] === 'apple_listing' || option(a, 'validate_only') === 'false'));
});

test('a failing store is reported without the key and does not stop the other', async () => {
  const { dir, temp, bins } = setUp({ live: true, fake: { failOn: '^apple_listing' } });
  const result = await pushRun(dir, RUN, bins);
  assert.deepEqual(result.stores.map((s) => [s.store, s.state]), [['apple', 'failed'], ['play', 'sent']]);
  assert.match(result.stores[0].why, /ended with 1 while sending: \[!\] the store said no to \[key removed\]/);
  assert.deepEqual(readdirSync(temp), []);
  assertNoKey(dir, JSON.stringify(result));
});

test('nothing is replaced when the check or the copy of the listing fails', async () => {
  for (const fake of [{ failOn: 'download_metadata|validate_only:true' }, { quietOn: 'download_screenshots|supply init' }]) {
    const { dir, calls, bins } = setUp({ live: true, fake });
    const result = await pushRun(dir, RUN, bins);
    assert.deepEqual(result.stores.map((s) => s.state), ['failed', 'failed'], JSON.stringify(fake));
    assert.ok(!calls('fastlane').some((c) => c.args[0] === 'apple_listing' || option(c.args, 'validate_only') === 'false'));
  }
});

test('a store whose files fail sl-validate is not sent', async () => {
  const { dir, calls, bins } = setUp({ live: true });
  writeFileSync(path.join(dir, 'store/listing/apple/screenshots/en-US/99_extra.png'), 'x');
  const result = await pushRun(dir, RUN, bins);
  assert.deepEqual(result.stores.map((s) => s.state), ['failed', 'sent']);
  assert.match(result.stores[0].why, /99_extra\.png: is not listed/);
  assert.ok(!calls('fastlane').some((c) => c.args[0] === 'apple_listing'));
});

test('when Google would review at once, the push fails and says what to do', async () => {
  const says = 'Google Api Error: The query parameter changesNotSentForReview must not be set.';
  const { dir, bins } = setUp({ live: true, fake: { failOn: 'validate_only:false', says } });
  const result = await pushRun(dir, RUN, bins);
  assert.equal(result.stores[1].state, 'failed');
  assert.match(result.stores[1].why, /^Google Play would send these changes for review at once/);
});

test('what fastlane passes over is not silent', async () => {
  const says = "[en-US] '01_IPHONE_67.mp4' has invalid resolution 1x1. Skipping.";
  const { dir, bins } = setUp({ live: true, fake: { says } });
  const { handSteps } = await pushRun(dir, RUN, bins);
  assert.ok(handSteps.some((h) => h.store === 'apple' && h.item === 'fastlane' && h.why.includes('01_IPHONE_67.mp4')));
});

test('an interrupted push leaves no key and no fastlane behind', async () => {
  const { dir, temp, record, calls, bins } = setUp({ live: true, fake: { hangOn: '^apple_listing' } });
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { pushRun } from ${JSON.stringify(PUSH)};
    await pushRun(${JSON.stringify(dir)}, ${JSON.stringify(RUN)}, ${JSON.stringify(bins)});
  `], { env: { ...process.env, TMPDIR: temp }, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  child.stdout.on('data', (c) => { said += c; });
  child.stderr.on('data', (c) => { said += c; });
  const done = new Promise((resolve) => { child.once('close', (code, signal) => resolve(signal)); });
  const hanging = () => existsSync(record) && calls('fastlane').find((c) => c.args[0] === 'apple_listing');
  for (let i = 0; i < 600 && !hanging(); i++) await new Promise((r) => { setTimeout(r, 50); });
  const { keyFile } = hanging();
  assert.ok(existsSync(keyFile));
  child.kill('SIGTERM');
  assert.equal(await done, 'SIGTERM');
  assert.ok(!existsSync(path.dirname(keyFile)));
  assert.deepEqual(readdirSync(temp).filter((n) => n.startsWith('sl-key-')), []);
  await new Promise((r) => { setTimeout(r, 200); });
  assert.equal(spawnSync('pgrep', ['-f', bins.fastlaneBin], { encoding: 'utf8' }).stdout, '');
  assertNoKey(dir, said);
});

test('a hanging fastlane is stopped and its key removed', async () => {
  const { dir, temp, bins } = setUp({ live: true, fake: { hangOn: '^deliver download_metadata' } });
  const result = await pushRun(dir, RUN, { ...bins, timeoutMs: 1500 });
  assert.match(result.stores[0].why, /was stopped \(SIGKILL\)/);
  assert.equal(result.stores[1].state, 'sent');
  assert.deepEqual(readdirSync(temp), []);
});

test('a sample is never pushed for real, whatever its live block says', async () => {
  const { dir, record, bins } = setUp({ live: true, change: (p) => { p.sample = true; } });
  const result = await pushRun(dir, RUN, bins);
  assert.equal(result.mode, 'rehearsal');
  assert.ok(!existsSync(record), 'neither fastlane nor security was called');
});

test('with no key name in the profile the store fails and nothing runs', async () => {
  const { dir, record, bins } = setUp({ live: true, change: (p) => { p.keychain = { appleKey: null, playServiceAccount: null }; } });
  const result = await pushRun(dir, RUN, bins);
  assert.deepEqual(result.stores.map((s) => [s.state, s.why]), [1, 2].map(() => ['failed', 'no key name in the profile']));
  assert.ok(!existsSync(record));
});

test('content changed after the approval stops the whole push and is named', async () => {
  const cases = {
    'copy/apple/name': (dir) => writeField(dir, 'apple', 'name', 'Another Name'),
    'shots/play-shot-phone/2': (dir) => writeFileSync(path.join(dir, 'store/listing/play/en-US/images/phoneScreenshots/02.png'), 'x'),
    'video/intro': (dir) => writeFileSync(path.join(runPaths(dir, RUN).cutsDir, 'intro.mp4'), 'another'),
    price: (dir) => writeFileSync(runPaths(dir, RUN).price, JSON.stringify({ ...read(runPaths(dir, RUN).price), amount: 9.99 })),
  };
  for (const [id, change] of Object.entries(cases)) {
    const { dir, record, bins } = setUp({ live: true });
    change(dir);
    await assert.rejects(pushRun(dir, RUN, bins), (err) => err.message.includes(id), id);
    assert.ok(!existsSync(record), id);
  }
});

test('an approved item with no record of what was seen stops the push', async () => {
  const { dir, record, bins } = setUp({ live: true });
  const file = runPaths(dir, RUN).decisions;
  const value = read(file);
  delete value.items['copy/play/title'].seen;
  writeFileSync(file, JSON.stringify(value));
  await assert.rejects(pushRun(dir, RUN, bins), /copy\/play\/title was approved without a record/);
  assert.ok(!existsSync(record));
});

test('a price decided again in the profile after the approval stops the push', async () => {
  const { dir, bins } = setUp({ live: true, change: (p) => { p.price.amount = 4.99; } });
  await assert.rejects(pushRun(dir, RUN, bins), /price changed in the profile/);
});

test('a Play icon that is not made from the approved icon stops the push', async () => {
  const { dir, record, bins } = setUp({ live: true });
  await makePng(path.join(dir, 'store/listing/play/en-US/images/icon.png'), { w: 512, h: 512, bg: '#ff0000' });
  await assert.rejects(pushRun(dir, RUN, bins), /icon in the listing is not made from the approved icon/);
  assert.ok(!existsSync(record));
});

test('an item the owner marked blocked is not sent', async () => {
  const { dir, bins } = setUp();
  await approveByPage(dir, { price: 'blocked', icon: 'blocked' });
  const result = await pushRun(dir, RUN, bins);
  const [apple, play] = read(push(dir, 'would-send.json')).stores;
  assert.equal(option(apple.args, 'price'), undefined);
  assert.ok(!play.files.some((f) => f.item === 'icon'));
  assert.deepEqual(result.blockedItems, ['icon', 'price']);
});

test('settings files that would add options to fastlane are found', () => {
  assert.deepEqual(strayConfig(), []);
  const dir = tmpDir();
  mkdirSync(path.join(dir, 'fastlane'));
  for (const name of ['.env', 'fastlane/Deliverfile', 'fastlane/.env.default', 'fastlane/Fastfile']) writeFileSync(path.join(dir, name), '');
  assert.deepEqual(strayConfig(dir).map((f) => path.relative(dir, f)).sort(), ['.env', 'fastlane/.env.default', 'fastlane/Deliverfile']);
});

const runLane = (args) => spawnSync('ruby', [path.join(FAKES, 'run-lane.rb'), FASTFILE, ...args], { encoding: 'utf8' });

test('the lanes hold the same pinned options and refuse a wrong call', async () => {
  const text = readFileSync(FASTFILE, 'utf8');
  for (const store of ['apple', 'play']) {
    const block = new RegExp(`PINNED_${store.toUpperCase()} = \\{(.*?)\\}\\.freeze`, 's').exec(text)[1];
    const pairs = [...block.matchAll(/^ {2}([a-z_]+): (true|false|'[a-z]+')/gm)].map(([, k, v]) => [k, v === 'true' ? true : v === 'false' ? false : v.slice(1, -1)]);
    assert.deepEqual(Object.fromEntries(pairs), { ...PINNED[store] });
  }
  const { dir, bins } = setUp();
  await pushRun(dir, RUN, bins);
  const { stores } = read(push(dir, 'would-send.json'));
  const actions = { apple: 'upload_to_app_store', play: 'upload_to_play_store' };
  for (const { store, args } of stores) {
    const ran = runLane(args);
    assert.equal(ran.status, 0, ran.stderr);
    const { action, options } = JSON.parse(ran.stdout);
    assert.equal(action, actions[store]);
    for (const [k, v] of Object.entries(PINNED[store])) assert.equal(options[k], v, k);
    for (const pinned of Object.keys(PINNED[store])) {
      assert.equal(runLane(args.filter((a) => !a.startsWith(`${pinned}:`))).status, 1, pinned);
    }
    assert.equal(runLane(args.map((a) => a.replace('submit_for_review:false', 'submit_for_review:true').replace('skip_upload_aab:true', 'skip_upload_aab:false'))).status, 1);
    assert.match(runLane([...args, 'track_promote_to:production']).stderr, /not allowed here: track_promote_to/);
  }
});

test('sl-push prints the result of a rehearsal, and says why it refuses', () => {
  const { dir } = setUp();
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  const ran = cli('--dir', dir, '--run', RUN);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(JSON.parse(ran.stdout).mode, 'rehearsal');
  rmSync(runPaths(dir, RUN).decisions);
  const refused = cli('--dir', dir);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^sl-push: nothing was sent: /);
  assert.equal(cli('--nope').status, 2);
});
