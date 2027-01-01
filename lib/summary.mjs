// The hand-off summary (design 6.15): one sentence, then what only the owner can do, then status.
// It only reads the run and the app's store/ folder, and every count in it is counted from those files.
// Anything not made yet is normal and is simply left out or said to be missing.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readAssets } from './assets.mjs';
import { chase } from './learnings.mjs';
import { FIELDS, readField } from './listing.mjs';
import { appPaths, runPaths } from './paths.mjs';
import { loadProfile } from './profile.mjs';
import { STORES, loadRun, readJsonl } from './run-record.mjs';
import { entries } from './specs.mjs';

const STORE_NAMES = { apple: 'the App Store', play: 'Google Play' };
const PREFIX = { apple: 'App Store', play: 'Google Play' };
const CONSOLES = {
  apple: { name: 'App Store Connect', url: 'https://appstoreconnect.apple.com/' },
  play: { name: 'Play Console', url: 'https://play.google.com/console/' },
};

// The owner's alone in every run, whatever else was done.
const ALWAYS = [
  'Accept any open store agreements.',
  'Check that banking and tax details are complete.',
  'Upload the build.',
  'Read the drafts in the store console.',
  'Submit for review.',
];
const NEVER = 'Accepting agreements, banking and tax, uploading the build, reading the drafts and submitting '
  + 'are yours alone; the routine never does them.';

// null when the file is not there. A broken one is an error: reading it as empty would hide a blocker.
function readJson(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`not valid JSON: ${file}`);
  }
}

const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// A reason written as a sentence of its own, cut down to sit inside ours.
function clause(why) {
  const first = oneLine(why ?? 'no reason was recorded').split(/(?<=\.)\s+(?=[A-Z])/)[0].replace(/\.+$/, '');
  return first.replace(/^(There|The|A|An|No|Whether|What|Store|This|Its)\b/, (word) => word.toLowerCase());
}

function gather(appDir, runId) {
  const record = loadRun(appDir, runId);
  const paths = runPaths(appDir, runId);
  const { stores } = record.answers;
  const inRun = (store) => store === null || stores.includes(store);
  const readiness = readJson(paths.readiness);
  const lines = (readiness?.lines ?? []).filter((l) => inRun(l.store));
  const push = readJson(path.join(paths.pushDir, 'result.json'));
  // the push's own mode counts over the run's flag: it says what really left the machine
  const rehearsal = push?.mode ? push.mode !== 'live' : record.rehearsal !== false;
  return {
    appDir, record, paths, stores, lines, push, rehearsal,
    checked: readiness !== null,
    profile: loadProfile(appDir),
    stops: readJsonl(paths.stops),
    log: readJsonl(path.join(paths.browser, 'log.jsonl')),
    ...listingOnDisk(appDir, stores),
  };
}

// What the listing holds: pictures per slot (listed and really there) and text fields filed per store.
function listingOnDisk(appDir, stores) {
  const { listing } = appPaths(appDir);
  const pictures = new Map();
  let missingPictures = 0;
  for (const { file, slot } of readAssets(appDir).pictures) {
    if (existsSync(path.join(listing, file))) pictures.set(slot, (pictures.get(slot) ?? 0) + 1);
    else missingPictures += 1;
  }
  const fields = Object.fromEntries(stores.map((store) => [
    store, Object.keys(FIELDS[store]).filter((field) => readField(appDir, store, field) !== null).length,
  ]));
  return { pictures, missingPictures, fields };
}

const prepared = (data, store) => data.fields[store] > 0
  || [...data.pictures.keys()].some((slot) => slot.startsWith(`${store}-`));

const blockersOf = (data, store) => data.lines.filter((l) => l.level === 'BLOCKER' && (l.store === store || l.store === null));

const pushOf = (data, store) => data.push?.stores?.find((s) => s.store === store);

// A rehearsed store the real push would refuse: what it would stop on, or null.
const wouldStop = (pushed) => (pushed?.state === 'rehearsed'
  ? /for real it would stop: (.*)$/s.exec(pushed.why ?? '')?.[1] ?? null : null);

