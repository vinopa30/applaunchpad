// A small app in a git folder of its own, with a release block, for the tests of the release part.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../../helpers.mjs';

const RUN_PROFILE = fileURLToPath(new URL('../run/store/profile.json', import.meta.url));
export const MAKE = new URL('./make.mjs', import.meta.url).href;

export const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim();
export const readProfile = (dir) => JSON.parse(readFileSync(path.join(dir, 'store/profile.json'), 'utf8'));
export const writeProfile = (dir, change) => {
  const profile = readProfile(dir);
  change(profile);
  writeFileSync(path.join(dir, 'store/profile.json'), JSON.stringify(profile, null, 2));
  return profile;
};

const APP_JSON = `{
  "expo": {
    "name": "Sample", "version": "1.1.0",
    "ios": { "buildNumber": "6", "list": [1, 2] },
    "android": { "versionCode": 6 }
  }
}
`;
const BUILD = `import { readFileSync } from 'node:fs';
import { makeAab, makeIpa } from '${MAKE}';
const { expo } = JSON.parse(readFileSync('app.json', 'utf8'));
if (process.argv[2] === 'apple') makeIpa('out/app.ipa', { version: expo.version, build: expo.ios.buildNumber });
else makeAab('out/app.aab', { version: expo.version, build: expo.android.versionCode });
console.log('built');
`;
export const RELEASE = {
  versionFiles: [
    { file: 'app.json', kind: 'json', key: 'expo.version', holds: 'version', store: 'both' },
    { file: 'app.json', kind: 'json', key: 'expo.ios.buildNumber', holds: 'build', store: 'apple' },
    { file: 'app.json', kind: 'json', key: 'expo.android.versionCode', holds: 'build', store: 'play' },
  ],
  build: { apple: 'node build.mjs apple', play: 'node build.mjs play' },
  artifacts: { apple: 'out/app.ipa', play: 'out/*.aab' },
  devices: [{ name: 'Tablet A', check: 'true' }],
  testers: { appleGroups: ['Team'], playTrack: 'internal' },
};

let template;
export function makeApp({ change = () => {}, files = {} } = {}) {
  if (!template) {
    template = path.join(tmpDir(), 'app');
    mkdirSync(path.join(template, 'store'), { recursive: true });
    cpSync(RUN_PROFILE, path.join(template, 'store/profile.json'));
    writeProfile(template, (p) => {
      p.ids = { bundleId: 'com.example.sample', packageName: 'com.example.sample' };
      p.release = RELEASE;
      delete p.sample;
    });
    writeFileSync(path.join(template, 'app.json'), APP_JSON);
    writeFileSync(path.join(template, 'build.mjs'), BUILD);
    writeFileSync(path.join(template, '.gitignore'), 'out/\n');
    git(template, 'init', '-q');
  }
  const dir = path.join(tmpDir(), 'app');
  cpSync(template, dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  writeProfile(dir, change);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'gold');
  rmSync(path.join(dir, 'store/release'), { recursive: true, force: true });
  return dir;
}
