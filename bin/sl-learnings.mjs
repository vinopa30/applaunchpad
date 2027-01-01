#!/usr/bin/env node
// Keep and show what each section's own results taught.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { SECTIONS, addEntry, chase, list, recordAfter, report, saveStart } from '../lib/learnings.mjs';
import { findApp, loadProfile } from '../lib/profile.mjs';

const USAGE = `usage:
  sl-learnings add             (--from <file.json> | --json '<entry>') [--dir <app folder>]
  sl-learnings start <section> (--from <file.json> | --json '<{date, numbers, note}>') [--dir <app folder>]
  sl-learnings after <id>      (--from <file.json> | --json '<what happened>') [--dir <app folder>]
  sl-learnings list [<section>]   [--dir <app folder>]
  sl-learnings chase              [--dir <app folder>]
  sl-learnings report [<section>] [--dir <app folder>]

Sections: ${SECTIONS.join(', ')}.`;

// words after the command: [fewest, most], and whether it takes JSON in
const COMMANDS = {
  add: [0, 0, true], start: [1, 1, true], after: [1, 1, true],
  list: [0, 1, false], chase: [0, 0, false], report: [0, 1, false],
};

function usage() {
  console.error(USAGE);
  process.exit(2);
}

function input({ from, json }) {
  try {
    return JSON.parse(from === undefined ? json : readFileSync(from, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read the JSON ${from === undefined ? 'given' : `file ${from}`}: ${err.message}`);
  }
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: process.cwd() },
      from: { type: 'string' },
      json: { type: 'string' },
    },
  });
  const [command, ...rest] = positionals;
  if (!Object.hasOwn(COMMANDS, command ?? '')) usage();
  const [fewest, most, takesInput] = COMMANDS[command];
  const given = [values.from, values.json].filter((v) => v !== undefined).length;
  if (rest.length < fewest || rest.length > most || given !== Number(takesInput)) usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  // a wrong folder is said, not given a new store/ of its own
  loadProfile(dir);
  const run = {
    add: () => addEntry(dir, input(values)),
    start: () => saveStart(dir, rest[0], input(values)),
    after: () => recordAfter(dir, rest[0], input(values)),
    list: () => list(dir, rest[0]),
    chase: () => chase(dir),
    report: () => report(dir, rest[0]),
  };
  console.log(JSON.stringify(run[command](), null, 2));
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-learnings: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
