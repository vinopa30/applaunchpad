// Renders a run's edit.json into finished MP4s with ffmpeg. The whole edit is checked first, and
// nothing is rendered when any part of it is wrong.
import { spawnSync } from 'node:child_process';
import {
  closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { FPS } from './adapter.mjs';
import { mergeAssets, removeAssets } from './assets.mjs';
// also sets the font backend sharp needs on the Mac to draw with a font file
import { fit, loadFont } from './compose.mjs';
import { add } from './library.mjs';
import { appPaths, runPaths } from './paths.mjs';
import { loadProfile } from './profile.mjs';
import { loadRun, writeJsonAtomic } from './run-record.mjs';
import { validate } from './schema.mjs';
import { captionProblems } from './shotlist.mjs';
import { entries, entry as spec, preset } from './specs.mjs';
import { checkVideo, loudness, toolPath } from './validate-video.mjs';

// ids become file names and library scenes
const CUT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const PLACES = ['top', 'bottom'];
const PREVIEW_PRESET = /^preview-/;
const PREVIEW_FILE = /^\d\d_.*\.mp4$/;
const STORE_NAMES = { apple: 'Apple' };

// Our own caption look, as fractions of the picture's short side (margins: of width or height).
const CAPTION = { start: 0.062, floor: 0.036, width: 0.84, height: 0.24, padX: 0.035, padY: 0.022, rule: 0.007, margin: 0.06 };
// below this spread of every colour channel, a picture is one flat colour
const BLANK_STDEV = 2;
// how far under the true peak limit the sound is held: AAC can raise a peak a little
const PEAK_MARGIN_DB = 1;

const frameAt = (seconds) => Math.round(seconds * FPS);
const frameName = (n) => `${String(n).padStart(5, '0')}.png`;
const round = (n, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

// `named` inside `base`, or null when it points anywhere else.
function within(base, named) {
  const full = path.resolve(base, named);
  const inside = path.relative(base, full);
  const outside = inside === '' || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside);
  return outside ? null : full;
}

// A PNG states its size in its first 24 bytes; reading only those keeps long frame runs quick.
function pngSize(file) {
  const head = Buffer.alloc(24);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, head, 0, 24, 0);
  } finally {
    closeSync(fd);
  }
  return head.toString('latin1', 12, 16) === 'IHDR' ? `${head.readUInt32BE(16)}x${head.readUInt32BE(20)}` : null;
}

const totalFrames = (cut) => cut.clips.reduce((sum, c) => sum + Math.max(0, frameAt(c.out) - frameAt(c.in)), 0);

// The preset, and the size a cut of it has for this profile: a fixed-shape preset is never turned.
function presetFor(name, orientation) {
  const found = preset(name);
  return found.sizes ? preset(name, orientation) : found;
}

// The caption on a panel of the brand's background, as a transparent picture of its own size.
async function captionPicture(font, colours, text, [width, height]) {
  const short = Math.min(width, height);
  const px = (fraction, of = short) => Math.max(1, Math.round(of * fraction));
  const drawn = await fit(font, text, colours.text, {
    width: px(CAPTION.width, width) - 2 * px(CAPTION.padX),
    height: px(CAPTION.height, height),
    start: px(CAPTION.start),
    floor: px(CAPTION.floor),
  });
  if (!drawn) return null;
  const { block } = drawn;
  const rule = px(CAPTION.rule);
  const panel = { width: block.width + 2 * px(CAPTION.padX), height: block.height + 2 * px(CAPTION.padY) + rule };
  const data = await sharp({ create: { ...panel, channels: 4, background: colours.background } })
    .composite([
      {
        input: await sharp({ create: { width: panel.width, height: rule, channels: 4, background: colours.accent } }).png().toBuffer(),
        left: 0,
        top: 0,
      },
      { input: block.data, left: px(CAPTION.padX), top: rule + px(CAPTION.padY) },
    ])
    .png().toBuffer();
  return { data, ...panel };
}

