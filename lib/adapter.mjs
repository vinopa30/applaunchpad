// The adapter: the one thing each game engine supplies. Every adapter is built to this contract.
//
// THE ADAPTER CONTRACT
//
// The profile holds two commands, adapter.shoot and adapter.detect. Each is a shell command line, run
// by /bin/sh with the APP FOLDER as the working directory, with its arguments appended to it.
//
// shoot:   <adapter.shoot> --shotlist <file> --out <folder>
//   <file>    the run's shotlist.json (schemas/shotlist.schema.json).
//   <folder>  the run's shoot folder. It exists and is empty. The adapter writes only in here:
//     stills/<id>@<w>x<h>.png            for each size of an entry whose use is "screenshot" or "icon"
//     frames/<id>@<w>x<h>/00001.png ...  for each size of an entry whose use is "video" or "master":
//                                        seconds x 30 files (30 frames a second, first frame 00001),
//                                        rendered with a fixed time step. No sound.
//     shoot.json                         what was made and what failed (schemas/shoot.schema.json)
//   <id> is the shot-list entry's id, not its scene name: two entries may stage the same scene with
//   different settings. Two slots of one entry with the same size are one file.
//   Every picture is a PNG of exactly <w> x <h> pixels with no alpha channel.
//   Exit 0 when the adapter finished, even if some items failed; non-zero when it could not finish.
//
// detect:  <adapter.detect>
//   Prints one JSON object to stdout, saying what the build settings allow:
//   { "apple": ["phone"|"tablet"], "play": ["phone"|"tablet"], "orientation": "portrait"|"landscape",
//     "layoutSize": "<w>x<h>", "bundle": { "apple": true|false, "play": true|false }, "notes": [] }
//   Exit 0 on success, non-zero otherwise.
//
// The runner never trusts the adapter's shoot.json: it looks at every expected file itself and writes
// shoot.json again with its own made and failed lists.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { runPaths } from './paths.mjs';
import { loadProfile } from './profile.mjs';
import { loadRun, writeJsonAtomic } from './run-record.mjs';
import { assertValid } from './schema.mjs';

export const FPS = 30;
const STILL_USES = ['screenshot', 'icon'];
// the last chunk of every whole PNG
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');

function runCommand(command, cwd, args) {
  const result = spawnSync('/bin/sh', ['-c', `${command} "$@"`, 'sh', ...args], {
    cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status === 0) return { stdout: result.stdout, status: 0, error: null };
  // one readable line: how it ended, and the line of its own output that says most
  const lines = `${result.stderr ?? ''}`.split('\n').map((l) => l.trim()).filter(Boolean);
  const said = lines.find((l) => /error/i.test(l)) ?? lines.at(-1) ?? result.error?.message;
  const how = result.status === null ? `was stopped (${result.signal ?? 'could not start'})` : `exited with ${result.status}`;
  return { stdout: result.stdout, status: result.status, error: said ? `${how}: ${said}` : how };
}

// command defaults to the profile's; `init` passes its own, before there is a profile.
export function runDetect(appDir, command = loadProfile(appDir).adapter.detect) {
  const { stdout, error } = runCommand(command, appDir, []);
  if (error) throw new Error(`the detect command ${error}`);
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error('the detect command did not print JSON');
  }
}

// One item for each file or frame folder the shot list asks for. Throws on a list that cannot be checked.
function expected(shotlist) {
  const ids = new Set();
  return shotlist.scenes.flatMap((entry) => {
    const { id, scene, use, seconds } = entry;
    // the id becomes a file name
    if (/[/\\\0]/.test(id) || id.startsWith('.')) throw new Error(`shot list id "${id}" cannot be a file name`);
    if (ids.has(id)) throw new Error(`shot list id "${id}" is used twice`);
    ids.add(id);
    // an entry with nothing to expect would pass without anything having been made
    if (entry.sizes.length === 0) throw new Error(`shot list entry "${id}" has no sizes (expand the list first)`);
    const still = STILL_USES.includes(use);
    if (!still && !(Math.round(seconds * FPS) >= 1)) {
      throw new Error(`shot list entry "${id}" is a ${use} and needs seconds`);
    }
    return [...new Set(entry.sizes.map((s) => s.size))].map((size) => ({
      id,
      scene,
      size,
      kind: still ? 'still' : 'frames',
      path: still ? `stills/${id}@${size}.png` : `frames/${id}@${size}`,
      ...(still ? {} : { frames: Math.round(seconds * FPS) }),
    }));
  });
}

