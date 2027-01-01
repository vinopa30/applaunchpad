// The app icon: checks the current one, sets out the options of a run for the owner to pick from, and
// applies the pick. Nothing of the app's is changed without the owner's decision.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { mergeAssets } from './assets.mjs';
import { appPaths, runPaths } from './paths.mjs';
import { loadProfile } from './profile.mjs';
import { appendNote, loadRun, writeJsonAtomic } from './run-record.mjs';
import { assertValid } from './schema.mjs';
import { ICON_SIZE } from './shotlist.mjs';
import { entry } from './specs.mjs';
import { checkImage } from './validate-image.mjs';
import { reviewState } from '../review/server.mjs';

export const MAX_OPTIONS = 3;
export const BUILD_NOTE = 'the icon changed: a new build is needed';

// Apple rejects an icon with transparency.
const ICON_RULES = { size: ICON_SIZE, formats: ['png'], alpha: false };
const SHEET = 'sheet-60.png';
const CURRENT = 'current.png';
const COLUMN = 240;
const GAP = 16;
const LABEL = 24;
// the large view, then the small one on a light and on a dark ground
const ROWS = [
  { side: 180, ground: '#808080' },
  { side: 60, ground: '#ffffff' },
  { side: 60, ground: '#101010' },
];

// null when there is no such file
function bytesOf(file) {
  try {
    return readFileSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function readJson(file, what) {
  const bytes = bytesOf(file);
  if (bytes === null) throw new Error(`no ${what} (looked for ${file})`);
  try {
    return JSON.parse(bytes);
  } catch {
    throw new Error(`not valid JSON: ${file}`);
  }
}

const iconFile = (appDir) => path.resolve(appDir, loadProfile(appDir).iconPath);

export async function checkCurrentIcon(appDir) {
  return checkImage(iconFile(appDir), ICON_RULES);
}

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const label = (text) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${COLUMN}" height="${LABEL}">`
  + `<text x="${COLUMN / 2}" y="${LABEL - 7}" font-family="Helvetica, Arial, sans-serif" font-size="15"`
  + ` text-anchor="middle" fill="#000000">${escape(text)}</text></svg>`,
);

// One column for each icon, its id above it. A script cannot judge "readable at 60 pixels", so the
// sheet shows each icon at that size for a reviewer to look at.
async function sheet(items, out) {
  const width = GAP + items.length * (COLUMN + GAP);
  const layers = [];
  let top = LABEL + GAP;
  for (const { side, ground } of ROWS) {
    layers.push({ input: { create: { width, height: side + 2 * GAP, channels: 3, background: ground } }, left: 0, top: top - GAP });
    for (const [i, { file }] of items.entries()) {
      const input = await sharp(file).resize(side, side, { fit: 'contain' }).png().toBuffer();
      layers.push({ input, left: GAP + i * (COLUMN + GAP) + (COLUMN - side) / 2, top });
    }
    top += side + 2 * GAP;
  }
  for (const [i, { id }] of items.entries()) {
    layers.push({ input: label(id), left: GAP + i * (COLUMN + GAP), top: 0 });
  }
  await sharp({ create: { width, height: top - GAP, channels: 3, background: '#e8e8e8' } })
    .composite(layers).png().toFile(out);
}

// From the run's icon stills: at most three options, the current icon, options.json (read by the
// review page; the session fills in each "why"), the sheet for the reviewer and, for a run with the
// Play store, Play's icon made from the current one.
export async function makeOptions(appDir, runId) {
  const record = loadRun(appDir, runId);
  const profile = loadProfile(appDir);
  const paths = runPaths(appDir, runId);
  const list = assertValid('shotlist', readJson(paths.shotlist, 'shot list'));
  const shoot = assertValid('shoot', readJson(paths.shoot, 'shoot'));
  const problems = [];

  rmSync(paths.iconDir, { recursive: true, force: true });
  mkdirSync(paths.iconDir, { recursive: true });

  const options = [];
  for (const scene of list.scenes.filter((s) => s.use === 'icon').sort((a, b) => a.order - b.order)) {
    if (options.length === MAX_OPTIONS) break;
    const { id } = scene;
    // these two names are the page's and the sheet's own
    if (id === 'current' || `${id}.png` === SHEET) {
      problems.push(`"${id}" cannot be the id of an icon scene`);
      continue;
    }
    // only what the shoot checked and passed: a file that merely exists may be wrong
    const still = shoot.made.find((m) => m.id === id && m.size === ICON_SIZE && m.kind === 'still');
    if (!still) {
      problems.push(`the shoot made no ${ICON_SIZE} still of "${id}"`);
      continue;
    }
    const file = `${id}.png`;
    await sharp(path.join(paths.shootDir, still.path))
      .flatten({ background: profile.brand.colours.background }).removeAlpha().png()
      .toFile(path.join(paths.iconDir, file));
    options.push({ id, file, why: '' });
  }
  if (options.length < MAX_OPTIONS) {
    problems.push(`only ${options.length} of ${MAX_OPTIONS} icon options could be made`);
  }

  const checked = await checkCurrentIcon(appDir);
  problems.push(...checked.problems.map((p) => `the current icon: ${p}`));
  let current = null;
  const bytes = bytesOf(checked.file);
  if (bytes !== null) {
    const out = path.join(paths.iconDir, CURRENT);
    try {
      // a PNG is copied as it is, so that the owner sees exactly what the app has
      if ((await sharp(bytes).metadata()).format === 'png') copyFileSync(checked.file, out);
      else await sharp(bytes).png().toFile(out);
      current = { file: CURRENT };
    } catch {
      rmSync(out, { force: true }); // not a picture; the check above has said so
    }
  }

  // the listing is complete before the owner has picked; a pick replaces this one
  if (hasPlay(record) && checked.ok) fileIcon(appDir, profile, await playIcon(bytes));

  writeJsonAtomic(path.join(paths.iconDir, 'options.json'), { options, ...(current ? { current } : {}) });
  const shown = [...(current ? [{ id: 'current', file: current.file }] : []), ...options]
    .map(({ id, file }) => ({ id, file: path.join(paths.iconDir, file) }));
  const out = shown.length > 0 ? path.join(paths.iconDir, SHEET) : null;
  if (out) await sheet(shown, out);
  return { options, current, sheet: out, problems };
}

// Play's icon: a square 32-bit PNG under the size limit. A very busy picture can be over it at full
// colour depth, so the low bits of the colours (never of alpha) are dropped until it fits.
export async function playIcon(source) {
  const rules = entry('play-icon');
  const [width, height] = rules.size.split('x').map(Number);
  const meta = await sharp(source).metadata();
  if (meta.width !== meta.height) throw new Error(`the icon is ${meta.width}x${meta.height}, not square`);
  const data = await sharp(source).resize(width, height).toColourspace('srgb').ensureAlpha().raw().toBuffer();
  for (let bits = 0; bits < 8; bits++) {
    const mask = (0xff << bits) & 0xff;
    const buffer = await sharp(data.map((v, i) => (i % 4 === 3 ? v : v & mask)), { raw: { width, height, channels: 4 } })
      .png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
    if (buffer.length <= rules.maxKB * 1e3) return buffer;
  }
  throw new Error(`the Play icon cannot be brought under ${rules.maxKB} KB`);
}

// Puts Play's icon in the listing and on the asset list; returns where it was written.
function fileIcon(appDir, profile, bytes) {
  const file = `play/${profile.locales[0] ?? 'en-US'}/images/icon.png`;
  const out = path.join(appPaths(appDir).listing, file);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, bytes);
  mergeAssets(appDir, { pictures: [{ file, slot: 'play-icon' }] });
  return out;
}

