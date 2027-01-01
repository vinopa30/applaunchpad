import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAnswers, dataSafetyCsv, draftAnswers } from '../lib/forms.mjs';
import { runPaths } from '../lib/paths.mjs';
import { createRun } from '../lib/run-record.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const node = (...args) => spawnSync(process.execPath, args, { encoding: 'utf8' });
const template = () => JSON.parse(
  readFileSync(path.join(ROOT, 'sample', 'template', 'store', 'profile.phone.json'), 'utf8'));
const HEADER = 'Question ID (machine readable),Response ID (machine readable),Response value,'
  + 'Answer requirement,Human-friendly question label';
const COLLECTS = 'PSL_DATA_COLLECTION_COLLECTS_PERSONAL_DATA';
const one = (from, extra = {}) => ({ play: { 'data-safety': [{ field: COLLECTS, answer: false, from, ...extra }] } });

test('an answer with no profile fact behind it is refused and named', () => {
  const profile = template();
  assert.deepEqual(checkAnswers(one('collects'), profile), { ok: true, problems: [] });
  for (const from of ['ratings.violence', 'audience.nothing', 'constructor', 'links.privacy.length.x', '']) {
    const result = checkAnswers(one(from), profile);
    assert.equal(result.ok, false, from);
  }
  const { problems } = checkAnswers(one('made.up'), profile);
  assert.match(problems.join('\n'), /play data-safety .*PSL_DATA_COLLECTION.*"made\.up"/);
});

test('answers of the wrong shape are refused', () => {
  assert.equal(checkAnswers({ play: { 'data-safety': [{ field: 'a', answer: true }] } }, template()).ok, false);
  assert.equal(checkAnswers({ steam: {} }, template()).ok, false);
});

test('the first draft holds only what follows from the profile', () => {
  const blank = draftAnswers(template());
  assert.deepEqual(checkAnswers(blank, template()), { ok: true, problems: [] });
  assert.deepEqual(blank.play['data-safety'], [{ field: COLLECTS, answer: false, from: 'collects' }]);
  assert.equal(blank.play.price, undefined);
  assert.equal(blank.play.audience, undefined);
  assert.equal(blank.apple['age-rating'], undefined);
  assert.equal(blank.play['content-rating'], undefined);

  const profile = {
    ...template(),
    collects: ['crash reports'],
    price: { amount: 2.99, currency: 'USD', decidedOn: '2027-01-01', products: [] },
    audience: { appleKids: false, playTargetAges: ['13-15'], decidedOn: '2027-01-01' },
  };
  const full = draftAnswers(profile);
  assert.deepEqual(checkAnswers(full, profile), { ok: true, problems: [] });
  // what is collected and how is a judgment the session makes
  assert.equal(full.play['data-safety'], undefined);
  assert.deepEqual(full.play.price.find((a) => a.field === 'price'), { field: 'price', answer: 2.99, from: 'price.amount' });
  assert.deepEqual(full.play.audience, [{ field: 'targetAges', answer: ['13-15'], from: 'audience.playTargetAges' }]);
  assert.deepEqual(full.apple['age-rating'], [{ field: 'madeForKids', answer: false, from: 'audience.appleKids' }]);
});

test('the data safety file has the columns of Google\'s sample file', () => {
  assert.equal(dataSafetyCsv(one('collects')),
    `${HEADER}\r\n${COLLECTS},,FALSE,REQUIRED,Does your app collect or share any of the required user data types?\r\n`);
  const rows = dataSafetyCsv({ play: { 'data-safety': [
    { field: 'PSL_DATA_TYPES_LOCATION', answer: ['PSL_APPROX_LOCATION'], from: 'collects' },
    { field: 'PSL_DATA_USAGE_RESPONSES:PSL_APPROX_LOCATION:DATA_USAGE_USER_CONTROL', answer: 'PSL_DATA_USAGE_USER_CONTROL_REQUIRED', from: 'collects' },
  ] } }).split('\r\n');
  assert.equal(rows[1], 'PSL_DATA_TYPES_LOCATION,PSL_APPROX_LOCATION,TRUE,MULTIPLE_CHOICE,');
  assert.equal(rows[2], 'PSL_DATA_USAGE_RESPONSES:PSL_APPROX_LOCATION:DATA_USAGE_USER_CONTROL,PSL_DATA_USAGE_USER_CONTROL_REQUIRED,TRUE,SINGLE_CHOICE,');
  assert.equal(dataSafetyCsv({ apple: {} }), null);
  assert.throws(() => dataSafetyCsv(one('collects', { field: 'Collects data' })), /"Collects data" is not a data safety question id/);
});

test('sl-ready forms drafts, checks and writes the data safety file', () => {
  const dir = path.join(tmpDir(), 'app');
  assert.equal(node(path.join(ROOT, 'bin', 'sl-sample.mjs'), 'new', dir, '--profile', 'phone').status, 0);
  const run = createRun(dir, { app: 'Sample App', today: '2027-01-01' });
  const paths = runPaths(dir, run.id);
  const bin = path.join(ROOT, 'bin', 'sl-ready.mjs');
  const csv = path.join(paths.forms, 'data_safety.csv');

  const missing = node(bin, 'forms', '--dir', dir);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^sl-ready: no answers/);

  const drafted = node(bin, 'forms', '--dir', dir, '--draft');
  assert.equal(drafted.status, 0, drafted.stderr);
  assert.equal(JSON.parse(drafted.stdout).dataSafety, csv);
  assert.ok(existsSync(paths.answers) && existsSync(csv));

  // a second draft must not wipe what the session added
  assert.equal(node(bin, 'forms', '--dir', dir, '--draft').status, 1);

  mkdirSync(paths.forms, { recursive: true });
  writeFileSync(paths.answers, JSON.stringify(one('made.up')));
  const refused = node(bin, 'forms', '--dir', dir);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /made\.up/);
  assert.equal(existsSync(csv), false, 'an old file must not outlive refused answers');
});
