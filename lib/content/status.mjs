// Where the content part stands: how long the posts that are out will last, and what waits for whom.
import { modeFor } from '../live-gate.mjs';
import { unfinished } from '../once.mjs';
import { latestRound } from '../rounds.mjs';
import { limitsAge } from './limits.mjs';
import { readLog } from './log.mjs';
import { asksOf } from './queue.mjs';
import { pulledLate } from './schedule.mjs';
import { channelsState } from './channels.mjs';
import { PART } from './store.mjs';

const LOW_DAYS = 3;
const DAY = 86400000;

export function contentStatus(appDir, profile, { now }) {
  const log = readLog(appDir);
  const channels = channelsState(appDir, profile).map((c) => {
    const ahead = log.filter((e) => e.channel === c.channel && e.at > now && !['ERROR', 'REMOVED'].includes(e.state)).map((e) => e.at).sort();
    const wanted = (profile.posting?.perWeek?.[c.channel] ?? 0) > 0;
    const daysLeft = ahead.length > 0 ? Number(((Date.parse(ahead.at(-1)) - Date.parse(now)) / DAY).toFixed(1)) : 0;
    return { ...c, postsAhead: ahead.length, daysLeft, next: ahead[0] ?? null, low: wanted && daysLeft < LOW_DAYS };
  });
  const low = channels.filter((c) => c.low).map((c) => c.channel);
  const round = latestRound(appDir, PART);
  const asks = round ? asksOf(appDir, round.id) : [];
  return {
    mode: modeFor(profile, 'schedule'), channels,
    warning: low.length > 0 ? `less than ${LOW_DAYS} days of posts are left on ${low.join(', ')}: make the next batch` : null,
    batch: round ? { id: round.id, phase: round.phase, waitingForOwner: asks.filter((a) => a.state === null).length, approved: asks.filter((a) => a.state === 'ok').length, toChange: asks.filter((a) => a.state === 'change').map((a) => ({ ask: a.ask.id, note: a.note })), pulled: asks.filter((a) => a.state === 'no').length } : null,
    pulledButStillScheduled: pulledLate(appDir, now).map((e) => `${e.batch}/${e.post} on ${e.channel}`),
    failedOnPlatform: log.filter((e) => e.state === 'ERROR').map((e) => `${e.batch}/${e.post} on ${e.channel}`),
    unfinished: unfinished(appDir).filter((u) => u.key.startsWith('content ')).map((u) => u.key),
    limits: limitsAge(now.slice(0, 10)),
  };
}
