// The Unity adapter's `detect`: reads what a Unity project's settings files allow (the contract is in
// lib/adapter.mjs). Runs in the app folder and needs no Unity. --project names the Unity project when it
// is somewhere else.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const SKIP = new Set(['node_modules', 'StreamingAssets']);
// iOS target device and default orientation, as Unity numbers them
const APPLE_DEVICES = { 0: ['phone'], 1: ['tablet'], 2: ['phone', 'tablet'] };
const FIXED = { 0: 'portrait', 1: 'portrait', 2: 'landscape', 3: 'landscape' };
const AUTO_ROTATION = 4;

function readSettings(project) {
  const file = path.join(project, 'ProjectSettings', 'ProjectSettings.asset');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`not a Unity project: cannot read ${file}`);
  }
  if (!text.startsWith('%YAML')) {
    throw new Error(`${file} is not text (set Asset Serialization to Force Text in the editor)`);
  }
  return text;
}

// One "  key: value" line of the settings. All settings sit at the same depth.
function value(text, key) {
  return new RegExp(`^ {2}${key}: *(.*)$`, 'm').exec(text)?.[1].trim();
}

function number(text, key) {
  const found = value(text, key);
  if (!/^-?\d+$/.test(found ?? '')) throw new Error(`the project settings have no ${key}`);
  return Number(found);
}

// "  key:" followed by deeper "    name: value" lines
function block(text, key) {
  const lines = new RegExp(`^ {2}${key}:\\r?\\n((?: {4}.*(?:\\r?\\n|$))*)`, 'm').exec(text)?.[1] ?? '';
  return Object.fromEntries([...lines.matchAll(/^ {4}([^:]+): *(.*?)\r?$/gm)].map((m) => [m[1], m[2]]));
}

function* files(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, item.name);
    // Unity itself skips folders that start with a dot or end in ~
    if (item.isDirectory() && !SKIP.has(item.name) && !/^\.|~$/.test(item.name)) yield* files(at);
    else if (item.isFile()) yield at;
  }
}

function orientationOf(settings, notes) {
  const set = number(settings, 'defaultScreenOrientation');
  if (set !== AUTO_ROTATION) {
    if (!FIXED[set]) throw new Error(`unknown defaultScreenOrientation ${set}`);
    return FIXED[set];
  }
  const allows = (...sides) => sides.some((side) => value(settings, `allowedAutorotateTo${side}`) === '1');
  const portrait = allows('Portrait', 'PortraitUpsideDown');
  const landscape = allows('LandscapeLeft', 'LandscapeRight');
  if (portrait && landscape) notes.push('Orientation: the build turns to both portrait and landscape; landscape is reported, confirm it.');
  if (!portrait && !landscape) throw new Error('auto rotation is on but no orientation is allowed');
  return landscape ? 'landscape' : 'portrait';
}

// What the Android manifest limits. Without one Unity writes its own, which limits nothing.
function playDevices(project, notes) {
  const manifest = path.join(project, 'Assets', 'Plugins', 'Android', 'AndroidManifest.xml');
  const text = existsSync(manifest) ? readFileSync(manifest, 'utf8').replace(/<!--[\s\S]*?-->/g, '') : '';
  const screens = /<supports-screens\b[^>]*>/.exec(text)?.[0];
  if (/<compatible-screens\b/.test(text)) notes.push('Android: the manifest has a compatible-screens list, which is not read here; check the devices by hand.');
  if (!screens) {
    notes.push('Android: nothing in the project limits the devices, so phones and tablets are assumed. The store console can still leave devices out.');
    return ['phone', 'tablet'];
  }
  // a size that is not named is supported
  const off = (size) => new RegExp(`android:${size}Screens\\s*=\\s*"false"`).test(screens);
  const found = [];
  if (!(off('small') && off('normal'))) found.push('phone');
  if (!(off('large') && off('xlarge'))) found.push('tablet');
  notes.push('Android: read from supports-screens in the project\'s AndroidManifest.xml. A plugin or build script can still change it, so check the finished build.');
  return found;
}

// The size the interface is laid out for, from UI Toolkit panels, canvas scalers and code.
function layoutSizeOf(all, notes) {
  const count = new Map();
  const add = (w, h) => count.set(`${Math.round(w)}x${Math.round(h)}`, (count.get(`${Math.round(w)}x${Math.round(h)}`) ?? 0) + 1);
  for (const { file, text } of all) {
    if (file.endsWith('.cs')) {
      for (const m of text.matchAll(/referenceResolution\s*=\s*new\s+Vector2(?:Int)?\s*\(\s*([\d.]+)f?\s*,\s*([\d.]+)f?\s*\)/g)) add(Number(m[1]), Number(m[2]));
      continue;
    }
    // one Unity object at a time: the scale mode and the size must belong together
    for (const object of text.split(/^--- /m)) {
      const size = /^ {2}m_ReferenceResolution: \{x: ([\d.]+), y: ([\d.]+)\}/m.exec(object);
      // 1 on a canvas scaler and 2 on a panel both mean "scale with screen size"; else the size is not used
      if (size && /^ {2}(?:m_UiScaleMode: 1|m_ScaleMode: 2)\r?$/m.test(object)) add(Number(size[1]), Number(size[2]));
    }
  }
  const sizes = [...count].sort((a, b) => b[1] - a[1]);
  if (sizes.length === 0) {
    notes.push('Interface: no reference size was found in the project.');
    return null;
  }
  const list = sizes.map(([size, times]) => `${size} (${times})`).join(', ');
  if (sizes.length > 1 && sizes[0][1] === sizes[1][1]) {
    notes.push(`Interface: several reference sizes, none used most: ${list}.`);
    return null;
  }
  if (sizes.length > 1) notes.push(`Interface: several reference sizes, the most used one is reported: ${list}.`);
  return sizes[0][0];
}

// The app bundle switch is an editor setting that is not in ProjectSettings.asset: it is committed only in
// a build profile, or set by the game's own build script.
function playBundle(all, notes) {
  if (all.some(({ file, text }) => file.endsWith('.asset') && /^\s*m_BuildAppBundle: 1\r?$/m.test(text))) return true;
  if (all.some(({ file, text }) => file.endsWith('.cs') && /buildAppBundle\s*=\s*true/.test(text))) return true;
  notes.push('Android: no build profile or build script in the project switches the app bundle on. The editor\'s own checkbox is not stored in the project.');
  return false;
}

function detect(project) {
  const settings = readSettings(project);
  const notes = [];
  const all = [];
  const assets = path.join(project, 'Assets');
  for (const file of existsSync(assets) ? files(assets) : []) {
    if (/\.(unity|prefab|asset|cs)$/.test(file)) all.push({ file, text: readFileSync(file, 'utf8') });
  }
  const device = number(settings, 'targetDevice');
  if (!APPLE_DEVICES[device]) throw new Error(`unknown iOS target device ${device}`);
  const apple = Boolean(block(settings, 'applicationIdentifier').iPhone);
  if (!apple) notes.push('Apple: no iOS bundle identifier is set, so no iOS build is set up yet.');
  return {
    apple: APPLE_DEVICES[device],
    play: playDevices(project, notes),
    orientation: orientationOf(settings, notes),
    layoutSize: layoutSizeOf(all, notes),
    bundle: { apple, play: playBundle(all, notes) },
    notes,
  };
}

try {
  const { values } = parseArgs({ options: { project: { type: 'string', default: '.' } } });
  console.log(JSON.stringify(detect(path.resolve(values.project))));
} catch (err) {
  console.error(`unity detect: ${err.message}`);
  process.exit(1);
}