// What is wrong with one PNG, or null. decode reads every pixel, which is too slow for long frame runs.
async function pngProblem(file, size, { decode = false } = {}) {
  let data;
  try {
    data = await readFile(file);
  } catch (err) {
    return err.code === 'ENOENT' ? 'no file' : `cannot be read (${err.code})`;
  }
  try {
    // handed over as bytes, so that nothing cached under the file's name can answer
    const meta = await sharp(data).metadata();
    if (meta.format !== 'png') return `is a ${meta.format} file, not a PNG`;
    const is = `${meta.width}x${meta.height}`;
    if (is !== size) return `is ${is}, expected ${size}`;
    if (meta.hasAlpha) return 'has transparency (an alpha channel)';
    if (!data.subarray(-PNG_END.length).equals(PNG_END)) return 'is cut off';
    if (decode) {
      // a picture of one flat colour is a renderer that drew nothing (a black or empty frame)
      const { channels } = await sharp(data).stats();
      if (channels.every((c) => c.stdev < 1)) return 'is one flat colour (a blank picture)';
    }
  } catch {
    return data.subarray(-PNG_END.length).equals(PNG_END) ? 'is not a readable PNG' : 'is cut off';
  }
  return null;
}

async function itemProblem(outDir, item) {
  const at = path.join(outDir, item.path);
  if (item.kind === 'still') {
    const problem = await pngProblem(at, item.size, { decode: true });
    return problem && (problem === 'no file' ? `no file ${item.path}` : `${item.path} ${problem}`);
  }
  if (!existsSync(at)) return `no folder ${item.path}`;
  const found = readdirSync(at).filter((name) => name.endsWith('.png'));
  if (found.length !== item.frames) {
    return `${item.path} has ${found.length} frames, expected ${item.frames} (seconds x ${FPS})`;
  }
  const names = Array.from({ length: item.frames }, (_, i) => `${String(i + 1).padStart(5, '0')}.png`);
  // the first and last frames are read in full, so a run of blank frames does not pass
  const full = new Set([names[0], names.at(-1)]);
  for (let from = 0; from < names.length; from += 16) {
    const batch = names.slice(from, from + 16);
    const problems = await Promise.all(batch.map((name) => pngProblem(path.join(at, name), item.size, { decode: full.has(name) })));
    const bad = problems.findIndex(Boolean);
    if (bad !== -1) {
      const says = problems[bad] === 'no file' ? 'is missing' : problems[bad];
      return `${item.path}: frame ${batch[bad]} ${says}`;
    }
  }
  return null;
}

// The adapter's own reasons are worth passing on; nothing else in its shoot.json is used.
function adapterReasons(file) {
  try {
    const { failed } = JSON.parse(readFileSync(file, 'utf8'));
    return new Map(failed.map((f) => [`${f.id}@${f.size}`, String(f.reason)]));
  } catch {
    return new Map();
  }
}

// Shoots the run's shot list into its shoot folder and checks the result.
// Resolves to { made, failed, error }: error is one line when the command did not exit 0, else null.
// Rejects, before anything is run, when the shot list or the run does not allow a shoot.
export async function runShoot(appDir, runId) {
  const app = path.resolve(appDir);
  const record = loadRun(app, runId);
  const profile = loadProfile(app);
  if (profile.adapter.pc && record.answers?.pcOk !== true) {
    throw new Error(`this game is shot on the PC and run ${runId} has no ok for the PC: `
      + `ask the owner, and after a yes run: sl-run pc-ok ${runId} --dir '${app}'`);
  }
  const paths = runPaths(app, runId);
  let text;
  try {
    text = readFileSync(paths.shotlist, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`run ${runId} has no shot list (looked for ${paths.shotlist})`);
    throw err;
  }
  const items = expected(assertValid('shotlist', JSON.parse(text)));

  // files from an earlier shoot must not pass for this one
  rmSync(paths.shootDir, { recursive: true, force: true });
  mkdirSync(paths.shootDir, { recursive: true });
  const { error } = runCommand(profile.adapter.shoot, app, ['--shotlist', paths.shotlist, '--out', paths.shootDir]);

  const reasons = adapterReasons(paths.shoot);
  const made = [];
  const failed = [];
  for (const item of items) {
    const problem = await itemProblem(paths.shootDir, item);
    if (!problem) {
      made.push(item);
      continue;
    }
    const said = reasons.get(`${item.id}@${item.size}`);
    const { id, scene, size } = item;
    failed.push({ id, scene, size, reason: said ? `${problem} (the adapter said: ${said})` : problem });
  }
  const shoot = assertValid('shoot', { adapter: profile.adapter.name, fps: FPS, made, failed });
  writeJsonAtomic(paths.shoot, shoot);
  return { made, failed, error: error && `the shoot command ${error}` };
}