function sourceProblems(shootDir, clip, size) {
  const first = frameAt(clip.in);
  const last = frameAt(clip.out);
  const folder = within(shootDir, clip.source);
  if (!folder) return [`the source "${clip.source}" is not a folder inside the run's shoot folder`];
  if (!existsSync(folder) || !statSync(folder).isDirectory()) return [`the source "${clip.source}" does not exist`];
  for (let n = first + 1; n <= last; n++) {
    const file = path.join(folder, frameName(n));
    if (!existsSync(file)) {
      return [`the source "${clip.source}" has no frame ${frameName(n)}, which "out" ${clip.out} needs (${last} frames)`];
    }
    const is = pngSize(file);
    if (is !== size) {
      return [`the source "${clip.source}" has a frame of ${is ?? 'unknown size'} (${frameName(n)}), the cut is ${size}`];
    }
  }
  return [];
}

// What is wrong with one cut.
async function cutProblems(cut, { app, shootDir, profile, getFont }) {
  const found = [];
  if (!CUT_ID.test(cut.id)) found.push('its id cannot be a file name (use letters, digits, ".", "_" and "-")');

  let wanted;
  try {
    wanted = presetFor(cut.preset, profile.orientation);
  } catch (err) {
    found.push(err.message.includes(`"${cut.preset}"`) ? err.message : `preset "${cut.preset}": ${err.message}`);
  }
  if (wanted?.device && !profile.devices.apple.includes(wanted.device)) {
    found.push(`the preset ${cut.preset} is for a ${wanted.device}, which the app does not support on ${STORE_NAMES.apple}`);
  }
  if (wanted && cut.size !== wanted.size) {
    found.push(`its size is ${cut.size}, the preset ${cut.preset} is ${wanted.size} for this app`);
  }

  for (const clip of cut.clips) {
    if (frameAt(clip.out) <= frameAt(clip.in)) {
      found.push(`a clip of "${clip.source}": "out" (${clip.out}) must be at least a frame after "in" (${clip.in})`);
    } else {
      found.push(...sourceProblems(shootDir, clip, cut.size));
    }
  }

  const seconds = totalFrames(cut) / FPS;
  if (wanted && (seconds < wanted.minSeconds || seconds > wanted.maxSeconds)) {
    found.push(`it is ${round(seconds)} seconds long, ${cut.preset} takes ${wanted.minSeconds} to ${wanted.maxSeconds}`);
  }

  for (const caption of cut.captions) {
    const { text, from, to, place } = caption;
    found.push(...captionProblems(text));
    if (!PLACES.includes(place)) found.push(`caption "${text}": the place "${place}" is not ${PLACES.join(' or ')}`);
    if (frameAt(to) <= frameAt(from)) found.push(`caption "${text}": "to" (${to}) must be after "from" (${from})`);
    if (frameAt(to) > totalFrames(cut)) {
      found.push(`caption "${text}" ends at ${to}, past the end of the cut (${round(seconds)} seconds)`);
    }
    try {
      const picture = await captionPicture(getFont(), profile.brand.colours, text, cut.size.split('x').map(Number));
      if (!picture) found.push(`caption "${text}" cannot be drawn whole even at the smallest size`);
    } catch (err) {
      found.push(`caption "${text}" cannot be drawn: ${err.message}`);
    }
  }

  const sounds = [...(cut.music ? [['music', cut.music.file]] : []), ...(cut.voice ?? []).map((v) => ['voice', v.file])];
  for (const [kind, named] of sounds) {
    const file = within(app, named);
    if (!file) found.push(`the ${kind} file "${named}" is not inside the app folder`);
    else if (!existsSync(file) || !statSync(file).isFile()) found.push(`the ${kind} file "${named}" does not exist`);
  }
  for (const voice of cut.voice ?? []) {
    if (voice.at >= seconds) found.push(`the voice "${voice.file}" starts at ${voice.at}, after the cut has ended`);
  }

  // A promo must show the game from the first moment. An edit has no title screen to ask for and
  // captions never cover the picture, so what can go wrong is an opening frame with nothing on it.
  if (wanted?.gameplayBySeconds !== undefined && found.length === 0) {
    const [clip] = cut.clips;
    const opening = path.join(shootDir, clip.source, frameName(frameAt(clip.in) + 1));
    const { channels } = await sharp(opening).removeAlpha().stats();
    if (channels.every((c) => c.stdev < BLANK_STDEV)) {
      found.push(`it opens on a blank picture; the promo must show gameplay from second 0`);
    }
  }
  return found;
}

function readEdit(file) {
  try {
    return { value: JSON.parse(readFileSync(file, 'utf8')) };
  } catch (err) {
    return { problem: err.code === 'ENOENT' ? `there is no edit.json (looked for ${file})` : `edit.json cannot be read: ${err.message}` };
  }
}

