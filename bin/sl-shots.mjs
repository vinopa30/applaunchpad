#!/usr/bin/env node
// Make the store screenshots and the feature graphic from a run's shoot, into store/listing/.
import { parseArgs } from 'node:util';
import { TEMPLATES, composeRun } from '../lib/compose.mjs';
import { findApp } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = `usage:\n  sl-shots [--dir <app folder>] [--run <run id>] [--template ${TEMPLATES.join('|')}]`;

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
      template: { type: 'string', default: TEMPLATES[0] },
    },
  });
  if (positionals.length > 0 || !TEMPLATES.includes(values.template)) return usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const run = values.run ?? latestRun(dir)?.id;
  if (!run) throw new Error('no unfinished run (start one with sl-run new)');
  const result = await composeRun(dir, run, { template: values.template });
  console.log(JSON.stringify(result, null, 2));
  if (result.problems.length > 0) {
    console.error(`sl-shots: ${result.problems.length} problem(s), listed above`);
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-shots: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
