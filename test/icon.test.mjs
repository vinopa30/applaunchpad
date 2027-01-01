import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { readAssets } from '../lib/assets.mjs';
import { applyChoice, checkCurrentIcon, makeOptions } from '../lib/icon.mjs';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { createRun, writeJsonAtomic } from '../lib/run-record.mjs';
import { entry } from '../lib/specs.mjs';
import { checkImage } from '../lib/validate-image.mjs';
import { itemFingerprint } from '../review/server.mjs';
import { makePng, tmpDir } from './helpers.mjs';

const CLI = fileURLToPath(new URL('../bin/sl-icon.mjs', import.meta.url));
const PROFILE = JSON.parse(readFileSync(new URL('../sample/template/store/profile.phone.json', import.meta.url), 'utf8'));
const NOTE = 'the icon changed: a new build is needed';
const COLOURS = { one: '#c02020', two: '#20c020', three: '#2020c0', four: '#c0c020' };

const ICON = { w: 1024, h: 1024 };

async function app({ icon = ICON } = {}) {
  const dir = tmpDir();
  writeJsonAtomic(appPaths(dir).profile, PROFILE);
  const iconFile = path.join(dir, PROFILE.iconPath);
  await makePng(iconFile, { bg: '#606060', ...icon });
  return { dir, iconFile };
}

// A run whose shot list asks for `ids` as icon scenes and whose shoot made the ones in `made`.
async function run({ ids = ['one', 'two', 'three'], made = ids, stores, ...rest } = {}) {
  const { dir, iconFile } = await app(rest);
  const { id } = createRun(dir, { app: 'Sample App', answers: { stores } });
  const paths = runPaths(dir, id);
  const scenes = ids.map((name, order) => ({
    id: name, scene: 'hero', use: 'icon', interface: 'off', order, sizes: [{ size: '1024x1024', slot: 'icon' }],
  }));
  // listed backwards, so that the order field is what decides
  writeJsonAtomic(paths.shotlist, { run: id, mainTarget: 'phone', scenes: scenes.reverse() });
  for (const name of ids) {
    // a file that exists but that the shoot did not pass must not be used
    await makePng(path.join(paths.shootDir, 'stills', `${name}@1024x1024.png`), { w: 1024, h: 1024, bg: COLOURS[name] });
  }
  writeJsonAtomic(paths.shoot, {
    adapter: 'sample', fps: 30, failed: [],
    made: made.map((name) => ({
      id: name, scene: 'hero', size: '1024x1024', kind: 'still', path: `stills/${name}@1024x1024.png`,
    })),
  });
  return { dir, iconFile, id, paths };
}

function decide(paths, id, { choice, state = 'ok' }) {
  writeJsonAtomic(paths.decisions, {
    run: id,
    items: state === null ? {} : { icon: { state, at: new Date().toISOString() } },
    ...(choice === undefined ? {} : { iconChoice: choice }),
    approvedAt: null,
  });
}

const notes = (paths) => (existsSync(paths.notes) ? readFileSync(paths.notes, 'utf8') : '');
const playFile = (dir) => path.join(appPaths(dir).listing, 'play', 'en-US', 'images', 'icon.png');
const PLAY_ASSET = { file: 'play/en-US/images/icon.png', slot: 'play-icon' };
const colourOf = async (file) => {
  const data = await sharp(file).raw().toBuffer();
  return `#${data.subarray(0, 3).toString('hex')}`;
};

test('a good current icon passes', async () => {
  const { dir, iconFile } = await app();
  assert.deepEqual(checkShape(await checkCurrentIcon(dir)), { file: iconFile, ok: true, problems: [] });
});

const checkShape = ({ file, ok, problems }) => ({ file, ok, problems });

test('an icon with transparency fails', async () => {
  const { dir } = await app({ icon: { ...ICON, bg: '#60606080' } });
  const result = await checkCurrentIcon(dir);
  assert.equal(result.ok, false);
  assert.match(result.problems.join(), /alpha channel/);
});

test('a 1000x1000 icon fails', async () => {
  const { dir } = await app({ icon: { w: 1000, h: 1000 } });
  const result = await checkCurrentIcon(dir);
  assert.equal(result.ok, false);
  assert.match(result.problems.join(), /1000x1000.*1024x1024/);
});

