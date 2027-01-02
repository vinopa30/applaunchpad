import assert from 'node:assert/strict';
import { copyFileSync, linkSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkKeystores } from '../lib/upkeep/keystores.mjs';
import { makeApp } from './fixtures/upkeep/app.mjs';
import { tmpDir } from './helpers.mjs';

const SECRET = 'FAKE-store-pass-51c2';
const at = (p) => fileURLToPath(new URL(p, import.meta.url));

function setUp({ tool = {}, store = {}, upkeep = {}, sample = false, security = {} } = {}) {
  const dir = tmpDir();
  const bin = path.join(dir, 'bin');
  for (const d of ['bin', 'keys', 'copy']) mkdirSync(path.join(dir, d));
  copyFileSync(at('./fixtures/fake-bin/security'), path.join(bin, 'security'));
  copyFileSync(at('./fixtures/upkeep/keytool'), path.join(bin, 'keytool'));
  const record = path.join(dir, 'keytool.jsonl');
  const asked = path.join(dir, 'security.jsonl');
  writeFileSync(record, '');
  writeFileSync(asked, '');
  writeFileSync(path.join(bin, 'fake.json'), JSON.stringify({ record: asked, secret: SECRET, ...security }));
  writeFileSync(path.join(bin, 'keytool.json'), JSON.stringify({ record, password: SECRET, alias: 'upload', ...tool }));
  const file = path.join(dir, 'keys', 'upload.jks');
  const backup = path.join(dir, 'copy', 'upload.jks');
  writeFileSync(file, 'key store bytes');
  writeFileSync(backup, 'key store bytes');
  const app = makeApp({ sample, upkeep: { playSigning: { held: true, on: '2027-01-01' }, keystores: [{ what: 'Upload key', file, backup, alias: 'upload', keychain: 'sample-pass', ...store }], ...upkeep } });
  const check = async () => {
    const result = await checkKeystores(app.dir, app.profile, { securityBin: path.join(bin, 'security'), keytoolBin: path.join(bin, 'keytool') });
    const lines = Object.fromEntries((result.stores[0]?.lines ?? []).map((l) => [l.check, l]));
    return { result, lines };
  };
  return { dir, file, backup, record, asked, check };
}

test('a safe key: both files, same bytes, and the password opens it without being shown anywhere', async () => {
  const { dir, file, record, check } = setUp();
  const before = [readdirSync(path.join(dir, 'keys')), statSync(file).mtimeMs];
  const { result, lines } = await check();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(lines.password.state, 'ok');
  assert.match(lines.place.says, /same disk/);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(SECRET));
  const call = JSON.parse(readFileSync(record, 'utf8'));
  assert.doesNotMatch(JSON.stringify(call), new RegExp(SECRET), 'neither the arguments nor the environment hold it');
  assert.ok(call.args.includes('-list') && !call.args.some((a) => /import|delete|gen|change|storepasswd/.test(a)));
  assert.throws(() => statSync(call.args[call.args.indexOf('-storepass:file') + 1]), /ENOENT/);
  assert.deepEqual([readdirSync(path.join(dir, 'keys')), statSync(file).mtimeMs], before);
});

test('a wrong password, a missing key and a broken tool are told apart, and nothing keytool said gets out', async () => {
  const cases = [
    [{ tool: { password: 'other' } }, 'problem', /does not open it/],
    [{ tool: { alias: 'other' } }, 'problem', /named in the profile is not in it/],
    [{ tool: { say: 'Unable to locate a Java Runtime.' } }, 'not known', /no Java/],
    [{ tool: { say: 'something else' } }, 'not known', /could not open the file/],
    [{ security: { securityExit: 44 } }, 'problem', /could not be read back/],
  ];
  for (const [options, state, says] of cases) {
    const { result, lines } = await setUp(options).check();
    assert.equal(lines.password.state, state);
    assert.match(lines.password.says, says);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(SECRET));
  }
});

test('a second copy that is no safety is called out', async () => {
  const other = setUp();
  writeFileSync(other.backup, 'another key');
  assert.match((await other.check()).lines.copies.says, /differs/);

  const linked = setUp({ store: { backup: 'linked.jks' } });
  const dir = tmpDir();
  linkSync(linked.file, path.join(dir, 'linked.jks'));
  const hard = setUp({ store: { file: linked.file, backup: path.join(dir, 'linked.jks') } });
  assert.match((await hard.check()).lines.copies.says, /same file under another name/);

  const near = setUp();
  const beside = path.join(path.dirname(near.file), 'upload-copy.jks');
  copyFileSync(near.file, beside);
  const same = setUp({ store: { file: near.file, backup: beside } });
  assert.equal((await same.check()).lines.place.state, 'problem');

  const repo = setUp();
  mkdirSync(path.join(repo.dir, 'copy', '.git'));
  assert.match((await repo.check()).lines['second copy'].says, /inside a git repository/);

  const gone = setUp({ store: { backup: '/nowhere/upload.jks' } });
  const { lines, result } = await gone.check();
  assert.equal(lines['second copy'].state, 'problem');
  assert.equal(lines.password.state, 'ok', 'the key store itself is still tried');
  assert.equal(result.ok, false);
});

test('a sample never asks the Keychain; nothing named and nothing said are not "ok"', async () => {
  const sample = setUp({ sample: true });
  const { lines, result } = await sample.check();
  assert.equal(lines.password.state, 'not known');
  assert.equal(readFileSync(sample.asked, 'utf8'), '');
  assert.equal(result.ok, false);
  const none = (await setUp({ upkeep: { keystores: undefined, playSigning: undefined } }).check()).result;
  assert.deepEqual([none.ok, none.signing.state], [false, 'not known']);
  const own = (await setUp({ upkeep: { playSigning: { held: false, on: '2027-01-01' } } }).check()).result;
  assert.match(own.signing.says, /never be updated again/);
  await assert.rejects(setUp({ store: { keychain: '' } }).check(), /upkeep\.keystores\[0\] needs "keychain"/);
});
