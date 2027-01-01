// What our own results taught, per section, in store/learnings/: a starting snapshot saved once, and
// one entry per learning in <section>.jsonl.
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { appPaths } from './paths.mjs';
import { appendJsonl, readJsonl } from './run-record.mjs';
import { assertValid } from './schema.mjs';

export const SECTIONS = Object.freeze([
  'store', 'site', 'release', 'dashboard', 'care', 'content', 'ads', 'upkeep', 'tests',
]);

// The section is part of a file name, so nothing outside the list gets near a path.
function fileOf(appDir, section, end) {
  if (!SECTIONS.includes(section)) {
    throw new Error(`unknown section "${section}" (use one of ${SECTIONS.join(', ')})`);
  }
  return path.join(appPaths(appDir).learnings, `${section}${end}`);
}

const entriesOf = (appDir, section) => readJsonl(fileOf(appDir, section, '.jsonl')).entries;
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
const measured = (entry) => entry.after !== undefined && entry.after !== null && entry.after !== '';

// Oldest first; entries of one date keep the order they were written in.
export function list(appDir, section) {
  const sections = section === undefined ? SECTIONS : [section];
  return sections.flatMap((s) => entriesOf(appDir, s)).sort(byDate);
}

export function addEntry(appDir, entry) {
  const file = fileOf(appDir, entry?.section, '.jsonl');
  const value = { ...entry, id: entry.id ?? `${entry.section}-${randomUUID().slice(0, 8)}` };
  assertValid('learning', value);
  if (list(appDir).some((e) => e.id === value.id)) throw new Error(`there is already a learning "${value.id}"`);
  appendJsonl(file, value);
  return value;
}

function checkSnapshot(snapshot) {
  const { date, numbers, note = '', ...extra } = snapshot ?? {};
  const unknown = Object.keys(extra)[0];
  if (unknown !== undefined) throw new Error(`a starting snapshot has date, numbers and note, not "${unknown}"`);
  const real = /^\d{4}-\d{2}-\d{2}$/.test(date)
    && new Date(`${date}T00:00:00Z`).toJSON()?.startsWith(date);
  if (!real) throw new Error('a starting snapshot needs its date, written YYYY-MM-DD');
  if (numbers === undefined || numbers === null || !['object', 'string'].includes(typeof numbers)) {
    throw new Error('a starting snapshot needs its numbers (an object, a list or text)');
  }
  if (typeof note !== 'string') throw new Error('the note of a starting snapshot must be text');
  return { date, numbers, note };
}

// Saved once: where we started is never rewritten.
export function saveStart(appDir, section, snapshot) {
  const file = fileOf(appDir, section, '.start.json');
  const value = checkSnapshot(snapshot);
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
    // unlike a rename, a link fails when the file is already there
    linkSync(temp, file);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    throw new Error(`${section} already has a starting snapshot (${file}); it is kept as it is`);
  } finally {
    rmSync(temp, { force: true });
  }
  return value;
}

function readStart(appDir, section) {
  const file = fileOf(appDir, section, '.start.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
}

// A change was made and never measured again: oldest first.
export function chase(appDir) {
  return list(appDir).filter((e) => !measured(e));
}

export function recordAfter(appDir, id, after) {
  if (after === undefined || after === null || after === '') throw new Error('say what happened after the change');
  const found = list(appDir).find((e) => e.id === id);
  if (!found) throw new Error(`no learning "${id}"`);
  if (measured(found)) throw new Error(`learning "${id}" already says what happened after; it is kept as it is`);
  const value = assertValid('learning', { ...found, after });
  const file = fileOf(appDir, found.section, '.jsonl');
  // line by line, so that a line this cannot read is kept rather than dropped
  const lines = readFileSync(file, 'utf8').split('\n').map((line) => {
    try {
      return JSON.parse(line).id === id ? JSON.stringify(value) : line;
    } catch {
      return line;
    }
  });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, lines.join('\n'));
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return value;
}

// The newest measurement: an entry's numbers, or what was measured after it.
function latestNumbers(entries) {
  const all = entries.flatMap((e) => {
    const seen = { date: e.date, numbers: e.numbers, from: e.id };
    if (!measured(e)) return [seen];
    const later = { date: e.after.date ?? e.date, numbers: e.after.numbers ?? e.after, from: e.id };
    return [seen, later];
  });
  return all.sort(byDate).at(-1) ?? null;
}

function words(numbers) {
  if (typeof numbers === 'string') return numbers;
  if (Array.isArray(numbers)) return numbers.map(words).join('; ');
  if (numbers === null || typeof numbers !== 'object') return String(numbers);
  return Object.entries(numbers)
    .map(([key, v]) => `${key}: ${v !== null && typeof v === 'object' ? JSON.stringify(v) : v}`)
    .join(', ');
}

const SURENESS = { 'split-test': 'proven by a split test', 'before-after': 'seen before and after', pattern: 'only a pattern so far' };

function render({ section, started, now, latest }) {
  const out = [
    `## ${section}`,
    '',
    'Where we started',
    started ? `  ${started.date}: ${words(started.numbers)}${started.note ? ` (${started.note})` : ''}`
      : '  No starting snapshot yet.',
    'Where we are now',
    now ? `  ${now.date}: ${words(now.numbers)}` : '  Nothing measured yet.',
    'What we learned and changed',
  ];
  if (latest.length === 0) out.push('  Nothing yet.');
  for (const e of latest) {
    out.push(
      `  - ${e.date} [${e.id}] ${e.seen} (${words(e.numbers)}; from ${e.source})`,
      `    Concluded: ${e.concluded} (${SURENESS[e.sureness]})`,
      `    Changed: ${e.changed || 'nothing'}`,
      `    After: ${measured(e) ? words(e.after) : 'not measured yet'}`,
    );
  }
  return out.join('\n');
}

// {sections: [{section, started, now, latest}], text}. Without a section, only those with something.
export function report(appDir, section) {
  const sections = (section === undefined ? SECTIONS : [section]).map((s) => {
    const entries = list(appDir, s);
    return {
      section: s,
      started: readStart(appDir, s),
      now: latestNumbers(entries),
      latest: entries.slice(-5).reverse(),
    };
  }).filter((s) => section !== undefined || s.started !== null || s.latest.length > 0);
  return { sections, text: sections.length === 0 ? 'No learnings yet.' : sections.map(render).join('\n\n') };
}
