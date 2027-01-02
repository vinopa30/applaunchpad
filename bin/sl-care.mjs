#!/usr/bin/env node
// Looks after an app that is out: reviews, support mail, crashes, alerts and one feedback list. What is
// posted or filed needs the owner's OK on the desk and the app's live switch.
import { runAlerts } from '../lib/care/alerts.mjs';
import { collectCrashes } from '../lib/care/crashes.mjs';
import { markFixed, ranked } from '../lib/care/feedback.mjs';
import { carePaths, readJson, readLines } from '../lib/care/files.mjs';
import { measure, start } from '../lib/care/learnings.mjs';
import { collectReviews, needsReply } from '../lib/care/reviews.mjs';
import { sendReplies } from '../lib/care/send.mjs';
import { addFaq, answers, intake, recordAnswered } from '../lib/care/support.mjs';
import { fileTasks, putTasks } from '../lib/care/tasks.mjs';
import { takeWork, writeWork } from '../lib/care/work.mjs';
import { Usage, cli, readInput } from '../lib/cli.mjs';
import { listAsks } from '../lib/desk.mjs';
import { modeFor } from '../lib/live-gate.mjs';
import { unfinished } from '../lib/once.mjs';
import { isDate } from '../lib/schema.mjs';

const USAGE = `usage:
  sl-care status                                       [--dir <app folder>]
  sl-care reviews                                      [--dir <app folder>]
  sl-care support --from <messages.json>               [--dir <app folder>]
  sl-care crashes [--stats <folder>]                   [--dir <app folder>]
  sl-care alerts [--today <date>] [--stats <folder>]   [--dir <app folder>]
  sl-care work replies|support|faq|feedback            [--dir <app folder>]
  sl-care take <filled.json>                           [--dir <app folder>]
  sl-care send                                         [--dir <app folder>]
  sl-care answers                                      [--dir <app folder>]
  sl-care answered <ask id> --on <date>                [--dir <app folder>]
  sl-care faq                                          [--dir <app folder>]
  sl-care feedback                                     [--dir <app folder>]
  sl-care tasks [<group id> ...] [--top <number>]      [--dir <app folder>]
  sl-care file                                         [--dir <app folder>]
  sl-care fixed <group id> --version <v> --on <date>   [--dir <app folder>]
  sl-care learnings start|measure [--stats <folder>]   [--dir <app folder>]`;

const today = new Date().toLocaleDateString('en-CA');
// The result is printed either way; the exit code says that something in it needs a look.
const look = (bad, result) => {
  if (bad) process.exitCode = 1;
  return result;
};

function status({ dir, profile }) {
  const paths = carePaths(dir);
  const onTheDesk = {};
  for (const { ask, state } of listAsks(dir, { part: 'care' })) {
    onTheDesk[ask.kind] ??= { waiting: 0, ok: 0, change: 0, no: 0 };
    onTheDesk[ask.kind][state ?? 'waiting'] += 1;
  }
  const alerts = readJson(paths.alerts, null);
  return {
    mode: { replies: modeFor(profile, 'replies'), tasks: modeFor(profile, 'tasks') },
    reviewsWithoutAnswer: readLines(paths.reviews).filter(needsReply).length,
    messagesWithoutAnswer: readLines(paths.support).filter((m) => !m.answeredOn && !m.noReply).length,
    notGrouped: ranked(dir, { today }).ungrouped,
    onTheDesk,
    alerts: alerts ? { checkedAt: alerts.checkedAt, open: alerts.open.map((o) => o.text) } : 'never checked',
    resultNotKnown: unfinished(dir).filter((u) => String(u.key).startsWith('care.')).map((u) => u.key),
  };
}

await cli('care', USAGE, {
  status: { run: status },
  reviews: {
    async run(ctx) {
      const out = await collectReviews({ ...ctx, today });
      return look(out.apple.failed || out.play.failed, out);
    },
  },
  support: {
    options: ['from'],
    run({ dir, options }) {
      if (!options.from) throw new Usage('name the file of messages with --from');
      return intake(dir, readInput(options.from));
    },
  },
  crashes: {
    options: ['stats'],
    async run({ dir, profile, options }) {
      const out = await collectCrashes({ dir, profile, today, root: options.stats });
      return look(out.apple.failed || out.play.failed, out);
    },
  },
  alerts: {
    options: ['today', 'stats'],
    run({ dir, profile, options }) {
      if (options.today !== undefined && !isDate(options.today)) throw new Usage('--today must be a date, YYYY-MM-DD');
      return runAlerts({ dir, profile, today: options.today ?? today, root: options.stats });
    },
  },
  work: { args: [1, 1], run: ({ dir, profile, args }) => writeWork({ dir, profile, kind: args[0], today }) },
  take: {
    args: [1, 1],
    run({ dir, profile, args }) {
      const out = takeWork({ dir, profile, filled: readInput(args[0]), today });
      return look(out.problems.length > 0, out);
    },
  },
  send: {
    async run({ dir, profile }) {
      const out = await sendReplies({ dir, profile, today });
      return look(out.held.length > 0, out);
    },
  },
  answers: { run: ({ dir, profile }) => answers({ dir, profile, today }) },
  answered: { args: [1, 1], options: ['on'], run: ({ dir, profile, args, options }) => recordAnswered({ dir, profile, id: args[0], on: options.on }) },
  faq: { run: ({ dir }) => addFaq({ dir, today }) },
  feedback: { run: ({ dir }) => ranked(dir, { today }) },
  tasks: {
    args: [0, 50],
    options: ['top'],
    run({ dir, profile, args, options }) {
      const top = Number(options.top ?? 10);
      if (!Number.isInteger(top) || top < 1) throw new Usage('--top must be a whole number');
      return putTasks({ dir, profile, today, ids: args, top });
    },
  },
  file: {
    async run({ dir, profile }) {
      const out = await fileTasks({ dir, profile, today });
      return look(out.held.length > 0, out);
    },
  },
  fixed: { args: [1, 1], options: ['version', 'on'], run: ({ dir, args, options }) => markFixed({ dir, id: args[0], version: options.version, on: options.on }) },
  learnings: {
    args: [1, 1],
    options: ['stats'],
    run({ dir, profile, args, options }) {
      if (!['start', 'measure'].includes(args[0])) throw new Usage(`unknown "${args[0]}" (use start or measure)`);
      return (args[0] === 'start' ? start : measure)({ dir, profile, today, root: options.stats });
    },
  },
});
