// Shared by the care tests: an app folder, and a store that answers from a table instead of the network.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRemote } from '../../../lib/remote.mjs';
import { tmpDir } from '../../helpers.mjs';

export const ANSWERS = fileURLToPath(new URL('answers.json', import.meta.url));
const TEMPLATE = fileURLToPath(new URL('../../../sample/template/store/profile.phone.json', import.meta.url));
export const TODAY = '2027-01-01';

export function put(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}

// A sample by default; {live: [...]} makes it an app whose writes are real.
export function app({ live = null, recorded = true, ...more } = {}) {
  const dir = tmpDir();
  const profile = { ...JSON.parse(readFileSync(TEMPLATE, 'utf8')), ...more };
  if (live) {
    delete profile.sample;
    profile.live = { ...profile.live, ...Object.fromEntries(live.map((w) => [w, true])) };
    profile.ids = { ...profile.ids, ascAppId: '0000000000' };
    profile.keychain = { appleKey: 'a', playServiceAccount: 'p', clickup: 'c' };
  }
  put(path.join(dir, 'store', 'profile.json'), profile);
  if (recorded) put(path.join(dir, 'store', 'fixture-care.json'), readFileSync(ANSWERS, 'utf8'));
  return { dir, profile };
}

// Stands in for openRemote: the real client and the real gate, with this function in place of the network.
// answer(method, url, body) returns {status, body} or throws.
export function network(answer) {
  const calls = [];
  const fetchImpl = async (url, { method, body }) => {
    const value = body === undefined ? null : JSON.parse(body);
    calls.push({ method, url: String(url), body: value });
    const { status = 200, body: back = {} } = await answer(method, new URL(url), value) ?? {};
    return new Response(JSON.stringify(back), { status, headers: { 'content-type': 'application/json' } });
  };
  const open = ({ profile, what, hosts }, act) => act(makeRemote({ mode: 'real', hosts, profile, what, fetchImpl }));
  return { open, calls, writes: () => calls.filter((c) => c.method !== 'GET') };
}
