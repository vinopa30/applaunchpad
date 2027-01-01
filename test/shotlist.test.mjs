import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runShoot } from '../lib/adapter.mjs';
import { runPaths } from '../lib/paths.mjs';
import { createRun } from '../lib/run-record.mjs';
import { assertValid } from '../lib/schema.mjs';
import { check, expand } from '../lib/shotlist.mjs';
import { preset, slotsFor } from '../lib/specs.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'sl-shotlist.mjs');
const template = (name) => JSON.parse(readFileSync(path.join(ROOT, 'sample', 'template', 'store', name), 'utf8'));
const scenes = template('scenes.json');
const PHONE = template('profile.phone.json');
const TABLET = template('profile.tablet.json');
const TABLET_ONLY = { ...TABLET, devices: { ...TABLET.devices, apple: ['tablet'], play: ['tablet'] } };

const shot = (id, extra = {}) => ({ id, scene: 'first-bed', use: 'screenshot', interface: 'on', order: 1, sizes: [], ...extra });
const video = (id, extra = {}) => shot(id, { use: 'video', scene: 'watering', seconds: 15, ...extra });
const master = (id, extra = {}) => shot(id, { use: 'master', interface: 'off', seconds: 6, ...extra });
const icon = (id, extra = {}) => shot(id, { use: 'icon', interface: 'off', scene: 'icon-sprout', ...extra });
const draft = (entries, run = '2027-01-01-a') => ({ run, mainTarget: 'phone', scenes: entries });
const good = () => [shot('bed', { caption: 'Grow your garden' }), video('clip-1'), video('clip-2'), master('tall'), icon('art')];

const expanded = (entries, profile = PHONE, stores) => expand(draft(entries), { profile, scenes, stores });
const problemsOf = (list, profile = PHONE, stores) => check(list, { profile, scenes, stores }).problems;
const problems = (entries, profile = PHONE) => problemsOf(expanded(entries, profile), profile);
// exactly one problem, and it names the entry
function one(found, id, says) {
  assert.equal(found.length, 1, found.join('\n'));
  assert.ok(found[0].includes(`"${id}"`), found[0]);
  assert.match(found[0], says);
}

test('a full expanded list passes the shape and the rules', () => {
  for (const profile of [PHONE, TABLET, TABLET_ONLY]) {
    const list = expanded(good(), profile);
    assertValid('shotlist', list);
    assert.deepEqual(check(list, { profile, scenes }), { ok: true, problems: [] });
  }
});

test('an interface-off screenshot entry is refused', () => {
  one(problems([...good(), shot('dark', { interface: 'off' })]), 'dark', /interface on/);
});

test('an interface-off video is refused, and so is an interface-on master or icon', () => {
  one(problems([...good(), video('v', { interface: 'off' })]), 'v', /interface on/);
  one(problems([...good(), master('m', { interface: 'on' })]), 'm', /interface off/);
  one(problems([...good(), icon('i', { interface: 'on', scene: 'first-bed' })]), 'i', /interface off/);
});

test('a caption with a price or a date is refused', () => {
  const priced = ['Only $2.99', '2,99 € forever', 'Just 5 USD', 'USD 3 a month', '99¢', '£4'];
  const dated = ['Out January 5', '5th of March', 'Sept. 12 update', 'January 2027', 'Launches 2027-03-04',
    'Ends 3/4', 'From 04.05.2027', 'Play today', 'Now only for you'];
  for (const caption of priced) one(problems([...good(), shot('c', { caption })]), 'c', /price/);
  for (const caption of dated) one(problems([...good(), shot('c', { caption })]), 'c', /date/);
});

test('numbers that are neither a price nor a date pass', () => {
  for (const caption of ['Over 2027 seeds', 'Open 24/7', '12 garden beds', 'Version 2.5', 'March to the market',
    'You may plant 100', 'Grow $ more', 'Since 2027']) {
    assert.deepEqual(problems([...good(), shot('c', { caption })]), [], caption);
  }
});

test('a tablet-first profile gets tablet sizes first', () => {
  const [bed, clip, , tall, art] = expanded(good(), TABLET).scenes;
  assert.deepEqual(bed.sizes.map((s) => s.slot),
    ['apple-shot-ipad-13', 'play-shot-tablet-7', 'play-shot-tablet-10', 'play-shot-phone']);
  assert.equal(bed.sizes[0].size, slotsFor('apple', 'tablet', 'landscape')[0].size);
  assert.deepEqual(clip.sizes, [
    { size: preset('preview-tablet', 'landscape').size, slot: 'preview-tablet' },
    { size: preset('promo-wide').size, slot: 'promo-wide' },
  ]);
  // masters keep their own shape, whatever the orientation
  assert.deepEqual(tall.sizes, ['master-9x16', 'master-1x1', 'master-16x9', 'master-4x5']
    .map((name) => ({ size: preset(name).size, slot: name })));
  assert.deepEqual(art.sizes, [{ size: '1024x1024', slot: 'icon' }]);
  assert.equal(expanded(good(), TABLET).mainTarget, 'tablet');
});

