// The daily look at every test that is going on. Meant for a plain daily job: it acts only where the owner's
// OK for the start already covers it, or in the safe direction.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { askState } from '../desk.mjs';
import { putNumbers, keyForProfile, addDays } from '../stats.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { dayNumbers, readEvents, testNumbers } from './analytics.mjs';
import { fileIn, finish, load, look, openTests, readNumbersFile, startAskId } from './book.mjs';
import { actOnLook, rolloutAskId, sendHome } from './economy.mjs';
import { checkStore } from './store.mjs';

const STALE_DAYS = 2;
const diff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

// Numbers handed in for a test; they are read at the next check.
export function takeNumbers(appDir, id, numbers) {
  const { phase } = load(appDir, id);
  if (phase !== 'running') throw new Error(phase === 'done' ? `${id} is over; its result stands` : `${id} is not running yet`);
  writeJsonAtomic(fileIn(appDir, id, 'numbers.json'), numbers);
}

// The folder of collected events, when the profile names one.
export function eventsFolder(appDir, profile) {
  const named = profile.tests?.analytics?.events;
  return named ? path.resolve(appDir, named) : null;
}

// Puts the counts of collected events into the stats, where planning and the dashboard read them.
export function importEvents(appDir, profile, folder, { asOf = new Date().toISOString(), root } = {}) {
  const found = readEvents(folder);
  const days = dayNumbers(found, { asOf });
  const key = keyForProfile(profile, root ? { root } : {});
  for (const { date, numbers } of days) putNumbers(key, date, numbers, root ? { root } : {});
  return { batches: found.batches, days: days.length, from: days[0]?.date ?? null, to: days.at(-1)?.date ?? null };
}

async function checkEconomy(appDir, profile, round, { today, net }) {
  const { id, data } = round;
  if (data.stopWanted) {
    await sendHome(appDir, profile, id, { why: data.stopWanted, today, net });
    return { level: 'late', say: `${data.stopWanted}. Everyone is back on the original` };
  }
  if (data.result?.status === 'winner') {
    const answer = askState(appDir, rolloutAskId(id));
    if (answer?.state === 'no') {
      await sendHome(appDir, profile, id, { why: 'the owner does not want the winner', today, net });
      return { level: 'ok', say: 'the owner does not want the winner. Everyone is back on the original' };
    }
    if (answer?.state === 'ok') return { level: 'soon', say: `the roll-out is approved: sl-tests economy rollout ${id}` };
  }
  const folder = eventsFolder(appDir, profile);
  const numbers = folder && existsSync(folder) && data.mode === 'live'
    ? testNumbers(readEvents(folder), { id: `t-${id}`, groups: data.plan.groups.map((g) => g.name), start: data.plan.start })
    : readNumbersFile(appDir, id);
  if (numbers?.through > today) throw new Error(`the numbers end on ${numbers.through}, which has not been yet`);
  const newest = numbers?.days.length > 0 ? numbers.through : null;
  const waited = diff(newest ?? addDays(data.plan.start, -1), today) - 1;
  const seen = numbers ? look(appDir, round, numbers) : null;
  const done = seen ? await actOnLook(appDir, profile, id, seen, { today, net }) : { level: 'ok', say: 'started; no numbers yet' };
  if (load(appDir, id).phase === 'done' || load(appDir, id).data.result) return done;
  if (waited > STALE_DAYS) return { level: 'late', say: `no numbers from this test for ${waited} days: harm could not be seen. Find out why, or end it` };
  if (seen?.late) return { level: 'soon', say: `${done.say}. At today's pace it is ${seen.due ? `due on ${seen.due}` : 'never done'}, so it will end on ${data.plan.lastDay} without a winner` };
  return done;
}

export async function dailyCheck(appDir, profile, { today, net } = {}) {
  const tests = [];
  for (const round of openTests(appDir)) {
    if (round.phase === 'asked' && askState(appDir, startAskId(round.id))?.state === 'no') finish(appDir, round.id, { why: 'the owner said no', on: today });
    if (round.phase === 'asked' || round.data.type === 'before-after') continue;
    let said;
    try {
      said = round.data.type === 'economy'
        ? (round.phase === 'sending' && !round.data.stopWanted ? { level: 'late', say: 'the start was not finished: run it again, or end it' } : await checkEconomy(appDir, profile, round, { today, net }))
        : await checkStore(appDir, profile, round, { today, net });
    } catch (err) {
      // one broken test must not keep the others from being looked at
      const wanted = load(appDir, round.id).data.stopWanted;
      said = { level: 'late', say: wanted ? `players are NOT back on the original yet (${wanted}): ${err.message}` : err.message };
    }
    tests.push({ id: round.id, title: round.data.title, ...said });
  }
  return { today, tests };
}
