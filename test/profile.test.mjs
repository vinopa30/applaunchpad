import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addDecision, findApp, loadProfile, loadRegistry, registerApp, saveProfile,
} from '../lib/profile.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const good = JSON.parse(readFileSync(new URL('./fixtures/shapes/profile.good.json', import.meta.url), 'utf8'));

function makeApp(change = () => {}, dir = tmpDir()) {
  const profile = structuredClone(good);
  change(profile);
  mkdirSync(path.join(dir, 'store'), { recursive: true });
  writeFileSync(path.join(dir, 'store', 'profile.json'), JSON.stringify(profile));
  return dir;
}

function makeRegistry(apps) {
  const file = path.join(tmpDir(), 'projects.json');
  writeFileSync(file, JSON.stringify({ apps }));
  return file;
}

const onDisk = (dir) => JSON.parse(readFileSync(path.join(dir, 'store', 'profile.json'), 'utf8'));

test('findApp matches the folder itself and any folder inside it', () => {
  const dir = tmpDir();
  const inside = path.join(dir, 'a', 'b');
  mkdirSync(inside, { recursive: true });
  const registry = makeRegistry([{ name: 'Sample App', dir }]);
  assert.deepEqual(findApp(dir, { registry }), { name: 'Sample App', dir });
  assert.deepEqual(findApp(inside, { registry }), { name: 'Sample App', dir });
});

test('findApp takes the nearest registered parent and is not fooled by a shared prefix', () => {
  const base = tmpDir();
  const outer = path.join(base, 'app');
  const inner = path.join(outer, 'inner');
  const lookalike = path.join(base, 'app-two');
  for (const dir of [inner, lookalike]) mkdirSync(dir, { recursive: true });
  const registry = makeRegistry([{ name: 'Outer', dir: outer }, { name: 'Inner', dir: inner }]);
  assert.equal(findApp(inner, { registry }).name, 'Inner');
  assert.equal(findApp(outer, { registry }).name, 'Outer');
  assert.equal(findApp(lookalike, { registry }), null);
});

test('findApp sees through a symlinked folder', () => {
  const dir = tmpDir();
  const link = path.join(tmpDir(), 'link');
  symlinkSync(dir, link);
  const registry = makeRegistry([{ name: 'Sample App', dir }]);
  assert.equal(findApp(link, { registry }).name, 'Sample App');
});

test('an unregistered folder with a profile is the app; a folder inside it is not guessed', () => {
  const dir = makeApp();
  const registry = makeRegistry([]);
  assert.deepEqual(findApp(dir, { registry }), { name: path.basename(dir), dir });
  mkdirSync(path.join(dir, 'art'));
  assert.equal(findApp(path.join(dir, 'art'), { registry }), null);
});

test('the registry file comes from the argument, then the environment', (t) => {
  const dir = tmpDir();
  const before = process.env.STORELAUNCH_REGISTRY;
  t.after(() => {
    if (before === undefined) delete process.env.STORELAUNCH_REGISTRY;
    else process.env.STORELAUNCH_REGISTRY = before;
  });
  process.env.STORELAUNCH_REGISTRY = makeRegistry([{ name: 'From env', dir }]);
  assert.equal(findApp(dir).name, 'From env');
  assert.equal(findApp(dir, { registry: makeRegistry([{ name: 'From argument', dir }]) }).name, 'From argument');
});

test('a missing registry is empty; a broken one is an error, not empty', () => {
  assert.deepEqual(loadRegistry(path.join(tmpDir(), 'none.json')), { apps: [] });
  const broken = path.join(tmpDir(), 'projects.json');
  writeFileSync(broken, '{');
  assert.throws(() => loadRegistry(broken), /not valid JSON/);
  writeFileSync(broken, '{"apps": [{"name": "x"}]}');
  assert.throws(() => loadRegistry(broken), /apps/);
});

test('registerApp adds an app once and updates its name', () => {
  const dir = tmpDir();
  const registry = path.join(tmpDir(), 'projects.json');
  registerApp({ name: 'Sample App', dir }, { registry });
  registerApp({ name: 'Sample App 2', dir: `${dir}/` }, { registry });
  assert.deepEqual(loadRegistry(registry), { apps: [{ name: 'Sample App 2', dir }] });
  assert.throws(() => registerApp({ name: '', dir }, { registry }), /name/);
});

test('loadProfile returns a checked profile and says what is wrong otherwise', () => {
  assert.deepEqual(loadProfile(makeApp()), good);
  assert.throws(() => loadProfile(tmpDir()), /no profile/);
  assert.throws(() => loadProfile(makeApp((p) => { delete p.orientation; })), /orientation: is missing/);
  const dir = makeApp();
  writeFileSync(path.join(dir, 'store', 'profile.json'), '{');
  assert.throws(() => loadProfile(dir), /not valid JSON/);
});

