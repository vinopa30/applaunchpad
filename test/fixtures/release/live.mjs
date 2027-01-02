// What a live run needs, all of it standing in: made-up keys, the stand-ins for fastlane and "security" from
// test/fixtures/fake-bin, and a fetch that answers from a table and never opens a connection.
import { generateKeyPairSync } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonl } from '../../../lib/run-record.mjs';
import { tmpDir } from '../../helpers.mjs';

const FAKES = fileURLToPath(new URL('../fake-bin/', import.meta.url));
export const LIVE = (p) => {
  p.sample = false;
  p.live = { push: false, browser: false, release: true, rollout: true };
  p.keychain = { appleKey: 'fake-apple', playServiceAccount: 'fake-play' };
};

const pem = (type, options) => generateKeyPairSync(type, { ...options, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
const EC = pem('ec', { namedCurve: 'P-256' });
const RSA = pem('rsa', { modulusLength: 2048 });
// one text serves as either store's key
const KEY = JSON.stringify({ key_id: 'FAKEKEYID1', issuer_id: 'fake-issuer', key: EC, client_email: 'robot@example.com', private_key: RSA });
export const SECRETS = [EC.split('\n')[1], RSA.split('\n')[1]];

export function tools(fake = {}) {
  const bin = path.join(tmpDir(), 'bin');
  mkdirSync(bin);
  for (const name of ['security', 'fastlane']) copyFileSync(path.join(FAKES, name), path.join(bin, name));
  const record = path.join(bin, 'record.jsonl');
  const says = 'Successfully distributed build to Internal testers. Successfully finished the upload to Google Play';
  writeFileSync(path.join(bin, 'fake.json'), JSON.stringify({ record, secret: KEY, says, ...fake }));
  return {
    bins: { fastlaneBin: path.join(bin, 'fastlane'), securityBin: path.join(bin, 'security') },
    lanes: () => (existsSync(record) ? readJsonl(record).entries.filter((c) => c.bin === 'fastlane') : []),
  };
}

// answers: [{method?, match: part of the address, status?, body?, times?}]; the first that fits answers.
export function fakeFetch(answers) {
  const calls = [];
  const left = answers.map((a) => ({ ...a }));
  const fetchImpl = async (url, options = {}) => {
    const address = decodeURIComponent(String(url));
    const method = options.method ?? 'GET';
    if (address.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'fake-token' });
    calls.push({ method, address, body: options.body ? JSON.parse(options.body) : null });
    const found = left.find((a) => (a.method ?? 'GET') === method && address.includes(a.match) && (a.times === undefined || a.times > 0));
    if (!found) throw new Error(`unexpected ${method} ${address}`);
    if (found.times !== undefined) found.times -= 1;
    if (found.lost) throw new TypeError('fetch failed');
    return Response.json(found.body ?? {}, { status: found.status ?? 200 });
  };
  return { fetchImpl, calls, writes: () => calls.filter((c) => c.method !== 'GET') };
}
