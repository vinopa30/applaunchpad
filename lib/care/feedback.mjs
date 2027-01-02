// One list of what people say about the app, from every place they say it. The session decides which
// items are the same thing; the counting and ranking are done here, with the working shown.
import path from 'node:path';
import { partDir } from '../paths.mjs';
import { loadProfile } from '../profile.mjs';
import { readJsonl, writeJsonAtomic } from '../run-record.mjs';
import { isDate } from '../schema.mjs';
import { personal } from './check.mjs';
import { carePaths, clean, quote, readJson, readLines, short } from './files.mjs';
import { isSample } from './open.mjs';

const KINDS = ['bug', 'request', 'complaint'];
const SEVERITY = { 1: 'a wish', 2: 'gets in the way', 3: 'loses play, work or money' };
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const day = (v) => (isDate(String(v ?? '').slice(0, 10)) ? String(v).slice(0, 10) : null);

// Another part's file: a line that cannot be used is counted and passed over.
function others(file, toItem, sample) {
  const { entries, skipped } = readJsonl(file);
  const usable = entries.filter((e) => isText(e?.text));
  // recorded answers of a rehearsal are nobody's feedback, except in the sample app, where all is rehearsal
  const real = usable.filter((e) => sample || !/-rehearsal$/.test(e.source ?? ''));
  return { items: real.map(toItem), bad: skipped + entries.length - usable.length };
}

// Everything said, as {key, source, person, people, text, date, version}.
function gather(appDir) {
  const notes = [];
  const sample = isSample(loadProfile(appDir));
  const from = (name, file, toItem) => {
    const { items, bad } = others(file, toItem, sample);
    if (bad > 0) notes.push(`${bad} line(s) of ${name} could not be used.`);
    return items;
  };
  const { reviews, support, crashes } = carePaths(appDir);
  const said = (r) => [r.title ?? r.subject, r.text].filter(Boolean).join('\n');
  const items = [
    ...readLines(reviews).filter((r) => r.sort !== 'praise').map((r) => ({ key: `review:${r.key}`, source: `${r.store} review`, person: r.key, text: said(r), date: day(r.at), version: r.appVersion, rating: r.rating })),
    ...readLines(support).filter((m) => m.sort !== 'praise').map((m) => ({ key: m.key, source: 'support', person: m.person, text: said(m), date: m.date, version: null })),
    ...from('store/content/comments.jsonl', path.join(partDir(appDir, 'content'), 'comments.jsonl'), (c) => {
      const key = `comment:${short(c.id ?? JSON.stringify(c))}`;
      return { key, source: `comment${isText(c.channel) ? ` (${clean(c.channel, 20)})` : ''}`, person: key, text: c.text, date: day(c.date), version: null };
    }),
    ...from('store/release/feedback.jsonl', path.join(partDir(appDir, 'release'), 'feedback.jsonl'), (f) => {
      const key = `tester:${short(JSON.stringify([f.source, f.text, f.date, f.version]))}`;
      return { key, source: 'tester', person: key, text: f.text, date: day(f.date), version: f.version ?? null };
    }),
    ...(readJson(crashes, {}).play?.issues ?? []).map((c) => ({
      key: `crash:${c.id}`, source: 'crash report', person: null, users: c.users, text: [`${c.cause} at ${c.location}`, c.trace].filter(Boolean).join('\n'), date: c.lastSeen, version: c.versions?.at(-1) ?? null, crash: c,
    })),
  ];
  return { items: [...new Map(items.map((i) => [i.key, i])).values()], notes };
}

const readList = (appDir) => ({ groups: [], none: [], ...readJson(carePaths(appDir).feedback, {}) });
const save = (appDir, list) => writeJsonAtomic(carePaths(appDir).feedback, list);

// What has no group yet, for the work file.
export function groupWork(appDir, mark) {
  const list = readList(appDir);
  const placed = new Set([...list.none, ...list.groups.flatMap((g) => g.keys)]);
  return {
    groups: list.groups.map(({ id, title, kind, severity, details }) => ({ id, title, kind, severity, details })),
    newGroups: [],
    severities: SEVERITY,
    items: gather(appDir).items.filter((i) => !placed.has(i.key)).map((i) => ({ key: i.key, source: i.source, date: i.date, version: i.version, rating: i.rating ?? null, said: quote(i.text, mark), group: null })),
  };
}

