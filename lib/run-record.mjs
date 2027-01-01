// The run record (run.json) and the small file writers the other scripts share.
import {
  appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync,
  readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { appPaths, isRunId, runPaths } from './paths.mjs';

export const PHASES = Object.freeze([
  'ready', 'research', 'plan', 'shoot', 'shots', 'icon', 'video', 'copy',
  'price', 'review', 'push', 'browser', 'summary', 'done',
]);

export const STORES = Object.freeze(['apple', 'play']);

// Write the whole file or nothing: a temporary file beside it, then a rename.
export function writeJsonAtomic(file, value) {
  const text = JSON.stringify(value, null, 2);
  if (text === undefined) throw new Error(`cannot write ${file}: the value has no JSON form`);
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${text}\n`);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function endsMidLine(file) {
  const fd = openSync(file, 'a+');
  try {
    const { size } = fstatSync(fd);
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}

export function appendJsonl(file, value) {
  const text = JSON.stringify(value);
  if (text === undefined) throw new Error(`cannot write ${file}: the value has no JSON form`);
  mkdirSync(path.dirname(file), { recursive: true });
  // start a fresh line if an earlier write was cut off, so this record is not glued to it
  appendFileSync(file, `${endsMidLine(file) ? '\n' : ''}${text}\n`);
}

// Returns { entries, skipped }. A line that is not whole JSON (a cut-off write) is skipped and counted.
export function readJsonl(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { entries: [], skipped: 0 };
    throw err;
  }
  const entries = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      skipped += 1;
    }
  }
  return { entries, skipped };
}

function localDate(now = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

// Oldest first: by date, then a..z before aa..zz.
function compareIds(a, b) {
  const order = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  return order(a.slice(0, 10), b.slice(0, 10)) || a.length - b.length || order(a, b);
}

function runIds(appDir) {
  try {
    return readdirSync(appPaths(appDir).runs).filter(isRunId).sort(compareIds);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function nextLetters(letters) {
  if (letters === '') return 'a';
  const head = letters.slice(0, -1);
  const last = letters.at(-1);
  return last === 'z' ? `${nextLetters(head)}a` : head + String.fromCharCode(last.charCodeAt(0) + 1);
}

export function createRun(appDir, { app, answers = {}, rehearsal = true, today = localDate() }) {
  if (!app) throw new Error('a run needs the app name');
  const stores = answers.stores ?? [...STORES];
  const unknown = stores.find((s) => !STORES.includes(s));
  if (unknown !== undefined) throw new Error(`unknown store "${unknown}" (use ${STORES.join(' or ')})`);
  if (stores.length === 0) throw new Error('a run needs at least one store');

  mkdirSync(appPaths(appDir).runs, { recursive: true });
  const last = runIds(appDir).filter((id) => id.startsWith(`${today}-`)).at(-1);
  let letters = nextLetters(last ? last.slice(today.length + 1) : '');
  let id;
  for (;;) {
    id = `${today}-${letters}`;
    try {
      mkdirSync(runPaths(appDir, id).dir); // fails if another run took this id first
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      letters = nextLetters(letters);
    }
  }
  const record = {
    id,
    app,
    phase: PHASES[0],
    answers: { stores, pcOk: answers.pcOk === true, feature: answers.feature ?? '' },
    produced: {},
    blockers: [],
    rehearsal,
    history: [{ phase: PHASES[0], at: new Date().toISOString() }],
  };
  writeJsonAtomic(runPaths(appDir, id).run, record);
  return record;
}

export function loadRun(appDir, id) {
  const file = runPaths(appDir, id).run;
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`no run ${id} (looked for ${file})`);
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`the run record is not valid JSON: ${file}`);
  }
}

// Call before the stage runs, so a resumed run starts from the right place.
// Going back to an earlier phase is allowed: that is how a stage is redone.
export function setPhase(appDir, id, phase) {
  if (!PHASES.includes(phase)) throw new Error(`unknown phase "${phase}" (use one of ${PHASES.join(', ')})`);
  const record = loadRun(appDir, id);
  record.phase = phase;
  record.history.push({ phase, at: new Date().toISOString() });
  writeJsonAtomic(runPaths(appDir, id).run, record);
  return record;
}

// The owner's yes to using the PC, given after the run was started.
export function setPcOk(appDir, id) {
  const record = loadRun(appDir, id);
  record.answers.pcOk = true;
  writeJsonAtomic(runPaths(appDir, id).run, record);
  return record;
}

// The newest run that has not reached "done", or null.
export function latestRun(appDir) {
  for (const id of runIds(appDir).reverse()) {
    let record;
    try {
      record = loadRun(appDir, id);
    } catch (err) {
      if (err.message.startsWith('no run ')) continue; // a folder with no record yet
      throw err;
    }
    if (record.phase !== 'done') return record;
  }
  return null;
}

export function appendNote(appDir, id, text) {
  loadRun(appDir, id);
  appendFileSync(runPaths(appDir, id).notes, `${String(text).replace(/\s*[\r\n]+\s*/g, ' ').trim()}\n`);
}
