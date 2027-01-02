// The shape every bin/sl-*.mjs of the later parts shares: JSON on success, exit 1 with "sl-<name>: why"
// on a refusal, exit 2 with the usage on a wrong call.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { findApp, loadProfile } from './profile.mjs';

export class Usage extends Error {}

export function readInput(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read the JSON file ${file}: ${err.message}`);
  }
}

// commands: {name: {args: [fewest, most], options: ['from'], flags: ['check'], run(ctx)}}, where ctx is
// {dir, profile, args, options}. app: false for a tool that is not about one app.
export async function cli(name, usage, commands, { app = true } = {}) {
  try {
    const [command, ...rest] = process.argv.slice(2);
    const found = Object.hasOwn(commands, command ?? '') ? commands[command] : null;
    if (!found) throw new Usage(command === undefined ? 'say what to do' : `unknown command "${command}"`);
    const spec = { ...(app ? { dir: { type: 'string', default: process.cwd() } } : {}) };
    for (const o of found.options ?? []) spec[o] = { type: 'string' };
    for (const f of found.flags ?? []) spec[f] = { type: 'boolean', default: false };
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: spec });
    const [fewest, most] = found.args ?? [0, 0];
    if (positionals.length < fewest || positionals.length > most) throw new Usage('wrong number of words');
    const ctx = { args: positionals, options: values };
    if (app) {
      ctx.dir = findApp(values.dir)?.dir ?? values.dir;
      ctx.profile = loadProfile(ctx.dir);
    }
    const result = await found.run(ctx);
    if (result !== undefined) console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    const wrongCall = err instanceof Usage || err.code?.startsWith('ERR_PARSE_ARGS');
    console.error(`sl-${name}: ${err.message}${wrongCall ? `\n${usage}` : ''}`);
    process.exitCode = wrongCall ? 2 : 1;
  }
}
