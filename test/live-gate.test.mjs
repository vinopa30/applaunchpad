import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WHATS, assertLive, modeFor } from '../lib/live-gate.mjs';

const both = { push: true, browser: true };

test('the gate knows its own kinds of write only, and each is a rehearsal until its own switch is on', () => {
  assert.deepEqual([...WHATS], ['push', 'browser', 'site', 'domain', 'release', 'rollout', 'channels', 'schedule', 'replies', 'tests', 'tasks']);
  for (const what of WHATS) {
    assert.equal(modeFor({ live: both }, what), ['push', 'browser'].includes(what) ? 'live' : 'rehearsal');
    assert.equal(modeFor({ sample: true, live: { [what]: true } }, what), 'rehearsal');
  }
  assert.throws(() => modeFor({ live: both }, 'ads'), /"ads"/);
  assert.throws(() => assertLive({ live: both }, undefined), /"undefined"/);
});

test('live needs the switch to be exactly true, one switch per kind of write', () => {
  assert.equal(modeFor({ live: { push: true } }, 'push'), 'live');
  assert.equal(modeFor({ live: { push: true } }, 'browser'), 'rehearsal');
  assert.equal(modeFor({ live: { push: 'true' } }, 'push'), 'rehearsal');
  assert.equal(modeFor({ live: { push: 1 } }, 'push'), 'rehearsal');
});

test('a missing live key, live block or profile means rehearsal', () => {
  assert.equal(modeFor({ live: {} }, 'push'), 'rehearsal');
  assert.equal(modeFor({}, 'push'), 'rehearsal');
  assert.equal(modeFor(undefined, 'browser'), 'rehearsal');
});

test('a sample profile is never live', () => {
  assert.equal(modeFor({ sample: true, live: both }, 'push'), 'rehearsal');
  assert.equal(modeFor({ sample: true, live: both }, 'browser'), 'rehearsal');
  // a badly typed mark still counts as a mark
  assert.equal(modeFor({ sample: 'true', live: both }, 'push'), 'rehearsal');
  assert.equal(modeFor({ sample: false, live: both }, 'push'), 'live');
});

test('assertLive passes when live and says why when it is a rehearsal', () => {
  assert.doesNotThrow(() => assertLive({ live: both }, 'push'));
  assert.throws(() => assertLive({ sample: true, live: both }, 'push'), /rehearsal.*sample/);
  assert.throws(() => assertLive({ live: {} }, 'browser'), /rehearsal.*live\.browser/);
});
