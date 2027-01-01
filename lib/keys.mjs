// Lends a store key to one call. The key is read from the macOS Keychain by its entry name, written to a
// file only its owner can read, and removed when the call ends, however it ends. Nothing here returns,
// prints or throws the key itself.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SECURITY = '/usr/bin/security';
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const PREFIX = 'sl-key-';

// "security -w" writes a secret that has line breaks in it as hex. Only JSON is turned back: that is
// what both stores' keys are, and a secret that merely looks like hex must stay as it is.
function unhex(text) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(text)) return text;
  const decoded = Buffer.from(text, 'hex').toString('utf8');
  return decoded.trimStart().startsWith('{') ? decoded : text;
}

function readSecret(entryName, securityBin) {
  const found = spawnSync(securityBin, ['find-generic-password', '-s', entryName, '-w'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  // what the command printed is left out of every message: it may hold the key
  if (found.error) throw new Error(`cannot read the Keychain entry "${entryName}" (${found.error.code ?? 'the command did not run'})`);
  if (found.status !== 0) {
    throw new Error(`cannot read the Keychain entry "${entryName}" (security ended with ${found.status ?? found.signal})`);
  }
  const secret = unhex(found.stdout.replace(/\r?\n$/, ''));
  if (secret.trim() === '') throw new Error(`the Keychain entry "${entryName}" is empty`);
  return secret;
}

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
};

// Nothing can tidy up after a SIGKILL or a power cut, so the next call does it.
function sweep() {
  for (const name of readdirSync(os.tmpdir())) {
    const pid = name.startsWith(PREFIX) ? Number(/^(\d+)-/.exec(name.slice(PREFIX.length))?.[1]) : NaN;
    if (!pid || isRunning(pid)) continue;
    try {
      rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
    } catch { /* another user's folder */ }
  }
}

// Calls fn(keyFile, abortSignal) and resolves to what it returned. A child process given the abort
// signal is killed when this process is interrupted. The folder around the file is private too and goes
// with it, so a child's own temporary files can be put there.
export async function withKey(entryName, fn, { securityBin = SECURITY } = {}) {
  if (typeof entryName !== 'string' || entryName.trim() === '') throw new Error('no key name in the profile');
  sweep();
  const secret = readSecret(entryName, securityBin);

  const abort = new AbortController();
  let folder = null;
  const remove = () => {
    if (folder === null) return;
    // the key first: a busy file beside it must not keep it on disk
    rmSync(path.join(folder, 'key.json'), { force: true });
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    folder = null;
  };
  const onExit = () => remove();
  const onSignal = (signal) => {
    abort.abort();
    try {
      remove();
    } finally {
      release();
      // now that nothing of ours listens, the signal does what it would have done
      process.kill(process.pid, signal);
    }
  };
  const release = () => {
    for (const signal of SIGNALS) process.removeListener(signal, onSignal);
    process.removeListener('exit', onExit);
  };

  // listening before the file exists, so there is no moment when it is left behind
  for (const signal of SIGNALS) process.on(signal, onSignal);
  process.on('exit', onExit);
  try {
    folder = mkdtempSync(path.join(os.tmpdir(), `${PREFIX}${process.pid}-`)); // 0700
    const file = path.join(folder, 'key.json');
    writeFileSync(file, secret, { mode: 0o600, flag: 'wx' });
    return await fn(file, abort.signal);
  } finally {
    try {
      remove();
    } finally {
      release();
    }
  }
}

const HIDDEN = '[key removed]';
const SHORTEST = 8;

// The text without the secret, whole or in the parts a program may print: each value inside a JSON key,
// and each line of a value.
export function redact(text, secret) {
  const parts = new Set();
  const take = (value) => {
    for (const part of [value, JSON.stringify(value).slice(1, -1), ...value.split(/\r?\n|\\n/)]) {
      if (part.trim().length >= SHORTEST) parts.add(part.trim());
    }
  };
  const walk = (value) => {
    if (typeof value === 'string') take(value);
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(walk);
  };
  const whole = String(secret);
  if (whole !== '') parts.add(whole);
  take(whole);
  try {
    walk(JSON.parse(whole));
  } catch { /* not JSON: the lines are enough */ }
  // longest first, so that a part never breaks up a longer one
  return [...parts].sort((a, b) => b.length - a.length)
    .reduce((out, part) => out.replaceAll(part, HIDDEN), String(text));
}
