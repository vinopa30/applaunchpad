// Finds footage in the library and makes the files of a batch with ffmpeg.
//
// Why not lib/cut.mjs: it cuts only from the frame folders of a Store run, at a Store preset's own size
// and length (at most 60 seconds). Posts are cut from what the library keeps, which is finished MP4s, and
// run up to an hour. Captions are drawn and the sound is levelled the same way as there.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { FPS } from '../adapter.mjs';
import { fit, loadFont } from '../compose.mjs';
import { contactSheet, stillSheet } from '../contact.mjs';
import { find } from '../library.mjs';
import { appPaths } from '../paths.mjs';
import { entry } from '../specs.mjs';
import { loudness, toolPath } from '../validate-video.mjs';

// fractions of the picture: the apps lay their own buttons over the top, the bottom and the right edge
const LOOK = { start: 0.062, floor: 0.036, width: 0.76, height: 0.24, pad: 0.03, top: 0.14, bottom: 0.24 };
const RATE = 48000;
const PEAK_MARGIN_DB = 1;
const SHEET_SECONDS = 90;
const SHEET_TILES = 60;
const MAX_STILL = 2048;

export const frameAt = (seconds) => Math.round(seconds * FPS);
const shape = (size) => { const [w, h] = size.split('x').map(Number); return w / h; };
export const sameShape = (a, b) => Math.abs(shape(a) / shape(b) - 1) < 0.01;
const isStill = (item) => /\.(png|jpe?g|webp)$/i.test(item.path);

