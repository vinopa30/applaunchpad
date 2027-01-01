#!/usr/bin/env node
// Work on one store form in the routine's own Chrome window, one step per command. Prints JSON.
import { parseArgs } from 'node:util';
import { BrowserRefusal, attachBrowser, closeBrowser, openBrowser } from '../lib/browser.mjs';
import { BROWSER_PORT, PROFILE_DIR, keepWindow } from '../lib/browser-window.mjs';
import { findApp } from '../lib/profile.mjs';
import { latestRun } from '../lib/run-record.mjs';

const USAGE = `usage: sl-browser <command> --dir <app folder> [--run <run id>] --store <store> --form <form> ...
  open      --at http://localhost:<port>   open the window for this form (--at: a rehearsal's stand-in pages)
  goto      --url <address>                open a page
  snapshot                                 what the page says and holds, as text
  fill      --field <name> --value <text>  type an approved answer
  select    --field <name> --value <text>  pick an approved answer
  check     --field <name> --value <text>  tick an approved answer (true, false, or a list such as ["a","b"])
  attach    --field <name>                 put in the file the field is for
  click     --on <button>                  press a button the brief names
  picture   --name <name>                  save a picture of the page
  stop      --reason <text>                end this form: it becomes a hand step
  close                                    close the window (needs no other option)
options: --wait <seconds> for the owner to sign in (90), --port, --profile-dir, --headless`;

function usage() {
  console.error(USAGE);
  process.exit(2);
}

// command: [the option it needs, what it does]
const STEPS = {
  goto: [['url'], (b, v) => b.goto(v.url)],
  snapshot: [[], (b) => b.snapshot()],
  fill: [['field', 'value'], (b, v) => b.fill(v.field, v.value)],
  select: [['field', 'value'], (b, v) => b.select(v.field, v.value)],
  check: [['field', 'value'], (b, v) => b.check(v.field, v.value)],
  attach: [['field'], (b, v) => b.attach(v.field)],
  click: [['on'], (b, v) => b.click(v.on)],
  picture: [['name'], (b, v) => b.picture(v.name)],
  stop: [['reason'], (b, v) => b.stop(v.reason)],
};

async function main() {
  const text = { type: 'string' };
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: process.cwd() },
      run: text, store: text, form: text, at: text, url: text, field: text, value: text, on: text, name: text, reason: text,
      wait: { type: 'string', default: '90' },
      port: { type: 'string', default: String(BROWSER_PORT) },
      'profile-dir': { type: 'string', default: PROFILE_DIR },
      headless: { type: 'boolean', default: false },
      mode: text,
    },
  });
  const [command, ...rest] = positionals;
  const port = Number(values.port);
  const wait = Number(values.wait);
  if (rest.length > 0 || !Number.isInteger(port) || !(wait >= 0)) usage();
  const profileDir = values['profile-dir'];

  // started by "open", never by hand: it owns Chrome and guards its addresses until the window closes
  if (command === 'keep') return keepWindow({ profileDir, port, headless: values.headless, mode: values.mode });
  if (command === 'close') return { closed: await closeBrowser({ profileDir }) };

  const step = Object.hasOwn(STEPS, command ?? '') ? STEPS[command] : null;
  if (!step && command !== 'open') usage();
  if (!values.store || !values.form || step?.[0].some((name) => values[name] === undefined)) usage();
  const appDir = findApp(values.dir)?.dir ?? values.dir;
  const runId = values.run ?? latestRun(appDir)?.id;
  if (!runId) throw new Error('no unfinished run (start one with sl-run new)');
  const where = { appDir, runId, store: values.store, form: values.form, profileDir, ownerWaitMs: wait * 1000 };
  const browser = step ? await attachBrowser(where) : await openBrowser({ ...where, at: values.at, port, headless: values.headless });
  try {
    return step ? await step[1](browser, values) : { ok: true, mode: browser.mode, store: values.store, form: values.form };
  } finally {
    await browser.detach();
  }
}

try {
  const result = await main();
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
  // the connection to Chrome can keep a finished command alive
  process.exitCode = 0;
} catch (err) {
  if (err instanceof BrowserRefusal) console.log(JSON.stringify({ ok: false, [err.kind]: err.message, ...err.result }, null, 2));
  console.error(`sl-browser: ${err.message}`);
  process.exitCode = err.code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1;
  if (process.exitCode === 2) console.error(USAGE);
}
