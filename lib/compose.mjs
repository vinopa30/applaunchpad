// Lays the shot stills into store screenshots and Play's feature graphic, under store/listing/.
//
// The folder layout is the one fastlane reads (checked 2027-01-01):
//   apple/screenshots/<locale>/<NN>_<slotId>.png      deliver's screenshots_path: one folder per
//     language; the files directly in it are read in name order, and the device is told by pixel size
//     https://docs.fastlane.tools/actions/deliver/
//     https://github.com/fastlane/fastlane/blob/master/deliver/lib/deliver/loader.rb
//     https://github.com/fastlane/fastlane/blob/master/deliver/lib/deliver/app_screenshot.rb
//   play/<locale>/images/{phone,sevenInch,tenInch}Screenshots/<NN>.png and
//   play/<locale>/images/featureGraphic.png           supply's metadata_path is store/listing/play;
//     screenshots appear in file name order
//     https://docs.fastlane.tools/actions/supply/
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { mergeAssets, removeAssets } from './assets.mjs';
import { orderedSlots } from './devices.mjs';
import { appPaths, runPaths } from './paths.mjs';
import { loadProfile } from './profile.mjs';
import { loadRun } from './run-record.mjs';
import { assertValid } from './schema.mjs';
import { entries, entry as spec, slotsFor } from './specs.mjs';

// On macOS pango looks fonts up through CoreText by default, which ignores a font file handed to it
// and quietly draws with another font. Its fontconfig backend loads the file. This has to be set
// before the first text of the process is drawn.
process.env.PANGOCAIRO_BACKEND = 'fontconfig';

export const TEMPLATES = ['caption-top', 'caption-bottom'];

const PLAY_FOLDERS = {
  'play-shot-phone': 'phoneScreenshots',
  'play-shot-tablet-7': 'sevenInchScreenshots',
  'play-shot-tablet-10': 'tenInchScreenshots',
};
const FEATURE = 'play-feature-graphic';

// Our own look, as fractions of the picture's height (width for the side margin).
const BAND = 0.16;
const RULE = 0.006;
const BAND_PADDING = 0.1; // of the band
const SIDE_MARGIN = 0.06;
const START_SIZE = 0.048;
const FLOOR_SIZE = 0.028;

const dimensions = (size) => size.split('x').map(Number);

// The family and style written in a TrueType or OpenType file: pango is asked for a font by name.
function fontName(bytes, file) {
  const no = () => new Error(`not a TrueType or OpenType font: ${file}`);
  const start = bytes.toString('latin1', 0, 4) === 'ttcf' ? bytes.readUInt32BE(12) : 0;
  let table;
  for (let i = 0; i < bytes.readUInt16BE(start + 4); i++) {
    const at = start + 12 + i * 16;
    if (bytes.toString('latin1', at, at + 4) === 'name') table = bytes.readUInt32BE(at + 8);
  }
  if (table === undefined) throw no();
  const strings = table + bytes.readUInt16BE(table + 4);
  const names = new Map();
  for (let i = 0; i < bytes.readUInt16BE(table + 2); i++) {
    const [platform, , language, id, length, offset] = [0, 2, 4, 6, 8, 10]
      .map((n) => bytes.readUInt16BE(table + 6 + i * 12 + n));
    const raw = bytes.subarray(strings + offset, strings + offset + length);
    // Windows English first, then any Windows or Unicode name, then the old Mac one
    const rank = platform === 3 ? (language === 0x409 ? 3 : 2) : platform === 0 ? 2 : 1;
    if (names.get(id)?.rank >= rank) continue;
    const text = platform === 1 ? raw.toString('latin1') : Buffer.from(raw).swap16().toString('utf16le');
    names.set(id, { rank, text });
  }
  const family = (names.get(16) ?? names.get(1))?.text;
  if (!family) throw no();
  return `${family}, ${(names.get(17) ?? names.get(2))?.text ?? ''}`.trim();
}

export function loadFont(appDir, named) {
  let file = path.resolve(appDir, named ?? '');
  // for a build machine without the Mac's own fonts: it must be asked for, so a real app never gets one unnoticed
  if (process.env.SL_FALLBACK_FONT && !existsSync(file)) file = process.env.SL_FALLBACK_FONT;
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (err) {
    throw new Error(`cannot read the caption font ${named} (${err.code})`);
  }
  return { file, name: fontName(bytes, file) };
}

