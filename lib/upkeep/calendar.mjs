// The renewals calendar: every date that can lapse, what breaks then, and how the date was read.
// store/upkeep/calendar.json is a list of {title, value, note, level: 'ok'|'soon'|'late', on?, ...}.
// A date nobody could tell has known: false, no "on", and is never "ok".
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { partDir } from '../paths.mjs';
import { appendJsonl, writeJsonAtomic } from '../run-record.mjs';
import { appKey } from '../stats.mjs';
import { settingsOf } from './settings.mjs';
import {
  contextFor, readAppleCertificates, readAppleProfiles, readDomain, readMac,
} from './sources.mjs';

export const DEADLINES = JSON.parse(readFileSync(new URL('./deadlines.json', import.meta.url), 'utf8'));

const DAY = 86_400_000;
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

const RANK = { late: 0, soon: 1, ok: 2 };
const SOON = 30;
const URGENT = 7;
const KEEP = 7; // days an earlier reading stands in for one that failed today
const STALE = 60; // days after which the list of store deadlines has to be read again

const filesOf = (appDir) => ({
  calendar: path.join(partDir(appDir, 'upkeep'), 'calendar.json'),
  log: path.join(partDir(appDir, 'upkeep'), 'renewals.jsonl'),
});
export const renewalsFile = (appDir) => filesOf(appDir).log;

export function readCalendar(appDir) {
  const file = filesOf(appDir).calendar;
  try {
    const rows = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(rows)) throw new Error('it is not a list');
    return rows;
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
}

// What no account tells. The owner types these once (sl-upkeep date <id> ...).
function typedOnly(profile) {
  const rows = [];
  if (profile.devices.apple.length) {
    rows.push({
      id: 'apple-membership', title: 'Apple Developer Program membership',
      breaks: 'The apps can no longer be downloaded, and nothing can be submitted. It can be renewed from 30 days before the end.',
      ask: 'developer.apple.com > Account > Membership details', source: 'https://developer.apple.com/support/renewal/',
    });
  }
  const sells = profile.price.amount !== 0 || profile.price.products.length > 0;
  if (profile.devices.apple.length && sells) {
    rows.push({
      id: 'apple-agreement', title: 'Apple Paid Apps agreement',
      breaks: 'Paid apps and in-app purchases cannot be sold until the Account Holder accepts it again.',
      ask: 'App Store Connect > Business > Agreements', source: 'https://developer.apple.com/support/renewal/',
    });
  }
  const keys = [['appleKey', 'apple-key', 'App Store Connect API key'], ['playServiceAccount', 'play-key', 'Google Play service account key'], ['vercelToken', 'vercel-token', 'Vercel access token']];
  for (const [name, id, title] of keys) {
    if (profile.keychain[name]) rows.push({ id, title, breaks: 'This toolkit can no longer read or send anything with it.', ask: 'the page it was made on; say "none" if it has no end date' });
  }
  const scheduled = Object.values(profile.channels ?? {}).some((c) => c?.schedulerId);
  if (profile.posting || scheduled) {
    rows.push({ id: 'scheduler', title: 'Post scheduler: plan and key', breaks: 'Posts that are waiting do not go out.', ask: 'the scheduler\'s billing page' });
  }
  return rows;
}

const plural = (n) => `${n} day${n === 1 ? '' : 's'}`;

function dated(item, { today, readOn, group }) {
  const days = daysBetween(today, item.on);
  const level = days < 0 || item.alarm === 'late' ? 'late' : days <= SOON || item.alarm === 'soon' ? 'soon' : 'ok';
  const when = days < 0 ? `${plural(-days)} ago` : days === 0 ? 'today' : `in ${plural(days)}`;
  const near = days >= 0 && days <= SOON ? [days <= URGENT ? `Within ${URGENT} days.` : `Within ${SOON} days.`] : [];
  return {
    id: item.id, group, title: item.title, value: `${item.on} (${when})`,
    note: [...near, item.breaks, item.note, `Read from: ${item.source}.`].filter(Boolean).join(' '),
    level, on: item.on, known: true, days, breaks: item.breaks, source: item.source, readOn,
  };
}

