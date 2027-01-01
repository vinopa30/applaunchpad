// Contact sheets: many pictures tiled into one, so that a reviewer can read a video or a set of
// screenshots at a glance.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { toolPath } from './validate-video.mjs';

const EVERY_SECONDS = 0.5;
const SHEET_WIDTH = 2000;
const GAP = 8;
const LABEL = 24;
const BACKDROP = '#181818';

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const label = (text, width) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${LABEL}">`
  + `<text x="${width / 2}" y="${LABEL - 7}" font-family="Helvetica, Arial, sans-serif" font-size="15"`
  + ` text-anchor="middle" fill="#ffffff">${escape(text)}</text></svg>`,
);

// Tiles of one box size, a label under each, left to right and top to bottom.
async function sheet(items, out, { columns, width, height }) {
  const cols = Math.min(columns, items.length);
  const rows = Math.ceil(items.length / cols);
  const layers = [];
  for (const [i, { file, text }] of items.entries()) {
    const { data, info } = await sharp(file).resize(width, height, { fit: 'inside' }).removeAlpha()
      .png().toBuffer({ resolveWithObject: true });
    const left = GAP + (i % cols) * (width + GAP);
    const top = GAP + Math.floor(i / cols) * (height + LABEL + GAP);
    layers.push({ input: data, left: left + Math.floor((width - info.width) / 2), top: top + Math.floor((height - info.height) / 2) });
    layers.push({ input: label(text, width), left, top: top + height });
  }
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  await sharp({
    create: {
      width: GAP + cols * (width + GAP), height: GAP + rows * (height + LABEL + GAP), channels: 3, background: BACKDROP,
    },
  }).composite(layers).png().toFile(out);
}

// The widest box that fits `columns` of them on the sheet.
const boxWidth = (columns) => Math.floor((SHEET_WIDTH - GAP * (columns + 1)) / columns);

// One frame every half second of a video, each labelled with its time. Returns {file, frames}.
export async function contactSheet(file, out) {
  if (!existsSync(file)) throw new Error(`no video at ${file}`);
  const folder = mkdtempSync(path.join(os.tmpdir(), 'sl-contact-'));
  try {
    // picked by time, not by count, so that any frame rate gives one frame each half second
    const pick = `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${EVERY_SECONDS - 0.001})'`;
    const done = spawnSync(toolPath('ffmpeg'), [
      '-hide_banner', '-nostats', '-v', 'error', '-i', path.resolve(file), '-map', '0:V:0',
      '-vf', `${pick},scale='min(iw,640)':-2`, '-fps_mode', 'passthrough', path.join(folder, '%05d.png'),
    ], { encoding: 'utf8' });
    if (done.error) throw new Error(`cannot run ffmpeg: ${done.error.message}`);
    if (done.status !== 0) throw new Error(`ffmpeg failed on ${file}: ${done.stderr.trim().split('\n').at(-1)}`);
    const names = readdirSync(folder).sort();
    if (names.length === 0) throw new Error(`no frame could be read from ${file}`);

    const first = await sharp(path.join(folder, names[0])).metadata();
    const shape = first.width / first.height;
    // tall pictures go more to a row, or the sheet would be very long
    const columns = shape >= 1 ? 5 : 8;
    const width = boxWidth(columns);
    await sheet(
      names.map((name, i) => ({ file: path.join(folder, name), text: `${(i * EVERY_SECONDS).toFixed(1)}s` })),
      out,
      { columns, width, height: Math.round(width / shape) },
    );
    return { file: out, frames: names.length };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// A list of pictures tiled with their file names. `tile` is the side of each square box.
// Returns {file, count}.
export async function stillSheet(files, out, { tile = 480 } = {}) {
  if (files.length === 0) throw new Error('there are no pictures to put on a sheet');
  const columns = Math.max(1, Math.floor((SHEET_WIDTH - GAP) / (tile + GAP)));
  const side = Math.min(tile, boxWidth(columns));
  await sheet(files.map((file) => ({ file, text: path.basename(file) })), out, { columns, width: side, height: side });
  return { file: out, count: files.length };
}
