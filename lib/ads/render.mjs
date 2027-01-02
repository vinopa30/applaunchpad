// Makes the videos and pictures of an ads kit from the app's library. Footage is used only in the shape it
// was shot in. The captions are drawn here, because lib/cut.mjs places them by a fixed margin that lies
// under the buttons of a Reels or TikTok ad; the finished frames then go through lib/cut.mjs, in a
// throw-away app folder, so that sound, encoding and every check are the same as for the store's cuts.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { FPS } from '../adapter.mjs';
import { fit, loadFont } from '../compose.mjs';
import { renderRun } from '../cut.mjs';
import { appPaths, runPaths } from '../paths.mjs';
import { createRun, writeJsonAtomic } from '../run-record.mjs';
import { preset } from '../specs.mjs';
import { checkImage } from '../validate-image.mjs';
import { toolPath } from '../validate-video.mjs';

const PRESETS = { '9:16': 'master-9x16', '4:5': 'master-4x5', '1:1': 'master-1x1', '16:9': 'master-16x9' };
export const presetOf = (shape) => PRESETS[shape];
// 1.91:1 has no video master, so a picture in it has to be shot as one
export const sizeOf = (shape) => (shape === '1.91:1' ? '1200x628' : preset(PRESETS[shape]).size);
export const videoSeconds = (shape) => { const { minSeconds, maxSeconds } = preset(PRESETS[shape]); return { min: minSeconds, max: maxSeconds }; };

// The caption look, as fractions: of the short side, or of the free area for the widest and highest it may be.
const LOOK = { start: 0.062, floor: 0.036, width: 0.94, height: 0.3, padX: 0.035, padY: 0.022, rule: 0.007, inset: 0.015 };
const WHOLE = { top: 0.04, bottom: 0.04, left: 0.04, right: 0.04 };

// The part of the picture no platform in the list covers with its own buttons and text, as fractions.
export function safeArea(shape, platforms) {
  const zones = platforms.map((p) => p.facts.safe.value?.[shape]).filter(Boolean);
  const most = (key, or = 0) => Math.max(or, ...zones.map((z) => z[key] ?? 0));
  const area = { top: most('top'), bottom: most('bottom'), left: most('left'), right: most('right') };
  const lower = zones.find((z) => z.lowerFrom !== undefined);
  return { ...area, ...(lower ? { lowerFrom: lower.lowerFrom, lowerRight: Math.max(lower.lowerRight, area.right) } : {}) };
}

// box is [left, top, width, height] as fractions of the picture.
export function outside([x, y, w, h], area) {
  const slack = 0.001;
  const right = area.lowerFrom !== undefined && y + h > area.lowerFrom ? area.lowerRight : area.right;
  return x < area.left - slack || y < area.top - slack || x + w > 1 - right + slack || y + h > 1 - area.bottom + slack;
}

const overlap = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

// {data, left, top, box} of a caption inside the free area, or null when it cannot be drawn whole.
export async function caption({ font, colours, text, place = 'top', size, area }) {
  const [width, height] = size.split('x').map(Number);
  const free = Object.fromEntries(Object.keys(WHOLE).map((k) => [k, Math.max(WHOLE[k], area[k])]));
  if (place === 'bottom' && area.lowerRight) free.right = Math.max(free.right, area.lowerRight);
  const short = Math.min(width, height);
  const px = (fraction, of = short) => Math.max(1, Math.round(of * fraction));
  const room = { width: width * (1 - free.left - free.right), height: height * (1 - free.top - free.bottom) };
  const pad = { x: px(LOOK.padX), y: px(LOOK.padY), rule: px(LOOK.rule) };
  const drawn = await fit(font, text, colours.text, {
    width: Math.floor(room.width * LOOK.width) - 2 * pad.x,
    height: Math.floor(room.height * LOOK.height) - 2 * pad.y - pad.rule,
    start: px(LOOK.start),
    floor: px(LOOK.floor),
  });
  if (!drawn) return null;
  const panel = { width: drawn.block.width + 2 * pad.x, height: drawn.block.height + 2 * pad.y + pad.rule };
  const data = await sharp({ create: { ...panel, channels: 4, background: colours.background } }).composite([
    { input: await sharp({ create: { width: panel.width, height: pad.rule, channels: 4, background: colours.accent } }).png().toBuffer(), left: 0, top: 0 },
    { input: drawn.block.data, left: pad.x, top: pad.rule + pad.y },
  ]).png().toBuffer();
  const inset = px(LOOK.inset);
  const left = Math.round(width * free.left + (room.width - panel.width) / 2);
  const top = place === 'bottom' ? Math.floor(height * (1 - free.bottom)) - inset - panel.height : Math.ceil(height * free.top) + inset;
  return { data, left, top, box: [left / width, top / height, panel.width / width, panel.height / height] };
}

