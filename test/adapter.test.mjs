import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runShoot } from '../lib/adapter.mjs';
import { runPaths } from '../lib/paths.mjs';
import { loadProfile, saveProfile } from '../lib/profile.mjs';
import { createRun } from '../lib/run-record.mjs';
import { assertValid } from '../lib/schema.mjs';
import { slotsFor } from '../lib/specs.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GAME = path.join(ROOT, 'sample', 'app', 'shoot.mjs');
const SHOOT = path.join(ROOT, 'bin', 'sl-shoot.mjs');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

const sizes = (store, device) => slotsFor(store, device, 'portrait').map(({ size, id }) => ({ size, slot: id }));
const PHONE = sizes('play', 'phone');            // one size
const TABLETS = sizes('play', 'tablet');         // two slots that share one size
const W = PHONE[0].size;
const T = TABLETS[0].size;

const SCENES = [
  { id: 'one', scene: 'first-bed', use: 'screenshot', interface: 'on', order: 1, sizes: [...PHONE, ...TABLETS] },
  { id: 'two', scene: 'first-bed', settings: { day: 2 }, use: 'screenshot', interface: 'on', order: 2, sizes: PHONE },
  { id: 'art', scene: 'icon-sprout', use: 'icon', interface: 'off', order: 3, sizes: [{ size: '1024x1024', slot: 'icon' }] },
  { id: 'clip', scene: 'watering', use: 'video', interface: 'on', order: 4, seconds: 0.2, sizes: PHONE },
];

// A sample app with one run and a hand-written shot list.
function setup(scenes = SCENES) {
  const dir = path.join(tmpDir(), 'app');
  execFileSync(process.execPath, [path.join(ROOT, 'bin', 'sl-sample.mjs'), 'new', dir, '--profile', 'phone']);
  const { id } = createRun(dir, { app: 'Sample App' });
  writeFileSync(runPaths(dir, id).shotlist, JSON.stringify({ run: id, mainTarget: 'phone', scenes }));
  return { dir, id, out: runPaths(dir, id).shootDir };
}

// Swaps in an adapter that runs the stand-in game and then does `fault` to what it made.
function breakAdapter(dir, fault, exit = 0) {
  const wrapper = path.join(tmpDir(), 'faulty.mjs');
  writeFileSync(wrapper, `
import { spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from ${JSON.stringify(import.meta.resolve('sharp'))};
const args = process.argv.slice(2);
const out = args[args.indexOf('--out') + 1];
const at = (file) => path.join(out, file);
spawnSync(process.execPath, [${JSON.stringify(GAME)}, ...args], { stdio: 'inherit' });
${fault}
process.exit(${exit});
`);
  const profile = loadProfile(dir);
  profile.adapter.shoot = `node '${wrapper}'`;
  saveProfile(dir, profile);
}

const keys = (list) => list.map((e) => `${e.id}@${e.size}`).sort();

test('a full sample shoot passes the check', async () => {
  const { dir, id, out } = setup();
  const result = await runShoot(dir, id);
  assert.equal(result.error, null);
  assert.deepEqual(result.failed, []);
  // two slots with the same size are one file
  assert.deepEqual(keys(result.made), [`art@1024x1024`, `clip@${W}`, `one@${T}`, `one@${W}`, `two@${W}`].sort());
  const clip = result.made.find((m) => m.id === 'clip');
  assert.deepEqual([clip.kind, clip.frames, clip.path], ['frames', 6, `frames/clip@${W}`]);
  assert.ok(existsSync(path.join(out, clip.path, '00006.png')));
  assert.ok(existsSync(path.join(out, `stills/two@${W}.png`)));
  const written = assertValid('shoot', readJson(path.join(out, 'shoot.json')));
  assert.deepEqual([written.adapter, written.made, written.failed], ['sample', result.made, result.failed]);
});

test('a missing still is failed, not a crash, whatever the adapter claims', async () => {
  const { dir, id, out } = setup();
  breakAdapter(dir, `rmSync(at('stills/two@${W}.png'));`);
  const result = await runShoot(dir, id);
  assert.deepEqual(keys(result.failed), [`two@${W}`]);
  assert.match(result.failed[0].reason, /no file/);
  assert.equal(result.made.length, 4);
  assert.deepEqual(readJson(path.join(out, 'shoot.json')).failed, result.failed);
});

test('a still two pixels too narrow is failed with both sizes named', async () => {
  const { dir, id } = setup();
  const [w, h] = W.split('x').map(Number);
  breakAdapter(dir, `
const file = at('stills/one@${W}.png');
writeFileSync(file, await sharp(file).extract({ left: 0, top: 0, width: ${w - 2}, height: ${h} }).png().toBuffer());`);
  const result = await runShoot(dir, id);
  assert.deepEqual(keys(result.failed), [`one@${W}`]);
  assert.ok(result.failed[0].reason.includes(`${w - 2}x${h}`) && result.failed[0].reason.includes(W));
});

test('transparency and a cut-off file are failed', async () => {
  const { dir, id } = setup();
  breakAdapter(dir, `
const file = at('stills/one@${W}.png');
writeFileSync(file, await sharp(file).ensureAlpha().png().toBuffer());
truncateSync(at('stills/two@${W}.png'), 200);`);
  const result = await runShoot(dir, id);
  assert.deepEqual(keys(result.failed), [`one@${W}`, `two@${W}`]);
  assert.match(result.failed.find((f) => f.id === 'one').reason, /transparency/);
  assert.match(result.failed.find((f) => f.id === 'two').reason, /cut off/);
});

