// Shared helpers for the tests. Not a test file itself.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const made = [];
process.on('exit', () => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// A new empty folder under the system temp folder, removed when the test process ends.
export function tmpDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sl-test-'));
  made.push(dir);
  return dir;
}

// '#rrggbb' or '#rrggbbaa' to [r, g, b, a].
function rgba(colour) {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(colour);
  if (!hex) throw new Error(`colour must be #rrggbb or #rrggbbaa, got "${colour}"`);
  const full = hex[1] + (hex[2] ?? 'ff');
  return [0, 2, 4, 6].map((i) => parseInt(full.slice(i, i + 2), 16));
}

// A PNG of exactly w x h pixels. Rects are {x, y, w, h, colour}, painted in order and clipped to
// the picture. The PNG has no transparency channel unless a colour is not fully opaque.
export async function makePng(file, { w, h, bg = '#202830', rects = [] }) {
  const fills = [{ x: 0, y: 0, w, h, colour: bg }, ...rects].map((r) => ({ ...r, rgba: rgba(r.colour) }));
  const channels = fills.some((f) => f.rgba[3] < 255) ? 4 : 3;
  const pixels = Buffer.alloc(w * h * channels);
  for (const f of fills) {
    const left = Math.max(0, f.x);
    const right = Math.min(w, f.x + f.w);
    if (right <= left) continue;
    const row = Buffer.alloc((right - left) * channels, Buffer.from(f.rgba.slice(0, channels)));
    for (let y = Math.max(0, f.y); y < Math.min(h, f.y + f.h); y++) row.copy(pixels, (y * w + left) * channels);
  }
  mkdirSync(path.dirname(file), { recursive: true });
  await sharp(pixels, { raw: { width: w, height: h, channels } }).png().toFile(file);
  return file;
}

// count frames named 00001.png onwards, each with a square that moves from left to right.
export async function makeFrames(dir, { w, h, count }) {
  const side = Math.max(1, Math.floor(Math.min(w, h) / 4));
  const files = [];
  for (let i = 0; i < count; i++) {
    const x = count > 1 ? Math.round((i * (w - side)) / (count - 1)) : 0;
    const y = Math.floor((h - side) / 2);
    const file = path.join(dir, `${String(i + 1).padStart(5, '0')}.png`);
    await makePng(file, { w, h, rects: [{ x, y, w: side, h: side, colour: '#f0b020' }] });
    files.push(file);
  }
  return files;
}
