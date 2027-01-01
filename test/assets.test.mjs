import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { mergeAssets, readAssets, removeAssets } from '../lib/assets.mjs';
import { appPaths } from '../lib/paths.mjs';
import { tmpDir } from './helpers.mjs';

const onDisk = (dir) => JSON.parse(readFileSync(appPaths(dir).assets, 'utf8'));

test('a missing file reads as empty lists', () => {
  assert.deepEqual(readAssets(tmpDir()), { pictures: [], videos: [] });
});

test('merge replaces entries for the same file and keeps the rest', () => {
  const dir = tmpDir();
  mergeAssets(dir, { pictures: [{ file: 'a.png', slot: 'one' }, { file: 'b.png', slot: 'one' }] });
  mergeAssets(dir, { videos: [{ file: 'v.mp4', preset: 'promo-wide' }] });
  mergeAssets(dir, { pictures: [{ file: 'a.png', slot: 'two' }] });
  assert.deepEqual(onDisk(dir), {
    pictures: [{ file: 'b.png', slot: 'one' }, { file: 'a.png', slot: 'two' }],
    videos: [{ file: 'v.mp4', preset: 'promo-wide' }],
  });
  // no temporary file is left beside it
  assert.deepEqual(readdirSync(appPaths(dir).listing), ['assets.json']);
});

test('remove takes out what the predicate picks and says what it took', () => {
  const dir = tmpDir();
  mergeAssets(dir, { pictures: [{ file: 'a.png', slot: 'one' }], videos: [{ file: 'v.mp4', preset: 'promo-wide' }] });
  const taken = removeAssets(dir, (entry, kind) => kind === 'videos');
  assert.deepEqual(taken, [{ file: 'v.mp4', preset: 'promo-wide' }]);
  assert.deepEqual(onDisk(dir), { pictures: [{ file: 'a.png', slot: 'one' }], videos: [] });
});

test('a broken file is an error, not an empty list', () => {
  const dir = tmpDir();
  mkdirSync(appPaths(dir).listing, { recursive: true });
  for (const text of ['{', '{"pictures": []}']) {
    writeFileSync(path.join(appPaths(dir).listing, 'assets.json'), text);
    assert.throws(() => readAssets(dir), /assets\.json/);
  }
});
