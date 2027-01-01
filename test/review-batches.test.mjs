import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { batches, carryToReviewPage, parseFindings, recordFindings, round } from '../lib/review-findings.mjs';
import { createRun, setPhase } from '../lib/run-record.mjs';
import { reviewState } from '../review/server.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'sl-review-batches.mjs');
const PROFILE = path.join(ROOT, 'test', 'fixtures', 'run', 'store', 'profile.json'); // main target: tablet

function put(file, text = file) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

// Nothing here opens the pictures, so any bytes stand in for them.
function app({ perSlot = 10, cuts = ['preview-phone', 'preview-tablet', 'promo-wide'] } = {}) {
  const dir = tmpDir();
  put(appPaths(dir).profile, readFileSync(PROFILE, 'utf8'));
  const { id } = createRun(dir, { app: 'Sample App' });
  const run = runPaths(dir, id);
  const { listing, assets } = appPaths(dir);
  const pictures = [];
  const add = (file, slot) => {
    pictures.push({ file, slot });
    put(path.join(listing, file));
  };
  for (const slot of ['apple-shot-iphone-large', 'apple-shot-ipad-13']) {
    for (let n = 1; n <= perSlot; n++) add(`apple/screenshots/en-US/${String(n).padStart(2, '0')}_${slot}.png`, slot);
  }
  for (const [slot, folder] of [['play-shot-phone', 'phoneScreenshots'], ['play-shot-tablet-7', 'sevenInchScreenshots']]) {
    for (let n = 1; n <= 3; n++) add(`play/en-US/images/${folder}/0${n}.png`, slot);
  }
  add('play/en-US/images/featureGraphic.png', 'play-feature-graphic');
  add('play/en-US/images/icon.png', 'play-icon');
  put(assets, JSON.stringify({ pictures, videos: [] }));
  put(run.cuts, JSON.stringify({ run: id, cuts: cuts.map((c) => ({ id: c, preset: c, file: `${c}.mp4`, ok: true })) }));
  for (const c of cuts) {
    put(path.join(run.cutsDir, `${c}.mp4`));
    put(path.join(run.contactDir, `${c}.png`));
  }
  return { dir, id, run, listing, pictures };
}

const items = (list) => list.flatMap((b) => b.items);
const why = (run) => JSON.parse(readFileSync(path.join(run.dir, 'why.json'), 'utf8'));
const FIRST = 'shots/apple-shot-ipad-13/1';

test('batches never exceed the size limit and cover every file exactly once', () => {
  const a = app();
  for (const maxPerBatch of [1, 3, 8]) {
    const list = batches(a.dir, a.id, { maxPerBatch });
    assert.ok(list.every((b) => b.items.length >= 1 && b.items.length <= maxPerBatch));
    const got = items(list).map((i) => i.file).sort();
    const want = [
      ...a.pictures.filter((p) => p.slot !== 'play-icon').map((p) => path.join(a.listing, p.file)),
      ...['preview-phone', 'preview-tablet', 'promo-wide'].map((c) => path.join(a.run.contactDir, `${c}.png`)),
    ].sort();
    assert.deepEqual(got, want);
    assert.equal(new Set(list.map((b) => b.id)).size, list.length);
  }
});

