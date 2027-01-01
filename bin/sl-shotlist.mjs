#!/usr/bin/env node
// Fill in the sizes of a draft shot list and save it for a run, or check the run's saved one.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { findApp, loadProfile } from '../lib/profile.mjs';
import { latestRun, loadRun, writeJsonAtomic } from '../lib/run-record.mjs';
import { assertValid } from '../lib/schema.mjs';
import { check, expand } from '../lib/shotlist.mjs';

const USAGE = 'usage:\n  sl-shotlist expand --draft <file> [--run <run id>] [--no-video] [--dir <app folder>]\n'
  + '  sl-shotlist check [--run <run id>] [--no-video] [--dir <app folder>]';

function usage() {
  console.error(USAGE);
  process.exit(2);
}

function readJson(file, what) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`no ${what} (looked for ${file})`);
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`not valid JSON: ${file}`);
  }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: process.cwd() }, run: { type: 'string' }, draft: { type: 'string' },
      'no-video': { type: 'boolean' },
    },
  });
  const [command, ...rest] = positionals;
  const wantsDraft = command === 'expand';
  if (!['expand', 'check'].includes(command) || rest.length > 0 || wantsDraft !== (values.draft !== undefined)) usage();

  const dir = findApp(values.dir)?.dir ?? values.dir;
  const run = values.run ?? latestRun(dir)?.id;
  if (!run) throw new Error('no unfinished run (start one with sl-run new)');
  const context = {
    profile: loadProfile(dir),
    scenes: assertValid('scenes', readJson(appPaths(dir).scenes, 'scene list')),
    stores: loadRun(dir, run).answers.stores,
    requireVideo: !values['no-video'],
  };
  const file = runPaths(dir, run).shotlist;

  let list;
  if (wantsDraft) {
    const draft = readJson(values.draft, 'draft');
    if (draft?.run !== undefined && draft.run !== run) {
      throw new Error(`the draft is for run ${draft.run}, not ${run}`);
    }
    list = expand({ ...draft, run }, context);
  } else {
    list = readJson(file, 'shot list');
  }
  const { ok, problems } = check(list, context);
  if (!ok) throw new Error(`the shot list has problems:\n- ${problems.join('\n- ')}`);
  if (wantsDraft) writeJsonAtomic(file, list);
  console.log(JSON.stringify(wantsDraft ? { run, file, entries: list.scenes.length } : { run, ok, problems }, null, 2));
}

try {
  main();
} catch (err) {
  console.error(`sl-shotlist: ${err.message}`);
  process.exit(err.code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1);
}