const markup = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// The text as a picture trimmed to its ink, lines as given.
async function draw(font, text, size, colour) {
  const { data, info } = await sharp({
    text: {
      text: `<span foreground="${colour}">${markup(text)}</span>`,
      font: `${font.name} ${size}`,
      fontfile: font.file,
      dpi: 72, // so that the size is in pixels
      rgba: true,
      align: 'center',
    },
  }).png().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

// Words into lines no wider than `width`, or null: a word is too wide, or there are more than `most`.
async function wrap(font, words, size, width, most) {
  const lines = [];
  for (const word of words) {
    const joined = lines.length > 0 ? `${lines.at(-1)} ${word}` : word;
    if ((await draw(font, joined, size, '#000000')).width <= width) {
      lines.splice(-1, 1, joined);
    } else {
      if (lines.length === 0 || (await draw(font, word, size, '#000000')).width > width) return null;
      lines.push(word);
    }
    if (lines.length > most) return null;
  }
  return lines;
}

// The text whole inside width x height: on up to two lines at the largest size that allows it, else
// at the floor size on as many lines as fit. null when some of it would have to be cut off.
export async function fit(font, text, colour, { width, height, start, floor }) {
  const words = text.split(/\s+/).filter(Boolean);
  const step = Math.max(1, Math.round((start - floor) / 8));
  for (let size = start; ; size = Math.max(floor, size - step)) {
    // more lines than this cannot fit the height, so stop measuring there
    const lines = await wrap(font, words, size, width, Math.ceil(height / (size * 0.6)));
    if (lines && (lines.length <= 2 || size === floor)) {
      const block = await draw(font, lines.join('\n'), size, colour);
      if (block.width <= width && block.height <= height) return { block, lines: lines.length, size };
    }
    if (size === floor) return null;
  }
}

const filled = (width, height, background) => sharp({ create: { width, height, channels: 3, background } });
const png = (picture) => picture.removeAlpha().png().toBuffer();

// The still scaled whole into a width x height area, as an overlay centred in it.
async function placed(still, width, height, top) {
  const { data, info } = await sharp(still).resize(width, height, { fit: 'inside' })
    .png().toBuffer({ resolveWithObject: true });
  return { input: data, left: Math.floor((width - info.width) / 2), top: top + Math.floor((height - info.height) / 2) };
}

// One screenshot: {buffer, over?} where over is the line count of a caption that needed more than
// two, or null when the caption cannot be drawn whole.
async function screenshot({ still, size, caption, template, font, colours }) {
  const [width, height] = dimensions(size);
  if (!caption) {
    return { buffer: await png(filled(width, height, colours.background).composite([await placed(still, width, height, 0)])) };
  }
  const band = Math.round(height * BAND);
  const rule = Math.max(1, Math.round(height * RULE));
  const padding = Math.round(band * BAND_PADDING);
  const text = await fit(font, caption, colours.text, {
    width: width - 2 * Math.round(width * SIDE_MARGIN),
    height: band - rule - 2 * padding,
    start: Math.round(height * START_SIZE),
    floor: Math.round(height * FLOOR_SIZE),
  });
  if (!text) return null;

  const onTop = template === 'caption-top';
  const textArea = onTop ? 0 : height - band + rule;
  const buffer = await png(filled(width, height, colours.background).composite([
    await placed(still, width, height - band, onTop ? band : 0),
    {
      input: await png(filled(width, rule, colours.accent)),
      left: 0,
      top: onTop ? band - rule : height - band,
    },
    {
      input: text.block.data,
      left: Math.floor((width - text.block.width) / 2),
      top: textArea + Math.floor((band - rule - text.block.height) / 2),
    },
  ]));
  return { buffer, over: text.lines > 2 ? text.lines : undefined };
}

// The still for the feature graphic: the first interface-off icon or master still large enough,
// else the first screenshot still. Of one entry's sizes, the one nearest the graphic's shape.
function featureSource(scenes, made, width, height) {
  const shaped = (e) => made
    .filter((m) => m.id === e.id)
    .map((m) => {
      const [w, h] = dimensions(m.size);
      // a master is a run of frames: the middle one, since the first may be a fade from black
      const file = m.kind === 'still' ? m.path : `${m.path}/${String(Math.ceil(m.frames / 2)).padStart(5, '0')}.png`;
      return { entry: e.id, interface: e.interface, from: file, large: w >= width && h >= height, off: Math.abs(Math.log((w / h) / (width / height))) };
    })
    .sort((a, b) => Number(b.large) - Number(a.large) || a.off - b.off);
  const off = scenes.filter((e) => (e.use === 'icon' || e.use === 'master') && e.interface === 'off');
  const found = off.map((e) => shaped(e)[0]).find((s) => s?.large)
    ?? scenes.filter((e) => e.use === 'screenshot').map((e) => shaped(e)[0]).find(Boolean);
  return found && { entry: found.entry, interface: found.interface, from: found.from };
}

// The still cropped to fill, with the name on a panel of the brand's background in the lower part.
async function featureGraphic({ still, name, font, colours }) {
  const [width, height] = dimensions(spec(FEATURE).size);
  // the safe margin: 8% in from every edge
  const marginX = Math.round(width * 0.08);
  const marginY = Math.round(height * 0.08);
  const padX = Math.round(width * 0.04);
  const padY = Math.round(height * 0.06);
  const rule = Math.max(1, Math.round(height * 0.016));
  const text = await fit(font, name, colours.text, {
    width: width - 2 * (marginX + padX),
    height: Math.round(height * 0.34),
    start: Math.round(height * 0.18),
    floor: Math.round(height * 0.08),
  });
  if (!text) return null;
  const panel = { width: text.block.width + 2 * padX, height: text.block.height + 2 * padY + rule };
  const left = Math.floor((width - panel.width) / 2);
  const top = height - marginY - panel.height;
  const base = await sharp(still).resize(width, height, { fit: 'cover' }).png().toBuffer();
  return png(sharp(base).composite([
    { input: await png(filled(panel.width, panel.height, colours.background)), left, top },
    { input: await png(filled(panel.width, rule, colours.accent)), left, top },
    { input: text.block.data, left: left + padX, top: top + rule + padY },
  ]));
}

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(err.code === 'ENOENT' ? `no ${what} (looked for ${file})` : `cannot read ${file}: ${err.message}`);
  }
}