test('the main target comes before the other device across both stores', () => {
  const [bed, clip] = expanded(good(), PHONE).scenes;
  assert.deepEqual(bed.sizes.map((s) => s.slot), ['apple-shot-iphone-large', 'apple-shot-iphone-medium', 'play-shot-phone',
    'apple-shot-ipad-13', 'play-shot-tablet-7', 'play-shot-tablet-10']);
  assert.deepEqual(clip.sizes.map((s) => s.slot), ['preview-phone', 'preview-tablet', 'promo-wide']);
});

test('a tablet-only profile gets no phone sizes, and a hand-added one is refused', () => {
  const list = expanded(good(), TABLET_ONLY);
  const slots = list.scenes.flatMap((e) => e.sizes.map((s) => s.slot));
  assert.deepEqual(slots.filter((s) => /phone/.test(s)), []);
  list.scenes[0].sizes.push({ size: slotsFor('play', 'phone', 'landscape')[0].size, slot: 'play-shot-phone' });
  one(problemsOf(list, TABLET_ONLY), 'bed', /play-shot-phone/);
});

test('a store that is not in the run gets no sizes', () => {
  const list = expanded(good(), PHONE, ['play']);
  assert.deepEqual(list.scenes[1].sizes.map((s) => s.slot), ['promo-wide']);
  assert.ok(list.scenes[0].sizes.every((s) => s.slot.startsWith('play-')));
  assert.deepEqual(problemsOf(list, PHONE, ['play']), []);
  one(problemsOf(expanded(good()), PHONE, ['apple']).filter((p) => p.includes('"bed"') && p.includes('play-shot-phone')),
    'bed', /play-shot-phone/);
});

test('settings.presets narrows a video or master, and a wrong name is refused', () => {
  const list = expanded([...good(), master('sq', { settings: { presets: ['master-1x1'] } }),
    video('wide', { settings: { presets: ['promo-wide'] } })]);
  assert.deepEqual(list.scenes.at(-2).sizes, [{ size: preset('master-1x1').size, slot: 'master-1x1' }]);
  assert.deepEqual(list.scenes.at(-1).sizes.map((s) => s.slot), ['promo-wide']);
  assert.deepEqual(problemsOf(list), []);
  const wrong = problems([...good(), master('sq', { settings: { presets: ['master-2x1', 'master-1x1'] } })]);
  one(wrong, 'sq', /master-2x1/);
});

test('a size that is not its slot\'s own is refused, icons and masters included', () => {
  for (const [at, id] of [[3, 'tall'], [4, 'art']]) {
    const list = expanded(good());
    list.scenes[at].sizes[0].size = '1920x1080';
    one(problemsOf(list), id, /1920x1080/);
  }
});

test('an unknown scene is named, and a scene is held to its interface and kinds', () => {
  one(problems([...good(), shot('x', { scene: 'moon-base' })]), 'x', /moon-base/);
  one(problems([...good(), shot('x', { scene: 'icon-sprout' })]), 'x', /interface on/);
  one(problems([...good(), video('x', { scene: 'seed-shop' })]), 'x', /frames/);
});

test('11 screenshot entries are refused', () => {
  const ten = Array.from({ length: 10 }, (_, i) => shot(`s${i + 1}`, { order: i + 1 }));
  const rest = [video('clip-1'), video('clip-2')];
  assert.deepEqual(problems([...ten, ...rest]), []);
  one(problems([...ten, shot('s11', { order: 11 }), ...rest]), 's11', /at most 10/);
});

test('video shorter than 30 seconds in total, or without seconds, is refused', () => {
  const short = problems([shot('bed'), video('clip-1'), video('clip-2', { seconds: 14.5 })]);
  assert.equal(short.length, 1);
  assert.match(short[0], /29\.5 seconds.*30.*"clip-1".*"clip-2"/);
  assert.match(problems([shot('bed')])[0], /0 seconds.*30/);
  one(problems([...good(), master('m', { seconds: undefined })]), 'm', /seconds/);
});

