#!/usr/bin/env node
// Render a run's edit.json into finished videos.
import { parseArgs } from 'node:util';
import { renderRun } from '../lib/cut.mjs';
import { findApp } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = 'usage:\n  sl-cut [--dir <app folder>] [--run <run id>] [--only <cut id>,<cut id>]';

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
      only: { type: 'string' },
    },
  });
  const only = values.only?.split(',').map((id) => id.trim()).filter(Boolean);
  if (positionals.length > 0 || only?.length === 0) return usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const run = values.run ?? latestRun(dir)?.id;
  if (!run) throw new Error('no unfinished run (start one with sl-run new)');
  const result = await renderRun(dir, run, { only });
  console.log(JSON.stringify(result, null, 2));
  const failed = result.cuts.filter((c) => !c.ok).length;
  if (result.problems) {
    console.error(`sl-cut: the edit has ${result.problems.length} problem(s), listed above; nothing was rendered`);
    process.exitCode = 1;
  } else if (failed > 0) {
    console.error(`sl-cut: ${failed} cut(s) failed their checks, listed above`);
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-cut: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
