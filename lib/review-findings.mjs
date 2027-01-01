// The reviewer agents' work: what each one is handed, what its reply means, and what happens to each
// finding (design 6.7, 6.9, 6.19).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAssets } from './assets.mjs';
import { orderedSlots } from './devices.mjs';
import { appPaths, runPaths } from './paths.mjs';
import { loadProfile } from './profile.mjs';
import { STORES, appendJsonl, loadRun, readJsonl, writeJsonAtomic } from './run-record.mjs';
import { preset, slotsFor } from './specs.mjs';

const BRIEFS = {
  shots: fileURLToPath(new URL('../briefs/SHOTS-REVIEWER.md', import.meta.url)),
  video: fileURLToPath(new URL('../briefs/VIDEO-REVIEWER.md', import.meta.url)),
};
const FEATURE = 'play-feature-graphic';
const ITEM_ID = /^(shots\/[^/\s]+\/[0-9]+|video\/[^/\s]+)$/;
const SEVERITIES = ['fix', 'note'];

const logFile = (appDir, runId) => path.join(runPaths(appDir, runId).dir, 'review-findings.jsonl');
const kindOf = (itemId) => (itemId.startsWith('video/') ? 'video' : 'shots');

// A file that is not there is null; one that cannot be read is an error.
function json(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
}

// The captions of a slot's pictures by position, as composeRun numbered them. When the counts do not
// agree a picture was left out somewhere, and no caption is better than a wrong one.
function captionsFor(paths, size, count) {
  const list = json(paths.shotlist);
  const shoot = json(paths.shoot);
  if (!list?.scenes || !shoot?.made) return [];
  const drawn = [...list.scenes]
    .sort((a, b) => a.order - b.order)
    .filter((s) => s.use === 'screenshot' && shoot.made.some((m) => m.id === s.id && m.size === size && m.kind === 'still'));
  return drawn.length >= count ? drawn.slice(0, count).map((s) => s.caption?.trim()) : [];
}

// One group per screenshot slot: the main target's first, the feature graphic last.
function shotGroups(appDir, runId) {
  const profile = loadProfile(appDir);
  const { stores } = loadRun(appDir, runId).answers;
  const paths = runPaths(appDir, runId);
  const { listing } = appPaths(appDir);
  const { slots } = orderedSlots(profile, slotsFor, STORES.filter((s) => stores.includes(s)));
  const bySlot = Map.groupBy(
    readAssets(appDir).pictures.filter((p) => p.slot !== 'play-icon' && stores.some((s) => p.slot.startsWith(`${s}-`))),
    (p) => p.slot,
  );
  const main = (slot) => Number(slot.device !== profile.devices.mainTarget);
  const ordered = [...slots].sort((a, b) => main(a) - main(b));
  // a slot the profile no longer plans but the listing still holds would be uploaded, so it is looked at
  const ids = [...new Set([...ordered.map((s) => s.id), ...[...bySlot.keys()].filter((id) => id !== FEATURE), FEATURE])];

  return ids.filter((id) => bySlot.has(id)).map((slot) => {
    const found = bySlot.get(slot).sort((a, b) => (a.file < b.file ? -1 : 1));
    // numbered as the review page numbers them, so that the ids are the same
    const numbers = found.map((p) => Number(/^\d+/.exec(path.basename(p.file))?.[0]));
    const numbered = numbers.every((n) => n > 0) && new Set(numbers).size === numbers.length;
    const size = slots.find((s) => s.id === slot)?.size;
    const captions = slot === FEATURE ? [profile.storeNames.play] : captionsFor(paths, size, found.length);
    return found.map((picture, i) => {
      const file = path.join(listing, picture.file);
      if (!existsSync(file)) throw new Error(`the listing names a picture that is missing: ${file} (run sl-shots)`);
      return {
        itemId: `shots/${slot}/${numbered ? numbers[i] : i + 1}`,
        file,
        ...(captions[i] ? { caption: captions[i] } : {}),
        slot,
      };
    });
  });
}

function videoItems(appDir, runId) {
  const profile = loadProfile(appDir);
  const paths = runPaths(appDir, runId);
  const cuts = json(paths.cuts)?.cuts ?? [];
  const edit = json(paths.edit)?.cuts ?? [];
  const other = (cut) => {
    try {
      const { device } = preset(cut.preset);
      return Number(device !== undefined && device !== profile.devices.mainTarget);
    } catch {
      return 0;
    }
  };
  return [...cuts].sort((a, b) => other(a) - other(b)).map((cut) => {
    const file = path.join(paths.contactDir, `${cut.id}.png`);
    const video = path.join(paths.cutsDir, cut.file);
    // an old sheet would have the reviewer judge footage that is gone
    if (!existsSync(file) || (existsSync(video) && statSync(video).mtimeMs > statSync(file).mtimeMs + 1000)) {
      throw new Error(`cut "${cut.id}" has no up to date contact sheet (run sl-contact)`);
    }
    const captions = (edit.find((c) => c.id === cut.id)?.captions ?? [])
      .map((c) => `"${c.text}" from ${c.from}s to ${c.to}s`).join('; ');
    return { itemId: `video/${cut.id}`, file, ...(captions ? { caption: captions } : {}) };
  });
}

