// Opens the scheduler: recorded answers in a rehearsal, the real one with the owner's key when live.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { withKey } from '../keys.mjs';
import { appPaths } from '../paths.mjs';
import { makeRemote } from '../remote.mjs';
import { makePostiz, POSTIZ_HOST } from './postiz.mjs';
import { readJson } from './store.mjs';

export const fixtureFile = (appDir) => path.join(appPaths(appDir).store, 'fixture-content.json');

// The recorded answers of this app, or null when it has none.
export const recordings = (appDir) => readJson(fixtureFile(appDir), null);

// Calls work(scheduler, remote). `what` is the kind of write, or nothing for reading only.
export async function withScheduler({ appDir, profile, mode, what, fetchImpl, lendKey = withKey }, work) {
  if (mode === 'recorded') {
    const remote = makeRemote({ mode, hosts: [POSTIZ_HOST], recorded: recordings(appDir) ?? [], profile, what });
    return work(makePostiz(remote), remote);
  }
  const name = profile.keychain.scheduler;
  if (typeof name !== 'string' || name === '') throw new Error('the profile names no key for the scheduler (keychain.scheduler, the name of a Keychain entry)');
  return lendKey(name, (file) => {
    const remote = makeRemote({ mode, hosts: [POSTIZ_HOST], profile, what, headers: { authorization: readFileSync(file, 'utf8').trim() }, ...(fetchImpl ? { fetchImpl } : {}), timeoutMs: 600000 });
    return work(makePostiz(remote), remote);
  });
}