export function takeGroups({ dir, filled, today }) {
  const list = readList(dir);
  const known = new Set(gather(dir).items.map((i) => i.key));
  const problems = [];
  const made = [];
  for (const g of filled.newGroups ?? []) {
    const wrong = [];
    if (!ID.test(g?.id ?? '') || g.id.length > 40 || g.id === 'none') wrong.push('id must be small letters, digits and dashes');
    if (!KINDS.includes(g?.kind)) wrong.push(`kind must be one of ${KINDS.join(', ')}`);
    if (!Object.hasOwn(SEVERITY, g?.severity ?? '')) wrong.push('severity must be 1, 2 or 3');
    for (const field of ['title', 'details']) {
      if (!isText(g?.[field])) wrong.push(`${field} is missing`);
      else wrong.push(...personal(g[field]).map((p) => `${field}: ${p}`));
    }
    const old = list.groups.find((x) => x.id === g?.id);
    if (old?.task) wrong.push('it was filed as a task already, so it is not reworded');
    if (wrong.length > 0) {
      problems.push({ key: g?.id ?? null, problems: wrong });
      continue;
    }
    const value = { title: clean(g.title, 120), kind: g.kind, severity: Number(g.severity), details: clean(g.details, 1500) };
    if (old) Object.assign(old, value);
    else list.groups.push({ id: g.id, ...value, keys: [], madeOn: today });
    made.push(g.id);
  }
  let placed = 0;
  for (const item of filled.items) {
    const group = list.groups.find((g) => g.id === item?.group);
    if (!known.has(item?.key) || (!group && item.group !== 'none')) {
      problems.push({ key: item?.key ?? null, problems: [known.has(item?.key) ? `there is no group "${item.group}" (use "none" for nothing to do)` : 'there is no such item'] });
      continue;
    }
    // one item is in one place
    list.none = list.none.filter((k) => k !== item.key);
    for (const g of list.groups) g.keys = g.keys.filter((k) => k !== item.key);
    (group ? group.keys : list.none).push(item.key);
    placed += 1;
  }
  save(dir, list);
  return { groups: made, placed, problems };
}

const age = (date, today) => Math.max(0, Math.round((Date.parse(today) - Date.parse(date)) / 86400000));
const freshness = (days) => (days === null ? 0.5 : days <= 14 ? 1 : days <= 60 ? 0.5 : 0.25);

// The groups, most pressing first. score = people × severity × how recent.
export function ranked(appDir, { today }) {
  const { items, notes } = gather(appDir);
  const byKey = new Map(items.map((i) => [i.key, i]));
  const list = readList(appDir);
  const groups = list.groups.map(({ keys, ...g }) => {
    const mine = keys.map((k) => byKey.get(k)).filter(Boolean);
    const wrote = new Set(mine.map((i) => i.person).filter(Boolean)).size;
    const crashed = mine.reduce((sum, i) => sum + (i.users ?? 0), 0);
    const people = wrote + crashed;
    const last = mine.map((i) => i.date).filter(Boolean).sort().at(-1) ?? null;
    const days = last ? age(last, today) : null;
    const fresh = freshness(days);
    const score = Number((people * g.severity * fresh).toFixed(2));
    return {
      ...g, people, wrote, crashed, last, score,
      working: `${people} people × ${g.severity} (${SEVERITY[g.severity]}) × ${fresh} (${days === null ? 'date not known' : `last seen ${days} days ago`}) = ${score}${crashed > 0 ? `. ${crashed} of them are users in Google Play's crash report, which counts everyone it happened to; the others are only those who wrote` : ''}`,
      sources: Object.fromEntries([...Map.groupBy(mine, (i) => i.source)].map(([s, l]) => [s, l.length])),
      crashes: mine.filter((i) => i.crash).map((i) => i.crash),
    };
  }).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  const placed = new Set([...list.none, ...list.groups.flatMap((g) => g.keys)]);
  if (items.some((i) => i.key.startsWith('comment:'))) notes.push('Each comment counts as one person: who wrote it is not recorded.');
  return { groups, ungrouped: items.filter((i) => !placed.has(i.key)).length, notes };
}

function change(appDir, id, value) {
  const list = readList(appDir);
  const group = list.groups.find((g) => g.id === id);
  if (!group) throw new Error(`there is no group "${id}" in the feedback list`);
  Object.assign(group, value);
  save(appDir, list);
  return group;
}

export const recordTask = (appDir, id, task) => change(appDir, id, { task });

export function markFixed({ dir, id, version, on }) {
  if (!isDate(on ?? '')) throw new Error('say the day the fix was out for everyone, YYYY-MM-DD');
  if (!isText(version)) throw new Error('say the version that has the fix');
  return { id, fixed: change(dir, id, { fixed: { version, on } }).fixed };
}
