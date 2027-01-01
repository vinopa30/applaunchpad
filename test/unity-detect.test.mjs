import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDetect } from '../lib/adapter.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DETECT = path.join(ROOT, 'adapters', 'unity', 'detect.mjs');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'unity');
const COMMAND = `node '${DETECT}'`;
const fixture = (name) => path.join(FIXTURES, name);
const noted = (found, words) => assert.ok(found.notes.some((n) => words.test(n)), `${words} in ${found.notes.join(' | ')}`);

// A copy of a fixture that a test may change.
function copied(name) {
  const dir = path.join(tmpDir(), 'game');
  cpSync(fixture(name), dir, { recursive: true });
  return dir;
}
const settingsOf = (dir) => path.join(dir, 'ProjectSettings', 'ProjectSettings.asset');
function change(dir, from, to) {
  const before = readFileSync(settingsOf(dir), 'utf8');
  const after = before.replace(from, to);
  assert.notEqual(after, before, `nothing to change: ${from}`);
  writeFileSync(settingsOf(dir), after);
}

test('a tablet-only landscape project', () => {
  const found = runDetect(fixture('tablet-landscape'), COMMAND);
  assert.deepEqual(found.apple, ['tablet']);
  assert.deepEqual(found.play, ['tablet']);
  assert.equal(found.orientation, 'landscape');
  assert.equal(found.layoutSize, '1280x800');
  assert.deepEqual(found.bundle, { apple: true, play: true });
  noted(found, /manifest/i);
});

test('a phone-and-tablet project', () => {
  const found = runDetect(fixture('phone-and-tablet'), COMMAND);
  assert.deepEqual(found.apple, ['phone', 'tablet']);
  assert.deepEqual(found.play, ['phone', 'tablet']);
  assert.equal(found.orientation, 'portrait');
  assert.equal(found.layoutSize, '390x844');
  assert.deepEqual(found.bundle, { apple: true, play: false });
  noted(found, /Android.*nothing.*limits/i);
  noted(found, /app bundle/i);
});

test('the sample project matches its own profile', () => {
  const found = runDetect(path.join(ROOT, 'adapters', 'unity', 'sample'), COMMAND);
  const profile = JSON.parse(readFileSync(path.join(ROOT, 'adapters', 'unity', 'sample', 'store', 'profile.json'), 'utf8'));
  assert.deepEqual([...found.apple].sort(), [...profile.devices.apple].sort());
  assert.deepEqual([...found.play].sort(), [...profile.devices.play].sort());
  assert.equal(found.orientation, profile.orientation);
  assert.equal(found.layoutSize, '1280x800');
});

test('the project can be somewhere else than the app folder', () => {
  const found = runDetect(tmpDir(), `${COMMAND} --project '${fixture('tablet-landscape')}'`);
  assert.deepEqual(found.apple, ['tablet']);
});

test('iPhone only, and a fixed orientation, are read', () => {
  const dir = copied('phone-and-tablet');
  change(dir, /targetDevice: \d/, 'targetDevice: 0');
  change(dir, /defaultScreenOrientation: \d/, 'defaultScreenOrientation: 3');
  const found = runDetect(dir, COMMAND);
  assert.deepEqual(found.apple, ['phone']);
  assert.equal(found.orientation, 'landscape');
});

test('both orientations allowed is said, not guessed silently', () => {
  const dir = copied('tablet-landscape');
  change(dir, /allowedAutorotateToPortrait: 0/, 'allowedAutorotateToPortrait: 1');
  noted(runDetect(dir, COMMAND), /both/i);
});

test('no reference size anywhere gives null and a note', () => {
  const dir = copied('tablet-landscape');
  rmSync(path.join(dir, 'Assets', 'Panel.asset'));
  const found = runDetect(dir, COMMAND);
  assert.equal(found.layoutSize, null);
  noted(found, /reference size/i);
});

test('a reference size set in code is found, and a tie between sizes is not decided', () => {
  const dir = copied('tablet-landscape');
  rmSync(path.join(dir, 'Assets', 'Panel.asset'));
  writeFileSync(path.join(dir, 'Assets', 'Hud.cs'), 'scaler.referenceResolution = new Vector2(1366f, 1024f);');
  assert.equal(runDetect(dir, COMMAND).layoutSize, '1366x1024');
  writeFileSync(path.join(dir, 'Assets', 'Menu.cs'), 'scaler.referenceResolution = new Vector2(800, 600);');
  const found = runDetect(dir, COMMAND);
  assert.equal(found.layoutSize, null);
  noted(found, /1366x1024.*800x600|800x600.*1366x1024/);
});

test('no iOS identifier means no iOS build is set up', () => {
  const dir = copied('phone-and-tablet');
  change(dir, /\n {4}iPhone: com\.example\.[a-z]+/, '');
  const found = runDetect(dir, COMMAND);
  assert.equal(found.bundle.apple, false);
});

test('a folder that is no Unity project, and settings that cannot be read, are errors', () => {
  const run = (cwd) => spawnSync(process.execPath, [DETECT], { cwd, encoding: 'utf8' });
  const none = run(tmpDir());
  assert.equal(none.status, 1);
  assert.match(none.stderr, /unity detect: .*ProjectSettings\.asset/);
  const dir = tmpDir();
  mkdirSync(path.join(dir, 'ProjectSettings'));
  writeFileSync(settingsOf(dir), Buffer.from([0, 1, 2, 3]));
  const binary = run(dir);
  assert.equal(binary.status, 1);
  assert.match(binary.stderr, /text/i);
});