const hasPlay = (record) => record.answers.stores.includes('play');

// The pick, or why there is none to act on.
function decided(appDir, paths, runId) {
  if (bytesOf(paths.decisions) === null) return { reason: 'there is no decision yet' };
  // the review page's own rule says whether the mark still stands for what is there now
  const icon = reviewState(appDir, runId).sections.flatMap((s) => s.groups.flatMap((g) => g.items))
    .find((i) => i.id === 'icon');
  const { iconChoice } = assertValid('decisions', readJson(paths.decisions, 'decisions'));
  if (!iconChoice) return { reason: 'no icon has been picked' };
  if (icon && !icon.choices.some((c) => c.id === iconChoice)) throw new Error(`run ${runId} has no icon option "${iconChoice}"`);
  if (icon?.changed) return { reason: 'the icon pictures changed after the icon was marked' };
  if (icon?.state !== 'ok') return { reason: 'the icon is not marked ok' };
  return { choice: iconChoice };
}

// Writes the picked option over the app's icon. The icon the app had before the run is kept beside
// it. Returns the path of that copy, or null when there was no icon to keep.
function replaceIcon(target, bytes, paths) {
  const old = bytesOf(target);
  const previous = target.replace(/\.png$/i, '.previous.png');
  const ours = () => readJson(path.join(paths.iconDir, 'options.json'), 'icon options').options
    .some((o) => bytesOf(path.join(paths.iconDir, o.file))?.equals(old));
  if (old !== null && !old.equals(bytes) && !(bytesOf(previous) !== null && ours())) {
    // when an earlier pick of this run is being replaced, the copy already holds the right one
    writeFileSync(previous, old);
  }
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  return bytesOf(previous) === null ? null : previous;
}

