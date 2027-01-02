// Does a thing once: buying, posting, replying, uploading. The record is made before the act, so a crash
// or a lost answer leaves "started", and that is never tried again without a person looking first.
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from './desk.mjs';
import { deskPaths } from './paths.mjs';
import { writeJsonAtomic } from './run-record.mjs';

// Throw this from the act when it is certain that nothing happened: only then may it be tried again.
export class NothingHappened extends Error {}

const fileOf = (appDir, key) => path.join(deskPaths(appDir).ledger, `${sha256(key).slice(0, 32)}.json`);

export function onceState(appDir, key) {
  try {
    return JSON.parse(readFileSync(fileOf(appDir, key), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    // an unreadable record counts as started: the safe reading
    return { key, state: 'started', at: null, problem: err.message };
  }
}

// Resolves to {result, already}. `already` is true when it was done before, and the act is not run.
export async function once(appDir, key, act) {
  if (typeof key !== 'string' || key === '') throw new Error('once needs a key');
  const file = fileOf(appDir, key);
  mkdirSync(path.dirname(file), { recursive: true });
  const at = new Date().toISOString();
  let fd;
  try {
    fd = openSync(file, 'wx');
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    const known = onceState(appDir, key);
    if (known?.state === 'done') return { result: known.result, already: true };
    throw new Error(`"${key}" was started ${known?.at ?? 'earlier'} and its result is not known; check by hand before trying again`);
  }
  try {
    writeSync(fd, `${JSON.stringify({ key, state: 'started', at })}\n`);
  } finally {
    closeSync(fd);
  }
  let result;
  try {
    result = await act();
  } catch (err) {
    if (err instanceof NothingHappened) rmSync(file, { force: true });
    throw err;
  }
  writeJsonAtomic(file, { key, state: 'done', at, doneAt: new Date().toISOString(), result: result ?? null });
  return { result: result ?? null, already: false };
}

// Acts whose result nobody knows, for a part's report.
export function unfinished(appDir) {
  let names;
  try {
    names = readdirSync(deskPaths(appDir).ledger);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names.filter((n) => n.endsWith('.json')).map((n) => {
    try {
      return JSON.parse(readFileSync(path.join(deskPaths(appDir).ledger, n), 'utf8'));
    } catch {
      return { key: n, state: 'started', at: null };
    }
  }).filter((r) => r.state !== 'done');
}
