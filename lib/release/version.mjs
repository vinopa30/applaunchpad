// Writes the release's version and build numbers where the profile says they live. Shown first, written
// second, and never committed: that is the owner's.
import { readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonical, sha256 } from '../desk.mjs';
import { appPaths } from '../paths.mjs';
import { STORE_NAMES, fact, releaseConfig } from './config.mjs';
import { earlierRounds, reach } from './round.mjs';

// Where one value sits in a JSON text, so that only it changes and the file keeps its own layout.
function findInJson(text, key) {
  let at = 0;
  const space = () => { while (/\s/.test(text[at] ?? '')) at += 1; };
  const string = () => {
    const from = at;
    at += 1;
    while (at < text.length && text[at] !== '"') at += text[at] === '\\' ? 2 : 1;
    at += 1;
    return JSON.parse(text.slice(from, at));
  };
  const found = [];
  function value(trail) {
    space();
    const from = at;
    if (text[at] === '{' || text[at] === '[') {
      const list = text[at] === '[';
      const end = list ? ']' : '}';
      at += 1;
      for (let i = 0; ; i += 1) {
        space();
        if (text[at] === end) break;
        if (i > 0) { at += 1; space(); }
        let name = String(i);
        if (!list) { name = string(); space(); at += 1; }
        value([...trail, name]);
      }
      at += 1;
    } else if (text[at] === '"') string();
    else while (at < text.length && !/[\s,\]}]/.test(text[at])) at += 1;
    if (trail.join('.') === key) found.push([from, at]);
  }
  JSON.parse(text); // everything below relies on the text being whole
  value([]);
  return found;
}

// {text, from, to, value, kind}: the place in the file, which must be exactly one.
function locate(file, text, spot) {
  let places;
  if (spot.kind === 'json') {
    try {
      places = findInJson(text, spot.key);
    } catch {
      throw new Error(`${spot.file} is not valid JSON`);
    }
  } else {
    let pattern;
    try {
      pattern = new RegExp(spot.pattern, 'gmd');
    } catch {
      throw new Error(`the pattern for ${spot.file} is not a valid one`);
    }
    places = [...text.matchAll(pattern)].map((m) => {
      if (m.length !== 2 || m.indices[1] === undefined) throw new Error(`the pattern for ${spot.file} needs exactly one group, around the value`);
      return m.indices[1];
    });
  }
  const what = spot.kind === 'json' ? `"${spot.key}"` : 'its pattern';
  if (places.length !== 1) throw new Error(`${spot.file}: ${what} is there ${places.length} times, and it must be exactly once`);
  const [[from, to]] = places;
  const raw = text.slice(from, to);
  const value = spot.kind === 'json' ? JSON.parse(raw) : raw;
  if (!['string', 'number'].includes(typeof value)) throw new Error(`${spot.file}: ${what} holds neither text nor a number`);
  return { from, to, raw, value };
}

function fileInApp(appDir, name) {
  const { root } = appPaths(appDir);
  let real;
  try {
    real = realpathSync(path.resolve(root, name));
  } catch {
    throw new Error(`there is no ${name} in the app folder`);
  }
  const inside = path.relative(realpathSync(root), real);
  if (inside.startsWith('..') || path.isAbsolute(inside) || !statSync(real).isFile()) throw new Error(`${name} is not a file of the app`);
  return real;
}

