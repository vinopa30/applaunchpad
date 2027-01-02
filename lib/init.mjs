// `init` (design 6.1, 6.3a): read what the build allows, propose devices and a main target, and write the
// profile once the owner has confirmed them in the conversation. Nothing here asks a question itself.
import {
  appendFileSync, existsSync, readFileSync, statSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDetect } from './adapter.mjs';
import { mismatch, orderedSlots } from './devices.mjs';
import { appPaths } from './paths.mjs';
import { loadRegistry, registerApp, saveProfile } from './profile.mjs';
import { STORES, writeJsonAtomic } from './run-record.mjs';
import { assertValid } from './schema.mjs';
import { slotsFor } from './specs.mjs';

const TOOLKIT = fileURLToPath(new URL('..', import.meta.url));
const DEVICES = ['phone', 'tablet'];
const ORIENTATIONS = ['portrait', 'landscape'];
const STORE_NAMES = { apple: 'Apple', play: 'Play' };
export const ADAPTERS = Object.freeze(['sample', 'unity', 'expo']);
export const IGNORED = Object.freeze([
  'store/runs/*/shoot/', 'store/runs/*/cuts/', 'store/library/*', '!store/library/library.json',
  // what the other parts make in a round can be made again
  ...['jpg', 'mp4', 'png', 'webp', 'ipa', 'aab'].map((type) => `store/*/rounds/**/*.${type}`),
]);

const proposalFile = (appDir) => path.join(appPaths(appDir).store, 'init-proposal.json');

// One word to the shell, whatever is in it.
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// The adapter block `init` proposes. detect: a command for an engine with no adapter here (it then has
// no shoot command until the confirmation gives one). project: the Unity project, when it is not the app folder.
export function detectCommands({ adapter, detect, project, appDir = '.' }) {
  if (!detect && !ADAPTERS.includes(adapter)) {
    throw new Error(`unknown adapter "${adapter}" (use ${ADAPTERS.join(', ')}, or give a detect command)`);
  }
  if (project !== undefined && (adapter !== 'unity' || detect)) {
    throw new Error('a project folder goes with the unity adapter only');
  }
  const name = adapter ?? 'custom';
  const script = (what) => {
    const folder = name === 'sample' ? ['sample', 'app'] : ['adapters', name];
    return `node ${quoted(path.join(TOOLKIT, ...folder, `${what}.mjs`))}`;
  };
  let command = detect ?? script('detect');
  if (project !== undefined) {
    // the command runs in the app folder and the profile is committed, so inside the app stays relative
    const full = path.resolve(project);
    const within = path.relative(path.resolve(appDir), full);
    const outside = within.startsWith('..') || path.isAbsolute(within);
    command += ` --project ${quoted(outside ? full : within || '.')}`;
  }
  return { name, detect: command, ...(ADAPTERS.includes(name) ? { shoot: script('shoot') } : {}) };
}

function checkDetected(found) {
  const problems = [];
  if (!isObject(found)) throw new Error('the detect command did not print an object');
  for (const store of STORES) {
    if (!Array.isArray(found[store]) || !found[store].every((d) => DEVICES.includes(d))) {
      problems.push(`${store} must be a list of ${DEVICES.join(' and ')}`);
    }
  }
  if (!ORIENTATIONS.includes(found.orientation)) {
    problems.push(`orientation must be ${ORIENTATIONS.join(' or ')}, got ${JSON.stringify(found.orientation)}`);
  }
  if (problems.length > 0) throw new Error(`the detect command's output is not usable: ${problems.join('; ')}`);
  return found;
}

// Long side over short side, or null when there is no size to read.
function ratio(size) {
  const [a, b] = (/^([1-9]\d*)x([1-9]\d*)$/.exec(size ?? '')?.slice(1) ?? []).map(Number);
  return a ? Math.max(a, b) / Math.min(a, b) : null;
}

// Which device's shape the layout is nearer to. The two shapes are Apple's screenshot sizes in specs.json
// (Play asks the same shape of both, so its sizes cannot tell them apart).
function layoutHint(size, orientation, why) {
  const found = ratio(size);
  if (found === null) {
    why.push('The build settings do not say what size the interface is laid out for.');
    return null;
  }
  const shape = Object.fromEntries(DEVICES.map((d) => [d, ratio(slotsFor('apple', d, orientation)[0].size)]));
  const away = (d) => Math.abs(Math.log(found / shape[d]));
  const near = away('tablet') < away('phone') ? 'tablet' : 'phone';
  const far = near === 'phone' ? 'tablet' : 'phone';
  why.push(`The interface is laid out for ${size}, ${found.toFixed(2)} to 1 (long side over short side): `
    + `nearer the ${near} shape (${shape[near].toFixed(2)}) than the ${far} shape (${shape[far].toFixed(2)}).`);
  return near;
}

