// The remote settings file a game reads at its start: values the owner signed off, and the tests going on.
// Values are text, so that one file serves both kits; the value built into the game says what each must be.
//   {schema: 1, version, off, values: [{key, value}], tests: [{id, goal, from, windowDays, groups: [{name, share, set: [{key, value}]}]}]}
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { canonical } from '../desk.mjs';
import { assertLive } from '../live-gate.mjs';
import { NothingHappened } from '../once.mjs';
import { partDir } from '../paths.mjs';
import { makeRemote } from '../remote.mjs';
import { writeJsonAtomic } from '../run-record.mjs';

export const KINDS = Object.freeze(['contents', 'cost', 'reward', 'pacing', 'price']);
const KEY = /^[a-z][a-zA-Z0-9]*([._][a-zA-Z0-9]+)*$/;

// What the stores say about showing different players different real prices for one item (read 2027-01-01).
export const PRICE_RULE = [
  'different real prices for the same item to different players are refused here',
  'Google Play has its own price experiments for one-time products (Play Console, "Price experiments": up to two prices beside the original, up to six months): use those, by hand. https://support.google.com/googleplay/android-developer/answer/13343030',
  'Apple: no page was found that allows or forbids it. App Store Connect sets one price per country, and the review guidelines name "irrationally high prices" (3) and raising prices "in a tricky manner" (5.6) as grounds for removal. https://developer.apple.com/app-store/review/guidelines/',
  'instead: change the price for everyone and compare before and after, or test what the pack contains',
].join('. ');

const file = (appDir) => path.join(partDir(appDir, 'tests'), 'settings.json');

export function readSettings(appDir) {
  try {
    return JSON.parse(readFileSync(file(appDir), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return { schema: 1, version: 0, off: false, values: [], tests: [] };
    throw new Error(`cannot read ${file(appDir)}: ${err.message}`);
  }
}

// changes: [{key, kind, from, to: {<variant>: value}}]. The problems, [] when fine.
export function checkChanges(profile, changes, variants) {
  const out = [];
  const products = new Set(profile.price.products.map((p) => p.id).filter(Boolean));
  const amounts = new Set(profile.price.products.map((p) => p.amount));
  if (!Array.isArray(changes) || changes.length === 0) return ['say what changes'];
  for (const c of changes) {
    const say = (text) => out.push(`"${c.key}": ${text}`);
    if (!KEY.test(c.key ?? '')) say('a key is letters, digits, dots and _, such as pack.starter.coins');
    if (!KINDS.includes(c.kind)) say(`kind must be one of ${KINDS.join(', ')}`);
    const values = [c.from, ...variants.map((v) => c.to?.[v])];
    // a product id is how a store price is picked, so changing it is changing the price
    // and a "price" such as 2.99 is money, whatever kind it was called
    const isMoney = /price/i.test(c.key) && values.some((v) => typeof v === 'number' && (!Number.isInteger(v) || amounts.has(v)));
    if (c.kind === 'price' || isMoney || /sku|product_?id/i.test(c.key) || values.some((v) => products.has(v))) say(PRICE_RULE);
    if (!values.every((v) => ['number', 'boolean', 'string'].includes(typeof v) && typeof v === typeof c.from && v !== '' && (typeof v !== 'number' || Number.isFinite(v)))) say('"from" and the value of every variant are needed, all of one sort');
  }
  for (const v of variants) if (changes.every((c) => c.to?.[v] === c.from)) out.push(`"${v}" is the same as the original`);
  if (new Set(changes.map((c) => c.key)).size !== changes.length) out.push('a key is there twice');
  return out;
}

const text = (v) => String(v);
const next = (s, change) => ({ ...s, ...change, version: s.version + 1 });

export const withTest = (settings, test) => next(settings, { tests: [...settings.tests.filter((t) => t.id !== test.id), test] });
export const withoutTest = (settings, id) => next(settings, { tests: settings.tests.filter((t) => t.id !== id) });
export const withValues = (settings, set) => next(settings, { values: [...settings.values.filter((v) => !set.some((s) => s.key === v.key)), ...set] });
export const switched = (settings, off) => next(settings, { off });
export const pairs = (changes, variant) => changes.map((c) => ({ key: c.key, value: text(c.to[variant]) }));
export const keepSettings = (appDir, settings) => writeJsonAtomic(file(appDir), settings);

// {command, url} from the profile, checked.
function publisher(profile) {
  const p = profile.tests?.publish;
  if (typeof p?.command !== 'string' || p.command.trim() === '' || !/^https:\/\/[^\s/?#]+\/\S*$/.test(p.url ?? '')) {
    throw new NothingHappened('how the settings file goes online is not decided: the profile needs tests.publish: {command, url}, where the command puts the file $SL_SETTINGS_FILE at that https address');
  }
  return p;
}
export const checkPublisher = (profile) => void publisher(profile);

/**
 * Puts a settings file in front of the players, and reads it back from the address the game uses.
 * The app's own command does the publishing, as with its builds: any host works. Publishing the same file
 * twice changes nothing, which is why a way back may always be tried again.
 * run and remote can be replaced by tests. Returns {published, command?}.
 */
export async function publish(appDir, profile, settings, { live, settingsFile, wouldSend, run = spawnSync, remote, wait = 5000, tries = 6 }) {
  writeJsonAtomic(settingsFile, settings);
  if (!live) {
    const p = profile.tests?.publish;
    writeJsonAtomic(wouldSend, { rehearsal: true, command: p?.command ?? 'not decided: tests.publish in the profile', url: p?.url ?? null, settings });
    return { published: false, rehearsal: true, wouldSend };
  }
  const { command, url } = publisher(profile);
  assertLive(profile, 'tests');
  const done = run('/bin/sh', ['-c', command], { cwd: appDir, encoding: 'utf8', timeout: 300000, env: { ...process.env, SL_SETTINGS_FILE: settingsFile } });
  // the command may have failed after the file went out, so what counts is what the address answers
  const net = remote ?? makeRemote({ mode: 'real', hosts: [new URL(url).hostname] });
  for (let i = 0; i < tries; i += 1) {
    if (i > 0) await new Promise((resolve) => { setTimeout(resolve, wait); });
    try {
      const { body } = await net.get(`${url}${url.includes('?') ? '&' : '?'}v=${settings.version}`);
      if (canonical(body) === canonical(settings)) return { published: true, url };
    } catch { /* not there yet */ }
  }
  throw new Error(`the settings file was sent, but ${new URL(url).origin}${new URL(url).pathname} does not answer with it${done.status === 0 ? '' : ` (the publish command ended with ${done.status ?? done.signal ?? done.error?.code})`}. Look at it by hand`);
}
