import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { loadProfile, saveProfile } from '../lib/profile.mjs';
import { blockedStores, runReadiness } from '../lib/readiness.mjs';
import { createRun } from '../lib/run-record.mjs';
import { assertValid } from '../lib/schema.mjs';
import { storeState } from '../lib/stores.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TODAY = '2027-01-01';
const node = (...args) => spawnSync(process.execPath, args, { encoding: 'utf8' });

function sample(kind, change) {
  const dir = path.join(tmpDir(), 'app');
  const made = node(path.join(ROOT, 'bin', 'sl-sample.mjs'), 'new', dir, '--profile', kind);
  assert.equal(made.status, 0, made.stderr);
  if (change) {
    const profile = loadProfile(dir);
    change(profile);
    saveProfile(dir, profile);
  }
  return dir;
}

function check(dir, answers) {
  const run = createRun(dir, { app: 'Sample App', today: TODAY, answers });
  return { run: run.id, ...runReadiness(dir, run.id, { today: TODAY }) };
}

const nonOk = (lines) => Object.fromEntries(
  lines.filter((l) => l.level !== 'OK').map((l) => [l.id, `${l.level} ${l.store}`]));
const line = (lines, id) => lines.find((l) => l.id === id);

// what sample/template/PLANTED-FAULTS.md puts in both sample apps
const PLANTED = {
  'build.play.bundle': 'BLOCKER play',
  'record.play': 'BLOCKER play',
  'links.privacy': 'NEEDS_OWNER null',
  'licence.3.note': 'NEEDS_OWNER null',
  'notes.banned-word': 'NEEDS_OWNER null',
};
// not faults: things nobody has decided or confirmed for a brand new app
const OPEN = {
  'account.apple.paid-apps-agreement': 'NEEDS_OWNER apple',
  'account.banking': 'NEEDS_OWNER null',
  'account.tax': 'NEEDS_OWNER null',
  'account.eu-trader': 'NEEDS_OWNER null',
  'account.play.testers': 'NEEDS_OWNER play',
  'audience.decided': 'NEEDS_OWNER null',
  'price.decided': 'NEEDS_OWNER null',
  'upkeep.renewals': 'NEEDS_OWNER null',
  'upkeep.reduced-fee': 'NEEDS_OWNER null',
};
const QUESTION = {
  phone: { 'specs.question.apple-foldable-iphone-sizes': 'NEEDS_OWNER apple' },
  tablet: { 'specs.question.apple-ipad-only-bought-on-iphone': 'NEEDS_OWNER apple' },
};

for (const kind of ['phone', 'tablet']) {
  test(`the ${kind} sample reports exactly its planted faults, each at its level`, () => {
    const dir = sample(kind);
    const { run, lines, blockedStores: blocked } = check(dir);
    assert.deepEqual(nonOk(lines), { ...PLANTED, ...OPEN, ...QUESTION[kind] });
    assert.deepEqual(blocked, ['play']);
    for (const l of lines) assertValid('readiness', l);
    assert.equal(new Set(lines.map((l) => l.id)).size, lines.length, 'ids are unique');
    assert.match(line(lines, 'record.play').fix, /browser step or by hand/);

    const json = JSON.parse(readFileSync(runPaths(dir, run).readiness, 'utf8'));
    assert.equal(json.run, run);
    assert.deepEqual(json.lines, lines);
    assert.ok(!Number.isNaN(Date.parse(json.checkedAt)));

    const report = readFileSync(runPaths(dir, run).readinessReport, 'utf8');
    for (const words of [/no Android app bundle/i, /no app record in Play Console/i,
      /privacy link does not answer/i, /"Watering sound" has no licence note/, /banned word "Zorbling"/]) {
      assert.match(report, words);
    }
    const at = (heading) => report.indexOf(`## ${heading}`);
    assert.ok(at('Blockers') >= 0 && at('Blockers') < at('Needs the owner') && at('Needs the owner') < at('OK'));
  });
}

test('a tablet-only app reports phones as not supported by choice, and a build that installs on them is flagged', () => {
  const tablet = check(sample('tablet')).lines;
  assert.equal(line(tablet, 'devices.apple.phone').level, 'OK');
  assert.match(line(tablet, 'devices.apple.phone').text, /not supported, by choice/);

  const dir = sample('tablet', (p) => { p.devices.play = ['tablet']; });
  const { lines } = check(dir);
  const flagged = line(lines, 'devices.play.phone');
  assert.equal(flagged.level, 'NEEDS_OWNER');
  assert.match(flagged.text, /installs on phones/);
  assert.equal(line(lines, 'specs.question.play-tablet-only-listing').level, 'NEEDS_OWNER');
});

test('a dead link is NEEDS_OWNER and its page is drafted, once', () => {
  const dir = sample('phone', (p) => { p.collects = ['crash reports']; });
  const privacy = line(check(dir).lines, 'links.privacy');
  assert.equal(privacy.level, 'NEEDS_OWNER');
  assert.match(privacy.fix, /drafted/);
  const draft = path.join(appPaths(dir).legal, 'privacy.draft.md');
  const text = readFileSync(draft, 'utf8');
  assert.match(text, /DRAFT/);
  assert.match(text, /Sample App/);
  assert.match(text, /crash reports/);
  assert.equal(existsSync(path.join(appPaths(dir).legal, 'support.draft.md')), false);
  writeFileSync(draft, 'edited by the owner\n');
  check(dir);
  assert.equal(readFileSync(draft, 'utf8'), 'edited by the owner\n');
});

