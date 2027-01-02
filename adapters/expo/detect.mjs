// The Expo adapter's `detect`: reads what an Expo app's settings allow (the contract is in lib/adapter.mjs).
// Runs in the app folder. With Expo installed it asks the project's own `expo config`, which also works out
// app.config.js and app.config.ts; without it, it reads app.json as it stands.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const DYNAMIC = ['app.config.ts', 'app.config.js', 'app.config.mjs', 'app.config.cjs'];
const FLAG = /EXPO_PUBLIC_STORESHOOT["'\s]*[:=]["'\s]*1/;

const textOf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function parse(text, what) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${what} is not valid JSON`);
  }
  if (!isObject(value)) throw new Error(`${what} is not an object`);
  return value;
}

// The project's own Expo, never one fetched from the network.
function askExpo(app) {
  const found = spawnSync(process.execPath, [path.join(app, 'node_modules', 'expo', 'bin', 'cli'), 'config', '--json'], {
    cwd: app, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1' },
  });
  if (found.status !== 0) {
    const said = `${found.stderr ?? ''}`.split('\n').map((l) => l.trim()).filter(Boolean)[0];
    throw new Error(`the project's own "expo config" failed: ${said ?? found.error?.message ?? `exit ${found.status}`}`);
  }
  // a config file may print lines of its own before the JSON
  const at = found.stdout.startsWith('{') ? 0 : found.stdout.lastIndexOf('\n{') + 1;
  return parse(found.stdout.slice(at), 'the output of "expo config"');
}

function readConfig(app, notes) {
  const dynamic = DYNAMIC.find((name) => existsSync(path.join(app, name)));
  const plain = textOf(path.join(app, 'app.json')) ?? textOf(path.join(app, 'app.config.json'));
  if (!dynamic && plain === null) throw new Error(`not an Expo app: there is no app.json or app.config.* in ${app}`);
  if (existsSync(path.join(app, 'node_modules', 'expo', 'bin', 'cli'))) return askExpo(app);
  if (plain === null) throw new Error(`${dynamic} can only be read with the project's packages installed (npm install)`);
  if (dynamic) notes.push(`Settings: ${dynamic} was not run, because Expo is not installed here. It can change what app.json says: install the packages and look again.`);
  const value = parse(plain, 'app.json');
  return isObject(value.expo) ? value.expo : value;
}

function appleDevices({ ios = {} }) {
  if (ios.isTabletOnly === true) return ['tablet'];
  return ios.supportsTablet === true ? ['phone', 'tablet'] : ['phone'];
}

function orientationOf(config, apple, notes) {
  const set = config.orientation ?? 'default';
  if (!['default', 'portrait', 'landscape'].includes(set)) throw new Error(`unknown orientation "${set}"`);
  if (apple.includes('tablet') && set !== 'default' && config.ios?.requireFullScreen !== true) {
    notes.push(`Apple: iPads may still turn the app, whatever "orientation" says, because ios.requireFullScreen is not on.`);
  }
  if (set !== 'default') return set;
  notes.push('Orientation: the app is not locked and turns to both portrait and landscape; portrait is reported, confirm it.');
  return 'portrait';
}

// EAS makes an app bundle unless the production profile says otherwise.
function playBundle(app, config, notes) {
  if (!config.android?.package) {
    notes.push('Android: no android.package is set, so no Android build is set up yet.');
    return false;
  }
  const text = textOf(path.join(app, 'eas.json'));
  if (text === null) {
    notes.push('Android: there is no eas.json, so nothing in the project says an app bundle is made.');
    return false;
  }
  const profiles = parse(text, 'eas.json').build ?? {};
  if (!isObject(profiles.production)) {
    notes.push('Android: eas.json has no build profile called "production", so what goes to the store is not known.');
    return false;
  }
  // a profile takes over what the one it extends says
  const chain = [];
  for (let name = 'production'; isObject(profiles[name]) && !chain.includes(profiles[name]); name = profiles[name].extends) {
    chain.push(profiles[name]);
  }
  const first = (pick) => chain.map(pick).find((v) => v !== undefined);
  const command = first((p) => p.android?.gradleCommand);
  const type = first((p) => p.android?.buildType);
  const apk = command ? !/bundle/i.test(command)
    : type ? type === 'apk'
      : first((p) => p.distribution) === 'internal' || first((p) => p.developmentClient) === true;
  if (apk) notes.push('Android: the production profile in eas.json makes an APK, and Play takes an app bundle.');
  return !apk;
}

// The flag belongs on the command line of a shoot build. Kept in a file, it ends up in the store's build.
function flagNotes(app, notes) {
  const names = [...readdirSync(app).filter((name) => /^\.env(\.|$)/.test(name)), 'eas.json'];
  for (const name of names) {
    if (FLAG.test(textOf(path.join(app, name)) ?? '')) {
      notes.push(`Shoot mode: ${name} switches EXPO_PUBLIC_STORESHOOT on. Take it out, or the store's build opens scenes from any link.`);
    }
  }
}

function detect(app) {
  const notes = [];
  const config = readConfig(app, notes);
  const on = (platform) => !Array.isArray(config.platforms) || config.platforms.includes(platform);
  const apple = on('ios') ? appleDevices(config) : [];
  const play = on('android') ? ['phone', 'tablet'] : [];
  const orientation = orientationOf(config, apple, notes);
  const appleId = Boolean(config.ios?.bundleIdentifier);
  if (apple.length && !appleId) notes.push('Apple: no ios.bundleIdentifier is set, so no iOS build is set up yet.');
  if (play.length) notes.push('Android: Expo\'s settings cannot limit the devices, so phones and tablets are assumed. The store console can still leave devices out.');
  for (const folder of ['ios', 'android']) {
    if (existsSync(path.join(app, folder))) notes.push(`There is an ${folder} folder. If it is kept and edited by hand, the build follows it and not app.json: check the finished build.`);
  }
  const bundle = { apple: apple.length > 0 && appleId, play: play.length > 0 && playBundle(app, config, notes) };
  flagNotes(app, notes);
  return {
    apple,
    play,
    orientation,
    // React Native lays out for the screen it is on; there is no one size to report
    layoutSize: null,
    bundle,
    // null where nothing is set: EAS can keep the build numbers on its own servers
    version: config.version ?? null,
    builds: { apple: config.ios?.buildNumber ?? null, play: config.android?.versionCode ?? null },
    notes,
  };
}

try {
  console.log(JSON.stringify(detect(process.cwd())));
} catch (err) {
  console.error(`expo detect: ${err.message}`);
  process.exit(1);
}
