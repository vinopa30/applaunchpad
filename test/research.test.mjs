import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { readFindings } from '../lib/price.mjs';
import { saveProfile } from '../lib/profile.mjs';
import {
  AREAS, CLAIM_PATTERNS, SIGNALS, STORE_AREAS,
  addFinding, findingId, forArea, index, setWhy, stale, why, whyFor,
} from '../lib/research.mjs';
import { createRun } from '../lib/run-record.mjs';
import { tmpDir } from './helpers.mjs';

const BIN = fileURLToPath(new URL('../bin/sl-research.mjs', import.meta.url));
const BRIEF = new URL('../briefs/RESEARCHER.md', import.meta.url);
const good = JSON.parse(readFileSync(new URL('./fixtures/shapes/profile.good.json', import.meta.url), 'utf8'));
const TODAY = '2027-01-01';

const finding = (more) => ({
  area: 1, date: TODAY, source: 'https://example.com/moss-meadow', sureness: 'seen',
  text: 'Moss Meadow is a paid gardening game.', ...more,
});

function daysAgo(n) {
  return new Date(Date.parse(TODAY) - n * 86_400_000).toISOString().slice(0, 10);
}

const add = (dir, more) => addFinding(dir, finding(more), { today: TODAY });

test('there are 28 areas in order, and the Store areas are 1 to 12 and 28', () => {
  assert.deepEqual(AREAS.map((a) => a.n), Array.from({ length: 28 }, (_, i) => i + 1));
  assert.ok(AREAS.every((a) => a.name && ['store', 'ads', 'content', 'site', 'tests', 'all'].includes(a.section)));
  assert.equal(AREAS[7].name, 'Price');
  assert.deepEqual(STORE_AREAS, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 28]);
});

test('a finding is stored one per line in its area file, with an id derived from what it says', () => {
  const dir = tmpDir();
  const { id, added } = add(dir, { area: '4' });
  assert.equal(added, true);
  assert.match(id, /^a04-[0-9a-f]{8}$/);
  const lines = readFileSync(path.join(appPaths(dir).research, 'area-04.jsonl'), 'utf8').trim().split('\n');
  assert.deepEqual(lines.map((l) => JSON.parse(l)), [finding({ area: 4 })]);
  assert.equal(findingId(finding({ area: 4 })), id);
  const reordered = Object.fromEntries(Object.entries(finding({ area: 4 })).reverse());
  assert.equal(findingId(reordered), id);
});

test('an identical finding is not written twice', () => {
  const dir = tmpDir();
  const first = add(dir);
  assert.deepEqual(add(dir), { id: first.id, added: false });
  assert.equal(forArea(dir, 1).length, 1);
});

test('a finding with no source is refused', () => {
  const dir = tmpDir();
  const { source, ...none } = finding();
  assert.throws(() => addFinding(dir, none, { today: TODAY }), /source/);
  assert.throws(() => add(dir, { source: '' }), /source/);
  assert.throws(() => add(dir, { source: '   ' }), /source/);
  assert.equal(existsSync(appPaths(dir).research), false);
});

test('a future date, an area outside 1 to 28, a wrong shape and empty text are refused', () => {
  const dir = tmpDir();
  assert.throws(() => add(dir, { date: '2027-01-02' }), /future/);
  assert.throws(() => add(dir, { date: '2026-02-30' }), /date/);
  for (const area of [0, 29, 1.5, 'ads']) assert.throws(() => add(dir, { area }), /area/);
  assert.throws(() => add(dir, { sureness: 'guess' }), /sureness/);
  assert.throws(() => add(dir, { text: '  ' }), /text/);
  assert.throws(() => add(dir, { note: 'extra' }), /note/);
  assert.throws(() => addFinding(dir, null, { today: TODAY }));
  assert.equal(existsSync(appPaths(dir).research), false);
});

test('a finding 61 days old is listed as stale and one 60 days old is not', () => {
  const dir = tmpDir();
  const old = add(dir, { date: daysAgo(61), text: 'old' });
  add(dir, { date: daysAgo(60), text: 'kept' });
  assert.deepEqual(stale(dir, { today: TODAY }).map((f) => f.id), [old.id]);
  assert.deepEqual(index(dir, { today: TODAY })[0].stale, [old.id]);
  assert.equal(stale(dir, { today: TODAY, days: 61 }).length, 0);
});

