// The release block of the profile, checked in plain words, and the store facts this part needs.
import { readFileSync } from 'node:fs';
import { STORES } from '../run-record.mjs';

const FACTS = JSON.parse(readFileSync(new URL('./facts.json', import.meta.url), 'utf8')).entries;
const DAY_MS = 86400000;

export function fact(id) {
  const found = FACTS.find((f) => f.id === id);
  if (!found) throw new Error(`facts.json has no entry "${id}"`);
  return structuredClone(found);
}

// Ids of facts read more than 60 days before today.
export const staleFacts = (today) => FACTS
  .filter((f) => (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${f.checkedOn}T00:00:00Z`)) / DAY_MS > 60).map((f) => f.id);

export const STORE_NAMES = Object.freeze({ apple: 'Apple', play: 'Google Play' });
// The only tracks a build may go to. The public one is not a value this part knows.
export const TEST_TRACKS = Object.freeze(['internal', 'alpha', 'beta']);

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// [] when the block can be used. What is absent is not a problem here; the command that needs it says so.
export function releaseProblems(release) {
  const out = [];
  const say = (ok, text) => { if (!ok) out.push(text); };
  if (!isObject(release)) return ['release must be an object'];
  const { versionFiles = [], build = {}, artifacts = {}, devices = [], testers = {}, rollout } = release;
  if (!Array.isArray(versionFiles)) out.push('versionFiles must be a list');
  else {
    versionFiles.forEach((v, i) => {
      const at = `versionFiles[${i}]`;
      say(isText(v?.file), `${at}.file is missing`);
      say(['version', 'build'].includes(v?.holds), `${at}.holds must be "version" or "build"`);
      say([...STORES, 'both'].includes(v?.store), `${at}.store must be apple, play or both`);
      say(['json', 'regex'].includes(v?.kind), `${at}.kind must be json or regex`);
      if (v?.kind === 'json') say(isText(v.key), `${at}.key is missing`);
      if (v?.kind === 'regex') say(isText(v.pattern), `${at}.pattern is missing`);
    });
  }
  for (const [name, block] of Object.entries({ build, artifacts })) {
    say(isObject(block) && Object.entries(block).every(([s, v]) => STORES.includes(s) && isText(v)), `${name} must be {apple?, play?}, each a text`);
  }
  say(Array.isArray(devices) && devices.every((d) => isText(d?.name) && isText(d?.check)), 'devices must be a list of {name, check}');
  say(release.selfCheck === undefined || isText(release.selfCheck), 'selfCheck must be a command');
  say(isObject(testers), 'testers must be an object');
  const groups = testers?.appleGroups ?? [];
  // fastlane splits the list at commas
  say(Array.isArray(groups) && groups.every((g) => isText(g) && !g.includes(',')), 'testers.appleGroups must be a list of group names without commas');
  say(testers?.playTrack === undefined || TEST_TRACKS.includes(testers.playTrack),
    `testers.playTrack must be ${TEST_TRACKS.join(', ')}; a build never goes to the public track from here`);
  if (rollout !== undefined) {
    const { steps, maxCrashRate, hoursPerStep } = rollout ?? {};
    say(steps === undefined || (Array.isArray(steps) && steps.length > 0 && steps.every((s, i) => s > 0 && s <= 100 && (i === 0 || s > steps[i - 1]))),
      'rollout.steps must be rising percentages up to 100');
    say(maxCrashRate === undefined || (typeof maxCrashRate === 'number' && maxCrashRate > 0 && maxCrashRate <= 100), 'rollout.maxCrashRate must be a percentage, such as 1.09');
    say(hoursPerStep === undefined || (typeof hoursPerStep === 'number' && hoursPerStep >= 1), 'rollout.hoursPerStep must be 1 or more');
  }
  return out;
}

export function releaseConfig(profile) {
  if (profile.release === undefined) {
    throw new Error('the profile has no "release" block: the owner has not said where the version lives, how the app is built or who tests it');
  }
  const problems = releaseProblems(profile.release);
  if (problems.length > 0) throw new Error(`the profile's release block cannot be used:\n- ${problems.join('\n- ')}`);
  const { versionFiles = [], build = {}, artifacts = {}, devices = [], selfCheck = null, testers = {}, rollout = {} } = profile.release;
  return {
    versionFiles, build, artifacts, devices, selfCheck,
    testers: { appleGroups: testers.appleGroups ?? [], playTrack: testers.playTrack ?? null },
    rollout: {
      steps: rollout.steps ?? [1, 5, 20, 50, 100],
      maxCrashRate: rollout.maxCrashRate ?? fact('play-crash-line').maxCrashPercent,
      hoursPerStep: rollout.hoursPerStep ?? 24,
    },
  };
}

export const storeId = (profile, store) => (store === 'apple' ? profile.ids.bundleId : profile.ids.packageName);
