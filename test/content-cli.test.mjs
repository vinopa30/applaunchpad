import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { contentApp, SL, write } from './fixtures/content/app.mjs';

const run = (dir, ...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SL, ...args, '--dir', dir], { encoding: 'utf8' });
  return { status, stderr, value: stdout ? JSON.parse(stdout) : null };
};

test('the command answers in JSON, refuses with 1 and explains a wrong call with 2', async () => {
  const dir = await contentApp();
  const status = run(dir, 'status');
  assert.equal(status.status, 0);
  assert.equal(status.value.mode, 'rehearsal');
  assert.equal(run(dir, 'trial').value.checks.length, 3);
  for (const args of [[], ['channels', 'dance'], ['channels', 'brief'], ['results', '--size', 'many'], ['channels', 'connected', 'tiktok']]) {
    const wrong = run(dir, ...args);
    assert.equal(wrong.status, 2, args.join(' '));
    assert.match(wrong.stderr, /usage:/);
  }
  for (const args of [['batch', 'new'], ['queue'], ['schedule'], ['channels', 'brief', 'tiktok'], ['channels', 'ids'], ['plan', write(dir, 'p.json', {})], ['learnings', 'start']]) {
    const refused = run(dir, ...args);
    assert.equal(refused.status, 1, args.join(' '));
    assert.match(refused.stderr, /^sl-content: /);
    assert.doesNotMatch(refused.stderr, /usage:|    at /);
  }
  const given = run(dir, 'posting', write(dir, 'posting.json', { pullHours: 48 }), '--on', '2026-12-31');
  assert.equal(given.value.pullHours, 48);
  assert.equal(run(dir, 'results').value.next.new, 3);
});
