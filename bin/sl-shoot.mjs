#!/usr/bin/env node
// Shoot a run's shot list with the app's adapter and check what it made. Only reads the game.
import { parseArgs } from 'node:util';
import { runShoot } from '../lib/adapter.mjs';
import { findApp } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = 'usage:\n  sl-shoot [--run <run id>] [--dir <app folder>]';

function usage() {
  console.error(USAGE);
  process.exit(2);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { dir: { type: 'string', default: process.cwd() }, run: { type: 'string' } },
  });
  if (positionals.length > 0) return usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const run = values.run ?? latestRun(dir)?.id;
  if (!run) throw new Error('no unfinished run (start one with sl-run new)');
  const { made, failed, error } = await runShoot(dir, run);
  console.log(JSON.stringify({ run, made, failed }, null, 2));
  // the partial result is printed above; the exit code still says the shoot did not finish
  if (error) throw new Error(error);
}

try {
  await main();
} catch (err) {
  console.error(`sl-shoot: ${err.message}`);
  process.exit(err.code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1);
}
