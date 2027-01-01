#!/usr/bin/env node
// Start, move and show runs. Prints the run record as JSON.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { modeFor } from '../lib/live-gate.mjs';
import { loadProfile } from '../lib/profile.mjs';
import {
  createRun, latestRun, loadRun, setPcOk, setPhase,
} from '../lib/run-record.mjs';

const USAGE = `usage:
  sl-run new [--app <name>] [--stores apple,play] [--pc-ok] [--feature <text>] [--dir <app folder>]
  sl-run phase <run id> <phase> [--dir <app folder>]
  sl-run show [<run id>] [--dir <app folder>]
  sl-run latest [--dir <app folder>]
  sl-run pc-ok <run id> [--dir <app folder>]
"pc-ok" and "--pc-ok" record the owner's yes to using the PC, only after the owner has said so.`;

// What the live gate says as the run begins; no profile yet means nothing can be live.
function rehearsalNow(dir) {
  try {
    return modeFor(loadProfile(dir), 'push') !== 'live';
  } catch {
    return true;
  }
}

function usage() {
  console.error(USAGE);
  process.exit(2);
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: process.cwd() },
      app: { type: 'string' },
      stores: { type: 'string' },
      'pc-ok': { type: 'boolean', default: false },
      feature: { type: 'string' },
    },
  });
  const [command, ...args] = positionals;
  const { dir } = values;

  if (command === 'new' && args.length === 0) {
    return createRun(dir, {
      app: values.app ?? path.basename(path.resolve(dir)),
      rehearsal: rehearsalNow(dir),
      answers: { stores: values.stores?.split(','), pcOk: values['pc-ok'], feature: values.feature },
    });
  }
  if (command === 'phase' && args.length === 2) return setPhase(dir, args[0], args[1]);
  if (command === 'pc-ok' && args.length === 1) return setPcOk(dir, args[0]);
  if (command === 'show' && args.length <= 1) {
    if (args.length === 1) return loadRun(dir, args[0]);
    const run = latestRun(dir);
    if (!run) throw new Error('no unfinished run');
    return run;
  }
  if (command === 'latest' && args.length === 0) return latestRun(dir);
  return usage();
}

try {
  console.log(JSON.stringify(main(), null, 2));
} catch (err) {
  console.error(`sl-run: ${err.message}`);
  process.exit(err.code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1);
}
