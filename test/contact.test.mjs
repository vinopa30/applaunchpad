import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { contactSheet, stillSheet } from '../lib/contact.mjs';
import { runPaths } from '../lib/paths.mjs';
import { createRun, writeJsonAtomic } from '../lib/run-record.mjs';
import { toolPath } from '../lib/validate-video.mjs';
import { makePng, tmpDir } from './helpers.mjs';

const CLI = fileURLToPath(new URL('../bin/sl-contact.mjs', import.meta.url));

// A small clip whose brightness rises with time, so that each tile can be told apart.
function clip(file, seconds, size = '320x180') {
  execFileSync(toolPath('ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', `color=gray:size=${size}:rate=30:duration=${seconds}`,
    '-vf', `geq=lum='16+N*0.35':cb=128:cr=128`, '-pix_fmt', 'yuv420p', '-y', file]);
  return file;
}

test('a 20-second cut gives a sheet of 40 tiles, one every half second', async () => {
  const dir = tmpDir();
  const out = path.join(dir, 'sheets', 'cut.png');
  const result = await contactSheet(clip(path.join(dir, 'cut.mp4'), 20), out);
  assert.deepEqual({ file: result.file, frames: result.frames }, { file: out, frames: 40 });
  const meta = await sharp(out).metadata();
  assert.ok(meta.width <= 2000 && meta.width > 1500, String(meta.width));
  // 40 tiles in 5 columns is 8 rows, so the last cell of the grid is filled
  const { data, info } = await sharp(out).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const grey = (col, row) => data[(Math.floor(((row + 0.4) * info.height) / 8) * info.width
    + Math.floor(((col + 0.5) * info.width) / 5)) * 3];
  assert.ok(grey(4, 7) > grey(0, 0) + 150, `${grey(0, 0)} then ${grey(4, 7)}`);
  assert.ok(grey(1, 0) > grey(0, 0));
});

test('a still sheet tiles pictures with their names, at most 2000 pixels wide', async () => {
  const dir = tmpDir();
  const files = [];
  for (let i = 1; i <= 7; i++) {
    files.push(await makePng(path.join(dir, `${i}<&>.png`), { w: i % 2 ? 300 : 600, h: 400, bg: '#808080' }));
  }
  const out = path.join(dir, 'stills.png');
  assert.deepEqual(await stillSheet(files, out, { tile: 500 }), { file: out, count: 7 });
  const meta = await sharp(out).metadata();
  assert.ok(meta.width <= 2000 && meta.width > 1500, String(meta.width));
  await assert.rejects(stillSheet([], out), /no pictures/);
});

test('sl-contact makes a sheet for each finished cut of a run', () => {
  const dir = tmpDir();
  const { id } = createRun(dir, { app: 'Sample App' });
  const paths = runPaths(dir, id);
  writeJsonAtomic(paths.cuts, { run: id, cuts: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'gone.mp4' }] });
  clip(path.join(paths.cutsDir, 'a.mp4'), 2);
  const done = spawnSync(process.execPath, [CLI, '--dir', dir, '--run', id, '--only', 'a'], { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  const sheet = path.join(paths.contactDir, 'a.png');
  assert.deepEqual(JSON.parse(done.stdout).sheets, [{ cut: 'a', file: sheet, frames: 4 }]);
  assert.ok(existsSync(sheet));
  const missing = spawnSync(process.execPath, [CLI, '--dir', dir], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^sl-contact: .*gone\.mp4/);
  assert.equal(spawnSync(process.execPath, [CLI, '--nope']).status, 2);
});