test('without requireVideo a stills-only list passes, and videos are still held to 30 seconds', () => {
  const check0 = (entries) => check(expanded(entries), { profile: PHONE, scenes, requireVideo: false }).problems;
  assert.deepEqual(check0([shot('bed'), icon('art')]), []);
  assert.match(check0([shot('bed'), video('clip', { seconds: 12 })])[0], /12 seconds.*30/);
  assert.match(problems([shot('bed')])[0], /0 seconds.*30/);
});

test('sl-shotlist --no-video expands and checks a stills-only draft', () => {
  const { dir, id } = setup();
  const file = path.join(tmpDir(), 'draft.json');
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', dir], { encoding: 'utf8' });
  writeFileSync(file, JSON.stringify(draft([shot('bed')], id)));
  assert.equal(run('expand', '--draft', file).status, 1);
  const made = run('expand', '--draft', file, '--no-video');
  assert.equal(made.status, 0, made.stderr);
  assert.equal(run('check', '--no-video').status, 0);
  assert.equal(run('check').status, 1);
});

test('ids must be unique and usable as file names', () => {
  one(problems([...good(), shot('bed')]), 'bed', /twice/);
  one(problems([...good(), shot('Bed')]), 'Bed', /twice/);
  for (const id of ['a/b', '../a', '.a', 'a b', 'a@1x1']) one(problems([...good(), shot(id)]), id, /file name/);
});

test('a badly shaped list is reported by entry id, not thrown', () => {
  const list = expanded(good());
  list.scenes[0].use = 'poster';
  one(problemsOf(list), 'bed', /use/);
});

// A sample app with one run.
function setup(profile = 'tablet') {
  const dir = path.join(tmpDir(), 'app');
  execFileSync(process.execPath, [path.join(ROOT, 'bin', 'sl-sample.mjs'), 'new', dir, '--profile', profile]);
  return { dir, id: createRun(dir, { app: 'Sample App' }).id };
}

test('an expanded draft for the tablet sample is shot in full', async () => {
  const { dir, id } = setup();
  const list = expand(draft([shot('bed'), video('clip', { seconds: 0.1 }),
    master('sq', { seconds: 0.1, settings: { presets: ['master-1x1'] } }), icon('art')], id), { profile: TABLET, scenes });
  writeFileSync(runPaths(dir, id).shotlist, JSON.stringify(list));
  const result = await runShoot(dir, id);
  assert.equal(result.error, null);
  assert.deepEqual(result.failed, []);
  // bed: iPad, Play tablet (two slots, one file), Play phone; clip: iPad preview and promo
  assert.equal(result.made.length, 3 + 2 + 1 + 1);
});

test('sl-shotlist expand writes the list only when it passes', () => {
  const { dir, id } = setup();
  const file = path.join(tmpDir(), 'draft.json');
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', dir], { encoding: 'utf8' });

  writeFileSync(file, JSON.stringify(draft([...good(), shot('dark', { interface: 'off' })], id)));
  const refused = run('expand', '--draft', file);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^sl-shotlist: [\s\S]*"dark"/);
  assert.equal(existsSync(runPaths(dir, id).shotlist), false);

  writeFileSync(file, JSON.stringify(draft(good(), id)));
  const ok = run('expand', '--run', id, '--draft', file);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).run, id);
  assertValid('shotlist', JSON.parse(readFileSync(runPaths(dir, id).shotlist, 'utf8')));
  const checked = run('check');
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual(JSON.parse(checked.stdout), { run: id, ok: true, problems: [] });

  writeFileSync(file, JSON.stringify(draft(good(), '2000-01-01-a')));
  assert.match(run('expand', '--draft', file).stderr, /2000-01-01-a/);
});

test('sl-shotlist uses the run\'s stores, and exits 2 on bad usage', () => {
  const { dir } = setup('phone');
  const { id } = createRun(dir, { app: 'Sample App', answers: { stores: ['play'] } });
  const file = path.join(tmpDir(), 'draft.json');
  writeFileSync(file, JSON.stringify(draft(good(), id)));
  const made = spawnSync(process.execPath, [CLI, 'expand', '--dir', dir, '--draft', file], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const list = JSON.parse(readFileSync(runPaths(dir, id).shotlist, 'utf8'));
  assert.ok(list.scenes.every((e) => e.sizes.every((s) => !s.slot.startsWith('apple') && !s.slot.startsWith('preview'))));
  for (const args of [[], ['expand'], ['shrink'], ['check', 'extra'], ['check', '--nope']]) {
    assert.equal(spawnSync(process.execPath, [CLI, ...args, '--dir', dir]).status, 2, args.join(' '));
  }
});
