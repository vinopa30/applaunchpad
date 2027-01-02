import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { runShoot } from '../lib/adapter.mjs';
import { runPaths } from '../lib/paths.mjs';
import { createRun } from '../lib/run-record.mjs';
import { validate } from '../lib/schema.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHOOT = path.join(ROOT, 'adapters', 'expo', 'shoot.mjs');
const TOOLS = path.join(ROOT, 'test', 'fixtures', 'expo', 'tools.mjs');
const SAMPLE = path.join(ROOT, 'adapters', 'expo', 'sample', 'store');

const entry = (id, use, size, slot, more = {}) => ({
  id, scene: 'orbit', use, interface: 'on', order: 0, sizes: [{ size, slot }], ...more,
});
const PHONE_SHOT = entry('shot', 'screenshot', '320x640', 'apple-shot-iphone-large');
const CLIP = entry('clip', 'video', '300x400', 'preview-phone', { seconds: 0.1 });
const PLAY_SHOT = entry('play', 'screenshot', '360x640', 'play-shot-phone');
const IOS = { app: 'build/X.app' };
const ANDROID = { apk: 'build/x.apk', avd: 'Test_Phone' };

// An app folder with a run, and the stand-ins for the vendors' tools.
function setup(scenes, expo) {
  const dir = tmpDir();
  const standIn = tmpDir();
  const tools = Object.fromEntries(['xcrun', 'adb', 'emulator'].map((name) => {
    const file = path.join(standIn, name);
    writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${TOOLS}' ${name} "$@"\n`, { mode: 0o755 });
    return [`STORESHOOT_${name.toUpperCase()}`, file];
  }));
  const profile = JSON.parse(readFileSync(path.join(SAMPLE, 'profile.json'), 'utf8'));
  profile.adapter = { name: 'expo', detect: 'true', shoot: `node '${SHOOT}'`, expo: { scheme: 'fixture', ...expo } };
  mkdirSync(path.join(dir, 'store'), { recursive: true });
  mkdirSync(path.join(dir, 'build', 'X.app'), { recursive: true });
  writeFileSync(path.join(dir, 'build', 'x.apk'), '');
  writeFileSync(path.join(dir, 'store', 'profile.json'), JSON.stringify(profile));
  const run = createRun(dir, { app: 'Sample Expo App' });
  const { shotlist, shootDir } = runPaths(dir, run.id);
  writeFileSync(shotlist, JSON.stringify({ run: run.id, mainTarget: 'phone', scenes }));
  const env = { ...tools, STAND_IN: standIn, STORESHOOT_HELLO_MS: '6000', STORESHOOT_STEP_MS: '3000' };
  const calls = () => readFileSync(path.join(standIn, 'calls.txt'), 'utf8').trim().split('\n');
  return { dir, run: run.id, shotlist, shootDir, env, calls };
}

