// Asking the two stores, through lib/remote.mjs: recorded answers in a rehearsal, the real APIs when the
// profile's live switch for this kind of work is on. A key is lent for the length of one piece of work.
//
// App Store Connect API: https://developer.apple.com/documentation/appstoreconnectapi
// Google Play Developer API: https://developers.google.com/android-publisher/api-ref/rest/v3
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { withKey } from '../keys.mjs';
import { appPaths } from '../paths.mjs';
import { RemoteError, makeRemote, writeMode } from '../remote.mjs';
import { appleToken, googleToken } from '../store-auth.mjs';

const APPLE = 'https://api.appstoreconnect.apple.com';
const PLAY = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const HOSTS = { apple: ['api.appstoreconnect.apple.com'], play: ['androidpublisher.googleapis.com'] };
const KEY_ENTRY = { apple: 'appleKey', play: 'playServiceAccount' };

export const recordedFile = (appDir) => path.join(appPaths(appDir).store, 'fixture-release.json');

// Runs fn(remote) for one store. Throws NoAnswers in a rehearsal that has no recorded answers.
export class NoAnswers extends Error {}
export async function withStore(appDir, profile, store, what, fn, { recorded, securityBin, fetchImpl } = {}) {
  const common = { hosts: HOSTS[store], profile, what };
  if (writeMode(profile, what) === 'recorded') {
    const file = recordedFile(appDir);
    if (recorded === undefined && !existsSync(file)) throw new NoAnswers('a rehearsal with no recorded answers (store/fixture-release.json), so the store was not asked');
    return fn(makeRemote({ ...common, mode: 'recorded', recorded: recorded ?? file }));
  }
  return withKey(profile.keychain[KEY_ENTRY[store]], async (keyFile) => {
    const text = readFileSync(keyFile, 'utf8');
    const token = store === 'apple' ? appleToken(text) : await googleToken(text, PLAY_SCOPE, { fetchImpl });
    return fn(makeRemote({ ...common, mode: 'real', headers: { authorization: `Bearer ${token}` }, fetchImpl }));
  }, { securityBin });
}

const query = (values) => new URLSearchParams(values).toString();

// Every page of a list, up to a sensible number of them.
export async function appleList(remote, address) {
  const data = [];
  const included = [];
  let next = `${APPLE}${address}`;
  for (let page = 0; next && page < 20; page += 1) {
    const { body } = await remote.get(next);
    data.push(...(body?.data ?? []));
    included.push(...(body?.included ?? []));
    next = body?.links?.next ?? null;
  }
  return { data, included };
}

// https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps
export async function appleAppId(remote, profile) {
  if (profile.ids.ascAppId) return profile.ids.ascAppId;
  const { data } = await appleList(remote, `/v1/apps?${query({ 'filter[bundleId]': profile.ids.bundleId, limit: '200' })}`);
  // the filter also finds ids that only begin alike
  const found = data.find((a) => a.attributes?.bundleId === profile.ids.bundleId);
  if (!found) throw new Error(`App Store Connect has no app with the bundle id ${profile.ids.bundleId}`);
  return found.id;
}

const included = (list, type, id) => list.find((i) => i.type === type && i.id === id) ?? null;

// This version on the App Store: {id, state, build, phased: {id, state, day} | null}, or null.
// https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions
export async function appleVersion(remote, appId, version) {
  const { data, included: more } = await appleList(remote, `/v1/apps/${appId}/appStoreVersions?${query({
    'filter[versionString]': version, 'filter[platform]': 'IOS', include: 'build,appStoreVersionPhasedRelease',
  })}`);
  const found = data.find((v) => v.attributes?.versionString === version);
  if (!found) return null;
  const link = (name) => found.relationships?.[name]?.data ?? null;
  const build = link('build') && included(more, 'builds', link('build').id);
  const phased = link('appStoreVersionPhasedRelease') && included(more, 'appStoreVersionPhasedReleases', link('appStoreVersionPhasedRelease').id);
  return {
    id: found.id,
    state: found.attributes.appVersionState ?? null,
    build: build?.attributes?.version ?? null,
    phased: phased ? { id: phased.id, state: phased.attributes?.phasedReleaseState ?? null, day: phased.attributes?.currentDayNumber ?? null } : null,
  };
}

