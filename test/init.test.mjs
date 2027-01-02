import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDetect } from '../lib/adapter.mjs';
import { detectCommands, initDetect, initWrite } from '../lib/init.mjs';
import { appPaths } from '../lib/paths.mjs';
import { findApp, loadRegistry } from '../lib/profile.mjs';
import { validate } from '../lib/schema.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'sl-init.mjs');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'unity');

// Every test gets its own registry, so the toolkit's real one is never touched.
function freshRegistry() {
  const file = path.join(tmpDir(), 'projects.json');
  process.env.STORELAUNCH_REGISTRY = file;
  return file;
}

function sampleApp(kind) {
  const dir = tmpDir();
  copyFileSync(path.join(ROOT, 'sample', 'template', `build-settings.${kind}.json`), path.join(dir, 'build-settings.json'));
  return dir;
}

const confirmation = (more = {}) => ({
  devices: { apple: ['phone', 'tablet'], play: ['phone', 'tablet'] },
  mainTarget: 'phone',
  confirmedOn: '2027-01-02',
  name: 'Sample App',
  storeNames: { apple: 'Sample App', play: 'Sample App' },
  ids: { bundleId: 'com.example.sampleapp', packageName: 'com.example.sampleapp' },
  brand: {
    fonts: { caption: '/System/Library/Fonts/Supplemental/Arial.ttf' },
    colours: { background: '#14382c', text: '#ffffff', accent: '#ffd54a' },
  },
  iconPath: 'art/icon.png',
  genre: 'puzzle',
  description: 'A small puzzle game.',
  ...more,
});

const detected = (kind = 'phone') => {
  const dir = sampleApp(kind);
  initDetect(dir, detectCommands({ adapter: 'sample' }));
  return dir;
};

const nothingWritten = (dir, registry) => {
  assert.equal(existsSync(appPaths(dir).profile), false);
  assert.equal(existsSync(appPaths(dir).scenes), false);
  assert.equal(existsSync(path.join(dir, '.gitignore')), false);
  assert.equal(existsSync(registry), false);
};

const profileOf = (dir) => JSON.parse(readFileSync(appPaths(dir).profile, 'utf8'));

test('the phone-first sample is detected and proposed as phone', () => {
  freshRegistry();
  const dir = sampleApp('phone');
  const out = initDetect(dir, detectCommands({ adapter: 'sample' }));
  assert.equal(out.proposal.mainTarget, 'phone');
  assert.deepEqual(out.proposal.devices, { apple: ['phone', 'tablet'], play: ['phone', 'tablet'] });
  assert.equal(out.proposal.orientation, 'portrait');
  assert.equal(out.proposal.layoutSize, '390x844');
  assert.ok(out.proposal.why.some((line) => /390x844/.test(line) && /phone/.test(line)));
  assert.ok(out.questions.length > 0);
  assert.equal(out.proposal.slots[0].device, 'phone');
  assert.equal(out.adapter.name, 'sample');
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'store', 'init-proposal.json'), 'utf8')), out);
  assert.equal(existsSync(appPaths(dir).profile), false);
});

test('the tablet-first sample is proposed as tablet, tablet slots first', () => {
  freshRegistry();
  const out = initDetect(sampleApp('tablet'), detectCommands({ adapter: 'sample' }));
  assert.equal(out.proposal.mainTarget, 'tablet');
  assert.deepEqual(out.proposal.devices, { apple: ['tablet'], play: ['tablet', 'phone'] });
  assert.equal(out.proposal.slots[0].device, 'tablet');
  assert.ok(out.proposal.why.some((line) => /Apple/.test(line) && /tablet/.test(line)));
  assert.ok(out.proposal.notes.some((n) => n.store === 'apple' && n.device === 'phone'));
});