async function shoot(at, fault = '') {
  const before = { ...process.env };
  Object.assign(process.env, at.env, { STAND_IN_FAULT: fault });
  try {
    return await runShoot(at.dir, at.run);
  } finally {
    for (const key of [...Object.keys(at.env), 'STAND_IN_FAULT']) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
}

const count = (calls, words) => calls.filter((c) => c.includes(words)).length;

test('stills and frames from a simulator pass the contract\'s own check, and the simulators made are deleted', async () => {
  const at = setup([PHONE_SHOT, CLIP], { ios: IOS });
  const { made, failed, error } = await shoot(at);
  assert.equal(error, null);
  assert.deepEqual(failed, []);
  assert.deepEqual(made.map((m) => m.path), ['stills/shot@320x640.png', 'frames/clip@300x400']);
  assert.equal(made[1].frames, 3);
  assert.ok(validate('shoot', JSON.parse(readFileSync(path.join(at.shootDir, 'shoot.json'), 'utf8'))).ok);

  // each frame is one step of the clock further on: the square moves 1 pixel in 1/30 s
  const left = await Promise.all(['00001', '00002', '00003'].map(async (n) => {
    const { data } = await sharp(path.join(at.shootDir, 'frames/clip@300x400', `${n}.png`)).raw().toBuffer({ resolveWithObject: true });
    return Array.from({ length: 300 }, (_, x) => data[(25 * 300 + x) * 3]).findIndex((red) => red === 255);
  }));
  assert.deepEqual(left, [10, 11, 12]);

  const calls = at.calls();
  assert.equal(count(calls, 'simctl create'), 2); // one phone, one tablet for the box
  assert.equal(count(calls, 'simctl delete MADE-HERE'), 2);
  assert.equal(count(calls, 'simctl status_bar MADE-HERE override --time 9:41'), 2);
  // on the iPad only: no window handle in the corner
  assert.equal(count(calls, 'com.apple.springboard SBMedusaMultitaskingEnabled -bool false'), 1);
  assert.ok(calls.every((c) => !/simctl (shutdown|delete) (all|booted)/.test(c)));
  assert.ok(calls.indexOf('xcrun simctl shutdown MADE-HERE') < calls.findLastIndex((c) => c.includes('simctl create')));
});

test('a screen that lags behind the app is waited for, and never gives an old frame', async () => {
  const at = setup([CLIP], { ios: IOS });
  const { failed } = await shoot(at, 'lag');
  assert.deepEqual(failed, []);
  const frames = ['00001', '00002', '00003'].map((n) => readFileSync(path.join(at.shootDir, 'frames/clip@300x400', `${n}.png`), 'latin1'));
  assert.equal(new Set(frames).size, 3);
});

test('an app on its side is turned, not scaled', async () => {
  const at = setup([entry('shot', 'screenshot', '640x320', 'apple-shot-iphone-large')], { ios: IOS });
  const profile = JSON.parse(readFileSync(path.join(at.dir, 'store/profile.json'), 'utf8'));
  writeFileSync(path.join(at.dir, 'store/profile.json'), JSON.stringify({ ...profile, orientation: 'landscape' }));
  const { failed } = await shoot(at, 'sideways');
  assert.deepEqual(failed, []);
  const { data, info } = await sharp(path.join(at.shootDir, 'stills/shot@640x320.png')).raw().toBuffer({ resolveWithObject: true });
  // the square is where the app drew it: near the top left
  assert.equal(data[(25 * info.width + 15) * info.channels], 255);
});

test('a scene that is missing, or that ends the app, costs its own pictures only', async () => {
  const shot = (id, scene) => entry(id, 'screenshot', '320x640', 'apple-shot-iphone-large', { scene });
  const at = setup([shot('a', 'missing'), shot('b', 'crash'), shot('c', 'orbit')], { ios: IOS });
  const { made, failed, error } = await shoot(at);
  assert.equal(error, null);
  assert.deepEqual(made.map((m) => m.id), ['c']);
  assert.match(failed[0].reason, /no scene "missing"/);
  assert.match(failed[1].reason, /did not show "crash"/);
  // opened again after the crash, not after the missing scene
  assert.equal(count(at.calls(), 'openurl'), 2);
});

test('a scene that does not fill its box is a failure', async () => {
  const at = setup([CLIP], { ios: IOS });
  const { made, failed } = await shoot(at, 'short');
  assert.deepEqual(made, []);
  assert.match(failed[0].reason, /does not reach its bottom edge/);
  assert.equal(existsSync(path.join(at.shootDir, 'frames/clip@300x400')), false);
});

test('a question of the system over the app, an app that never answers and a simulator that will not start are said', async () => {
  for (const [fault, words] of [['dialog', /not in front/], ['deaf', /did not answer.*EXPO_PUBLIC_STORESHOOT/], ['boot', /Unable to boot/]]) {
    const at = setup([PHONE_SHOT], { ios: IOS });
    at.env.STORESHOOT_HELLO_MS = '1500';
    at.env.STORESHOOT_STEP_MS = '1500';
    const { made, failed } = await shoot(at, fault);
    assert.deepEqual(made, [], fault);
    assert.match(failed[0].reason, words);
    assert.equal(count(at.calls(), 'simctl delete MADE-HERE'), 1, fault);
  }
});

test('an emulator that was running gets its screen back and is left running', async () => {
  const at = setup([PLAY_SHOT, entry('clean', 'master', '300x300', 'master-1x1', { seconds: 0.1, interface: 'off' })], { android: ANDROID });
  const { failed } = await shoot(at);
  assert.deepEqual(failed, []);
  const calls = at.calls();
  assert.equal(count(calls, 'wm size 360x640'), 1);
  const from = calls.findLastIndex((c) => c.includes('screencap'));
  const after = calls.slice(from + 1).join('\n');
  // as it was before: an override of its own for the size, none for the density
  assert.match(after, /demo -e command exit[\s\S]*wm size 900x1600[\s\S]*wm density reset/);
  assert.match(after, /settings delete global sysui_demo_allowed[\s\S]*settings put global stay_on_while_plugged_in '3'/);
  assert.equal(count(calls, 'emu kill'), 0);
  assert.equal(count(calls, 'emulator -avd'), 0);
  assert.ok(calls.every((c) => !c.includes('R3CT-real')));
});

test('an emulator started here is put right and then stopped', async () => {
  const at = setup([PLAY_SHOT], { android: ANDROID });
  const { failed } = await shoot(at, 'cold');
  assert.deepEqual(failed, []);
  const calls = at.calls();
  assert.equal(count(calls, 'emulator -avd Test_Phone -port 5554 -no-window'), 1);
  assert.ok(calls.findIndex((c) => c.endsWith('emu kill')) > calls.findLastIndex((c) => c.includes('wm density reset')));
});

test('a real device is refused before anything on it is changed', async () => {
  const at = setup([PLAY_SHOT], { android: { ...ANDROID, serial: 'R3CT-real' } });
  const { failed } = await shoot(at);
  assert.match(failed[0].reason, /not an emulator/);
  assert.equal(count(at.calls(), 'wm '), 0);
});

test('the screen is put back also when the shoot is stopped half way', async () => {
  const at = setup([{ ...PLAY_SHOT }, entry('long', 'master', '300x300', 'master-1x1', { seconds: 60, interface: 'off' })], { android: ANDROID });
  const child = spawn(process.execPath, [SHOOT, '--shotlist', at.shotlist, '--out', at.shootDir], {
    cwd: at.dir, env: { ...process.env, ...at.env }, stdio: 'ignore',
  });
  const folder = path.join(at.shootDir, 'frames/long@300x300');
  const until = Date.now() + 30000;
  while (!(existsSync(folder) && readdirSync(folder).length > 1)) {
    assert.ok(Date.now() < until, 'the frames began');
    await new Promise((done) => { setTimeout(done, 50); });
  }
  child.kill('SIGTERM');
  assert.equal(await new Promise((done) => { child.on('exit', done); }), 1);
  assert.match(at.calls().slice(-7).join('\n'), /wm size 900x1600[\s\S]*wm density reset/);
});

test('the build command gets the flag; one that fails, or a build that is not there, stops the shoot', async () => {
  const good = setup([PHONE_SHOT], { ios: { ...IOS, build: 'echo "flag $EXPO_PUBLIC_STORESHOOT"' } });
  assert.equal((await shoot(good)).error, null);
  assert.equal(readFileSync(path.join(good.shootDir, 'logs/build-ios.log'), 'utf8'), 'flag 1\n');
  const bad = setup([PHONE_SHOT], { ios: { ...IOS, build: 'echo "error: no such module"; exit 65' } });
  assert.match((await shoot(bad)).error, /build command failed \(65\): error: no such module/);
  assert.equal(count(bad.calls(), 'simctl create'), 0);
  const none = setup([PHONE_SHOT], { ios: { app: 'build/None.app' } });
  assert.match((await shoot(none)).error, /no ios build at .*None\.app/);
});
