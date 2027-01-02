// One release: a round in store/release/rounds/<id>/, started from a commit the owner named.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { appPaths, partDir } from '../paths.mjs';
import { createRound, latestRound, listRounds, loadRound, roundDir, setRound } from '../rounds.mjs';
import { STORES, writeJsonAtomic } from '../run-record.mjs';
import { STORE_NAMES, releaseConfig } from './config.mjs';

export const PART = 'release';
export const PHASES = Object.freeze(['start', 'version', 'build', 'check', 'testers', 'review', 'rollout', 'done']);

export function git(appDir, args) {
  const ran = spawnSync('git', ['-C', appDir, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (ran.error) throw new Error(`git could not run (${ran.error.code})`);
  return { ok: ran.status === 0, out: ran.stdout, said: ran.stderr.trim() };
}

// The toolkit's own records live in store/ and change during a round; nothing in there is built.
const NOT_STORE = ['--', ':/', ':(exclude)store'];
const lines = (text) => text.split('\0').filter(Boolean);

// Paths come from the app folder, so an app in a folder of a bigger repo works too.
export function changedSince(appDir, commit) {
  const changed = git(appDir, ['diff', '--name-only', '--relative', '-z', commit, ...NOT_STORE]);
  const outside = git(appDir, ['diff', '--name-only', '-z', commit, ...NOT_STORE]);
  const added = git(appDir, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.', ':(exclude)store']);
  if (!changed.ok || !outside.ok || !added.ok) throw new Error(`git could not compare the files: ${changed.said || outside.said || added.said}`);
  const inside = lines(changed.out);
  // what changed elsewhere in the repo counts as well, under its name from the top of the repo
  const prefix = git(appDir, ['rev-parse', '--show-prefix']).out.trim();
  return { changed: [...inside, ...lines(outside.out).filter((f) => !f.startsWith(prefix))], added: lines(added.out) };
}

export function startRound(appDir, profile, { commit, version, stores = STORES.join(','), today }) {
  const config = releaseConfig(profile);
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? '')) throw new Error('the version is written x.y.z, such as 1.2.0');
  const wanted = String(stores).split(',').map((s) => s.trim());
  const unknown = wanted.find((s) => !STORES.includes(s));
  if (unknown !== undefined || new Set(wanted).size !== wanted.length) throw new Error(`stores must be ${STORES.join(',')} or one of them`);
  const open = latestRound(appDir, PART);
  if (open) throw new Error(`release ${open.id} (version ${open.data.version}) is not finished; go on with it or close it first`);

  if (!/^[\w][\w./-]*$/.test(commit ?? '')) throw new Error('name the commit or tag to ship');
  const found = git(appDir, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`]);
  if (!found.ok) throw new Error(`there is no commit "${commit}" in this repository`);
  const sha = found.out.trim();
  const head = git(appDir, ['rev-parse', 'HEAD']).out.trim();
  if (head !== sha) throw new Error(`the working tree is at ${head.slice(0, 10)}, not at ${sha.slice(0, 10)}: check that commit out first`);
  const { changed, added } = changedSince(appDir, sha);
  const dirty = [...changed, ...added];
  if (dirty.length > 0) throw new Error(`the working tree is not clean (${dirty.length} files: ${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', ...' : ''})`);

  const missing = wanted.filter((s) => !config.build[s] || !config.artifacts[s]);
  const round = createRound(appDir, PART, {
    phases: PHASES, ...(today ? { today } : {}), data: { commit: sha, version, stores: STORES.filter((s) => wanted.includes(s)) },
  });
  return { round, notes: missing.map((s) => `the profile names no build command or no artifact for ${STORE_NAMES[s]}`) };
}

export const dirOf = (appDir, round) => roundDir(appDir, PART, round.id);
export const reload = (appDir, round) => loadRound(appDir, PART, round.id);
export const update = (appDir, round, change) => setRound(appDir, PART, round.id, change);

// Moves the phase forward only: looking at an earlier step again does not undo the later ones.
export function reach(appDir, round, phase, data) {
  const ahead = PHASES.indexOf(phase) > PHASES.indexOf(round.phase);
  return update(appDir, round, { ...(ahead ? { phase } : {}), data });
}

export function openRound(appDir, id) {
  const round = id ? loadRound(appDir, PART, id) : latestRound(appDir, PART);
  if (!round) throw new Error('no release is under way; start one with sl-release start');
  return round;
}

export const earlierRounds = (appDir, round) => listRounds(appDir, PART)
  .filter((id) => id !== round?.id).map((id) => loadRound(appDir, PART, id));

// What other parts read without knowing this one: store/release/status.json.
export function writeStatus(appDir, round, change) {
  const data = { ...(round.data.status ?? {}), ...change };
  const fresh = update(appDir, round, { data: { status: data } });
  const { version, builds = {}, stores } = fresh.data;
  writeJsonAtomic(path.join(partDir(appDir, PART), 'status.json'), {
    round: fresh.id, version, builds, stores, updatedAt: new Date().toISOString(), review: data.review ?? {}, rollout: data.rollout ?? {},
  });
  return fresh;
}

export function closeRound(appDir, round, { as, why }) {
  if (!['live', 'stopped'].includes(as)) throw new Error('close it --as live or --as stopped');
  if (as === 'stopped' && !why?.trim()) throw new Error('say why it was stopped, with --why');
  if (as === 'live') {
    const review = round.data.status?.review ?? {};
    const not = round.data.stores.filter((s) => review[s]?.state !== 'live');
    if (not.length > 0) throw new Error(`the last look did not show this build live on ${not.map((s) => STORE_NAMES[s]).join(' and ')}; run sl-release watch`);
  }
  // a release seen live only in recorded answers is not one later releases may be measured against
  const rehearsed = as === 'live' && round.data.stores.some((s) => round.data.status.review[s].mode !== 'live');
  return update(appDir, round, { phase: 'done', data: { outcome: rehearsed ? 'rehearsed' : as, ...(why ? { outcomeWhy: why.trim() } : {}), closedAt: new Date().toISOString() } });
}

export const relative = (appDir, file) => path.relative(appPaths(appDir).root, file).split(path.sep).join('/');
