// Every path inside an app's store/ folder and inside a run folder comes from here.
import path from 'node:path';

const RUN_ID = /^\d{4}-\d{2}-\d{2}-[a-z]+$/;

export function isRunId(id) {
  return typeof id === 'string' && RUN_ID.test(id);
}

export function appPaths(appDir) {
  const root = path.resolve(appDir);
  const store = path.join(root, 'store');
  const library = path.join(store, 'library');
  return {
    root,
    store,
    profile: path.join(store, 'profile.json'),
    scenes: path.join(store, 'scenes.json'),
    listing: path.join(store, 'listing'),
    library,
    libraryManifest: path.join(library, 'library.json'),
    // which listing file fills which slot or preset; every stage that adds a file merges into it
    assets: path.join(store, 'listing', 'assets.json'),
    research: path.join(store, 'research'),
    learnings: path.join(store, 'learnings'),
    legal: path.join(store, 'legal'),
    runs: path.join(store, 'runs'),
  };
}

// The parts that keep their own folder under store/, beside the Store part's runs.
export const PART_FOLDERS = Object.freeze(['site', 'release', 'care', 'content', 'ads', 'upkeep', 'tests']);

export function partDir(appDir, part) {
  if (!PART_FOLDERS.includes(part)) throw new Error(`unknown part "${part}" (use one of ${PART_FOLDERS.join(', ')})`);
  return path.join(appPaths(appDir).store, part);
}

// What the owner is asked outside a Store run, and what was done once and must not be done again.
export function deskPaths(appDir) {
  const dir = path.join(appPaths(appDir).store, 'desk');
  return { dir, asks: path.join(dir, 'asks'), decisions: path.join(dir, 'decisions.json'), ledger: path.join(dir, 'ledger') };
}

export function runPaths(appDir, id) {
  if (!isRunId(id)) throw new Error(`not a run id: "${id}" (expected YYYY-MM-DD-a)`);
  const dir = path.join(appPaths(appDir).runs, id);
  const shootDir = path.join(dir, 'shoot');
  const forms = path.join(dir, 'forms');
  const browser = path.join(dir, 'browser');
  return {
    dir,
    run: path.join(dir, 'run.json'),
    notes: path.join(dir, 'notes.txt'),
    shotlist: path.join(dir, 'shotlist.json'),
    // the folder handed to the adapter: it writes stills/, frames/ and shoot.json in it
    shootDir,
    shoot: path.join(shootDir, 'shoot.json'),
    edit: path.join(dir, 'edit.json'),
    decisions: path.join(dir, 'decisions.json'),
    readinessReport: path.join(dir, 'readiness.md'),
    readiness: path.join(dir, 'readiness.json'),
    validation: path.join(dir, 'validation.json'),
    forms,
    answers: path.join(forms, 'answers.json'),
    browser,
    stops: path.join(browser, 'stops.jsonl'),
    // finished cuts, with cuts.json saying how each one measured
    cutsDir: path.join(dir, 'cuts'),
    cuts: path.join(dir, 'cuts', 'cuts.json'),
    contactDir: path.join(dir, 'contact'),
    iconDir: path.join(dir, 'icon'),
    price: path.join(dir, 'price.json'),
    pushDir: path.join(dir, 'push'),
    summary: path.join(dir, 'summary.md'),
  };
}
