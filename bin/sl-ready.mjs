#!/usr/bin/env node
// Run the readiness check, or check (and first draft) a run's store form answers.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { checkAnswers, dataSafetyCsv, draftAnswers } from '../lib/forms.mjs';
import { runPaths } from '../lib/paths.mjs';
import { findApp, loadProfile } from '../lib/profile.mjs';
import { runReadiness } from '../lib/readiness.mjs';
import { latestRun, loadRun, writeJsonAtomic } from '../lib/run-record.mjs';

const USAGE = `usage:
  sl-ready [--dir <app folder>] [--run <run id>]
  sl-ready forms [--dir <app folder>] [--run <run id>] [--draft]`;

function usage() {
  console.error(USAGE);
  process.exit(2);
}

function check(dir, run) {
  const { lines, blockedStores } = runReadiness(dir, run);
  const count = (level) => lines.filter((l) => l.level === level).length;
  return {
    run,
    blockers: count('BLOCKER'),
    needsOwner: count('NEEDS_OWNER'),
    ok: count('OK'),
    blockedStores,
    report: runPaths(dir, run).readinessReport,
  };
}

function forms(dir, run, draft) {
  const { stores } = loadRun(dir, run).answers;
  const profile = loadProfile(dir);
  const paths = runPaths(dir, run);
  if (draft) {
    // the session adds its own answers to this file, so a draft never replaces one
    if (existsSync(paths.answers)) throw new Error(`there are answers already: ${paths.answers}`);
    const drafted = draftAnswers(profile);
    writeJsonAtomic(paths.answers, Object.fromEntries(stores.map((s) => [s, drafted[s]])));
  }
  const csvFile = path.join(paths.forms, 'data_safety.csv');
  // an import file from earlier answers must not be left to be used
  rmSync(csvFile, { force: true });
  if (!existsSync(paths.answers)) throw new Error(`no answers (looked for ${paths.answers}; --draft starts them)`);
  let answers;
  try {
    answers = JSON.parse(readFileSync(paths.answers, 'utf8'));
  } catch {
    throw new Error(`not valid JSON: ${paths.answers}`);
  }
  const { ok, problems } = checkAnswers(answers, profile);
  if (!ok) throw new Error(`the answers are refused:\n- ${problems.join('\n- ')}`);
  const csv = stores.includes('play') ? dataSafetyCsv(answers) : null;
  if (csv !== null) writeFileSync(csvFile, csv);
  return { run, answers: paths.answers, ok, problems, dataSafety: csv === null ? null : csvFile };
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: process.cwd() },
      run: { type: 'string' },
      draft: { type: 'boolean', default: false },
    },
  });
  const [command, ...rest] = positionals;
  if (rest.length > 0 || (command !== undefined && command !== 'forms') || (values.draft && !command)) usage();
  const dir = findApp(values.dir)?.dir ?? values.dir;
  const run = values.run ?? latestRun(dir)?.id;
  if (!run) throw new Error('no unfinished run (start one with sl-run new)');
  console.log(JSON.stringify(command ? forms(dir, run, values.draft) : check(dir, run), null, 2));
} catch (err) {
  const badUsage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-ready: ${err.message}${badUsage ? `\n${USAGE}` : ''}`);
  process.exit(badUsage ? 2 : 1);
}
