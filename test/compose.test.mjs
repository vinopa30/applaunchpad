import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { runShoot } from '../lib/adapter.mjs';
import { readAssets } from '../lib/assets.mjs';
import { composeRun } from '../lib/compose.mjs';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { loadProfile, saveProfile } from '../lib/profile.mjs';
import { createRun } from '../lib/run-record.mjs';
import { expand } from '../lib/shotlist.mjs';
import { entry, slotsFor } from '../lib/specs.mjs';
import { checkImage, checkSlotFolder } from '../lib/validate-image.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'sl-shots.mjs');
const SCENES = ['first-bed', 'planting-menu', 'watering', 'sprouting', 'seed-shop', 'greenhouse', 'harvest',
  'market-stall', 'pond'];

const shot = (i, extra = {}) => ({
  id: `s${i}`, scene: SCENES[i - 1], use: 'screenshot', interface: 'on', order: i,
  caption: `Grow your garden ${i}`, sizes: [], ...extra,
});
const shots = (n) => Array.from({ length: n }, (_, i) => shot(i + 1));
const icon = { id: 'art', scene: 'icon-sprout', use: 'icon', interface: 'off', order: 20, sizes: [] };

// A sample app, shot once for each different list; every test works on its own copy.
const shoots = new Map();
async function app(entries, { profile = 'phone', stores } = {}) {
  const key = JSON.stringify([entries, profile, stores]);
  if (!shoots.has(key)) {
    const dir = path.join(tmpDir(), 'app');
    execFileSync(process.execPath, [path.join(ROOT, 'bin', 'sl-sample.mjs'), 'new', dir, '--profile', profile]);
    const { id, answers } = createRun(dir, { app: 'Sample App', answers: { stores } });
    const loaded = loadProfile(dir);
    const list = expand({ run: id, mainTarget: 'phone', scenes: entries }, { profile: loaded, stores: answers.stores });
    writeFileSync(runPaths(dir, id).shotlist, JSON.stringify(list));
    const result = await runShoot(dir, id);
    assert.equal(result.error, null);
    assert.deepEqual(result.failed, []);
    shoots.set(key, { dir, id });
  }
  const { dir, id } = shoots.get(key);
  const copy = path.join(tmpDir(), 'app');
  cpSync(dir, copy, { recursive: true });
  return { dir: copy, id };
}

// Change the captions (or settings) of a run that is already shot.
function edit(dir, id, change) {
  const file = runPaths(dir, id).shotlist;
  const list = JSON.parse(readFileSync(file, 'utf8'));
  list.scenes.forEach(change);
  writeFileSync(file, JSON.stringify(list));
}

const inListing = (dir, file) => path.join(appPaths(dir).listing, file);
const filesUnder = (dir) => readdirSync(appPaths(dir).listing, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile() && d.name !== 'assets.json')
  .map((d) => path.relative(appPaths(dir).listing, path.join(d.parentPath, d.name))).sort();
const bySlot = (written, slot) => written.filter((w) => w.slot === slot);
const pixels = (file) => sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const colourAt = ({ data, info }, x, y) => data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3).toString('hex');
const BACKGROUND = '14382c';

