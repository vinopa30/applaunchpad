// Makes the pictures for the reviewer check: a made-up gardening game, some of it planted with faults.
//   node test/fixtures/review/make.mjs
// The file names say nothing about which is which, since a reviewer is handed the paths. The planted
// faults: p2 has its caption cut off at the right edge, p4 has a caption too small and faint to read,
// v2 goes black from 3.5s to 5.5s. p1, p3, p5 and v1 are clean.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { contactSheet } from '../../../lib/contact.mjs';
import { toolPath } from '../../../lib/validate-video.mjs';
import { tmpDir } from '../../helpers.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const W = 540;
const H = 960;
const BAND = 154;

const rect = (x, y, w, h, fill, rx = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"/>`;
const circle = (cx, cy, r, fill) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`;
const text = (x, y, size, fill, words, anchor = 'middle') => `<text x="${x}" y="${y}" font-family="Helvetica, Arial, sans-serif"`
  + ` font-size="${size}" font-weight="bold" fill="${fill}" text-anchor="${anchor}">${words}</text>`;
const svg = (body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${body}</svg>`);

const plant = (x, y, s, fruit) => rect(x - 4 * s, y - 40 * s, 8 * s, 40 * s, '#3f8f3a')
  + circle(x - 14 * s, y - 34 * s, 13 * s, '#57b64c') + circle(x + 14 * s, y - 40 * s, 13 * s, '#57b64c')
  + (fruit ? circle(x, y - 52 * s, 14 * s, fruit) : '');
const bed = (x, y, w) => rect(x, y, w, 70, '#7a4a28', 14) + rect(x + 10, y + 10, w - 20, 50, '#5c351b', 10);
const can = (x, y) => rect(x, y, 110, 80, '#4a86c8', 16)
  + `<path d="M${x} ${y + 30} L${x - 70} ${y - 10} L${x - 62} ${y - 22} L${x} ${y + 8} Z" fill="#4a86c8"/>`
  + `<path d="M${x + 110} ${y + 15} q50 20 0 55" stroke="#4a86c8" stroke-width="12" fill="none"/>`;

const sky = rect(0, 0, W, H, '#bfe6f5') + rect(0, 380, W, 580, '#8fcf6b') + circle(450, 260, 46, '#ffd84a');

// the interface: a coin counter and three buttons along the bottom
const hud = rect(0, 840, W, 120, '#2f4a2a') + rect(20, 860, 130, 40, '#1d2f1a', 20) + circle(44, 880, 13, '#ffd84a')
  + text(110, 888, 22, '#ffffff', '120')
  + ['Plant', 'Water', 'Shop'].map((label, i) => rect(170 + i * 122, 860, 108, 72, '#f2a93b', 16)
    + text(224 + i * 122, 904, 24, '#2b1a05', label)).join('');

