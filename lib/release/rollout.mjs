// The staged release, along a plan the owner approved. At most one step a day or so, only on good crash
// numbers for this very build; paused at once on a spike. The first public release is never started here:
// the owner's Submit does that. Apple widens its phased release by itself over 7 days, so there the only
// thing to do is to pause and resume it.
import path from 'node:path';
import { approvedAsk, askState, putAsk } from '../desk.mjs';
import { assertLive, modeFor } from '../live-gate.mjs';
import { NothingHappened, once } from '../once.mjs';
import { RemoteError } from '../remote.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { addDays, keyForProfile, readNumbers } from '../stats.mjs';
import { STORE_NAMES, fact, releaseConfig, storeId } from './config.mjs';
import { dirOf, earlierRounds, reach, relative, reload, writeStatus } from './round.mjs';
import { appleAppId, appleVersion, playBusy, setPhased, withEdit, withStore } from './stores.mjs';

const HOUR = 3600000;
// crash numbers arrive one to three days late; older ones say nothing about today
const FRESH_DAYS = 4;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const round6 = (n) => Number(n.toFixed(6));
const inPercent = (n) => `${round6(n)}%`;

// The newest crash rate collected for one build, in percent, or null: no data is not 0. Where several
// numbers are there for the day, the worst one counts.
export function crashOf(profile, store, { version, build }, { root } = {}) {
  const options = root ? { root } : {};
  const all = readNumbers(keyForProfile(profile, options), { ...options, metric: 'crash.rate', dims: { store } });
  const exact = all.filter((n) => String(n.dims.version) === String(build));
  const list = exact.length > 0 ? exact : all.filter((n) => n.dims.version === version);
  const date = list.at(-1)?.date;
  if (!date) return null;
  const worst = list.filter((n) => n.date === date).toSorted((a, b) => b.value - a.value)[0];
  return { percent: round6(worst.value * 100), date, source: worst.source, asOf: worst.asOf };
}

export const rolloutAskId = (round) => `release.${round.id}.rollout`;
const resumeAskId = (round, store, n) => `release.${round.id}.resume.${store}.${n}`;

// previous: the version or build now with everybody, where no earlier round of this tool says it.
export function askRollout(appDir, profile, round, { previous, root } = {}) {
  const { rollout } = releaseConfig(profile);
  const { stores, version, builds } = round.data;
  if (!builds) throw new Error('this release has no build number yet');
  const mode = modeFor(profile, 'rollout');
  const line = fact('play-crash-line');
  const last = earlierRounds(appDir, round).findLast((r) => r.data.outcome === 'live');
  const facts = [{ label: 'Version', value: version }];
  const limits = {};
  for (const store of stores) {
    const old = previous ? { version: previous, build: previous } : last && { version: last.data.version, build: last.data.builds?.[store] };
    const crash = old ? crashOf(profile, store, old, { root }) : null;
    limits[store] = { maxCrash: round6(Math.max(rollout.maxCrashRate, 2 * (crash?.percent ?? 0))) };
    const name = STORE_NAMES[store];
    facts.push(
      { label: `${name}, build`, value: builds[store] },
      { label: `${name}, before`, value: crash ? `${inPercent(crash.percent)} crash rate for ${old.version} on ${crash.date} (${crash.source})` : 'no crash numbers for an earlier version' },
      { label: `${name}, pauses above`, value: `${inPercent(limits[store].maxCrash)} (the larger of ${inPercent(rollout.maxCrashRate)} and twice the rate before)` },
      { label: `${name}, steps`, value: store === 'play' ? `${rollout.steps.map((s) => `${s}%`).join(', ')}, at least ${rollout.hoursPerStep} hours each, one at a time` : 'Apple\'s own: 1, 2, 5, 10, 20, 50, 100% over 7 days; here it is only paused or resumed' },
    );
  }
  facts.push(
    { label: 'Without crash numbers', value: stores.includes('apple') ? 'Google Play is not widened. Apple goes on by itself, and you are told' : 'it is not widened' },
    { label: 'Google\'s line', value: `${line.maxCrashPercent}% (read ${line.checkedOn})` },
    { label: 'Mode', value: mode === 'live' ? 'for real' : 'a rehearsal: nothing is changed' },
  );
  const id = rolloutAskId(round);
  putAsk(appDir, {
    id, part: 'release', kind: 'rollout', title: `Roll out ${profile.name} ${version} in steps`, facts,
    warning: 'Who has the version keeps it, also after a pause. A spike pauses without asking you again. Any change saved in Google Play, a pause too, can also send other changes of this app that wait there.',
    data: {
      round: round.id, mode, version, builds, limits,
      ...(stores.includes('play') ? { steps: rollout.steps, hoursPerStep: rollout.hoursPerStep } : {}),
    },
  });
  return id;
}