test('the Unity fixtures are proposed as tablet and as phone', () => {
  freshRegistry();
  for (const [name, main] of [['tablet-landscape', 'tablet'], ['phone-and-tablet', 'phone']]) {
    const dir = tmpDir();
    const commands = detectCommands({ adapter: 'unity', project: path.join(FIXTURES, name), appDir: dir });
    const out = initDetect(dir, commands);
    assert.equal(out.proposal.mainTarget, main, name);
    // the command kept for the profile still finds the project when run from the app folder
    assert.deepEqual(runDetect(dir, out.adapter.detect), out.detected);
    assert.match(out.adapter.shoot, /adapters\/unity\/shoot\.mjs'$/);
  }
});

// A detect command that prints whatever the test gives it.
function printing(found) {
  const dir = tmpDir();
  writeFileSync(path.join(dir, 'found.json'), JSON.stringify(found));
  return { dir, commands: detectCommands({ detect: 'cat found.json #' }) };
}
const build = (more) => ({
  apple: ['phone', 'tablet'], play: ['phone', 'tablet'], orientation: 'landscape', layoutSize: null, notes: [], ...more,
});

test('with nothing to go on the tie goes to phone, and says so', () => {
  const { dir, commands } = printing(build());
  const out = initDetect(dir, commands);
  assert.equal(out.proposal.mainTarget, 'phone');
  assert.ok(out.proposal.why.some((line) => /tie|nothing/i.test(line)));
});

test('the shape of the layout alone picks tablet when both stores allow both', () => {
  for (const [layoutSize, main] of [['1366x1024', 'tablet'], ['1280x800', 'tablet'], ['1920x1080', 'phone']]) {
    const { dir, commands } = printing(build({ layoutSize }));
    assert.equal(initDetect(dir, commands).proposal.mainTarget, main, layoutSize);
  }
});

test('a store limited to one device outranks the shape of the layout, and both are written out', () => {
  const { dir, commands } = printing(build({ apple: ['tablet'], layoutSize: '1920x1080' }));
  const out = initDetect(dir, commands);
  assert.equal(out.proposal.mainTarget, 'tablet');
  assert.ok(out.proposal.why.some((line) => /1920x1080/.test(line) && /phone/.test(line)));
  assert.ok(out.proposal.why.some((line) => /Apple/.test(line)));
});

test('detect output that is not what the contract says is refused', () => {
  const { dir, commands } = printing(build({ orientation: 'sideways' }));
  assert.throws(() => initDetect(dir, commands), /orientation/);
  assert.equal(existsSync(path.join(dir, 'store')), false);
});

test('write creates a valid profile with honest empties and registers the app', () => {
  const registry = freshRegistry();
  const dir = detected();
  const out = initWrite(dir, confirmation());
  const profile = profileOf(dir);
  assert.deepEqual(validate('profile', profile), { ok: true, problems: [] });
  assert.deepEqual(profile.devices, {
    apple: ['phone', 'tablet'], play: ['phone', 'tablet'], mainTarget: 'phone', confirmedOn: '2027-01-02',
  });
  assert.equal(profile.orientation, 'portrait');
  assert.match(profile.adapter.detect, /sample\/app\/detect\.mjs/);
  assert.match(profile.adapter.shoot, /sample\/app\/shoot\.mjs/);
  assert.deepEqual(profile.price, { amount: null, currency: 'USD', decidedOn: null, products: [] });
  assert.deepEqual(profile.audience, { appleKids: null, playTargetAges: null, decidedOn: null });
  assert.deepEqual(profile.links, { privacy: null, support: null, marketing: null });
  assert.deepEqual(Object.values(profile.accounts), [null, null, null, null, null]);
  assert.deepEqual(profile.keychain, { appleKey: null, playServiceAccount: null });
  assert.equal(profile.spendCap, null);
  assert.deepEqual(profile.live, { push: false, browser: false });
  assert.deepEqual(profile.locales, ['en-US']);
  assert.deepEqual(profile.audio, { music: [], voice: [] });
  assert.equal('mainTarget' in profile, false);
  assert.equal('confirmedOn' in profile, false);
  assert.deepEqual(loadRegistry().apps, [{ name: 'Sample App', dir }]);
  assert.equal(findApp(dir).name, 'Sample App');
  assert.ok(existsSync(registry));
  assert.deepEqual(JSON.parse(readFileSync(appPaths(dir).scenes, 'utf8')), []);
  assert.equal(readFileSync(path.join(dir, '.gitignore'), 'utf8'),
    'store/runs/*/shoot/\nstore/runs/*/cuts/\nstore/library/*\n!store/library/library.json\n');
  // art/icon.png is not there yet
  assert.ok(out.warnings.some((w) => /art\/icon\.png/.test(w)));
});

test('a second write on the same folder refuses to overwrite', () => {
  freshRegistry();
  const dir = detected();
  initWrite(dir, confirmation());
  const before = readFileSync(appPaths(dir).profile, 'utf8');
  assert.throws(() => initWrite(dir, confirmation({ name: 'Other' })), /already.*profile\.json|profile\.json.*already/);
  assert.equal(readFileSync(appPaths(dir).profile, 'utf8'), before);
  assert.equal(loadRegistry().apps[0].name, 'Sample App');
});

test('write without a proposal or a whole confirmation fails and writes nothing', () => {
  const registry = freshRegistry();
  const bare = sampleApp('phone');
  assert.throws(() => initWrite(bare, confirmation()), /sl-init detect/);
  nothingWritten(bare, registry);

  const dir = detected();
  assert.throws(() => initWrite(dir, undefined), /confirmation/);
  for (const key of ['devices', 'mainTarget', 'confirmedOn']) {
    const partial = confirmation();
    delete partial[key];
    assert.throws(() => initWrite(dir, partial), new RegExp(key));
    nothingWritten(dir, registry);
  }
  assert.throws(() => initWrite(dir, confirmation({ devices: { apple: ['phone'] } })), /devices\.play/);
  assert.throws(() => initWrite(dir, confirmation({
    devices: { apple: ['tablet'], play: ['tablet'] },
  })), /main target.*phone/);
  assert.throws(() => initWrite(dir, confirmation({ confirmedOn: '2027-02-30' })), /confirmedOn/);
  assert.throws(() => initWrite(dir, confirmation({ live: { push: true } })), /live/);
  nothingWritten(dir, registry);
});

test('values nobody gave are all named, not invented', () => {
  const registry = freshRegistry();
  const dir = detected();
  const short = confirmation({ brand: { colours: { background: '#000000' } } });
  delete short.iconPath;
  delete short.ids;
  assert.throws(() => initWrite(dir, short), (err) => {
    for (const field of ['ids.bundleId', 'ids.packageName', 'brand.fonts.caption',
      'brand.colours.text', 'brand.colours.accent', 'iconPath']) {
      assert.ok(err.message.includes(field), `${field} in ${err.message}`);
    }
    assert.ok(!err.message.includes('brand.colours.background'));
    return true;
  });
  nothingWritten(dir, registry);
});

test('another engine needs its shoot command from the confirmation', () => {
  freshRegistry();
  const { dir, commands } = printing(build());
  initDetect(dir, commands);
  assert.throws(() => initWrite(dir, confirmation()), /adapter\.shoot/);
  initWrite(dir, confirmation({ adapter: { shoot: './shoot.sh' } }));
  assert.equal(profileOf(dir).adapter.name, 'custom');
  assert.equal(profileOf(dir).adapter.shoot, './shoot.sh');
});

test('narrowing the devices is written as confirmed, with a warning line', () => {
  freshRegistry();
  const dir = detected();
  const out = initWrite(dir, confirmation({ devices: { apple: ['tablet'], play: ['tablet'] }, mainTarget: 'tablet' }));
  assert.deepEqual(profileOf(dir).devices.apple, ['tablet']);
  assert.ok(out.warnings.includes('Apple: the build installs on phones while the profile confirms tablets only'));
  assert.ok(out.warnings.includes('Play: the build installs on phones while the profile confirms tablets only'));
});

test('overrides are kept, and an existing .gitignore and scene list are only added to', () => {
  freshRegistry();
  const dir = detected();
  writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\nstore/runs/*/cuts/\n!store/library/library.json');
  writeFileSync(appPaths(dir).scenes, '[{"kept": true}]');
  initWrite(dir, confirmation({
    locales: ['de-DE'], links: { support: 'https://example.com/support' }, sample: true,
  }));
  assert.equal(readFileSync(path.join(dir, '.gitignore'), 'utf8'),
    'node_modules/\nstore/runs/*/cuts/\n!store/library/library.json\n'
    + 'store/runs/*/shoot/\nstore/library/*\n!store/library/library.json\n');
  assert.equal(readFileSync(appPaths(dir).scenes, 'utf8'), '[{"kept": true}]');
  const profile = profileOf(dir);
  assert.deepEqual(profile.locales, ['de-DE']);
  assert.deepEqual(profile.links, { privacy: null, support: 'https://example.com/support', marketing: null });
  assert.equal(profile.sample, true);
});

