#!/usr/bin/env node
// An ads round: research, the owner's pick, the kit, two reviews, the hand-off and the results. It makes files
// and a plan. It creates no campaign, touches no ad account and spends nothing.
import { cli, readInput } from '../lib/cli.mjs';
import { loadPlatforms, PLATFORMS, recordFacts, staleFacts } from '../lib/ads/facts.mjs';
import { makeHandoff } from '../lib/ads/handoff.mjs';
import { makeKit } from '../lib/ads/kit.mjs';
import { appleLink, askPick, decide } from '../lib/ads/plan.mjs';
import { makeWork, takeResearch } from '../lib/ads/research.mjs';
import { adsResults, recordStart, startLearnings } from '../lib/ads/results.mjs';
import { adultBatch, askReview, recordAdults, waiting } from '../lib/ads/review.mjs';
import { files, openRound, runningRound, startRound } from '../lib/ads/round.mjs';
import { latestRound } from '../lib/rounds.mjs';

const USAGE = `usage:
  sl-ads start                                  a new round, or the one still open
  sl-ads status                                 where the round is, and what comes next
  sl-ads facts [--platform <id>] [--from <file.json>]   the platforms' rules; --from records re-read ones
  sl-ads research [--from <file.json>]          the researcher's work file; --from takes its answer
  sl-ads pick                                   ask the owner on the desk where to test, and with how much
  sl-ads decide --markets <platform/COUNTRY/store,...> --budget "<amount> <CUR> total|day" --on <date>
  sl-ads apple-link --app-id <number> --provider-token <number> --on <date>
  sl-ads kit [--from <kit.json>]                check the kit, render it, list missing footage
  sl-ads adults [--from <verdicts.json>]        the batch for the "made for adults" reviewer; --from records it
  sl-ads review                                 put each passed ad on the desk
  sl-ads handoff                                the folder per platform and the plan, approved ads only
  sl-ads started --on <date>                    the day the owner switched the campaigns on
  sl-ads results                                cost per buyer and the plan's rule, from the collected numbers
  sl-ads learnings start                        save the first results as the starting point
Dates are YYYY-MM-DD; [--dir <app folder>] goes with every command.
"decide", "apple-link" and "started" record only what the owner has said.`;

const NEXT = {
  research: 'sl-ads research, then the researcher, then sl-ads research --from',
  pick: 'sl-ads pick, then the owner decides, then sl-ads decide',
  kit: 'write kit.json, sl-ads kit, then sl-ads adults, then sl-ads review',
  review: 'the owner marks the ads on the desk, then sl-ads handoff',
  handoff: 'the owner creates and switches on the campaigns, then sl-ads started',
};
const need = (options, names) => {
  const absent = names.filter((n) => options[n] === undefined);
  if (absent.length > 0) throw new Error(`give ${absent.map((n) => `--${n}`).join(' and ')}`);
};
// A refusal that comes with a list still prints the list.
const failed = (result, why) => {
  console.error(`sl-ads: ${why}`);
  process.exitCode = 1;
  return result;
};

await cli('ads', USAGE, {
  start: { run: ({ dir }) => { const { round, resumed } = startRound(dir); return { round: round.id, phase: round.phase, resumed, next: NEXT[round.phase] }; } },
  status: {
    run({ dir }) {
      const round = latestRound(dir, 'ads');
      if (!round) return { round: null, next: 'sl-ads start; for a round that is running, sl-ads results' };
      return { round: round.id, phase: round.phase, folder: files(dir, round.id).dir, pick: round.data.pick ?? null, next: NEXT[round.phase], desk: waiting(dir, round) };
    },
  },
  facts: {
    options: ['platform', 'from'],
    run({ dir, options }) {
      if (options.from !== undefined) return recordFacts(dir, readInput(options.from));
      const names = options.platform === undefined ? PLATFORMS : [options.platform];
      if (!names.every((n) => PLATFORMS.includes(n))) throw new Error(`unknown platform "${options.platform}" (use ${PLATFORMS.join(', ')})`);
      const all = loadPlatforms(dir);
      return { stale: staleFacts(all, names), ...(options.platform ? { facts: all[options.platform].facts } : {}) };
    },
  },
  research: {
    options: ['from'],
    run: ({ dir, profile, options }) => (options.from === undefined
      ? makeWork(dir, openRound(dir), profile) : takeResearch(dir, openRound(dir), profile, readInput(options.from))),
  },
  pick: { run: ({ dir, profile }) => { const { id, title } = askPick(dir, openRound(dir), profile); return { asked: id, title }; } },
  decide: {
    options: ['markets', 'budget', 'on'],
    run({ dir, options }) {
      need(options, ['markets', 'budget', 'on']);
      return decide(dir, openRound(dir), { markets: options.markets.split(',').map((m) => m.trim()).filter(Boolean), budget: options.budget, on: options.on });
    },
  },
  'apple-link': {
    options: ['app-id', 'provider-token', 'on'],
    run({ dir, options }) {
      need(options, ['app-id', 'provider-token', 'on']);
      return appleLink(dir, { appId: options['app-id'], providerToken: options['provider-token'], on: options.on });
    },
  },
  kit: {
    options: ['from'],
    async run({ dir, profile, options }) {
      const result = await makeKit(dir, openRound(dir), profile, { from: options.from });
      return result.ok ? result : failed(result, `the kit has ${result.problems.length} problem(s), listed above`);
    },
  },
  adults: {
    options: ['from'],
    run: ({ dir, profile, options }) => (options.from === undefined
      ? { game: profile.description, ads: adultBatch(dir, openRound(dir)) } : recordAdults(dir, openRound(dir), readInput(options.from))),
  },
  review: {
    run({ dir }) {
      const result = askReview(dir, openRound(dir));
      return result.asked.length > 0 ? result : failed(result, 'no ad can go on the desk yet, for the reasons above');
    },
  },
  handoff: { run: ({ dir, profile }) => makeHandoff(dir, openRound(dir), profile) },
  started: { options: ['on'], run({ dir, options }) { need(options, ['on']); return recordStart(dir, openRound(dir), { on: options.on }); } },
  results: { run: ({ dir, profile }) => adsResults(dir, runningRound(dir), profile) },
  learnings: {
    args: [1, 1],
    run({ dir, profile, args }) {
      if (args[0] !== 'start') throw new Error('only "learnings start"; a learning itself is filed with sl-learnings add');
      return startLearnings(dir, runningRound(dir), profile);
    },
  },
});