// What is wrong with where things are in one cut or still: clips with an "action" box, captions with times.
export async function placeProblems({ shape, clips, captions, area, font, colours }) {
  const out = [];
  let at = 0;
  const timed = clips.map((c) => { const from = at; at += c.out - c.in; return { ...c, from, to: at }; });
  for (const c of timed) if (outside(c.action, area)) out.push(`the key action of "${c.item}" (${c.action.join(', ')}) is under the platform's own buttons or text; the free area is ${words(area)}`);
  for (const c of captions) {
    const drawn = await caption({ font, colours, text: c.text, place: c.place, size: sizeOf(shape), area });
    if (!drawn) out.push(`the caption "${c.text}" cannot be drawn whole in the free area`);
    else {
      if (outside(drawn.box, area)) out.push(`the caption "${c.text}" falls outside the free area`);
      if (timed.some((t) => t.from < c.to && c.from < t.to && overlap(t.action, drawn.box))) out.push(`the caption "${c.text}" covers the key action; put it at the other end or shorten it`);
    }
  }
  return out;
}
const words = (a) => `from ${Math.round(a.left * 100)}% to ${Math.round((1 - a.right) * 100)}% across${a.lowerRight ? ` (${Math.round((1 - a.lowerRight) * 100)}% low down)` : ''} and from ${Math.round(a.top * 100)}% to ${Math.round((1 - a.bottom) * 100)}% down`;

