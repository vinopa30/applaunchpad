import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redact, withKey } from '../lib/keys.mjs';
import { tmpDir } from './helpers.mjs';

const KEYS = new URL('../lib/keys.mjs', import.meta.url).href;
const FAKE = fileURLToPath(new URL('./fixtures/fake-bin/security', import.meta.url));
const SECRET = 'FAKE-SECRET-do-not-show-7f3a91';
const ENTRY = 'sample-key';

// Key files go to a temp folder of the test's own, so that what is left behind can be counted.
function setUp(settings = {}) {
  const dir = tmpDir();
  const temp = path.join(dir, 'temp');
  mkdirSync(temp);
  const securityBin = path.join(dir, 'security');
  copyFileSync(FAKE, securityBin);
  const record = path.join(dir, 'record.jsonl');
  writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ record, secret: SECRET, ...settings }));
  process.env.TMPDIR = temp;
  return { dir, temp, securityBin, record };
}

const listeners = () => ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit'].map((s) => process.listenerCount(s));

test('the key is in a file only its owner can read while fn runs, and gone afterwards', async () => {
  const { temp, securityBin, record } = setUp();
  const before = listeners();
  let file;
  const result = await withKey(ENTRY, async (keyFile) => {
    file = keyFile;
    assert.equal(readFileSync(keyFile, 'utf8'), SECRET);
    assert.equal(statSync(keyFile).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(keyFile)).mode & 0o777, 0o700);
    return 'done';
  }, { securityBin });
  assert.equal(result, 'done');
  assert.ok(!existsSync(path.dirname(file)));
  assert.deepEqual(readdirSync(temp), []);
  assert.deepEqual(listeners(), before);
  assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')).args, ['find-generic-password', '-s', ENTRY, '-w']);
});

test('the file and its folder are gone after fn throws or rejects', async () => {
  const { temp, securityBin } = setUp();
  const before = listeners();
  const write = (keyFile) => writeFileSync(path.join(path.dirname(keyFile), 'left.log'), SECRET);
  await assert.rejects(withKey(ENTRY, (f) => { write(f); throw new Error('sync'); }, { securityBin }), /^Error: sync$/);
  await assert.rejects(withKey(ENTRY, async (f) => { write(f); throw new Error('async'); }, { securityBin }), /^Error: async$/);
  assert.deepEqual(readdirSync(temp), []);
  assert.deepEqual(listeners(), before);
});

// A process of its own that reports its key file and then does `body`.
function hold({ temp, securityBin }, body) {
  return spawn(process.execPath, ['--input-type=module', '-e', `
    import { spawn } from 'node:child_process';
    import { withKey } from ${JSON.stringify(KEYS)};
    await withKey(${JSON.stringify(ENTRY)}, async (file, signal) => { ${body} }, { securityBin: ${JSON.stringify(securityBin)} });
  `], { env: { ...process.env, TMPDIR: temp }, stdio: ['ignore', 'pipe', 'pipe'] });
}
const ended = (child) => new Promise((resolve) => { child.once('close', (code, signal) => resolve({ code, signal })); });
const firstLine = (child) => new Promise((resolve) => {
  let text = '';
  child.stdout.on('data', (c) => { text += c; if (text.includes('\n')) resolve(text.split('\n')[0]); });
});

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  test(`the file and its folder are gone after ${signal} while fn hangs, and its child is stopped`, async () => {
    const set = setUp();
    const child = hold(set, `
      const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { signal, killSignal: 'SIGKILL' });
      kid.on('error', () => {});
      console.log(JSON.stringify({ file, kid: kid.pid }));
      await new Promise(() => { setInterval(() => {}, 1000); });`);
    const done = ended(child);
    const { file, kid } = JSON.parse(await firstLine(child));
    assert.ok(existsSync(file));
    child.kill(signal);
    assert.deepEqual(await done, { code: null, signal });
    assert.ok(!existsSync(path.dirname(file)));
    assert.deepEqual(readdirSync(set.temp), []);
    for (let i = 0; i < 50 && running(kid); i++) await new Promise((r) => { setTimeout(r, 20); });
    assert.ok(!running(kid));
  });
}

function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('the file is gone when the process exits in the middle', async () => {
  const set = setUp();
  const child = hold(set, 'console.log(file); process.exit(3);');
  const done = ended(child);
  const file = await firstLine(child);
  assert.equal((await done).code, 3);
  assert.ok(!existsSync(path.dirname(file)));
});

test('a key left by a killed process is removed by the next call; a running one is left alone', async () => {
  const { temp, securityBin } = setUp();
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  for (const pid of [gone, process.pid]) {
    mkdirSync(path.join(temp, `sl-key-${pid}-abcdef`));
    writeFileSync(path.join(temp, `sl-key-${pid}-abcdef`, 'key.json'), SECRET);
  }
  await withKey(ENTRY, () => {}, { securityBin });
  assert.deepEqual(readdirSync(temp), [`sl-key-${process.pid}-abcdef`]);
});

test('with no entry name nothing runs', async () => {
  const { record, securityBin } = setUp();
  for (const name of [null, undefined, '', ' ']) {
    await assert.rejects(withKey(name, () => assert.fail(), { securityBin }), /no key name in the profile/);
  }
  assert.ok(!existsSync(record));
});

test('a failed read names the entry and never the key', async () => {
  const cases = [[{ securityExit: 44 }, /"sample-key".*44/], [{ secret: '' }, /"sample-key" is empty/]];
  for (const [settings, wanted] of cases) {
    const { temp, securityBin } = setUp(settings);
    await assert.rejects(withKey(ENTRY, () => assert.fail(), { securityBin }), (err) => {
      assert.match(err.message, wanted);
      assert.ok(!`${err.stack}${JSON.stringify(err)}`.includes(SECRET));
      return true;
    });
    assert.deepEqual(readdirSync(temp), []);
  }
  await assert.rejects(withKey(ENTRY, () => {}, { securityBin: '/nowhere/security' }), /"sample-key" \(ENOENT\)/);
});

test('a key with line breaks, which the command prints as hex, is written as it was stored', async () => {
  const json = `{\n  "key_id": "K",\n  "key": "${SECRET}"\n}`;
  const { securityBin } = setUp({ secret: json, hex: true });
  await withKey(ENTRY, (file) => assert.equal(readFileSync(file, 'utf8'), json), { securityBin });
  // one that is only hex digits is a secret like any other
  const plain = setUp({ secret: 'abcdef0123456789' });
  await withKey(ENTRY, (file) => assert.equal(readFileSync(file, 'utf8'), 'abcdef0123456789'), { securityBin: plain.securityBin });
});

test('redact takes out the key whole and in parts', () => {
  const pem = '-----BEGIN PRIVATE KEY-----\nAAAABBBBCCCCDDDD\nEEEEFFFFGGGGHHHH\n-----END PRIVATE KEY-----\n';
  const secret = JSON.stringify({ key_id: 'KEYID12345', key: pem }, null, 2);
  const out = redact(`a ${secret} b ${pem} c EEEEFFFFGGGGHHHH d ${JSON.stringify(pem)} KEYID12345 kept`, secret);
  for (const part of ['AAAABBBB', 'EEEEFFFF', 'KEYID12345']) assert.ok(!out.includes(part), out);
  assert.match(out, /^a .* b .* c .* d .* kept$/s);
  assert.equal(redact('nothing here', secret), 'nothing here');
  assert.equal(redact('x s3 y', 's3'), 'x [key removed] y');
});