// Acts on the owner's pick in decisions.json. Returns {applied: false, choice: null, reason} when
// there is nothing to act on, else {applied: true, choice, iconWritten, previous, playIcon, newBuild}; playIcon is null when
// the run has no Play store.
export async function applyChoice(appDir, runId) {
  const record = loadRun(appDir, runId);
  const profile = loadProfile(appDir);
  const paths = runPaths(appDir, runId);
  const { choice, reason } = decided(appDir, paths, runId);
  if (!choice) return { applied: false, choice: null, reason };

  const target = iconFile(appDir);
  let bytes;
  let changes = false;
  if (choice === 'current') {
    bytes = bytesOf(target);
    if (bytes === null) throw new Error(`the app has no icon at ${target}`);
  } else {
    const { options } = readJson(path.join(paths.iconDir, 'options.json'), 'icon options');
    const option = options.find((o) => o.id === choice);
    if (!option) throw new Error(`run ${runId} has no icon option "${choice}"`);
    const file = path.join(paths.iconDir, option.file);
    const checked = await checkImage(file, ICON_RULES);
    if (!checked.ok) throw new Error(`the icon option "${choice}" cannot be used: ${checked.problems.join('; ')}`);
    if (!/\.png$/i.test(target)) throw new Error(`the profile's iconPath must end in .png: ${profile.iconPath}`);
    bytes = bytesOf(file);
    // against the icon of before the run too, so that a second apply still knows it changed
    const before = bytesOf(path.join(paths.iconDir, CURRENT));
    changes = !bytesOf(target)?.equals(bytes) || (before !== null && !before.equals(bytes));
  }
  // made before anything is written: a failure here must leave the app as it was
  const play = hasPlay(record) ? await playIcon(bytes) : null;

  let previous = null;
  let iconWritten = null;
  if (choice !== 'current') {
    previous = replaceIcon(target, bytes, paths);
    iconWritten = target;
    if (changes && !bytesOf(paths.notes)?.toString().split('\n').includes(BUILD_NOTE)) {
      appendNote(appDir, runId, BUILD_NOTE);
    }
  }

  return { applied: true, choice, iconWritten, previous, playIcon: play && fileIcon(appDir, profile, play), newBuild: changes };
}
