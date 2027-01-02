// The site's pictures and video, made from the app's library (clean stills) or, where that has none, from
// the store screenshots. Main target first.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { readAssets } from '../assets.mjs';
import { find } from '../library.mjs';
import { appPaths, runPaths } from '../paths.mjs';
import { entries } from '../specs.mjs';
import { toolPath } from '../validate-video.mjs';

const MOST = { main: 8, other: 4 };
const WIDTHS = { portrait: [360, 720, 1080], landscape: [640, 1280, 1920] };
const OG = { width: 1200, height: 630 };

const DEVICE_OF_SIZE = new Map(entries('screenshot-slot').flatMap((e) => {
  const [a, b] = e.size.split('x');
  return [[`${a}x${b}`, e.device], [`${b}x${a}`, e.device]];
}));
const DEVICE_OF_SLOT = new Map(entries('screenshot-slot').map((e) => [e.id, e.device]));

function deviceOf(size) {
  const [w, h] = size.split('x').map(Number);
  return DEVICE_OF_SIZE.get(size) ?? (Math.max(w, h) / Math.min(w, h) > 1.6 ? 'phone' : 'tablet');
}

const area = (size) => size.split('x').reduce((n, v) => n * Number(v), 1);

// The group with the most pictures; of two equal ones the larger.
function best(groups) {
  return [...groups].sort(([a, x], [b, y]) => y.length - x.length || area(b) - area(a))[0]?.[1] ?? [];
}

function groupBy(list, key) {
  const out = new Map();
  for (const item of list) out.set(key(item), [...(out.get(key(item)) ?? []), item]);
  return out;
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
};

// The caption each scene was given in the newest shot list: text the owner has already seen.
function captions(appDir) {
  const { runs } = appPaths(appDir);
  const ids = existsSync(runs) ? readdirSync(runs).filter((n) => /^\d{4}-\d{2}-\d{2}-[a-z]+$/.test(n)).sort().reverse() : [];
  for (const id of ids) {
    const list = readJson(runPaths(appDir, id).shotlist);
    if (list) return (list.scenes ?? []).filter((e) => e.use === 'screenshot').sort((a, b) => a.order - b.order);
  }
  return [];
}

// [{device, shots: [{file, alt, caption}]}], main target first, only devices the app supports.
export function chooseShots(appDir, profile) {
  const { root, scenes: scenesFile, library, listing } = appPaths(appDir);
  const scenes = readJson(scenesFile) ?? [];
  const captioned = captions(appDir);
  const words = (scene) => `${profile.name}: ${scene.replace(/[-_.]+/g, ' ')}`;
  const stills = find(appDir, { kind: 'still', interface: 'on' });
  const filed = readAssets(appDir).pictures.filter((p) => existsSync(path.join(listing, p.file)));
  const main = profile.devices.mainTarget;
  return [main, main === 'phone' ? 'tablet' : 'phone']
    .filter((d) => profile.devices.apple.includes(d) || profile.devices.play.includes(d))
    .map((device) => {
      const most = device === main ? MOST.main : MOST.other;
      const own = best(groupBy(stills.filter((s) => deviceOf(s.size) === device), (s) => s.size));
      if (own.length > 0) {
        return { device, from: 'library', shots: own.slice(0, most).map((s) => ({
          file: path.join(library, s.path),
          alt: scenes.find((x) => x.name === s.scene)?.note ?? words(s.scene),
          caption: captioned.find((c) => c.scene === s.scene)?.caption ?? null,
        })) };
      }
      // the captions are drawn into these, so they only go into the alternative text
      const slots = [...groupBy(filed.filter((p) => DEVICE_OF_SLOT.get(p.slot) === device), (p) => p.slot).values()];
      const fromStore = slots.sort((a, b) => b.length - a.length)[0] ?? [];
      return { device, from: 'store screenshots', shots: [...fromStore].sort((a, b) => (a.file < b.file ? -1 : 1)).slice(0, most).map((p, i) => ({
        file: path.join(listing, p.file), alt: captioned[i]?.caption ?? `${profile.name}, screenshot ${i + 1}`, caption: null,
      })) };
    })
    .filter((g) => g.shots.length > 0)
    .map((g) => ({ ...g, shots: g.shots.map((s) => ({ ...s, source: path.relative(root, s.file) })) }));
}

export function choosePromo(appDir) {
  const found = find(appDir, { kind: 'cut', tags: ['promo-wide'] });
  const newest = found.sort((a, b) => (a.addedOn < b.addedOn ? -1 : 1)).at(-1);
  return newest ? { file: path.join(appPaths(appDir).library, newest.path), size: newest.size, seconds: newest.seconds ?? null } : null;
}

