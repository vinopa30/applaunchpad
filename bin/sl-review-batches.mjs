#!/usr/bin/env node
// What to hand the reviewer agents, and what to do with each reply.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { findApp } from '../lib/profile.mjs';
import { batches, carryToReviewPage, parseFindings, recordFindings, round } from '../lib/review-findings.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = `usage:
  sl-review-batches                       [--dir <app folder>] [--run <run id>]
  sl-review-batches record --from <reply> [--dir <app folder>] [--run <run id>]

Launch at most two reviewer agents at once, each with its batch's brief, files, ids and captions and the
app's one-line description. Record every reply before redoing anything.`;

function usage() {
  console.error(USAGE);
  process.exit(2);
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { dir: { type: 'string', default: process.cwd() }, run: { type: 'string' }, from: { type: 'string' } },
  });
  const recording = positionals.length === 1 && positionals[0] === 'record';
  if ((positionals.length > 0 && !recording) || recording !== (values.from !== undefined)) usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const run = values.run ?? latestRun(dir)?.id;
  if (!run) throw new Error('no unfinished run (start one with sl-run new)');

  if (!recording) {
    console.log(JSON.stringify({ run, round: round(dir, run), batches: batches(dir, run) }, null, 2));
  } else {
    const ids = new Set(batches(dir, run).flatMap((b) => b.items.map((i) => i.itemId)));
    const { findings, refused } = parseFindings(readFileSync(values.from, 'utf8'), { ids });
    // a reply that is nothing but refused lines was not a review
    const result = findings.length > 0 || refused.length === 0
      ? recordFindings(dir, run, findings)
      : { round: round(dir, run), sendBack: {}, carry: [] };
    carryToReviewPage(dir, run, result.carry);
    console.log(JSON.stringify({ recorded: findings, refused, ...result }, null, 2));
    if (refused.length > 0) {
      console.error(`sl-review-batches: ${refused.length} line(s) of the reply were refused, listed above`);
      process.exitCode = 1;
    }
  }
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-review-batches: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