const settled = (item, value, { today, group }) => ({
  id: item.id, group, title: item.title, value, note: [item.breaks && `If it did: ${item.breaks}`, `Said by the owner on ${item.saidOn}.`].filter(Boolean).join(' '),
  level: 'ok', known: true, breaks: item.breaks, source: 'the owner', readOn: today,
});

// "soon" is the lowest level that is not ok: the reader has only ok, soon and late.
const unknown = (item, why, { today, group }) => ({
  id: item.id, group, title: item.title, value: 'not known',
  note: [why, item.breaks && `What breaks: ${item.breaks}`, item.ask && `Look at: ${item.ask}.`].filter(Boolean).join(' '),
  level: 'soon', known: false, breaks: item.breaks ?? '', source: null, readOn: today,
});

function typedRow(base, typed, ctx) {
  const breaks = typed.breaks || base.breaks || '';
  const item = { ...base, breaks, saidOn: typed.saidOn ?? 'an earlier day', source: `${typed.source || 'the owner'}${typed.saidOn ? `, typed in on ${typed.saidOn}` : ', typed in'}` };
  if (typed.state) return settled(item, typed.state === 'done' ? 'done' : 'no end date', ctx);
  return dated({ ...item, on: typed.on, note: undefined, alarm: undefined }, { ...ctx, readOn: typed.saidOn ?? ctx.today });
}

function deadlineRows(profile, typed, today, list) {
  const ctx = { today, readOn: list.checkedOn, group: 'deadlines' };
  const stores = ['apple', 'play'].filter((s) => profile.devices[s].length);
  const rows = list.entries.filter((d) => stores.includes(d.store) && (!d.device || profile.devices[d.store].includes(d.device))).map((d) => {
    const said = typed.get(d.id);
    if (d.expected) {
      if (d.on < today) return unknown(d, `Expected around ${d.on}, but never confirmed from the store's page (${d.source}).`, ctx);
      const row = dated({ ...d, note: `Expected, not announced: ${d.given}.` }, ctx);
      return { ...row, value: `expected ${row.value}` };
    }
    if (said?.state === 'done') return settled({ ...d, saidOn: said.saidOn }, 'done', ctx);
    return dated({ ...d, note: `${d.given ? `Given as: ${d.given}. ` : ''}When the app meets it: sl-upkeep date ${d.id} done.` }, ctx);
  });
  if (stores.length && daysBetween(list.checkedOn, today) > STALE) {
    rows.push(unknown({ id: 'store-deadlines', title: 'The stores\' deadlines since the list was last read' },
      `The list was read from the stores' pages on ${list.checkedOn}, more than ${STALE} days ago. Read them again: ${list.pages.join(' , ')}.`, ctx));
  }
  return rows;
}

// The accounts and places dates are read from. Each fills its rows, or says why it cannot.
function groupsFor(profile, settings) {
  const apple = profile.devices.apple.length > 0;
  const domains = [...new Set([profile.site?.domain, ...(settings.domains ?? [])].filter(Boolean))];
  return [
    ...(apple ? [
      { id: 'apple-certificates', title: 'Signing certificates on the Apple account', breaks: 'New builds cannot be signed and uploaded.', read: readAppleCertificates },
      { id: 'apple-profiles', title: 'Provisioning profiles on the Apple account', breaks: 'New builds cannot be signed.', read: readAppleProfiles },
      { id: 'mac-signing', title: 'Signing certificates on this Mac', breaks: 'New builds cannot be signed on this Mac.', read: readMac },
    ] : []),
    ...domains.map((d) => ({
      id: `domain-${appKey(d)}`, title: `Domain ${d}`, breaks: 'The site stops, and with it the privacy and support pages the stores link to.', read: (ctx) => readDomain(ctx, d),
    })),
  ];
}