// Takes earlier pictures of the slots being redone off the list and off the disk, including files
// of our own naming that a cut-off run left unlisted.
function clear(listing, appDir, owned, locale) {
  const doomed = removeAssets(appDir, (a, kind) => kind === 'pictures' && owned.has(a.slot)).map((a) => a.file);
  for (const slot of owned) {
    if (slot === FEATURE) continue;
    const folder = PLAY_FOLDERS[slot] ? `play/${locale}/images/${PLAY_FOLDERS[slot]}` : `apple/screenshots/${locale}`;
    const ours = new RegExp(PLAY_FOLDERS[slot] ? '^\\d\\d\\.png$' : `^\\d\\d_${slot}\\.png$`);
    let names = [];
    try {
      names = readdirSync(path.join(listing, folder));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    doomed.push(...names.filter((n) => ours.test(n)).map((n) => `${folder}/${n}`));
  }
  for (const file of doomed) {
    const full = path.resolve(listing, file);
    if (full.startsWith(`${listing}${path.sep}`)) rmSync(full, { force: true });
  }
}

// Composes the run's screenshots (and the feature graphic when Play is in the run) into the listing.
// Returns {written: [{file, slot, entry}], leftOut: [{slot, entry, reason}],
//          problems: [{slot, entry?, text}], feature: {entry, from, interface} | null}.
// "file" is relative to store/listing/; feature.from is relative to the run's shoot folder.
export async function composeRun(appDir, runId, { template = 'caption-top' } = {}) {
  if (!TEMPLATES.includes(template)) throw new Error(`unknown template "${template}" (use ${TEMPLATES.join(' or ')})`);
  const profile = loadProfile(appDir);
  const { stores } = loadRun(appDir, runId).answers;
  const paths = runPaths(appDir, runId);
  const { listing } = appPaths(appDir);
  const list = assertValid('shotlist', readJson(paths.shotlist, 'shot list'));
  const shoot = assertValid('shoot', readJson(paths.shoot, 'shoot'));
  const scenes = [...list.scenes].sort((a, b) => a.order - b.order);
  const shots = scenes.filter((e) => e.use === 'screenshot');
  const locale = profile.locales[0] ?? 'en-US';
  const { colours } = profile.brand;
  let loaded;
  const font = () => (loaded ??= loadFont(appDir, profile.brand.fonts.caption));

  const out = []; // {file, slot, entry, buffer}: everything is drawn before anything old is removed
  const leftOut = [];
  const problems = [];
  const drawn = new Map(); // two slots of one size share the drawing

  for (const slot of orderedSlots(profile, slotsFor, stores).slots) {
    let count = 0;
    for (const extra of shots.slice(slot.max)) {
      leftOut.push({ slot: slot.id, entry: extra.id, reason: `the slot takes at most ${slot.max}` });
    }
    for (const shot of shots.slice(0, slot.max)) {
      const say = (text) => problems.push({ slot: slot.id, entry: shot.id, text });
      // only what the shoot checked and passed: a file that merely exists may be wrong
      const still = shoot.made.find((m) => m.id === shot.id && m.size === slot.size && m.kind === 'still');
      if (!still) {
        say(`the shoot made no still at ${slot.size}; no picture`);
        continue;
      }
      let used = shot.settings?.template ?? template;
      if (!TEMPLATES.includes(used)) {
        say(`unknown template "${used}", ${template} used instead`);
        used = template;
      }
      const caption = shot.caption?.trim();
      const key = `${shot.id}@${slot.size}`;
      if (!drawn.has(key)) {
        drawn.set(key, await screenshot({
          still: path.join(paths.shootDir, still.path), size: slot.size, caption, template: used,
          font: caption ? font() : null, colours,
        }));
      }
      const picture = drawn.get(key);
      if (!picture) {
        say('the caption cannot be drawn whole even at the smallest size; picture not written');
        continue;
      }
      if (picture.over) {
        say(`the caption does not fit on two lines at the smallest size; written on ${picture.over} lines`);
      }
      count += 1;
      const number = String(count).padStart(2, '0');
      const file = PLAY_FOLDERS[slot.id]
        ? `play/${locale}/images/${PLAY_FOLDERS[slot.id]}/${number}.png`
        : `apple/screenshots/${locale}/${number}_${slot.id}.png`;
      out.push({ file, slot: slot.id, entry: shot.id, buffer: picture.buffer });
    }
    if (count < slot.min) {
      problems.push({ slot: slot.id, text: `${count} pictures in the slot, it needs at least ${slot.min}` });
    }
  }

  let feature = null;
  if (stores.includes('play')) {
    const say = (text) => problems.push({ slot: FEATURE, text });
    const source = featureSource(scenes, shoot.made, ...dimensions(spec(FEATURE).size));
    if (!source) {
      say('the shoot has no still to make it from');
    } else {
      const buffer = await featureGraphic({
        still: path.join(paths.shootDir, source.from), name: profile.storeNames.play, font: font(), colours,
      });
      if (!buffer) {
        say('the store name does not fit; not written');
      } else {
        feature = { file: `play/${locale}/images/featureGraphic.png`, ...source };
        out.push({ file: feature.file, slot: FEATURE, entry: source.entry, buffer });
      }
    }
  }

  // every screenshot slot of the run's stores, so a device no longer supported leaves nothing behind
  const owned = new Set(entries('screenshot-slot').filter((s) => stores.includes(s.store)).map((s) => s.id));
  if (stores.includes('play')) owned.add(FEATURE);
  clear(listing, appDir, owned, locale);
  for (const { file, buffer } of out) {
    const full = path.join(listing, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, buffer);
  }
  mergeAssets(appDir, { pictures: out.map(({ file, slot }) => ({ file, slot })) });

  return { written: out.map(({ file, slot, entry }) => ({ file, slot, entry })), leftOut, problems, feature };
}
