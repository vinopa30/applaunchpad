import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { checkImage, checkSlotCount, checkSlotFolder } from '../lib/validate-image.mjs';
import { entry, slotsFor } from '../lib/specs.mjs';
import { makePng, tmpDir } from './helpers.mjs';

const dir = tmpDir();
const phone = slotsFor('play', 'phone', 'portrait')[0];
const [w, h] = phone.size.split('x').map(Number);
const rules = { size: phone.size, formats: ['png', 'jpeg'], alpha: false };
const png = (name, extra = {}) => makePng(path.join(dir, name), { w, h, ...extra });

describe('checkImage', () => {
  it('passes a picture that meets every rule', async () => {
    const file = await png('good.png');
    assert.deepEqual(await checkImage(file, rules), { file, ok: true, problems: [] });
  });

  it('fails a PNG with transparency', async () => {
    const result = await checkImage(await png('clear.png', { bg: '#20283080' }), rules);
    assert.equal(result.ok, false);
    assert.match(result.problems.join('; '), /alpha channel/);
  });

  it('counts a fully opaque alpha channel as an alpha channel', async () => {
    const file = path.join(dir, 'opaque-alpha.png');
    await sharp({ create: { width: w, height: h, channels: 4, background: '#202830' } }).png().toFile(file);
    const result = await checkImage(file, rules);
    assert.match(result.problems.join('; '), /alpha channel/);
    assert.equal((await checkImage(file, { ...rules, alpha: true })).ok, true);
  });

  it('names both sizes when the pixel size is wrong', async () => {
    const file = await makePng(path.join(dir, 'small.png'), { w: 100, h: 200 });
    const result = await checkImage(file, rules);
    assert.match(result.problems.join('; '), /100x200/);
    assert.match(result.problems.join('; '), new RegExp(phone.size));
  });

  it('goes by the content, not the file name, for the format', async () => {
    const file = path.join(dir, 'really-webp.png');
    await sharp({ create: { width: w, height: h, channels: 3, background: '#202830' } }).webp().toFile(file);
    assert.match((await checkImage(file, rules)).problems.join('; '), /webp/);
  });

  it('reads the file size limit in decimal units', async () => {
    const file = await png('weigh.png');
    const { size } = statSync(file);
    assert.equal((await checkImage(file, { ...rules, maxKB: size / 1000 })).ok, true);
    assert.match((await checkImage(file, { ...rules, maxKB: (size - 1) / 1000 })).problems.join('; '), /KB/);
    assert.match((await checkImage(file, { ...rules, maxMB: (size - 1) / 1e6 })).problems.join('; '), /MB/);
  });

  it('asks the Play icon for 32 bits', async () => {
    const icon = entry('play-icon');
    const [iw, ih] = icon.size.split('x').map(Number);
    const rgb = await makePng(path.join(dir, 'icon24.png'), { w: iw, h: ih });
    assert.match((await checkImage(rgb, icon)).problems.join('; '), /32-bit/);
    const rgba = path.join(dir, 'icon32.png');
    await sharp({ create: { width: iw, height: ih, channels: 4, background: '#202830' } }).png().toFile(rgba);
    assert.deepEqual((await checkImage(rgba, icon)).problems, []);
  });

  it('fails a missing, a broken and a cut-off file', async () => {
    assert.match((await checkImage(path.join(dir, 'none.png'), rules)).problems[0], /missing/);
    const junk = path.join(dir, 'junk.png');
    writeFileSync(junk, 'not a picture');
    assert.match((await checkImage(junk, rules)).problems[0], /cannot be read/);
    const cut = path.join(dir, 'cut.png');
    const whole = readFileSync(await png('whole.png'));
    writeFileSync(cut, whole.subarray(0, Math.floor(whole.length / 2)));
    assert.match((await checkImage(cut, rules)).problems[0], /cannot be read/);
  });
});

describe('slots', () => {
  it('fails one screenshot in a Play phone slot, which takes 2 to 8', () => {
    const result = checkSlotCount(phone, ['a.png']);
    assert.equal(result.ok, false);
    assert.match(result.problems[0], /1 picture/);
    assert.match(result.problems[0], /2 to 8/);
    assert.equal(checkSlotCount(phone, ['a', 'b']).ok, true);
    assert.equal(checkSlotCount(phone, Array(8).fill('a')).ok, true);
    assert.equal(checkSlotCount(phone, Array(9).fill('a')).ok, false);
  });

  it('checks the count and every file, taking format and alpha from specs.json', async () => {
    const good = await png('one.png');
    const clear = await png('two.png', { bg: '#20283080' });
    const bad = await checkSlotFolder(phone, [good, clear]);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.problems, []);
    assert.deepEqual(bad.files.map((f) => f.ok), [true, false]);
    assert.equal((await checkSlotFolder(phone, [good, await png('three.png')])).ok, true);
    assert.equal((await checkSlotFolder(phone, [good])).ok, false);
  });
});