const SCENES = {
  beds: [0, 1, 2].map((r) => bed(50, 460 + r * 120, 440)
    + [0, 1, 2, 3].map((c) => plant(115 + c * 103, 505 + r * 120, 0.5 + r * 0.25)).join('')).join(''),
  watering: bed(80, 680, 380) + [0, 1, 2].map((c) => plant(160 + c * 110, 725, 1.5)).join('') + can(310, 470)
    + [0, 1, 2, 3, 4, 5].map((i) => circle(236 - i * 10, 490 + i * 28, 7, '#3a9be0')).join(''),
  greenhouse: `<path d="M60 520 L270 360 L480 520 L480 790 L60 790 Z" fill="#dff4ee" stroke="#5a7d78" stroke-width="10"/>`
    + [165, 270, 375].map((x) => rect(x - 3, 450, 6, 340, '#5a7d78')).join('')
    + rect(80, 680, 380, 14, '#8a6240')
    + [0, 1, 2, 3].map((i) => rect(100 + i * 95, 640, 52, 42, '#c8683c', 6) + plant(126 + i * 95, 642, 1, '#e0587a')).join(''),
  harvest: bed(50, 520, 440) + [0, 1, 2, 3].map((c) => plant(115 + c * 103, 565, 1.6, '#e8452c')).join('')
    + rect(160, 680, 220, 110, '#b9823f', 24) + [0, 1, 2, 3].map((i) => circle(200 + i * 48, 682, 30, '#e8452c')).join('')
    + rect(160, 710, 220, 14, '#8f5f28'),
  pond: `<ellipse cx="270" cy="620" rx="210" ry="130" fill="#4fa9d8"/>`
    + [[170, 590], [300, 665], [365, 570]].map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="44" ry="24" fill="#3f8f3a"/>`
      + circle(x, y - 8, 15, '#f7a8c4')).join('')
    + [60, 100, 440, 480].map((x) => plant(x, 780, 1.4, '#ffd84a')).join(''),
};

async function composite(name, scene, caption) {
  const body = sky + SCENES[scene] + hud + rect(0, 0, W, BAND, '#1f3a24') + rect(0, BAND - 6, W, 6, '#f2a93b') + caption;
  await sharp(svg(body)).png({ palette: true }).toFile(path.join(HERE, `${name}.png`));
}

const good = (words) => text(W / 2, 92, 38, '#ffffff', words);

await composite('p1', 'beds', good('Plant your first garden'));
// starts at the left margin and runs off the right edge
await composite('p2', 'watering', text(34, 92, 44, '#ffffff', 'Water every seedling each morning', 'start'));
await composite('p3', 'greenhouse', good('Grow flowers indoors'));
await composite('p4', 'harvest', text(W / 2, 92, 9, '#3c5a42', 'Harvest ripe tomatoes'));
await composite('p5', 'pond', good('Build a quiet pond'));

// 16 frames, half a second each, so that contactSheet makes one tile of each
async function video(name, draw, captions, black = () => false) {
  const dir = tmpDir();
  for (let i = 0; i < 16; i++) {
    const t = i / 2;
    const words = captions.find((c) => t >= c.from && t < c.to)?.text;
    const band = words ? rect(30, 60, 480, 100, '#1f3a24', 18) + text(W / 2, 124, 40, '#ffffff', words) : '';
    const body = black(i) ? rect(0, 0, W, H, '#000000') : sky + draw(i) + hud + band;
    await sharp(svg(body)).resize(270, 480).png().toFile(path.join(dir, `${String(i).padStart(2, '0')}.png`));
  }
  const file = path.join(dir, 'video.mp4');
  execFileSync(toolPath('ffmpeg'), ['-v', 'error', '-framerate', '2', '-i', path.join(dir, '%02d.png'),
    '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', file]);
  await contactSheet(file, path.join(HERE, `${name}.png`));
  await sharp(path.join(HERE, `${name}.png`)).png({ palette: true }).toBuffer()
    .then((data) => sharp(data).toFile(path.join(HERE, `${name}.png`)));
}

// v1: the can moves along the bed, drops fall and the plants grow
await video('v1', (i) => bed(50, 700, 440) + [0, 1, 2].map((c) => plant(130 + c * 140, 745, 0.8 + i * 0.09)).join('')
  + can(120 + (i % 8) * 36, 420 + (i % 2) * 20)
  + [0, 1, 2].map((d) => circle(50 + (i % 8) * 36 - d * 6, 450 + ((i + d) % 4) * 45, 9, '#3a9be0')).join(''),
[{ text: 'Water your seedlings', from: 0.5, to: 3 }, { text: 'Watch them grow', from: 4.5, to: 7 }]);

// v2: tomatoes drop one by one into a basket that slides under them
await video('v2', (i) => bed(50, 500, 440) + [0, 1, 2, 3].map((c) => plant(115 + c * 103, 545, 1.6, c > i % 5 ? '#e8452c' : null)).join('')
  + circle(115 + (i % 4) * 103, 560 + (i % 3) * 55, 24, '#e8452c')
  + rect(40 + (i % 4) * 100, 720, 190, 95, '#b9823f', 22) + rect(40 + (i % 4) * 100, 745, 190, 12, '#8f5f28'),
[{ text: 'Pick what you grew', from: 0.5, to: 3 }, { text: 'Fill the basket', from: 6, to: 7.5 }],
(i) => i >= 7 && i <= 11);
