// The kit's React part is proven by the sample app on a simulator; what can run here is its link reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = fileURLToPath(new URL('../adapters/expo/kit/', import.meta.url));
// Node runs TypeScript as it is from 22.18 on
const skip = !process.features.typescript && 'this Node does not run TypeScript';

test('the link gives scene, time, interface and settings', { skip }, async () => {
  const { readLink } = await import('../adapters/expo/kit/src/link.ts');
  assert.deepEqual(readLink('myapp://storeshoot?scene=first%20level&t=1.5&interface=off&settings=%7B%22level%22%3A3%7D'), {
    scene: 'first level', t: 1.5, interface: 'off', settings: { level: 3 }, control: null,
  });
  assert.deepEqual(readLink('myapp://storeshoot?scene=a&t=-1&settings=%5B1%5D'), {
    scene: 'a', t: 0, interface: 'on', settings: {}, control: null,
  });
  for (const other of [null, 'myapp://', 'myapp://profile?scene=a', 'https://example.com/storeshoot?scene=a']) {
    assert.equal(readLink(other), null, String(other));
  }
});

test('a link cannot point the app at another machine', { skip }, async () => {
  const { readLink } = await import('../adapters/expo/kit/src/link.ts');
  const control = (url) => readLink(`myapp://storeshoot?control=${encodeURIComponent(url)}`).control;
  assert.equal(control('http://localhost:5123/ab12'), 'http://localhost:5123/ab12');
  for (const url of ['http://example.com:80/a', 'http://localhost:80@example.com/a', 'http://localhost.example.com:80/a', 'https://localhost:1/a/../b']) {
    assert.equal(control(url), null, url);
  }
});

test('without the flag the plugin leaves the app alone', () => {
  const require = createRequire(import.meta.url);
  // the plugin needs Expo only when it runs, and there is no Expo here
  const source = readFileSync(path.join(KIT, 'app.plugin.js'), 'utf8');
  const load = (flag) => {
    const seen = [];
    const module = { exports: null };
    const change = { withAndroidManifest: (config, act) => { seen.push(act); return config; } };
    new Function('require', 'module', 'process', source)((name) => (name === 'expo/config-plugins' ? change : require(name)), module, { env: { EXPO_PUBLIC_STORESHOOT: flag } });
    module.exports({ name: 'x' });
    return seen;
  };
  assert.equal(load(undefined).length, 0);
  const [act] = load('1');
  const found = act({ modResults: { manifest: { application: [{ $: {} }] } } });
  assert.equal(found.modResults.manifest.application[0].$['android:usesCleartextTraffic'], 'true');
});
