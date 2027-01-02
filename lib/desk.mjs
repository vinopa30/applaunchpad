// The desk: everything the owner is asked outside a Store run (a site version, a domain, a post, a reply,
// a rollout, a test). A part puts an "ask" on the desk; the owner marks it on the desk page; the part may
// act only on approvedAsk(). A mark holds a fingerprint of what was shown, so a changed ask is unmarked.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { appPaths, deskPaths, PART_FOLDERS } from './paths.mjs';
import { writeJsonAtomic } from './run-record.mjs';
import { isDate } from './schema.mjs';

const ID = /^[a-z0-9]+(?:[.\-][a-z0-9]+)*$/;
export const STATES = Object.freeze(['ok', 'change', 'no']);
const KNOWN = ['id', 'part', 'kind', 'title', 'facts', 'media', 'choices', 'text', 'textLimit', 'warning', 'money', 'why', 'answerBy', 'data', 'madeAt'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';

// One spelling for a value, whatever order its fields were written in.
export const canonical = (value) => JSON.stringify(value, (key, v) => (
  isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v
));
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// A file named relative to store/, really inside it, or null.
export function fileInStore(appDir, named) {
  const { store } = appPaths(appDir);
  if (typeof named !== 'string' || named.includes('\0')) return null;
  try {
    const real = realpathSync(path.resolve(store, named));
    const inside = path.relative(realpathSync(store), real);
    if (inside === '' || inside.startsWith('..') || path.isAbsolute(inside) || !statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

function problemsOf(appDir, ask) {
  const out = [];
  const say = (ok, text) => { if (!ok) out.push(text); };
  for (const key of Object.keys(ask)) say(KNOWN.includes(key), `"${key}" is not a known field`);
  say(ID.test(ask.id ?? ''), 'id must be small letters, digits, dots and dashes');
  say(PART_FOLDERS.includes(ask.part), `part must be one of ${PART_FOLDERS.join(', ')}`);
  say(isText(ask.kind), 'kind is missing');
  say(isText(ask.title), 'title is missing');
  say(Array.isArray(ask.facts ?? []) && (ask.facts ?? []).every((f) => isText(f?.label) && ['string', 'number'].includes(typeof f?.value)), 'facts must be a list of {label, value}');
  say(Array.isArray(ask.media ?? []) && (ask.media ?? []).every((m) => fileInStore(appDir, m)), 'every media file must exist inside store/');
  say(ask.choices === undefined || (Array.isArray(ask.choices) && ask.choices.length > 1
    && ask.choices.every((c) => isText(c?.id) && isText(c?.label))
    && new Set(ask.choices.map((c) => c.id)).size === ask.choices.length), 'choices must be two or more {id, label, note?} with different ids');
  say(ask.text === undefined || typeof ask.text === 'string', 'text must be text');
  say(ask.textLimit === undefined || (Number.isInteger(ask.textLimit) && ask.textLimit > 0), 'textLimit must be a whole number');
  say(ask.money === undefined || (Number.isInteger(ask.money?.cents) && ask.money.cents >= 0 && /^[A-Z]{3}$/.test(ask.money?.currency ?? '')), 'money must be {cents, currency}');
  say(ask.answerBy === undefined || isDate(String(ask.answerBy).slice(0, 10)), 'answerBy must be a date');
  return out;
}

const askFile = (appDir, id) => {
  if (!ID.test(id ?? '')) throw new Error(`not an ask id: "${id}"`);
  return path.join(deskPaths(appDir).asks, `${id}.json`);
};

function readJson(file, missing) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return missing;
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
}

// What the owner sees, without when it was made: putting the same ask again keeps its mark.
function fingerprint(appDir, ask) {
  const { madeAt, ...shown } = ask;
  const files = (ask.media ?? []).map((m) => {
    const file = fileInStore(appDir, m);
    return file ? sha256(readFileSync(file)) : 'missing';
  });
  return sha256(canonical({ shown, files }));
}

// Adds an ask, or replaces one of the same id.
export function putAsk(appDir, ask) {
  const problems = isObject(ask) ? problemsOf(appDir, ask) : ['an ask must be an object'];
  if (problems.length > 0) throw new Error(`this cannot be asked:\n- ${problems.join('\n- ')}`);
  const value = { ...ask, madeAt: new Date().toISOString() };
  writeJsonAtomic(askFile(appDir, ask.id), value);
  return value;
}

export function removeAsk(appDir, id) {
  rmSync(askFile(appDir, id), { force: true });
}

export function readAsk(appDir, id) {
  return readJson(askFile(appDir, id), null);
}

const readMarks = (appDir) => readJson(deskPaths(appDir).decisions, {});

// The ask with the owner's mark: state is null while unmarked, or when what was marked has changed.
export function askState(appDir, id) {
  const ask = readAsk(appDir, id);
  if (!ask) return null;
  const marks = readMarks(appDir);
  const mark = Object.hasOwn(marks, id) ? marks[id] : null;
  const holds = mark !== null && mark.seen === fingerprint(appDir, ask);
  const tooLong = ask.textLimit !== undefined && [...(ask.text ?? '')].length > ask.textLimit;
  return {
    ask,
    state: holds ? mark.state : null,
    changed: mark !== null && !holds,
    choice: holds ? mark.choice ?? null : null,
    note: holds ? mark.note ?? '' : '',
    at: holds ? mark.at : null,
    unusable: tooLong ? `the text is longer than ${ask.textLimit} characters` : null,
  };
}

export function listAsks(appDir, { part, kind } = {}) {
  let names;
  try {
    names = readdirSync(deskPaths(appDir).asks);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names.filter((n) => n.endsWith('.json')).map((n) => askState(appDir, n.slice(0, -5)))
    .filter((s) => (part === undefined || s.ask.part === part) && (kind === undefined || s.ask.kind === kind))
    .sort((a, b) => (a.ask.madeAt < b.ask.madeAt ? -1 : a.ask.madeAt > b.ask.madeAt ? 1 : 0) || (a.ask.id < b.ask.id ? -1 : 1));
}

// The only go-ahead a part may act on. Throws unless the owner's "ok" covers the ask as it is now.
// Returns {ask, choice, text, at}: use these, never a copy made earlier.
export function approvedAsk(appDir, id) {
  const found = askState(appDir, id);
  if (!found) throw new Error(`nothing called "${id}" was asked`);
  if (found.changed) throw new Error(`"${id}" changed after the owner marked it; it must be looked at again`);
  if (found.state !== 'ok') {
    throw new Error(`the owner has not approved "${id}"${found.state ? ` (marked ${found.state}${found.note ? `: ${found.note}` : ''})` : ''}`);
  }
  if (found.unusable) throw new Error(`"${id}" cannot be used: ${found.unusable}`);
  return { ask: found.ask, choice: found.choice, text: found.ask.text ?? null, at: found.at };
}

// Called by the desk page only. Nothing else in the toolkit marks for the owner.
export function markAsk(appDir, id, { state, note, choice, seen } = {}) {
  const found = askState(appDir, id);
  if (!found) throw new Error(`nothing called "${id}" was asked`);
  if (state !== null && !STATES.includes(state)) throw new Error(`state must be ${STATES.join(', ')} or null`);
  const print = fingerprint(appDir, found.ask);
  if (seen !== undefined && seen !== print) throw new Error('this changed while the page was open; look at it again');
  const marks = readMarks(appDir);
  if (state === null) delete marks[id];
  else {
    if (state === 'ok' && found.unusable) throw new Error(`cannot be ok: ${found.unusable}`);
    if (state === 'ok' && found.ask.choices && !found.ask.choices.some((c) => c.id === choice)) throw new Error('pick one of the choices first');
    marks[id] = { state, ...(isText(note) ? { note: note.trim() } : {}), ...(choice ? { choice } : {}), at: new Date().toISOString(), seen: print };
  }
  writeJsonAtomic(deskPaths(appDir).decisions, marks);
  return askState(appDir, id);
}

// The owner's own wording. It clears the mark, because the text is no longer what was marked.
export function editAsk(appDir, id, text) {
  const ask = readAsk(appDir, id);
  if (!ask) throw new Error(`nothing called "${id}" was asked`);
  if (ask.text === undefined) throw new Error(`"${id}" has no text to edit`);
  if (typeof text !== 'string') throw new Error('the text is missing');
  const { madeAt, ...rest } = ask;
  putAsk(appDir, { ...rest, text });
  return askState(appDir, id);
}

export const askPrint = (appDir, id) => fingerprint(appDir, readAsk(appDir, id));