function approvedPlan(appDir, profile, round) {
  const { ask, at } = approvedAsk(appDir, rolloutAskId(round));
  const { data } = ask;
  if (data.round !== round.id || data.version !== round.data.version || JSON.stringify(data.builds) !== JSON.stringify(round.data.builds)) {
    throw new Error('the approved plan is for another build; put it on the desk again with sl-release rollout-ask');
  }
  if (data.mode !== modeFor(profile, 'rollout')) throw new Error(`the owner approved ${data.mode === 'live' ? 'a real rollout' : 'a rehearsal'}, and this would be the other; ask again with sl-release rollout-ask`);
  return { ...data, at };
}

// What this part remembers of each store, kept apart for rehearsals and the real thing.
const memory = (appDir, round, mode, store) => reload(appDir, round).data.rollout?.[mode]?.[store] ?? {};
function remember(appDir, round, mode, store, change) {
  const all = reload(appDir, round).data.rollout ?? {};
  const value = { ...all[mode]?.[store], ...change };
  reach(appDir, round, 'rollout', { rollout: { ...all, [mode]: { ...all[mode], [store]: value } } });
  return value;
}

// A change that is done once. Only a request the store clearly refused counts as "nothing happened".
async function act(appDir, mode, key, change) {
  if (mode !== 'live') return change();
  const { already } = await once(appDir, key, async () => {
    try {
      await change();
    } catch (err) {
      if (err instanceof NothingHappened) throw err;
      if (err instanceof RemoteError && (err.sent === false || (err.status >= 400 && err.status < 500))) throw new NothingHappened(err.message);
      throw err;
    }
    return { at: new Date().toISOString() };
  });
  if (already) throw new Error('this change was made before, and was not made again');
  return undefined;
}

// Until the commit nothing is changed, so a failure there is certain.
async function saveRelease(edit, release) {
  try {
    await edit.save([release]);
  } catch (err) {
    throw new NothingHappened(err.message);
  }
  await edit.commit();
}

const shareOf = (release) => round6((release.userFraction ?? 0) * 100);
const isOurs = (round) => (r) => (r.versionCodes ?? []).map(String).includes(round.data.builds.play);

// Why it may not be widened now, or null.
function holdReason({ seen, percent, plan, crash, now }) {
  if (seen.percent !== percent) return `it is at ${inPercent(percent)}, seen now for the first time; the hours count from here`;
  const hours = (now - seen.since) / HOUR;
  if (!(hours >= plan.hoursPerStep)) return `${Math.floor(hours)} of ${plan.hoursPerStep} hours have passed at ${inPercent(percent)}`;
  if (!crash) return 'there are no crash numbers for this build, and no numbers is not good numbers';
  if (crash.date <= day(seen.since)) return `the newest crash number is for ${crash.date}, and a whole day at ${inPercent(percent)} is needed`;
  if (crash.date < addDays(day(now), -FRESH_DAYS)) return `the newest crash number is for ${crash.date}, which is too old`;
  return null;
}

