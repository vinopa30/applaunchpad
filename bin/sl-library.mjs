#!/usr/bin/env node
// Keep renders and cuts in the app's library, and say what is there or has to be shot fresh.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { add, check, find, missing } from '../lib/library.mjs';
import { findApp } from '../lib/profile.mjs';

const USAGE = `usage:
  sl-library add     --file <file or frames folder> --kind <kind> --scene <scene> --size <w>x<h>
                     --interface on|off --run <run id> [--seconds <n>] [--tags a,b] [--today YYYY-MM-DD]
  sl-library find    [--kind <kind>] [--size <w>x<h>] [--interface on|off] [--tags a,b]
  sl-library missing --wanted <json file: [{kind, size, interface, tags?}]>
  sl-library check
  every command takes [--dir <app folder>]`;

const COMMANDS = {
  add: {
    required: ['file', 'kind', 'scene', 'size', 'interface', 'run'],
    optional: ['seconds', 'tags', 'today'],
  },
  find: { required: [], optional: ['kind', 'size', 'interface', 'tags'] },
  missing: { required: ['wanted'], optional: [] },
  check: { required: [], optional: [] },
};

function usage() {
  console.error(USAGE);
  process.exit(2);
}

const list = (text) => text.split(',').map((t) => t.trim()).filter(Boolean);

function main() {
  const names = Object.values(COMMANDS).flatMap((c) => [...c.required, ...c.optional]);
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(['dir', ...names].map((name) => [name, { type: 'string' }])),
  });
  const [command, ...rest] = positionals;
  if (!Object.hasOwn(COMMANDS, command ?? '') || rest.length > 0) return usage();
  const { required, optional } = COMMANDS[command];
  const { dir = process.cwd(), ...given } = values;
  const allowed = [...required, ...optional];
  if (required.some((name) => given[name] === undefined)) return usage();
  if (Object.keys(given).some((name) => !allowed.includes(name))) return usage();
  if (given.tags !== undefined) given.tags = list(given.tags);
  if (given.seconds !== undefined) {
    given.seconds = given.seconds.trim() === '' ? NaN : Number(given.seconds);
    if (!Number.isFinite(given.seconds)) return usage();
  }

  const app = findApp(dir);
  if (!app) throw new Error(`no app at ${dir} (not registered, and no store/profile.json there)`);
  if (command === 'add') return add(app.dir, given);
  if (command === 'find') return find(app.dir, given);
  if (command === 'check') return check(app.dir);
  return missing(app.dir, JSON.parse(readFileSync(given.wanted, 'utf8')));
}

try {
  console.log(JSON.stringify(main(), null, 2));
} catch (err) {
  console.error(`sl-library: ${err.message}`);
  process.exit(err.code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1);
}
