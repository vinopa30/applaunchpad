#!/usr/bin/env node
// The app's own website: build it, check it, ask the owner, put it up, buy its domain, read its numbers.
import { existsSync } from 'node:fs';
import { cli, Usage } from '../lib/cli.mjs';
import { askState } from '../lib/desk.mjs';
import { modeFor } from '../lib/live-gate.mjs';
import { isDate } from '../lib/schema.mjs';
import { buildDir, buildSite, currentBuild, siteRound } from '../lib/site/build.mjs';
import { checkSite } from '../lib/site/check.mjs';
import { askDomain, buyDomain, domainOptions } from '../lib/site/domains.mjs';
import { askId, askVersion, goLive, preview, versions } from '../lib/site/hosting.mjs';
import { collect, propose, startSnapshot, today as counterDay } from '../lib/site/numbers.mjs';
import { serveBuild } from '../lib/site/serve.mjs';

const USAGE = `usage:
  sl-site build [--new]                          build the site from the profile, store text and library
  sl-site check [--round <id>]                   check files and pages, and take a picture of each page
  sl-site open [--round <id>] [--port <number>]  serve the build on this machine until stopped
  sl-site show                                   the round, what is approved, what comes next
  sl-site preview [--round <id>]                 put it on a private address (gate: live.site)
  sl-site ask [--what "<what changed>"] [--why "<text>"] [--round <id>]
  sl-site live [--round <id>]                    put the approved version on the site's address (gate: live.site)
  sl-site domains [<name> ...]                   domain names with first and renewal price
  sl-site domain-ask <name>                      put one domain and its price on the desk
  sl-site domain-buy <name>                      buy the approved domain, once (gate: live.domain)
  sl-site stats [--since <YYYY-MM-DD>]           read visits and store presses into the collected numbers
  sl-site learnings start|propose [--add]        save where we started; compare before and after a change
Every command takes --dir <app folder>.`;

const localDate = () => new Date().toLocaleDateString('en-CA');

function show({ dir, profile }) {
  const round = siteRound(dir);
  const state = askState(dir, askId(round.id));
  let changed = false;
  try {
    changed = currentBuild(dir, round).hash !== (state?.ask.data.hash ?? round.data.hash);
  } catch { /* nothing built: said by next */ }
  const next = {
    started: 'sl-site build', built: 'sl-site check', checked: 'sl-site preview, or sl-site ask', previewed: 'sl-site ask',
    asked: state?.state === 'ok' && !changed ? 'sl-site live' : 'the owner marks it on the desk', live: 'sl-site build for a new version',
  }[round.phase];
  return {
    round: round.id, phase: round.phase, next, ask: state && { id: state.ask.id, state: state.state, note: state.note, changedSince: changed || state.changed },
    preview: round.data.previewUrl ?? null, versions: versions(dir),
    site: modeFor(profile, 'site'), domain: modeFor(profile, 'domain'),
  };
}

await cli('site', USAGE, {
  build: { flags: ['new'], run: ({ dir, options }) => buildSite(dir, { today: localDate(), fresh: options.new }) },
  check: {
    options: ['round'],
    async run({ dir, options }) {
      const result = await checkSite(dir, { id: options.round });
      if (!result.ok) process.exitCode = 1;
      return result;
    },
  },
  open: {
    options: ['round', 'port'],
    async run({ dir, options }) {
      const port = Number(options.port ?? 0);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Usage(`not a port: ${options.port}`);
      const build = buildDir(dir, siteRound(dir, options.round).id);
      if (!existsSync(build)) throw new Error('nothing is built (sl-site build)');
      return { url: `${(await serveBuild(build, { port })).origin}/` };
    },
  },
  show: { run: show },
  preview: { options: ['round'], run: ({ dir, options }) => preview(dir, { id: options.round }) },
  ask: { options: ['round', 'what', 'why'], run: ({ dir, options }) => askVersion(dir, { id: options.round, what: options.what, why: options.why }) },
  // the counter's day, because before and after a version are compared in those days
  live: { options: ['round'], run: ({ dir, options }) => goLive(dir, { id: options.round, today: counterDay() }) },
  domains: { args: [0, 20], run: ({ dir, args }) => domainOptions(dir, { names: args, today: localDate() }) },
  'domain-ask': { args: [1, 1], run: ({ dir, args }) => askDomain(dir, args[0], { today: localDate() }) },
  'domain-buy': { args: [1, 1], run: ({ dir, args }) => buyDomain(dir, args[0], { today: localDate() }) },
  stats: {
    options: ['since'],
    run({ dir, options }) {
      if (options.since !== undefined && !isDate(options.since)) throw new Usage(`not a date: ${options.since}`);
      return collect(dir, { since: options.since });
    },
  },
  learnings: {
    args: [1, 1], flags: ['add'],
    run({ dir, args: [what], options }) {
      if (what === 'start') return startSnapshot(dir);
      if (what === 'propose') return propose(dir, { add: options.add });
      throw new Usage(`learnings knows start and propose, not "${what}"`);
    },
  },
});
