import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import test from 'node:test';
import { makeRemote, writeMode } from '../lib/remote.mjs';
import { appleToken, googleAssertion, googleToken } from '../lib/store-auth.mjs';

const hosts = ['api.example.com'];
const url = 'https://api.example.com/v1/things';
const never = () => { throw new Error('the network was used'); };

test('recorded: answers by method, path and query, keeps writes, and never uses the network', async () => {
  const r = makeRemote({
    mode: 'recorded', hosts, what: 'replies', fetchImpl: never,
    recorded: [{ url: `${url}?page=2`, body: [2] }, { url, body: [1], times: 1 }, { method: 'POST', url, status: 201, body: { id: 9 } }, { url: `${url}/bad`, status: 403, body: 'no' }],
  });
  assert.deepEqual((await r.get(`${url}?page=2&x=1`)).body, [2]);
  assert.deepEqual((await r.get(url)).body, [1]);
  await assert.rejects(r.get(url), /no recorded answer/);
  assert.equal((await r.send('POST', url, { a: 1 })).body.id, 9);
  assert.deepEqual(r.sent, [{ method: 'POST', url, body: { a: 1 } }]);
  await assert.rejects(r.get(`${url}/bad`), (e) => e.status === 403);
});

test('only the named hosts over https, in both modes', async () => {
  for (const mode of ['recorded', 'real']) {
    const r = makeRemote({ mode, hosts, what: 'site', fetchImpl: never });
    for (const bad of ['http://api.example.com/', 'https://api.example.com.evil.test/', 'https://u:p\u0040api.example.com/', 'https://api.example.com:8443/']) {
      await assert.rejects(r.get(bad), (e) => /not one of the addresses/.test(e.message) && e.sent === false);
    }
  }
});

test('real: a write needs the live gate at the moment of sending, a read-only connection never writes', async () => {
  const calls = [];
  const fetchImpl = async (u, o) => { calls.push(o); return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }); };
  const profile = { live: {} };
  const r = makeRemote({ mode: 'real', hosts, profile, what: 'domain', fetchImpl });
  await r.get(url);
  await assert.rejects(r.send('POST', url, {}), /domain is a rehearsal/);
  assert.equal(calls.length, 1);
  profile.live.domain = true;
  await r.send('POST', url, { a: 1 });
  assert.deepEqual([calls[1].redirect, calls[1].body], ['error', '{"a":1}']);
  await assert.rejects(makeRemote({ mode: 'real', hosts, profile, fetchImpl }).send('POST', url), /may only read/);
  assert.equal(writeMode({ sample: true, live: { domain: true } }, 'domain'), 'recorded');
});

test('a question asked by POST needs no gate, and only the listed addresses count as one', async () => {
  const calls = [];
  const fetchImpl = async (u, o) => { calls.push([String(u), o.method]); return Response.json({ rows: [] }); };
  const host = 'playdeveloperreporting.googleapis.com';
  const asked = `https://${host}/v1beta1/apps/com.example.app/crashRateMetricSet:query`;
  const r = makeRemote({ mode: 'real', hosts: [host, ...hosts], profile: {}, fetchImpl });
  await r.query(asked, {});
  assert.deepEqual(calls, [[asked, 'POST']]);
  for (const bad of [url, `${asked}?x=1`, `https://${host}/v1beta1/apps/a/../b:delete`]) await assert.rejects(r.query(bad, {}), /changes nothing/);
  await assert.rejects(r.send('POST', asked, {}, { query: true }), /may only read/);
  assert.equal(calls.length, 1);
  const rec = makeRemote({ mode: 'recorded', hosts: [host], recorded: [{ method: 'POST', url: asked, body: { rows: [1] } }] });
  assert.deepEqual([(await rec.query(asked, {})).body.rows, rec.sent], [[1], []]);
});

test('an error carries neither the headers nor the query', async () => {
  const fetchImpl = async () => { throw new TypeError('secret-token in here', { cause: { code: 'ECONNRESET' } }); };
  const r = makeRemote({ mode: 'real', hosts, headers: { authorization: 'Bearer secret-token' }, fetchImpl });
  await assert.rejects(r.get(`${url}?t=secret-token`), (e) => !/secret-token/.test(e.message) && /ECONNRESET/.test(e.message));
});

test('store sign-ins are signed by the key and never show it', async () => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const apple = { key_id: 'KID', issuer_id: 'ISS', key: ec.privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const token = appleToken(JSON.stringify(apple));
  const [h, c, s] = token.split('.');
  assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.ok(claims.exp - claims.iat <= 1200);
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const google = JSON.stringify({ client_email: 'a@example.com', private_key: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  const [gh, gc, gs] = googleAssertion(google, 'scope').split('.');
  assert.ok(verify('sha256', Buffer.from(`${gh}.${gc}`), rsa.publicKey, Buffer.from(gs, 'base64url')));
  assert.equal(await googleToken(google, 'scope', { fetchImpl: async () => Response.json({ access_token: 't' }) }), 't');
  assert.throws(() => appleToken(JSON.stringify({ ...apple, key: 'PRIVATE-STUFF' })), (e) => !/PRIVATE-STUFF/.test(e.message));
  assert.throws(() => appleToken('not json PRIVATE'), (e) => !/PRIVATE/.test(e.message));
});
