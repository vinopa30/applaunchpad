// The list of apps: every app on both store accounts, with or without a profile, each once. What is in
// apps.json stays: the owner may correct it by hand, and a correction is never undone here.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { loadProfile, loadRegistry } from '../profile.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { appKey, putNumbers, readApps, writeApps } from '../stats.mjs';

const plain = (name) => String(name ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const same = (a, b) => a !== undefined && b !== undefined && String(a).toLowerCase() === String(b).toLowerCase();

function freeKey(name, apps) {
  let base;
  try {
    base = appKey(name);
  } catch {
    base = 'app'; // a name in another script has no letters for a folder name
  }
  for (let n = 1; ; n += 1) {
    const key = n === 1 ? base : `${base.slice(0, 58)}-${n}`;
    if (!apps.some((a) => a.key === key)) return key;
  }
}

// Where a store's app belongs among the known ones: [entry, why] or null for a new one.
function place(apps, store, found, rivals) {
  const own = apps.find((a) => (store === 'apple'
    ? same(a.apple?.id, found.id) || (!a.apple?.id && same(a.apple?.bundleId, found.bundleId))
    : same(a.play?.packageName, found.packageName)));
  if (own) return [own, null];
  // `separate: true` is the owner's word that an app has no twin on the other store
  const other = store === 'apple' ? 'play' : 'apple';
  const open = apps.filter((a) => !a[store] && a[other] && a.separate !== true);
  const id = store === 'apple' ? found.bundleId : found.packageName;
  const byId = open.find((a) => same(a[other].bundleId ?? a[other].packageName, id));
  if (byId) return [byId, `both stores use the id ${id}`];
  const byName = open.filter((a) => plain(a.name) !== '' && plain(a.name) === plain(found.name));
  // two apps of one name on one store: which is which is not for this to guess
  const unique = rivals.filter((r) => plain(r.name) === plain(found.name)).length === 1;
  if (byName.length === 1 && unique) return [byName[0], `both stores call it "${found.name}"`];
  return null;
}

// Adds what a store listed. Changes `apps` and returns the merges it made: [{key, name, why}].
export function addFound(apps, store, list) {
  const merges = [];
  for (const found of list) {
    const { name, ...ids } = found;
    const at = place(apps, store, found, list);
    if (at) {
      const [entry, why] = at;
      entry[store] = { ...entry[store], ...Object.fromEntries(Object.entries(ids).filter(([, v]) => v !== undefined)) };
      if (why) merges.push({ key: entry.key, name: entry.name, store, why });
    } else apps.push({ key: freeKey(name ?? ids.packageName ?? ids.bundleId ?? ids.id, apps), name: name ?? ids.packageName ?? `App ${ids.id}`, [store]: ids });
  }
  return merges;
}

// The apps that have a profile here, also those no store lists yet. A profile that cannot be read is told.
export function addProfiles(apps, { registry } = {}) {
  const problems = [];
  for (const { name, dir } of loadRegistry(registry).apps) {
    const base = path.resolve(dir);
    let profile;
    try {
      profile = loadProfile(base);
    } catch (err) {
      problems.push(`${name}: ${err.message}`);
      continue;
    }
    if (profile.sample !== undefined && profile.sample !== false) continue;
    const { bundleId, packageName, ascAppId } = profile.ids;
    let entry = apps.find((a) => same(a.apple?.bundleId, bundleId) || same(a.play?.packageName, packageName) || a.dir === base);
    if (!entry) {
      entry = { key: freeKey(profile.name, apps), name: profile.name };
      apps.push(entry);
    }
    entry.dir = base;
    // the profile says both ids, so a later listing finds its app; a twin kept apart by hand stays apart
    const taken = (store, id, field) => apps.some((a) => a !== entry && same(a[store]?.[field], id));
    if (entry.separate !== true) {
      if (!entry.apple && !taken('apple', bundleId, 'bundleId')) entry.apple = { bundleId, ...(ascAppId ? { id: ascAppId } : {}) };
      if (!entry.play && !taken('play', packageName, 'packageName')) entry.play = { packageName };
    }
  }
  return problems;
}

const storeIds = (apps) => Object.fromEntries(apps.flatMap((a) => [
  ...(a.apple?.id ? [[`apple:${a.apple.id}`, a.key]] : []),
  ...(a.play?.packageName ? [[`play:${a.play.packageName}`, a.key]] : []),
]));

// When apps.json was corrected by hand, the numbers of the store that changed hands go along.
export function followMoves(root, apps, state) {
  const now = storeIds(apps);
  const moved = [];
  for (const [id, before] of Object.entries(state.appMap ?? {})) {
    const after = now[id];
    const store = id.split(':')[0];
    // two apps of this store in one folder cannot be told apart afterwards
    if (!after || after === before || Object.entries(state.appMap).some(([other, key]) => other !== id && other.startsWith(`${store}:`) && key === before)) continue;
    let names = [];
    try {
      names = readdirSync(path.join(root, before));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    for (const name of names.filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n))) {
      const file = path.join(root, before, name);
      const day = JSON.parse(readFileSync(file, 'utf8'));
      const going = day.numbers.filter((n) => n.dims.store === store);
      if (going.length === 0) continue;
      putNumbers(after, day.date, going, { root });
      writeJsonAtomic(file, { ...day, numbers: day.numbers.filter((n) => n.dims.store !== store) });
    }
    moved.push({ id, from: before, to: after });
  }
  state.appMap = now;
  return moved;
}

// apps.json while a run works on it: what the stores mention is added as it turns up.
export function openApps(root) {
  const apps = readApps({ root });
  const save = () => writeApps(apps, { root });
  return {
    apps,
    save,
    // the key of a store's app; one never seen before is added, so that no sale is dropped
    keyOf(store, found) {
      const known = place(apps, store, found, [found]);
      if (known && !known[1]) return known[0].key;
      addFound(apps, store, [found]);
      save();
      return place(apps, store, found, [found])[0].key;
    },
    bySku: (sku) => apps.find((a) => a.apple?.sku !== undefined && a.apple.sku === sku)?.key ?? null,
  };
}
