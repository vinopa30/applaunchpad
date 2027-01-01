import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  approved, changes, clearAfterRedo, harvestStyleRules, redo, stageFor, styleRulesFor, wordRule,
} from '../lib/decisions.mjs';
import { mergeAssets } from '../lib/assets.mjs';
import { runPaths } from '../lib/paths.mjs';
import { loadProfile, saveProfile } from '../lib/profile.mjs';
import { loadRun } from '../lib/run-record.mjs';
import { itemFingerprint, reviewState, startReview } from '../review/server.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'sl-decide.mjs');
const RUN = '2027-01-01-a';

// The review page only looks whether a media file is there, so a stand-in is enough here.
const put = (file) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, 'x');
};

function app() {
  const dir = path.join(tmpDir(), 'app');
  cpSync(path.join(ROOT, 'test', 'fixtures', 'run'), dir, { recursive: true });
  const run = runPaths(dir, RUN);
  const assets = JSON.parse(readFileSync(path.join(dir, 'store/listing/assets.json'), 'utf8'));
  for (const { file } of assets.pictures) put(path.join(dir, 'store/listing', file));
  for (const name of ['current', 'a', 'b']) put(path.join(run.iconDir, `${name}.png`));
  put(path.join(run.cutsDir, 'preview-tablet.mp4'));
  return dir;
}

const items = (dir) => reviewState(dir, RUN).sections.flatMap((s) => s.groups.flatMap((g) => g.items));
const saved = (dir) => JSON.parse(readFileSync(runPaths(dir, RUN).decisions, 'utf8'));
const at = '2027-01-01T10:00:00.000Z';
const ok = { state: 'ok', at };
const wants = (note) => ({ state: 'change', note, at });

// Every shown item ok, except what "marks" says.
function mark(dir, marks = {}) {
  const all = Object.fromEntries(items(dir).map((i) => [i.id, ok]));
  const value = { run: RUN, items: { ...all, ...marks }, iconChoice: 'a', approvedAt: null };
  writeFileSync(runPaths(dir, RUN).decisions, JSON.stringify(value));
}

