#!/usr/bin/env node
// The app icon: check the current one, make a run's options, apply the owner's pick.
import { parseArgs } from 'node:util';
import { applyChoice, checkCurrentIcon, makeOptions } from '../lib/icon.mjs';
import { findApp } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = 'usage:\n  sl-icon check|options|apply [--dir <app folder>] [--run <run id>]';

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
    },
  });
  const [command] = positionals;
  if (positionals.length !== 1 || !['check', 'options', 'apply'].includes(command)) return usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  let result;
  if (command === 'check') {
    result = await checkCurrentIcon(dir);
  } else {
    const run = values.run ?? latestRun(dir)?.id;
    if (!run) throw new Error('no unfinished run (start one with sl-run new)');
    result = await (command === 'options' ? makeOptions : applyChoice)(dir, run);
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.problems?.length > 0) {
    console.error(`sl-icon: ${result.problems.length} problem(s), listed above`);
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-icon: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