// [{id, kind, brief, items: [{itemId, file, caption?, slot?}]}]. A slot stays in one batch unless it is
// larger than a batch, so that "the same picture twice" can be seen.
export function batches(appDir, runId, { maxPerBatch = 8 } = {}) {
  if (!Number.isInteger(maxPerBatch) || maxPerBatch < 1) throw new Error('maxPerBatch must be a whole number, 1 or more');
  const out = [];
  const pack = (kind, groups) => {
    const packed = [];
    let here = [];
    for (const group of groups) {
      if (here.length > 0 && here.length + group.length > maxPerBatch) packed.push(here.splice(0));
      for (const item of group) {
        if (here.length === maxPerBatch) packed.push(here.splice(0));
        here.push(item);
      }
    }
    if (here.length > 0) packed.push(here);
    out.push(...packed.map((items, i) => ({ id: `${kind}-${i + 1}`, kind, brief: BRIEFS[kind], items })));
  };
  pack('shots', shotGroups(appDir, runId));
  pack('video', videoItems(appDir, runId).map((item) => [item]));
  return out;
}

// Reads a reviewer's reply: {findings: [{itemId, severity, text, redo}], refused: [{line, reason}]}.
// `ids`, when given, are the only item ids that exist.
export function parseFindings(text, { ids } = {}) {
  const findings = [];
  const refused = [];
  const lines = String(text).split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('```'));
  if (lines.length === 0) refused.push({ line: '', reason: 'the reply is empty' });
  if (lines.length === 1 && lines[0].toLowerCase() === 'no findings') return { findings, refused };
  for (const line of lines) {
    const [itemId, severity, what, extra, ...more] = line.split('|').map((p) => p.trim());
    let reason = null;
    if (!ITEM_ID.test(itemId) || severity === undefined) reason = 'no item id';
    else if (ids && !ids.has(itemId)) reason = 'the run has no such item';
    else if (!SEVERITIES.includes(severity)) reason = `the severity is not ${SEVERITIES.join(' or ')}`;
    else if (!what) reason = 'it does not say what is wrong';
    else if (more.length > 0 || (extra !== undefined && extra !== 'redo: shoot')) reason = 'only "redo: shoot" may follow';
    if (reason) refused.push({ line, reason });
    else findings.push({ itemId, severity, text: what, redo: extra ? 'shoot' : null });
  }
  return { findings, refused };
}

const readLog = (appDir, runId) => readJsonl(logFile(appDir, runId)).entries;

// How many review rounds the run has had; 0 before the first reply.
export function round(appDir, runId) {
  loadRun(appDir, runId);
  return Math.max(0, ...readLog(appDir, runId).map((e) => e.round));
}

const fingerprint = (file) => (file ? createHash('sha256').update(readFileSync(file)).digest('hex') : null);

// Keeps the findings and says what follows: {round, sendBack: {stage: [itemIds]}, carry: [findings]}.
// A kind of picture is sent back once. "Once" has happened when something that was sent back has been
// remade since: its file differs, or the run went into the stage again (a remake can be byte for byte
// the same). So record every reply of a round before redoing anything.
export function recordFindings(appDir, runId, findings) {
  const { history } = loadRun(appDir, runId);
  const files = new Map(batches(appDir, runId).flatMap((b) => b.items).map((i) => [i.itemId, i.file]));
  const unknown = findings.find((f) => !files.has(f.itemId));
  if (unknown) throw new Error(`the run has no item "${unknown.itemId}"`);

  const log = readLog(appDir, runId);
  const remade = new Set(log.filter((e) => e.action === 'sendBack' && (
    fingerprint(files.get(e.itemId)) !== e.print || history.some((h) => h.phase === e.stage && h.at > e.at)
  )).map((e) => kindOf(e.itemId)));

  const at = new Date().toISOString();
  const sendBack = {};
  const carry = [];
  let latest = remade.size > 0 ? 2 : 1;
  for (const finding of findings) {
    const { itemId, severity, redo } = finding;
    const stage = redo === 'shoot' ? 'shoot' : kindOf(itemId);
    const again = remade.has(kindOf(itemId));
    // a "note" is worth telling the owner but not worth a redo
    const action = severity === 'fix' && !again ? 'sendBack' : 'carry';
    if (action === 'carry') carry.push(finding);
    else sendBack[stage] = [...new Set([...(sendBack[stage] ?? []), itemId])];
    latest = again ? 2 : latest;
    appendJsonl(logFile(appDir, runId), {
      ...finding, stage, action, round: again ? 2 : 1, print: fingerprint(files.get(itemId)), at,
    });
  }
  // a clean reply is still a review
  if (findings.length === 0) appendJsonl(logFile(appDir, runId), { findings: 0, round: latest, at });
  return { round: latest, sendBack, carry };
}

// Adds "Reviewer: …" to each item's line in why.json, which the review page shows.
export function carryToReviewPage(appDir, runId, findings) {
  loadRun(appDir, runId);
  if (findings.length === 0) return;
  const file = path.join(runPaths(appDir, runId).dir, 'why.json');
  const lines = json(file) ?? {};
  if (typeof lines !== 'object' || Array.isArray(lines)) throw new Error(`why.json is not a JSON object: ${file}`);
  for (const { itemId, text } of findings) {
    const line = lines[itemId] ?? '';
    if (line.includes(text)) continue;
    if (line.includes('Reviewer: ')) lines[itemId] = `${line}; ${text}`;
    else lines[itemId] = `${line} Reviewer: ${text}`.trim();
  }
  writeJsonAtomic(file, lines);
}
