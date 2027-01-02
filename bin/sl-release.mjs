#!/usr/bin/env node
// One release of the app: its numbers, its build, the check, the testers, the review and the rollout.
import { readFileSync } from 'node:fs';
import { Usage, cli, readInput } from '../lib/cli.mjs';
import { listAsks } from '../lib/desk.mjs';
import { unfinished } from '../lib/once.mjs';
import { buildRound } from '../lib/release/build.mjs';
import { checkRound } from '../lib/release/check.mjs';
import { addFeedback, readTestflight } from '../lib/release/feedback.mjs';
import { proposeLearnings, startLearnings } from '../lib/release/learn.mjs';
import { askResume, askRollout, resumeRollout, stepRollout } from '../lib/release/rollout.mjs';
import { closeRound, earlierRounds, openRound, startRound } from '../lib/release/round.mjs';
import { askTesters, sendTesters } from '../lib/release/testers.mjs';
import { setVersions } from '../lib/release/version.mjs';
import { addReason, watchRound } from '../lib/release/watch.mjs';

const USAGE = `usage:
  sl-release start --commit <sha> --version <x.y.z> [--stores apple,play]
  sl-release status [--round <id>]
  sl-release version [--check] [--build <number>]
  sl-release build [--store apple|play] [--minutes <n>]
  sl-release check [--minutes <n>]
  sl-release testers-ask [--notes <file.txt>] [--external]
  sl-release testers-send [--store apple|play]
  sl-release watch
  sl-release rejection --store apple|play [--from <file.txt>] [--check <what to look at next time>]
  sl-release rollout-ask [--previous <version or build>]
  sl-release rollout-step
  sl-release resume-ask --store apple|play --why <text>
  sl-release rollout-resume --store apple|play
  sl-release feedback [--from <file.json>]
  sl-release learnings start|propose [--round <id>]
  sl-release close --as live|stopped [--why <text>]
Each takes --dir <app folder>. Exit 1 also when one store of several failed.`;

const need = (options, ...names) => {
  for (const n of names) if (options[n] === undefined) throw new Usage(`--${n} is missing`);
};
const minutes = ({ minutes: m }) => (m === undefined ? {} : { minutes: Number(m) });
const readText = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
};
// The result is printed either way; the exit code says whether something in it failed.
const failIf = (failed, result) => {
  if (failed) process.exitCode = 1;
  return result;
};
const lastRound = (dir) => earlierRounds(dir, null).at(-1) ?? null;
// a finished release can still be looked at and learned from
const anyRound = (dir, id) => {
  const round = id ? openRound(dir, id) : lastRound(dir);
  if (!round) throw new Error('there is no release yet; start one with sl-release start');
  return round;
};

function status(dir, id) {
  const round = anyRound(dir, id);
  const { commit, version, stores, builds = null, artifacts = {}, check = null, testers = {}, status: seen = {}, outcome = null } = round.data;
  return {
    round: round.id, phase: round.phase, outcome, commit, version, stores, builds, artifacts,
    check: check && { ok: check.ok, at: check.at, notPassed: check.lines.filter((l) => l.result !== 'passed') },
    testers, review: seen.review ?? {}, rollout: seen.rollout ?? {},
    asks: listAsks(dir, { part: 'release' }).filter(({ ask }) => ask.data?.round === round.id).map(({ ask, state, changed, note }) => ({ id: ask.id, title: ask.title, state, changed, note })),
    unfinished: unfinished(dir),
  };
}

await cli('release', USAGE, {
  start: {
    options: ['commit', 'version', 'stores'],
    run({ dir, profile, options }) {
      need(options, 'commit', 'version');
      const { round, notes } = startRound(dir, profile, options);
      return { round: round.id, ...round.data, notes };
    },
  },
  status: { options: ['round'], run: ({ dir, options }) => status(dir, options.round) },
  version: {
    options: ['build'],
    flags: ['check'],
    run: ({ dir, profile, options }) => setVersions(dir, profile, openRound(dir), options),
  },
  build: {
    options: ['store', 'minutes'],
    async run({ dir, profile, options }) {
      const stores = await buildRound(dir, profile, openRound(dir), { store: options.store, ...minutes(options) });
      return failIf(stores.some((s) => s.state !== 'built'), { stores });
    },
  },
  check: {
    options: ['minutes'],
    async run({ dir, profile, options }) {
      const result = await checkRound(dir, profile, openRound(dir), minutes(options));
      return failIf(!result.ok, result);
    },
  },
  'testers-ask': {
    options: ['notes'],
    flags: ['external'],
    run: ({ dir, profile, options }) => ({
      asks: askTesters(dir, profile, openRound(dir), { external: options.external, ...(options.notes === undefined ? {} : { notes: readText(options.notes).trim() }) }),
    }),
  },
  'testers-send': {
    options: ['store'],
    async run({ dir, profile, options }) {
      const result = await sendTesters(dir, profile, openRound(dir), { store: options.store });
      return failIf(result.stores.some((s) => s.state === 'failed'), result);
    },
  },
  watch: {
    async run({ dir, profile }) {
      const result = await watchRound(dir, profile, openRound(dir));
      return failIf(result.stores.some((s) => s.problem), result);
    },
  },
  rejection: {
    options: ['store', 'from', 'check'],
    run({ dir, options }) {
      need(options, 'store');
      return addReason(dir, openRound(dir), { store: options.store, check: options.check, reason: options.from === undefined ? undefined : readText(options.from) });
    },
  },
  'rollout-ask': {
    options: ['previous'],
    run: ({ dir, profile, options }) => ({ ask: askRollout(dir, profile, openRound(dir), { previous: options.previous }) }),
  },
  'rollout-step': {
    async run({ dir, profile }) {
      const result = await stepRollout(dir, profile, openRound(dir));
      return failIf(result.stores.some((s) => s.did === 'failed'), result);
    },
  },
  'resume-ask': {
    options: ['store', 'why'],
    run({ dir, profile, options }) {
      need(options, 'store', 'why');
      return { ask: askResume(dir, profile, openRound(dir), options) };
    },
  },
  'rollout-resume': {
    options: ['store'],
    run({ dir, profile, options }) {
      need(options, 'store');
      return resumeRollout(dir, profile, openRound(dir), { store: options.store });
    },
  },
  feedback: {
    options: ['from'],
    run: ({ dir, profile, options }) => (options.from === undefined ? readTestflight(dir, profile, lastRound(dir)) : addFeedback(dir, readInput(options.from))),
  },
  learnings: {
    args: [1, 1],
    options: ['round'],
    run({ dir, profile, args, options }) {
      if (args[0] === 'start') return startLearnings(dir, profile);
      if (args[0] === 'propose') return proposeLearnings(dir, profile, anyRound(dir, options.round));
      throw new Usage(`unknown word "${args[0]}"`);
    },
  },
  close: {
    options: ['as', 'why'],
    run({ dir, options }) {
      need(options, 'as');
      const round = closeRound(dir, openRound(dir), options);
      return { round: round.id, outcome: round.data.outcome };
    },
  },
});
