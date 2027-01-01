#!/usr/bin/env node
// Make a working copy of the sample app, to run the toolkit against. It is not registered.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { appPaths } from '../lib/paths.mjs';
import { saveProfile } from '../lib/profile.mjs';

const USAGE = 'usage:\n  sl-sample new <folder> --profile phone|tablet';
const SAMPLE = fileURLToPath(new URL('../sample/', import.meta.url));
const TEMPLATE = path.join(SAMPLE, 'template');
const COPIED = ['store/scenes.json', 'store/fixture-state.json', 'design-notes.md', 'art/icon.png'];

function usage() {
  console.error(USAGE);
  process.exit(2);
}

// One word to the shell, whatever is in the folder names.
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

function makeTone(file) {
  const homebrew = '/opt/homebrew/bin/ffmpeg';
  mkdirSync(path.dirname(file), { recursive: true });
  execFileSync(existsSync(homebrew) ? homebrew : 'ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=10',
    '-af', 'volume=0.5', '-ac', '2', '-y', file,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
}

function newSample(dir, kind) {
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`the folder is not empty: ${dir}`);
  const put = (from, to) => {
    const target = path.join(dir, to);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(TEMPLATE, from), target);
  };
  for (const file of COPIED) put(file, file);
  put(`build-settings.${kind}.json`, 'build-settings.json');

  const profile = JSON.parse(readFileSync(path.join(TEMPLATE, 'store', `profile.${kind}.json`), 'utf8'));
  for (const what of ['detect', 'shoot']) {
    profile.adapter[what] = `node ${quoted(path.join(SAMPLE, 'app', `${what}.mjs`))}`;
  }
  saveProfile(dir, profile);

  writeFileSync(path.join(dir, '.gitignore'), 'store/runs/*/shoot/\nstore/runs/*/cuts/\nstore/library/*\n!store/library/library.json\n');
  mkdirSync(appPaths(dir).runs, { recursive: true });
  for (const file of profile.audio.music) makeTone(path.join(dir, file));
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { profile: { type: 'string' } },
  });
  const [command, folder, ...rest] = positionals;
  if (command !== 'new' || !folder || rest.length > 0 || !['phone', 'tablet'].includes(values.profile)) usage();
  const dir = path.resolve(folder);
  newSample(dir, values.profile);
  console.log(JSON.stringify({ dir, profile: values.profile }, null, 2));
} catch (err) {
  console.error(`sl-sample: ${err.message}`);
  process.exit(err.code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1);
}
