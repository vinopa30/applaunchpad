// The connection to Vercel. Reading prices needs no key; everything else uses the access token named in the
// profile (keychain.vercel), lent for one call. A rehearsal gets its answers from store/fixture-site.json,
// then from stand-in answers, and nothing leaves this machine.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { withKey } from '../keys.mjs';
import { NothingHappened } from '../once.mjs';
import { appPaths } from '../paths.mjs';
import { RemoteError, makeRemote, writeMode } from '../remote.mjs';

export const HOST = 'api.vercel.com';
export const API = `https://${HOST}`;

// Recorded answers of the app itself, or null.
export function recordedAnswers(appDir) {
  const file = path.join(appPaths(appDir).store, 'fixture-site.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read store/fixture-site.json: ${err.message}`);
  }
}

// A connection that can only read: recorded where the app has recordings, real otherwise, never for a sample.
export function readRemote(appDir, profile, hosts, { fetchImpl, headers } = {}) {
  const recorded = recordedAnswers(appDir);
  if (recorded) return makeRemote({ mode: 'recorded', hosts, recorded });
  if (profile.sample !== undefined && profile.sample !== false) return null;
  return makeRemote({ mode: 'real', hosts, headers, ...(fetchImpl ? { fetchImpl } : {}) });
}

export function teamOf(profile) {
  const team = profile.site?.team;
  if (!team) throw new Error('the owner has not said which Vercel team the site belongs to (site.team, like team_...)');
  if (!/^team_[A-Za-z0-9]+$/.test(team)) throw new Error(`site.team must be the team's id, which starts with team_, not "${team}"`);
  return team;
}

// Runs fn({remote, url, live}) with a connection that may write, as far as the live gate allows.
export async function withVercel(appDir, profile, what, fn, { standIns = [], fetchImpl, lendKey = withKey } = {}) {
  if (writeMode(profile, what) === 'recorded') {
    const remote = makeRemote({ mode: 'recorded', hosts: [HOST], what, profile, recorded: [...recordedAnswers(appDir) ?? [], ...standIns] });
    return fn({ remote, live: false, url: (route) => API + route });
  }
  const entry = profile.keychain.vercel;
  if (!entry) throw new Error('the profile names no Keychain entry for the Vercel access token (keychain.vercel)');
  const team = teamOf(profile);
  return lendKey(entry, async (file) => {
    const token = readFileSync(file, 'utf8').trim();
    const remote = makeRemote({ mode: 'real', hosts: [HOST], what, profile, headers: { authorization: `Bearer ${token}` }, ...(fetchImpl ? { fetchImpl } : {}) });
    return fn({ remote, live: true, url: (route) => `${API}${route}${route.includes('?') ? '&' : '?'}teamId=${team}` });
  });
}

// Vercel's own short word for what went wrong, never its longer message: that may repeat what was sent.
export const codeOf = (err) => err.body?.error?.code ?? err.body?.code ?? null;
const said = (err) => `${err.message}${codeOf(err) ? ` (${codeOf(err)})` : ''}`;

// For the call inside once(): an answer that says "refused" means nothing happened; no answer, or a fault at
// their end, means nobody knows.
export async function sendOnce(send) {
  try {
    return await send();
  } catch (err) {
    if (err instanceof RemoteError && (err.sent === false || [400, 401, 402, 403, 404, 429].includes(err.status))) throw new NothingHappened(said(err));
    throw err;
  }
}

export async function orNull(get) {
  try {
    return (await get()).body;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

// What a rehearsal would have sent, with files as their size and fingerprint.
export const wouldSend = (sent) => sent.map(({ method, url, body }) => ({
  method, url, body: body instanceof Uint8Array ? { bytes: body.length, sha1: createHash('sha1').update(body).digest('hex') } : body,
}));