function sentenceFor(data) {
  const { record, stores, rehearsal } = data;
  const sent = [];
  const ready = [];
  const empty = [];
  const held = [];
  for (const store of stores) {
    const name = STORE_NAMES[store];
    const pushed = pushOf(data, store);
    const [blocker] = blockersOf(data, store);
    if (pushed?.state === 'failed') held.push(`the push to ${name} failed because ${clause(pushed.why)}`);
    else if (pushed?.state === 'sent' && !rehearsal) sent.push(name);
    else if (pushed?.state === 'skipped') held.push(`${name} was skipped because ${clause(blocker?.text ?? pushed.why)}`);
    else if (wouldStop(pushed)) held.push(`a real push to ${name} would stop because ${clause(wouldStop(pushed))}`);
    else if (blocker) held.push(`${name} is blocked because ${clause(blocker.text)}`);
    else (prepared(data, store) ? ready : empty).push(name);
  }
  const app = record.app;
  const parts = [];
  if (sent.length) parts.push(`drafts for ${app} were sent to ${sent.join(' and ')}`);
  if (ready.length) {
    const waiting = !rehearsal && !data.push ? ' but not sent yet' : '';
    parts.push(`drafts for ${app} were prepared for ${ready.join(' and ')}${waiting}`);
  }
  if (empty.length) parts.push(`no drafts for ${app} were prepared for ${empty.join(' or ')}`);
  parts.push(...held);
  const body = parts.join('; ');
  return rehearsal ? `Rehearsal only, nothing was sent to a store: ${body}.` : `${capital(body)}.`;
}

const linkOf = (store) => (store ? { link: CONSOLES[store].url } : {});

const shown = (answer) => {
  if (typeof answer === 'boolean') return answer ? 'yes' : 'no';
  if (Array.isArray(answer)) return answer.map(shown).join(', ');
  return typeof answer === 'object' && answer !== null ? JSON.stringify(answer) : oneLine(answer);
};

function stopStep(stop) {
  const where = CONSOLES[stop.store]?.name ?? 'the store console';
  return {
    text: `Fill the ${stop.form} form in ${where} by hand. The browser step stopped: ${oneLine(stop.reason)}`,
    ...linkOf(CONSOLES[stop.store] ? stop.store : null),
    picture: stop.picture,
    drafted: stop.answers ?? [],
  };
}

// The five that are always the owner's can take readiness lines about the same job under them.
const FOLDS = [/^account\..*agreement/, /^account\.(banking|tax)$/];

// The other lines, grouped by what the owner does. An id no pattern knows lands in "Also".
const GROUPS = [
  ['Decide.', /^(audience\.|price\.|specs\.question\.)/],
  ['Confirm once.', /^(upkeep\.|account\.)/],
  ['Read and publish.', /^links\./],
  ['Check.', /^(licence\.|lookalike|notes\.|devices\.|build\.|record\.|specs\.)/],
  ['Also.', /./],
];

// one link fits "link"; with two stores both are listed in "links"
function linksFor(stores) {
  const consoles = STORES.filter((s) => stores.includes(s)).map((s) => CONSOLES[s]);
  if (consoles.length === 0) return {};
  return { link: consoles[0].url, ...(consoles.length > 1 ? { links: consoles } : {}) };
}

const point = (line, named = true) => ({
  text: `${named && line.store ? `${PREFIX[line.store]}: ` : ''}${oneLine(line.text)}`,
  ...(line.fix ? { fix: oneLine(line.fix) } : {}),
  id: line.id,
});

// One item per store that has a blocker; a blocker of no one store goes under all the run's stores.
function blockerSteps(data, blockers) {
  return [...data.stores, null].flatMap((store) => {
    const here = blockers.filter((l) => l.store === store);
    if (here.length === 0) return [];
    const stores = store ? [store] : data.stores;
    return [{
      text: `Fix before anything can go to ${stores.map((s) => STORE_NAMES[s]).join(' or ')}.`,
      points: here.map((l) => point(l, false)),
      ...linksFor(stores),
    }];
  });
}

function groupSteps(lines) {
  const left = [...lines];
  return GROUPS.flatMap(([text, pattern]) => {
    const here = left.filter((l) => pattern.test(l.id));
    for (const l of here) left.splice(left.indexOf(l), 1);
    if (here.length === 0) return [];
    return [{ text, points: here.map((l) => point(l)), ...linksFor(here.map((l) => l.store)) }];
  });
}

