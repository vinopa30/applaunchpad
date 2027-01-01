import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { tmpDir, makePng, makeFrames } from './helpers.mjs';

test('tmpDir makes a new empty folder each time', () => {
  const a = tmpDir();
  const b = tmpDir();
  assert.notEqual(a, b);
  assert.deepEqual(readdirSync(a), []);
});

test('makePng writes a real PNG of the exact size, with no transparency', async () => {
  const file = path.join(tmpDir(), 'deep', 'a.png');
  await makePng(file, { w: 2868, h: 1320, bg: '#102030', rects: [{ x: 2800, y: 1300, w: 200, h: 200, colour: '#ff0000' }] });
  const meta = await sharp(file).metadata();
  assert.equal(meta.format, 'png');
  assert.equal(meta.width, 2868);
  assert.equal(meta.height, 1320);
  assert.equal(meta.hasAlpha, false);
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const pixel = (x, y) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
  assert.deepEqual(pixel(0, 0), [16, 32, 48]);
  assert.deepEqual(pixel(2867, 1319), [255, 0, 0]);
});

test('makePng keeps transparency when a colour asks for it', async () => {
  const file = path.join(tmpDir(), 'a.png');
  await makePng(file, { w: 10, h: 12, bg: '#00000000' });
  const meta = await sharp(file).metadata();
  assert.equal(meta.hasAlpha, true);
  assert.deepEqual([meta.width, meta.height], [10, 12]);
});

test('makeFrames writes numbered frames of the exact size that differ', async () => {
  const dir = path.join(tmpDir(), 'frames');
  const files = await makeFrames(dir, { w: 321, h: 241, count: 3 });
  assert.deepEqual(readdirSync(dir).sort(), ['00001.png', '00002.png', '00003.png']);
  assert.equal(files.length, 3);
  for (const file of files) {
    assert.ok(existsSync(file));
    const meta = await sharp(file).metadata();
    assert.deepEqual([meta.width, meta.height], [321, 241]);
  }
  const first = await sharp(files[0]).raw().toBuffer();
  const last = await sharp(files[2]).raw().toBuffer();
  assert.notDeepEqual(first, last);
});
