// Rules that hold for every part, read from the code itself, so that a new part cannot quietly skip one.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// what the toolkit itself runs: not the code it puts into an app, a site or a page
const code = ['lib', 'bin', 'desk', 'review'].flatMap((dir) => readdirSync(path.join(ROOT, dir), { recursive: true })
  .filter((f) => f.endsWith('.mjs')).map((f) => `${dir}/${f}`)).filter((f) => f !== 'lib/site/assets/count.mjs').sort();

// without comments, so that a sentence about a thing is not taken for the thing
const source = (file) => readFileSync(path.join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
const using = (pattern) => code.filter((file) => pattern.test(source(file)));

test('only the desk page marks for the owner', () => {
  assert.deepEqual(using(/\bmarkAsk\b/), ['desk/server.mjs', 'lib/desk.mjs']);
  // nor does anything else write the file the marks are in
  assert.deepEqual(using(/deskPaths\([^)]*\)\.decisions/), ['lib/desk.mjs']);
});

test('only the shared connection and the sign-ins reach the network', () => {
  const network = /(?<![.\w])fetch\s*\(|globalThis\.fetch|from 'node:(https|net|tls)'|from 'undici'|\bhttp\.(request|get)\(/;
  assert.deepEqual(using(network).filter((f) => f !== 'lib/browser-window.mjs'), []);
  assert.deepEqual(using(/fetchImpl = fetch/), ['lib/remote.mjs', 'lib/stats/collect-appleads.mjs', 'lib/store-auth.mjs']);
  // that one asks its own Chrome, on this machine
  assert.deepEqual(source('lib/browser-window.mjs').match(/fetch\(.[a-z]+:\/\/[\d.]+:/g), ['fetch(`http://127.0.0.1:']);
});

test('nothing sends anything for review: that button is the owner\'s', () => {
  assert.deepEqual(using(/submitted['"]?\s*:\s*true|submit_beta_review['"]?\s*:\s*['"]?true|submit_for_review['"]?\s*:\s*['"]?true/), []);
  for (const file of ['fastlane/Fastfile', 'fastlane/release/fastlane/Fastfile']) assert.doesNotMatch(readFileSync(path.join(ROOT, file), 'utf8'), /^[^#\n]*submit_[a-z_]*review: true/m, file);
});

test('nothing switches an app to live', () => {
  assert.deepEqual(using(/\blive(\.\w+|\[[^\]]+\])\s*=(?!=)/), []);
});

test('the Keychain is read in one place only', () => {
  assert.deepEqual(using(/find-generic-password/), ['lib/keys.mjs']);
});