const STEP = {
  play: (ctx) => withEdit(ctx.remote, storeId(ctx.profile, 'play'), async (edit) => {
    const { appDir, round, mode, now, crash, max, spike, remote, profile } = ctx;
    const release = (await edit.releases()).find(isOurs(round));
    if (!release || release.status === 'draft') return { did: 'nothing', state: 'not-started', why: 'this build is not on the public track. The owner\'s Submit starts it, never this tool' };
    if (release.status === 'completed') return { did: 'finished', state: 'finished', percent: 100, why: spike ? `it is out for everybody, and the crash rate is ${inPercent(crash.percent)}, above ${inPercent(max)}. There is no step left to pause: the owner decides in Play Console now` : 'it is out for everybody' };
    const percent = shareOf(release);
    if (release.status === 'halted') return { did: 'held', state: 'paused', percent, why: 'it is paused; going on needs the owner\'s yes (sl-release resume-ask)' };
    if (release.status !== 'inProgress') return { did: 'held', state: 'unknown', percent, why: `Google Play calls it "${release.status}", which this does not know` };
    if (spike) {
      // not through once(): a second try at pausing harms nothing, and a lost answer must not forbid it
      await saveRelease(edit, { ...release, status: 'halted' });
      remember(appDir, round, mode, 'play', { pausedAt: now, pausedFor: crash });
      return { did: 'paused', state: 'paused', percent, why: `the crash rate is ${inPercent(crash.percent)} on ${crash.date}, above ${inPercent(max)}` };
    }
    const plan = ctx.approved();
    const held = (why) => ({ did: 'held', state: 'running', percent, why });
    const next = plan.steps.find((s) => s > percent + 1e-6);
    if (next === undefined) return held(`the approved plan ends at ${plan.steps.at(-1)}%; going further needs a new plan and the owner's yes`);
    const seen = memory(appDir, round, mode, 'play');
    const why = holdReason({ seen, percent, plan, crash, now });
    if (seen.percent !== percent) remember(appDir, round, mode, 'play', { percent, since: now });
    if (why) return held(why);
    const busy = await playBusy(remote, storeId(profile, 'play'));
    if (busy) return held(busy);
    if (ctx.approved().at !== plan.at) return held('the plan was approved again just now; start the step again');
    const { userFraction, ...rest } = release;
    await act(appDir, mode, `release/rollout/play/${storeId(profile, 'play')}/${round.data.builds.play}/to-${next}`, () => saveRelease(edit,
      next === 100 ? { ...rest, status: 'completed' } : { ...rest, status: 'inProgress', userFraction: round6(next / 100) }));
    remember(appDir, round, mode, 'play', { percent: next, since: now, steps: [...(seen.steps ?? []), { from: percent, to: next, at: new Date(now).toISOString(), crash }] });
    return { did: 'stepped', state: next === 100 ? 'finished' : 'running', from: percent, percent: next, why: `crash rate ${inPercent(crash.percent)} on ${crash.date}, not above ${inPercent(max)}` };
  }),

  async apple({ appDir, profile, round, mode, now, crash, max, spike, remote }) {
    const { version, builds } = round.data;
    const found = await appleVersion(remote, await appleAppId(remote, profile), version);
    if (found?.state !== 'READY_FOR_DISTRIBUTION') return { did: 'nothing', state: 'not-started', why: 'this version is not out on the App Store. The owner\'s Submit starts it, never this tool' };
    if (found.build !== null && found.build !== builds.apple) return { did: 'nothing', state: 'unknown', why: `the version that is out carries build ${found.build}, not ${builds.apple}` };
    if (!found.phased) return { did: 'finished', state: 'finished', why: `it came out without a phased release, so everybody has it${spike ? `, and the crash rate is ${inPercent(crash.percent)}, above ${inPercent(max)}` : ''}` };
    const { state, day: on, id } = found.phased;
    const where = on === null ? '' : ` (day ${on} of 7)`;
    if (state === 'COMPLETE') return { did: 'finished', state: 'finished', why: 'the phased release is complete' };
    if (state === 'PAUSED') return { did: 'held', state: 'paused', why: `it is paused${where}; going on needs the owner's yes (sl-release resume-ask). Apple allows 30 days of pause in all` };
    if (state !== 'ACTIVE') return { did: 'nothing', state: 'not-started', why: 'the phased release has not started' };
    if (spike) {
      await setPhased(remote, id, 'PAUSED');
      remember(appDir, round, mode, 'apple', { pausedAt: now, pausedFor: crash });
      return { did: 'paused', state: 'paused', why: `the crash rate is ${inPercent(crash.percent)} on ${crash.date}, above ${inPercent(max)}` };
    }
    return { did: 'held', state: 'running', why: `Apple widens it by itself${where}. ${crash ? `Crash rate ${inPercent(crash.percent)} on ${crash.date}, not above ${inPercent(max)}` : 'There are no crash numbers for this build, so a spike would not be seen here: look in Xcode or App Store Connect'}` };
  },
};