function ffmpeg(args) {
  const done = spawnSync(toolPath('ffmpeg'), ['-hide_banner', '-nostats', '-v', 'error', '-y', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (done.error) throw new Error(`cannot run ffmpeg: ${done.error.message}`);
  if (done.status !== 0) throw new Error(`ffmpeg failed: ${done.stderr.trim().split('\n').slice(-3).join(' / ')}`);
}

// The library as this part sees it: {id, size, seconds, still, file, frames}. Only what is really there.
export function footage(appDir) {
  const { library } = appPaths(appDir);
  return find(appDir).map((item) => {
    const file = path.join(library, item.path);
    return { id: item.id, scene: item.scene, size: item.size, seconds: item.seconds ?? null, interface: item.interface, tags: item.tags, still: isStill(item), frames: statSync(file).isDirectory(), file };
  });
}

// A file of the app named by the session: inside the app folder and there, or null.
export function appFile(appDir, named) {
  const root = path.resolve(appDir);
  const file = path.resolve(root, String(named));
  const inside = path.relative(root, file);
  return inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside) && existsSync(file) && statSync(file).isFile() ? file : null;
}

async function captionPicture(font, colours, text, [width, height]) {
  const short = Math.min(width, height);
  const pad = Math.round(short * LOOK.pad);
  const drawn = await fit(font, text, colours.text, {
    width: Math.round(width * LOOK.width) - 2 * pad, height: Math.round(height * LOOK.height), start: Math.round(short * LOOK.start), floor: Math.round(short * LOOK.floor),
  });
  if (!drawn) return null;
  const size = { width: drawn.block.width + 2 * pad, height: drawn.block.height + 2 * pad };
  const data = await sharp({ create: { ...size, channels: 4, background: colours.background } })
    .composite([{ input: drawn.block.data, left: pad, top: pad }]).png().toBuffer();
  return { data, ...size };
}

export async function captionFits(appDir, profile, text, size) {
  return await captionPicture(loadFont(appDir, profile.brand.fonts.caption), profile.brand.colours, text, size.split('x').map(Number)) !== null;
}

// The sound of the whole video as one levelled WAV. Silence stays silence.
function soundtrack(appDir, { music, voice = [] }, seconds, folder) {
  const inputs = ['-f', 'lavfi', '-t', String(seconds), '-i', `anullsrc=r=${RATE}:cl=stereo`];
  const filters = [];
  const labels = ['[0:a]'];
  const use = (options, named, chain) => {
    const n = labels.length;
    inputs.push(...options, '-i', appFile(appDir, named));
    filters.push(`[${n}:a]aresample=${RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,${chain}[a${n}]`);
    labels.push(`[a${n}]`);
  };
  if (music) {
    const fade = Math.min(music.fadeOut ?? 1, seconds);
    use(['-stream_loop', '-1'], music.file, `atrim=0:${seconds},volume=${music.gainDb ?? 0}dB${fade > 0 ? `,afade=t=out:st=${seconds - fade}:d=${fade}` : ''}`);
  }
  for (const v of voice) use([], v.file, `adelay=${Math.round(v.at * 1000)}:all=1`);
  filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=first:normalize=0,atrim=0:${seconds}[out]`);
  const mixed = path.join(folder, 'mix.wav');
  ffmpeg([...inputs, '-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'pcm_f32le', mixed]);
  const first = loudness(mixed);
  if (first.integratedLufs === null) return mixed;
  const { integratedLufs: target, maxTruePeakDbtp } = entry('house-loudness');
  const ceiling = maxTruePeakDbtp - PEAK_MARGIN_DB;
  const out = path.join(folder, 'loud.wav');
  let gain = target - first.integratedLufs;
  // the limiter takes a little loudness away again, so measure and correct
  for (let pass = 0; pass < 4; pass += 1) {
    const limit = first.truePeakDbtp + gain > ceiling ? `,alimiter=limit=${(10 ** (ceiling / 20)).toFixed(4)}:level=disabled:latency=1` : '';
    ffmpeg(['-i', mixed, '-af', `volume=${gain.toFixed(2)}dB${limit}`, '-ar', String(RATE), '-c:a', 'pcm_f32le', out]);
    const off = target - loudness(out).integratedLufs;
    if (Math.abs(off) <= 0.3) break;
    gain += off;
  }
  return out;
}

// Renders one video of `size` from library clips [{library, in, out}]. Everything was checked before.
export async function makeVideo(appDir, profile, { video, size, out }) {
  const library = footage(appDir);
  const [width, height] = size.split('x').map(Number);
  mkdirSync(path.dirname(out), { recursive: true });
  const folder = mkdtempSync(path.join(path.dirname(out), '.making-'));
  try {
    const inputs = [];
    const filters = [];
    video.clips.forEach((clip, i) => {
      const item = library.find((f) => f.id === clip.library);
      if (!item) throw new Error(`the library has no "${clip.library}"`);
      const count = frameAt(clip.out) - frameAt(clip.in);
      if (item.frames) inputs.push('-framerate', String(FPS), '-start_number', String(frameAt(clip.in) + 1), '-i', path.join(item.file.replaceAll('%', '%%'), '%05d.png'));
      else inputs.push('-ss', String(frameAt(clip.in) / FPS), '-i', item.file);
      filters.push(`[${i}:v:0]fps=${FPS},trim=end_frame=${count},setpts=PTS-STARTPTS,scale=${width}:${height}:flags=lanczos,setsar=1,format=yuv420p[c${i}]`);
    });
    filters.push(`${video.clips.map((_, i) => `[c${i}]`).join('')}concat=n=${video.clips.length}:v=1:a=0[v0]`);
    const frames = video.clips.reduce((sum, c) => sum + frameAt(c.out) - frameAt(c.in), 0);
    const seconds = frames / FPS;
    let last = 'v0';
    const captions = video.captions ?? [];
    const font = captions.length > 0 ? loadFont(appDir, profile.brand.fonts.caption) : null;
    for (const [i, caption] of captions.entries()) {
      const picture = await captionPicture(font, profile.brand.colours, caption.text, [width, height]);
      if (!picture) throw new Error(`the caption "${caption.text}" does not fit`);
      const file = path.join(folder, `caption-${i}.png`);
      writeFileSync(file, picture.data);
      inputs.push('-i', file);
      const y = caption.place === 'top' ? Math.round(height * LOOK.top) : height - Math.round(height * LOOK.bottom) - picture.height;
      filters.push(`[${last}][${video.clips.length + i}:v]overlay=x=${Math.floor((width - picture.width) / 2)}:y=${y}:enable='between(n,${frameAt(caption.from)},${frameAt(caption.to) - 1})'[v${i + 1}]`);
      last = `v${i + 1}`;
    }
    filters.push(`[${last}]format=yuv420p[video]`);
    inputs.push('-i', soundtrack(appDir, video, seconds, folder));
    const { profile: h264, maxLevel, audioKbps } = entry('house-encoding');
    const part = path.join(folder, 'part.mp4');
    ffmpeg([...inputs, '-filter_complex', filters.join(';'), '-map', '[video]', '-map', `${video.clips.length + captions.length}:a`,
      // by quality and not at a fixed rate: a Reel is held to 300 MB, and an hour must still be uploadable
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '19', '-maxrate', '12M', '-bufsize', '24M', '-profile:v', h264, '-level:v', maxLevel, '-pix_fmt', 'yuv420p',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv', '-r', String(FPS), '-frames:v', String(frames),
      '-c:a', 'aac', '-b:a', `${audioKbps}k`, '-ar', String(RATE), '-ac', '2', '-t', String(seconds), '-movflags', '+faststart', part]);
    renameSync(part, out);
    return { seconds };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// One picture out of the library: a still as it is, or the frame of a video at `at` seconds.
async function pictureOf(appDir, { library, at = 0 }, folder) {
  const item = footage(appDir).find((f) => f.id === library);
  if (!item) throw new Error(`the library has no "${library}"`);
  if (item.still) return item.file;
  if (item.seconds !== null && at >= item.seconds) throw new Error(`"${library}" has no picture at ${at} seconds (it is ${item.seconds} long)`);
  if (item.frames) return path.join(item.file, `${String(frameAt(at) + 1).padStart(5, '0')}.png`);
  const out = path.join(folder, 'frame.png');
  ffmpeg(['-ss', String(at), '-i', item.file, '-frames:v', '1', out]);
  if (!existsSync(out)) throw new Error(`"${library}" has no picture at ${at} seconds`);
  return out;
}

// A JPEG of a library picture. With `size` it is cropped to that shape; with maxKB the quality goes down
// until it fits. Resolves to {size, enlarged}.
export async function makePicture(appDir, picture, { out, size, maxKB }) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'sl-content-'));
  try {
    const source = picture.file ?? await pictureOf(appDir, picture, folder);
    const before = await sharp(source).metadata();
    const [w, h] = size ? size.split('x').map(Number) : [MAX_STILL, MAX_STILL];
    const shaped = sharp(source).flatten({ background: '#ffffff' })
      .resize(w, h, size ? { fit: 'cover', position: 'centre' } : { fit: 'inside', withoutEnlargement: true });
    let made;
    for (let quality = 92; quality >= 40; quality -= 8) {
      made = await shaped.clone().jpeg({ quality, mozjpeg: true }).toBuffer({ resolveWithObject: true });
      if (maxKB === undefined || made.data.length <= maxKB * 1000) break;
    }
    if (maxKB !== undefined && made.data.length > maxKB * 1000) throw new Error(`the picture cannot be made smaller than ${maxKB} KB; take a calmer one`);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, made.data);
    return { size: `${made.info.width}x${made.info.height}`, enlarged: size !== undefined && (before.width < w || before.height < h) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// What a reviewer looks at: a tile each half second, or sixty tiles over a long video.
export async function makeSheet(file, out, seconds = null) {
  if (seconds === null) return stillSheet([file], out, { tile: 1200 });
  if (seconds <= SHEET_SECONDS) return contactSheet(file, out);
  const folder = mkdtempSync(path.join(os.tmpdir(), 'sl-content-'));
  try {
    const tiles = [];
    for (let i = 0; i < SHEET_TILES; i += 1) {
      const at = (seconds * (i + 0.5)) / SHEET_TILES;
      const tile = path.join(folder, `${at.toFixed(1)}s.png`);
      ffmpeg(['-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', tile]);
      tiles.push(tile);
    }
    return await stillSheet(tiles, out, { tile: 320 });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export const copyFile = (from, to) => { mkdirSync(path.dirname(to), { recursive: true }); copyFileSync(from, to); };
