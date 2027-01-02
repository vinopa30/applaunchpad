// The command a session really types, through a whole rehearsal.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { listAsks, markAsk } from '../lib/desk.mjs';
import { makeApp } from './fixtures/release/app.mjs';
import { tmpDir } from './helpers.mjs';

const BIN = fileURLToPath(new URL('../bin/sl-release.mjs', import.meta.url));
const ANSWERS = fileURLToPath(new URL('./fixtures/release/answers.json', import.meta.url));
function run(dir, ...args) {
  const ran = spawnSync(process.execPath, [BIN, ...args, '--dir', dir], { encoding: 'utf8' });
  return { code: ran.status, said: ran.stderr, out: ran.stdout ? JSON.parse(ran.stdout) : null };
}
const good = (dir, ...args) => {
  const ran = run(dir, ...args);
  assert.equal(ran.code, 0, `${args.join(' ')}: ${ran.said}${JSON.stringify(ran.out)}`);
  return ran.out;
};
const approve = (dir) => {
  for (const { ask, state } of listAsks(dir, { part: 'release' })) if (state !== 'ok') markAsk(dir, ask.id, { state: 'ok' });
};

test('a whole rehearsal, from the commit to the learnings', () => {
  const dir = makeApp();
  const notes = path.join(tmpDir(), 'notes.txt');
  writeFileSync(notes, 'Try the new level\n');
  assert.equal(good(dir, 'start', '--commit', 'HEAD', '--version', '1.2.0').version, '1.2.0');
  assert.match(run(dir, 'version').said, /show these edits first/);
  good(dir, 'version', '--check');
  assert.deepEqual(good(dir, 'version').builds, { apple: '7', play: '7' });
  assert.ok(good(dir, 'build').stores.every((s) => s.state === 'built'));
  assert.equal(good(dir, 'check').failed, 0);
  assert.equal(good(dir, 'testers-ask', '--notes', notes).asks.length, 2);
  const early = run(dir, 'testers-send');
  assert.deepEqual([early.code, early.out.stores.map((s) => s.state)], [1, ['failed', 'failed']]);
  approve(dir);
  assert.deepEqual(good(dir, 'testers-send').stores.map((s) => s.state), ['rehearsed', 'rehearsed']);

  const blind = run(dir, 'watch');
  assert.deepEqual([blind.code, blind.out.stores.map((s) => s.state)], [1, [null, null]]);
  copyFileSync(ANSWERS, path.join(dir, 'store/fixture-release.json'));
  assert.deepEqual(good(dir, 'watch').stores.map((s) => s.state), ['live', 'live']);
  good(dir, 'rollout-ask');
  approve(dir);
  assert.deepEqual(good(dir, 'rollout-step').stores.map((s) => s.did), ['held', 'held']);
  assert.match(run(dir, 'resume-ask', '--store', 'play', '--why', 'x').said, /did not show/);
  assert.match(run(dir, 'rollout-resume', '--store', 'play').said, /nothing called/);
  assert.match(run(dir, 'rejection', '--store', 'play', '--check', 'x').said, /no rejection/);
  assert.equal(good(dir, 'feedback').added, 0);
  const now = good(dir, 'status');
  assert.deepEqual([now.phase, now.asks.length, now.unfinished], ['rollout', 3, []]);
  assert.equal(good(dir, 'close', '--as', 'live').outcome, 'rehearsed');
  assert.equal(good(dir, 'status').phase, 'done');
  assert.deepEqual(good(dir, 'learnings', 'propose').proposals, []);
  assert.equal(good(dir, 'learnings', 'start').numbers.releasesLive, 0);
  assert.ok(!existsSync(path.join(dir, 'store/desk/ledger')));
});

test('a wrong call gets the usage, a refusal the reason', () => {
  const dir = makeApp();
  for (const args of [['start'], ['learnings', 'what'], ['rejection'], ['close'], ['send']]) assert.equal(run(dir, ...args).code, 2, args.join(' '));
  for (const args of [['version'], ['build'], ['check'], ['watch'], ['rollout-step'], ['status'], ['close', '--as', 'live'], ['learnings', 'propose']]) {
    const ran = run(dir, ...args);
    assert.deepEqual([ran.code, ran.out], [1, null], args.join(' '));
    assert.match(ran.said, /^sl-release: (there is no release yet|no release is under way)/);
  }
  assert.match(run(dir, 'feedback', '--from', 'not-there.json').said, /cannot read/);
});
