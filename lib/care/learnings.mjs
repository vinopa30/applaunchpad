// Did answering or fixing move the stars? Before and after only: nothing here is a proof, and the
// proposals say so. The session files them with sl-learnings add.
import path from 'node:path';
import { list, saveStart } from '../learnings.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { addDays, keyForProfile, latest } from '../stats.mjs';
import { ranked } from './feedback.mjs';
import { carePaths, readLines } from './files.mjs';
import { STORES, STORE_NAMES } from './open.mjs';
import { needsReply } from './reviews.mjs';

const WINDOW = 28; // days on each side of a fix
const ENOUGH = 10; // reviews on each side
const average = (l) => (l.length === 0 ? null : Number((l.reduce((a, b) => a + b, 0) / l.length).toFixed(2)));
const rated = (rows) => rows.map((r) => r.rating).filter((v) => typeof v === 'number');

export function start({ dir, profile, today, root }) {
  const key = keyForProfile(profile, { root });
  const numbers = {};
  for (const [name, metric] of [['rating', 'rating.average'], ['crashRate', 'crash.rate']]) {
    const found = STORES.map((store) => [store, latest(key, metric, { dims: { store }, to: today, root })]).filter(([, n]) => n);
    if (found.length > 0) numbers[name] = Object.fromEntries(found.map(([store, n]) => [store, { value: n.value, date: n.date, source: n.source, ...(n.dims.version ? { version: n.dims.version } : {}) }]));
  }
  const reviews = readLines(carePaths(dir).reviews);
  if (reviews.length > 0) numbers.writtenReviews = { kept: reviews.length, averageStars: average(rated(reviews)), waitingForAnswer: reviews.filter(needsReply).length };
  if (Object.keys(numbers).length === 0) throw new Error('there are no numbers yet; read the reviews and crashes first, because the start is saved only once');
  return saveStart(dir, 'care', { date: today, numbers, note: 'Written reviews are not the store rating: most people who rate write nothing.' });
}

// A review as first written, so that an edit made long after does not count for the earlier time.
const first = (r) => ({ store: r.store, ...(r.history[0] ? { rating: r.history[0].rating, at: r.history[0].at } : { rating: r.rating, at: r.at }) });
const between = (rows, from, to) => rows.filter((r) => r.at && r.at.slice(0, 10) >= from && r.at.slice(0, 10) < to);

function ofReplies(dir, rows, today) {
  const sent = readLines(carePaths(dir).replies);
  if (sent.length === 0) return { note: 'No reply has been posted yet.' };
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const came = sent.map((s) => ({ before: s.rating, now: byKey.get(s.key), s }))
    .filter(({ now, s, before }) => now && now.version !== s.version && typeof before === 'number' && typeof now.rating === 'number' && now.rating !== before);
  if (came.length === 0) return { note: `${sent.length} replies posted; nobody has changed their stars after one yet.` };
  const before = average(came.map((c) => c.before));
  const after = average(came.map((c) => c.now.rating));
  return {
    entry: {
      id: `care-replies-${today.slice(0, 7)}`, section: 'care', date: today,
      seen: `${came.length} of ${sent.length} people we answered changed their stars afterwards, from ${before} to ${after} on average`,
      numbers: { answered: sent.length, changedStars: came.length, averageBefore: before, averageAfter: after },
      source: 'store/care/reviews.jsonl and replies.jsonl',
      concluded: `Stars ${after > before ? 'rose' : 'fell'} among those who came back. Weaker evidence: who comes back chooses themselves, and some would have without a reply.`,
      sureness: came.length >= ENOUGH ? 'before-after' : 'pattern', changed: 'Reviews are answered',
    },
  };
}

function ofFix(group, rows, today) {
  const { on, version } = group.fixed;
  const end = addDays(on, WINDOW);
  if (today < end) return { note: `"${group.title}": wait until ${end}, so that there are ${WINDOW} days after the fix.` };
  const sides = [between(rows, addDays(on, -WINDOW), on), between(rows, on, end)].map(rated);
  const [b, a] = sides;
  if (b.length < ENOUGH || a.length < ENOUGH) return { note: `"${group.title}": ${b.length} reviews before the fix and ${a.length} after; it takes at least ${ENOUGH} on each side to say anything.` };
  const diff = Number((average(a) - average(b)).toFixed(2));
  return {
    entry: {
      id: `care-fix-${group.id}`, section: 'care', date: today,
      seen: `Written reviews averaged ${average(b)} stars in the ${WINDOW} days before the fix of "${group.title}" and ${average(a)} in the ${WINDOW} days after`,
      numbers: { before: { average: average(b), reviews: b.length }, after: { average: average(a), reviews: a.length }, difference: diff },
      source: `store/care/reviews.jsonl (${STORES.map((s) => STORE_NAMES[s]).join(' and ')})`,
      concluded: `The stars in written reviews ${diff > 0 ? 'went up' : diff < 0 ? 'went down' : 'did not move'} after the fix. Weaker evidence: other changes in the same weeks may have done it.`,
      sureness: 'before-after', changed: `Fixed in version ${version} on ${on}`,
    },
  };
}

// {proposals: [{id, file, seen}], notes}: each file is ready for "sl-learnings add --from".
export function measure({ dir, today }) {
  const rows = readLines(carePaths(dir).reviews);
  const written = rows.map(first);
  const known = new Set(list(dir, 'care').map((e) => e.id));
  const fixed = ranked(dir, { today }).groups.filter((g) => g.fixed);
  const all = [ofReplies(dir, rows, today), ...fixed.map((g) => ofFix(g, written, today))];
  const proposals = all.map((r) => r.entry).filter((e) => e && !known.has(e.id)).map((entry) => {
    const file = path.join(carePaths(dir).learnings, `${entry.id}.json`);
    writeJsonAtomic(file, entry);
    return { id: entry.id, file, seen: entry.seen };
  });
  return { proposals, notes: all.map((r) => r.note).filter(Boolean) };
}
