// Runs one of the app's own commands with a time limit and a cleaned log.
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import path from 'node:path';
import { makeScrubber } from './scrub.mjs';

const LAST_LINES = 15;
const LONGEST_LINE = 100000;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

// Resolves to {code, stopped, said}: code is null when it was stopped or never ran; said is its last lines.
export function runLogged(command, { cwd, log, timeoutMs, env = {} }) {
  mkdirSync(path.dirname(log), { recursive: true });
  const fd = openSync(log, 'w');
  const scrub = makeScrubber();
  const tail = [];
  const keep = (line) => {
    const clean = scrub(line.slice(0, LONGEST_LINE).replace(/\r$/, ''));
    writeSync(fd, `${clean}\n`);
    if (clean.trim() !== '') tail.push(clean.trim());
    if (tail.length > LAST_LINES) tail.shift();
  };
  keep(`$ ${command}`);
  tail.length = 0;
  return new Promise((resolve) => {
    // a group of its own, so that what the command started is stopped with it
    const child = spawn('/bin/sh', ['-c', command], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stopped = null;
    const stop = (why) => {
      stopped ??= why;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch { /* it has ended already */ }
    };
    const timer = setTimeout(() => stop('time'), timeoutMs);
    const onSignal = (signal) => {
      stop('signal');
      for (const s of SIGNALS) process.removeListener(s, onSignal);
      process.kill(process.pid, signal);
    };
    for (const s of SIGNALS) process.on(s, onSignal);
    for (const stream of [child.stdout, child.stderr]) {
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop();
        // one endless line must not fill the memory; a cut inside a word is the lesser harm
        if (rest.length > LONGEST_LINE) { lines.push(rest); rest = ''; }
        lines.forEach(keep);
      });
      stream.on('end', () => { if (rest !== '') keep(rest); });
    }
    const end = (code) => {
      clearTimeout(timer);
      for (const s of SIGNALS) process.removeListener(s, onSignal);
      closeSync(fd);
      resolve({ code: stopped ? null : code, stopped, said: tail });
    };
    child.once('error', () => end(null));
    child.once('close', (code) => end(code));
  });
}
