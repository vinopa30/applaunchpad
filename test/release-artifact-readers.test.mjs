import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readManifest } from '../lib/release/aab-manifest.mjs';
import { readPlist } from '../lib/release/plist.mjs';
import { openZip } from '../lib/release/zip.mjs';
import { makeZip, manifest, xmlPlist } from './fixtures/release/make.mjs';
import { tmpDir } from './helpers.mjs';

test('a zip is listed and read, also with 64-bit sizes', () => {
  for (const wide of [false, true]) {
    const file = makeZip(path.join(tmpDir(), 'a.zip'), { 'a/b.txt': 'hello hello hello', 'c.txt': '' }, { wide });
    const zip = openZip(file);
    assert.deepEqual(zip.entries.map((e) => [e.name, e.size]), [['a/b.txt', 17], ['c.txt', 0]]);
    assert.equal(zip.read('a/b.txt').toString(), 'hello hello hello');
    assert.throws(() => zip.read('nope'), /holds no nope/);
    zip.close();
  }
  const huge = openZip(makeZip(path.join(tmpDir(), 'b.zip'), { big: 'x' }, { sizes: { big: { size: 5e9, packed: 3e9 } } }));
  assert.deepEqual([huge.entries[0].size, huge.entries[0].packed], [5e9, 3e9]);
  huge.close();
});

test('a file that is no zip, or a cut-off one, is refused in words', () => {
  const dir = tmpDir();
  const file = makeZip(path.join(dir, 'a.zip'), { a: 'x'.repeat(500) });
  const data = readFileSync(file);
  writeFileSync(path.join(dir, 'cut.zip'), data.subarray(0, data.length - 30));
  writeFileSync(path.join(dir, 'text.zip'), 'not a zip');
  for (const name of ['cut.zip', 'text.zip']) assert.throws(() => openZip(path.join(dir, name)), /not a zip/);
});

// written by Python's plistlib, so that the reader is not tested only against our own writer
const BINARY = 'YnBsaXN0MDDZAQIDBAUGBwgJCgsMDQ4PEBEUU0JpZ18QEkNGQnVuZGxlSWRlbnRpZmllcl8QGkNGQnVuZGxlU2hvcnRWZXJzaW9uU3RyaW5nXxAPQ0ZCdW5kbGVWZXJzaW9uXxAdSVRTQXBwVXNlc05vbkV4ZW1wdEVuY3J5cHRpb25UTG9uZ1RSZWFsXlVJRGV2aWNlRmFtaWx5U1VuaRMAAAABKgXyAF8QEmNvbS5leGFtcGxlLnNhbXBsZVUxLjIuMFE3CF8QFHh4eHh4eHh4eHh4eHh4eHh4eHh4Iz/4AAAAAAAAohITEAEQAmMAWgBvAOsIGx80UWODiI2coKm+xMbH3ufq7O4AAAAAAAABAQAAAAAAAAAVAAAAAAAAAAAAAAAAAAAA9Q==';

test('a binary property list is read', () => {
  assert.deepEqual(readPlist(Buffer.from(BINARY, 'base64')), {
    Big: 5000000000, CFBundleIdentifier: 'com.example.sample', CFBundleShortVersionString: '1.2.0', CFBundleVersion: '7',
    ITSAppUsesNonExemptEncryption: false, Long: 'x'.repeat(20), Real: 1.5, UIDeviceFamily: [1, 2], Uni: 'Zoë',
  });
  const cut = Buffer.from(BINARY, 'base64').subarray(0, 120);
  assert.throws(() => readPlist(cut), /damaged|cut off/);
});

test('an XML property list is read, with its comments, entities and empty values', () => {
  const text = '<?xml version="1.0"?><plist version="1.0"><!-- <dict> --><dict><key>A &amp; B</key><string>x &lt;&#121;&gt;</string>'
    + '<key>none</key><string/><key>list</key><array><true/><integer>-3</integer><dict/></array></dict></plist>';
  assert.deepEqual(readPlist(Buffer.from(text)), { 'A & B': 'x <y>', none: '', list: [true, -3, {}] });
  assert.deepEqual(readPlist(Buffer.from(xmlPlist({ a: [1, { b: false }] }))), { a: [1, { b: false }] });
  for (const bad of ['', 'hello', '<plist><dict><key>a</key></dict></plist>', '<plist><dict>']) assert.throws(() => readPlist(Buffer.from(bad)), /not readable/);
});

test('an app bundle manifest is read from its text or its compiled values', () => {
  const same = { package: 'com.example.sample', versionCode: 7, versionName: '1.2.0', targetSdk: 36, debuggable: false };
  assert.deepEqual(readManifest(manifest()), same);
  assert.deepEqual(readManifest(manifest({ how: 'compiled' })), same);
  assert.equal(readManifest(manifest({ how: 'compiled', debuggable: true })).debuggable, true);
  assert.equal(readManifest(manifest({ nameHow: 'ref' })).versionName, null);
  assert.equal(readManifest(manifest({ target: null })).targetSdk, null);
  assert.throws(() => readManifest(Buffer.from('<manifest/>')), /damaged|does not hold/);
});
