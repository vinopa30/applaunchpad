// Finds the app a folder belongs to, and reads and writes its store/profile.json.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appPaths } from './paths.mjs';
import { writeJsonAtomic } from './run-record.mjs';
import { assertValid, isDate } from './schema.mjs';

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

// upkeep and recordedOn have no schema of their own, so the date is checked here
function assertDate(on) {
  if (typeof on !== 'string' || !isDate(on)) throw new Error(`a real date written YYYY-MM-DD is needed, not ${JSON.stringify(on)}`);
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

// What else only the owner can say. Each is kept with the day it was said: as the value itself where the
// profile holds a yes or no, and under recordedOn where the value is something else.
const CONFIRMED = {
  'paid-apps-agreement': ['accounts', 'paidAppsAgreement'],
  banking: ['accounts', 'banking'],
  tax: ['accounts', 'tax'],
  'eu-trader': ['accounts', 'euTrader'],
  'play-closed-test': ['accounts', 'playClosedTest'],
  renewals: ['upkeep', 'renewals'],
  'reduced-fee': ['upkeep', 'reducedFee'],
  'engine-licence': ['upkeep', 'engineLicence'],
};

function fileInApp(appDir, file) {
  if (!existsSync(path.resolve(appPaths(appDir).root, file))) throw new Error(`no such file in the app folder: ${file}`);
  return file;
}

const filled = (text, what) => {
  if (typeof text !== 'string' || text.trim() === '') throw new Error(`${what} cannot be empty`);
  return text.trim();
};

// Each changes the profile, and returns the name its date is filed under.
const GIVEN = {
  'play-account-created': (p, { date }) => {
    p.accounts.playAccountCreated = date;
    return 'play-account-created';
  },
  link: (p, { name, url }) => {
    if (!['privacy', 'support', 'marketing'].includes(name)) throw new Error(`unknown link "${name}"`);
    if (!/^https?:\/\/[^\s/]+\S*$/.test(url)) throw new Error(`not a web address: ${url}`);
    p.links[name] = url;
    return `link.${name}`;
  },
  // number counts from 1, as in the readiness line ids
  'licence-note': (p, { number, note }) => {
    const licence = p.licences[Number(number) - 1];
    if (!licence) throw new Error(`there is no licence ${number} (the profile has ${p.licences.length})`);
    licence.note = filled(note, 'the licence note');
    return `licence-note.${number}`;
  },
  'design-notes': (p, { file }, appDir) => {
    p.designNotes = fileInApp(appDir, file);
    return 'design-notes';
  },
  // a track comes with its licence, so the licence check covers it
  music: (p, { file, licence, source, allowsSelling }, appDir) => {
    const track = fileInApp(appDir, file);
    if (!p.audio.music.includes(track)) p.audio.music.push(track);
    const entry = { what: track, source: filled(source, 'the source'), note: filled(licence, 'the licence'), allowsSelling };
    const at = p.licences.findIndex((l) => l.what === track);
    if (at === -1) p.licences.push(entry);
    else p.licences[at] = entry;
    return `music.${track}`;
  },
};

// Records what the owner has said. on is the day, YYYY-MM-DD.
export function recordOwnerSaid(appDir, { what, value = {}, on }) {
  const known = [...Object.keys(CONFIRMED), ...Object.keys(GIVEN)];
  if (!known.includes(what)) throw new Error(`unknown confirmation "${what}" (use one of ${known.join(', ')})`);
  assertDate(on);
  const profile = loadProfile(appDir);
  if (Object.hasOwn(CONFIRMED, what)) {
    const [block, key] = CONFIRMED[what];
    profile[block] = { ...profile[block], [key]: on };
  } else {
    const filed = GIVEN[what](profile, value, appDir);
    profile.recordedOn = { ...profile.recordedOn, [filed]: on };
  }
  return saveProfile(appDir, profile);
}