function ffmpeg(args) {
  const done = spawnSync(toolPath('ffmpeg'), ['-hide_banner', '-nostats', '-v', 'error', '-y', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (done.error) throw new Error(`cannot run ffmpeg: ${done.error.message}`);
  if (done.status !== 0) throw new Error(`ffmpeg failed: ${done.stderr.trim().split('\n').slice(-2).join(' / ')}`);
}

const libraryFile = (appDir, entry) => path.join(appPaths(appDir).library, entry.path);
const isVideo = (entry) => /\.(mp4|mov|m4v)$/i.test(entry.path);
export const isPicture = (entry) => /\.(png|jpe?g)$/i.test(entry.path);

// One clip's frames, with the captions that fall in it, numbered on from `start`.
function takeFrames(appDir, entry, clip, overlays, out, start) {
  const file = libraryFile(appDir, entry);
  const first = Math.round(clip.in * FPS);
  const count = Math.round(clip.out * FPS) - first;
  // a folder of frames starts at 00001.png, a video at its first frame
  const input = isVideo(entry)
    ? ['-i', file]
    : ['-framerate', String(FPS), '-start_number', '1', '-i', path.join(file.replaceAll('%', '%%'), '%05d.png')];
  const filters = [`[0:v]fps=${FPS},trim=start_frame=${first}:end_frame=${first + count},setpts=PTS-STARTPTS,format=rgb24[v0]`];
  const pictures = [];
  overlays.forEach((o, i) => {
    pictures.push('-i', o.file);
    filters.push(`[v${i}][${i + 1}:v]overlay=x=${o.left}:y=${o.top}:format=rgb:enable='between(n,${o.from - start},${o.to - start - 1})'[v${i + 1}]`);
  });
  ffmpeg([...input, ...pictures, '-filter_complex', filters.join(';'), '-map', `[v${overlays.length}]`,
    '-frames:v', String(count), '-start_number', String(start + 1), '-compression_level', '1', path.join(out, '%05d.png')]);
}

// Renders one cut to `target` (.mp4). Returns {seconds, problems}.
export async function renderCut({ appDir, profile, cut, entryOf, area, target }) {
  const size = sizeOf(cut.shape);
  mkdirSync(path.dirname(target), { recursive: true });
  const stage = mkdtempSync(path.join(path.dirname(target), '.making-'));
  try {
    const font = loadFont(appDir, profile.brand.fonts.caption);
    // the same profile, with the font and the music where the stage can see them
    const music = `music${path.extname(cut.music.file)}`;
    copyFileSync(path.resolve(appDir, cut.music.file), path.join(stage, music));
    writeJsonAtomic(appPaths(stage).profile, { ...profile, brand: { ...profile.brand, fonts: { ...profile.brand.fonts, caption: font.file } } });
    // for Play only: an Apple run would also file store previews
    const run = createRun(stage, { app: profile.name, answers: { stores: ['play'] } });
    const paths = runPaths(stage, run.id);
    const source = `frames/ad@${size}`;
    const frames = path.join(paths.shootDir, source);
    mkdirSync(frames, { recursive: true });

    const overlays = [];
    for (const [i, c] of cut.captions.entries()) {
      const { data, left, top } = await caption({ font, colours: profile.brand.colours, text: c.text, place: c.place, size, area });
      const file = path.join(stage, `caption-${i}.png`);
      writeFileSync(file, data);
      overlays.push({ file, left, top, from: Math.round(c.from * FPS), to: Math.round(c.to * FPS) });
    }
    let start = 0;
    for (const clip of cut.clips) {
      takeFrames(appDir, entryOf(clip.item), clip, overlays, frames, start);
      start += Math.round(clip.out * FPS) - Math.round(clip.in * FPS);
    }
    const made = readdirSync(frames).length;
    if (made < start) return { problems: [`the footage is shorter than the cut asks for (${made} of ${start} frames)`] };
    writeJsonAtomic(paths.edit, {
      cuts: [{ id: 'ad', preset: presetOf(cut.shape), size, clips: [{ source, in: 0, out: start / FPS }], captions: [], music: { ...cut.music, file: music } }],
    });
    const result = await renderRun(stage, run.id);
    if (result.problems) return { problems: result.problems };
    const [done] = result.cuts;
    if (!done.ok) return { problems: done.problems };
    renameSync(path.join(paths.cutsDir, done.file), target);
    return { seconds: done.seconds, problems: [] };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// Makes one picture at `target` (.jpg), from a picture or from one moment of a video in the same shape.
export async function renderStill({ appDir, profile, still, entry, area, target, maxMB }) {
  const size = sizeOf(still.shape);
  mkdirSync(path.dirname(target), { recursive: true });
  const stage = mkdtempSync(path.join(path.dirname(target), '.making-'));
  try {
    let from = libraryFile(appDir, entry);
    if (!isPicture(entry)) {
      takeFrames(appDir, entry, { in: still.at, out: still.at + 1 / FPS }, [], stage, 0);
      from = path.join(stage, '00001.png');
    }
    const layers = [];
    if (still.caption) {
      const font = loadFont(appDir, profile.brand.fonts.caption);
      const drawn = await caption({ font, colours: profile.brand.colours, text: still.caption, place: still.place, size, area });
      layers.push({ input: drawn.data, left: drawn.left, top: drawn.top });
    }
    const out = path.join(stage, 'still.jpg');
    await sharp(readFileSync(from)).removeAlpha().composite(layers).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toFile(out);
    const { problems } = await checkImage(out, { size, formats: ['jpeg'], alpha: false, ...(maxMB ? { maxMB } : {}) });
    if (problems.length === 0) renameSync(out, target);
    return { problems };
  } catch (err) {
    if (err.message.startsWith('cannot run ')) throw err;
    return { problems: [err.message] };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
