#!/usr/bin/env node
// Propose an app's devices and main target from its build, then write its profile once the owner has
// confirmed them. The session asks the owner; this script asks nothing and reads no input.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  ADAPTERS, detectCommands, initDetect, initWrite,
} from '../lib/init.mjs';

const USAGE = `usage:
  sl-init detect [--dir <app folder>] --adapter sample
  sl-init detect [--dir <app folder>] --adapter unity [--project <Unity project>]
  sl-init detect [--dir <app folder>] --adapter expo
  sl-init detect [--dir <app folder>] --adapter-detect '<command>' [--adapter <engine name>]
  sl-init write  [--dir <app folder>] --confirm <file.json>

"detect" writes store/init-proposal.json and prints it. Show it to the owner and ask.
"write" takes what the owner answered and creates store/profile.json; it never overwrites one:
  {"devices": {"apple": [...], "play": [...]}, "mainTarget": "phone|tablet", "confirmedOn": "YYYY-MM-DD",
   "name", "storeNames": {"apple", "play"}, "ids": {"bundleId", "packageName"},
   "brand": {"fonts": {"caption"}, "colours": {"background", "text", "accent"}}, "iconPath",
   "genre", "description" (one line), ...}
Any other profile key given there replaces the empty or detected one.`;

function usage(why) {
  console.error(why ? `sl-init: ${why}\n${USAGE}` : USAGE);
  process.exit(2);
}

function readConfirmation(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read the confirmation ${file}: ${err.message}`);
  }
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: process.cwd() },
      adapter: { type: 'string' },
      'adapter-detect': { type: 'string' },
      project: { type: 'string' },
      confirm: { type: 'string' },
    },
  });
  const [command, ...rest] = positionals;
  if (rest.length > 0 || !['detect', 'write'].includes(command)) usage();
  const dir = path.resolve(values.dir);
  const { adapter, project, confirm } = values;
  const detect = values['adapter-detect'];

  let out;
  if (command === 'detect') {
    if (confirm !== undefined) usage('--confirm belongs to "write"');
    if (!detect && !ADAPTERS.includes(adapter)) usage(`detect needs --adapter ${ADAPTERS.join('|')} or --adapter-detect`);
    if (project !== undefined && (adapter !== 'unity' || detect)) usage('--project goes with --adapter unity only');
    out = initDetect(dir, detectCommands({
      adapter, detect, project, appDir: dir,
    }));
  } else {
    if (adapter !== undefined || detect !== undefined || project !== undefined) usage('write takes only --dir and --confirm');
    if (confirm === undefined) usage('write needs --confirm <file.json>');
    out = initWrite(dir, readConfirmation(confirm));
    for (const line of out.warnings) console.error(`sl-init: warning: ${line}`);
  }
  console.log(JSON.stringify(out, null, 2));
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-init: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