// what sl-push could not send: {store, item, why}
const handStep = ({ store, item, why }) => ({
  text: `${PREFIX[store] ?? store}, ${item}: ${oneLine(why)}`,
  ...linkOf(CONSOLES[store] ? store : null),
});

// The presses a saved form leaves to the owner (publishing an answer, submitting a rating): only the
// browser's log has them. A page saved twice is still one thing to do.
function ownerNextSteps(log) {
  const saves = log.entries.filter((e) => e.decision === 'allowed' && e.result?.saved && e.result.ownerNext);
  if (saves.length === 0) return [];
  const texts = saves.map((e) => `${PREFIX[e.store] ?? e.store}, ${e.form}: ${oneLine(e.result.ownerNext)}`);
  return [{
    text: 'Finish the saved forms: these presses are yours alone.',
    points: [...new Set(texts)].map((text) => ({ text })),
    ...linksFor(saves.map((e) => e.store)),
  }];
}

// Most blocking first; the five that are always the owner's come last, in the order they are done.
function needsFor(data) {
  const blockers = data.lines.filter((l) => l.level === 'BLOCKER');
  const open = data.lines.filter((l) => l.level === 'NEEDS_OWNER');
  const folded = (i) => (FOLDS[i] ? open.filter((l) => FOLDS[i].test(l.id)) : []);
  const failed = (data.push?.stores ?? []).filter((s) => s.state === 'failed').map((s) => ({
    text: `The push to ${STORE_NAMES[s.store] ?? s.store} failed: ${oneLine(s.why ?? 'no reason was recorded')}\nFix that, then push again.`,
    ...linkOf(CONSOLES[s.store] ? s.store : null),
  }));
  const stopping = (data.push?.stores ?? []).filter(wouldStop).map((s) => ({
    text: `A real push to ${STORE_NAMES[s.store] ?? s.store} would stop: ${oneLine(wouldStop(s))}\nFix that, then push again.`,
    ...linkOf(CONSOLES[s.store] ? s.store : null),
  }));
  const always = ALWAYS.map((text, i) => ({
    text,
    ...(folded(i).length ? { points: folded(i).map((l) => point(l)) } : {}),
    ...linksFor(data.stores),
  }));
  return [
    ...blockerSteps(data, blockers),
    ...failed,
    ...stopping,
    ...groupSteps(open.filter((l) => !FOLDS.some((fold) => fold.test(l.id)))),
    ...data.stops.entries.map(stopStep),
    ...(data.push?.handSteps ?? []).map(handStep),
    ...ownerNextSteps(data.log),
    ...always,
  ];
}

function madeLines(data) {
  const out = [];
  const slots = entries('screenshot-slot').filter((s) => data.stores.includes(s.store));
  for (const slot of slots) {
    const n = data.pictures.get(slot.id);
    if (n) out.push(`Screenshots, ${slot.label ?? slot.id}: ${n}.`);
  }
  if (!slots.some((s) => data.pictures.has(s.id))) out.push('Screenshots: none.');
  if (data.stores.includes('play')) {
    const feature = data.pictures.get('play-feature-graphic');
    if (feature) out.push(`Feature graphic: ${feature}.`);
  }
  if (data.missingPictures) {
    out.push(`${plural(data.missingPictures, 'listed picture')} ${data.missingPictures === 1 ? 'is' : 'are'} missing from disk.`);
  }

  const cuts = readJson(data.paths.cuts)?.cuts ?? [];
  const there = cuts.filter((c) => c.file && existsSync(path.join(data.paths.cutsDir, c.file)));
  out.push(there.length ? `Cuts: ${there.length}.` : 'Cuts: none.');
  for (const c of there) out.push(`Cut ${c.id}: ${c.seconds} s${c.ok ? '' : ', failed its check'}.`);
  const gone = cuts.length - there.length;
  if (gone) out.push(`${plural(gone, 'listed cut')} ${gone === 1 ? 'is' : 'are'} missing from disk.`);

  for (const store of data.stores) out.push(`Text fields filed for ${STORE_NAMES[store]}: ${data.fields[store]}.`);

  const options = (readJson(path.join(data.paths.iconDir, 'options.json'))?.options ?? [])
    .filter((o) => existsSync(path.join(data.paths.iconDir, o.file)));
  const choice = readJson(data.paths.decisions)?.iconChoice;
  if (choice) out.push(`Icon: option ${choice} picked, of ${plural(options.length, 'option')}.`);
  else out.push(options.length ? `Icon: not picked yet, ${plural(options.length, 'option')}.` : 'Icon: no options made.');
  return out;
}

