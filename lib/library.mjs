// The app's kept footage: copies in store/library/, each with one entry in library.json.
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { appPaths } from './paths.mjs';
import { writeJsonAtomic } from './run-record.mjs';
import { assertValid } from './schema.mjs';

// These go into a file name, so no separators and nothing that could leave the folder.
const NAME_PART = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FILTERS = ['kind', 'size', 'interface', 'tags'];

function readManifest(appDir) {
  const file = appPaths(appDir).libraryManifest;
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return assertValid('library', { items: [] });
    throw err;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`the library manifest is not valid JSON: ${file}`);
  }
  return assertValid('library', value);
}

// Where an entry's file is. A manifest edited by hand must not point outside the library.
function fileOf(appDir, entry) {
  const { library } = appPaths(appDir);
  const file = path.resolve(library, entry.path);
  const inside = path.relative(library, file);
  if (inside === '' || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
    throw new Error(`the library entry "${entry.id}" points outside the library: ${entry.path}`);
  }
  return file;
}

// A frames folder with nothing left in it counts as gone.
function isThere(file) {
  if (!existsSync(file)) return false;
  return !statSync(file).isDirectory() || visible(file).length > 0;
}

// Dot files are the system's (.DS_Store), never footage.
const visible = (dir) => readdirSync(dir).filter((name) => !name.startsWith('.')).sort();

function copy(from, to) {
  if (!statSync(from).isDirectory()) {
    copyFileSync(from, to);
    return;
  }
  mkdirSync(to);
  for (const name of visible(from)) copy(path.join(from, name), path.join(to, name));
}

function localDate(now = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

// The same kind, scene, size and interface is the same piece of footage: adding it again replaces it.
export function add(appDir, {
  file, kind, scene, size, seconds, interface: ui, tags = [], run, today = localDate(),
}) {
  for (const [name, value] of Object.entries({ kind, scene })) {
    if (typeof value !== 'string' || !NAME_PART.test(value)) {
      throw new Error(`${name} must be letters, digits, ".", "_" or "-", got ${JSON.stringify(value)}`);
    }
  }
  if (!file || !existsSync(file)) throw new Error(`no file to add: ${file}`);
  const isFolder = statSync(file).isDirectory();
  if (isFolder && visible(file).length === 0) throw new Error(`the folder to add is empty: ${file}`);

  const manifest = readManifest(appDir);
  // lower case, because the Mac's disk does not tell "Reef" from "reef"
  const id = `${kind}+${scene}@${size}+${ui}`.toLowerCase();
  const entry = {
    id,
    kind,
    scene,
    size,
    ...(seconds === undefined ? {} : { seconds }),
    interface: ui,
    tags: Array.isArray(tags) ? [...new Set(tags)] : tags,
    run,
    path: isFolder ? id : `${id}${path.extname(file).toLowerCase()}`,
    addedOn: today,
  };
  const at = manifest.items.findIndex((item) => item.id === id);
  const old = at === -1 ? null : manifest.items[at];
  if (at === -1) manifest.items.push(entry);
  else manifest.items[at] = entry;
  // before any copying, so a bad value leaves nothing behind
  assertValid('library', manifest);
  const oldFile = old && old.path !== entry.path ? fileOf(appDir, old) : null;

  const { library, libraryManifest } = appPaths(appDir);
  mkdirSync(library, { recursive: true });
  // copy first and swap after: the source may be the copy being replaced
  const temp = path.join(library, `adding-${randomUUID()}.tmp`);
  try {
    copy(file, temp);
    const target = fileOf(appDir, entry);
    rmSync(target, { recursive: true, force: true });
    renameSync(temp, target);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  writeJsonAtomic(libraryManifest, manifest);
  if (oldFile) rmSync(oldFile, { recursive: true, force: true });
  return entry;
}

function checkFilter(filter) {
  const unknown = Object.keys(filter).find((key) => !FILTERS.includes(key));
  if (unknown !== undefined) throw new Error(`unknown library filter "${unknown}" (use ${FILTERS.join(', ')})`);
}

function matches(entry, { kind, size, interface: ui, tags = [] }) {
  return (kind === undefined || entry.kind === kind)
    && (size === undefined || entry.size === size)
    && (ui === undefined || entry.interface === ui)
    && tags.every((tag) => entry.tags.includes(tag));
}

// Only entries whose file is there: the manifest is committed but the media is not.
function present(appDir) {
  return readManifest(appDir).items.filter((entry) => isThere(fileOf(appDir, entry)));
}

export function find(appDir, filter = {}) {
  checkFilter(filter);
  return present(appDir).filter((entry) => matches(entry, filter));
}

// wanted is a list of {kind, size, interface, tags?}; returns those with nothing to use.
export function missing(appDir, wanted) {
  if (!Array.isArray(wanted)) throw new Error('what is wanted must be a list');
  for (const item of wanted) {
    checkFilter(item);
    const absent = ['kind', 'size', 'interface'].find((key) => item[key] === undefined);
    if (absent) throw new Error(`a wanted item needs its ${absent}: ${JSON.stringify(item)}`);
  }
  const have = present(appDir);
  return wanted.filter((item) => !have.some((entry) => matches(entry, item)));
}

// unlisted paths are relative to store/library/; a folder with no entry at all is named once.
export function check(appDir) {
  const { items } = readManifest(appDir);
  const { library } = appPaths(appDir);
  const listed = new Set(items.map((entry) => fileOf(appDir, entry)));
  const unlisted = [];
  const walk = (dir) => {
    for (const name of visible(dir)) {
      const file = path.join(dir, name);
      if (listed.has(file) || file === appPaths(appDir).libraryManifest) continue;
      const holdsListed = [...listed].some((other) => other.startsWith(file + path.sep));
      if (holdsListed) walk(file);
      else unlisted.push(path.relative(library, file));
    }
  };
  if (existsSync(library)) walk(library);
  return {
    missingFiles: items.filter((entry) => !isThere(fileOf(appDir, entry))).map((entry) => entry.id),
    unlisted,
  };
}
