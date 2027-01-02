// What went out: store/content/posts.jsonl, one line when a post is handed to the scheduler and one more
// whenever something is learned about it. Later lines are laid over earlier ones of the same key.
import { appendJsonl, readJsonl } from '../run-record.mjs';
import { contentPaths, prepare } from './store.mjs';

export const postKey = (batch, post, channel) => `content post ${batch}/${post}/${channel}`;

export function readLog(appDir) {
  const byKey = new Map();
  for (const e of readJsonl(contentPaths(appDir).log).entries) if (typeof e?.key === 'string') byKey.set(e.key, { ...byKey.get(e.key), ...e });
  return [...byKey.values()];
}

export function addToLog(appDir, entry) {
  prepare(appDir);
  appendJsonl(contentPaths(appDir).log, entry);
}