test('the index lists areas with no findings as empty, not missing', () => {
  const dir = tmpDir();
  add(dir, { area: 8, date: daysAgo(3), text: 'one' });
  add(dir, { area: 8, date: daysAgo(1), text: 'two' });
  const rows = index(dir, { today: TODAY });
  assert.equal(rows.length, 28);
  assert.deepEqual(rows[7], { n: 8, name: 'Price', count: 2, newest: daysAgo(1), stale: [], empty: false });
  assert.deepEqual(rows[27], { n: 28, name: AREAS[27].name, count: 0, newest: null, stale: [], empty: true });
  assert.equal(rows.filter((r) => r.empty).length, 27);
  assert.equal(index(tmpDir(), { today: TODAY }).filter((r) => r.empty).length, 28);
});

const CLAIMS = [
  'This caption style works.', 'The first clip worked well.', 'What is working for them.',
  'The ad performs strongly.', 'A video lead converts better.', 'The winning layout.',
  'Their best-performing screenshot.', 'A high converting hook.', 'The format outperforms stills.',
  'A proven formula.', 'An effective opening.', 'A successful subtitle.', 'Garden words boost downloads.',
  'It works on TikTok.',
];

test('an "it works" claim without a signal marker is refused, and with one is accepted', () => {
  const dir = tmpDir();
  for (const text of CLAIMS) {
    assert.throws(() => add(dir, { text }), /signal/, text);
    assert.equal(add(dir, { text: `${text} signal: shared-pattern` }).added, true, text);
  }
  for (const signal of SIGNALS) assert.equal(add(dir, { text: `It works (${signal}). signal: ${signal}.` }).added, true);
  assert.throws(() => add(dir, { text: 'It works. signal: one-example' }), /signal/);
  assert.throws(() => add(dir, { text: 'signal: long-running, and it works.' }), /signal/);
  assert.ok(CLAIM_PATTERNS.length > 0);
});

test('ordinary words about a game are not taken for an "it works" claim', () => {
  const dir = tmpDir();
  for (const text of [
    'The description says it works offline.', 'It works without a network.', 'It works on iPad.',
    'The listing calls itself award-winning.', 'You run a working farm.', 'Fireworks and workshops.',
  ]) assert.equal(add(dir, { text }).added, true, text);
});

test('the price summary reads an area-08 file written here', () => {
  const dir = tmpDir();
  add(dir, { area: 8, text: 'Moss Meadow sells for $4.99.' });
  const { findings, skipped } = readFindings(dir);
  assert.equal(skipped, 0);
  assert.deepEqual(findings, [finding({ area: 8, text: 'Moss Meadow sells for $4.99.' })]);
});

test('findings in other files of the research folder are read too, and counted once', () => {
  const dir = tmpDir();
  const { id } = add(dir, { area: 5 });
  writeFileSync(path.join(appPaths(dir).research, 'extra.json'), JSON.stringify([finding({ area: 5 })]));
  assert.deepEqual(forArea(dir, 5).map((f) => f.id), [id]);
  assert.throws(() => forArea(dir, 29), /area/);
});

test('a why lookup returns the finding it points to', () => {
  const dir = tmpDir();
  const { id } = add(dir, { area: 5 });
  add(dir, { area: 5, text: 'another' });
  assert.deepEqual(why(dir, id), { id, ...finding({ area: 5 }) });
  assert.equal(why(dir, 'a05-00000000'), null);
});

function appWithRun() {
  const dir = tmpDir();
  saveProfile(dir, structuredClone(good));
  const run = createRun(dir, { app: 'Sample App', today: TODAY }).id;
  return { dir, run };
}

test('setWhy writes the review line into why.json and keeps the other lines', () => {
  const { dir, run } = appWithRun();
  const { id } = add(dir, { area: 5 });
  const file = path.join(runPaths(dir, run).dir, 'why.json');
  writeFileSync(file, JSON.stringify({ icon: 'A clear shape.' }));
  setWhy(dir, run, 'shots/phone-6.9/1', id, 'Garden shown first.', { today: TODAY });
  const text = `Garden shown first. (research ${id}: https://example.com/moss-meadow)`;
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { icon: 'A clear shape.', 'shots/phone-6.9/1': text });
  assert.deepEqual(whyFor(dir, run, 'shots/phone-6.9/1'), { text, finding: why(dir, id) });
  assert.deepEqual(whyFor(dir, run, 'icon'), { text: 'A clear shape.', finding: null });
  assert.equal(whyFor(dir, run, 'price'), null);
});

