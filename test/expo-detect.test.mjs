import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDetect } from '../lib/adapter.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DETECT = path.join(ROOT, 'adapters', 'expo', 'detect.mjs');
const COMMAND = `node '${DETECT}'`;
const fixture = (name) => path.join(ROOT, 'test', 'fixtures', 'expo', name);
const noted = (found, words) => assert.ok(found.notes.some((n) => words.test(n)), `${words} in ${found.notes.join(' | ')}`);
const refusal = (cwd) => {
  const { status, stderr } = spawnSync(process.execPath, [DETECT], { cwd, encoding: 'utf8' });
  assert.equal(status, 1);
  return stderr;
};

function copied(name) {
  const dir = path.join(tmpDir(), 'app');
  cpSync(fixture(name), dir, { recursive: true });
  return dir;
}

// Stands in for the project's installed Expo: prints what it is given.
function installExpo(dir, script) {
  const bin = path.join(dir, 'node_modules', 'expo', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'cli'), script);
}

test('a phone-only app', () => {
  const found = runDetect(fixture('phone-only'), COMMAND);
  assert.deepEqual(found.apple, ['phone']);
  assert.deepEqual(found.play, ['phone', 'tablet']);
  assert.equal(found.orientation, 'portrait');
  assert.deepEqual(found.bundle, { apple: true, play: true });
  assert.equal(found.version, '2.1.0');
  assert.deepEqual(found.builds, { apple: '14', play: 14 });
  noted(found, /cannot limit the devices/);
});

test('a phone-and-tablet app that turns both ways, with an APK as its store build', () => {
  const found = runDetect(fixture('phone-and-tablet'), COMMAND);
  assert.deepEqual(found.apple, ['phone', 'tablet']);
  assert.equal(found.orientation, 'portrait');
  noted(found, /not locked/);
  assert.equal(found.bundle.play, false);
  noted(found, /makes an APK/);
  assert.deepEqual(found.builds, { apple: null, play: null });
});

test('a tablet-only app for one store', () => {
  const found = runDetect(fixture('tablet-only'), COMMAND);
  assert.deepEqual(found.apple, ['tablet']);
  assert.deepEqual(found.play, []);
  assert.equal(found.orientation, 'landscape');
  assert.deepEqual(found.bundle, { apple: true, play: false });
  assert.deepEqual(found.notes, []);
});

test('with Expo installed its own answer is used, also when the config file talks', () => {
  const dir = copied('phone-only');
  writeFileSync(path.join(dir, 'app.config.js'), 'module.exports = {};');
  const config = { orientation: 'landscape', ios: { supportsTablet: true, bundleIdentifier: 'com.example.x' } };
  installExpo(dir, `if (process.argv.slice(2).join(' ') !== 'config --json') process.exit(9);
console.log('loading {things}');\nconsole.log(${JSON.stringify(JSON.stringify(config))});`);
  const found = runDetect(dir, COMMAND);
  assert.deepEqual(found.apple, ['phone', 'tablet']);
  assert.equal(found.orientation, 'landscape');
});

test('a config file that fails is an error, not a guess from app.json', () => {
  const dir = copied('phone-only');
  installExpo(dir, 'console.error("TypeError: no such setting"); process.exit(1);');
  assert.match(refusal(dir), /expo detect: .*TypeError: no such setting/);
});

test('a config file that cannot be run here is said, or refused when it is all there is', () => {
  const dir = copied('phone-only');
  writeFileSync(path.join(dir, 'app.config.ts'), 'export default {};');
  noted(runDetect(dir, COMMAND), /app\.config\.ts was not run/);
  const bare = tmpDir();
  writeFileSync(path.join(bare, 'app.config.ts'), 'export default {};');
  assert.match(refusal(bare), /packages installed/);
});

test('a shoot flag kept in a file is pointed out', () => {
  const dir = copied('phone-only');
  writeFileSync(path.join(dir, '.env.production'), 'EXPO_PUBLIC_STORESHOOT=1\n');
  noted(runDetect(dir, COMMAND), /\.env\.production switches EXPO_PUBLIC_STORESHOOT on/);
  const other = copied('phone-only');
  writeFileSync(path.join(other, 'eas.json'), '{"build":{"production":{"env":{"EXPO_PUBLIC_STORESHOOT":"1"}}}}');
  noted(runDetect(other, COMMAND), /eas\.json switches/);
});

test('a folder that is no Expo app, and a broken app.json, are errors', () => {
  assert.match(refusal(tmpDir()), /not an Expo app/);
  const dir = tmpDir();
  writeFileSync(path.join(dir, 'app.json'), '{');
  assert.match(refusal(dir), /app\.json is not valid JSON/);
});
