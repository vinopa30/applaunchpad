// The ads round on disk: which step it is at and where its files are.
import path from 'node:path';
import { createRound, latestRound, listRounds, loadRound, roundDir, setRound } from '../rounds.mjs';
import { appPaths } from '../paths.mjs';
import { localDate } from './facts.mjs';

export const PHASES = Object.freeze(['research', 'pick', 'kit', 'review', 'handoff', 'done']);

export function startRound(appDir, { today = localDate() } = {}) {
  const open = latestRound(appDir, 'ads');
  if (open) return { round: open, resumed: true };
  return { round: createRound(appDir, 'ads', { phases: [...PHASES], today }), resumed: false };
}

export function openRound(appDir) {
  const round = latestRound(appDir, 'ads');
  if (!round) throw new Error('there is no open ads round (start one with sl-ads start)');
  return round;
}

// The round the results belong to: the newest one whose campaigns were switched on.
export function runningRound(appDir) {
  const found = listRounds(appDir, 'ads').reverse().map((id) => loadRound(appDir, 'ads', id)).find((r) => r.data.startedOn);
  if (!found) throw new Error('no ads round has been switched on (record it with sl-ads started --on <date>)');
  return found;
}

// A step may be done again, which takes the round back; it never skips one.
export function needPhase(round, phase) {
  if (PHASES.indexOf(round.phase) < PHASES.indexOf(phase)) {
    throw new Error(`the round is at "${round.phase}"; "${phase}" comes later`);
  }
}

export const move = (appDir, round, phase, data) => setRound(appDir, 'ads', round.id, { phase, data });

export function files(appDir, id) {
  const dir = roundDir(appDir, 'ads', id);
  const at = (...parts) => path.join(dir, ...parts);
  return {
    dir,
    work: at('research-work.json'),
    found: at('research.json'),
    research: at('research.md'),
    outreach: at('outreach.md'),
    kit: at('kit.json'),
    built: at('ads.json'),
    shots: at('missing-footage.json'),
    media: at('media'),
    sheets: at('sheets'),
    adults: at('adults.json'),
    handoff: at('handoff'),
    results: at('results.json'),
    resultsText: at('results.md'),
    learning: at('learning.json'),
  };
}

export const inStore = (appDir, file) => path.relative(appPaths(appDir).store, file).split(path.sep).join('/');
