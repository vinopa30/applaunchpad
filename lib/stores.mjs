// The one place that asks a store, or the network, anything. Phase 1 has one implementation: it answers
// from recorded responses, and only for a sample app. The real one needs keys and is built when an app is
// picked. Nothing here opens a connection.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { appPaths } from './paths.mjs';

const DEFAULTS = new URL('../test/fixtures/stores/defaults.json', import.meta.url);

function readJson(file, missing) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' && missing !== undefined) return missing;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`not valid JSON: ${file}`);
  }
}

const linksOf = (profile) => Object.values(profile.links ?? {}).filter((url) => typeof url === 'string' && url !== '');

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

// record: the app exists in the store. paid: the Play app was created as paid. signIn: the key in the
// Keychain signs in. null means "not known". links: 'ok', 'dead' or 'unknown' for each profile link.
export function storeState(appDir, profile) {
  // strictly true: an app that is not clearly a sample gets no recorded answers
  const checked = profile.sample === true;
  const recorded = checked
    ? { ...readJson(DEFAULTS), ...readJson(path.join(appPaths(appDir).store, 'fixture-state.json'), {}) }
    : {};
  const known = (key) => recorded[key] ?? null;
  const links = Object.fromEntries(linksOf(profile).map((url) => [
    url, recorded.links?.[url] ?? recorded.hosts?.[hostOf(url)] ?? 'unknown',
  ]));
  return {
    checked,
    apple: { record: known('appleRecord'), signIn: known('appleSignIn') },
    play: { record: known('playRecord'), paid: known('playPaid'), signIn: known('playSignIn') },
    links,
  };
}
