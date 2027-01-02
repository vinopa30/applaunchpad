// A round: one piece of work in a part (an ads round, a batch of posts, one release), with its own folder
// store/<part>/rounds/<YYYY-MM-DD-a>/ and a round.json that says how far it got, so it can be resumed.
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { isRunId, partDir } from './paths.mjs';
import { writeJsonAtomic } from './run-record.mjs';

const localDate = () => new Date().toLocaleDateString('en-CA');
const roundsDir = (appDir, part) => path.join(partDir(appDir, part), 'rounds');
const fileOf = (appDir, part, id) => path.join(roundDir(appDir, part, id), 'round.json');

export function roundDir(appDir, part, id) {
  if (!isRunId(id)) throw new Error(`not a round id: "${id}" (expected YYYY-MM-DD-a)`);
  return path.join(roundsDir(appDir, part), id);
}

export function listRounds(appDir, part) {
  try {
    return readdirSync(roundsDir(appDir, part)).filter(isRunId)
      .sort((a, b) => (a.slice(0, 10) < b.slice(0, 10) ? -1 : a.slice(0, 10) > b.slice(0, 10) ? 1 : a.length - b.length || (a < b ? -1 : 1)));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

// phases: the names this round moves through, the last one meaning finished.
export function createRound(appDir, part, { phases, data = {}, today = localDate() }) {
  if (!Array.isArray(phases) || phases.length < 2) throw new Error('a round needs its phases');
  mkdirSync(roundsDir(appDir, part), { recursive: true });
  let id;
  for (let n = 0; ; n += 1) {
    if (n >= 26) throw new Error(`there are already 26 ${part} rounds for ${today}`);
    id = `${today}-${String.fromCharCode(97 + n)}`;
    try {
      mkdirSync(roundDir(appDir, part, id)); // fails if it is taken
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  const round = { id, part, phases, phase: phases[0], data, history: [{ phase: phases[0], at: new Date().toISOString() }] };
  writeJsonAtomic(fileOf(appDir, part, id), round);
  return round;
}

export function loadRound(appDir, part, id) {
  try {
    return JSON.parse(readFileSync(fileOf(appDir, part, id), 'utf8'));
  } catch (err) {
    throw new Error(err.code === 'ENOENT' ? `no ${part} round ${id}` : `cannot read ${part} round ${id}: ${err.message}`);
  }
}

// Moves the round and merges data into it.
export function setRound(appDir, part, id, { phase, data } = {}) {
  const round = loadRound(appDir, part, id);
  if (phase !== undefined) {
    if (!round.phases.includes(phase)) throw new Error(`unknown phase "${phase}" (use one of ${round.phases.join(', ')})`);
    round.phase = phase;
    round.history.push({ phase, at: new Date().toISOString() });
  }
  if (data) Object.assign(round.data, data);
  writeJsonAtomic(fileOf(appDir, part, id), round);
  return round;
}

// The newest round that is not finished, or null.
export function latestRound(appDir, part) {
  return listRounds(appDir, part).reverse().map((id) => loadRound(appDir, part, id))
    .find((r) => r.phase !== r.phases.at(-1)) ?? null;
}
