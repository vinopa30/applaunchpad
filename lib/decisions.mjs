// What the owner decided on the review page, and what follows from it: the stages to redo, the only
// go-ahead that push and the browser work accept, and the style rules learned from "change" notes.
import { readFileSync } from 'node:fs';
import { runPaths } from './paths.mjs';
import { loadProfile, saveProfile } from './profile.mjs';
import { PHASES, STORES, loadRun, setPhase, writeJsonAtomic } from './run-record.mjs';
import { assertValid } from './schema.mjs';
import { reviewState } from '../review/server.mjs';

// The form answers are drafted by the "ready" stage, so that is where they are redone.
const STAGE_OF = [
  [/^icon$/, 'icon'],
  [/^shots\//, 'shots'],
  [/^video\//, 'video'],
  [/^copy\//, 'copy'],
  [/^form\//, 'ready'],
  [/^price$/, 'price'],
];
const REDOABLE = ['ready', 'plan', 'shoot', 'shots', 'icon', 'video', 'copy', 'price'];
// A new plan or shoot remakes the pictures and cuts, so an "ok" on the old ones says nothing.
const REMAKES = { plan: ['shots', 'video'], shoot: ['shots', 'video'] };

export function stageFor(itemId) {
  const found = STAGE_OF.find(([pattern]) => pattern.test(itemId));
  if (!found) throw new Error(`unknown item "${itemId}"`);
  return found[1];
}

// null before the first mark. A run that is not there is an error, not an empty list.
function readDecisions(appDir, runId) {
  loadRun(appDir, runId);
  const file = runPaths(appDir, runId).decisions;
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
  assertValid('decisions', value);
  if (value.run !== runId) throw new Error(`${file} belongs to run ${value.run}, not ${runId}`);
  return value;
}

const marked = (decisions) => Object.entries(decisions?.items ?? {})
  .filter(([, entry]) => entry.state === 'change')
  .map(([itemId, entry]) => ({ itemId, note: entry.note ?? '', at: entry.at }));

// [{stage, items: [{itemId, note, at}]}], in the order the stages run.
export function changes(appDir, runId) {
  const byStage = Map.groupBy(marked(readDecisions(appDir, runId)), (item) => stageFor(item.itemId));
  return PHASES.filter((stage) => byStage.has(stage)).map((stage) => ({ stage, items: byStage.get(stage) }));
}

// The only thing push and the browser work accept. The review page's own rule decides whether the
// approval still covers everything shown; the "approvedAt" in the file is not enough on its own.
export function approved(appDir, runId) {
  const decisions = readDecisions(appDir, runId);
  const view = reviewState(appDir, runId);
  const items = view.sections.flatMap((s) => s.groups.flatMap((g) => g.items));
  const held = items.filter((i) => i.state === 'blocked');
  const skipped = [];
  for (const store of STORES) {
    const here = held.filter((i) => i.store === store);
    if (here.length === 0) continue;
    const why = here.find((i) => i.blockedBy)?.blockedBy
      ?? `marked blocked: ${here.map((i) => i.id).join(', ')}`;
    skipped.push({ store, why });
  }

  const toChange = marked(decisions).length;
  const stale = items.filter((i) => i.changed).map((i) => i.id);
  let reason = null;
  if (stale.length > 0) reason = `changed since it was marked: ${stale.join(', ')}`;
  else if (toChange > 0) reason = `${toChange} item(s) are marked change`;
  else if (view.open.length > 0) reason = `${view.open.length} item(s) are still open`;
  else if (!view.approvedAt) reason = 'the owner has not approved on the review page';

  const ok = reason === null;
  const { stores } = loadRun(appDir, runId).answers;
  return {
    ok,
    reason,
    approvedAt: ok ? view.approvedAt : null,
    stores: ok ? STORES.filter((s) => stores.includes(s) && !skipped.some((x) => x.store === s)) : [],
    skipped,
    // the price and the icon belong to no one store, so a blocked one is named here
    blockedItems: held.map((i) => i.id),
    // what each ok mark saw, for a check just before sending; a mark without one cannot be checked
    seen: Object.fromEntries(ok ? items.filter((i) => i.state === 'ok' && decisions.items[i.id]?.seen)
      .map((i) => [i.id, decisions.items[i.id].seen]) : []),
  };
}

function checkRedoable(stage) {
  if (!REDOABLE.includes(stage)) throw new Error(`cannot redo "${stage}" (use one of ${REDOABLE.join(', ')})`);
}

const stagesRemade = (stage) => [stage, ...(REMAKES[stage] ?? [])];

// Back to unmarked for everything the redone stage remakes. Returns the ids cleared.
export function clearAfterRedo(appDir, runId, stage) {
  checkRedoable(stage);
  const decisions = readDecisions(appDir, runId);
  if (decisions === null) return [];
  const stages = stagesRemade(stage);
  const cleared = Object.keys(decisions.items).filter((id) => stages.includes(stageFor(id)));
  for (const id of cleared) delete decisions.items[id];
  if (stage === 'icon') delete decisions.iconChoice;
  decisions.approvedAt = null;
  writeJsonAtomic(runPaths(appDir, runId).decisions, assertValid('decisions', decisions));
  return cleared;
}

// Points the run back at the stage. It renders nothing: the session reruns the stage's script.
export function redo(appDir, runId, stage) {
  checkRedoable(stage);
  const stages = stagesRemade(stage);
  const notes = marked(readDecisions(appDir, runId)).filter((n) => stages.includes(stageFor(n.itemId)));
  // the notes leave decisions.json now, so they are kept in the profile first
  harvestStyleRules(appDir, runId);
  const cleared = clearAfterRedo(appDir, runId, stage);
  setPhase(appDir, runId, stage);
  return { stage, cleared, notes };
}

const isRule = (entry) => entry !== null && typeof entry === 'object';

function localDate(now = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

// Every "change" note of the run becomes a candidate rule, one per run and item. A different note on
// the same item joins the first and asks for the wording again. Returns the entries added or updated.
export function harvestStyleRules(appDir, runId, { today = localDate() } = {}) {
  const notes = marked(readDecisions(appDir, runId)).filter((n) => n.note.trim() !== '');
  if (notes.length === 0) return [];
  const profile = loadProfile(appDir);
  const rules = profile.styleRules;
  let last = Math.max(0, ...rules.map((r) => Number(/^r(\d+)$/.exec(r?.id)?.[1] ?? 0)));
  const touched = [];
  for (const { itemId, note } of notes) {
    const text = note.trim();
    const known = rules.find((r) => isRule(r) && r.run === runId && r.item === itemId);
    if (!known) {
      const entry = {
        id: `r${++last}`, note: text, item: itemId, stage: stageFor(itemId), run: runId, date: today,
        rule: null, state: 'candidate',
      };
      rules.push(entry);
      touched.push(entry);
    } else if (!known.note.split(' / ').includes(text)) {
      Object.assign(known, { note: `${known.note} / ${text}`, state: 'candidate' });
      touched.push(known);
    }
  }
  if (touched.length > 0) saveProfile(appDir, profile);
  return touched;
}

export function wordRule(appDir, id, rule) {
  const text = typeof rule === 'string' ? rule.trim() : '';
  if (text === '') throw new Error('the worded rule is empty');
  const profile = loadProfile(appDir);
  const entry = profile.styleRules.find((r) => isRule(r) && r.id === id);
  if (!entry) throw new Error(`no style rule "${id}"`);
  Object.assign(entry, { rule: text, state: 'rule' });
  saveProfile(appDir, profile);
  return entry;
}

// [{id, text, candidate}] for a stage's writing. A candidate is still the owner's raw note.
export function styleRulesFor(appDir, stage) {
  const out = [];
  for (const entry of loadProfile(appDir).styleRules) {
    // a plain string, or a rule that names no stage, applies to every stage
    if (typeof entry === 'string') out.push({ id: null, text: entry, candidate: false });
    else if (isRule(entry) && (entry.stage === undefined || entry.stage === stage)) {
      const candidate = entry.state === 'candidate';
      const text = candidate ? entry.note : entry.rule;
      if (text) out.push({ id: entry.id ?? null, text, candidate });
    }
  }
  return out;
}