test('shots are grouped by slot, the main target first, with the review page ids', () => {
  const a = app();
  const list = batches(a.dir, a.id);
  const shots = list.filter((b) => b.kind === 'shots');
  const slots = items(shots).map((i) => i.slot);
  assert.deepEqual([...new Set(slots)], ['apple-shot-ipad-13', 'play-shot-tablet-7',
    'apple-shot-iphone-large', 'play-shot-phone', 'play-feature-graphic']);
  // one run of each slot
  assert.equal(slots.filter((s, i) => s !== slots[i - 1]).length, 5);
  assert.equal(items(shots)[0].itemId, FIRST);
  for (const b of list) assert.equal(path.basename(b.brief), b.kind === 'shots' ? 'SHOTS-REVIEWER.md' : 'VIDEO-REVIEWER.md');
  const shown = reviewState(a.dir, a.id).sections.flatMap((s) => s.groups.flatMap((g) => g.items))
    .map((i) => i.id).filter((i) => /^(shots|video)\//.test(i));
  assert.deepEqual(items(list).map((i) => i.itemId).sort(), shown.sort());
});

test('a cut without a contact sheet is an error, not left out', () => {
  const a = app();
  unlinkSync(path.join(a.run.contactDir, 'promo-wide.png'));
  assert.throws(() => batches(a.dir, a.id), /promo-wide.*sl-contact/);
});

test('a finding without an item id is refused, not dropped', () => {
  const got = parseFindings([
    `${FIRST} | fix | caption cut off on the right`,
    'the second picture looks odd',
    ' | fix | nothing to point at',
    'icon | fix | not a composite or a cut',
    'video/preview-phone | bad | unknown severity',
    'video/preview-phone | fix | black frames | redo: everything',
    'video/preview-phone | fix | black frames | redo: shoot',
  ].join('\n'));
  assert.deepEqual(got.findings, [
    { itemId: FIRST, severity: 'fix', text: 'caption cut off on the right', redo: null },
    { itemId: 'video/preview-phone', severity: 'fix', text: 'black frames', redo: 'shoot' },
  ]);
  assert.equal(got.refused.length, 5);
  assert.equal(got.refused[0].line, 'the second picture looks odd');
});

test('an id the run does not have is refused', () => {
  const got = parseFindings('video/nope | fix | black', { ids: new Set([FIRST]) });
  assert.deepEqual(got.findings, []);
  assert.equal(got.refused.length, 1);
});

test('no findings parses to an empty list; an empty reply does not', () => {
  assert.deepEqual(parseFindings('no findings\n'), { findings: [], refused: [] });
  assert.equal(parseFindings('  \n').refused.length, 1);
  assert.equal(parseFindings(`no findings\n${FIRST} | fix | x`).refused.length, 1);
});

const finding = (itemId, extra = {}) => ({ itemId, severity: 'fix', text: 'black frames', redo: null, ...extra });

test('the first round sends back by stage; redo: shoot routes to shoot', () => {
  const a = app();
  assert.equal(round(a.dir, a.id), 0);
  const got = recordFindings(a.dir, a.id, [
    finding(FIRST),
    finding('video/preview-phone'),
    finding('video/preview-tablet', { redo: 'shoot' }),
    finding('video/promo-wide', { severity: 'note' }),
  ]);
  assert.equal(got.round, 1);
  assert.deepEqual(got.sendBack, {
    shots: [FIRST], video: ['video/preview-phone'], shoot: ['video/preview-tablet'],
  });
  assert.deepEqual(got.carry.map((f) => f.itemId), ['video/promo-wide']);
  assert.equal(round(a.dir, a.id), 1);
  // a second reply of the same round
  assert.equal(recordFindings(a.dir, a.id, [finding('shots/apple-shot-ipad-13/2')]).round, 1);
});

test('a second round carries to the review page instead of sending back', async () => {
  const a = app();
  recordFindings(a.dir, a.id, [finding(FIRST)]);
  put(path.join(a.listing, 'apple/screenshots/en-US/01_apple-shot-ipad-13.png'), 'made again');
  put(path.join(a.run.dir, 'why.json'), JSON.stringify({ [FIRST]: 'Shows the garden.' }));
  const got = recordFindings(a.dir, a.id, [finding(FIRST), finding('shots/apple-shot-ipad-13/2')]);
  assert.equal(got.round, 2);
  assert.deepEqual(got.sendBack, {});
  assert.equal(got.carry.length, 2);
  carryToReviewPage(a.dir, a.id, got.carry);
  carryToReviewPage(a.dir, a.id, got.carry);
  assert.equal(why(a.run)[FIRST], 'Shows the garden. Reviewer: black frames');
  assert.equal(why(a.run)['shots/apple-shot-ipad-13/2'], 'Reviewer: black frames');
  // video had no send-back, so its first review still gets one
  assert.deepEqual(recordFindings(a.dir, a.id, [finding('video/preview-phone')]).sendBack, { video: ['video/preview-phone'] });
});

test('a redo that remakes the same bytes still counts, from the run history', async () => {
  const a = app();
  recordFindings(a.dir, a.id, [finding('video/preview-phone')]);
  await sleep(5);
  setPhase(a.dir, a.id, 'video');
  assert.equal(recordFindings(a.dir, a.id, []).round, 2);
  assert.deepEqual(recordFindings(a.dir, a.id, [finding('video/preview-phone')]).sendBack, {});
});

test('the command prints batches and records a reply', () => {
  const a = app();
  const sl = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', a.dir], { encoding: 'utf8' });
  const listed = sl();
  assert.equal(listed.status, 0, listed.stderr);
  assert.ok(JSON.parse(listed.stdout).batches.length > 1);

  const reply = path.join(tmpDir(), 'reply.txt');
  writeFileSync(reply, `${FIRST} | fix | cut off\nvideo/preview-phone | note | slow start\nsomething else\n`);
  const done = sl('record', '--from', reply);
  assert.equal(done.status, 1);
  assert.match(done.stderr, /^sl-review-batches: /);
  const out = JSON.parse(done.stdout);
  assert.equal(out.recorded.length, 2);
  assert.equal(out.refused.length, 1);
  assert.equal(out.round, 1);
  assert.deepEqual(out.sendBack, { shots: [FIRST] });
  assert.deepEqual(out.carry.map((f) => f.itemId), ['video/preview-phone']);
  assert.equal(why(a.run)['video/preview-phone'], 'Reviewer: slow start');

  assert.equal(sl('record').status, 2);
  assert.equal(sl('bogus').status, 2);
});
