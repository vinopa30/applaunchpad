import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRound } from '../lib/release/build.mjs';
import { checkAab, checkIpa, checkRound } from '../lib/release/check.mjs';
import { openRound, startRound } from '../lib/release/round.mjs';
import { setVersions } from '../lib/release/version.mjs';
import { RELEASE, makeApp, readProfile } from './fixtures/release/app.mjs';
import { makeAab, makeIpa, xmlPlist } from './fixtures/release/make.mjs';
import { tmpDir } from './helpers.mjs';

const WANT = { version: '1.2.0', build: '7', id: 'com.example.sample' };
const by = (lines, result) => lines.filter((l) => l.result === result).map((l) => l.id);
const ipa = (options) => checkIpa(makeIpa(path.join(tmpDir(), 'a.ipa'), options), WANT);
const aab = (options) => checkAab(makeAab(path.join(tmpDir(), 'a.aab'), options), WANT);

test('a good .ipa passes, and each fault in one is found', () => {
  assert.deepEqual(by(ipa(), 'failed'), []);
  assert.equal(ipa().length, 8);
  const faults = {
    'apple.version': { version: '1.1.0' },
    'apple.build': { build: '6' },
    'apple.id': { id: 'com.example.other' },
    'apple.privacy': { privacy: false },
    'apple.export': { info: { ITSAppUsesNonExemptEncryption: undefined } },
    'apple.signed': { signed: false },
    'apple.size': { sizes: { 'Payload/Sample.app/Assets.car': { size: 5 * 2 ** 30, packed: 1 } }, more: { 'Payload/Sample.app/Assets.car': 'x' } },
    'apple.program': { info: { CFBundleExecutable: 'Gone' } },
    'apple.opens': { more: { 'Payload/Two.app/Info.plist': xmlPlist({}) } },
  };
  for (const [id, options] of Object.entries(faults)) assert.deepEqual(by(ipa(options), 'failed'), [id]);
  assert.deepEqual(by(ipa({ info: { ITSAppUsesNonExemptEncryption: true } }), 'not-checked'), ['apple.export']);
  assert.deepEqual(by(ipa({ sizes: { 'Payload/Sample.app/Sample': { size: 600 * 2 ** 20, packed: 1 } } }), 'not-checked'), ['apple.program']);
});

test('a good .aab passes, and each fault in one is found', () => {
  assert.deepEqual(by(aab(), 'failed'), []);
  const big = (mb) => ({ size: mb * 2 ** 20, packed: mb * 2 ** 20 });
  const faults = {
    'play.version': { nameHow: 'ref' },
    'play.build': { build: 6 },
    'play.id': { id: 'com.example.other' },
    'play.target': { target: 35 },
    'play.debug': { debuggable: true },
    'play.signed': { signed: false },
    'play.size': { more: { 'base/assets/a': 'x' }, sizes: { 'base/assets/a': big(501) } },
  };
  for (const [id, options] of Object.entries(faults)) assert.deepEqual(by(aab(options), 'failed'), [id]);
  assert.deepEqual(by(aab({ target: null }), 'failed'), ['play.target']);
});

test('the download size counts one processor, and an asset pack by its own limit', () => {
  const size = { size: 300 * 2 ** 20, packed: 300 * 2 ** 20 };
  const two = aab({ more: { 'base/lib/x86_64/b.so': 'x' }, sizes: { 'base/lib/arm64-v8a/libsample.so': size, 'base/lib/x86_64/b.so': size } });
  assert.deepEqual([by(two, 'failed'), by(two, 'not-checked')], [[], ['play.size.warning']]);
  const pack = aab({ more: { 'levels/manifest/AndroidManifest.xml': 'x', 'levels/assets/a': 'x' }, sizes: { 'levels/assets/a': { size: 2 ** 30, packed: 2 ** 30 } } });
  assert.ok(by(pack, 'passed').includes('play.size.levels'));
});

async function built(change) {
  const dir = makeApp({ change: (p) => { p.release = { ...RELEASE, ...change }; } });
  const profile = readProfile(dir);
  const { round } = startRound(dir, profile, { commit: 'HEAD', version: '1.2.0' });
  setVersions(dir, profile, round, { check: true });
  setVersions(dir, profile, openRound(dir));
  await buildRound(dir, profile, openRound(dir));
  return { dir, profile };
}

test('a device that is not there is "not checked", and a failing one fails the release', async () => {
  const { dir, profile } = await built({
    devices: [
      { name: 'Good', check: 'test "$SL_VERSION" = 1.2.0 && test -f "$SL_ARTIFACT_PLAY"' },
      { name: 'No tool', check: 'no-such-tool-here start' },
      { name: 'Unplugged', check: 'echo "error: no devices/emulators found" >&2; exit 1' },
      { name: 'Busy', check: 'exit 69' },
    ],
    selfCheck: 'true',
  });
  const good = await checkRound(dir, profile, openRound(dir), { today: '2027-01-01' });
  assert.equal(good.ok, true);
  assert.deepEqual(good.lines.filter((l) => l.id.startsWith('device')).map((l) => l.result), ['passed', 'not-checked', 'not-checked', 'not-checked', 'passed']);
  profile.release.devices = [{ name: 'Crash', check: 'echo "did not start"; exit 1' }, { name: 'Slow', check: 'sleep 20' }];
  const bad = await checkRound(dir, profile, openRound(dir), { today: '2027-06-01', minutes: 0.01 });
  assert.equal(bad.ok, false);
  assert.deepEqual(by(bad.lines, 'failed'), ['device.1', 'device.2']);
  assert.match(bad.lines.find((l) => l.id === 'device.1').text, /did not start/);
  assert.match(bad.lines.find((l) => l.id === 'facts').text, /play-target-level/);
  profile.release.devices = [];
  assert.ok(by((await checkRound(dir, profile, openRound(dir), { today: '2027-01-01' })).lines, 'not-checked').includes('device'));
});

test('a file changed after the build, or one that is no build, fails', async () => {
  const { dir, profile } = await built({ devices: [] });
  writeFileSync(path.join(dir, 'out/app.aab'), 'something else');
  const result = await checkRound(dir, profile, openRound(dir), { today: '2027-01-01' });
  assert.deepEqual(by(result.lines, 'failed'), ['play.file']);
  const round = openRound(dir);
  assert.equal(round.data.check.ok, false);
  assert.throws(() => checkAab(makeIpa(path.join(tmpDir(), 'x.aab')), WANT), /holds no base\/manifest/);
});
