import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { loadProfile, saveProfile } from '../lib/profile.mjs';
import { appendJsonl, appendNote, createRun, writeJsonAtomic } from '../lib/run-record.mjs';
import { buildSummary, writeSummary } from '../lib/summary.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'sl-summary.mjs');
const APPLE = 'https://appstoreconnect.apple.com/';
const PLAY = 'https://play.google.com/console/';

const put = (file, text = 'x') => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

// An app folder with a new run and nothing made in it yet.
function app({ stores = ['apple', 'play'], rehearsal = true } = {}) {
  const dir = path.join(tmpDir(), 'app');
  cpSync(path.join(ROOT, 'test', 'fixtures', 'run'), dir, { recursive: true });
  rmSync(appPaths(dir).runs, { recursive: true, force: true });
  const { id } = createRun(dir, { app: 'Sample App', answers: { stores }, rehearsal, today: '2027-01-01' });
  return { dir, id, run: runPaths(dir, id) };
}

const readiness = (a, lines) => writeJsonAtomic(a.run.readiness, { run: a.id, checkedAt: '2027-01-01T10:00:00Z', lines });

const NO_BUNDLE = {
  id: 'build.play.bundle', store: 'play', level: 'BLOCKER',
  text: 'There is no Android app bundle for Google Play.', fix: 'Switch the app bundle on.',
};

test('a blocked store is named in the first sentence with its first blocker, and its fix comes first', () => {
  const a = app();
  readiness(a, [
    { id: 'price.decided', store: null, level: 'NEEDS_OWNER', text: 'The price is not decided.', fix: 'Decide it.' },
    NO_BUNDLE,
    { id: 'record.play', store: 'play', level: 'BLOCKER', text: 'There is no app record in Play Console.', fix: 'Create it.' },
  ]);
  const s = buildSummary(a.dir, a.id);
  assert.match(s.sentence, /Google Play is blocked because there is no Android app bundle for Google Play/);
  assert.doesNotMatch(s.sentence, /no app record/);
  assert.doesNotMatch(s.sentence, /\n/);
  assert.match(s.needsYou[0].text, /no Android app bundle[^]*Switch the app bundle on\./);
  assert.equal(s.needsYou[0].link, PLAY);
  assert.match(s.needsYou[1].text, /no app record/);
  assert.match(s.needsYou[2].text, /price is not decided[^]*Decide it\./);
  assert.ok(s.text.startsWith(`${s.sentence}\n\n## Needs you\n`));
  assert.ok(s.text.indexOf('## Needs you') < s.text.indexOf('## Status'));
});

test('each stop line becomes a hand step with its picture path and drafted answers', () => {
  const a = app();
  const stops = [
    {
      store: 'play', form: 'data-safety', reason: 'a new question appeared', picture: '/x/stop-1.png',
      answers: [{ field: 'Collects data', answer: false, from: 'collects' }],
    },
    {
      store: 'apple', form: 'privacy', reason: 'a warning banner', picture: '/x/stop-2.png',
      answers: [{ field: 'Data types', answer: ['Crash data', 'Usage'], from: 'collects' }],
    },
  ];
  for (const stop of stops) appendJsonl(a.run.stops, stop);
  const s = buildSummary(a.dir, a.id);
  const steps = s.needsYou.filter((n) => n.picture);
  assert.deepEqual(steps.map((n) => n.picture), ['/x/stop-1.png', '/x/stop-2.png']);
  assert.deepEqual(steps.map((n) => n.drafted), stops.map((x) => x.answers));
  assert.deepEqual(steps.map((n) => n.link), [PLAY, APPLE]);
  assert.match(steps[0].text, /data-safety[^]*a new question appeared/);
  for (const words of ['/x/stop-1.png', '/x/stop-2.png', 'Collects data: no', 'Data types: Crash data, Usage']) {
    assert.ok(s.text.includes(words), words);
  }
});

test('an empty or missing notes file, and nothing else made, still gives a valid summary', () => {
  for (const notes of ['', null]) {
    const a = app({ rehearsal: false });
    rmSync(appPaths(a.dir).listing, { recursive: true, force: true });
    if (notes !== null) put(a.run.notes, notes);
    const s = buildSummary(a.dir, a.id);
    assert.match(s.sentence, /^No drafts for Sample App were prepared for the App Store or Google Play\.$/);
    assert.equal(s.needsYou.length, 5);
    assert.ok(s.status.some((l) => l.includes(a.run.dir)));
    assert.doesNotMatch(s.text, /Run notes|undefined|null|NaN/);
  }
});

test('the five steps that are always the owner\'s name only the stores in the run', () => {
  const s = buildSummary(...Object.values(app({ stores: ['apple'] })).slice(0, 2));
  assert.equal(s.needsYou.length, 5);
  const words = [/agreements/i, /banking and tax/i, /upload the build/i, /read the drafts/i, /submit for review/i];
  words.forEach((w, i) => assert.match(s.needsYou[i].text, w));
  assert.ok(s.needsYou.every((n) => n.link === APPLE));
  assert.match(s.text, /routine never does them/);
  assert.doesNotMatch(s.text, /Google|Play Console|play\.google/);
  const both = buildSummary(...Object.values(app()).slice(0, 2));
  assert.equal(both.needsYou.length, 5);
  assert.ok(both.text.includes(APPLE) && both.text.includes(PLAY));
});

