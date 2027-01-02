// Looks at the Android key stores and their second copies. Reads only: nothing is made, copied or moved,
// and no password is ever shown. The password goes from the Keychain to a file only the owner can read
// (lib/keys.mjs), and keytool is given the name of that file, never the password.
//   keytool's "-storepass:file": https://docs.oracle.com/en/java/javase/21/docs/specs/man/keytool.html
//   What losing each key means: https://support.google.com/googleplay/android-developer/answer/9842756
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withKey } from '../keys.mjs';
import { settingsOf } from './settings.mjs';

const line = (check, state, says) => ({ check, state, says });

const fullPath = (appDir, file) => path.resolve(appDir, file.replace(/^~(?=\/|$)/, os.homedir()));

async function hash(file) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

// The repository a file lies in, or null. ".git" is a file in a worktree, so any kind counts.
function repoOf(file) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.git'))) return dir;
    if (dir === path.dirname(dir)) return null;
  }
}

function look(name, file) {
  let stat;
  try {
    stat = statSync(file);
  } catch (err) {
    const why = err.code === 'ENOENT' ? 'is not there. If it is on a drive, connect the drive and look again' : `cannot be read (${err.code})`;
    return { found: null, lines: [line(name, 'problem', `The ${name} ${why}.`)] };
  }
  if (!stat.isFile() || stat.size === 0) return { found: null, lines: [line(name, 'problem', `The ${name} is ${stat.isFile() ? 'empty' : 'not a file'}.`)] };
  const real = realpathSync(file);
  // both the place named and the place a link leads to
  const repo = repoOf(file) ?? repoOf(real);
  return {
    found: { file: real, stat },
    lines: [repo
      ? line(name, 'problem', `The ${name} is there, but inside a git repository: one commit could publish it.`)
      : line(name, 'ok', `The ${name} is there.`)],
  };
}

function keytool(args, { bin, signal }) {
  return new Promise((resolve) => {
    execFile(bin, args, { signal, timeout: 60000, encoding: 'utf8' }, (err, stdout, stderr) => resolve({ err, text: `${stdout}\n${stderr}` })).stdin.end();
  });
}

async function checkPassword(store, file, { securityBin, keytoolBin }) {
  const name = 'password';
  let result;
  try {
    result = await withKey(store.keychain, (passFile, signal) => keytool([
      '-J-Duser.language=en', '-list', '-keystore', file, '-storepass:file', passFile,
      ...(store.alias ? ['-alias', store.alias] : []),
    ], { bin: keytoolBin, signal }), securityBin ? { securityBin } : {});
  } catch (err) {
    return line(name, 'problem', `The password could not be read back: ${err.message}.`);
  }
  // keytool's own words are never passed on: only what they mean
  if (!result.err) return line(name, 'ok', `The password from the Keychain opens it${store.alias ? ', and the key named in the profile is in it' : ''}.`);
  if (/password was incorrect|password verification failed/i.test(result.text)) return line(name, 'problem', 'The password in the Keychain does not open it.');
  if (store.alias && /alias .*does not exist/i.test(result.text)) return line(name, 'problem', 'It opens, but the key named in the profile is not in it.');
  if (result.err.code === 'ENOENT' || /unable to locate a java runtime/i.test(result.text)) return line(name, 'not known', 'The password was read back, but there is no Java on this Mac to try it with (keytool).');
  return line(name, 'not known', 'The password was read back, but keytool could not open the file to try it.');
}

async function checkStore(appDir, store, options) {
  const [file, backup] = [fullPath(appDir, store.file), fullPath(appDir, store.backup)];
  const main = look('key store', file);
  const copy = look('second copy', backup);
  const lines = [...main.lines, ...copy.lines];
  if (main.found && copy.found) {
    const [a, b] = [main.found, copy.found];
    if (a.stat.dev === b.stat.dev && a.stat.ino === b.stat.ino) lines.push(line('copies', 'problem', 'The second copy is the same file under another name, not a copy.'));
    else {
      const same = await hash(a.file) === await hash(b.file);
      lines.push(same ? line('copies', 'ok', 'Both are the same, byte for byte.') : line('copies', 'problem', 'The second copy differs from the key store: it may be another key.'));
      if (path.dirname(a.file) === path.dirname(b.file)) lines.push(line('place', 'problem', 'Both are in the same folder, so they can be lost together.'));
      else if (a.stat.dev === b.stat.dev) lines.push(line('place', 'ok', 'They are in different folders, but on the same disk: a copy on another disk is safer.'));
      else lines.push(line('place', 'ok', 'They are on different disks.'));
    }
  }
  if (options.rehearsal) lines.push(line('password', 'not known', 'Rehearsal: the Keychain was not asked.'));
  else if (main.found ?? copy.found) lines.push(await checkPassword(store, (main.found ?? copy.found).file, options));
  else lines.push(line('password', 'not known', 'There is no file to try the password on.'));
  return { what: store.what, ok: lines.every((l) => l.state === 'ok'), lines };
}

function playSigning(said) {
  if (said === undefined) return line('play signing', 'not known', 'Ask the owner once whether Play holds the app signing key (Play Console > the app > App integrity > Play app signing).');
  return said.held
    ? line('play signing', 'ok', `Play holds the app signing key (said on ${said.on}). If the upload key is lost, Google can reset it.`)
    : line('play signing', 'problem', `Play does not hold the app signing key (said on ${said.on}). If this key is lost, the app can never be updated again.`);
}

export async function checkKeystores(appDir, profile, { securityBin, keytoolBin = 'keytool' } = {}) {
  const settings = settingsOf(profile);
  const rehearsal = profile.sample !== undefined && profile.sample !== false;
  if (profile.devices.play.length === 0) return { ok: true, rehearsal, stores: [], signing: null, says: 'The app is not on Google Play, so it has no Android key store.' };
  const signing = playSigning(settings.playSigning);
  const stores = [];
  for (const store of settings.keystores ?? []) stores.push(await checkStore(appDir, store, { securityBin, keytoolBin, rehearsal }));
  return {
    ok: stores.length > 0 && stores.every((s) => s.ok) && signing.state === 'ok',
    rehearsal,
    stores,
    signing,
    ...(stores.length ? {} : { says: 'The profile names no Android key store. Ask the owner where it and its second copy are.' }),
  };
}