// Resolves to {ok, problems}: every problem of the whole edit at once. Renders nothing.
export async function checkEdit(appDir, runId) {
  const app = path.resolve(appDir);
  loadRun(app, runId);
  const profile = loadProfile(app);
  const paths = runPaths(app, runId);
  const { value, problem } = readEdit(paths.edit);
  if (problem) return { ok: false, problems: [problem] };
  const shape = validate('edit', value);
  if (!shape.ok) return { ok: false, problems: shape.problems };

  const problems = [];
  if (value.cuts.length === 0) problems.push('the edit has no cuts');
  let font;
  const context = { app, shootDir: paths.shootDir, profile, getFont: () => (font ??= loadFont(app, profile.brand.fonts.caption)) };
  const ids = new Set();
  for (const cut of value.cuts) {
    const say = (text) => problems.push(`cut "${cut.id}": ${text}`);
    // the Mac's disk does not tell "Reef" from "reef"
    if (ids.has(cut.id.toLowerCase())) say('this id is used twice (capitals do not count)');
    ids.add(cut.id.toLowerCase());
    (await cutProblems(cut, context)).forEach(say);
  }
  return { ok: problems.length === 0, problems };
}

// Arguments go to ffmpeg as a list, never through a shell.
function ffmpeg(args) {
  const done = spawnSync(toolPath('ffmpeg'), ['-hide_banner', '-nostats', '-v', 'error', '-y', ...args], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (done.error) throw new Error(`cannot run ffmpeg: ${done.error.message}`);
  if (done.status !== 0) throw new Error(`ffmpeg failed: ${done.stderr.trim().split('\n').slice(-3).join(' / ')}`);
}

// The cut's sound as a WAV of exactly its length: silence, with the music and voices laid on it.
function mix(app, cut, seconds, { rate, layout }, out) {
  const shape = `aresample=${rate},aformat=sample_fmts=fltp:channel_layouts=${layout}`;
  const inputs = ['-f', 'lavfi', '-t', String(seconds), '-i', `anullsrc=r=${rate}:cl=${layout}`];
  const filters = [];
  const labels = ['[0:a]'];
  const use = (options, file, chain) => {
    inputs.push(...options, '-i', path.resolve(app, file));
    const n = labels.length;
    filters.push(`[${n}:a]${shape},${chain}[a${n}]`);
    labels.push(`[a${n}]`);
  };
  if (cut.music) {
    const { file, gainDb, fadeOut } = cut.music;
    const fade = Math.min(fadeOut, seconds);
    use(['-stream_loop', '-1'], file, [`atrim=0:${seconds}`, `volume=${gainDb}dB`,
      ...(fade > 0 ? [`afade=t=out:st=${seconds - fade}:d=${fade}`] : [])].join(','));
  }
  for (const { file, at } of cut.voice ?? []) use([], file, `adelay=${Math.round(at * 1000)}:all=1`);
  filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=first:normalize=0,atrim=0:${seconds}[out]`);
  ffmpeg([...inputs, '-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'pcm_f32le', out]);
}

// Brings a mix to the house loudness: one gain for the whole cut, so fades stay as they were, with
// a limiter only where that gain would push a peak over the limit. A silent mix is left alone.
function normalise(mixed, folder, rate) {
  const { integratedLufs: target, maxTruePeakDbtp } = spec('house-loudness');
  const ceiling = maxTruePeakDbtp - PEAK_MARGIN_DB;
  const first = loudness(mixed);
  if (first.integratedLufs === null) return mixed;
  const out = path.join(folder, 'loud.wav');
  let gain = target - first.integratedLufs;
  // limiting takes a little loudness away again, so measure and correct
  for (let pass = 0; pass < 4; pass++) {
    const filters = [`volume=${gain.toFixed(2)}dB`];
    if (first.truePeakDbtp + gain > ceiling) {
      filters.push(`alimiter=limit=${(10 ** (ceiling / 20)).toFixed(4)}:level=disabled:latency=1`);
    }
    ffmpeg(['-i', mixed, '-af', filters.join(','), '-ar', String(rate), '-c:a', 'pcm_f32le', out]);
    const off = target - loudness(out).integratedLufs;
    if (Math.abs(off) <= 0.3) break;
    gain += off;
  }
  return out;
}

async function render({ app, shootDir, profile, cut, wanted, out, folder }) {
  const { encoding } = wanted;
  const [width, height] = cut.size.split('x').map(Number);
  const frames = totalFrames(cut);
  const seconds = frames / FPS;

  const inputs = [];
  const filters = [];
  cut.clips.forEach((clip, i) => {
    const count = frameAt(clip.out) - frameAt(clip.in);
    // "%" in a folder name would be read as part of the frame number pattern
    const pattern = path.join(path.join(shootDir, clip.source).replaceAll('%', '%%'), '%05d.png');
    inputs.push('-framerate', String(FPS), '-start_number', String(frameAt(clip.in) + 1), '-i', pattern);
    filters.push(`[${i}:v]trim=end_frame=${count},setpts=PTS-STARTPTS,format=rgb24,setsar=1[c${i}]`);
  });
  filters.push(`${cut.clips.map((_, i) => `[c${i}]`).join('')}concat=n=${cut.clips.length}:v=1:a=0[v0]`);

  let font;
  let last = 'v0';
  for (const [i, caption] of cut.captions.entries()) {
    font ??= loadFont(app, profile.brand.fonts.caption);
    const picture = await captionPicture(font, profile.brand.colours, caption.text, [width, height]);
    const file = path.join(folder, `caption-${i}.png`);
    writeFileSync(file, picture.data);
    const input = cut.clips.length + i;
    inputs.push('-i', file);
    const margin = Math.round(height * CAPTION.margin);
    const y = caption.place === 'top' ? margin : height - margin - picture.height;
    // by frame number, so the window is exact: "from" is shown, "to" no longer is
    filters.push(`[${last}][${input}:v]overlay=x=${Math.floor((width - picture.width) / 2)}:y=${y}:format=rgb`
      + `:enable='between(n,${frameAt(caption.from)},${frameAt(caption.to) - 1})'[v${i + 1}]`);
    last = `v${i + 1}`;
  }
  filters.push(`[${last}]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[video]`);

  const sound = encoding.audioCodec;
  const audio = [];
  if (sound) {
    const rate = encoding.audioSampleRates.includes(48000) ? 48000 : encoding.audioSampleRates[0];
    const layout = encoding.audioChannels === 1 ? 'mono' : 'stereo';
    const mixed = path.join(folder, 'mix.wav');
    mix(app, cut, seconds, { rate, layout }, mixed);
    // a store preview too: the stores set no loudness, but a quiet track would be a preview nobody hears
    const final = normalise(mixed, folder, rate);
    const index = cut.clips.length + cut.captions.length;
    inputs.push('-i', final);
    audio.push('-map', `${index}:a`, '-c:a', sound, '-b:a', `${encoding.audioKbps}k`,
      '-ar', String(rate), '-ac', String(encoding.audioChannels));
  }

  // the middle of the allowed range, at a constant rate: a still picture would otherwise fall under it
  const rate = `${(encoding.minVideoMbps + encoding.maxVideoMbps) / 2}M`;
  ffmpeg([
    ...inputs, '-filter_complex', filters.join(';'), '-map', '[video]', ...audio,
    '-c:v', 'libx264', '-profile:v', encoding.profile, '-level:v', encoding.maxLevel, '-pix_fmt', 'yuv420p',
    '-b:v', rate, '-minrate', rate, '-maxrate', rate, '-bufsize', rate, '-x264-params', 'nal-hrd=cbr',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
    '-r', String(FPS), '-frames:v', String(frames), '-t', String(seconds), '-movflags', '+faststart', out,
  ]);
}

async function renderCut({ app, paths, profile, cut }) {
  const started = performance.now();
  const wanted = presetFor(cut.preset, profile.orientation);
  const name = `${cut.id}.mp4`;
  const out = path.join(paths.cutsDir, name);
  mkdirSync(paths.cutsDir, { recursive: true });
  // an earlier render must not pass for this one
  rmSync(out, { force: true });
  const folder = mkdtempSync(path.join(paths.cutsDir, '.making-'));
  let checked;
  try {
    const part = path.join(folder, name);
    await render({ app, shootDir: paths.shootDir, profile, cut, wanted, out: part, folder });
    renameSync(part, out);
    checked = checkVideo(out, wanted);
  } catch (err) {
    if (err.message.startsWith('cannot run ')) throw err; // a missing tool is not a bad cut
    checked = { ok: false, problems: [err.message], measured: null };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const { ok, problems, measured } = checked;
  return {
    id: cut.id,
    preset: cut.preset,
    file: name,
    seconds: measured ? round(measured.seconds, 3) : round(totalFrames(cut) / FPS, 3),
    ok,
    problems,
    measured,
    renderSeconds: round((performance.now() - started) / 1000),
  };
}

// Makes store/listing's previews match the run: every earlier one goes (listed or left behind by a
// cut-off run), then each preview cut that passed its checks is copied in, main target first.
function placePreviews({ app, paths, profile, cuts }) {
  const { listing } = appPaths(app);
  const locale = profile.locales[0] ?? 'en-US';
  const folder = `apple/previews/${locale}`;
  const doomed = removeAssets(app, (a, kind) => kind === 'videos' && PREVIEW_PRESET.test(a.preset)).map((a) => a.file);
  try {
    doomed.push(...readdirSync(path.join(listing, folder)).filter((n) => PREVIEW_FILE.test(n)).map((n) => `${folder}/${n}`));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  for (const file of doomed) {
    const full = within(listing, file);
    if (full) rmSync(full, { force: true });
  }

  const main = (cut) => Number(preset(cut.preset).device !== profile.devices.mainTarget);
  const previews = cuts
    .filter((c) => PREVIEW_PRESET.test(c.preset) && c.ok && existsSync(path.join(paths.cutsDir, c.file)))
    .sort((a, b) => main(a) - main(b));
  const videos = previews.map((cut, i) => {
    const file = `${folder}/${String(i + 1).padStart(2, '0')}_${cut.id}.mp4`;
    mkdirSync(path.join(listing, folder), { recursive: true });
    copyFileSync(path.join(paths.cutsDir, cut.file), path.join(listing, file));
    return { file, preset: cut.preset, orientation: profile.orientation };
  });
  if (videos.length > 0) mergeAssets(app, { videos });
}

function previousCuts(file) {
  try {
    const { cuts } = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(cuts) ? cuts : [];
  } catch {
    return [];
  }
}

// Promo and masters are footage the later sections use again; previews are store files only.
const libraryPresets = () => new Set(entries('preset').filter((p) => p.ours).map((p) => p.name));

// Renders the run's cuts (or those named in `only`). Resolves to what cuts.json holds:
//   {run, cuts: [{id, preset, file, seconds, ok, problems, measured, renderSeconds}]}
// with "file" relative to the run's cuts folder. An edit that fails its check renders and writes
// nothing and resolves to {run, cuts: [], problems}.
export async function renderRun(appDir, runId, { only } = {}) {
  const app = path.resolve(appDir);
  const check = await checkEdit(app, runId);
  if (!check.ok) return { run: runId, cuts: [], problems: check.problems };
  const profile = loadProfile(app);
  const { stores } = loadRun(app, runId).answers;
  const paths = runPaths(app, runId);
  const edit = JSON.parse(readFileSync(paths.edit, 'utf8'));
  const unknown = only?.find((id) => !edit.cuts.some((c) => c.id === id));
  if (unknown !== undefined) throw new Error(`the edit has no cut "${unknown}"`);

  const before = previousCuts(paths.cuts);
  // cuts that were taken out of the edit leave no file behind
  for (const old of before) {
    if (CUT_ID.test(old.id) && !edit.cuts.some((c) => c.id === old.id)) {
      rmSync(path.join(paths.cutsDir, `${old.id}.mp4`), { force: true });
    }
  }

  const ours = libraryPresets();
  const cuts = [];
  for (const cut of edit.cuts) {
    if (only && !only.includes(cut.id)) {
      const kept = before.find((c) => c.id === cut.id);
      if (kept) cuts.push(kept);
      continue;
    }
    const result = await renderCut({ app, paths, profile, cut });
    cuts.push(result);
    if (result.ok && ours.has(cut.preset)) {
      add(app, {
        file: path.join(paths.cutsDir, result.file),
        kind: 'cut',
        scene: cut.id,
        size: cut.size,
        seconds: result.seconds,
        // the promo shows the game as it is played; masters are shot clean
        interface: cut.preset.startsWith('master-') ? 'off' : 'on',
        tags: [cut.preset],
        run: runId,
      });
    }
  }
  if (stores.includes('apple')) placePreviews({ app, paths, profile, cuts });
  const report = { run: runId, cuts };
  writeJsonAtomic(paths.cuts, report);
  return report;
}
