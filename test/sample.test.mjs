import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { runDetect } from '../lib/adapter.mjs';
import { mismatch } from '../lib/devices.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { assertValid } from '../lib/schema.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SAMPLE = path.join(ROOT, 'bin', 'sl-sample.mjs');
const run = (...args) => spawnSync(process.execPath, args, { encoding: 'utf8' });
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

function make(kind) {
  const dir = path.join(tmpDir(), 'app');
  const result = run(SAMPLE, 'new', dir, '--profile', kind);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).dir, dir);
  return dir;
}

const registry = () => {
  const file = path.join(ROOT, 'projects.json');
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
};

test('a new sample copy is a complete app and is not registered', () => {
  const before = registry();
  for (const [kind, main, orientation] of [['phone', 'phone', 'portrait'], ['tablet', 'tablet', 'landscape']]) {
    const dir = make(kind);
    const profile = loadProfile(dir);
    assert.equal(profile.sample, true);
    assert.equal(profile.devices.mainTarget, main);
    assert.equal(profile.orientation, orientation);
    assert.deepEqual(profile.live, { push: false, browser: false });
    for (const command of [profile.adapter.detect, profile.adapter.shoot]) {
      const script = /'([^']+\.mjs)'/.exec(command)[1];
      assert.ok(path.isAbsolute(script) && existsSync(script), command);
    }
    for (const file of ['build-settings.json', 'design-notes.md', profile.iconPath, ...profile.audio.music]) {
      assert.ok(existsSync(path.join(dir, file)), file);
    }
    assert.deepEqual(readFileSync(path.join(dir, '.gitignore'), 'utf8').trim().split('\n'),
      ['store/runs/*/shoot/', 'store/runs/*/cuts/', 'store/library/*', '!store/library/library.json']);
  }
  assert.equal(registry(), before);
});

// the researcher and icon reviewer briefs are handed a genre and a one-line description from the profile
test('each sample profile has a genre and a one-line description', () => {
  for (const kind of ['phone', 'tablet']) {
    const { genre, description } = loadProfile(make(kind));
    assert.ok(genre?.length > 0);
    assert.match(description ?? '', /^[^\n]{10,120}$/);
  }
});

test('the tablet copy supports tablets only on Apple and both devices on Play', () => {
  const { devices } = loadProfile(make('tablet'));
  assert.deepEqual(devices.apple, ['tablet']);
  assert.deepEqual(devices.play, ['tablet', 'phone']);
});

test('detect reports what the build settings allow, matching the confirmed devices', () => {
  for (const kind of ['phone', 'tablet']) {
    const dir = make(kind);
    const found = runDetect(dir);
    assert.deepEqual(mismatch(loadProfile(dir), found), []);
    assert.deepEqual(found.bundle, { apple: true, play: false });
    assert.match(found.layoutSize, /^\d+x\d+$/);
    assert.ok(Array.isArray(found.notes));
  }
});

test('the template carries the planted faults', () => {
  const dir = make('phone');
  const profile = loadProfile(dir);
  assert.equal(readJson(path.join(dir, 'store', 'fixture-state.json')).playRecord, false);
  assert.equal(profile.links.privacy, 'https://example.invalid/privacy');
  assert.equal(profile.licences.filter((l) => l.note === '').length, 1);
  const notes = readFileSync(path.join(dir, 'design-notes.md'), 'utf8');
  assert.ok(profile.bannedWords.some((word) => notes.includes(word)));
  const list = readFileSync(path.join(ROOT, 'sample', 'template', 'PLANTED-FAULTS.md'), 'utf8');
  for (const needle of ['bundle.play', 'playRecord', 'example.invalid', 'note', profile.bannedWords[0]]) {
    assert.ok(list.includes(needle), needle);
  }
});

test('the scene list is big enough for screenshots, video and icons', () => {
  const scenes = assertValid('scenes', readJson(path.join(make('phone'), 'store', 'scenes.json')));
  const count = (kind, ui) => scenes.filter((s) => s.kinds.includes(kind) && s.interface.includes(ui)
    && !s.name.startsWith('icon-')).length;
  assert.ok(count('still', 'on') >= 10);
  assert.ok(count('frames', 'on') >= 6);
  const icons = scenes.filter((s) => s.name.startsWith('icon-'));
  assert.ok(icons.length >= 1 && icons.length <= 2);
  assert.ok(icons.every((s) => s.interface.includes('off') && s.kinds.includes('still')));
});

test('the sample icon is 1024x1024 with no transparency', async () => {
  const meta = await sharp(path.join(make('phone'), 'art', 'icon.png')).metadata();
  assert.deepEqual([meta.width, meta.height, meta.hasAlpha], [1024, 1024, false]);
});

test('new refuses a folder that already has files, and bad usage exits 2', () => {
  const dir = tmpDir();
  writeFileSync(path.join(dir, 'keep.txt'), 'mine');
  const full = run(SAMPLE, 'new', dir, '--profile', 'phone');
  assert.equal(full.status, 1);
  assert.match(full.stderr, /^sl-sample: /);
  assert.equal(existsSync(path.join(dir, 'store')), false);
  assert.equal(run(SAMPLE, 'new', path.join(dir, 'x'), '--profile', 'watch').status, 2);
  assert.equal(run(SAMPLE, 'new').status, 2);
});

function shootDirect(dir, scenes) {
  const list = path.join(tmpDir(), 'shotlist.json');
  const out = path.join(tmpDir(), 'out');
  mkdirSync(out, { recursive: true });
  writeFileSync(list, JSON.stringify({ run: '2027-01-01-a', mainTarget: 'phone', scenes }));
  const result = spawnSync(process.execPath,
    [path.join(ROOT, 'sample', 'app', 'shoot.mjs'), '--shotlist', list, '--out', out],
    { cwd: dir, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return { out, shoot: assertValid('shoot', readJson(path.join(out, 'shoot.json'))) };
}

const SIZE = '400x600';
const shot = (id, scene, extra = {}) => (
  { id, scene, use: 'screenshot', interface: 'on', order: 0, sizes: [{ size: SIZE, slot: 'test' }], ...extra });

test('the stand-in game draws the interface only when it is on, and its frames move', async () => {
  const dir = make('phone');
  const { out } = shootDirect(dir, [
    shot('on', 'first-bed'),
    shot('off', 'first-bed', { interface: 'off' }),
    shot('clip', 'first-bed', { use: 'video', seconds: 0.2 }),
  ]);
  const pixels = (file) => sharp(path.join(out, file)).raw().toBuffer();
  const on = await pixels(`stills/on@${SIZE}.png`);
  const off = await pixels(`stills/off@${SIZE}.png`);
  // the bottom row of the picture is the interface bar
  const bottom = (data) => data.subarray(data.length - 400 * 3);
  assert.ok(!bottom(on).equals(bottom(off)));
  const first = await pixels(`frames/clip@${SIZE}/00001.png`);
  const last = await pixels(`frames/clip@${SIZE}/00006.png`);
  assert.ok(!first.equals(last));
});

test('the stand-in game reports a scene it does not have and carries on', () => {
  const { shoot } = shootDirect(make('phone'), [shot('a', 'no-such-scene'), shot('b', 'first-bed')]);
  assert.deepEqual(shoot.made.map((m) => m.id), ['b']);
  assert.equal(shoot.failed[0].id, 'a');
  assert.match(shoot.failed[0].reason, /no-such-scene/);
});
