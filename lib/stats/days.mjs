// Writing a day's report into the shared day files. A store corrects itself for days afterwards, so a
// report that is read again replaces everything it said before, also what it no longer mentions.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { putNumbers } from '../stats.mjs';
import { writeJsonAtomic } from '../run-record.mjs';

// Ad numbers whose campaign no app is known for. Kept and shown, never dropped.
export const UNMATCHED = 'unmatched-ads';

export const dimsKey = (dims) => JSON.stringify(Object.entries(dims ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));

const folders = (root) => {
  try {
    return readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
};

function change(root, key, date, edit) {
  const file = path.join(root, key, `${date}.json`);
  let day;
  try {
    day = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
  const numbers = edit(day.numbers);
  if (JSON.stringify(numbers) !== JSON.stringify(day.numbers)) writeJsonAtomic(file, { ...day, numbers });
}

// byApp: Map of app key -> numbers, all of one source. Numbers of that source on that date that are not in
// it are removed, in every app's file. `dims` narrows that to, say, one ad account; `only` to the apps
// a report is about.
export function putDay(date, source, byApp, { root, dims = {}, only } = {}) {
  for (const [key, numbers] of byApp) {
    if (numbers.some((n) => n.source !== source)) throw new Error(`a number of another source among those of ${source}`);
    if (numbers.length > 0) putNumbers(key, date, numbers, { root });
  }
  const inScope = (n) => n.source === source && Object.entries(dims).every(([k, v]) => n.dims[k] === v);
  for (const key of only ?? folders(root)) {
    const now = new Set((byApp.get(key) ?? []).map((n) => `${n.metric} ${dimsKey(n.dims)}`));
    change(root, key, date, (all) => all.filter((n) => !inScope(n) || now.has(`${n.metric} ${dimsKey(n.dims)}`)));
  }
}

// The store closed its books for these days: what it reported is no longer an estimate.
export function closeDays(source, from, to, { root }) {
  for (const key of folders(root)) {
    for (const name of readdirSync(path.join(root, key))) {
      const date = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(name)?.[1];
      if (!date || date < from || date > to) continue;
      change(root, key, date, (all) => all.map((n) => (n.source === source && n.estimated ? { ...n, estimated: false } : n)));
    }
  }
}

// Adds rows up into numbers: add(key, metric, dims, value), then list(key).
export function tally(source, asOf) {
  const sums = new Map();
  return {
    add(key, metric, dims, value, estimated = false) {
      const id = JSON.stringify([key, metric, dimsKey(dims)]);
      const known = sums.get(id) ?? { key, n: { metric, value: 0, dims, source, asOf, estimated } };
      // six decimals: enough for every currency, and the noise of adding fractions stays out
      known.n.value = Number((known.n.value + value).toFixed(6));
      known.n.estimated ||= estimated;
      sums.set(id, known);
    },
    byApp() {
      const out = new Map();
      for (const { key, n } of sums.values()) out.set(key, [...(out.get(key) ?? []), n]);
      return out;
    },
  };
}
