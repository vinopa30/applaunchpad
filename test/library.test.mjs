import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { add, check, find, missing } from '../lib/library.mjs';
import { appPaths } from '../lib/paths.mjs';
import { validate } from '../lib/schema.mjs';
import { makeFrames, makePng, tmpDir } from './helpers.mjs';

const CLI = fileURLToPath(new URL('../bin/sl-library.mjs', import.meta.url));

async function still(colour = '#202830', name = 'still.png') {
  return makePng(path.join(tmpDir(), name), { w: 40, h: 20, bg: colour });
}

const base = (file, more = {}) => ({
  file, kind: 'still', scene: 'reef', size: '40x20', interface: 'off',
  tags: ['master', 'wide'], run: '2027-01-01-a', today: '2027-01-01', ...more,
});

const manifest = (app) => JSON.parse(readFileSync(appPaths(app).libraryManifest, 'utf8'));
const stored = (app, entry) => path.join(appPaths(app).library, entry.path);

test('add copies the file and find gets it back by shape and tag', async () => {
  const app = tmpDir();
  const file = await still();
  const entry = add(app, base(file));
  assert.deepEqual(readFileSync(stored(app, entry)), readFileSync(file));
  assert.ok(!path.isAbsolute(entry.path));
  assert.equal(entry.addedOn, '2027-01-01');
  assert.ok(!('seconds' in entry));
  assert.equal(validate('library', manifest(app)).ok, true);

  assert.deepEqual(find(app, { kind: 'still', size: '40x20', interface: 'off', tags: ['wide'] }), [entry]);
  assert.deepEqual(find(app, { tags: ['wide', 'master'] }), [entry]);
  assert.deepEqual(find(app), [entry]);
  assert.deepEqual(find(app, { tags: ['wide', 'nope'] }), []);
  assert.deepEqual(find(app, { kind: 'cut' }), []);
  assert.deepEqual(find(app, { size: '20x40' }), []);
  assert.deepEqual(find(app, { interface: 'on' }), []);
});

test('a frames folder is copied whole', async () => {
  const app = tmpDir();
  const frames = path.join(tmpDir(), 'frames');
  await makeFrames(frames, { w: 16, h: 16, count: 3 });
  writeFileSync(path.join(frames, '.DS_Store'), 'x');
  const entry = add(app, base(frames, { kind: 'frames', size: '16x16', seconds: 0.1 }));
  assert.equal(entry.seconds, 0.1);
  assert.ok(statSync(stored(app, entry)).isDirectory());
  assert.deepEqual(readdirSync(stored(app, entry)).sort(), ['00001.png', '00002.png', '00003.png']);
  assert.deepEqual(check(app), { missingFiles: [], unlisted: [] });
});

test('adding the same source twice gives one entry and the newer copy', async () => {
  const app = tmpDir();
  const first = add(app, base(await still('#000000')));
  const newer = await still('#ffffff');
  const second = add(app, base(newer, { tags: ['new'], today: '2027-01-02' }));
  assert.equal(second.id, first.id);
  assert.deepEqual(manifest(app).items, [second]);
  assert.deepEqual(readFileSync(stored(app, second)), readFileSync(newer));
  assert.deepEqual(check(app), { missingFiles: [], unlisted: [] });
});

test('a replaced frames folder keeps no old frames, and a changed type leaves no old copy', async () => {
  const app = tmpDir();
  const long = path.join(tmpDir(), 'long');
  await makeFrames(long, { w: 16, h: 16, count: 3 });
  const short = path.join(tmpDir(), 'short');
  await makeFrames(short, { w: 16, h: 16, count: 2 });
  add(app, base(long));
  assert.equal(readdirSync(stored(app, add(app, base(short)))).length, 2);
  add(app, base(await still()));
  assert.equal(manifest(app).items.length, 1);
  assert.deepEqual(check(app), { missingFiles: [], unlisted: [] });
});

test('re-adding the library copy itself keeps it', async () => {
  const app = tmpDir();
  const entry = add(app, base(await still()));
  const before = readFileSync(stored(app, entry));
  add(app, base(stored(app, entry)));
  assert.deepEqual(readFileSync(stored(app, entry)), before);
});

test('scene, size, interface and kind each make their own entry', async () => {
  const app = tmpDir();
  const file = await still();
  for (const more of [{}, { scene: 'cave' }, { size: '20x40' }, { interface: 'on' }, { kind: 'cut' }]) {
    add(app, base(file, more));
  }
  assert.equal(new Set(manifest(app).items.map((i) => i.path)).size, 5);
});

test('bad input is refused and nothing is written', async () => {
  const app = tmpDir();
  const file = await still();
  assert.throws(() => add(app, base(file, { size: 'big' })), /size/);
  assert.throws(() => add(app, base(file, { interface: 'maybe' })), /interface/);
  assert.throws(() => add(app, base(file, { run: 'x' })), /run/);
  assert.throws(() => add(app, base(file, { scene: '../../out' })), /scene/);
  assert.throws(() => add(app, base(path.join(app, 'none.png'))), /no file/);
  const empty = tmpDir();
  assert.throws(() => add(app, base(empty)), /empty/);
  assert.equal(existsSync(appPaths(app).library), false);
});

