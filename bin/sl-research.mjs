#!/usr/bin/env node
// Add research findings to an app, see what has been researched, and tie a review item to a finding.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { findApp } from '../lib/profile.mjs';
import { addFinding, forArea, index, setWhy, stale, unreadable, why, whyFor } from '../lib/research.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = `usage:
  sl-research add --from <file.json> [--dir <app folder>]    one finding or a list
  sl-research index [--dir <app folder>]                     one row for each of the 28 areas
  sl-research stale [--dir <app folder>]                     findings older than 60 days
  sl-research area <n> [--dir <app folder>]
  sl-research why <findingId> [--dir <app folder>]
  sl-research why --item <itemId> [--run <run id>] [--dir <app folder>]
  sl-research why <findingId> --item <itemId> --reason <text> [--run <run id>] [--dir <app folder>]`;

function usage(text) {
  console.error(text ? `sl-research: ${text}\n${USAGE}` : USAGE);
  process.exit(2);
}

const print = (value) => console.log(JSON.stringify(value, null, 2));

// A refused finding does not stop the others: each is reported with its place in the list.
function add(dir, from) {
  let list;
  try {
    list = [JSON.parse(readFileSync(from, 'utf8'))].flat();
  } catch (err) {
    throw new Error(`cannot read the findings file ${from}: ${err.message}`);
  }
  const out = { added: 0, duplicates: 0, ids: [], refused: [] };
  list.forEach((finding, i) => {
    try {
      const { id, added } = addFinding(dir, finding);
      out[added ? 'added' : 'duplicates'] += 1;
      if (added) out.ids.push(id);
    } catch (err) {
      if (err.code) throw err; // the disk, not the finding
      out.refused.push({ entry: i + 1, reason: err.message });
    }
  });
  print(out);
  if (out.refused.length > 0) {
    console.error(`sl-research: ${out.refused.length} of ${list.length} refused`);
    process.exitCode = 1;
  }
}

function whyCommand(dir, id, { item, reason, run }) {
  if (item === undefined) {
    if (id === undefined || reason !== undefined || run !== undefined) usage('why needs a finding id or --item');
    const finding = why(dir, id);
    if (!finding) throw new Error(`no finding ${id}`);
    return print({ finding });
  }
  if ((id === undefined) !== (reason === undefined)) usage('to write a why line give the finding id and --reason');
  const runId = run ?? latestRun(dir)?.id;
  if (!runId) throw new Error('no unfinished run (start one with sl-run new)');
  if (id !== undefined) return print(setWhy(dir, runId, item, id, reason));
  const line = whyFor(dir, runId, item);
  if (!line) throw new Error(`run ${runId} has no why line for ${item}`);
  return print(line);
}

const ARGUMENTS = { add: 0, index: 0, stale: 0, area: 1, why: 1 };

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: process.cwd() },
      from: { type: 'string' },
      item: { type: 'string' },
      reason: { type: 'string' },
      run: { type: 'string' },
    },
  });
  const [command, ...rest] = positionals;
  if (!Object.hasOwn(ARGUMENTS, command) || rest.length > ARGUMENTS[command]) usage();
  if ((command === 'add') !== (values.from !== undefined)) usage('add, and only add, takes --from <file>');
  if (command !== 'why' && ['item', 'reason', 'run'].some((k) => values[k] !== undefined)) {
    usage('--item, --reason and --run belong to "why"');
  }
  if (command === 'area' && rest.length === 0) usage('area needs a number');
  const dir = findApp(values.dir)?.dir;
  if (!dir) throw new Error(`not an app folder (no store/profile.json): ${values.dir}`);

  if (command === 'add') add(dir, values.from);
  else if (command === 'index') print({ areas: index(dir), unreadable: unreadable(dir) });
  else if (command === 'stale') print({ stale: stale(dir) });
  else if (command === 'area') print({ findings: forArea(dir, rest[0]) });
  else whyCommand(dir, rest[0], values);
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-research: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
