// store/listing/assets.json: which listing file fills which slot or preset. Every stage that adds a
// listing file goes through here; sl-validate reads the result.
import { readFileSync } from 'node:fs';
import { appPaths } from './paths.mjs';
import { writeJsonAtomic } from './run-record.mjs';

const KINDS = ['pictures', 'videos'];

// A missing file is two empty lists. A broken one is an error: writing over it would lose entries.
export function readAssets(appDir) {
  const file = appPaths(appDir).assets;
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return { pictures: [], videos: [] };
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
  if (!KINDS.every((kind) => Array.isArray(value?.[kind]))) {
    throw new Error(`${file} must be {"pictures": [...], "videos": [...]}`);
  }
  return value;
}

// An entry replaces the one with the same "file"; the rest stay.
export function mergeAssets(appDir, { pictures = [], videos = [] }) {
  const assets = readAssets(appDir);
  for (const [kind, added] of Object.entries({ pictures, videos })) {
    const files = new Set(added.map((e) => e.file));
    assets[kind] = [...assets[kind].filter((e) => !files.has(e.file)), ...added];
  }
  writeJsonAtomic(appPaths(appDir).assets, assets);
  return assets;
}

// predicate(entry, 'pictures' | 'videos') picks what to take out; returns the entries taken.
// The files themselves are the caller's to delete.
export function removeAssets(appDir, predicate) {
  const assets = readAssets(appDir);
  const removed = [];
  for (const kind of KINDS) {
    assets[kind] = assets[kind].filter((entry) => {
      if (!predicate(entry, kind)) return true;
      removed.push(entry);
      return false;
    });
  }
  if (removed.length > 0) writeJsonAtomic(appPaths(appDir).assets, assets);
  return removed;
}