// Approval the way the owner gives it: the button on the review page.
async function approve(dir) {
  const review = await startReview(dir, RUN, { port: 0 });
  try {
    const res = await fetch(`${review.url}api/approve`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(res.status, 200, await res.text());
  } finally {
    await review.close();
  }
}

// Marked and approved the way the owner does it, so that each mark records what it saw.
async function approveByPage(dir) {
  const review = await startReview(dir, RUN, { port: 0 });
  const post = async (route, body) => {
    const res = await fetch(`${review.url}${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, await res.text());
  };
  try {
    await post('api/icon-choice', { id: 'a' });
    for (const { id } of items(dir)) await post('api/decision', { itemId: id, state: 'ok' });
    await post('api/approve', {});
  } finally {
    await review.close();
  }
}

const block = (dir, store, text) => {
  const file = runPaths(dir, RUN).readiness;
  const value = JSON.parse(readFileSync(file, 'utf8'));
  value.lines.push({ id: `${store}-record`, store, level: 'BLOCKER', text });
  writeFileSync(file, JSON.stringify(value));
};

test('each item id maps to the stage that remakes it', () => {
  assert.equal(stageFor('shots/apple-shot-ipad-13/2'), 'shots');
  assert.equal(stageFor('video/preview-tablet'), 'video');
  assert.equal(stageFor('icon'), 'icon');
  assert.equal(stageFor('copy/play/title'), 'copy');
  assert.equal(stageFor('form/apple/ageRating'), 'ready');
  assert.equal(stageFor('price'), 'price');
  for (const id of ['nothing', 'shots', 'icon/2', 'toString', '']) {
    assert.throws(() => stageFor(id), /unknown item/, id);
  }
});

test('items marked change are listed with their notes, grouped by stage in run order', () => {
  const dir = app();
  assert.deepEqual(changes(dir, RUN), []);
  mark(dir, {
    'video/preview-tablet': wants('too long'),
    price: wants(undefined),
    'shots/apple-shot-ipad-13/2': wants('caption is small'),
    'form/apple/ageRating': wants('wrong answer'),
  });
  assert.deepEqual(changes(dir, RUN).map((g) => [g.stage, g.items.map((i) => [i.itemId, i.note])]), [
    ['ready', [['form/apple/ageRating', 'wrong answer']]],
    ['shots', [['shots/apple-shot-ipad-13/2', 'caption is small']]],
    ['video', [['video/preview-tablet', 'too long']]],
    ['price', [['price', '']]],
  ]);
  assert.equal(changes(dir, RUN)[1].items[0].at, at);
  assert.throws(() => changes(dir, '2027-01-01-z'), /no run/);
});

test('approved is false until approvedAt is set and nothing is marked change', async () => {
  const dir = app();
  let v = approved(dir, RUN);
  assert.deepEqual([v.ok, v.approvedAt, v.stores], [false, null, []]);
  assert.match(v.reason, /open/);
  mark(dir);
  v = approved(dir, RUN);
  assert.deepEqual([v.ok, v.stores], [false, []]);
  assert.match(v.reason, /not approved/);
  await approve(dir);
  v = approved(dir, RUN);
  assert.deepEqual([v.ok, v.reason, v.stores, v.skipped, v.blockedItems], [true, null, ['apple', 'play'], [], []]);
  assert.equal(v.approvedAt, saved(dir).approvedAt);

  // a file that claims approval while something is marked change is not believed
  const value = saved(dir);
  value.items.price = wants('too high');
  writeFileSync(runPaths(dir, RUN).decisions, JSON.stringify(value));
  v = approved(dir, RUN);
  assert.deepEqual([v.ok, v.approvedAt, v.stores], [false, null, []]);
  assert.match(v.reason, /change/);
});

test('approval ends when an item appears after it', async () => {
  const dir = app();
  mark(dir);
  await approve(dir);
  const file = 'apple/screenshots/en-US/03_apple-shot-ipad-13.png';
  put(path.join(dir, 'store/listing', file));
  mergeAssets(dir, { pictures: [{ file, slot: 'apple-shot-ipad-13' }] });
  assert.notEqual(saved(dir).approvedAt, null);
  const v = approved(dir, RUN);
  assert.deepEqual([v.ok, v.stores], [false, []]);
});

test('a blocked store is skipped, not approved for upload', async () => {
  const dir = app();
  block(dir, 'play', 'There is no Play app record.');
  mark(dir);
  await approve(dir);
  const v = approved(dir, RUN);
  assert.equal(v.ok, true);
  assert.deepEqual(v.stores, ['apple']);
  assert.deepEqual(v.skipped.map((s) => s.store), ['play']);
  assert.match(v.skipped[0].why, /no Play app record/);
});

test('an item the owner marked blocked is not approval to upload it', async () => {
  const dir = app();
  mark(dir, { 'copy/play/title': { state: 'blocked', at }, price: { state: 'blocked', at } });
  await approve(dir);
  const v = approved(dir, RUN);
  assert.deepEqual(v.stores, ['apple']);
  assert.match(v.skipped[0].why, /copy\/play\/title/);
  assert.deepEqual(v.blockedItems, ['copy/play/title', 'price']);
});

test('after redo of shots only the shots items are unmarked, and the run goes back there', async () => {
  const dir = app();
  mark(dir);
  await approve(dir);
  const value = saved(dir);
  value.items['shots/apple-shot-ipad-13/2'] = wants('caption is small');
  value.items.price = wants('too high');
  writeFileSync(runPaths(dir, RUN).decisions, JSON.stringify(value));
  const out = redo(dir, RUN, 'shots');
  assert.equal(out.stage, 'shots');
  assert.deepEqual(out.cleared, Object.keys(value.items).filter((id) => id.startsWith('shots/')));
  assert.deepEqual(out.notes, [{ itemId: 'shots/apple-shot-ipad-13/2', note: 'caption is small', at }]);
  const after = saved(dir);
  assert.equal(after.approvedAt, null);
  assert.equal(after.iconChoice, 'a');
  assert.equal(Object.keys(after.items).some((id) => id.startsWith('shots/')), false);
  assert.equal(after.items.price.state, 'change');
  assert.equal(after.items['video/preview-tablet'].state, 'ok');
  assert.equal(loadRun(dir, RUN).phase, 'shots');
  // the note is kept as a style rule candidate even though its mark is gone
  assert.ok(loadProfile(dir).styleRules.some((r) => r.note === 'caption is small'));
});

test('redo of the icon also forgets which icon was chosen', () => {
  const dir = app();
  mark(dir);
  assert.deepEqual(clearAfterRedo(dir, RUN, 'icon'), ['icon']);
  assert.equal(saved(dir).iconChoice, undefined);
});

test('redo of the shoot unmarks what is made from it', () => {
  const dir = app();
  mark(dir);
  const out = redo(dir, RUN, 'shoot');
  assert.ok(out.cleared.includes('video/preview-tablet'));
  assert.ok(out.cleared.includes('shots/play-shot-phone/1'));
  assert.equal(saved(dir).items.price.state, 'ok');
  assert.equal(loadRun(dir, RUN).phase, 'shoot');
});

test('a stage that cannot be redone is refused and nothing changes', () => {
  const dir = app();
  mark(dir);
  const before = saved(dir);
  assert.throws(() => redo(dir, RUN, 'push'), /cannot redo "push"/);
  assert.throws(() => redo(dir, RUN, 'nonsense'), /cannot redo/);
  assert.deepEqual(saved(dir), before);
  assert.equal(loadRun(dir, RUN).phase, 'review');
});

test('redo before anything was marked writes no decisions file', () => {
  const dir = app();
  assert.deepEqual(redo(dir, RUN, 'copy').cleared, []);
  assert.equal(existsSync(runPaths(dir, RUN).decisions), false);
});

test('a change note becomes one candidate rule, not two on a second harvest', () => {
  const dir = app();
  mark(dir, { 'copy/apple/name': wants('no exclamation marks'), price: wants(undefined) });
  const added = harvestStyleRules(dir, RUN, { today: '2027-01-02' });
  assert.deepEqual(added, [{
    id: 'r1', note: 'no exclamation marks', item: 'copy/apple/name', stage: 'copy', run: RUN,
    date: '2027-01-02', rule: null, state: 'candidate',
  }]);
  assert.deepEqual(harvestStyleRules(dir, RUN), []);
  assert.equal(loadProfile(dir).styleRules.length, 1);
});

test('a second note on the same item joins its rule and asks for new wording', () => {
  const dir = app();
  mark(dir, { 'copy/apple/name': wants('shorter') });
  harvestStyleRules(dir, RUN);
  wordRule(dir, 'r1', 'Keep names short.');
  mark(dir, { 'copy/apple/name': wants('no numbers') });
  assert.deepEqual(harvestStyleRules(dir, RUN).map((r) => [r.id, r.state]), [['r1', 'candidate']]);
  assert.deepEqual(harvestStyleRules(dir, RUN), []);
  const rules = loadProfile(dir).styleRules;
  assert.equal(rules.length, 1);
  assert.equal(rules[0].note, 'shorter / no numbers');
});

test('a worded rule is handed to its own stage only; a plain string goes to every stage', () => {
  const dir = app();
  const profile = loadProfile(dir);
  profile.styleRules = ['Never say "best".'];
  saveProfile(dir, profile);
  mark(dir, { 'copy/apple/name': wants('no exclamation marks'), 'video/preview-tablet': wants('slower') });
  harvestStyleRules(dir, RUN);
  const copyRule = loadProfile(dir).styleRules.find((r) => r.stage === 'copy');
  wordRule(dir, copyRule.id, 'No exclamation marks in store text.');
  assert.deepEqual(styleRulesFor(dir, 'copy'), [
    { id: null, text: 'Never say "best".', candidate: false },
    { id: copyRule.id, text: 'No exclamation marks in store text.', candidate: false },
  ]);
  assert.deepEqual(styleRulesFor(dir, 'video').map((r) => [r.text, r.candidate]), [
    ['Never say "best".', false], ['slower', true],
  ]);
  assert.equal(styleRulesFor(dir, 'shots').length, 1);
  assert.throws(() => wordRule(dir, 'r99', 'x'), /no style rule "r99"/);
  assert.throws(() => wordRule(dir, copyRule.id, '  '), /empty/);
});

test('the command: changes, rules, word-rule, redo, approved, and bad usage', () => {
  const dir = app();
  mark(dir, { 'copy/apple/name': wants('shorter') });
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', dir], { encoding: 'utf8' });
  const json = (...args) => {
    const done = cli(...args);
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout);
  };
  assert.equal(json('changes', '--run', RUN)[0].stage, 'copy');
  assert.equal(json('approved').ok, false);
  assert.equal(json('rules').added.length, 1);
  assert.equal(json('word-rule', 'r1', 'Keep names short.').rule, 'Keep names short.');
  assert.equal(json('rules', 'copy').rules[0].text, 'Keep names short.');
  assert.equal(json('redo', 'copy').stage, 'copy');
  for (const args of [[], ['redo'], ['word-rule', 'r1'], ['nonsense'], ['changes', '--nope']]) {
    assert.equal(cli(...args).status, 2, args.join(' '));
  }
  const failed = cli('redo', 'push');
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^sl-decide: cannot redo/);
});

test('approved lists what was seen, item by item', async () => {
  const dir = app();
  await approveByPage(dir);
  const v = approved(dir, RUN);
  assert.equal(v.ok, true);
  assert.deepEqual(Object.keys(v.seen), items(dir).map((i) => i.id));
  for (const [id, seen] of Object.entries(v.seen)) assert.equal(seen, itemFingerprint(dir, RUN, id), id);
});

test('approved turns false when a listing text is rewritten, even if it still passes', async () => {
  const dir = app();
  await approveByPage(dir);
  writeFileSync(path.join(dir, 'store/listing/apple/metadata/en-US/subtitle.txt'), 'Another subtitle\n');
  assert.deepEqual(items(dir).find((i) => i.id === 'copy/apple/subtitle').problems, []);
  const v = approved(dir, RUN);
  assert.deepEqual([v.ok, v.approvedAt, v.stores, v.seen], [false, null, [], {}]);
  assert.match(v.reason, /changed since.*copy\/apple\/subtitle/);
});

test('approved turns false when a picture is replaced under the same name', async () => {
  const dir = app();
  await approveByPage(dir);
  writeFileSync(path.join(dir, 'store/listing/apple/screenshots/en-US/01_apple-shot-ipad-13.png'), 'another picture');
  const v = approved(dir, RUN);
  assert.equal(v.ok, false);
  assert.match(v.reason, /changed since.*shots\/apple-shot-ipad-13\/1/);
});