// The device a store's build is limited to, or null when no store is limited or the two disagree.
function limitHint(found, why) {
  const only = STORES.filter((s) => found[s].length === 1);
  for (const s of only) why.push(`The ${STORE_NAMES[s]} build installs on ${found[s][0]}s only.`);
  const devices = [...new Set(only.map((s) => found[s][0]))];
  if (devices.length > 1) why.push('The two stores\' builds are limited to different devices, so that decides nothing.');
  return devices.length === 1 ? devices[0] : null;
}

// A store limited to one device is a setting somebody chose, so it outranks the shape of the layout.
function suggest(found) {
  const why = [];
  const allowed = DEVICES.filter((d) => STORES.some((s) => found[s].includes(d)));
  if (allowed.length === 0) throw new Error('the detect command says neither build installs on any device');
  const layout = layoutHint(found.layoutSize, found.orientation, why);
  const limit = limitHint(found, why);
  let mainTarget;
  if (limit) {
    mainTarget = limit;
    if (layout && layout !== limit) {
      why.push(`These disagree; ${limit} is suggested because a build limited to it is a setting somebody chose.`);
    }
  } else if (layout && allowed.includes(layout)) {
    mainTarget = layout;
  } else {
    mainTarget = allowed.includes('phone') ? 'phone' : allowed[0];
    why.push(`Nothing else in the build settings decides it, so the tie goes to ${mainTarget}.`);
  }
  why.push(`Suggested main target: ${mainTarget}. It is a suggestion until the owner confirms it.`);
  return { mainTarget, why };
}

function questionsFor(found, mainTarget) {
  const list = (devices) => (devices.length ? devices.join(' and ') : 'no device');
  return [
    ...STORES.map((s) => `Which devices does the app support on ${STORE_NAMES[s]}? The build allows ${list(found[s])}.`),
    `Is ${mainTarget} the main target?`,
    `Is the app ${found.orientation}?`,
    'What are the app\'s name and its name in each store?',
    'What are the bundle id and the package name?',
    'What genre is it, and what is it in one line? Put both in the confirm file, as "genre" and "description".',
    'Which caption font, and which background, text and accent colours (#rrggbb)?',
    'Where is the app icon (a PNG, path from the app folder)?',
  ];
}

// Runs the detect command and writes store/init-proposal.json.
export function initDetect(appDir, adapter) {
  const root = appPaths(appDir).root;
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`no such folder: ${root}`);
  const found = checkDetected(runDetect(root, adapter.detect));
  const { mainTarget, why } = suggest(found);
  const order = (devices) => [mainTarget, ...DEVICES.filter((d) => d !== mainTarget)].filter((d) => devices.includes(d));
  const devices = { apple: order(found.apple), play: order(found.play) };
  const { orientation } = found;
  const { slots, notes } = orderedSlots({ devices: { ...devices, mainTarget }, orientation }, slotsFor);
  const value = {
    adapter,
    detected: found,
    proposal: {
      devices, orientation, layoutSize: found.layoutSize ?? null, mainTarget, why, slots, notes,
    },
    questions: questionsFor(found, mainTarget),
  };
  writeJsonAtomic(proposalFile(root), value);
  return value;
}

// Objects are merged key by key; lists and single values replace what was there.
function merge(base, over) {
  if (!isObject(base) || !isObject(over)) return over;
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) out[key] = merge(base[key], value);
  return out;
}

// What only a person can give: what the schema requires, and what the reviewer briefs are handed.
const NEEDED = [
  'name', 'genre', 'description', 'storeNames.apple', 'storeNames.play', 'ids.bundleId', 'ids.packageName',
  'brand.fonts.caption', 'brand.colours.background', 'brand.colours.text', 'brand.colours.accent',
  'iconPath', 'adapter.shoot',
];