test('a frame run one frame short is failed', async () => {
  const { dir, id } = setup();
  breakAdapter(dir, `rmSync(at('frames/clip@${W}/00006.png'));`);
  const result = await runShoot(dir, id);
  assert.deepEqual(keys(result.failed), [`clip@${W}`]);
  assert.match(result.failed[0].reason, /5 frames.*6/);
});

test('a frame run with an extra frame, a gap or a wrong-sized frame is failed', async () => {
  for (const [fault, says] of [
    [`copyFileSync(at('frames/clip@${W}/00006.png'), at('frames/clip@${W}/00007.png'));`, /7 frames.*6/],
    [`copyFileSync(at('frames/clip@${W}/00003.png'), at('frames/clip@${W}/00009.png'));
      rmSync(at('frames/clip@${W}/00003.png'));`, /00003\.png/],
    [`copyFileSync(at('stills/art@1024x1024.png'), at('frames/clip@${W}/00004.png'));`, /00004\.png.*1024x1024/],
  ]) {
    const { dir, id } = setup([SCENES[2], SCENES[3]]);
    breakAdapter(dir, fault);
    const result = await runShoot(dir, id);
    assert.deepEqual(keys(result.failed), [`clip@${W}`], fault);
    assert.match(result.failed[0].reason, says);
  }
});

test('an adapter that exits non-zero gives a readable error and a partial result', async () => {
  const { dir, id } = setup();
  breakAdapter(dir, `rmSync(at('stills/two@${W}.png')); console.error('the game crashed on scene two');`, 3);
  const result = await runShoot(dir, id);
  assert.match(result.error, /exit(ed with)? 3.*the game crashed on scene two/);
  assert.ok(!result.error.includes('\n'));
  assert.equal(result.made.length, 4);
  assert.deepEqual(keys(result.failed), [`two@${W}`]);
});

test('files left over from an earlier shoot do not count', async () => {
  const { dir, id } = setup();
  await runShoot(dir, id);
  const profile = loadProfile(dir);
  profile.adapter.shoot = 'false';
  saveProfile(dir, profile);
  const result = await runShoot(dir, id);
  assert.deepEqual(result.made, []);
  assert.equal(result.failed.length, 5);
  assert.match(result.error, /1/);
});

test('a shot list that cannot be checked is refused before the adapter runs', async () => {
  for (const [entry, says] of [
    [{ ...SCENES[3], seconds: undefined }, /clip.*seconds/],
    [{ ...SCENES[0], sizes: [] }, /one.*sizes/],
    [{ ...SCENES[0], id: '../one' }, /id/],
  ]) {
    const { dir, id, out } = setup([entry]);
    await assert.rejects(runShoot(dir, id), says);
    assert.equal(existsSync(path.join(out, 'shoot.json')), false);
  }
  const { dir, id } = setup([SCENES[0], SCENES[0]]);
  await assert.rejects(runShoot(dir, id), /twice/);
});

test('sl-shoot shoots the latest run and prints JSON', () => {
  const { dir, id } = setup([SCENES[1]]);
  const result = spawnSync(process.execPath, [SHOOT, '--dir', dir], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.deepEqual([out.run, out.made.length, out.failed.length], [id, 1, 0]);
});

test('sl-shoot refuses a PC adapter until the run record has the PC ok', () => {
  const { dir, id } = setup([SCENES[1]]);
  const profile = loadProfile(dir);
  profile.adapter.pc = { lock: '/tmp/sample.lock', sync: 'true', build: 'true', outDir: 'out' };
  saveProfile(dir, profile);
  const shoot = () => spawnSync(process.execPath, [SHOOT, '--dir', dir, '--run', id], { encoding: 'utf8' });
  const refused = shoot();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^sl-shoot: .*PC/);
  assert.equal(existsSync(runPaths(dir, id).shootDir), false);
  // the message names the command that records the ok, and that command is enough
  assert.ok(refused.stderr.includes(`sl-run pc-ok ${id} --dir '${path.resolve(dir)}'`), refused.stderr);

  const said = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/sl-run.mjs', import.meta.url)),
    'pc-ok', id, '--dir', dir], { encoding: 'utf8' });
  assert.equal(said.status, 0, said.stderr);
  assert.equal(JSON.parse(said.stdout).answers.pcOk, true);
  assert.equal(shoot().status, 0);
});

test('sl-shoot exits 1 when the adapter fails and 2 on bad usage', () => {
  const { dir } = setup([SCENES[1]]);
  breakAdapter(dir, '', 4);
  const failed = spawnSync(process.execPath, [SHOOT, '--dir', dir], { encoding: 'utf8' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^sl-shoot: .*4/);
  assert.equal(JSON.parse(failed.stdout).made.length, 1);
  assert.equal(spawnSync(process.execPath, [SHOOT, 'extra']).status, 2);
  assert.equal(spawnSync(process.execPath, [SHOOT, '--nope']).status, 2);
});

test('a blank still and a frame run that opens on a blank frame are failed', async () => {
  const { dir, id } = setup();
  breakAdapter(dir, `
const blank = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#000000' } }).png();
await blank(${W.split('x')[0]}, ${W.split('x')[1]}).toFile(at('stills/two@${W}.png'));
await blank(${W.split('x')[0]}, ${W.split('x')[1]}).toFile(at('frames/clip@${W}/00001.png'));
`);
  const { made, failed } = await runShoot(dir, id);
  const reasons = Object.fromEntries(failed.map((f) => [f.id, f.reason]));
  assert.deepEqual(Object.keys(reasons).sort(), ['clip', 'two']);
  assert.match(reasons.two, /one flat colour/);
  assert.match(reasons.clip, /00001\.png is one flat colour/);
  assert.ok(made.some((m) => m.id === 'one'));
});