// Resolves to {rows, notes, rehearsal}. before: the rows of the last calendar.
export async function buildCalendar(appDir, profile, { today, before = [], deadlines = DEADLINES, ...seams }) {
  const settings = settingsOf(profile);
  const typed = new Map((settings.dates ?? []).map((d) => [appKey(d.what), d]));
  const source = contextFor(appDir, profile, { today, ...seams });
  const rows = [];
  const notes = [];

  for (const base of typedOnly(profile)) {
    const ctx = { today, group: 'typed' };
    const said = typed.get(base.id);
    rows.push(said ? typedRow(base, said, ctx) : unknown(base, 'No account tells this date; the owner types it in once.', ctx));
  }
  for (const group of groupsFor(profile, settings)) {
    const ctx = { today, readOn: today, group: group.id };
    try {
      const got = await group.read(source);
      notes.push(...got.notes);
      for (const item of got.items) {
        const said = typed.get(item.id);
        // the same certificate, seen on the account and on this Mac, is one date
        if (group.id === 'mac-signing' && rows.some((r) => r.group.startsWith('apple-') && r.on === item.on)) continue;
        // "none", said after it lapsed: not needed any more. A newer date of the same thing counts again.
        if (said?.state === 'none' && item.on < today && said.saidOn >= item.on) rows.push(settled({ ...item, saidOn: said.saidOn }, `not needed any more (lapsed ${item.on})`, ctx));
        else rows.push(dated(item, ctx));
      }
    } catch (err) {
      const kept = before.filter((r) => r.group === group.id && r.known && r.on && r.readOn <= today && daysBetween(r.readOn, today) <= KEEP && r.source !== 'the owner');
      if (typed.has(group.id)) rows.push(typedRow(group, typed.get(group.id), ctx));
      else if (kept.length) {
        rows.push(...kept.map((r) => {
          const row = dated({ ...r, note: `Could not be read today (${err.message}); this was read on ${r.readOn}.` }, { ...ctx, readOn: r.readOn });
          // what was wrong then is not better because nobody could look
          return RANK[r.level] < RANK[row.level] ? { ...row, level: r.level } : row;
        }));
      } else rows.push(unknown(group, `Could not be read: ${err.message}.`, ctx));
    }
  }
  rows.push(...deadlineRows(profile, typed, today, deadlines));

  // what the owner typed beyond the things known above
  const used = new Set([...rows.map((r) => r.id), ...deadlines.entries.map((d) => d.id)]);
  for (const [id, said] of typed) {
    if (!used.has(id)) rows.push(typedRow({ id, title: said.what }, said, { today, group: 'typed' }));
  }
  rows.sort((a, b) => RANK[a.level] - RANK[b.level] || (a.on ?? '9999').localeCompare(b.on ?? '9999') || a.id.localeCompare(b.id));
  return { rows, notes, rehearsal: source.rehearsal };
}

// A later date than last time means it was renewed. How close it was is kept for the learnings:
// only what was seen is written down, so a lapse nobody looked at is not claimed.
function renewals(before, rows, today) {
  const old = new Map(before.filter((r) => r.on && r.group !== 'deadlines').map((r) => [r.id, r]));
  return rows.filter((r) => r.on && old.has(r.id) && r.on > old.get(r.id).on).map((r) => {
    const was = old.get(r.id);
    return {
      id: r.id, title: r.title, was: was.on, now: r.on, noticed: today,
      daysLeft: daysBetween(today, was.on), seenLate: was.level === 'late' && was.days < 0, breaks: r.breaks,
    };
  });
}

export async function writeCalendar(appDir, profile, options) {
  const before = readCalendar(appDir);
  const { rows, notes, rehearsal } = await buildCalendar(appDir, profile, { ...options, before });
  const files = filesOf(appDir);
  for (const event of renewals(before, rows, options.today)) appendJsonl(files.log, event);
  writeJsonAtomic(files.calendar, rows);
  return { file: files.calendar, asOf: options.today, rehearsal, counts: countsOf(rows), rows, notes };
}

export function countsOf(rows) {
  const count = (fits) => rows.filter(fits).length;
  return {
    late: count((r) => r.level === 'late'),
    within7: count((r) => r.known && r.level === 'soon' && r.days <= URGENT),
    soon: count((r) => r.known && r.level === 'soon'),
    notKnown: count((r) => !r.known),
    ok: count((r) => r.level === 'ok'),
  };
}

// The names sl-upkeep date accepts without --breaks, because what breaks is known.
export function knownDates(appDir, profile) {
  return new Map([
    ...readCalendar(appDir).map((r) => [r.id, { breaks: r.breaks }]),
    ...typedOnly(profile).map((r) => [r.id, r]),
    ...groupsFor(profile, settingsOf(profile)).map((g) => [g.id, g]),
    ...DEADLINES.entries.map((d) => [d.id, d]),
  ]);
}

export const isDeadline = (id) => DEADLINES.entries.find((d) => d.id === id) ?? null;
