#!/usr/bin/env node
// Act on what the owner marked on the review page.
import { parseArgs } from 'node:util';
import {
  approved, changes, harvestStyleRules, redo, styleRulesFor, wordRule,
} from '../lib/decisions.mjs';
import { findApp, loadProfile } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = `usage:
  sl-decide changes            [--dir <app folder>] [--run <run id>]
  sl-decide approved           [--dir <app folder>] [--run <run id>]
  sl-decide redo <stage>       [--dir <app folder>] [--run <run id>]
  sl-decide rules [<stage>]    [--dir <app folder>] [--run <run id>]
  sl-decide word-rule <id> <text> [--dir <app folder>]

"rules" first saves the run's change notes as candidate rules; with a stage it prints the rules that
stage has to follow. "redo" only points the run back at the stage: rerun the stage's script after it.`;

// words after the command: [fewest, most]
const COMMANDS = {
  changes: [0, 0], approved: [0, 0], redo: [1, 1], rules: [0, 1], 'word-rule': [2, 2],
};

function usage() {
  console.error(USAGE);
  process.exit(2);
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { dir: { type: 'string', default: process.cwd() }, run: { type: 'string' } },
  });
  const [command, ...rest] = positionals;
  if (!Object.hasOwn(COMMANDS, command ?? '')) usage();
  const [fewest, most] = COMMANDS[command];
  if (rest.length < fewest || rest.length > most) usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const runId = () => {
    const run = values.run ?? latestRun(dir)?.id;
    if (!run) throw new Error('no unfinished run (start one with sl-run new)');
    return run;
  };
  let out;
  if (command === 'changes') out = changes(dir, runId());
  else if (command === 'approved') out = approved(dir, runId());
  else if (command === 'redo') out = redo(dir, runId(), rest[0]);
  else if (command === 'word-rule') out = wordRule(dir, rest[0], rest[1]);
  else {
    // between runs there are no new notes, but the rules can still be read
    const run = values.run ?? latestRun(dir)?.id;
    const added = run ? harvestStyleRules(dir, run) : [];
    out = { added, rules: rest[0] ? styleRulesFor(dir, rest[0]) : loadProfile(dir).styleRules };
  }
  console.log(JSON.stringify(out, null, 2));
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-decide: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
