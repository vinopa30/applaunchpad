import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { NotSetUp, VITALS, openRemote } from '../lib/care/open.mjs';
import { app } from './fixtures/care/kit.mjs';
import { tmpDir } from './helpers.mjs';

// A stand-in for the Keychain command that lends one made-up key.
function keychain(secret) {
  const dir = tmpDir();
  writeFileSync(path.join(dir, 'secret'), secret);
  const bin = path.join(dir, 'security');
  writeFileSync(bin, `#!/bin/sh\ncat "${dir}/secret"\n`);
  chmodSync(bin, 0o755);
  return bin;
}

function recorder() {
  const calls = [];
  const fetchImpl = async (url, { method, headers = {} }) => {
    calls.push({ url: String(url), method, auth: headers.authorization ?? null });
    return Response.json(String(url).includes('oauth2') ? { access_token: 'lent' } : { ok: 1 });
  };
  return { calls, fetchImpl };
}

test('a real sign-in reaches the store, and a report file is fetched without it', async () => {
  const a = app({ live: [] });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const { calls, fetchImpl } = recorder();
  const host = 'api.appstoreconnect.apple.com';
  const more = { securityBin: keychain(JSON.stringify({ key_id: 'K', issuer_id: 'I', key: ec })), fetchImpl };
  await openRemote({ ...a, host }, async (remote, { download }) => {
    await remote.get(`https://${host}/v1/apps`);
    await download('https://reports.s3.amazonaws.com/x?sig=1');
    await assert.rejects(download('https://reports.example.net/x'), /does not know/);
    await assert.rejects(remote.send('POST', `https://${host}/v1/x`, {}), /may only read/);
  }, more);
  assert.match(calls[0].auth, /^Bearer ey/);
  assert.equal(calls[1].auth, null);
  assert.equal(calls.length, 2);
});

test('Google is asked with a token for the crash numbers, ClickUp with the plain personal token', async () => {
  const a = app({ live: ['tasks'] });
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const g = recorder();
  await openRemote({ ...a, host: VITALS }, (remote, { query }) => query(`https://${VITALS}/v1beta1/apps/com.x/crashRateMetricSet:query`, {}),
    { securityBin: keychain(JSON.stringify({ client_email: 'a@example.com', private_key: rsa })), fetchImpl: g.fetchImpl });
  assert.deepEqual(g.calls.at(-1), { url: `https://${VITALS}/v1beta1/apps/com.x/crashRateMetricSet:query`, method: 'POST', auth: 'Bearer lent' });
  const c = recorder();
  const opts = { ...a, host: 'api.clickup.com', what: 'tasks', keyName: 'clickup', auth: (k) => k.trim() };
  const more = { securityBin: keychain('pk_made_up\n'), fetchImpl: c.fetchImpl };
  await openRemote(opts, (remote) => remote.send('POST', 'https://api.clickup.com/api/v2/list/1/task', {}), more);
  assert.equal(c.calls[0].auth, 'pk_made_up');
  await assert.rejects(openRemote({ ...opts, profile: { ...a.profile, keychain: {} } }, () => assert.fail(), more), NotSetUp);
});