test('saveProfile writes a good profile whole and refuses a bad one untouched', () => {
  const dir = tmpDir();
  saveProfile(dir, good);
  assert.deepEqual(onDisk(dir), good);
  assert.deepEqual(readdirSync(path.join(dir, 'store')), ['profile.json']);
  assert.throws(() => saveProfile(dir, { ...good, orientation: 'sideways' }), /orientation/);
  assert.deepEqual(onDisk(dir), good);
});

test('addDecision sets the values and the date for price, audience and devices', () => {
  const dir = makeApp();
  addDecision(dir, { what: 'price', value: { amount: 3.99 }, on: '2027-02-03' });
  addDecision(dir, { what: 'audience', value: { appleKids: true }, on: '2027-02-04' });
  const returned = addDecision(dir, { what: 'devices', value: { mainTarget: 'tablet' }, on: '2027-02-05' });
  const saved = onDisk(dir);
  assert.deepEqual(returned, saved);
  assert.deepEqual(saved.price, { ...good.price, amount: 3.99, decidedOn: '2027-02-03' });
  assert.deepEqual(saved.audience, { ...good.audience, appleKids: true, decidedOn: '2027-02-04' });
  assert.deepEqual(saved.devices, { ...good.devices, mainTarget: 'tablet', confirmedOn: '2027-02-05' });
});

test('addDecision refuses what it does not know and leaves the file alone', () => {
  const dir = makeApp();
  const on = '2027-02-03';
  assert.throws(() => addDecision(dir, { what: 'icon', value: {}, on }), /"icon"/);
  assert.throws(() => addDecision(dir, { what: 'price', value: { decidedOn: on }, on }), /decidedOn/);
  assert.throws(() => addDecision(dir, { what: 'price', value: 3.99, on }), /value/);
  assert.throws(() => addDecision(dir, { what: 'price', value: {} }), /date/);
  assert.throws(() => addDecision(dir, { what: 'price', value: {}, on: '2027-02-30' }), /decidedOn/);
  assert.deepEqual(onDisk(dir), good);
});

function run(script, args, registry, cwd) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, STORELAUNCH_REGISTRY: registry },
  });
}
const CLI = path.join(ROOT, 'bin', 'sl-profile.mjs');

test('sl-profile where, show and check print JSON', () => {
  const dir = makeApp();
  const registry = makeRegistry([{ name: 'Sample App', dir }]);
  mkdirSync(path.join(dir, 'art'));
  const where = run(CLI, ['where'], registry, path.join(dir, 'art'));
  assert.equal(where.status, 0, where.stderr);
  assert.equal(JSON.parse(where.stdout).name, 'Sample App');
  const show = run(CLI, ['show', '--dir', dir], registry);
  assert.deepEqual(JSON.parse(show.stdout), good);
  const check = run(CLI, ['check', '--dir', dir], registry);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(JSON.parse(check.stdout).ok, true);
});

test('sl-profile exits 1 with its name on an error and 2 on bad usage', () => {
  const registry = makeRegistry([]);
  const none = run(CLI, ['where', '--dir', tmpDir()], registry);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /^sl-profile: no app/);
  const bad = run(CLI, ['check', '--dir', makeApp((p) => { p.schema = 0; })], registry);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^sl-profile: .*\n- schema:/);
  for (const args of [[], ['nonsense'], ['show', 'extra'], ['show', '--nope']]) {
    assert.equal(run(CLI, args, registry).status, 2, args.join(' '));
  }
});

// A copy of the toolkit, so slots can be tried with and without a lib/specs.mjs of our own.
function toolkitCopy() {
  const dir = tmpDir();
  for (const folder of ['bin', 'lib']) mkdirSync(path.join(dir, folder));
  copyFileSync(CLI, path.join(dir, 'bin', 'sl-profile.mjs'));
  for (const name of ['profile', 'devices', 'schema', 'run-record', 'paths']) {
    copyFileSync(path.join(ROOT, 'lib', `${name}.mjs`), path.join(dir, 'lib', `${name}.mjs`));
  }
  cpSync(path.join(ROOT, 'schemas'), path.join(dir, 'schemas'), { recursive: true });
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  return dir;
}

test('sl-profile slots says plainly when lib/specs.mjs is missing', () => {
  const kit = toolkitCopy();
  const out = run(path.join(kit, 'bin', 'sl-profile.mjs'), ['slots', '--dir', makeApp()], makeRegistry([]));
  assert.equal(out.status, 1);
  assert.match(out.stderr, /^sl-profile: .*lib\/specs\.mjs is missing/);
});

test('sl-profile slots prints the ordered slots', () => {
  const kit = toolkitCopy();
  writeFileSync(path.join(kit, 'lib', 'specs.mjs'),
    'export const slotsFor = (store, device) => [{ id: `${store}-${device}`, store, device }];\n');
  const dir = makeApp((p) => { p.devices.mainTarget = 'tablet'; p.devices.play = ['tablet']; });
  const out = run(path.join(kit, 'bin', 'sl-profile.mjs'), ['slots', '--dir', dir], makeRegistry([]));
  assert.equal(out.status, 0, out.stderr);
  const result = JSON.parse(out.stdout);
  assert.deepEqual(result.slots.map((s) => s.id), ['apple-tablet', 'apple-phone', 'play-tablet']);
  assert.deepEqual(result.notes, [{ store: 'play', device: 'phone', text: 'not supported, by choice' }]);
});

