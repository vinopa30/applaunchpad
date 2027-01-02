// What releases taught: a starting snapshot, and entries proposed from what was really measured.
import path from 'node:path';
import { saveStart } from '../learnings.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { STORE_NAMES } from './config.mjs';
import { crashOf } from './rollout.mjs';
import { dirOf, earlierRounds, relative } from './round.mjs';

const today = () => new Date().toLocaleDateString('en-CA');

export function startLearnings(appDir, profile, { date = today(), root } = {}) {
  const rounds = earlierRounds(appDir, null);
  const live = rounds.filter((r) => r.data.outcome === 'live');
  const numbers = { releasesLive: live.length, rejections: rounds.flatMap((r) => r.data.rejections ?? []).filter((r) => r.mode === 'live').length };
  for (const store of ['apple', 'play']) {
    const last = live.findLast((r) => r.data.stores.includes(store));
    const crash = last && crashOf(profile, store, { version: last.data.version, build: last.data.builds[store] }, { root });
    numbers[`crashRate.${store}`] = crash ? `${crash.percent}% (${crash.date})` : 'no data yet';
  }
  return saveStart(appDir, 'release', { date, numbers, note: 'Releases made with this tool only.' });
}

// Proposals for the session to read, correct and add. Nothing is proposed without a number behind it.
export function proposeLearnings(appDir, profile, round, { date = today(), root } = {}) {
  const { version, builds = {}, stores } = round.data;
  const rejections = (round.data.rejections ?? []).filter((r) => r.mode === 'live');
  const entries = rejections.filter((r) => r.reason).map((r) => ({
    section: 'release', date, seen: `${STORE_NAMES[r.store]} rejected version ${r.version} (${r.build})`,
    numbers: { rejectionsInThisRelease: rejections.filter((x) => x.store === r.store).length }, source: `${STORE_NAMES[r.store]}, the message the owner copied`,
    concluded: r.reason.replace(/\s+/g, ' ').slice(0, 300), sureness: 'pattern', changed: r.check ?? '',
  }));
  const last = earlierRounds(appDir, round).findLast((r) => r.data.outcome === 'live');
  for (const store of stores) {
    const now = crashOf(profile, store, { version, build: builds[store] }, { root });
    const before = last && crashOf(profile, store, { version: last.data.version, build: last.data.builds[store] }, { root });
    if (!now || !before) continue;
    const change = Number((now.percent - before.percent).toFixed(6));
    entries.push({
      section: 'release', date, seen: `Crash rate on ${STORE_NAMES[store]}: ${before.percent}% with ${last.data.version}, ${now.percent}% with ${version}`,
      numbers: { before: before.percent, beforeOn: before.date, after: now.percent, afterOn: now.date, change }, source: now.source,
      concluded: change === 0 ? 'No change.' : `The new version crashes ${change < 0 ? 'less' : 'more'}. Two versions on different days: who had them differs too.`,
      sureness: 'before-after', changed: `Released ${version}`,
    });
  }
  const file = path.join(dirOf(appDir, round), 'learnings.json');
  writeJsonAtomic(file, entries);
  return { proposals: entries, file: relative(appDir, file) };
}
