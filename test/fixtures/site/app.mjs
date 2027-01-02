// A sample app with what a finished Store run leaves behind: text, stills in the library and a short promo.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { toolPath } from '../../../lib/validate-video.mjs';
import { add } from '../../../lib/library.mjs';
import { writeListing } from '../../../lib/listing.mjs';
import { loadProfile, saveProfile } from '../../../lib/profile.mjs';
import { tmpDir } from '../../helpers.mjs';

const SAMPLE = fileURLToPath(new URL('../../../bin/sl-sample.mjs', import.meta.url));
const RUN = '2027-01-01-a';
export const CONTACT = ['help', 'example.com'].join('@');
const SCENES = ['first-bed', 'watering', 'sprouting', 'seed-shop'];

const DESCRIPTION = `Plant a bed, water it and watch it grow. Every day a little more of the garden is yours.

- Twelve plants, each with its own pace
- A market stall where the harvest is sold
- No timers and nothing to hurry for

Play for five minutes or for an evening. The garden waits.`;

// A stand-in for a game picture: sky, ground and a few plants, so that a page can be judged by eye.
function scene(w, h, n) {
  const u = Math.min(w, h) / 10;
  const plants = Array.from({ length: 7 }, (_, i) => {
    const x = (w / 7) * (i + 0.5);
    const top = h * (0.5 + 0.08 * Math.sin(i * 1.7 + n));
    return `<path d="M${x} ${h * 0.8} V${top}" stroke="#2f6b3a" stroke-width="${u * 0.25}"/><circle cx="${x}" cy="${top}" r="${u * (0.5 + 0.12 * ((i + n) % 3))}" fill="${['#ffd54a', '#ff8a65', '#f48fb1'][(i + n) % 3]}"/>`;
  }).join('');
  const sky = ['#bfe3f2', '#ffe0b2', '#c8e6c9', '#d1c4e9'][n % 4];
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${sky}"/><circle cx="${w * 0.8}" cy="${h * 0.16}" r="${u}" fill="#fff6d0"/><rect y="${h * 0.72}" width="${w}" height="${h * 0.28}" fill="#6d4c33"/>${plants}<rect x="${u * 0.6}" y="${u * 0.6}" width="${u * 3}" height="${u}" rx="${u / 2}" fill="#14382c"/></svg>`);
}

export function patch(dir, change) {
  const profile = loadProfile(dir);
  change(profile);
  saveProfile(dir, profile);
  return profile;
}

export function decideFacts(dir) {
  return patch(dir, (p) => {
    p.site = { contact: CONTACT };
    p.audience = { appleKids: false, playTargetAges: ['13-15', '16-17', '18+'], decidedOn: '2027-01-01' };
  });
}

export async function siteApp(kind = 'phone', { facts = true, video = true, stills = 4 } = {}) {
  const dir = path.join(tmpDir(), 'app');
  execFileSync(process.execPath, [SAMPLE, 'new', dir, '--profile', kind]);
  const profile = facts ? decideFacts(dir) : loadProfile(dir);
  writeListing(dir, {
    apple: { name: profile.storeNames.apple, subtitle: 'A calm garden to grow', keywords: 'plants', description: DESCRIPTION },
    play: { title: profile.storeNames.play, shortDescription: 'Plant, water and harvest a calm garden with no timers.', fullDescription: DESCRIPTION },
  });
  const sizes = { phone: kind === 'phone' ? '1320x2868' : '2868x1320', tablet: kind === 'phone' ? '2064x2752' : '2752x2064' };
  const inputs = tmpDir();
  for (const [device, size] of Object.entries(sizes)) {
    const [w, h] = size.split('x').map(Number);
    for (const [n, name] of SCENES.slice(0, device === profile.devices.mainTarget ? stills : Math.min(stills, 2)).entries()) {
      const file = path.join(inputs, `${device}-${n}.png`);
      await sharp(scene(w, h, n)).flatten().png({ compressionLevel: 1 }).toFile(file);
      add(dir, { file, kind: 'still', scene: name, size, interface: 'on', run: RUN });
    }
  }
  if (video) {
    const file = path.join(inputs, 'promo.mp4');
    const still = path.join(inputs, 'wide.png');
    await sharp(scene(1920, 1080, 1)).flatten().png({ compressionLevel: 1 }).toFile(still);
    execFileSync(toolPath('ffmpeg'), ['-v', 'error', '-loop', '1', '-i', still, '-t', '2', '-r', '10', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-y', file]);
    add(dir, { file, kind: 'cut', scene: 'promo', size: '1920x1080', seconds: 2, interface: 'on', tags: ['promo-wide'], run: RUN });
  }
  return dir;
}

export function writeFaq(dir, list) {
  const folder = path.join(dir, 'store', 'site');
  if (!existsSync(folder)) mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'faq.json'), typeof list === 'string' ? list : JSON.stringify(list));
}