test('three options are made at 1024x1024 with no alpha, in shot-list order', async () => {
  const { dir, id, paths, iconFile } = await run({ ids: ['one', 'two', 'three', 'four'] });
  const result = await makeOptions(dir, id);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.options.map((o) => o.id), ['one', 'two', 'three']);
  for (const { file } of result.options) {
    const checked = await checkImage(path.join(paths.iconDir, file), { size: '1024x1024', formats: ['png'], alpha: false });
    assert.deepEqual(checked.problems, []);
  }
  assert.ok(!existsSync(path.join(paths.iconDir, 'four.png')));
  assert.deepEqual(readFileSync(path.join(paths.iconDir, 'current.png')), readFileSync(iconFile));
  assert.deepEqual(JSON.parse(readFileSync(path.join(paths.iconDir, 'options.json'), 'utf8')), {
    options: ['one', 'two', 'three'].map((name) => ({ id: name, file: `${name}.png`, why: '' })),
    current: { file: 'current.png' },
  });
  assert.equal(result.sheet, path.join(paths.iconDir, 'sheet-60.png'));
  const { width, height } = await sharp(result.sheet).metadata();
  // four icons side by side, each at 180 px and at 60 px
  assert.ok(width >= 4 * 180 && height >= 180 + 60, `${width}x${height}`);
});

test('fewer than three stills are reported, not padded', async () => {
  const { dir, id, paths } = await run({ made: ['two'] });
  const result = await makeOptions(dir, id);
  assert.deepEqual(result.options.map((o) => o.id), ['two']);
  assert.match(result.problems.join('\n'), /1 of 3/);
  assert.match(result.problems.join('\n'), /"one"/);
  assert.ok(!existsSync(path.join(paths.iconDir, 'one.png')));
});

test('the Play icon is 512x512 and passes the play-icon entry; the chosen one is written', async () => {
  const { dir, id, paths, iconFile } = await run();
  await makeOptions(dir, id);
  const old = readFileSync(iconFile);
  assert.equal(await colourOf(playFile(dir)), '#606060');
  decide(paths, id, { choice: 'two' });
  const result = await applyChoice(dir, id);
  assert.equal(result.applied, true);
  assert.equal(result.playIcon, playFile(dir));
  assert.deepEqual((await checkImage(playFile(dir), entry('play-icon'))).problems, []);
  assert.deepEqual(readFileSync(iconFile), readFileSync(path.join(paths.iconDir, 'two.png')));
  assert.deepEqual(readFileSync(path.join(dir, 'art', 'icon.previous.png')), old);
  assert.deepEqual(readAssets(dir).pictures, [PLAY_ASSET]);
  assert.equal(await colourOf(playFile(dir)), COLOURS.two);
  assert.equal(notes(paths), `${NOTE}\n`);
});

test('running apply twice notes the new build once and keeps the old icon', async () => {
  const { dir, id, paths, iconFile } = await run();
  await makeOptions(dir, id);
  const old = readFileSync(iconFile);
  decide(paths, id, { choice: 'one' });
  await applyChoice(dir, id);
  await applyChoice(dir, id);
  assert.equal(notes(paths), `${NOTE}\n`);
  assert.deepEqual(readFileSync(path.join(dir, 'art', 'icon.previous.png')), old);
  // a second thought in the same run must not lose the icon the app had before
  decide(paths, id, { choice: 'three' });
  await applyChoice(dir, id);
  assert.deepEqual(readFileSync(path.join(dir, 'art', 'icon.previous.png')), old);
  assert.equal(notes(paths), `${NOTE}\n`);
});

test('nothing is written without a decision, or with a choice whose icon item is not ok', async () => {
  const { dir, id, paths, iconFile } = await run();
  await makeOptions(dir, id);
  const old = readFileSync(iconFile);
  const play = readFileSync(playFile(dir));
  const cases = [null, { state: null }, { choice: 'one', state: null }, { choice: 'one', state: 'change' },
    { choice: 'one', state: 'blocked' }, { choice: 'current', state: 'change' }, { choice: null }];
  for (const decision of cases) {
    if (decision) decide(paths, id, decision);
    const result = await applyChoice(dir, id);
    assert.equal(result.applied, false, JSON.stringify(decision));
    assert.ok(result.reason);
    assert.deepEqual(readFileSync(iconFile), old);
    assert.ok(!existsSync(path.join(dir, 'art', 'icon.previous.png')));
    assert.deepEqual(readFileSync(playFile(dir)), play);
    assert.equal(notes(paths), '');
  }
});

