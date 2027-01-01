#!/usr/bin/env node
// Send the approved listing to the stores as drafts, or rehearse it. Never submits for review.
import { parseArgs } from 'node:util';
import { findApp } from '../lib/profile.mjs';
import { pushRun } from '../lib/push.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = 'usage:\n  sl-push [--dir <app folder>] [--run <run id>] [--check-only]';

try {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string', default: process.cwd() },
      run: { type: 'string' },
      'check-only': { type: 'boolean', default: false },
    },
  });
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const run = values.run ?? latestRun(dir)?.id;
  if (!run) throw new Error('no unfinished run (start one with sl-run new)');
  const result = await pushRun(dir, run, { checkOnly: values['check-only'] });
  console.log(JSON.stringify(result, null, 2));
  const failed = result.stores.filter((s) => s.state === 'failed');
  for (const { store, why } of failed) console.error(`sl-push: ${store} failed: ${why}`);
  if (failed.length > 0) process.exitCode = 1;
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-push: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