function saveWould(appDir, round, step, sent) {
  const file = path.join(dirOf(appDir, round), 'would-send.json');
  writeJsonAtomic(file, { round: round.id, step, requests: sent });
  return relative(appDir, file);
}

// One look at each store, and at most one change. [{store, did, state, percent?, why}]: did is stepped,
// paused, held, nothing, finished or failed.
export async function stepRollout(appDir, profile, round, { now = Date.now(), root, ...tools } = {}) {
  if (!round.data.builds) throw new Error('this release has no build number yet');
  const mode = modeFor(profile, 'rollout');
  // a pause needs no fresh mark: without an approved plan the last approved limit holds, else the profile's
  let limits = reload(appDir, round).data.rolloutLimits?.[mode] ?? {};
  const approved = () => approvedPlan(appDir, profile, reload(appDir, round));
  try {
    limits = approved().limits;
    reach(appDir, round, 'start', { rolloutLimits: { ...reload(appDir, round).data.rolloutLimits, [mode]: limits } });
  } catch { /* said when a step is wanted */ }
  const stores = [];
  const sent = [];
  for (const store of round.data.stores) {
    const max = limits[store]?.maxCrash ?? releaseConfig(profile).rollout.maxCrashRate;
    const crash = crashOf(profile, store, { version: round.data.version, build: round.data.builds[store] }, { root });
    const spike = crash !== null && crash.percent > max && crash.date > (memory(appDir, round, mode, store).ignoreUntil ?? '');
    let one;
    try {
      one = await withStore(appDir, profile, store, 'rollout', async (remote) => {
        try {
          return await STEP[store]({ appDir, profile, round, mode, now, crash, max, spike, remote, approved });
        } finally {
          sent.push(...remote.sent);
        }
      }, tools);
      writeStatus(appDir, round, { rollout: { ...reload(appDir, round).data.status?.rollout, [store]: { state: one.state, percent: one.percent ?? null, why: one.why, mode, asOf: new Date(now).toISOString() } } });
    } catch (err) {
      one = { did: 'failed', state: null, why: `${spike ? `THE CRASH RATE IS ${inPercent(crash.percent)}, above ${inPercent(max)}, and the pause did not go through: the owner must pause it by hand now. ` : ''}${err.message}` };
    }
    stores.push({ store, ...one });
  }
  return { mode, stores, ...(mode === 'live' ? {} : { wouldSend: saveWould(appDir, round, 'rollout', sent) }) };
}

function pausedStore(round, store) {
  const known = round.data.status?.rollout?.[store];
  if (known?.state !== 'paused') throw new Error(`the last look did not show the ${STORE_NAMES[store] ?? `"${store}"`} rollout paused; run sl-release rollout-step`);
  return known;
}

