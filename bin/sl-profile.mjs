#!/usr/bin/env node
// Show and check an app's profile, say which store slots it needs, main target first, and record what
// the owner has decided or confirmed.
import { parseArgs } from 'node:util';
import { orderedSlots } from '../lib/devices.mjs';
import {
  addDecision, findApp, loadProfile, recordOwnerSaid,
} from '../lib/profile.mjs';

const USAGE = `usage:
  sl-profile show  [--dir <app folder>]
  sl-profile check [--dir <app folder>]
  sl-profile where [--dir <app folder>]
  sl-profile slots [--dir <app folder>]
  sl-profile decide audience --apple-kids yes|no --play-ages <band,band> --on <date>
  sl-profile decide devices --apple phone,tablet --play phone,tablet --main phone|tablet --on <date>
  sl-profile decide paid-apps-agreement|banking|tax|eu-trader|play-closed-test --on <date>
  sl-profile decide renewals|reduced-fee|engine-licence --on <date>
  sl-profile decide play-account-created <date the account was created> --on <date>
  sl-profile decide link privacy|support|marketing <url> --on <date>
  sl-profile decide licence-note <number> <text> --on <date>
  sl-profile decide music <file> --licence <text> --source <text> --allows-selling yes|no --on <date>
  sl-profile decide design-notes <file> --on <date>
Dates are YYYY-MM-DD; [--dir <app folder>] goes with every command.
"decide" records these only after the owner has said so in the conversation. Never assume an answer.
The price is recorded with sl-price decide.`;

const COMMANDS = ['show', 'check', 'where', 'slots', 'decide'];

const OPTIONS = ['on', 'apple-kids', 'play-ages', 'apple', 'play', 'main', 'licence', 'source', 'allows-selling'];

// what follows "decide <what>": the names of its arguments, and the options it must have besides --on
const SHAPES = {
  audience: [[], ['apple-kids', 'play-ages']],
  devices: [[], ['apple', 'play', 'main']],
  'play-account-created': [['date'], []],
  link: [['name', 'url'], []],
  'licence-note': [['number', 'note'], []],
  music: [['file'], ['licence', 'source', 'allows-selling']],
  'design-notes': [['file'], []],
  ...Object.fromEntries(['paid-apps-agreement', 'banking', 'tax', 'eu-trader', 'play-closed-test',
    'renewals', 'reduced-fee', 'engine-licence'].map((what) => [what, [[], []]])),
};

function usage() {
  console.error(USAGE);
  process.exit(2);
}

const list = (text) => text.split(',').map((part) => part.trim()).filter(Boolean);
const yesNo = (text) => ({ yes: true, no: false })[text];

// The decision read from the command line, or null when it is not one of the shapes above.
function decisionFrom([what, ...args], values) {
  if (!Object.hasOwn(SHAPES, what ?? '')) return null;
  const [names, needed] = SHAPES[what];
  const given = OPTIONS.filter((name) => values[name] !== undefined);
  const wanted = ['on', ...needed];
  if (args.length !== names.length || given.length !== wanted.length || !wanted.every((n) => given.includes(n))) return null;
  if (['apple-kids', 'allows-selling'].some((n) => needed.includes(n) && yesNo(values[n]) === undefined)) return null;
  return { what, args: Object.fromEntries(names.map((name, i) => [name, args[i]])) };
}

function decide(dir, { what, args }, values) {
  const on = values.on;
  if (what === 'audience') {
    const playTargetAges = list(values['play-ages']);
    // the store text check reads the number in a band to tell whether "for kids" is allowed
    const bad = playTargetAges.find((band) => !/\d/.test(band));
    if (bad !== undefined || playTargetAges.length === 0) throw new Error(`a Play age band has a number, such as 13-15: ${bad ?? 'none given'}`);
    return addDecision(dir, { what, value: { appleKids: yesNo(values['apple-kids']), playTargetAges }, on });
  }
  if (what === 'devices') {
    const value = { apple: list(values.apple), play: list(values.play), mainTarget: values.main };
    if (![...value.apple, ...value.play].includes(value.mainTarget)) {
      throw new Error(`the main target "${value.mainTarget}" is not among the devices`);
    }
    return addDecision(dir, { what, value, on });
  }
  const value = what === 'music'
    ? { ...args, licence: values.licence, source: values.source, allowsSelling: yesNo(values['allows-selling']) }
    : args;
  return recordOwnerSaid(dir, { what, value, on });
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
    options: {
      dir: { type: 'string', default: process.cwd() },
      ...Object.fromEntries(OPTIONS.map((name) => [name, { type: 'string' }])),
    },
  });
  const [command, ...rest] = positionals;
  const decision = command === 'decide' ? decisionFrom(rest, values) : null;
  const extra = command !== 'decide' && (rest.length > 0 || OPTIONS.some((name) => values[name] !== undefined));
  if (!COMMANDS.includes(command) || extra || (command === 'decide' && !decision)) return usage();

  const app = findApp(values.dir);
  if (!app) throw new Error(`no app at ${values.dir} (not registered, and no store/profile.json there)`);
  if (command === 'where') return app;
  if (command === 'decide') return decide(app.dir, decision, values);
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
