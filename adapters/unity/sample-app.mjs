#!/usr/bin/env node
// A working app folder for the sample Unity project, and a shot list that asks it for every store size.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appPaths, runPaths } from '../../lib/paths.mjs';
import { loadProfile, saveProfile } from '../../lib/profile.mjs';
import { loadRun, writeJsonAtomic } from '../../lib/run-record.mjs';
import { assertValid } from '../../lib/schema.mjs';
import { preset, slotsFor } from '../../lib/specs.mjs';

const USAGE = 'usage:\n  sample-app.mjs new <folder>\n  sample-app.mjs shotlist <folder> <run id>';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const SAMPLE = path.join(HERE, 'sample');
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

function newApp(dir) {
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`the folder is not empty: ${dir}`);
  const paths = appPaths(dir);
  const profile = JSON.parse(readFileSync(path.join(SAMPLE, 'store', 'profile.json'), 'utf8'));
  profile.adapter.detect = `node ${quoted(path.join(HERE, 'detect.mjs'))} --project ${quoted(SAMPLE)}`;
  profile.adapter.shoot = `node ${quoted(path.join(HERE, 'shoot.mjs'))}`;
  // only this folder goes to the PC, and never local.json. What Unity makes there is left alone.
  const kept = ['Library', 'Temp', 'Logs', 'Builds', 'UserSettings', 'obj'].map((d) => `--exclude=/sample/${d}/`);
  profile.adapter.pc.sync = ['rsync -a --delete --exclude=/local.json', ...kept,
    `--rsync-path='mkdir -p "{folder}/unity" && flock ${profile.adapter.pc.lock} rsync'`,
    quoted(HERE), `'{host}:{folder}/unity/'`].join(' ');
  mkdirSync(paths.runs, { recursive: true });
  saveProfile(dir, profile);
  copyFileSync(path.join(SAMPLE, 'store', 'scenes.json'), paths.scenes);
  return { dir };
}

function shotlist(dir, runId) {
  const profile = loadProfile(dir);
  loadRun(dir, runId);
  const entry = (id, scene, use, sizes, more = {}) => ({ id, scene, use, interface: 'on', order: 0, sizes, ...more });
  const slots = (orientation) => ['apple', 'play'].flatMap((store) => (
    profile.devices[store].flatMap((device) => slotsFor(store, device, orientation))
  )).map(({ size, id }) => ({ size, slot: id }));
  const previews = profile.devices.apple.map((device) => `preview-${device}`)
    .map((name) => ({ size: preset(name, profile.orientation).size, slot: name }));
  const list = {
    run: runId,
    mainTarget: profile.devices.mainTarget,
    scenes: [
      entry('orbit-landscape', 'orbit', 'screenshot', slots('landscape'), { settings: { shapes: 7 } }),
      entry('wave-portrait', 'wave', 'screenshot', slots('portrait')),
      entry('icon-gem', 'gem', 'icon', [{ size: '1024x1024', slot: 'icon' }], { interface: 'off' }),
      entry('wave-preview', 'wave', 'video', previews, { seconds: 2 }),
    ].map((e, order) => ({ ...e, order })),
  };
  writeJsonAtomic(runPaths(dir, runId).shotlist, assertValid('shotlist', list));
  return { shotlist: runPaths(dir, runId).shotlist };
}

try {
  const [command, folder, runId, ...rest] = process.argv.slice(2);
  const good = folder && rest.length === 0 && (command === 'new' ? !runId : command === 'shotlist' && runId);
  if (!good) {
    console.error(USAGE);
    process.exit(2);
  }
  const dir = path.resolve(folder);
  console.log(JSON.stringify(command === 'new' ? newApp(dir) : shotlist(dir, runId), null, 2));
} catch (err) {
  console.error(`sample-app: ${err.message}`);
  process.exit(1);
}
