// Opens a service for one piece of work: recorded answers for a sample, the real thing for an app whose
// key names are in the profile. The key is lent for that work only.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { withKey } from '../keys.mjs';
import { appPaths } from '../paths.mjs';
import { makeRemote } from '../remote.mjs';
import { appleToken, googleToken } from '../store-auth.mjs';

export const APPLE = 'api.appstoreconnect.apple.com';
export const PLAY = 'androidpublisher.googleapis.com';
export const VITALS = 'playdeveloperreporting.googleapis.com';
export const STORES = Object.freeze(['apple', 'play']);
export const STORE_NAMES = Object.freeze({ apple: 'App Store', play: 'Google Play' });

// Not a failure: something the owner has not set up.
export class NotSetUp extends Error {}

export const isSample = (profile) => profile.sample !== undefined && profile.sample !== false;

export function appleId(profile) {
  if (profile.ids.ascAppId) return profile.ids.ascAppId;
  if (isSample(profile)) return '0000000000';
  throw new NotSetUp('the profile has no ids.ascAppId (the app\'s number in App Store Connect)');
}

const KEY_NAMES = { [APPLE]: 'appleKey', [PLAY]: 'playServiceAccount', [VITALS]: 'playServiceAccount' };
const SCOPES = {
  // https://developers.google.com/android-publisher/api-ref/rest/v3/reviews/list
  [PLAY]: 'https://www.googleapis.com/auth/androidpublisher',
  // https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.crashrate/query
  [VITALS]: 'https://www.googleapis.com/auth/playdeveloperreporting',
};

// A report file lies on a storage host under a signed address, so our sign-in must not go along.
// UNCONFIRMED: Apple's pages do not name the host of a report segment; any other one is refused and said.
const FILE_HOST = /\.(?:amazonaws|apple)\.com$/;
async function download(url, options) {
  const { hostname } = new URL(url);
  if (!FILE_HOST.test(hostname)) throw new Error(`the report lies on a host this does not know (${hostname})`);
  const { body } = await makeRemote({ ...options, hosts: [hostname] }).get(url, { raw: true });
  return body;
}

// open({dir, profile, host, what?, keyName?, auth?}, act): act gets a remote, and {download} for a file that lies
// elsewhere. `what` names the live gate of a write.
export async function openRemote({ dir, profile, host, hosts = [host], what, keyName = KEY_NAMES[host], auth }, act, { securityBin, fetchImpl } = {}) {
  if (isSample(profile)) {
    const file = path.join(appPaths(dir).store, 'fixture-care.json');
    if (!existsSync(file)) throw new NotSetUp('this is a sample with no recorded answers (store/fixture-care.json)');
    const recorded = { mode: 'recorded', recorded: file, profile };
    return act(makeRemote({ ...recorded, hosts, what }), {
      download: (url) => download(url, recorded),
    });
  }
  const name = profile.keychain?.[keyName];
  if (!name) throw new NotSetUp(`the profile names no Keychain entry for it (keychain.${keyName})`);
  return withKey(name, async (file) => {
    const key = readFileSync(file, 'utf8');
    const authorization = auth ? auth(key)
      : `Bearer ${host === APPLE ? appleToken(key) : await googleToken(key, SCOPES[host], { fetchImpl })}`;
    return act(makeRemote({ mode: 'real', hosts, profile, what, fetchImpl, headers: { authorization } }), {
      download: (url) => download(url, { mode: 'real', profile, fetchImpl }),
    });
  }, { securityBin });
}