test('an ok mark on icon pictures that have changed since is not acted on', async () => {
  const { dir, id, paths, iconFile } = await run();
  await makeOptions(dir, id);
  const old = readFileSync(iconFile);
  const play = readFileSync(playFile(dir));
  writeJsonAtomic(paths.decisions, {
    run: id,
    items: { icon: { state: 'ok', at: new Date().toISOString(), seen: itemFingerprint(dir, id, 'icon') } },
    iconChoice: 'one',
    approvedAt: null,
  });
  await makePng(path.join(paths.iconDir, 'one.png'), { ...ICON, bg: '#123456' });
  const result = await applyChoice(dir, id);
  assert.equal(result.applied, false);
  assert.match(result.reason, /changed/);
  assert.deepEqual(readFileSync(iconFile), old);
  assert.deepEqual(readFileSync(playFile(dir)), play);
});

test('a choice that is not one of the options is refused', async () => {
  const { dir, id, paths, iconFile } = await run();
  await makeOptions(dir, id);
  const old = readFileSync(iconFile);
  const play = readFileSync(playFile(dir));
  decide(paths, id, { choice: '../current' });
  await assert.rejects(applyChoice(dir, id), /no icon option/);
  assert.deepEqual(readFileSync(iconFile), old);
  assert.deepEqual(readFileSync(playFile(dir)), play);
});

test('a current choice leaves the icon path untouched and still makes the Play icon', async () => {
  const { dir, id, paths, iconFile } = await run();
  await makeOptions(dir, id);
  const before = statSync(iconFile).mtimeMs;
  const old = readFileSync(iconFile);
  decide(paths, id, { choice: 'current' });
  const result = await applyChoice(dir, id);
  assert.equal(result.applied, true);
  assert.equal(result.iconWritten, null);
  assert.equal(statSync(iconFile).mtimeMs, before);
  assert.deepEqual(readFileSync(iconFile), old);
  assert.ok(!existsSync(path.join(dir, 'art', 'icon.previous.png')));
  assert.deepEqual((await checkImage(playFile(dir), entry('play-icon'))).problems, []);
  assert.equal(notes(paths), '');
});

test('making the options puts the current icon in the Play listing before any choice', async () => {
  const { dir, id } = await run();
  await makeOptions(dir, id);
  assert.deepEqual((await checkImage(playFile(dir), entry('play-icon'))).problems, []);
  assert.equal(await colourOf(playFile(dir)), '#606060');
  assert.deepEqual(readAssets(dir).pictures, [PLAY_ASSET]);
});

test('a current icon that fails the check is not put in the Play listing', async () => {
  const { dir, id } = await run({ icon: { w: 1000, h: 1000 } });
  await makeOptions(dir, id);
  assert.ok(!existsSync(playFile(dir)));
  assert.deepEqual(readAssets(dir).pictures, []);
});

test('a run without the Play store gets no Play icon, from options or from apply', async () => {
  for (const choice of ['current', 'one']) {
    const { dir, id, paths, iconFile } = await run({ stores: ['apple'] });
    await makeOptions(dir, id);
    decide(paths, id, { choice });
    const result = await applyChoice(dir, id);
    assert.equal(result.applied, true);
    assert.equal(result.playIcon, null);
    assert.ok(!existsSync(playFile(dir)));
    assert.deepEqual(readAssets(dir).pictures, []);
    if (choice === 'one') assert.deepEqual(readFileSync(iconFile), readFileSync(path.join(paths.iconDir, 'one.png')));
  }
});

test('a picture too busy for the size limit is still brought under it', async () => {
  const { dir, id, paths, iconFile } = await run();
  mkdirSync(path.dirname(iconFile), { recursive: true });
  writeFileSync(iconFile, await sharp(randomBytes(512 * 512 * 4), { raw: { width: 512, height: 512, channels: 4 } })
    .png().toBuffer());
  await makeOptions(dir, id); // an icon that was never set out on the page cannot be approved
  decide(paths, id, { choice: 'current' });
  await applyChoice(dir, id);
  assert.deepEqual((await checkImage(playFile(dir), entry('play-icon'))).problems, []);
});

test('sl-icon checks, makes options and applies', async () => {
  const { dir, id } = await run();
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  const checked = cli('check', '--dir', dir);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).ok, true);
  const made = cli('options', '--dir', dir, '--run', id);
  assert.equal(made.status, 0, made.stderr);
  assert.equal(JSON.parse(made.stdout).options.length, 3);
  const applied = cli('apply', '--dir', dir);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).applied, false);

  const bad = await app({ icon: { w: 1000, h: 1000 } });
  const failed = cli('check', '--dir', bad.dir);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^sl-icon: /);
  assert.equal(cli('nope').status, 2);
  assert.equal(cli('check', '--nope').status, 2);
});
