// Where one part reads what another wrote: the shapes must fit, and a rehearsal must never pass for the truth.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { RULES } from '../lib/care/alerts.mjs';
import { groupWork } from '../lib/care/feedback.mjs';
import { addFeedback } from '../lib/release/feedback.mjs';
import { PHASES, openRound, writeStatus } from '../lib/release/round.mjs';
import { createRound } from '../lib/rounds.mjs';
import { checkRejections } from '../lib/readiness.mjs';
import { assertValid } from '../lib/schema.mjs';
import { app, put } from './fixtures/care/kit.mjs';

test('a rejection or a pause is told once, and one seen in a rehearsal not at all', () => {
  const { dir, profile } = app({ live: [] });
  createRound(dir, 'release', { phases: PHASES, data: { stores: ['apple', 'play'], version: '1.2', builds: { apple: '7', play: '7' } } });
  const look = (mode) => {
    writeStatus(dir, openRound(dir), { review: { apple: { state: 'rejected', raw: 'REJECTED', mode } }, rollout: { play: { state: 'paused', percent: 5, mode } } });
    return ['rejection', 'rollout'].map((r) => RULES[r].run({ dir, profile, today: '2027-01-02' }).trips.length);
  };
  assert.deepEqual(look('rehearsal'), [0, 0]);
  assert.deepEqual(look('live'), [1, 1]);
});

test('a date nobody knows is not called due', () => {
  const { dir, profile } = app({ live: [] });
  put(path.join(dir, 'store/upkeep/calendar.json'), [
    { title: 'Membership', value: 'not known', note: '', level: 'soon', known: false },
    { title: 'Domain', value: '2027-01-05', note: '', level: 'soon', known: true, on: '2027-01-05' },
  ]);
  const { trips } = RULES.renewal.run({ dir, profile, today: '2027-01-02', rule: RULES.renewal.defaults });
  assert.deepEqual(trips.map((t) => /Domain/.test(t.text)), [true]);
});

test('testers\' words reach the one list, recorded ones only in a sample', () => {
  const items = ['testflight', 'testflight-rehearsal'].map((source) => ({ source, text: `from ${source}`, date: '2027-01-01' }));
  for (const [more, count] of [[{ live: [] }, 1], [{}, 2]]) {
    const { dir } = app(more);
    addFeedback(dir, items);
    assert.equal(groupWork(dir, 'x').items.length, count);
  }
});

test('what a store refused before is asked about before the next release', () => {
  const { dir } = app({ live: [] });
  const line = { id: 'rejection.apple.1-2-7', store: 'apple', level: 'NEEDS_OWNER', text: 'Apple rejected version 1.2', fix: 'Check the sign-in' };
  assertValid('readiness', line);
  assert.deepEqual(checkRejections({ appDir: dir, stores: ['apple'] }), []);
  put(path.join(dir, 'store/release/known-rejections.json'), [line]);
  assert.deepEqual(checkRejections({ appDir: dir, stores: ['apple'] }), [line]);
  assert.deepEqual(checkRejections({ appDir: dir, stores: ['play'] }), []);
});