function checkLines(data) {
  const out = [];
  if (!data.checked) out.push('Readiness: not checked.');
  const validation = readJson(data.paths.validation);
  if (!validation) out.push('Validation: not run.');
  else {
    const files = validation.files ?? [];
    const failed = files.filter((f) => !f.ok).length;
    out.push(validation.ok
      ? `Validation: passed, ${plural(files.length, 'check')}.`
      : `Validation: failed, ${failed} of ${plural(files.length, 'check')}.`);
  }
  // a rehearsal's stores are "rehearsed": that is what would have been sent
  const went = data.rehearsal ? 'rehearsed' : 'sent';
  const named = (keep) => (data.push?.stores ?? []).filter(keep).map((s) => STORE_NAMES[s.store] ?? s.store);
  const sent = named((s) => s.state === went && !wouldStop(s));
  const stopping = named(wouldStop);
  const verb = data.rehearsal ? 'Would be pushed' : 'Pushed';
  if (!data.push) out.push('Push: not run.');
  else out.push(`${verb}: ${sent.length ? sent.join(' and ') : 'nothing'}.`);
  if (stopping.length) out.push(`Would stop instead of being pushed: ${stopping.join(' and ')}.`);
  if (data.stops.skipped) {
    out.push(`${plural(data.stops.skipped, 'line')} of the browser stops file could not be read; look at ${data.paths.stops}.`);
  }
  if (data.log.skipped) {
    const file = path.join(data.paths.browser, 'log.jsonl');
    out.push(`${plural(data.log.skipped, 'line')} of the browser log could not be read; look at ${file}.`);
  }
  return out;
}

function followUpLines(data) {
  const out = data.profile.styleRules
    .filter((r) => r?.state === 'candidate')
    .map((r) => `Style rule waiting for wording, ${r.id}: ${oneLine(r.note)}`);
  const open = chase(data.appDir);
  if (open.length) {
    out.push(`Learnings with no follow-up measurement: ${open.length}.`);
    for (const e of open) out.push(`Not measured since ${e.date}, ${e.id}: ${oneLine(e.changed || e.seen)}`);
  }
  return out;
}

function noteLines(paths) {
  let text;
  try {
    text = readFileSync(paths.notes, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return text.split('\n').filter((l) => l.trim() !== '').map((l) => `Note: ${l.trim()}`);
}

function renderStep(step, i) {
  const [first, ...rest] = step.text.split('\n');
  const more = [...rest];
  const points = step.points ?? [];
  points.forEach((p, n) => {
    more.push(`- ${p.text}`);
    // lines that share a fix show it once, under the last of them
    if (p.fix && points[n + 1]?.fix !== p.fix) more.push(`  Fix: ${p.fix}`);
  });
  if (step.links) more.push(...step.links.map((c) => `${c.name}: ${c.url}`));
  else if (step.link) more.push(`Link: ${step.link}`);
  if (step.picture) more.push(`Picture: ${step.picture}`);
  if (step.drafted?.length) {
    more.push('Answers to type:', ...step.drafted.map((a) => `  ${a.field}: ${shown(a.answer)}`));
  }
  const indent = ' '.repeat(`${i + 1}. `.length);
  return [`${i + 1}. ${first}`, ...more.map((l) => `${indent}${l}`)].join('\n');
}

export function buildSummary(appDir, runId) {
  const data = gather(appDir, runId);
  const sentence = sentenceFor(data);
  const needsYou = needsFor(data);
  const status = [
    ...madeLines(data),
    ...checkLines(data),
    ...followUpLines(data),
    ...noteLines(data.paths),
    `Run folder: ${data.paths.dir}`,
  ];
  const text = [
    sentence,
    '',
    '## Needs you',
    '',
    ...needsYou.map(renderStep),
    '',
    NEVER,
    '',
    '## Status',
    '',
    ...status.map((l) => `- ${l}`),
    '',
  ].join('\n');
  return { sentence, needsYou, status, text };
}

export function writeSummary(appDir, runId) {
  const summary = buildSummary(appDir, runId);
  const file = runPaths(appDir, runId).summary;
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, summary.text);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return summary;
}
