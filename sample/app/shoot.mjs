// The stand-in game: answers the adapter contract (lib/adapter.mjs) with labelled pictures.
// It runs in the app folder, and stages only the scenes listed in store/scenes.json there.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';

const FPS = 30;

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Each scene, with its settings, gets its own colour.
const hue = (entry) => createHash('sha1').update(`${entry.scene} ${JSON.stringify(entry.settings ?? {})}`)
  .digest().readUInt16BE(0) % 360;

function drawing(entry, w, h) {
  const unit = Math.min(w, h) / 20;
  const line = (text, y, size) => `<text x="${w / 2}" y="${y}" font-size="${Math.min(size, (w * 1.6) / String(text).length)}"`
    + ` font-family="Helvetica, Arial, sans-serif" text-anchor="middle" fill="#ffffff">${escape(text)}</text>`;
  const hills = [0.2, 0.5, 0.8].map((x, i) => (
    `<circle cx="${w * x}" cy="${h * 0.82}" r="${unit * (4 + i)}" fill="hsl(${(hue(entry) + 40) % 360},45%,${28 + i * 6}%)"/>`));
  const parts = [
    `<rect width="${w}" height="${h}" fill="hsl(${hue(entry)},55%,40%)"/>`,
    ...hills,
    line(entry.scene, h * 0.3, unit * 2),
    line(`${w}x${h}`, h * 0.3 + unit * 2.2, unit * 1.4),
    line(entry.id, h * 0.3 + unit * 4, unit),
  ];
  if (entry.interface === 'on') {
    // a top bar and a bottom bar with buttons, plainly a game's interface
    const bar = unit * 2.6;
    parts.push(`<rect width="${w}" height="${bar * 0.7}" fill="#111111"/>`);
    parts.push(`<rect x="${unit / 2}" y="${bar * 0.15}" width="${unit * 5}" height="${bar * 0.4}" rx="${bar * 0.2}" fill="#ffd54a"/>`);
    parts.push(`<rect y="${h - bar}" width="${w}" height="${bar}" fill="#111111"/>`);
    for (let i = 0; i < 4; i++) {
      parts.push(`<rect x="${(w / 4) * i + w / 32}" y="${h - bar * 0.85}" width="${(w / 4) - w / 16}"`
        + ` height="${bar * 0.7}" rx="${unit / 2}" fill="#f4f4f4"/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${parts.join('')}</svg>`;
}

const png = (pixels, w, h, options) => sharp(pixels, { raw: { width: w, height: h, channels: 3 } }).png(options);

// A square that crosses the picture and comes back, every three seconds.
function withMover(background, w, h, frame) {
  const pixels = Buffer.from(background);
  const side = Math.floor(Math.min(w, h) / 8);
  const step = (frame % (FPS * 3)) / (FPS * 1.5);
  const x = Math.round((step <= 1 ? step : 2 - step) * (w - side));
  const y = Math.floor(h * 0.55);
  const row = Buffer.alloc(side * 3, Buffer.from([255, 213, 74]));
  for (let line = y; line < y + side; line++) row.copy(pixels, (line * w + x) * 3);
  return pixels;
}

async function shoot(entry, size, out) {
  const [w, h] = size.split('x').map(Number);
  const still = entry.use === 'screenshot' || entry.use === 'icon';
  const background = await sharp(Buffer.from(drawing(entry, w, h))).removeAlpha().raw().toBuffer();
  if (still) {
    const file = path.join(out, 'stills', `${entry.id}@${size}.png`);
    mkdirSync(path.dirname(file), { recursive: true });
    await png(background, w, h).toFile(file);
    return { path: `stills/${entry.id}@${size}.png` };
  }
  const dir = `frames/${entry.id}@${size}`;
  mkdirSync(path.join(out, dir), { recursive: true });
  const count = Math.round(entry.seconds * FPS);
  for (let from = 0; from < count; from += 8) {
    await Promise.all(Array.from({ length: Math.min(8, count - from) }, (_, i) => (
      png(withMover(background, w, h, from + i), w, h, { compressionLevel: 1 })
        .toFile(path.join(out, dir, `${String(from + i + 1).padStart(5, '0')}.png`)))));
  }
  return { path: dir, frames: count };
}

// Why this game cannot stage the entry, or null.
function refusal(scenes, entry) {
  const scene = scenes.find((s) => s.name === entry.scene);
  if (!scene) return `the game has no scene "${entry.scene}"`;
  if (!scene.interface.includes(entry.interface)) return `scene "${entry.scene}" has no interface ${entry.interface}`;
  const kind = entry.use === 'screenshot' || entry.use === 'icon' ? 'still' : 'frames';
  return scene.kinds.includes(kind) ? null : `scene "${entry.scene}" gives no ${kind}`;
}

async function main() {
  const { values } = parseArgs({ options: { shotlist: { type: 'string' }, out: { type: 'string' } } });
  if (!values.shotlist || !values.out) throw new Error('usage: shoot.mjs --shotlist <file> --out <folder>');
  const list = JSON.parse(readFileSync(values.shotlist, 'utf8'));
  const scenes = JSON.parse(readFileSync('store/scenes.json', 'utf8'));
  const made = [];
  const failed = [];
  for (const entry of list.scenes) {
    const why = refusal(scenes, entry);
    for (const size of new Set(entry.sizes.map((s) => s.size))) {
      const about = { id: entry.id, scene: entry.scene, size };
      const kind = entry.use === 'screenshot' || entry.use === 'icon' ? 'still' : 'frames';
      try {
        if (why) throw new Error(why);
        made.push({ ...about, kind, ...await shoot(entry, size, values.out) });
      } catch (err) {
        failed.push({ ...about, reason: err.message });
      }
    }
  }
  mkdirSync(values.out, { recursive: true });
  writeFileSync(path.join(values.out, 'shoot.json'), `${JSON.stringify({ adapter: 'sample', fps: FPS, made, failed }, null, 2)}\n`);
}

try {
  await main();
} catch (err) {
  console.error(`sample shoot: ${err.message}`);
  process.exit(1);
}