test('check lists an entry whose file is gone and a file with no entry', async () => {
  const app = tmpDir();
  assert.deepEqual(check(app), { missingFiles: [], unlisted: [] });
  const kept = add(app, base(await still()));
  const gone = add(app, base(await still(), { scene: 'cave' }));
  rmSync(stored(app, gone));
  const dir = appPaths(app).library;
  writeFileSync(path.join(dir, 'stray.png'), 'x');
  mkdirSync(path.join(dir, 'old'));
  writeFileSync(path.join(dir, 'old', '00001.png'), 'x');
  writeFileSync(path.join(dir, '.DS_Store'), 'x');
  assert.deepEqual(check(app), { missingFiles: [gone.id], unlisted: ['old', 'stray.png'] });
  assert.deepEqual(find(app), [kept], 'footage that is gone is not offered');
});

test('missing returns what has no match, so it can be shot fresh', async () => {
  const app = tmpDir();
  const entry = add(app, base(await still()));
  const have = { kind: 'still', size: '40x20', interface: 'off', tags: ['wide'] };
  const other = { kind: 'still', size: '20x40', interface: 'off' };
  assert.deepEqual(missing(app, [have, other]), [other]);
  rmSync(stored(app, entry));
  assert.deepEqual(missing(app, [have, other]), [have, other]);
});

test('a filter that is misspelt or incomplete is an error, not a match', () => {
  const app = tmpDir();
  assert.throws(() => find(app, { tag: ['wide'] }), /tag/);
  assert.throws(() => missing(app, [{ kind: 'still', interface: 'off' }]), /size/);
  assert.throws(() => missing(app, { kind: 'still' }), /list/);
});

test('the manifest is written atomically', async () => {
  const app = tmpDir();
  add(app, base(await still()));
  const file = appPaths(app).libraryManifest;
  const before = statSync(file).ino;
  add(app, base(await still(), { scene: 'cave' }));
  // a rename puts a new file in place; writing over the old one would keep its inode
  assert.notEqual(statSync(file).ino, before);
  assert.deepEqual(readdirSync(appPaths(app).library).filter((n) => n.endsWith('.tmp')), []);
});

test('a manifest that does not fit the shape is refused on every read', async () => {
  const app = tmpDir();
  const { library, libraryManifest } = appPaths(app);
  mkdirSync(library, { recursive: true });
  const file = await still();
  for (const text of ['{"items": [{}]}', 'not json']) {
    writeFileSync(libraryManifest, text);
    for (const call of [() => find(app), () => check(app), () => add(app, base(file)), () => missing(app, [])]) {
      assert.throws(call, /library/);
    }
    assert.equal(readFileSync(libraryManifest, 'utf8'), text);
  }
});

test('the command adds, finds, checks and reports what is missing', async () => {
  const app = tmpDir();
  mkdirSync(appPaths(app).store, { recursive: true });
  writeFileSync(appPaths(app).profile, '{}'); // only marks the folder as an app
  const registry = path.join(tmpDir(), 'projects.json');
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8', env: { ...process.env, STORELAUNCH_REGISTRY: registry },
  });
  const file = await still();

  const added = run('add', '--dir', app, '--file', file, '--kind', 'still', '--scene', 'reef',
    '--size', '40x20', '--interface', 'off', '--tags', 'master,wide', '--run', '2027-01-01-a', '--seconds', '2');
  assert.equal(added.status, 0, added.stderr);
  const entry = JSON.parse(added.stdout);
  assert.deepEqual([entry.seconds, entry.tags], [2, ['master', 'wide']]);

  const found = run('find', '--dir', app, '--tags', 'wide', '--kind', 'still');
  assert.deepEqual(JSON.parse(found.stdout), [entry]);

  const wanted = path.join(tmpDir(), 'wanted.json');
  const other = { kind: 'cut', size: '40x20', interface: 'off' };
  writeFileSync(wanted, JSON.stringify([other]));
  assert.deepEqual(JSON.parse(run('missing', '--dir', app, '--wanted', wanted).stdout), [other]);

  assert.deepEqual(JSON.parse(run('check', '--dir', app).stdout), { missingFiles: [], unlisted: [] });

  for (const args of [[], ['nope'], ['add', '--dir', app], ['check', '--dir', app, '--kind', 'still'],
    ['check', '--bogus'], ['missing', '--dir', app]]) {
    assert.equal(run(...args).status, 2, args.join(' '));
  }
  const failed = run('missing', '--dir', app, '--wanted', path.join(app, 'none.json'));
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^sl-library: /);
  const nowhere = run('check', '--dir', tmpDir());
  assert.equal(nowhere.status, 1);
  assert.match(nowhere.stderr, /^sl-library: no app/);
  assert.ok(statSync(CLI).mode & 0o111, 'the command is executable');
});