test('a run for one store has no lines for the other', () => {
  const { lines, blockedStores: blocked } = check(sample('phone'), { stores: ['apple'] });
  assert.ok(lines.every((l) => l.store !== 'play'));
  assert.deepEqual(blocked, []);
});

test('blockedStores: a blocker with no store blocks every store in the run', () => {
  const blocker = (store) => ({ id: 'x', store, level: 'BLOCKER', text: 'x' });
  assert.deepEqual(blockedStores([blocker(null)]), ['apple', 'play']);
  assert.deepEqual(blockedStores([blocker(null)], ['play']), ['play']);
  assert.deepEqual(blockedStores([blocker('apple')]), ['apple']);
  assert.deepEqual(blockedStores([{ ...blocker(null), level: 'NEEDS_OWNER' }]), []);
});

test('a licence that does not allow selling blocks a paid app and not a free one', () => {
  const forbid = (p) => { p.licences[0].allowsSelling = false; };
  const paid = check(sample('phone', forbid));
  assert.equal(line(paid.lines, 'licence.1.selling').level, 'BLOCKER');
  assert.deepEqual(paid.blockedStores, ['apple', 'play']);
  const free = check(sample('phone', (p) => {
    forbid(p);
    p.price = { amount: 0, currency: 'USD', decidedOn: TODAY, products: [] };
  }));
  assert.equal(line(free.lines, 'licence.1.selling'), undefined);
});

test('a banned word in the listing text blocks, and old store facts are named', () => {
  const dir = sample('phone');
  const listing = path.join(appPaths(dir).listing, 'apple', 'en-US');
  mkdirSync(listing, { recursive: true });
  writeFileSync(path.join(listing, 'description.txt'), 'Better than zorbling.\n');
  const run = createRun(dir, { app: 'Sample App', today: TODAY });
  const { lines } = runReadiness(dir, run.id, { today: '2027-06-01' });
  assert.equal(line(lines, 'lookalike').level, 'BLOCKER');
  assert.match(line(lines, 'lookalike').text, /description\.txt/);
  assert.equal(line(lines, 'specs.stale').level, 'NEEDS_OWNER');
});

test('a banned word in the private note to the reviewer does not block', () => {
  const dir = sample('phone');
  const notes = path.join(appPaths(dir).listing, 'apple', 'metadata', 'review_information');
  mkdirSync(notes, { recursive: true });
  writeFileSync(path.join(notes, 'notes.txt'), 'This app is not related to Zorbling.\n');
  const run = createRun(dir, { app: 'Sample App', today: TODAY });
  const { lines } = runReadiness(dir, run.id, { today: TODAY });
  assert.equal(line(lines, 'lookalike').level, 'OK');
});

test('an app that is not a sample is not checked against any store', () => {
  const dir = sample('phone', (p) => { delete p.sample; });
  const state = storeState(dir, loadProfile(dir));
  assert.equal(state.apple.record, null);
  assert.equal(state.play.record, null);
  assert.ok(Object.values(state.links).every((v) => v === 'unknown'));
  const { lines } = check(dir);
  for (const id of ['record.apple', 'record.play', 'links.privacy', 'links.support', 'account.apple.key']) {
    assert.equal(line(lines, id).level, 'NEEDS_OWNER', id);
    assert.match(line(lines, id).text, /not checked yet: the live store check is built when an app is picked/, id);
  }
});

test('more than one locale, and no music, are each named for the owner', () => {
  const plain = check(sample('phone')).lines;
  assert.equal(line(plain, 'locales.first-only'), undefined);
  assert.equal(line(plain, 'audio.no-music'), undefined);
  const { lines, blockedStores: blocked } = check(sample('phone', (p) => {
    p.locales = ['en-US', 'de-DE', 'fr-FR'];
    p.audio.music = [];
  }));
  const locales = line(lines, 'locales.first-only');
  assert.equal(locales.level, 'NEEDS_OWNER');
  assert.match(locales.text, /Only the first locale, en-US.*de-DE, fr-FR.*by hand/);
  const music = line(lines, 'audio.no-music');
  assert.equal(music.level, 'NEEDS_OWNER');
  assert.match(music.text, /every video would be silent and fail its check/);
  assert.match(music.fix, /licensed track.*decide music/);
  assert.deepEqual(blocked, ['play']);
});

test('sl-ready prints the counts and exits 0 even with blockers', () => {
  const dir = sample('phone');
  const run = createRun(dir, { app: 'Sample App', today: TODAY });
  const bin = path.join(ROOT, 'bin', 'sl-ready.mjs');
  const result = node(bin, '--dir', dir);
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.run, run.id);
  assert.equal(out.blockers, 2);
  assert.deepEqual(out.blockedStores, ['play']);
  assert.ok(out.needsOwner > 0 && out.ok > 0);
  assert.equal(out.report, runPaths(dir, run.id).readinessReport);
  assert.equal(node(bin, 'nonsense', '--dir', dir).status, 2);
  assert.equal(node(bin, '--bogus').status, 2);
  const none = node(bin, '--dir', tmpDir());
  assert.equal(none.status, 1);
  assert.match(none.stderr, /^sl-ready: /);
});