test('the command line: detect, then write; exit 1 on a refusal and 2 on bad usage', () => {
  const registry = freshRegistry();
  const dir = sampleApp('tablet');
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input: '' });

  const found = run('detect', '--dir', dir, '--adapter', 'sample');
  assert.equal(found.status, 0, found.stderr);
  assert.equal(JSON.parse(found.stdout).proposal.mainTarget, 'tablet');

  assert.equal(run('write', '--dir', dir).status, 2);
  assert.equal(run('detect', '--dir', dir).status, 2);
  assert.equal(run('detect', '--dir', dir, '--adapter', 'godot').status, 2);
  assert.equal(run('detect', '--dir', dir, '--adapter', 'sample', '--project', dir).status, 2);
  assert.equal(run('nonsense').status, 2);

  const file = path.join(tmpDir(), 'confirm.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(confirmation({
    devices: { apple: ['tablet'], play: ['tablet'] }, mainTarget: 'tablet',
  })));
  const wrote = run('write', '--dir', dir, '--confirm', file);
  assert.equal(wrote.status, 0, wrote.stderr);
  assert.ok(JSON.parse(wrote.stdout).warnings.length > 0);
  assert.match(wrote.stderr, /sl-init: warning: Play: the build installs on phones/);
  assert.equal(loadRegistry(registry).apps.length, 1);

  const again = run('write', '--dir', dir, '--confirm', file);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /^sl-init: .*profile\.json/);

  const broken = run('write', '--dir', tmpDir(), '--confirm', path.join(dir, 'none.json'));
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /sl-init: .*confirmation/);
});