export function askResume(appDir, profile, round, { store, why, root }) {
  const known = pausedStore(round, store);
  if (!why?.trim()) throw new Error('say why it is safe to go on, with --why');
  const mode = modeFor(profile, 'rollout');
  const { resumes = 0, pausedFor = null } = memory(appDir, round, mode, store);
  const { version, builds } = round.data;
  const crash = crashOf(profile, store, { version, build: builds[store] }, { root });
  const id = resumeAskId(round, store, resumes + 1);
  putAsk(appDir, {
    id, part: 'release', kind: 'rollout-resume', title: `Go on with the rollout of ${profile.name} ${version} on ${STORE_NAMES[store]}`, why: why.trim(),
    facts: [
      { label: 'Build', value: builds[store] },
      ...(known.percent !== null ? [{ label: 'Stands at', value: inPercent(known.percent) }] : []),
      { label: 'Paused for', value: pausedFor ? `a crash rate of ${inPercent(pausedFor.percent)} on ${pausedFor.date}` : 'not by this tool, or for no recorded reason' },
      { label: 'Newest crash number', value: crash ? `${inPercent(crash.percent)} on ${crash.date}` : 'none' },
      { label: 'Afterwards', value: 'crash numbers up to that day no longer pause it; newer ones do' },
      { label: 'Mode', value: mode === 'live' ? 'for real' : 'a rehearsal: nothing is changed' },
    ],
    data: { round: round.id, mode, store, build: builds[store], percent: known.percent, n: resumes + 1, ignoreUntil: crash?.date ?? null },
  });
  return id;
}

export async function resumeRollout(appDir, profile, round, { store, now = Date.now(), root, ...tools }) {
  const mode = modeFor(profile, 'rollout');
  const n = (memory(appDir, round, mode, store).resumes ?? 0) + 1;
  const { data } = approvedAsk(appDir, resumeAskId(round, store, n)).ask;
  const { version, builds } = round.data;
  if (data.mode !== mode || data.build !== builds[store]) throw new Error('the approval is for another build or mode; ask again with sl-release resume-ask');
  if (mode === 'live') assertLive(profile, 'rollout');
  const crash = crashOf(profile, store, { version, build: builds[store] }, { root });
  const max = reload(appDir, round).data.rolloutLimits?.[mode]?.[store]?.maxCrash ?? releaseConfig(profile).rollout.maxCrashRate;
  if (crash && crash.date > (data.ignoreUntil ?? '') && crash.percent > max) throw new Error(`a newer crash number, ${inPercent(crash.percent)} on ${crash.date}, is above ${inPercent(max)}; it stays paused`);
  const sent = [];
  const id = storeId(profile, store);
  const key = `release/rollout/${store}/${id}/${builds[store]}/resume-${n}`;
  const percent = await withStore(appDir, profile, store, 'rollout', async (remote) => {
    try {
      if (store === 'apple') {
        const found = await appleVersion(remote, await appleAppId(remote, profile), version);
        if (found?.phased?.state !== 'PAUSED' || (found.build !== null && found.build !== builds.apple)) throw new Error('App Store Connect does not show this build paused');
        await act(appDir, mode, key, () => setPhased(remote, found.phased.id, 'ACTIVE'));
        return null;
      }
      return await withEdit(remote, id, async (edit) => {
        const release = (await edit.releases()).find(isOurs(round));
        if (release?.status !== 'halted') throw new Error('Google Play does not show this build paused');
        const share = shareOf(release);
        if (!(share > 0) || share !== data.percent) throw new Error(`it stands at ${inPercent(share)}, and ${data.percent === null ? 'no share' : inPercent(data.percent)} was approved; ask again`);
        const busy = await playBusy(remote, id);
        if (busy) throw new Error(busy);
        await act(appDir, mode, key, () => saveRelease(edit, { ...release, status: 'inProgress' }));
        return share;
      });
    } finally {
      sent.push(...remote.sent);
    }
  }, tools);
  remember(appDir, round, mode, store, { resumes: n, ignoreUntil: data.ignoreUntil, percent, since: now, pausedFor: null });
  writeStatus(appDir, round, { rollout: { ...reload(appDir, round).data.status?.rollout, [store]: { state: 'running', percent, why: 'resumed by the owner\'s yes', mode, asOf: new Date(now).toISOString() } } });
  return { mode, store, did: 'resumed', percent, ...(mode === 'live' ? {} : { wouldSend: saveWould(appDir, round, 'resume', sent) }) };
}
