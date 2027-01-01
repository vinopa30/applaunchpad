#!/usr/bin/env node
// Contact sheets for a run's finished cuts, or one sheet of a list of pictures.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { contactSheet, stillSheet } from '../lib/contact.mjs';
import { runPaths } from '../lib/paths.mjs';
import { findApp } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = 'usage:\n  sl-contact [--dir <app folder>] [--run <run id>] [--only <cut id>,<cut id>]\n'
  + '  sl-contact --stills --out <sheet.png> <picture>...';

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
      stills: { type: 'boolean' },
      out: { type: 'string' },
    },
  });
  if (values.stills) {
    if (!values.out || positionals.length === 0) return usage();
    console.log(JSON.stringify(await stillSheet(positionals, values.out), null, 2));
    return;
  }
  if (positionals.length > 0 || values.out) return usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const run = values.run ?? latestRun(dir)?.id;
  if (!run) throw new Error('no unfinished run (start one with sl-run new)');
  const paths = runPaths(dir, run);
  let cuts;
  try {
    ({ cuts } = JSON.parse(readFileSync(paths.cuts, 'utf8')));
  } catch (err) {
    throw new Error(err.code === 'ENOENT' ? `run ${run} has no cuts yet (run sl-cut)` : `cannot read ${paths.cuts}: ${err.message}`);
  }
  const only = values.only?.split(',').map((id) => id.trim()).filter(Boolean);
  const unknown = only?.find((id) => !cuts.some((c) => c.id === id));
  if (unknown !== undefined) throw new Error(`run ${run} has no cut "${unknown}"`);

  const sheets = [];
  for (const cut of cuts.filter((c) => !only || only.includes(c.id))) {
    const made = await contactSheet(path.join(paths.cutsDir, cut.file), path.join(paths.contactDir, `${cut.id}.png`));
    sheets.push({ cut: cut.id, ...made });
  }
  console.log(JSON.stringify({ run, sheets }, null, 2));
}

try {
  await main();
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-contact: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