test('a rehearsal says so in the sentence and says what would be pushed', () => {
  const a = app();
  const before = buildSummary(a.dir, a.id);
  assert.match(before.sentence, /^Rehearsal only, nothing was sent to a store/);
  writeJsonAtomic(path.join(a.run.pushDir, 'result.json'), {
    mode: 'rehearsal',
    extra: true,
    stores: [
      { store: 'apple', state: 'sent', why: null, args: ['--secret-path'] },
      { store: 'play', state: 'skipped', why: 'No app bundle.', args: [] },
    ],
    handSteps: ['Set the price in Play Console.'],
  });
  const s = buildSummary(a.dir, a.id);
  assert.match(s.sentence, /^Rehearsal only, nothing was sent to a store/);
  assert.match(s.sentence, /Google Play was skipped because no app bundle/i);
  assert.ok(s.status.includes('Would be pushed: the App Store.'));
  assert.ok(s.needsYou.some((n) => n.text === 'Set the price in Play Console.'));
  assert.doesNotMatch(s.text, /secret-path/);
});

test('a live push says what was sent, and a failed store is named with why', () => {
  const a = app({ rehearsal: false });
  writeJsonAtomic(path.join(a.run.pushDir, 'result.json'), {
    mode: 'live',
    stores: [{ store: 'apple', state: 'sent' }, { store: 'play', state: 'failed', why: 'sign-in was refused' }],
  });
  const s = buildSummary(a.dir, a.id);
  assert.match(s.sentence, /^Drafts for Sample App were sent to the App Store; the push to Google Play failed because sign-in was refused\.$/);
  assert.match(s.needsYou[0].text, /push to Google Play failed[^]*sign-in was refused/);
  assert.ok(s.status.includes('Pushed: the App Store.'));
});

test('every count in the text equals what is on disk', () => {
  const a = app();
  const { listing } = appPaths(a.dir);
  const assets = JSON.parse(readFileSync(appPaths(a.dir).assets, 'utf8'));
  // the last screenshot listed is left off the disk
  const [missing] = assets.pictures.filter((p) => p.slot === 'apple-shot-ipad-13').slice(-1);
  for (const p of assets.pictures) if (p !== missing) put(path.join(listing, p.file));
  writeJsonAtomic(a.run.cuts, {
    run: a.id,
    cuts: [
      { id: 'promo', preset: 'promo-wide', file: 'promo.mp4', seconds: 30, ok: true, problems: [] },
      { id: 'short', preset: 'preview-tablet', file: 'short.mp4', seconds: 1.5, ok: false, problems: ['short'] },
      { id: 'gone', preset: 'preview-tablet', file: 'gone.mp4', seconds: 20, ok: true, problems: [] },
    ],
  });
  put(path.join(a.run.cutsDir, 'promo.mp4'));
  put(path.join(a.run.cutsDir, 'short.mp4'));
  writeJsonAtomic(a.run.validation, { run: a.id, ok: false, files: [{ ok: true }, { ok: false }, { ok: true }] });
  writeJsonAtomic(path.join(a.run.iconDir, 'options.json'), { options: [{ id: 'a', file: 'a.png' }, { id: 'b', file: 'b.png' }] });
  put(path.join(a.run.iconDir, 'a.png'));
  put(path.join(a.run.iconDir, 'b.png'));
  writeJsonAtomic(a.run.decisions, { run: a.id, items: {}, iconChoice: 'b', approvedAt: null });
  appendNote(a.dir, a.id, 'The second scene was reshot.');
  const profile = loadProfile(a.dir);
  profile.styleRules = [
    { id: 'r1', note: 'shorter captions', stage: 'shots', rule: null, state: 'candidate' },
    { id: 'r2', note: 'old', stage: 'copy', rule: 'Be brief.', state: 'rule' },
  ];
  saveProfile(a.dir, profile);
  appendJsonl(path.join(appPaths(a.dir).learnings, 'store.jsonl'), {
    id: 'store-1', section: 'store', date: '2027-01-01', seen: 'Few installs', numbers: { installs: 3 },
    source: 'console', concluded: 'icon', sureness: 'pattern', changed: 'icon',
  });

  const { status, text } = buildSummary(a.dir, a.id);
  const has = (line) => assert.ok(status.includes(line), `${line}\n---\n${status.join('\n')}`);
  has('Screenshots, iPad 13-inch display: 1.');
  assert.ok(status.some((l) => /^Screenshots, .*iPhone.*: 1\.$/.test(l)));
  assert.equal(status.filter((l) => l.startsWith('Screenshots, ')).length, 4);
  has('Feature graphic: 1.');
  has('1 listed picture is missing from disk.');
  has('Cuts: 2.');
  has('Cut promo: 30 s.');
  has('Cut short: 1.5 s, failed its check.');
  has('1 listed cut is missing from disk.');
  has('Text fields filed for the App Store: 4.');
  has('Text fields filed for Google Play: 3.');
  has('Icon: option b picked, of 2 options.');
  has('Validation: failed, 1 of 3 checks.');
  has('Style rule waiting for wording, r1: shorter captions');
  has('Learnings with no follow-up measurement: 1.');
  has('Note: The second scene was reshot.');
  has(`Run folder: ${a.run.dir}`);
  assert.doesNotMatch(text, /r2|Be brief|\|/);
});

test('writeSummary and sl-summary write summary.md', () => {
  const a = app();
  const written = writeSummary(a.dir, a.id);
  assert.equal(readFileSync(a.run.summary, 'utf8'), written.text);
  rmSync(a.run.summary);
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  const plain = run('--dir', a.dir);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stdout, written.text);
  assert.ok(existsSync(a.run.summary));
  const json = run('--dir', a.dir, '--run', a.id, '--json');
  assert.deepEqual(JSON.parse(json.stdout), written);
  assert.equal(run('--bogus').status, 2);
  assert.equal(run('extra').status, 2);
  const none = run('--dir', tmpDir());
  assert.equal(none.status, 1);
  assert.match(none.stderr, /^sl-summary: /);
});
