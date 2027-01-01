#!/usr/bin/env node
// Write and show a run's pricing summary, or record the price the owner decided.
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { runPaths } from '../lib/paths.mjs';
import { recordDecision, writePriceSummary } from '../lib/price.mjs';
import { findApp } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = `usage:
  sl-price [--dir <app folder>] [--run <run id>]
  sl-price decide [--dir <app folder>] --amount <number> --currency <code> --on <YYYY-MM-DD> [--products <file.json>]

The first form writes the run's price.json and prints it; needsDecision says whether to pause and ask.
"decide" records the owner's decision and rewrites the unfinished run's price.json. Run it only after the owner has said the price in the
conversation: never pick, round or assume one. --products is a JSON list of {id, name, amount};
without it the products already in the profile stand.`;

function usage(why) {
  console.error(why ? `sl-price: ${why}\n${USAGE}` : USAGE);
  process.exit(2);
}

function decide(dir, { amount, currency, on, products }) {
  if (!/^\d+(\.\d+)?$/.test(amount)) throw new Error(`not an amount: "${amount}" (like 2.99, or 0 for free)`);
  let list;
  if (products !== undefined) {
    try {
      list = JSON.parse(readFileSync(products, 'utf8'));
    } catch (err) {
      throw new Error(`cannot read the products file ${products}: ${err.message}`);
    }
  }
  const { price } = recordDecision(dir, { amount: Number(amount), currency, products: list, on });
  // the review page shows the run's price.json, which was written before the owner answered
  const run = latestRun(dir)?.id;
  if (run && existsSync(runPaths(dir, run).price)) writePriceSummary(dir, run);
  return price;
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: process.cwd() },
      run: { type: 'string' },
      amount: { type: 'string' },
      currency: { type: 'string' },
      on: { type: 'string' },
      products: { type: 'string' },
    },
  });
  const [command, ...rest] = positionals;
  if (rest.length > 0 || (command !== undefined && command !== 'decide')) usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const decision = ['amount', 'currency', 'on', 'products'].filter((k) => values[k] !== undefined);
  let out;
  if (command === 'decide') {
    const missing = ['amount', 'currency', 'on'].filter((k) => values[k] === undefined);
    if (missing.length > 0) usage(`decide needs --${missing.join(', --')}`);
    if (values.run !== undefined) usage('decide takes no --run');
    out = decide(dir, values);
  } else {
    if (decision.length > 0) usage(`--${decision[0]} belongs to "decide"`);
    const run = values.run ?? latestRun(dir)?.id;
    if (!run) throw new Error('no unfinished run (start one with sl-run new)');
    out = writePriceSummary(dir, run);
  }
  console.log(JSON.stringify(out, null, 2));
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-price: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