const appliesTo = (spot, store) => spot.store === store || spot.store === 'both';
const BUILD = /^\d+(\.\d+){0,2}$/;
const parts = (build) => String(build).split('.').map(Number);
export function compareBuilds(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
const highest = (list) => list.reduce((top, b) => (top === null || compareBuilds(b, top) > 0 ? b : top), null);
const next = (build) => [...parts(build).slice(0, -1), parts(build).at(-1) + 1].join('.');

// What is in the files now, for the stores of this release.
function readSpots(appDir, config, stores) {
  const spots = config.versionFiles.filter((s) => stores.some((store) => appliesTo(s, store)));
  for (const store of stores) {
    for (const holds of ['version', 'build']) {
      if (!spots.some((s) => s.holds === holds && appliesTo(s, store))) {
        throw new Error(`the profile does not say where the ${holds === 'build' ? 'build number' : 'version'} for ${STORE_NAMES[store]} lives (release.versionFiles)`);
      }
    }
  }
  return spots.map((spot) => {
    const file = fileInApp(appDir, spot.file);
    const text = readFileSync(file, 'utf8');
    return { spot, file, text, ...locate(file, text, spot) };
  });
}

// The build number each store gets. Numbers only go up, past this app's files and past every earlier round.
function pickBuilds(appDir, round, read, asked) {
  const { stores } = round.data;
  const used = (store) => [
    ...read.filter((r) => r.spot.holds === 'build' && appliesTo(r.spot, store)).map((r) => {
      if (!BUILD.test(String(r.value))) throw new Error(`${r.spot.file}: "${r.value}" is not a build number`);
      return String(r.value);
    }),
    ...earlierRounds(appDir, round).map((r) => r.data.builds?.[store]).filter(Boolean),
  ];
  const shared = read.some((r) => r.spot.holds === 'build' && r.spot.store === 'both') && stores.length > 1;
  const top = Object.fromEntries(stores.map((s) => [s, highest(used(s))]));
  const both = highest(Object.values(top));
  return Object.fromEntries(stores.map((store) => {
    const from = shared ? both : top[store];
    const build = asked ?? next(from);
    if (!BUILD.test(build)) throw new Error(`"${build}" is not a build number`);
    if (compareBuilds(build, from) <= 0) throw new Error(`build numbers only go up: ${STORE_NAMES[store]} is at ${from}, so ${build} cannot be used`);
    if (store === 'play' && !(/^\d+$/.test(build) && Number(build) <= fact('play-version-code').max)) {
      throw new Error(`Google Play needs one whole number up to ${fact('play-version-code').max}, not ${build}`);
    }
    return [store, build];
  }));
}

const wantedFor = ({ spot }, { version, builds, stores }) => (spot.holds === 'version' ? version : builds[stores.find((s) => appliesTo(spot, s))]);

// Whether the files hold exactly what this round says.
export function versionsInPlace(appDir, profile, round) {
  if (!round.data.builds) return false;
  return readSpots(appDir, releaseConfig(profile), round.data.stores).every((r) => String(r.value) === wantedFor(r, round.data));
}

export const versionFileNames = (profile) => releaseConfig(profile).versionFiles.map((v) => path.posix.normalize(v.file));

// check: show only. Writing needs the same edits to have been shown.
export function setVersions(appDir, profile, round, { check = false, build } = {}) {
  const { stores, version } = round.data;
  const config = releaseConfig(profile);
  const read = readSpots(appDir, config, stores);
  if (round.data.builds && read.every((r) => String(r.value) === wantedFor(r, round.data))) {
    if (build !== undefined && stores.some((s) => round.data.builds[s] !== build)) {
      throw new Error('this release already has its build numbers; a new build number needs a new release round');
    }
    return { state: 'in place', version, builds: round.data.builds, edits: [] };
  }
  // numbers once given to this round stay its numbers, so an undone edit does not use up another one
  const builds = round.data.builds ?? pickBuilds(appDir, round, read, build);
  const edits = read.map((r) => {
    const want = wantedFor(r, { stores, version, builds });
    const now = typeof r.value === 'number' ? want : r.spot.kind === 'json' ? JSON.stringify(want) : want;
    if (typeof r.value === 'number' && !/^\d+(\.\d+)?$/.test(want)) throw new Error(`${r.spot.file}: "${want}" cannot be written as a number`);
    const line = r.text.slice(0, r.from).split('\n').length;
    const start = r.text.lastIndexOf('\n', r.from - 1) + 1;
    const end = r.text.indexOf('\n', r.to) === -1 ? r.text.length : r.text.indexOf('\n', r.to);
    return {
      ...r, now, show: {
        file: r.spot.file, line, before: r.text.slice(start, end).trimEnd(), after: `${r.text.slice(start, r.from)}${now}${r.text.slice(r.to, end)}`.trimEnd(),
      },
    };
  });
  const shown = edits.map((e) => e.show);
  const print = sha256(canonical({ shown, builds, files: edits.map((e) => sha256(e.text)) }));
  if (check) {
    reach(appDir, round, 'version', { versionShown: print });
    return { state: 'shown, nothing written', version, builds, edits: shown };
  }
  if (round.data.versionShown !== print) throw new Error('show these edits first with --check; what is written must be what was shown');

  const byFile = Map.groupBy(edits, (e) => e.file);
  for (const list of byFile.values()) {
    let { text } = list[0];
    // from the end, so that the places before stay where they are
    for (const e of list.toSorted((a, b) => b.from - a.from)) text = text.slice(0, e.from) + e.now + text.slice(e.to);
    const temp = `${list[0].file}.sl-release.tmp`;
    writeFileSync(temp, text, { mode: statSync(list[0].file).mode });
    renameSync(temp, list[0].file);
  }
  reach(appDir, round, 'version', { builds, versionShown: null, artifacts: {}, check: null });
  return { state: 'written, not committed', version, builds, edits: shown };
}
