// Finds the app a folder belongs to, and reads and writes its store/profile.json.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appPaths } from './paths.mjs';
import { writeJsonAtomic } from './run-record.mjs';
import { assertValid } from './schema.mjs';

// An argument wins over the environment, which wins over the toolkit's own projects.json.
function registryFile(registry) {
  return path.resolve(registry
    || process.env.STORELAUNCH_REGISTRY
    || fileURLToPath(new URL('../projects.json', import.meta.url)));
}

// null when there is no such file; a file that is there but broken is an error.
function readJson(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`not valid JSON: ${file}`);
  }
}

export function loadRegistry(registry) {
  const file = registryFile(registry);
  const value = readJson(file) ?? { apps: [] };
  const isEntry = (a) => typeof a?.name === 'string' && a.name !== '' && typeof a.dir === 'string' && a.dir !== '';
  if (!Array.isArray(value.apps) || !value.apps.every(isEntry)) {
    throw new Error(`the registry must be {"apps": [{"name", "dir"}]}: ${file}`);
  }
  return value;
}

// One spelling for a folder, so a symlinked path still matches.
function canonical(dir) {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

// {name, dir} for the app that cwd is in, or null.
export function findApp(cwd = process.cwd(), { registry } = {}) {
  const base = path.dirname(registryFile(registry));
  const apps = new Map(loadRegistry(registry).apps.map((app) => {
    const dir = path.resolve(base, app.dir);
    return [canonical(dir), { name: app.name, dir }];
  }));
  for (let dir = canonical(cwd); ; dir = path.dirname(dir)) {
    if (apps.has(dir)) return apps.get(dir);
    if (dir === path.dirname(dir)) break;
  }
  // an app not registered here is still an app, but only from its own top folder
  if (!existsSync(appPaths(cwd).profile)) return null;
  const dir = path.resolve(cwd);
  return { name: path.basename(dir), dir };
}

// Adds an app to the registry, or renames the entry that already has this folder.
export function registerApp({ name, dir }, { registry } = {}) {
  if (!name || !dir) throw new Error('registering an app needs a name and a folder');
  const file = registryFile(registry);
  const value = loadRegistry(registry);
  const entry = { name, dir: path.resolve(dir) };
  const at = value.apps.findIndex((a) => canonical(path.resolve(path.dirname(file), a.dir)) === canonical(entry.dir));
  if (at === -1) value.apps.push(entry);
  else value.apps[at] = entry;
  writeJsonAtomic(file, value);
  return entry;
}

export function loadProfile(appDir) {
  const file = appPaths(appDir).profile;
  const profile = readJson(file);
  if (profile === null) throw new Error(`no profile (looked for ${file})`);
  return assertValid('profile', profile);
}

export function saveProfile(appDir, profile) {
  assertValid('profile', profile);
  writeJsonAtomic(appPaths(appDir).profile, profile);
  return profile;
}

// The profile blocks that carry a decision date, and what each decision may set.
const DECISIONS = {
  price: { date: 'decidedOn', fields: ['amount', 'currency', 'products'] },
  audience: { date: 'decidedOn', fields: ['appleKids', 'playTargetAges'] },
  devices: { date: 'confirmedOn', fields: ['apple', 'play', 'mainTarget'] },
};

// value holds the fields decided, {} to confirm the block as it stands; on is YYYY-MM-DD.
export function addDecision(appDir, { what, value, on }) {
  if (!Object.hasOwn(DECISIONS, what)) {
    throw new Error(`unknown decision "${what}" (use one of ${Object.keys(DECISIONS).join(', ')})`);
  }
  const { date, fields } = DECISIONS[what];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`the value of a ${what} decision must be an object (fields: ${fields.join(', ')})`);
  }
  const extra = Object.keys(value).find((key) => !fields.includes(key));
  if (extra !== undefined) {
    throw new Error(`a ${what} decision cannot set "${extra}" (fields: ${fields.join(', ')})`);
  }
  if (typeof on !== 'string') throw new Error('a decision needs its date, written YYYY-MM-DD');
  const profile = loadProfile(appDir);
  profile[what] = { ...profile[what], ...value, [date]: on };
  return saveProfile(appDir, profile);
}