const decide = (dir, ...args) => run(CLI, ['decide', ...args, '--dir', dir], makeRegistry([]));
const ON = '2027-02-03';

test('sl-profile decide records what the owner said, with its date', () => {
  const dir = makeApp((p) => {
    p.audience = { appleKids: null, playTargetAges: null, decidedOn: null };
    p.accounts = { paidAppsAgreement: null, banking: null, tax: null, euTrader: null, playAccountCreated: null };
  });
  mkdirSync(path.join(dir, 'audio'), { recursive: true });
  writeFileSync(path.join(dir, 'audio', 'two.wav'), 'x');
  writeFileSync(path.join(dir, 'notes.md'), 'x');
  const ok = (...args) => {
    const done = decide(dir, ...args);
    assert.equal(done.status, 0, `${args.join(' ')}: ${done.stderr}`);
    return JSON.parse(done.stdout);
  };
  ok('audience', '--apple-kids', 'no', '--play-ages', '13-15,18+', '--on', ON);
  for (const what of ['paid-apps-agreement', 'banking', 'tax', 'eu-trader', 'play-closed-test',
    'renewals', 'reduced-fee', 'engine-licence']) ok(what, '--on', ON);
  ok('play-account-created', '2025-03-14', '--on', ON);
  ok('devices', '--apple', 'tablet,phone', '--play', 'tablet', '--main', 'tablet', '--on', ON);
  ok('link', 'support', 'https://example.com/help', '--on', ON);
  ok('licence-note', '1', 'open font licence, version 2', '--on', ON);
  ok('design-notes', 'notes.md', '--on', ON);
  ok('music', 'audio/two.wav', '--licence', 'made for this app', '--source', 'the owner', '--allows-selling', 'yes', '--on', ON);

  const p = loadProfile(dir);
  assert.deepEqual(p.audience, { appleKids: false, playTargetAges: ['13-15', '18+'], decidedOn: ON });
  assert.deepEqual(p.accounts, {
    paidAppsAgreement: ON, banking: ON, tax: ON, euTrader: ON, playClosedTest: ON, playAccountCreated: '2025-03-14',
  });
  assert.deepEqual(p.upkeep, { renewals: ON, reducedFee: ON, engineLicence: ON });
  assert.deepEqual(p.devices, { apple: ['tablet', 'phone'], play: ['tablet'], mainTarget: 'tablet', confirmedOn: ON });
  assert.equal(p.links.support, 'https://example.com/help');
  assert.equal(p.licences[0].note, 'open font licence, version 2');
  assert.equal(p.designNotes, 'notes.md');
  assert.equal(p.audio.music.at(-1), 'audio/two.wav');
  assert.deepEqual(p.licences.at(-1), { what: 'audio/two.wav', source: 'the owner', note: 'made for this app', allowsSelling: true });
  assert.equal(p.recordedOn['link.support'], ON);
  assert.equal(p.recordedOn['play-account-created'], ON);
});

test('sl-profile decide refuses what is incomplete and leaves the profile alone', () => {
  const dir = makeApp();
  const usage = [
    [], ['nonsense', '--on', ON], ['banking'], ['audience', '--apple-kids', 'maybe', '--play-ages', '18+', '--on', ON],
    ['audience', '--apple-kids', 'no', '--on', ON], ['link', 'privacy', '--on', ON],
    ['music', 'art/x.wav', '--on', ON], ['devices', '--apple', 'phone', '--on', ON],
  ];
  for (const args of usage) {
    const done = decide(dir, ...args);
    assert.equal(done.status, 2, `${args.join(' ')}: ${done.stderr}`);
    assert.match(done.stderr, /only after the owner has said so/i);
  }
  const errors = [
    ['banking', '--on', '2027-02-30'], ['renewals', '--on', 'today'],
    ['link', 'privacy', 'not a link', '--on', ON], ['licence-note', '9', 'x', '--on', ON],
    ['design-notes', 'none.md', '--on', ON],
    ['music', 'none.wav', '--licence', 'x', '--source', 'y', '--allows-selling', 'yes', '--on', ON],
    ['audience', '--apple-kids', 'no', '--play-ages', 'grown-ups', '--on', ON],
    ['devices', '--apple', 'phone', '--play', 'phone', '--main', 'tablet', '--on', ON],
  ];
  for (const args of errors) {
    const done = decide(dir, ...args);
    assert.equal(done.status, 1, `${args.join(' ')}: ${done.stderr}`);
    assert.match(done.stderr, /^sl-profile: /);
  }
  assert.deepEqual(onDisk(dir), good);
});
