// What the collected numbers can teach about the store page: the starting snapshot, and a proposed entry
// that compares the time before a change with the time after it. The session judges it and writes it.
import { saveStart } from '../learnings.mjs';
import { addDays, readNumbers } from '../stats.mjs';

const FEWEST_BUYERS = 30; // with fewer, a difference is as likely chance as not

// Per store, the days between two dates: views, buyers and the share, or null without both.
function pageNumbers(root, key, from, to) {
  const list = readNumbers(key, { root, from, to });
  const out = {};
  for (const store of ['apple', 'play']) {
    const of = (metric) => list.filter((n) => n.metric === metric && n.dims.store === store);
    const views = of('page.views');
    const buyers = of('page.buyers');
    if (views.length === 0 || buyers.length === 0) continue;
    const sum = (l) => l.reduce((n, x) => n + x.value, 0);
    out[store] = { views: sum(views), buyers: sum(buyers), share: sum(views) > 0 ? `${((sum(buyers) / sum(views)) * 100).toFixed(1)}%` : null, days: new Set(views.map((n) => n.date)).size, source: views[0].source };
  }
  return Object.keys(out).length === 0 ? null : out;
}

export function startSnapshot(root, app, { today }) {
  if (!app.dir) throw new Error(`${app.name} has no app folder here, so there is no place for its learnings`);
  const numbers = pageNumbers(root, app.key, addDays(today, -30), today);
  if (!numbers) throw new Error(`no page views collected for ${app.name} yet`);
  return saveStart(app.dir, 'store', { date: today, numbers, note: `30 days of page views, collected by the dashboard` });
}

// The day of the change itself belongs to neither side.
export function compare(root, app, { changed, length = 14, today }) {
  const before = pageNumbers(root, app.key, addDays(changed, -length), addDays(changed, -1));
  const after = pageNumbers(root, app.key, addDays(changed, 1), addDays(changed, length));
  if (!before || !after) throw new Error(`no page views on ${before ? 'the days after' : 'the days before'} ${changed} for ${app.name}`);
  const few = Object.keys(after).filter((s) => !before[s] || Math.min(before[s].buyers, after[s].buyers) < FEWEST_BUYERS);
  return {
    complete: addDays(changed, length) < today, tooFew: few,
    proposed: { section: 'store', date: today, seen: '', numbers: { before, after }, source: Object.values(after).map((s) => s.source).join(', '), concluded: '', sureness: few.length === Object.keys(after).length ? 'pattern' : 'before-after', changed: '' },
  };
}
