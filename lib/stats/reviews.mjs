// The newest reviews per app, in <app>/reviews.json. The reviewer's name is never kept.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '../run-record.mjs';

const KEEP = 50;
const fileOf = (root, key) => path.join(root, key, 'reviews.json');

export function readReviews(root, key) {
  try {
    return JSON.parse(readFileSync(fileOf(root, key), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new Error(`cannot read ${fileOf(root, key)}: ${err.message}`);
  }
}

// list: [{id, at, stars, title, text, from}]. A review that was changed replaces what it was.
export function addReviews(root, key, store, list) {
  if (list.length === 0) return;
  const byId = new Map(readReviews(root, key).map((r) => [`${r.store} ${r.id}`, r]));
  for (const r of list) byId.set(`${store} ${r.id}`, { store, ...r });
  const newest = [...byId.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, KEEP);
  writeJsonAtomic(fileOf(root, key), newest);
}