test('genre and the one-line description are asked for, required and written', () => {
  const registry = freshRegistry();
  const dir = sampleApp('phone');
  const out = initDetect(dir, detectCommands({ adapter: 'sample' }));
  assert.ok(out.questions.some((q) => /"genre"/.test(q) && /"description"/.test(q) && /confirm file/.test(q)));
  assert.throws(() => initWrite(dir, confirmation({ genre: undefined, description: '' })), /genre, description/);
  nothingWritten(dir, registry);
  const file = path.join(tmpDir(), 'confirm.json');
  writeFileSync(file, JSON.stringify(confirmation()));
  const done = spawnSync(process.execPath, [CLI, 'write', '--confirm', file, '--dir', dir], { encoding: 'utf8', env: process.env });
  assert.equal(done.status, 0, done.stderr);
  assert.equal(profileOf(dir).genre, 'puzzle');
  assert.equal(profileOf(dir).description, 'A small puzzle game.');
});

test('an Expo app is read with the expo adapter, and without its own block a warning says so', () => {
  freshRegistry();
  const dir = tmpDir();
  copyFileSync(path.join(ROOT, 'test', 'fixtures', 'expo', 'phone-only', 'app.json'), path.join(dir, 'app.json'));
  const out = initDetect(dir, detectCommands({ adapter: 'expo' }));
  assert.deepEqual(out.proposal.devices, { apple: ['phone'], play: ['phone', 'tablet'] });
  assert.equal(out.proposal.mainTarget, 'phone');
  assert.match(out.adapter.shoot, /adapters\/expo\/shoot\.mjs'$/);
  const devices = { apple: ['phone'], play: ['phone', 'tablet'] };
  const { warnings } = initWrite(dir, confirmation({ devices }));
  assert.ok(warnings.some((w) => /adapter\.expo block/.test(w)));
  const other = tmpDir();
  copyFileSync(path.join(dir, 'app.json'), path.join(other, 'app.json'));
  initDetect(other, detectCommands({ adapter: 'expo' }));
  const given = initWrite(other, confirmation({ devices, adapter: { expo: { scheme: 'x', ios: { app: 'x.app' } } } }));
  assert.ok(!given.warnings.some((w) => /adapter\.expo/.test(w)));
});
