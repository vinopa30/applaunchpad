#!/usr/bin/env node
// Checks every picture and video of a run against specs.json and writes the run's validation.json.
// Which file belongs to which slot or preset comes from store/listing/assets.json:
//   {"pictures": [{"file", "slot"}], "videos": [{"file", "preset", "orientation"?}]}
// with "file" relative to store/listing/.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { latestRun, loadRun, writeJsonAtomic } from '../lib/run-record.mjs';
import { entry, preset, slotsFor } from '../lib/specs.mjs';
import { checkImage, checkSlotCount } from '../lib/validate-image.mjs';
import { checkVideo } from '../lib/validate-video.mjs';

const USAGE = 'usage: sl-validate [--dir <app folder>] [--run <run id>]';
const MEDIA = /\.(png|jpe?g|webp|gif|mp4|mov|m4v|mkv|webm)$/i;
const SINGLE_IMAGES = ['play-icon', 'play-feature-graphic'];

// Every picture and video under the listing folder, relative to it. Hidden files are not uploaded.
function mediaUnder(listing) {
  let found;
  try {
    found = readdirSync(listing, { recursive: true, withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return found
    .filter((d) => !d.isDirectory() && !d.name.startsWith('.') && MEDIA.test(d.name))
    .map((d) => path.relative(listing, path.join(d.parentPath, d.name)))
    .sort();
}

function readManifest(listing, fail) {
  let value;
  try {
    value = JSON.parse(readFileSync(path.join(listing, 'assets.json'), 'utf8'));
  } catch (err) {
    fail('assets.json', 'manifest', err.code === 'ENOENT' ? 'the file is missing' : `cannot be read: ${err.message}`);
    return { pictures: [], videos: [] };
  }
  if (!Array.isArray(value?.pictures) || !Array.isArray(value?.videos)) {
    fail('assets.json', 'manifest', 'must be {"pictures": [...], "videos": [...]}');
    return { pictures: [], videos: [] };
  }
  return value;
}

async function validateRun(appDir, id) {
  const profile = loadProfile(appDir);
  const { stores } = loadRun(appDir, id).answers;
  const { listing } = appPaths(appDir);
  const files = [];
  const add = (file, kind, problems) => files.push({ file, kind, ok: problems.length === 0, problems });
  const fail = (file, kind, problem) => add(file, kind, [problem]);

  const manifest = readManifest(listing, fail);
  const listed = new Set();

  // the file's full path, or null after saying why the line cannot be used
  function locate(line, kind) {
    if (typeof line?.file !== 'string' || line.file === '') {
      fail('assets.json', 'manifest', `a ${kind} line has no "file": ${JSON.stringify(line)}`);
      return null;
    }
    const full = path.resolve(listing, line.file);
    const inside = path.relative(listing, full);
    if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
      fail(line.file, kind, 'points outside store/listing/');
      return null;
    }
    listed.add(inside);
    return full;
  }

  // Counts are per slot and folder: fastlane keeps one folder for each language.
  // count(files) gives the problems with how many there are; null means there is no limit.
  const groups = new Map();
  function group(key, full, line, count) {
    const folder = path.dirname(path.relative(listing, full));
    const where = folder === '.' ? key : `${key} in ${folder}`;
    if (!groups.has(where)) groups.set(where, { key, count, files: [] });
    const { files: members } = groups.get(where);
    if (members.includes(full)) fail(line.file, 'slot', `listed twice for ${key}`);
    else members.push(full);
  }

  const slot = (slotId) => {
    const { store, device } = entry(slotId);
    return slotsFor(store, device, profile.orientation).find((s) => s.id === slotId);
  };

  for (const line of manifest.pictures) {
    const full = locate(line, 'picture');
    if (!full) continue;
    let rules;
    try {
      const facts = entry(line.slot);
      if (facts.kind === 'screenshot-slot') rules = { ...facts, ...slot(line.slot) };
      else if (SINGLE_IMAGES.includes(line.slot)) rules = facts;
    } catch { /* an id specs.json does not have */ }
    if (!rules) {
      fail(line.file, 'picture', `"${line.slot}" is not a picture slot`);
      continue;
    }
    add(line.file, 'picture', (await checkImage(full, rules)).problems);
    // the single images are counted over the whole listing, below
    const count = SINGLE_IMAGES.includes(line.slot)
      ? null
      : (members) => checkSlotCount(slot(line.slot), members).problems;
    group(line.slot, full, line, count);
  }

  for (const line of manifest.videos) {
    const full = locate(line, 'video');
    if (!full) continue;
    let wanted;
    try {
      const orientation = preset(line.preset).sizes ? line.orientation ?? profile.orientation : undefined;
      wanted = preset(line.preset, orientation);
    } catch (err) {
      fail(line.file, 'video', err.message);
      continue;
    }
    add(line.file, 'video', checkVideo(full, wanted).problems);
    const { maxPerSize } = wanted;
    const count = maxPerSize === undefined ? null : (members) => (
      members.length > maxPerSize ? [`${members.length} videos, the limit is ${maxPerSize}`] : []
    );
    group(`${line.preset} ${wanted.size}`, full, line, count);
  }

  for (const [where, { count, files: members }] of groups) {
    if (count) add(where, 'slot', count(members));
  }

  // a slot with nothing in it has no group, so its minimum is asked for here: every slot of every
  // device the app runs on, whether or not the store insists on that one slot
  for (const store of stores) {
    for (const device of profile.devices[store]) {
      for (const needed of slotsFor(store, device, profile.orientation)) {
        if (![...groups.values()].some((g) => g.key === needed.id)) {
          add(needed.id, 'slot', checkSlotCount(needed, []).problems);
        }
      }
    }
  }

  // Play takes exactly one of each; a run without Play need not have any
  for (const name of SINGLE_IMAGES) {
    const n = manifest.pictures.filter((line) => line?.slot === name).length;
    if (n > 1 || (n === 0 && stores.includes('play'))) {
      add(name, 'slot', [`${n} pictures listed, there must be exactly one`]);
    }
  }

  // an unlisted file would be uploaded without ever being checked
  for (const file of mediaUnder(listing)) {
    if (!listed.has(file)) fail(file, /\.(mp4|mov|m4v|mkv|webm)$/i.test(file) ? 'video' : 'picture', 'is not listed in assets.json');
  }
  if (files.length === 0) fail('assets.json', 'manifest', 'lists no picture and no video, so nothing was checked');

  return { run: id, checkedAt: new Date().toISOString(), files, ok: files.every((f) => f.ok) };
}

async function main() {
  const { values } = parseArgs({ options: { dir: { type: 'string', default: process.cwd() }, run: { type: 'string' } } });
  const id = values.run ?? latestRun(values.dir)?.id;
  if (!id) throw new Error(`no unfinished run in ${path.resolve(values.dir)} (name one with --run)`);
  const report = await validateRun(values.dir, id);
  const { validation } = runPaths(values.dir, id);
  writeJsonAtomic(validation, report);

  const failures = report.files.filter((f) => !f.ok).map(({ file, problems }) => ({ file, problems }));
  console.log(JSON.stringify({
    run: id, ok: report.ok, checked: report.files.length, failed: failures.length, failures, validation,
  }, null, 2));
  if (!report.ok) {
    console.error(`sl-validate: ${failures.length} of ${report.files.length} checks failed`);
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (err) {
  const usage = err.code?.startsWith('ERR_PARSE_ARGS');
  console.error(`sl-validate: ${err.message}${usage ? `\n${USAGE}` : ''}`);
  process.exit(usage ? 2 : 1);
}