function checkConfirmation(confirm) {
  if (!isObject(confirm)) throw new Error('write needs the confirmation: what the owner said, as a JSON object');
  const missing = ['devices', 'mainTarget', 'confirmedOn'].filter((k) => !confirm[k]);
  if (isObject(confirm.devices)) {
    missing.push(...STORES.filter((s) => !Array.isArray(confirm.devices[s])).map((s) => `devices.${s}`));
  }
  if (missing.length > 0) {
    throw new Error(`the confirmation has no ${missing.join(', ')}: ask the owner, then write it down`);
  }
  if (!STORES.some((s) => confirm.devices[s].includes(confirm.mainTarget))) {
    throw new Error(`the main target "${confirm.mainTarget}" is not among the confirmed devices`);
  }
  // going live is its own decision, made by hand after a rehearsal
  if (Object.values(confirm.live ?? {}).some((v) => v !== false)) {
    throw new Error('init cannot switch anything live: leave "live" out of the confirmation');
  }
}

// Every Phase 1 key, with an empty for everything nobody has decided.
function emptyProfile(proposal) {
  return {
    schema: 1,
    orientation: proposal.proposal.orientation,
    adapter: { ...proposal.adapter },
    // the currency cannot be empty; it means nothing while there is no amount, and the price decision sets it
    price: { amount: null, currency: 'USD', decidedOn: null, products: [] },
    audience: { appleKids: null, playTargetAges: null, decidedOn: null },
    brand: { fonts: {}, colours: {} },
    audio: { music: [], voice: [] },
    links: { privacy: null, support: null, marketing: null },
    licences: [],
    bannedWords: [],
    locales: ['en-US'],
    keychain: { appleKey: null, playServiceAccount: null },
    spendCap: null,
    accounts: {
      paidAppsAgreement: null, banking: null, tax: null, euTrader: null, playAccountCreated: null,
    },
    collects: [],
    styleRules: [],
    live: { push: false, browser: false },
  };
}

function readProposal(appDir) {
  const file = proposalFile(appDir);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error(`no proposal for this folder (looked for ${file}): run sl-init detect first`);
    }
    throw err;
  }
  return JSON.parse(text);
}

// Appends the ignore lines that are not there yet. What is in the file is left as it is.
function ignoreMedia(root) {
  const file = path.join(root, '.gitignore');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const there = new Set(text.split('\n').map((line) => line.trim()));
  const add = IGNORED.filter((line) => !there.has(line)
    // a later "library/*" would undo an earlier exception, so the exception is said again after it
    || (line.startsWith('!') && !there.has('store/library/*')));
  if (add.length === 0) return;
  appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}${add.join('\n')}\n`);
}

// Creates store/profile.json from the proposal and the owner's confirmation, and registers the app.
// Returns { profile, registered, warnings }. Every refusal happens before anything is written.
export function initWrite(appDir, confirm) {
  const paths = appPaths(appDir);
  if (existsSync(paths.profile)) {
    throw new Error(`there is already a profile, which is never overwritten: edit ${paths.profile} instead`);
  }
  const proposal = readProposal(paths.root);
  checkConfirmation(confirm);

  const { devices, mainTarget, confirmedOn, ...rest } = confirm;
  const profile = merge(emptyProfile(proposal), rest);
  profile.devices = {
    apple: devices.apple, play: devices.play, mainTarget, confirmedOn,
  };
  const missing = NEEDED.filter((field) => {
    const value = field.split('.').reduce((at, key) => at?.[key], profile);
    return value === undefined || value === null || value === '';
  });
  if (missing.length > 0) {
    throw new Error(`nobody has given these, so add them to the confirmation: ${missing.join(', ')}`);
  }
  assertValid('profile', profile);
  loadRegistry(); // a broken registry must be found before the profile exists

  const warnings = mismatch(profile, proposal.detected);
  if (profile.adapter.name === 'unity' && !profile.adapter.pc) {
    warnings.push('there is no adapter.pc block, so nothing can be shot yet (see adapters/unity/README.md)');
  }
  if (profile.adapter.name === 'expo' && !profile.adapter.expo) {
    warnings.push('there is no adapter.expo block, so nothing can be shot yet (see adapters/expo/README.md)');
  }
  if (!existsSync(path.resolve(paths.root, profile.iconPath))) {
    warnings.push(`there is no icon file at ${profile.iconPath}`);
  }

  if (!existsSync(paths.scenes)) writeJsonAtomic(paths.scenes, []);
  ignoreMedia(paths.root);
  saveProfile(paths.root, profile);
  const registered = registerApp({ name: profile.name, dir: paths.root });
  return { profile: paths.profile, registered, warnings };
}
