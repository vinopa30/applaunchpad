// Where this part keeps its things under store/content/, and its small file helpers.
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { appPaths, partDir } from '../paths.mjs';
import { roundDir } from '../rounds.mjs';

export const PART = 'content';
export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const isText = (v) => typeof v === 'string' && v.trim() !== '';
export const byId = (list, id) => list.find((x) => x.id === id) ?? null;

export function contentPaths(appDir) {
  const dir = partDir(appDir, PART);
  return {
    dir,
    channels: path.join(dir, 'channels'),
    proposal: path.join(dir, 'channels', 'proposal.json'),
    plan: path.join(dir, 'plan.json'),
    planText: path.join(dir, 'plan.md'),
    log: path.join(dir, 'posts.jsonl'),
    comments: path.join(dir, 'comments.jsonl'),
    results: path.join(dir, 'results.md'),
    next: path.join(dir, 'next-batch.json'),
    rehearsalStats: path.join(dir, 'rehearsal-stats'),
  };
}

export function batchPaths(appDir, id) {
  const dir = roundDir(appDir, PART, id);
  return {
    dir,
    batch: path.join(dir, 'batch.json'),
    made: path.join(dir, 'made.json'),
    shotlist: path.join(dir, 'shotlist.json'),
    review: path.join(dir, 'review.json'),
    wouldSend: path.join(dir, 'would-send.json'),
    media: path.join(dir, 'media'),
    sheets: path.join(dir, 'sheets'),
    handoff: path.join(dir, 'handoff'),
  };
}

// Text and plans are committed, pictures and videos are not.
export function prepare(appDir) {
  const { dir } = contentPaths(appDir);
  mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, 'channels/*.jpg\nrounds/*/media/\nrounds/*/sheets/\nrounds/*/handoff/\nrehearsal-stats/\n');
}

export function readJson(file, missing) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return missing;
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
}

// A path as the desk wants it: relative to store/.
export const inStore = (appDir, file) => path.relative(appPaths(appDir).store, file).split(path.sep).join('/');

// Long videos are large, so a file is read in pieces. null when it is not there.
export async function fileHash(file) {
  if (!existsSync(file)) return null;
  const hash = createHash('sha256');
  for await (const piece of createReadStream(file)) hash.update(piece);
  return hash.digest('hex');
}