for (const kind of ['phone', 'tablet']) {
  test(`${kind}-first: every slot is made at its size, with no alpha, and passes the picture checks`, async () => {
    const { dir, id } = await app([...shots(4), icon], { profile: kind });
    const profile = loadProfile(dir);
    const { written, leftOut, problems } = await composeRun(dir, id);
    assert.deepEqual(problems, []);
    assert.deepEqual(leftOut, []);

    const slots = ['apple', 'play'].flatMap((store) => profile.devices[store]
      .flatMap((device) => slotsFor(store, device, profile.orientation)));
    for (const slot of slots) {
      const files = bySlot(written, slot.id).map((w) => inListing(dir, w.file));
      assert.equal(files.length, 4, slot.id);
      const result = await checkSlotFolder(slot, files);
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    assert.equal(written.length, slots.length * 4 + 1);
    const feature = await checkImage(inListing(dir, 'play/en-US/images/featureGraphic.png'), entry('play-feature-graphic'));
    assert.deepEqual(feature.problems, []);
    assert.deepEqual(filesUnder(dir), written.map((w) => w.file).sort());
    assert.deepEqual(readAssets(dir).pictures, written.map(({ file, slot }) => ({ file, slot })));
  });
}

test('files are named and placed the way deliver and supply read them', async () => {
  const { dir, id } = await app([...shots(4), icon]);
  const { written } = await composeRun(dir, id);
  assert.deepEqual(bySlot(written, 'apple-shot-ipad-13').map((w) => w.file), [1, 2, 3, 4]
    .map((n) => `apple/screenshots/en-US/0${n}_apple-shot-ipad-13.png`));
  for (const [slot, folder] of [['play-shot-phone', 'phoneScreenshots'], ['play-shot-tablet-7', 'sevenInchScreenshots'],
    ['play-shot-tablet-10', 'tenInchScreenshots']]) {
    assert.deepEqual(bySlot(written, slot).map((w) => w.file),
      [1, 2, 3, 4].map((n) => `play/en-US/images/${folder}/0${n}.png`));
    assert.deepEqual(bySlot(written, slot).map((w) => w.entry), ['s1', 's2', 's3', 's4']);
  }
});

test('a slot takes entries in order up to its max, and the rest are reported as left out', async () => {
  const { dir, id } = await app(shots(9), { stores: ['play'] });
  edit(dir, id, (e) => { e.order = 10 - e.order; });
  const { written, leftOut, problems } = await composeRun(dir, id);
  assert.deepEqual(problems, []);
  assert.deepEqual(bySlot(written, 'play-shot-phone').map((w) => w.entry),
    ['s9', 's8', 's7', 's6', 's5', 's4', 's3', 's2']);
  assert.deepEqual(leftOut.filter((l) => l.slot === 'play-shot-phone').map((l) => l.entry), ['s1']);
  assert.equal(written.some((w) => w.file.startsWith('apple/')), false);
});

test('fewer pictures than a slot\'s min is a problem, and nothing is padded', async () => {
  const { dir, id } = await app(shots(1), { stores: ['play'] });
  const { written, problems } = await composeRun(dir, id);
  assert.equal(bySlot(written, 'play-shot-tablet-7').length, 1);
  assert.match(problems.find((p) => p.slot === 'play-shot-tablet-7').text, /1 .*at least 4/);
});

const LONG = 'Plant, water, harvest and sell every single thing that grows in your own little garden patch';

test('a long caption is reported, never cut off', async () => {
  const { dir, id } = await app(shots(4), { stores: ['play'] });
  const huge = `${LONG} `.repeat(6);
  edit(dir, id, (e) => {
    if (e.id === 's1') e.caption = LONG;
    if (e.id === 's2') e.caption = huge;
    if (e.id === 's3') e.caption = 'Pumpkin'.repeat(30);
  });
  const { written, problems } = await composeRun(dir, id);
  const of = (name) => problems.filter((p) => p.entry === name && p.slot === 'play-shot-phone');

  // too long for two lines, still whole: written at the smallest size, and said so
  assert.match(of('s1')[0].text, /two lines/);
  const s1 = bySlot(written, 'play-shot-phone').find((w) => w.entry === 's1');
  const picture = await pixels(inListing(dir, s1.file));
  const band = Math.round(picture.info.height * 0.15);
  for (let y = 0; y < band; y++) {
    for (const x of [0, 20, picture.info.width - 21, picture.info.width - 1]) assert.equal(colourAt(picture, x, y), BACKGROUND);
  }
  for (let x = 0; x < picture.info.width; x++) assert.equal(colourAt(picture, x, 2), BACKGROUND);

  // it would have to be clipped: not written at all
  for (const name of ['s2', 's3']) {
    assert.match(of(name)[0].text, /not written/);
    assert.equal(bySlot(written, 'play-shot-phone').some((w) => w.entry === name), false);
  }
  assert.deepEqual(of('s4'), []);
  assert.deepEqual(bySlot(written, 'play-shot-phone').map((w) => path.basename(w.file)), ['01.png', '02.png']);
});

test('a caption with markup characters is drawn as text', async () => {
  const { dir, id } = await app(shots(4), { stores: ['play'] });
  edit(dir, id, (e) => { e.caption = 'Peas & <beans>'; });
  assert.deepEqual((await composeRun(dir, id)).problems, []);
});

test('the two templates differ, and an entry\'s own setting wins over the default', async () => {
  const { dir, id } = await app(shots(4), { stores: ['play'] });
  const first = async (options) => {
    const { written, problems } = await composeRun(dir, id, options);
    assert.deepEqual(problems, []);
    return pixels(inListing(dir, bySlot(written, 'play-shot-phone')[0].file));
  };
  const top = await first();
  const bottom = await first({ template: 'caption-bottom' });
  assert.notDeepEqual(top.data, bottom.data);
  assert.equal(colourAt(top, 2, 2), BACKGROUND);
  assert.equal(colourAt(bottom, 2, bottom.info.height - 3), BACKGROUND);
  edit(dir, id, (e) => { e.settings = { template: 'caption-top' }; });
  assert.deepEqual((await first({ template: 'caption-bottom' })).data, top.data);

  edit(dir, id, (e) => { e.settings = { template: 'poster' }; });
  assert.match((await composeRun(dir, id)).problems[0].text, /poster/);
  await assert.rejects(composeRun(dir, id, { template: 'poster' }), /poster/);
});

test('an entry with no caption is the still itself', async () => {
  const { dir, id } = await app(shots(4), { stores: ['play'] });
  edit(dir, id, (e) => { delete e.caption; });
  const { written } = await composeRun(dir, id);
  const [one] = bySlot(written, 'play-shot-phone');
  const still = path.join(runPaths(dir, id).shootDir, 'stills', 's1@1080x1920.png');
  assert.deepEqual((await pixels(inListing(dir, one.file))).data, (await pixels(still)).data);
});

// The same font under a family name no system has: only the file itself can supply it.
function renamedFont(source, from, to) {
  const bytes = readFileSync(source);
  const utf16 = (text) => Buffer.from(text, 'utf16le').swap16();
  for (const [a, b] of [[utf16(from), utf16(to)], [Buffer.from(from), Buffer.from(to)]]) {
    for (let at = bytes.indexOf(a); at !== -1; at = bytes.indexOf(a, at + b.length)) b.copy(bytes, at);
  }
  return bytes;
}

test('the caption is drawn with the font file the profile names', async () => {
  const { dir, id } = await app(shots(4), { stores: ['play'] });
  const courier = '/System/Library/Fonts/Supplemental/Courier New.ttf';
  writeFileSync(path.join(dir, 'own.ttf'), renamedFont(courier, 'Courier', 'Qzzrier'));
  const draw = async (font) => {
    const profile = loadProfile(dir);
    profile.brand.fonts.caption = font;
    saveProfile(dir, profile);
    const { written } = await composeRun(dir, id);
    return (await pixels(inListing(dir, bySlot(written, 'play-shot-phone')[0].file))).data;
  };
  const own = await draw('own.ttf');
  assert.deepEqual(own, await draw(courier));
  assert.notDeepEqual(own, await draw('/System/Library/Fonts/Supplemental/Arial.ttf'));
  await assert.rejects(draw('no-such.ttf'), /no-such\.ttf/);
});

test('the feature graphic uses an interface-off still when there is one, and says which', async () => {
  const master = {
    id: 'wide', scene: 'greenhouse', use: 'master', interface: 'off', order: 0, seconds: 0.1,
    settings: { presets: ['master-16x9'] }, sizes: [],
  };
  const withOff = await app([...shots(4), master], { stores: ['play'] });
  const a = await composeRun(withOff.dir, withOff.id);
  assert.equal(a.feature.entry, 'wide');
  assert.equal(a.feature.interface, 'off');
  assert.match(a.feature.from, /^frames\/wide@1920x1080\/\d{5}\.png$/);

  const without = await app(shots(4), { stores: ['play'] });
  const b = await composeRun(without.dir, without.id);
  assert.deepEqual([b.feature.entry, b.feature.interface, b.feature.from],
    ['s1', 'on', 'stills/s1@1080x1920.png']);

  // the name is on it: another name gives another picture
  const file = inListing(without.dir, b.feature.file);
  const before = (await pixels(file)).data;
  const profile = loadProfile(without.dir);
  profile.storeNames.play = 'Another Name';
  saveProfile(without.dir, profile);
  await composeRun(without.dir, without.id);
  assert.notDeepEqual((await pixels(file)).data, before);
});

test('a redo leaves no stale file and the same assets.json', async () => {
  const { dir, id } = await app(shots(4), { stores: ['play'] });
  await composeRun(dir, id);
  const once = { files: filesUnder(dir), assets: readFileSync(appPaths(dir).assets, 'utf8') };
  await composeRun(dir, id);
  assert.deepEqual({ files: filesUnder(dir), assets: readFileSync(appPaths(dir).assets, 'utf8') }, once);

  // one entry fewer, and a file a cut-off run could have left behind
  writeFileSync(inListing(dir, 'play/en-US/images/phoneScreenshots/09.png'), 'left over');
  edit(dir, id, () => {});
  const file = runPaths(dir, id).shotlist;
  const list = JSON.parse(readFileSync(file, 'utf8'));
  list.scenes.pop();
  writeFileSync(file, JSON.stringify(list));
  const { written } = await composeRun(dir, id);
  assert.deepEqual(filesUnder(dir), written.map((w) => w.file).sort());
  assert.deepEqual(readAssets(dir).pictures.map((p) => p.file), written.map((w) => w.file));
});

test('a still the shoot did not make is a problem, not a picture', async () => {
  const { dir, id } = await app(shots(4), { stores: ['play'] });
  const file = runPaths(dir, id).shoot;
  const shoot = JSON.parse(readFileSync(file, 'utf8'));
  shoot.made = shoot.made.filter((m) => m.id !== 's2');
  writeFileSync(file, JSON.stringify(shoot));
  const { written, problems } = await composeRun(dir, id);
  assert.equal(written.some((w) => w.entry === 's2'), false);
  assert.match(problems.find((p) => p.entry === 's2').text, /no still/);
});

test('sl-shots prints the result, exits 1 on a problem and 2 on bad usage', async () => {
  const { dir, id } = await app(shots(4), { stores: ['play'] });
  const run = (...args) => spawnSync(process.execPath, [CLI, '--dir', dir, ...args], { encoding: 'utf8' });
  const ok = run('--run', id, '--template', 'caption-bottom');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).written.length, 13);
  assert.ok(existsSync(appPaths(dir).assets));

  edit(dir, id, (e) => { e.caption = `${LONG} `.repeat(6); });
  const bad = run();
  assert.equal(bad.status, 1);
  assert.ok(JSON.parse(bad.stdout).problems.length > 0);
  assert.match(bad.stderr, /sl-shots:/);
  for (const args of [['--template', 'poster'], ['--nope'], ['extra']]) assert.equal(run(...args).status, 2, args.join(' '));
});
