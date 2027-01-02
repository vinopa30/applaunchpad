// The daily run: finds the apps, then asks each source that is switched on. One that fails is noted and
// the others go on. Needs no session.
import { readFileSync } from 'node:fs';
import { withKey } from '../keys.mjs';
import * as appleads from './collect-appleads.mjs';
import * as appstore from './collect-appstore.mjs';
import * as meta from './collect-meta.mjs';
import * as play from './collect-play.mjs';
import { addFound, addProfiles, followMoves, openApps } from './apps.mjs';
import { SOURCES, isOn, loadConfig } from './config.mjs';
import { makeReader } from './reader.mjs';
import { locked, logRun, readState, saveState } from './state.mjs';

const COLLECTORS = { appstore, play, appleads, meta };
const FINDERS = {
  appstore: ['apple', (ctx, key) => appstore.appsOnAppStore(appstore.openAppStore(ctx, key))],
  play: ['play', (ctx, key) => play.appsOnPlay(ctx, play.openPlay(ctx, key))],
};

const addDate = (list, date) => { if (!list.includes(date)) list.push(date); };

// recorded: answers from a file instead of the network; then no key is read either.
async function run(root, { today, now, since, recorded, registry, only, work, securityBin, fetchImpl }) {
  const config = loadConfig(root);
  if (only !== undefined && !isOn(config, only)) throw new Error(`${only} is not switched on in stats/config.json`);
  const state = readState(root);
  const apps = openApps(root);
  const moved = followMoves(root, apps.apps, state);
  const asOf = now.toISOString();
  const result = { at: asOf, steps: [], problems: addProfiles(apps.apps, { registry }), moved, merges: [] };

  for (const name of SOURCES.filter((s) => isOn(config, s) && (only === undefined || s === only))) {
    const ctx = {
      config: config.sources[name], root, today, since, asOf, state, apps,
      open: (hosts, headers) => makeReader({ hosts, headers, recorded, fetchImpl }),
      async step(id, label, fn) {
        const stepId = `${name}/${id}`;
        const known = { covered: [], ...state.steps[stepId], source: name, label };
        known.firstTry ??= asOf;
        known.lastTry = asOf;
        const notes = [];
        let error = null;
        // what a step may say about itself while it runs
        const step = {
          covered: known.covered,
          get gone() { return known.gone; },
          cover: (...dates) => dates.forEach((d) => addDate(known.covered, d)),
          leave: (date) => addDate(known.gone ??= [], date),
          note: (text) => { if (!notes.includes(text) && notes.length < 20) notes.push(text); },
        };
        try {
          await fn(step);
          known.lastOk = asOf;
        } catch (err) {
          error = err.status === 401 || err.status === 403 ? `${err.message}: the key has no right to read this` : err.message;
        }
        known.covered.sort();
        state.steps[stepId] = { ...known, error, notes };
        apps.save();
        saveState(root, state);
        result.steps.push({ step: stepId, ok: error === null, ...(error ? { error } : {}), ...(notes.length ? { notes } : {}), newest: known.covered.at(-1) ?? null });
      },
    };
    const withOwnKey = (fn) => (recorded ? fn(null) : withKey(ctx.config.key, (file) => fn(readFileSync(file, 'utf8')), securityBin ? { securityBin } : {}));
    try {
      await withOwnKey(async (key) => {
        if (FINDERS[name]) {
          const [store, find] = FINDERS[name];
          await ctx.step('apps', 'List of apps', async () => { result.merges.push(...addFound(apps.apps, store, await find(ctx, key))); });
        }
        if (work === 'collect') await COLLECTORS[name].collect(ctx, key);
      });
    } catch (err) {
      // the key itself could not be read: nothing of this source ran
      await ctx.step('key', 'Key', () => { throw err; });
    }
    if (state.steps[`${name}/key`]?.lastTry !== asOf) delete state.steps[`${name}/key`];
  }
  apps.save();
  followMoves(root, apps.apps, state);
  saveState(root, state);
  return { ...result, apps: apps.apps };
}

const localDay = (now) => [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');

function start(root, work, { now = new Date(), today = localDay(now), ...more } = {}) {
  return locked(root, async () => {
    const result = await run(root, { now, today, work, ...more });
    logRun(root, { at: result.at, work, ok: result.steps.every((s) => s.ok), steps: result.steps, problems: result.problems });
    return result;
  });
}

export const collect = (root, options) => start(root, 'collect', options);
export const findApps = (root, options) => start(root, 'apps', options);
