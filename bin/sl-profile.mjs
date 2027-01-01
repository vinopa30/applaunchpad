#!/usr/bin/env node
// Show and check an app's profile, and say which store slots it needs, main target first.
import { parseArgs } from 'node:util';
import { orderedSlots } from '../lib/devices.mjs';
import { findApp, loadProfile } from '../lib/profile.mjs';

const USAGE = `usage:
  sl-profile show  [--dir <app folder>]
  sl-profile check [--dir <app folder>]
  sl-profile where [--dir <app folder>]
  sl-profile slots [--dir <app folder>]`;

const COMMANDS = ['show', 'check', 'where', 'slots'];

function usage() {
  console.error(USAGE);
  process.exit(2);
}

// Loaded only when asked for, so the other commands work without it.
async function loadSlotsFor() {
  const specs = new URL('../lib/specs.mjs', import.meta.url);
  try {
    return (await import(specs)).slotsFor;
  } catch (err) {
    if (err.code === 'ERR_MODULE_NOT_FOUND' && err.url === specs.href) {
      throw new Error('cannot list slots: lib/specs.mjs is missing');
    }
    throw err;
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { dir: { type: 'string', default: process.cwd() } },
  });
  const [command, ...rest] = positionals;
  if (!COMMANDS.includes(command) || rest.length > 0) return usage();

  const app = findApp(values.dir);
  if (!app) throw new Error(`no app at ${values.dir} (not registered, and no store/profile.json there)`);
  if (command === 'where') return app;
  const profile = loadProfile(app.dir);
  if (command === 'show') return profile;
  if (command === 'check') return { ok: true, dir: app.dir };
  return orderedSlots(profile, await loadSlotsFor());
}

try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (err) {
  console.error(`sl-profile: ${err.message}`);
  process.exit(err.code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1);
}
