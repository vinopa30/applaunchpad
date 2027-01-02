// A throwaway app for the upkeep tests. It is always a sample unless a test says otherwise and hands in
// stand-ins: a sample can reach neither the network nor the Keychain.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '../../../lib/run-record.mjs';
import { tmpDir } from '../../helpers.mjs';

const read = (url) => JSON.parse(readFileSync(new URL(url, import.meta.url), 'utf8'));
const TEMPLATE = read('../../../sample/template/store/profile.phone.json');
export const ANSWERS = read('./answers.json');

export function makeApp(change = {}, fixture) {
  const dir = tmpDir();
  const profile = { ...structuredClone(TEMPLATE), sample: true, ...change };
  writeJsonAtomic(path.join(dir, 'store', 'profile.json'), profile);
  if (fixture) writeJsonAtomic(path.join(dir, 'store', 'fixture-upkeep.json'), fixture);
  return { dir, profile };
}
