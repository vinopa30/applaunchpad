// A built site as a list of files, and the one fingerprint that stands for all of them: what the owner
// approves is the fingerprint, and what is sent is exactly the bytes it was made from.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { canonical, sha256 } from '../desk.mjs';

// [{file, bytes, sha1}], in name order; the host asks for each file's SHA-1
export function readFiles(dir) {
  let names;
  try {
    names = readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names.filter((e) => e.isFile() && e.name !== '.DS_Store')
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort()
    .map((file) => {
      const bytes = readFileSync(path.join(dir, file));
      return { file, bytes, sha1: createHash('sha1').update(bytes).digest('hex') };
    });
}

export const hashOf = (files) => sha256(canonical(files.map((f) => [f.file, sha256(f.bytes)])));
