// Checks finished pictures against a slot or image entry from specs.json, and says what is wrong in plain words.
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { entry } from './specs.mjs';

// Returns the header facts, but only after every pixel decodes: a cut-off file has a good header.
async function read(bytes) {
  const picture = sharp(bytes);
  const meta = await picture.metadata();
  await picture.stats();
  return meta;
}

// rules is {size, formats, alpha, maxMB?, maxKB?, bitDepth?}; an entry from specs.json fits as it is.
// A rule that is absent is not checked.
export async function checkImage(file, { size, formats, alpha, maxMB, maxKB, bitDepth } = {}) {
  const done = (problems) => ({ file, ok: problems.length === 0, problems });
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (err) {
    return done([err.code === 'ENOENT' ? 'the file is missing' : `the file cannot be read (${err.code})`]);
  }
  let meta;
  try {
    meta = await read(bytes);
  } catch {
    return done(['the file cannot be read as a picture (broken or cut off)']);
  }
  const problems = [];
  const found = `${meta.width}x${meta.height}`;
  if (size && found !== size) problems.push(`the size is ${found}, it must be ${size}`);
  if (formats && !formats.includes(meta.format)) {
    problems.push(`the format is ${meta.format}, it must be ${formats.join(' or ')}`);
  }
  // an alpha channel counts even when every pixel in it is opaque: the stores look for the channel
  if (alpha === false && meta.hasAlpha) problems.push('has an alpha channel (transparency), which is not allowed here');
  // "32-bit" means four channels of 8 bits, not a palette
  if (bitDepth === 32 && (meta.channels !== 4 || meta.depth !== 'uchar' || meta.isPalette)) {
    problems.push('is not a 32-bit picture (red, green, blue and alpha, 8 bits each)');
  }
  // the stores' MB and KB are read as decimal units, the stricter reading
  if (maxMB !== undefined && bytes.length > maxMB * 1e6) {
    problems.push(`the file is ${(bytes.length / 1e6).toFixed(3)} MB, the limit is ${maxMB} MB`);
  }
  if (maxKB !== undefined && bytes.length > maxKB * 1e3) {
    problems.push(`the file is ${(bytes.length / 1e3).toFixed(3)} KB, the limit is ${maxKB} KB`);
  }
  return done(problems);
}

// slot is {id, min, max}, as slotsFor returns it.
export function checkSlotCount(slot, files) {
  const n = files.length;
  const problems = n >= slot.min && n <= slot.max
    ? []
    : [`${n} picture${n === 1 ? '' : 's'} in the slot, it takes ${slot.min} to ${slot.max}`];
  return { slot: slot.id, ok: problems.length === 0, problems };
}

// The count and every file. Format, alpha and file size come from specs.json; the slot's own
// fields (the size turned to the app's orientation) win.
export async function checkSlotFolder(slot, files) {
  const rules = { ...entry(slot.id), ...slot };
  const count = checkSlotCount(rules, files);
  const checked = [];
  for (const file of files) checked.push(await checkImage(file, rules));
  return { ...count, ok: count.ok && checked.every((f) => f.ok), files: checked };
}
