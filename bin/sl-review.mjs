#!/usr/bin/env node
// Serve one run's review page on this machine until stopped.
import { parseArgs } from 'node:util';
import { findApp } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';
import { DEFAULT_PORT, startReview } from '../review/server.mjs';

const USAGE = 'usage:\n  sl-review [--dir <app folder>] [--run <run id>] [--port <number>]';

function usage() {
  console.error(USAGE);
  process.exit(2);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: process.cwd() },
      run: { type: 'string' },
      port: { type: 'string', default: String(DEFAULT_PORT) },
    },
  });
  const port = /^\d+$/.test(values.port) ? Number(values.port) : NaN;
  if (positionals.length > 0 || !(port <= 65535)) return usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const run = values.run ?? latestRun(dir)?.id;
  if (!run) throw new Error('no unfinished run (start one with sl-run new)');
  const review = await startReview(dir, run, { port });
  console.log(JSON.stringify({ url: review.url, port: review.port, run, dir }, null, 2));
}

try {
  await main();
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-review: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
