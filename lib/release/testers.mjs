// A checked build to the testers: asked on the desk, then sent once through fastlane. Never to the public
// track, and Apple's external review only when the approved ask says so.
import { constants, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { approvedAsk, putAsk } from '../desk.mjs';
import { assertLive, modeFor } from '../live-gate.mjs';
import { NothingHappened, once } from '../once.mjs';
import { appPaths } from '../paths.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { hashFile } from './build.mjs';
import { printOf } from './check.mjs';
import { STORE_NAMES, TEST_TRACKS, fact, releaseConfig, storeId } from './config.mjs';
import { KEY_PLACEHOLDER, laneArgs, runLane, strayFiles } from './fastlane.mjs';
import { dirOf, reach, relative, reload } from './round.mjs';
import { appleAppId, appleGroups, playBusy, withStore } from './stores.mjs';

export const askId = (round, store) => `release.${round.id}.testers.${store}`;
const KEY_ENTRY = { apple: 'appleKey', play: 'playServiceAccount' };
const DONE = { apple: 'Successfully distributed build to', play: 'Successfully finished the upload to Google Play' };

// fastlane would change such a text without asking, and what testers read must be what was approved.
function textProblem(text) {
  const { maxBytes } = fact('apple-what-to-test');
  if (Buffer.byteLength(text) > maxBytes) return `it is longer than Apple's ${maxBytes} bytes`;
  if (text.includes('<')) return 'Apple takes no "<" in it';
  if (/\p{Emoji_Presentation}|\uFE0F/u.test(text)) return 'Apple takes no emoji in it';
  return null;
}

function checkedArtifact(round, store) {
  const { artifacts = {}, check } = round.data;
  if (!artifacts[store] || !check) throw new Error('this release is not built and checked yet; run sl-release build and sl-release check');
  if (check.print !== printOf(artifacts)) throw new Error('something was built again after the check; run sl-release check again');
  if (!check.ok) throw new Error(`the release check failed: ${check.lines.filter((l) => l.result === 'failed').map((l) => l.text).join(' | ')}`);
  return artifacts[store];
}

export function askTesters(appDir, profile, round, { notes = '', external = false } = {}) {
  const { testers } = releaseConfig(profile);
  const { stores, version, builds, check } = round.data;
  const mode = modeFor(profile, 'release');
  const asks = stores.map((store) => {
    const artifact = checkedArtifact(round, store);
    if (store === 'apple' && testers.appleGroups.length === 0) throw new Error('the owner has not named the TestFlight groups (release.testers.appleGroups)');
    if (store === 'play' && !testers.playTrack) throw new Error(`the owner has not named the testing track (release.testers.playTrack: ${TEST_TRACKS.join(', ')})`);
    const open = check.lines.filter((l) => l.result === 'not-checked' && (l.store === store || l.store === null));
    const review = store === 'apple' && external;
    if (review && notes.trim() === '') throw new Error('Apple\'s external review needs a text that says what to test (--notes)');
    const problem = store === 'apple' ? textProblem(notes) : null;
    if (problem) throw new Error(`the text for testers cannot be sent as it is: ${problem}`);
    return {
      id: askId(round, store),
      part: 'release',
      kind: 'testers',
      title: `Send ${profile.name} ${version} (${builds[store]}) to the ${STORE_NAMES[store]} testers`,
      facts: [
        { label: 'Version', value: version },
        { label: 'Build number', value: builds[store] },
        { label: 'File', value: `${artifact.file}, ${artifact.size} bytes` },
        { label: 'SHA-256', value: artifact.sha256 },
        { label: 'Goes to', value: store === 'apple' ? `TestFlight groups: ${testers.appleGroups.join(', ')}` : `Google Play testing track: ${testers.playTrack}` },
        ...(store === 'apple' ? [{ label: 'External review by Apple', value: review ? 'YES, it is asked for' : 'no' }] : []),
        { label: 'Checks', value: `${check.lines.filter((l) => l.result === 'passed').length} passed, ${open.length} not checked` },
        ...open.map((l) => ({ label: 'Not checked', value: l.text })),
        { label: 'Mode', value: mode === 'live' ? 'for real' : 'a rehearsal: nothing is sent' },
      ],
      ...(store === 'apple' && notes.trim() !== '' ? { text: notes, textLimit: fact('apple-what-to-test').maxBytes } : {}),
      warning: store === 'apple'
        ? 'An uploaded build number is used up for good.'
        : 'An uploaded build number is used up for good. Saving a release in Google Play can also send other changes of this app that wait there, such as store text.',
      data: {
        round: round.id, store, appId: storeId(profile, store), version, build: builds[store], sha256: artifact.sha256, mode,
        ...(store === 'apple' ? { groups: testers.appleGroups, external: review } : { track: testers.playTrack }),
      },
    };
  });
  return asks.map((ask) => { putAsk(appDir, ask); return ask.id; });
}

// The approved ask, once more held against what is there now.
function goAhead(appDir, profile, round, store) {
  const go = approvedAsk(appDir, askId(round, store));
  const { data } = go.ask;
  const artifact = checkedArtifact(round, store);
  const now = { round: round.id, store, appId: storeId(profile, store), version: round.data.version, build: round.data.builds[store], sha256: artifact.sha256 };
  for (const [key, value] of Object.entries(now)) {
    if (data[key] !== value) throw new Error(`the approved ask is for another ${key}; put it on the desk again with sl-release testers-ask`);
  }
  if (data.mode !== modeFor(profile, 'release')) throw new Error(`the owner approved ${data.mode === 'live' ? 'a real upload' : 'a rehearsal'}, and this would be the other; ask again with sl-release testers-ask`);
  const text = go.text ?? '';
  const problem = store === 'apple' ? textProblem(text) : null;
  if (problem) throw new Error(`the text for testers cannot be sent as it is: ${problem}`);
  if (data.external && text.trim() === '') throw new Error('Apple\'s external review needs a text that says what to test');
  return { at: go.at, data, text, artifact };
}

function argsFor({ data, text }, file, { groups = data.groups, validateOnly = false } = {}) {
  if (data.store === 'play') {
    return laneArgs('play_testers', { json_key: KEY_PLACEHOLDER, package_name: data.appId, aab: file, track: data.track, validate_only: validateOnly });
  }
  return laneArgs(data.external ? 'apple_external_testers' : 'apple_testers', {
    api_key_path: KEY_PLACEHOLDER, app_identifier: data.appId, ipa: file, app_version: data.version, build_number: data.build,
    ...(groups.length > 0 ? { groups: groups.join(',') } : {}), ...(text.trim() !== '' ? { changelog: text } : {}),
  });
}

// pilot says nothing about a group it cannot find, so the groups are looked up first.
function groupsToName(found, { groups, external }) {
  const list = groups.map((name) => {
    const same = found.filter((g) => g.name === name);
    if (same.length !== 1) throw new Error(`TestFlight has ${same.length === 0 ? 'no group' : 'more than one group'} called "${name}"`);
    return same[0];
  });
  const outside = list.filter((g) => !g.internal).map((g) => g.name);
  if (outside.length > 0 && !external) throw new Error(`${outside.join(', ')} ${outside.length > 1 ? 'are external groups' : 'is an external group'}: they need Apple's external review, which was not asked for`);
  if (external && outside.length === 0) throw new Error('an external review was asked for, but none of the groups is external');
  // UNCONFIRMED: an internal group that gets every build by itself cannot be given one by hand
  return list.filter((g) => !g.allBuilds).map((g) => g.name);
}

async function sendLive(appDir, profile, round, store, go, { fastlaneBin, securityBin, fetchImpl, timeoutMs }) {
  assertLive(profile, 'release');
  const stray = strayFiles();
  if (stray.length > 0) throw new Error(`fastlane would also read ${stray.join(', ')}; move it away`);
  const entry = profile.keychain[KEY_ENTRY[store]];
  const log = path.join(dirOf(appDir, round), `testers-${store}.log`);
  const folder = path.join(dirOf(appDir, round), 'send', store);
  const file = path.join(folder, `app.${store === 'apple' ? 'ipa' : 'aab'}`);
  try {
    // a copy of our own, so that what is sent is what was hashed
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    copyFileSync(path.join(appPaths(appDir).root, go.artifact.file), file, constants.COPYFILE_FICLONE);
    if (await hashFile(file) !== go.data.sha256) throw new Error('the file changed after it was approved; build, check and ask again');

    const groups = await withStore(appDir, profile, store, 'release', async (remote) => {
      if (store === 'apple') return groupsToName(await appleGroups(remote, await appleAppId(remote, profile)), go.data);
      const busy = await playBusy(remote, go.data.appId);
      if (busy) throw new Error(busy);
      return undefined;
    }, { securityBin, fetchImpl });

    const lane = (args, what, onSpawn) => runLane(entry, args, { log, what, fastlaneBin, securityBin, timeoutMs, onSpawn });
    if (store === 'play') {
      const tried = await lane(argsFor(go, file, { validateOnly: true }), 'checking');
      if (tried.ended) {
        throw new Error(`${/draft app/i.test(tried.output) ? 'Google Play takes only drafts until the app is published for the first time: upload this first build by hand in Play Console. ' : ''}${tried.ended}`);
      }
    }
    // the steps above take minutes, and the owner may have changed something meanwhile
    if (goAhead(appDir, profile, reload(appDir, round), store).at !== go.at) throw new Error('the approval was given again during the upload; start the step again');

    const { result, already } = await once(appDir, `release/testers/${store}/${go.data.appId}/${go.data.build}`, async () => {
      let spawned = false;
      let ran;
      try {
        ran = await lane(argsFor(go, file, { groups }), 'sending', () => { spawned = true; });
      } catch (err) {
        if (!spawned) throw new NothingHappened(err.message);
        throw err;
      }
      if (!ran.started) throw new NothingHappened(ran.ended);
      if (ran.ended) throw new Error(ran.ended);
      if (!ran.output.includes(DONE[store])) throw new Error('fastlane ended well but did not say that the testers have the build');
      return { sha256: go.data.sha256, version: go.data.version, sentAt: new Date().toISOString() };
    });
    if (result.sha256 !== go.data.sha256) throw new Error(`build number ${go.data.build} was already sent with another file; a new build needs a new release round`);
    return { state: 'sent', why: already ? 'it was sent before, and was not sent again' : null, sentAt: result.sentAt };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// [{store, state, why}]: state is sent, rehearsed or failed. One store failing does not stop the other.
export async function sendTesters(appDir, profile, round, { store, ...tools } = {}) {
  const stores = store ? [store] : round.data.stores;
  if (stores.some((s) => !round.data.stores.includes(s))) throw new Error(`this release does not go to "${store}"`);
  const mode = modeFor(profile, 'release');
  const results = [];
  const would = [];
  for (const s of stores) {
    let one;
    try {
      const go = goAhead(appDir, profile, reload(appDir, round), s);
      if (mode === 'live') one = await sendLive(appDir, profile, round, s, go, tools);
      else {
        would.push({ store: s, args: argsFor(go, go.artifact.file), checkArgs: s === 'play' ? argsFor(go, go.artifact.file, { validateOnly: true }) : null, file: go.artifact, approvedAt: go.at });
        one = { state: 'rehearsed', why: 'a rehearsal: no key was read and nothing was sent' };
      }
    } catch (err) {
      one = { state: 'failed', why: err.message };
    }
    results.push({ store: s, ...one });
    reach(appDir, round, 'testers', { testers: { ...reload(appDir, round).data.testers, [s]: one } });
  }
  const out = { mode, stores: results };
  if (mode !== 'live') {
    const file = path.join(dirOf(appDir, round), 'would-send.json');
    writeJsonAtomic(file, { round: round.id, step: 'testers', stores: would });
    out.wouldSend = relative(appDir, file);
  }
  return out;
}
