#!/usr/bin/env node
// The dashboard: collect each store's and ad platform's numbers once a day, and show them on one page.
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Usage, cli, readInput } from '../lib/cli.mjs';
import { isDate } from '../lib/schema.mjs';
import { STATS_DIR, readApps } from '../lib/stats.mjs';
import { addProfiles } from '../lib/stats/apps.mjs';
import { checkView } from '../lib/stats/check.mjs';
import { collect, findApps } from '../lib/stats/collect.mjs';
import { SOURCES, isOn, loadConfig } from '../lib/stats/config.mjs';
import { makeDemo } from '../lib/stats/demo.mjs';
import { importAds } from '../lib/stats/import.mjs';
import { compare, startSnapshot } from '../lib/stats/learn.mjs';
import { renderPage } from '../lib/stats/page.mjs';
import { writeSchedule } from '../lib/stats/schedule.mjs';
import { STATS_PORT, serve } from '../lib/stats/serve.mjs';
import { buildView } from '../lib/stats/view.mjs';

const USAGE = `usage:
  sl-stats apps     [--known] [--recorded <answers.json> --today <date>]
  sl-stats collect  [--since <date>] [--only <source>] [--page] [--recorded <answers.json> --today <date>]
  sl-stats import   <google-ads|tiktok|snapchat|reddit> <file.csv> [--app <app key>] [--currency <code>]
  sl-stats page     [--publishable] [--out <file.html>]
  sl-stats open     [--port <number>]
  sl-stats check
  sl-stats schedule --write [--at <hh:mm>]
  sl-stats learnings start <app key>
  sl-stats learnings compare <app key> --changed <date>
  sl-stats demo     [--root <empty folder>]

Each takes --root <folder> for another stats folder than the toolkit's own.
Sources (--only): ${SOURCES.join(', ')}.`;

const rootOf = ({ root }) => (root === undefined ? STATS_DIR : path.resolve(root));
const localDay = (now = new Date()) => [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');

function date(name, value) {
  if (value !== undefined && !isDate(value)) throw new Usage(`--${name} must be a real date written YYYY-MM-DD`);
  return value;
}

// Recorded answers are a rehearsal: their numbers must never land among the collected ones.
function recordedOf(options) {
  if (options.recorded === undefined) {
    if (options.today !== undefined) throw new Usage('--today is only for a rehearsal with --recorded');
    return {};
  }
  if (options.root === undefined || rootOf(options) === path.resolve(STATS_DIR)) throw new Usage('--recorded is a rehearsal and needs a --root of its own');
  return { recorded: readInput(options.recorded), ...(options.today ? { today: date('today', options.today), now: new Date(`${options.today}T12:00:00Z`) } : {}) };
}

function writePage(root, { publishable = false, out, today = localDay() } = {}) {
  const view = buildView(root, { today });
  const file = path.resolve(out ?? path.join(root, publishable ? 'dashboard-publishable.html' : 'dashboard.html'));
  writeFileSync(file, renderPage(view, { publishable }));
  return { file, apps: view.apps.length, stale: view.sources.filter((s) => s.state === 'stale').map((s) => `${s.source}, ${s.label}: ${s.why}`) };
}

function report(result) {
  // one source that failed is said in the exit code too, so that a scheduled run is not silently half done
  if (result.steps.some((s) => !s.ok)) process.exitCode = 1;
  return result;
}

const nothingOn = (root) => !SOURCES.some((s) => isOn(loadConfig(root), s));

await cli('stats', USAGE, {
  apps: {
    options: ['root', 'recorded', 'today'], flags: ['known'],
    async run({ options }) {
      const root = rootOf(options);
      if (options.known) return { apps: readApps({ root }) };
      if (nothingOn(root)) {
        const apps = readApps({ root });
        const problems = addProfiles(apps);
        return { apps, problems, note: 'no source is switched on in stats/config.json, so no store was asked' };
      }
      return report(await findApps(root, recordedOf(options)));
    },
  },
  collect: {
    options: ['root', 'since', 'only', 'recorded', 'today'], flags: ['page'],
    async run({ options }) {
      const root = rootOf(options);
      if (options.only !== undefined && !SOURCES.includes(options.only)) throw new Usage(`unknown source "${options.only}"`);
      const rehearsal = recordedOf(options);
      if (nothingOn(root)) throw new Error('no source is switched on in stats/config.json; nothing was read');
      const { apps, ...result } = await collect(root, { since: date('since', options.since), only: options.only, ...rehearsal });
      return report({ ...result, apps: apps.length, ...(options.page ? { page: writePage(root, { today: options.today }) } : {}) });
    },
  },
  import: {
    args: [2, 2], options: ['root', 'app', 'currency'],
    run: ({ args: [platform, file], options }) => importAds(rootOf(options), platform, file, { app: options.app, currency: options.currency }),
  },
  page: {
    options: ['root', 'out'], flags: ['publishable'],
    run: ({ options }) => writePage(rootOf(options), options),
  },
  open: {
    options: ['root', 'port'],
    async run({ options }) {
      const port = options.port === undefined ? STATS_PORT : Number(options.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Usage(`not a port: ${options.port}`);
      const root = rootOf(options);
      const { url } = await serve(() => renderPage(buildView(root, { today: localDay() })), { port });
      return { url };
    },
  },
  check: {
    options: ['root'],
    run({ options }) {
      const root = rootOf(options);
      const result = checkView(buildView(root, { today: localDay() }), root);
      if (!result.ok) process.exitCode = 1;
      return result;
    },
  },
  schedule: {
    options: ['root', 'at'], flags: ['write'],
    run({ options }) {
      if (!options.write) throw new Usage('schedule only writes the file: give --write');
      return writeSchedule({ root: rootOf(options), script: fileURLToPath(import.meta.url), at: options.at });
    },
  },
  learnings: {
    args: [2, 2], options: ['root', 'changed'],
    run({ args: [what, key], options }) {
      const root = rootOf(options);
      const app = readApps({ root }).find((a) => a.key === key);
      if (!app) throw new Error(`no app "${key}" (see sl-stats apps --known)`);
      const today = localDay();
      if (what === 'start') return startSnapshot(root, app, { today });
      if (what !== 'compare') throw new Usage(`unknown word "${what}"`);
      if (options.changed === undefined) throw new Usage('compare needs --changed <date>');
      return compare(root, app, { changed: date('changed', options.changed), today });
    },
  },
  demo: {
    options: ['root'],
    run({ options }) {
      const root = options.root === undefined ? mkdtempSync(path.join(os.tmpdir(), 'sl-stats-demo-')) : rootOf(options);
      const made = makeDemo(root, { today: localDay() });
      return { ...made, page: writePage(root).file, madeUp: true };
    },
  },
}, { app: false });