// The newest submission that has unresolved issues, with what was refused in it, or null.
// https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-reviewsubmissions
export async function appleRefusal(remote, appId, versionId) {
  const { data } = await appleList(remote, `/v1/apps/${appId}/reviewSubmissions?${query({ 'filter[platform]': 'IOS', 'filter[state]': 'UNRESOLVED_ISSUES' })}`);
  const newest = data.toSorted((a, b) => String(b.attributes?.submittedDate).localeCompare(String(a.attributes?.submittedDate)));
  for (const submission of newest) {
    const { data: items } = await appleList(remote, `/v1/reviewSubmissions/${submission.id}/items?${query({ include: 'appStoreVersion' })}`);
    if (!items.some((i) => i.relationships?.appStoreVersion?.data?.id === versionId)) continue;
    return { id: submission.id, submittedAt: submission.attributes?.submittedDate ?? null, refused: items.filter((i) => i.attributes?.state === 'REJECTED').length };
  }
  return null;
}

// {name: {id, internal, allBuilds}} of the app's TestFlight groups.
// https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-betagroups
export async function appleGroups(remote, appId) {
  const { data } = await appleList(remote, `/v1/apps/${appId}/betaGroups?${query({ limit: '200' })}`);
  return data.map((g) => ({ name: g.attributes?.name, internal: g.attributes?.isInternalGroup === true, allBuilds: g.attributes?.hasAccessToAllBuilds === true }));
}

// The documentation calls the internal track "qa" (https://developers.google.com/android-publisher/tracks);
// fastlane's own word for it is "internal".
// UNCONFIRMED: that the release list answers under "qa" and not under "internal"; both are tried.
const PLAY_TRACKS = { production: ['production'], beta: ['beta'], alpha: ['alpha'], internal: ['qa', 'internal'] };
const RELEASE_STATE = /^RELEASE_LIFECYCLE_STATE_/;

// [{track, name, state, builds}] of every release on a track, or null when there is no such track.
// https://developers.google.com/android-publisher/api-ref/rest/v3/applications.tracks.releases/list
export async function playReleases(remote, packageName, track) {
  for (const name of PLAY_TRACKS[track]) {
    try {
      const { body } = await remote.get(`${PLAY}/${packageName}/tracks/${name}/releases`);
      return (body?.releases ?? []).map((r) => ({
        track, name: r.releaseName ?? null, state: String(r.releaseLifecycleState ?? 'UNKNOWN').replace(RELEASE_STATE, ''),
        builds: (r.activeArtifacts ?? []).map((a) => String(a.versionCode)),
      }));
    } catch (err) {
      if (!(err instanceof RemoteError) || err.status !== 404) throw err;
    }
  }
  return null;
}

// Why a commit must not be made now, or null. A commit sends every change that waits, and by default it
// cancels a review that is going on (edits.commit, changesInReviewBehavior), so a build for testers could
// disturb the owner's own submission.
export async function playBusy(remote, packageName) {
  for (const track of Object.keys(PLAY_TRACKS)) {
    const found = (await playReleases(remote, packageName, track) ?? []).find((r) => ['IN_REVIEW', 'NOT_SENT_FOR_REVIEW'].includes(r.state));
    if (!found) continue;
    return found.state === 'IN_REVIEW'
      ? `Google is reviewing a release on the ${track} track, and sending anything now would cancel that review`
      : `a release on the ${track} track waits for the owner to send it for review, and sending anything now could send it too`;
  }
  return null;
}

const PRODUCTION = 'production';
// One edit, opened and always closed. fn gets {track, save(releases), commit()}.
// https://developers.google.com/android-publisher/edits
export async function withEdit(remote, packageName, fn) {
  const base = `${PLAY}/${packageName}/edits`;
  const { body } = await remote.send('POST', base);
  if (!/^[\w-]+$/.test(String(body?.id ?? ''))) throw new Error('Google Play opened no edit');
  const at = `${base}/${body.id}`;
  let committed = false;
  try {
    return await fn({
      releases: async () => (await remote.get(`${at}/tracks/${PRODUCTION}`)).body?.releases ?? [],
      save: (releases) => remote.send('PUT', `${at}/tracks/${PRODUCTION}`, { track: PRODUCTION, releases }),
      commit: async () => {
        // from here on the answer may be lost, so the edit is not thrown away
        committed = true;
        await remote.send('POST', `${at}:commit?${query({ changesInReviewBehavior: 'ERROR_IF_IN_REVIEW' })}`);
      },
    });
  } finally {
    if (!committed) await remote.send('DELETE', at).catch(() => {}); // an open edit changes nothing and lapses
  }
}

// https://developer.apple.com/documentation/appstoreconnectapi/patch-v1-appstoreversionphasedreleases-_id_
export const setPhased = (remote, id, state) => {
  if (!['PAUSED', 'ACTIVE'].includes(state)) throw new Error('a phased release may only be paused or resumed');
  return remote.send('PATCH', `${APPLE}/v1/appStoreVersionPhasedReleases/${id}`, {
    data: { type: 'appStoreVersionPhasedReleases', id, attributes: { phasedReleaseState: state } },
  });
};
