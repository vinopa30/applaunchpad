// Builds the app with its own commands. Signing is whatever those commands do: nothing here makes, moves,
// replaces or reads a signing key.
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { appPaths } from '../paths.mjs';
import { STORE_NAMES, releaseConfig } from './config.mjs';
import { runLogged } from './command.mjs';
import { changedSince, dirOf, reach, relative, reload } from './round.mjs';
import { versionFileNames, versionsInPlace } from './version.mjs';

// A build command that also uploads or submits would go round every approval.
const SENDS = /\beas\s+submit\b|--auto-submit|\baltool\b.*--upload|\bfastlane\s+(deliver|supply|pilot|upload_\w+|release)\b|\biTMSTransporter\b|\bnotarytool\s+submit\b/;

export async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Files that fit the artifact's path; its last part may hold a *.
export function artifactFiles(appDir, named) {
  const { root } = appPaths(appDir);
  const full = path.resolve(root, named);
  const inside = path.relative(root, full);
  if (inside.startsWith('..') || path.isAbsolute(inside) || path.dirname(full).includes('*')) {
    throw new Error(`the artifact "${named}" must be inside the app folder, with a * only in the file's name`);
  }
  const pattern = new RegExp(`^${path.basename(full).split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  let names;
  try {
    names = readdirSync(path.dirname(full));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names.filter((n) => pattern.test(n)).map((n) => path.join(path.dirname(full), n)).filter((f) => statSync(f).isFile());
}

const stamp = (file) => {
  const s = statSync(file);
  return [s.ino, s.size, s.mtimeMs, s.ctimeMs].join();
};

// The source must be the commit the owner named, plus the version edits, and nothing else.
function checkSource(appDir, profile, round, config) {
  if (!round.data.builds || !versionsInPlace(appDir, profile, round)) {
    throw new Error('the files do not hold this release\'s version and build numbers; run sl-release version first');
  }
  const own = versionFileNames(profile);
  const artifacts = Object.values(config.artifacts).flatMap((a) => artifactFiles(appDir, a)).map((f) => relative(appDir, f));
  const { changed, added } = changedSince(appDir, round.data.commit);
  const other = [...changed.filter((f) => !own.includes(f)), ...added].filter((f) => !artifacts.includes(f));
  if (other.length > 0) {
    throw new Error(`the source is not the commit of this release any more: ${other.slice(0, 5).join(', ')}${other.length > 5 ? ` and ${other.length - 5} more` : ''} changed`);
  }
}

export async function buildRound(appDir, profile, round, { store, minutes = 120 } = {}) {
  const config = releaseConfig(profile);
  const stores = store ? [store] : round.data.stores;
  const stray = stores.find((s) => !round.data.stores.includes(s));
  if (stray !== undefined) throw new Error(`this release does not go to "${stray}"`);
  if (!(Number.isFinite(minutes) && minutes > 0)) throw new Error('the time limit is a number of minutes');
  for (const s of stores) {
    if (!config.build[s]) throw new Error(`the profile names no build command for ${STORE_NAMES[s]} (release.build.${s})`);
    if (!config.artifacts[s]) throw new Error(`the profile does not say what the ${STORE_NAMES[s]} build makes (release.artifacts.${s})`);
    if (SENDS.test(config.build[s])) throw new Error(`the build command for ${STORE_NAMES[s]} also sends the build to a store; it may only build`);
    if (round.data.testers?.[s]?.state === 'sent') throw new Error(`this build is already with the ${STORE_NAMES[s]} testers; a new build needs a new release round`);
  }
  checkSource(appDir, profile, round, config);

  const results = [];
  for (const s of stores) {
    const before = new Map(artifactFiles(appDir, config.artifacts[s]).map((f) => [f, stamp(f)]));
    // what was built before must not be taken for this build, whatever happens now
    const drop = reload(appDir, round).data.artifacts ?? {};
    delete drop[s];
    reach(appDir, round, 'build', { artifacts: drop, check: null });
    const log = path.join(dirOf(appDir, round), `build-${s}.log`);
    const started = Date.now();
    const ran = await runLogged(config.build[s], { cwd: appPaths(appDir).root, log, timeoutMs: minutes * 60000 });
    const seconds = Math.round((Date.now() - started) / 1000);
    const fail = (why) => results.push({ store: s, state: 'failed', why, said: ran.said, log: relative(appDir, log), seconds });
    if (ran.code !== 0) {
      fail(ran.stopped ? `it was stopped (${ran.stopped === 'time' ? `over ${minutes} minutes` : 'interrupted'})` : ran.code === null ? 'it could not run' : `it ended with ${ran.code}`);
      continue;
    }
    const made = artifactFiles(appDir, config.artifacts[s]).filter((f) => before.get(f) !== stamp(f));
    if (made.length !== 1) {
      fail(made.length === 0 ? `it ended well but wrote no new ${config.artifacts[s]}` : `it wrote ${made.length} files that fit ${config.artifacts[s]}, and only one can be the build`);
      continue;
    }
    const artifact = { file: relative(appDir, made[0]), size: statSync(made[0]).size, sha256: await hashFile(made[0]), builtAt: new Date().toISOString() };
    reach(appDir, round, 'build', { artifacts: { ...reload(appDir, round).data.artifacts, [s]: artifact } });
    results.push({ store: s, state: 'built', ...artifact, log: relative(appDir, log), seconds });
  }
  return results;
}
