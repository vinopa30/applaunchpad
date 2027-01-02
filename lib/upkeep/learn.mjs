// What upkeep taught: what lapsed and what nearly did, from the renewals the calendar noticed.
import { list, saveStart } from '../learnings.mjs';
import { readJsonl } from '../run-record.mjs';
import { countsOf, daysBetween, readCalendar, renewalsFile } from './calendar.mjs';

const NEAR = 7;

export function startLearnings(appDir, { today }) {
  const rows = readCalendar(appDir);
  if (rows.length === 0) throw new Error('there is no calendar yet: run sl-upkeep calendar first');
  return saveStart(appDir, 'upkeep', { date: today, numbers: countsOf(rows), note: 'The renewals calendar when it was first kept.' });
}

// Entries for sl-learnings add. Nothing is added here: the session words the conclusion and the change.
export function proposeLearnings(appDir) {
  const known = new Set(list(appDir, 'upkeep').map((e) => e.id));
  const { entries, skipped } = readJsonl(renewalsFile(appDir));
  const proposed = [];
  const unclear = [];
  for (const e of entries) {
    const id = `upkeep-${e.id}-${e.was}`;
    if (known.has(id)) continue;
    if (e.daysLeft < 0 && !e.seenLate) {
      unclear.push(`${e.title}: ended ${e.was}, now ${e.now}. Nobody looked in between, so whether it lapsed is not known.`);
    } else if (e.daysLeft <= NEAR) {
      const lapsed = e.daysLeft < 0;
      const daysLeftAfter = daysBetween(e.noticed, e.now);
      proposed.push({
        id, section: 'upkeep', date: e.noticed,
        seen: lapsed ? `${e.title} lapsed on ${e.was} and was seen renewed ${-e.daysLeft} days later.` : `${e.title} was seen renewed with ${e.daysLeft} days left.`,
        numbers: { before: { on: e.was, daysLeft: e.daysLeft }, after: { on: e.now, daysLeft: daysLeftAfter } },
        source: 'store/upkeep/renewals.jsonl',
        concluded: lapsed ? `It was not renewed in time. What that breaks: ${e.breaks}` : 'It was renewed later than it should have been.',
        sureness: 'pattern',
        changed: '',
      });
    }
  }
  const lateNow = readCalendar(appDir).filter((r) => r.level === 'late').map((r) => `${r.title}: ${r.value}`);
  return { proposed, unclear, lateNow, ...(skipped ? { skipped } : {}) };
}
