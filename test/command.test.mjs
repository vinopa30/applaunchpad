// The command file is a prompt, so nothing runs it here. What can be checked is that everything it names
// is real (scripts, sub-commands, options, phases, briefs) and that nothing built was left out of it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PHASES } from '../lib/run-record.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FILE = path.join(ROOT, 'commands', 'storelaunch.md');
const PARTS = path.join(ROOT, 'commands', 'parts');
// the routine, then the instructions of each later part, which the routine sends the session to
const partFiles = readdirSync(PARTS).filter((f) => f.endsWith('.md')).sort();
const routine = readFileSync(FILE, 'utf8');
const text = [FILE, ...partFiles.map((f) => path.join(PARTS, f))].map((f) => readFileSync(f, 'utf8')).join('\n');

const scripts = readdirSync(path.join(ROOT, 'bin')).filter((f) => /^sl-.*\.mjs$/.test(f)).map((f) => f.slice(0, -4)).sort();
const unique = (list) => [...new Set(list)].sort();

// Each script's usage text, from its source: running all of them would be slow, and some act without arguments.
const usages = new Map(scripts.map((name) => {
  const found = /const USAGE = ([\s\S]*?['`]);\n/.exec(readFileSync(path.join(ROOT, 'bin', `${name}.mjs`), 'utf8'));
  assert.ok(found, `${name} has a usage text`);
  return [name, found[1].replaceAll('\\n', '\n')];
}));

// The words in the sub-command's place: after the script's name, or first on a line of a list of commands.
function subCommands(name) {
  const usage = usages.get(name);
  const after = [...usage.matchAll(new RegExp(`${name} +([a-z][a-z|-]*)`, 'g'))].flatMap((m) => m[1].split('|'));
  const listed = [...usage.matchAll(/^ {2}([a-z]+) {2,}\S/gm)].map((m) => m[1]);
  return new Set([...after, ...listed]);
}

// Every command line the file gives: inline code and lines of code blocks that start with a script's name.
const blocks = [...text.matchAll(/^```[a-z]*\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
const inline = text.replace(/^```[\s\S]*?^```$/gm, '').matchAll(/`([^`\n]+)`/g);
const commands = [...blocks.flatMap((b) => b.split('\n')), ...[...inline].map((m) => m[1])]
  .map((line) => line.trim()).filter((line) => /^sl-[a-z]/.test(line));

test('every script it names exists, and every script is named', () => {
  assert.deepEqual(unique(text.match(/\bsl-[a-z]+(-[a-z]+)*/g)), scripts);
});

test('every sub-command and option it gives is in that script\'s usage text', () => {
  assert.ok(commands.length > 40, 'the command lines were found');
  const wrong = [];
  for (const line of commands) {
    const [name, word] = line.split(/\s+/);
    if (/^[a-z]/.test(word ?? '') && !subCommands(name).has(word)) wrong.push(`${line}: no "${word}"`);
    for (const [option] of line.matchAll(/--[a-z][a-z-]*/g)) {
      if (!usages.get(name).includes(option)) wrong.push(`${line}: no ${option}`);
    }
  }
  // an option named on its own, such as `--only <ids>`, has to belong to some script
  const all = [...usages.values()].join('\n');
  for (const [, option] of text.matchAll(/`(--[a-z][a-z-]*)[^`\n]*`/g)) {
    if (!all.includes(option)) wrong.push(`no script has ${option}`);
  }
  assert.deepEqual(wrong, []);
});

test('every "decide" it gives is one sl-profile knows', () => {
  const given = commands.map((c) => /^sl-profile decide ([a-z-]+)/.exec(c)?.[1]).filter(Boolean);
  assert.ok(given.length > 5);
  const known = [...usages.get('sl-profile').matchAll(/sl-profile decide ([a-z|-]+)/g)].flatMap((m) => m[1].split('|'));
  assert.deepEqual(given.filter((what) => !known.includes(what)), []);
});

test('every phase has its heading, in the order the run goes through them', () => {
  const headings = routine.match(/^### .*$/gm).flatMap((h) => [...h.matchAll(/`([a-z]+)`/g)].map((m) => m[1]));
  assert.deepEqual(headings.filter((h) => PHASES.includes(h)), [...PHASES]);
});

test('every brief it names exists, and every brief is named', () => {
  const there = readdirSync(path.join(ROOT, 'briefs'), { recursive: true }).filter((f) => f.endsWith('.md')).map((f) => `briefs/${f}`);
  assert.deepEqual(unique(text.match(/\bbriefs\/[\w/-]+\.md/g)), there.sort());
});

test('the commands of Phase 1 are all there', () => {
  for (const name of ['', ' store', ' init', ' ready', ' redo <stage>', ' push', ' browser', ' learnings']) {
    assert.ok(text.includes(`\`/storelaunch${name}\``), `/storelaunch${name}`);
  }
});

test('each part has its command, and its instructions are where the routine says', () => {
  const named = [...routine.matchAll(/^\| `\/storelaunch [a-z]+` \|.*`commands\/parts\/([a-z]+\.md)` \|$/gm)].map((m) => m[1]);
  assert.equal(named.length, 8);
  assert.deepEqual([...named, 'desk.md'].sort(), partFiles);
});

test('it carries no path, host or address of one machine', () => {
  const MACHINE = [/\/Users\//, /\/home\//, /\/opt\//, /\/private\//, /\/mnt\//, /[A-Z]:\\/, /\.ts\.net\b/, /\b[\w.+-]+@[\w-]+\.[a-z]{2,}\b/i];
  assert.deepEqual(text.split('\n').filter((line) => MACHINE.some((pattern) => pattern.test(line))), []);
});

test('its way of finding the toolkit works through a link', () => {
  const finder = blocks.find((b) => b.startsWith('node -e'));
  assert.ok(finder, 'the command is in a code block of its own');
  const config = tmpDir();
  mkdirSync(path.join(config, 'commands'));
  symlinkSync(FILE, path.join(config, 'commands', 'storelaunch.md'));
  const said = execFileSync('/bin/sh', ['-c', finder], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: config } });
  assert.equal(said.trim(), realpathSync(ROOT));
});
