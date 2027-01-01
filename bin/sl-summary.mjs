#!/usr/bin/env node
// Write a run's hand-off summary to its summary.md and print it.
import { parseArgs } from 'node:util';
import { findApp } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';
import { writeSummary } from '../lib/summary.mjs';

const USAGE = 'usage: sl-summary [--dir <app folder>] [--run <run id>] [--json]';

try {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string', default: process.cwd() },
      run: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const run = values.run ?? latestRun(dir)?.id;
  if (!run) throw new Error('no unfinished run (name one with --run)');
  const summary = writeSummary(dir, run);
  process.stdout.write(values.json ? `${JSON.stringify(summary, null, 2)}\n` : summary.text);
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-summary: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