function ffmpeg(args) {
  const done = spawnSync(toolPath('ffmpeg'), ['-hide_banner', '-nostats', '-v', 'error', '-y', ...args], { encoding: 'utf8' });
  if (done.error) throw new Error(`cannot run ffmpeg: ${done.error.message}`);
  if (done.status !== 0) throw new Error(`ffmpeg failed: ${done.stderr.trim().split('\n').at(-1)}`);
}

// Each picture in up to three widths, never larger than it is, and the original for the press page.
async function shot(file, name, out) {
  const { width, height } = await sharp(file).metadata();
  const wanted = WIDTHS[width > height ? 'landscape' : 'portrait'].filter((w) => w < width);
  if (wanted.length === 0) wanted.push(width);
  const sizes = await Promise.all(wanted.map(async (w) => {
    const named = `img/${name}-${w}.webp`;
    const made = await sharp(file).resize({ width: w }).flatten().webp({ quality: 80 }).toFile(path.join(out, named));
    return { url: `/${named}`, width: made.width, height: made.height };
  }));
  const press = `press/${name}.png`;
  await sharp(file).png({ compressionLevel: 9 }).toFile(path.join(out, press));
  return { sizes, press: { url: `/${press}`, width, height }, landscape: width > height };
}

const rounded = (w, h, r) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${r}"/></svg>`);
const clipped = async (file, w, h, r, position) => sharp(await sharp(file).resize(w, h, { fit: 'cover', position }).ensureAlpha().png().toBuffer())
  .composite([{ input: rounded(w, h, r), blend: 'dest-in' }]).png().toBuffer();

// The picture a shared link shows: the brand ground, the icon and the first screenshot.
async function shareCard({ icon, first, colours, out }) {
  const frame = first.landscape ? { w: 720, h: 470, left: 440, top: 80 } : { w: 360, h: 560, left: 720, top: 70 };
  await sharp({ create: { ...OG, channels: 3, background: colours.hero.ground } })
    .composite([
      { input: await clipped(icon, 260, 260, 58), left: first.landscape ? 90 : 230, top: 185 },
      { input: await clipped(first.file, frame.w, frame.h, 28, 'top'), left: frame.left, top: frame.top },
    ]).flatten().jpeg({ quality: 86 }).toFile(path.join(out, 'img/share.jpg'));
  return { url: '/img/share.jpg', ...OG };
}

// Writes everything into out (the public folder) and says what the pages can show.
export async function makeMedia(appDir, { profile, colours, out }) {
  const iconFile = path.resolve(appPaths(appDir).root, profile.iconPath);
  if (!existsSync(iconFile)) throw new Error(`the icon named in the profile is not there: ${profile.iconPath}`);
  const groups = chooseShots(appDir, profile);
  if (groups[0]?.device !== profile.devices.mainTarget) {
    throw new Error(`there is no picture of the app on its main target, a ${profile.devices.mainTarget}: shoot and file some first (sl-shoot, sl-library add)`);
  }
  for (const dir of ['img', 'press']) mkdirSync(path.join(out, dir), { recursive: true });

  const shots = [];
  for (const g of groups) {
    const made = [];
    for (const [i, s] of g.shots.entries()) made.push({ ...s, ...await shot(s.file, `${g.device}-${i + 1}`, out) });
    shots.push({ ...g, shots: made });
  }

  for (const [name, size] of [['img/icon-48.png', 48], ['img/icon-180.png', 180], ['img/icon-192.webp', 192]]) {
    await sharp(iconFile).resize(size, size).toFile(path.join(out, name));
  }
  const pressIcon = await sharp(iconFile).png().toFile(path.join(out, 'press/icon.png'));
  const share = await shareCard({ icon: iconFile, first: { ...shots[0].shots[0] }, colours, out });

  const promo = choosePromo(appDir);
  let video = null;
  if (promo) {
    const [w, h] = promo.size.split('x').map(Number);
    const height = Math.min(720, h);
    const width = Math.round((w * height) / h / 2) * 2;
    ffmpeg(['-i', promo.file, '-vf', `scale=${width}:${height}`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-map_metadata', '-1', path.join(out, 'img/promo.mp4')]);
    // a third of the way in: past any title, before any end card
    ffmpeg(['-ss', ((promo.seconds ?? 3) / 3).toFixed(2), '-i', promo.file, '-frames:v', '1', '-vf', `scale=${width}:${height}`, '-q:v', '3', path.join(out, 'img/promo.jpg')]);
    copyFileSync(promo.file, path.join(out, 'press/promo.mp4'));
    video = { url: '/img/promo.mp4', poster: '/img/promo.jpg', press: '/press/promo.mp4', width, height };
  }
  return { shots, video, share, icon: { url: '/img/icon-192.webp', press: { url: '/press/icon.png', width: pressIcon.width, height: pressIcon.height } } };
}
