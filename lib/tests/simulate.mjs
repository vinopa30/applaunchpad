// The proof that this part works: made-up players with a planted effect go through the real code. Their game
// is the real kit, which reads the real settings file, splits them by itself and sends its events to the real
// receiver; the counted events are read and judged by the same code as in a real test.
// The owner's OK and the publishing are not in here: no script may give that OK. test/tests-economy.test.mjs
// has them.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKit, hash } from '../../adapters/analytics/kit.js';
import { createReceiver, fileStore } from '../../adapters/analytics/receiver.mjs';
import { addDays } from '../stats.mjs';
import { readEvents, testNumbers } from './analytics.mjs';
import { binomial, random } from './math.mjs';
import { planTest, statedRate } from './plan.mjs';
import { harmCheck, harmRule, readResult } from './read.mjs';
import { withTest } from './settings.mjs';

const START = '2027-01-04';
const DAY = 86400000;
const PLAN = [{ name: 'first_run' }, { name: 'session' }, { name: 'purchase', props: [{ name: 'cents', type: 'whole' }] }];
const BASE = 0.1;
export const SCENARIOS = Object.freeze({
  winner: { rate: 0.16, expected: 'winner', say: 'the variant really is better: 16 in 100 buy instead of 10' },
  nothing: { rate: 0.1, expected: 'no-difference', say: 'the variant changes nothing' },
  harm: { rate: 0.04, expected: 'stopped', say: 'the variant does harm: 4 in 100 buy instead of 10' },
});

const planned = () => planTest({ baseline: { value: BASE, source: 'planted' }, lift: { to: 0.15 }, rate: statedRate(1050), start: START, windowDays: 1 });

// The daily look, as the daily check does it: harm first, then the result.
function judge(spec, numbers) {
  const harm = harmCheck(spec, numbers);
  if (harm.stop) return { status: 'stopped', say: harm.say };
  const result = readResult(spec, numbers);
  return ['running', 'no-data'].includes(result.status) ? null : result;
}

async function oneStory(name, { seed }) {
  const { rate, expected, say } = SCENARIOS[name];
  const plan = planned();
  const spec = { plan, harm: harmRule(plan), valueCents: 300, currency: 'USD' };
  const settings = withTest({ schema: 1, version: 0, off: false, values: [], tests: [] }, {
    id: `t-sim-${name}`, goal: 'purchase', from: START, windowDays: 1,
    groups: [{ name: 'original', share: 0.5, set: [{ key: 'pack.coins', value: '1000' }] }, { name: 'variant', share: 0.5, set: [{ key: 'pack.coins', value: '1500' }] }],
  });
  const folder = mkdtempSync(path.join(os.tmpdir(), 'sl-simulate-'));
  const r = random(seed);
  let players = 0;
  try {
    for (let d = 0; d < plan.maxWeeks * 7; d += 1) {
      const date = addDays(START, d);
      const handle = createReceiver({ plan: PLAN, store: fileStore(folder), today: () => date });
      for (let i = 0; i < 150; i += 1) {
        players += 1;
        const kept = new Map([['sl.id', JSON.stringify(hash(`${seed}/${players}`).toString(16).padStart(8, '0').repeat(4))], ['sl.since', JSON.stringify({ day: date, existing: false })]]);
        const kit = createKit({
          config: { enabled: true, idKind: 'session', plan: PLAN, endpoint: 'https://example.com/events', settingsUrl: 'https://example.com/settings.json' },
          defaults: { 'pack.coins': 1000 }, now: () => Date.parse(date) + DAY / 2,
          storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) },
          fetch: async (url, options) => {
            if (options.method !== 'POST') return { ok: true, json: async () => settings };
            const { status } = await handle({ method: 'POST', body: options.body });
            return { ok: status === 204, status };
          },
        });
        const { values } = await kit.start();
        // what the game gave this player decides, not what this script thinks the group is
        if (r() < (values['pack.coins'] === 1500 ? rate : BASE)) kit.track('purchase', { cents: 299 });
        await kit.flush();
      }
      const numbers = testNumbers({ ...readEvents(folder), received: addDays(date, 1) }, { id: `t-sim-${name}`, groups: ['original', 'variant'], start: START });
      const end = judge(spec, numbers);
      if (end) return { scenario: name, planted: say, expected, got: end.status, ok: end.status === expected, day: d + 1, players, due: plan.due, say: end.say };
    }
    return { scenario: name, planted: say, expected, got: 'no result', ok: false, players };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// The same judgement many times, with counts only: how often each ending comes.
export function rates(name, { runs, seed }) {
  const plan = planned();
  const spec = { plan, harm: harmRule(plan) };
  const r = random(seed);
  const ends = {};
  for (let i = 0; i < runs; i += 1) {
    const days = [];
    let end = null;
    for (let d = 0; d < plan.maxWeeks * 7 && !end; d += 1) {
      const date = addDays(START, d);
      const group = (rate) => ({ players: 75, converted: binomial(r, 75, rate) });
      days.push({ date, groups: { original: group(BASE), variant: group(SCENARIOS[name].rate) } });
      end = judge(spec, { through: date, days });
    }
    ends[end.status] = (ends[end.status] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(ends).map(([k, v]) => [k, Number((v / runs).toFixed(4))]));
}

export async function simulate({ seed = 1, runs = 500 } = {}) {
  const stories = [];
  for (const name of Object.keys(SCENARIOS)) stories.push(await oneStory(name, { seed }));
  return {
    ok: stories.every((s) => s.ok), seed, stories,
    often: { runs, ...Object.fromEntries(Object.keys(SCENARIOS).map((n) => [n, rates(n, { runs, seed })])) },
    notInHere: 'the owner\'s OK and the publishing: no script can give that OK',
  };
}
