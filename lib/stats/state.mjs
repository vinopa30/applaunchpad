// What the daily run remembers: per step which days were read and when it last worked, the run log, and
// the lock against two runs at once.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import path from 'node:path';
import { appendJsonl, writeJsonAtomic } from '../run-record.mjs';
import { addDays } from '../stats.mjs';

const STALE_DAYS = 3; // silent this long shows on the page
const STORE_LAG = 3; // stores report one to three days late

const files = (root) => ({ state: path.join(root, 'state.json'), log: path.join(root, 'runs.jsonl'), lock: path.join(root, 'collect.lock') });

// steps: {"appstore/sales": {source, label, firstTry, lastTry, lastOk, error, notes, covered: [days], gone: [days]}}
export function readState(root) {
  try {
    return { steps: {}, ...JSON.parse(readFileSync(files(root).state, 'utf8')) };
  } catch (err) {
    if (err.code === 'ENOENT') return { steps: {} };
    throw new Error(`cannot read ${files(root).state}: ${err.message}`);
  }
}

export const saveState = (root, state) => writeJsonAtomic(files(root).state, state);
export const logRun = (root, entry) => appendJsonl(files(root).log, entry);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
};

const LONGEST_RUN = 6 * 3_600_000;

// Runs fn while holding the lock. A lock whose process is gone (a power cut) is taken over, and so is one
// older than any run: its process number may belong to something else by now.
export async function locked(root, fn) {
  mkdirSync(root, { recursive: true });
  const file = files(root).lock;
  for (let tries = 0; ; tries += 1) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let held = false;
      try {
        const pid = Number(readFileSync(file, 'utf8'));
        held = pid > 0 && alive(pid) && Date.now() - statSync(file).mtimeMs < LONGEST_RUN;
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      if (tries > 0 || held) throw new Error('another run is collecting now; wait until it ends');
      rmSync(file, { force: true });
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(file, { force: true });
  }
}

export function days(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

// The days a step still has to read: every one it never read, as far back as the source keeps them, and
// the newest `again` days once more, because stores correct themselves.
export function wantedDays(step, { today, since, back, again }) {
  const oldest = addDays(today, -back);
  const from = since !== undefined && since > oldest ? since : oldest;
  const done = new Set([...(step.covered ?? []), ...(step.gone ?? [])]);
  return days(from, addDays(today, -1)).filter((d) => since !== undefined || d >= addDays(today, -again) || !done.has(d));
}

// 'ok', 'stale' (silent for three days) or 'waiting' (new, nothing read yet), with the reason.
export function health(step, today) {
  const since = (at) => (Date.parse(today) - Date.parse(at.slice(0, 10))) / 86_400_000;
  const newest = step.covered?.at(-1);
  if (!step.lastOk) return since(step.firstTry) >= STALE_DAYS ? { state: 'stale', why: 'has never worked' } : { state: 'waiting', why: 'has not worked yet' };
  if (since(step.lastOk) >= STALE_DAYS) return { state: 'stale', why: `has not worked since ${step.lastOk.slice(0, 10)}` };
  if (newest && since(newest) >= STALE_DAYS + STORE_LAG) return { state: 'stale', why: `has given nothing newer than ${newest}` };
  return { state: 'ok', why: '' };
}