test('setWhy refuses a stale or unknown finding, a bad item id and an empty reason', () => {
  const { dir, run } = appWithRun();
  const old = add(dir, { date: daysAgo(61) });
  const fresh = add(dir, { text: 'fresh' });
  const opts = { today: TODAY };
  assert.throws(() => setWhy(dir, run, 'icon', old.id, 'r', opts), /older than 60 days/);
  assert.throws(() => setWhy(dir, run, 'icon', 'a01-00000000', 'r', opts), /no finding/);
  assert.throws(() => setWhy(dir, run, 'shots/1', fresh.id, 'r', opts), /item id/);
  assert.throws(() => setWhy(dir, run, 'icon', fresh.id, ' ', opts), /reason/);
  assert.throws(() => setWhy(dir, '2027-01-01-z', 'icon', fresh.id, 'r', opts), /no run/);
  assert.equal(existsSync(path.join(runPaths(dir, run).dir, 'why.json')), false);
});

test('setWhy does not write over a why.json it cannot read', () => {
  const { dir, run } = appWithRun();
  const { id } = add(dir);
  const file = path.join(runPaths(dir, run).dir, 'why.json');
  writeFileSync(file, '{"icon": ');
  assert.throws(() => setWhy(dir, run, 'icon', id, 'r', { today: TODAY }), /why\.json/);
  assert.equal(readFileSync(file, 'utf8'), '{"icon": ');
});

const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });

test('sl-research adds from a file, says what it refused and exits 1', () => {
  const { dir, run } = appWithRun();
  const from = path.join(tmpDir(), 'found.json');
  const past = { date: '2026-01-05' };
  writeFileSync(from, JSON.stringify([finding(past), finding({ ...past, source: '' }), finding(past)]));
  const result = cli('add', '--dir', dir, '--from', from);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /^sl-research:/);
  const out = JSON.parse(result.stdout);
  assert.equal(out.added, 1);
  assert.equal(out.duplicates, 1);
  assert.equal(out.refused.length, 1);
  assert.equal(out.refused[0].entry, 2);
  assert.match(out.refused[0].reason, /source/);

  const id = findingId(finding(past));
  writeFileSync(from, JSON.stringify(finding({ ...past, area: 4 })));
  assert.equal(cli('add', '--dir', dir, '--from', from).status, 0);
  assert.equal(JSON.parse(cli('index', '--dir', dir).stdout).areas.length, 28);
  assert.ok(JSON.parse(cli('stale', '--dir', dir).stdout).stale.some((f) => f.id === id));
  assert.equal(JSON.parse(cli('area', '1', '--dir', dir).stdout).findings[0].id, id);
  assert.equal(JSON.parse(cli('why', id, '--dir', dir).stdout).finding.id, id);

  const now = new Date().toLocaleDateString('en-CA');
  writeFileSync(from, JSON.stringify(finding({ date: now })));
  cli('add', '--dir', dir, '--from', from);
  const fresh = findingId(finding({ date: now }));
  const set = cli('why', fresh, '--dir', dir, '--item', 'icon', '--reason', 'Clear shape.', '--run', run);
  assert.equal(set.status, 0, set.stderr);
  assert.match(JSON.parse(cli('why', '--item', 'icon', '--dir', dir).stdout).text, /Clear shape\./);
});

test('sl-research exits 2 on bad usage and 1 on a folder that is not an app', () => {
  assert.equal(cli().status, 2);
  assert.equal(cli('add').status, 2);
  assert.equal(cli('area').status, 2);
  assert.equal(cli('nonsense').status, 2);
  assert.equal(cli('index', '--bogus').status, 2);
  const empty = tmpDir();
  mkdirSync(path.join(empty, 'x'));
  const result = cli('index', '--dir', path.join(empty, 'x'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^sl-research:/);
});

test('the researcher brief names every marker, every claim word and each area it covers', () => {
  const brief = readFileSync(BRIEF, 'utf8');
  for (const signal of SIGNALS) assert.ok(brief.includes(`signal: ${signal}`), signal);
  for (const { n, name } of AREAS.filter((a) => STORE_AREAS.includes(a.n))) {
    assert.ok(brief.includes(`### ${n}. ${name}`), name);
  }
  for (const { words } of CLAIM_PATTERNS) assert.ok(brief.includes(words), words);
});
