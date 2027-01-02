#!/usr/bin/env node
// What can lapse, whether the signing keys are safe, the lower-fee programmes, and the month's money.
// Reads only. Renewing, accepting, enrolling and paying are the owner's; the commands with --on write down
// what the owner said.
import { cli, readInput, Usage } from '../lib/cli.mjs';
import { isDate } from '../lib/schema.mjs';
import { appKey } from '../lib/stats.mjs';
import { isDeadline, knownDates, writeCalendar } from '../lib/upkeep/calendar.mjs';
import { feesReport } from '../lib/upkeep/fees.mjs';
import { checkKeystores } from '../lib/upkeep/keystores.mjs';
import { proposeLearnings, startLearnings } from '../lib/upkeep/learn.mjs';
import { writeMonth } from '../lib/upkeep/money.mjs';
import {
  recordDate, recordEnrolled, recordLists, recordPlaySigning,
} from '../lib/upkeep/settings.mjs';

const USAGE = `usage:
  sl-upkeep calendar
  sl-upkeep date <what> <YYYY-MM-DD|none|done> [--breaks <text>] [--source <text>] --on <date>
  sl-upkeep keys
  sl-upkeep play-signing yes|no --on <date>
  sl-upkeep fees
  sl-upkeep enrolled apple|play yes|no --on <date>
  sl-upkeep lists --from <file.json> --on <date>
  sl-upkeep money --month <YYYY-MM> [--all] [--no-payout apple|play|apple,play]
  sl-upkeep learnings [start]
[--dir <app folder>] goes with every command. --on is the day the owner said it, never a guess.
date: "none" = it has no end date, or is not needed any more; "done" = the app meets this store deadline.
lists: {"keystores": [...], "fixedCosts": [...], "domains": [...]}, any of them; each given list replaces the old one.`;

const today = () => new Date().toLocaleDateString('en-CA');
function said(options) {
  if (options.on === undefined) throw new Usage('--on is missing: the day the owner said it');
  if (isDate(options.on) && options.on > today()) throw new Error(`--on is the day the owner said it, and ${options.on} is still to come`);
  return options.on;
}

await cli('upkeep', USAGE, {
  calendar: { run: ({ dir, profile }) => writeCalendar(dir, profile, { today: today() }) },
  date: {
    args: [2, 2],
    options: ['breaks', 'source', 'on'],
    run({ dir, profile, args: [what, value], options }) {
      const on = said(options);
      const id = appKey(what);
      const known = knownDates(dir, profile).get(id);
      const deadline = isDeadline(id);
      if (value === 'done' && (!deadline || deadline.expected)) throw new Error(`"done" is for a store deadline that is announced, and "${what}" is not one`);
      if (deadline && value !== 'done') throw new Error(`"${what}" is the store's own deadline; only "done" can be said of it`);
      if (!options.breaks && !known?.breaks) throw new Error(`say what breaks when "${what}" lapses: --breaks "..."`);
      return recordDate(dir, { what: known ? id : what, value, breaks: options.breaks, usually: known?.breaks, source: options.source, on });
    },
  },
  keys: { run: ({ dir, profile }) => checkKeystores(dir, profile) },
  'play-signing': { args: [1, 1], options: ['on'], run: ({ dir, args: [answer], options }) => recordPlaySigning(dir, { answer, on: said(options) }) },
  fees: { run: ({ profile }) => feesReport(profile, { today: today() }) },
  enrolled: { args: [2, 2], options: ['on'], run: ({ dir, args: [store, answer], options }) => recordEnrolled(dir, { store, answer, on: said(options) }) },
  lists: {
    options: ['from', 'on'],
    run({ dir, options }) {
      if (options.from === undefined) throw new Usage('--from is missing');
      return recordLists(dir, { lists: readInput(options.from), on: said(options) });
    },
  },
  money: {
    options: ['month', 'no-payout'],
    flags: ['all'],
    run({ dir, profile, options }) {
      if (options.month === undefined) throw new Usage('--month is missing');
      const noPayout = (options['no-payout'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      return writeMonth(dir, profile, { month: options.month, today: today(), all: options.all, noPayout });
    },
  },
  learnings: {
    args: [0, 1],
    run({ dir, args: [word] }) {
      if (word !== undefined && word !== 'start') throw new Usage(`unknown word "${word}"`);
      return word === 'start' ? startLearnings(dir, { today: today() }) : proposeLearnings(dir);
    },
  },
});
