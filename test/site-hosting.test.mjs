import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { askState, markAsk } from '../lib/desk.mjs';
import { unfinished } from '../lib/once.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { loadRound } from '../lib/rounds.mjs';
import { writeJsonAtomic } from '../lib/run-record.mjs';
import { buildDir, buildSite, currentBuild, siteRound } from '../lib/site/build.mjs';
import { askId, askVersion, goLive, preview, versions } from '../lib/site/hosting.mjs';
import { patch, siteApp } from './fixtures/site/app.mjs';
import { tmpDir } from './helpers.mjs';

const today = '2027-01-02';
const TOKEN = 'secret-token-value';

// The check itself is proven in site-build.test.mjs; here its result is what matters.
function passCheck(dir) {
  const round = siteRound(dir);
  writeJsonAtomic(path.join(buildDir(dir, round.id), '..', 'check.json'), { ok: true, hash: currentBuild(dir, round).hash, problems: [], pictures: [] });
}

async function ready({ live = true, domain } = {}) {
  const dir = await siteApp('phone', { video: false, stills: 1 });
  patch(dir, (p) => {
    p.site.team = 'team_abc123';
    if (domain) p.site.domain = domain;
    if (live) { p.sample = false; p.live.site = true; p.keychain.vercel = 'vercel-token'; }
  });
  await buildSite(dir, { today });
  passCheck(dir);
  return dir;
}
function approve(dir) {
  const ask = askVersion(dir);
  markAsk(dir, ask.id, { state: 'ok' });
  return ask;
}
const lendKey = async (name, fn) => {
  const file = path.join(tmpDir(), 'key');
  writeFileSync(file, `${TOKEN}\n`);
  return fn(file);
};

// A stand-in for Vercel's side. change: (call) => a value to answer with, or undefined for the usual answer.
function vercel({ host = 'sample-app.vercel.app', change = () => undefined } = {}) {
  const calls = [];
  const fetchImpl = async (url, { method, body, headers }) => {
    const call = { method, route: url.pathname, query: url.searchParams, headers, body: typeof body === 'string' ? JSON.parse(body) : body };
    calls.push(call);
    const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    const own = change(call, json);
    if (own !== undefined) return own;
    if (method === 'GET' && /\/v9\/projects\/[^/]+$/.test(call.route)) return json({}, 404);
    if (method === 'GET' && /\/domains\/[^/]+$/.test(call.route)) return json({}, 404);
    if (call.route === '/v11/projects') return json({ id: 'prj_1' });
    if (/\/domains$/.test(call.route)) return json({ verified: true });
    if (/\/config$/.test(call.route)) return json({ misconfigured: false });
    if (call.route === '/v2/files') return json({});
    return json({ id: 'dpl_1', url: 'sample-app-x1.vercel.app', readyState: 'READY', readySubstate: 'PROMOTED', alias: [host] });
  };
  const made = () => calls.filter((c) => c.method === 'POST' && c.route === '/v13/deployments');
  return { calls, made, options: { fetchImpl, lendKey, sleep: async () => {}, today } };
}

test('live: refused before anything is sent without an approval of exactly these files and this address', async () => {
  const dir = await ready();
  const v = vercel();
  await assert.rejects(goLive(dir, v.options), /nothing called/);
  askVersion(dir);
  await assert.rejects(goLive(dir, v.options), /has not approved/);
  markAsk(dir, askId(siteRound(dir).id), { state: 'ok' });
  const css = path.join(buildDir(dir, siteRound(dir).id), 'public', 'site.css');
  const good = readFileSync(css);
  writeFileSync(css, `${good}\n`);
  await assert.rejects(goLive(dir, v.options), /not the ones the owner approved/);
  writeFileSync(css, good);
  patch(dir, (p) => { p.site.domain = 'sample.example'; });
  await assert.rejects(goLive(dir, v.options), /the site's address is now https:\/\/sample\.example/);
  assert.throws(() => askVersion(dir), /was built for/);
  assert.equal(v.calls.length, 0);
});

test('live: sends the approved bytes once, then writes the links and the version', async () => {
  const dir = await ready();
  approve(dir);
  const v = vercel();
  const done = await goLive(dir, v.options);
  assert.equal(done.state, 'live');
  const [deployment] = v.made();
  const { files } = currentBuild(dir, siteRound(dir));
  assert.equal(deployment.body.target, 'production');
  assert.deepEqual(deployment.body.files.map((f) => [f.file, f.sha]), files.map((f) => [f.file, f.sha1]));
  assert.deepEqual(deployment.body.files.filter((f) => !f.file.startsWith('public/')).map((f) => f.file), ['api/count.mjs', 'vercel.json']);
  assert.ok(v.calls.every((c) => c.query.get('teamId') === 'team_abc123' && c.headers.authorization === `Bearer ${TOKEN}`));
  const { links } = loadProfile(dir);
  assert.deepEqual([links.privacy, links.support, links.marketing], ['https://sample-app.vercel.app/privacy', 'https://sample-app.vercel.app/support', 'https://sample-app.vercel.app/']);
  assert.equal(versions(dir).length, 1);
  const again = await goLive(dir, v.options);
  assert.equal(again.already, true);
  assert.equal(v.made().length, 1);
  assert.equal(versions(dir).length, 1);
  assert.doesNotMatch(JSON.stringify([done, again, loadProfile(dir), loadRound(dir, 'site', done.round)]), new RegExp(TOKEN));
});

test('live: a lost answer is never sent again; a clear refusal may be', async () => {
  const dir = await ready();
  approve(dir);
  let mode = 'refuse';
  const v = vercel({ change: (c, json) => {
    if (c.route !== '/v13/deployments') return undefined;
    if (mode === 'refuse') return json({ error: { code: 'forbidden', message: 'long words' } }, 403);
    throw new TypeError('gone', { cause: { code: 'ECONNRESET' } });
  } });
  await assert.rejects(goLive(dir, v.options), (e) => /403 \(forbidden\)/.test(e.message) && !/long words/.test(e.message));
  assert.deepEqual(unfinished(dir), []);
  mode = 'lose';
  await assert.rejects(goLive(dir, v.options), /ECONNRESET/);
  assert.equal(unfinished(dir).length, 1);
  await assert.rejects(goLive(dir, v.options), /check by hand/);
  assert.equal(v.made().length, 2);
  assert.equal(loadProfile(dir).links.support, 'https://example.com/support');
});

test('live: an upload that breaks off puts nothing up and may be tried again', async () => {
  const dir = await ready();
  approve(dir);
  let broken = true;
  const v = vercel({ change: (c, json) => (broken && c.route === '/v2/files' ? json({}, 500) : undefined) });
  await assert.rejects(goLive(dir, v.options), /nothing was put up/);
  broken = false;
  assert.equal((await goLive(dir, v.options)).state, 'live');
});

test('live: a project of the same name that is not ours is left alone', async () => {
  const dir = await ready();
  approve(dir);
  const v = vercel({ change: (c, json) => (c.method === 'GET' && c.route === '/v9/projects/sample-app' ? json({ id: 'prj_other' }) : undefined) });
  await assert.rejects(goLive(dir, v.options), /already has a project "sample-app" that this tool did not make/);
  assert.equal(v.calls.filter((c) => c.method !== 'GET').length, 0);
});

test('live: a failed build at Vercel is said, and the next try is a new one', async () => {
  const dir = await ready();
  approve(dir);
  let state = 'ERROR';
  const v = vercel({ change: (c, json) => (c.method === 'GET' && c.route === '/v13/deployments/dpl_1' ? json({ readyState: state, readySubstate: 'PROMOTED', alias: ['sample-app.vercel.app'] }) : undefined) });
  await assert.rejects(goLive(dir, v.options), /could not put it up \(ERROR\)/);
  state = 'READY';
  assert.equal((await goLive(dir, v.options)).state, 'live');
  assert.equal(v.made().length, 2);
});

test('live: the links wait until the address really answers', async () => {
  const dir = await ready({ domain: 'sample.example' });
  approve(dir);
  let misconfigured = true;
  const v = vercel({ host: 'sample.example', change: (c, json) => (/\/config$/.test(c.route) ? json({ misconfigured, recommendedIPv4: [{ rank: 1, value: ['192.0.2.1'] }] }) : undefined) });
  const waiting = await goLive(dir, v.options);
  assert.match(waiting.toDo.join(), /A record to 192\.0\.2\.1/);
  assert.equal(loadProfile(dir).links.support, 'https://example.com/support');
  assert.equal(versions(dir).length, 0);
  misconfigured = false;
  assert.equal((await goLive(dir, v.options)).state, 'live');
  assert.equal(loadProfile(dir).links.support, 'https://sample.example/support');

  const other = await ready();
  approve(other);
  const taken = await goLive(other, vercel({ host: 'sample-app-two.vercel.app' }).options);
  assert.match(taken.toDo.join(), /serves it at sample-app-two\.vercel\.app/);
});

test('preview: needs the check, makes no production version, and changes no link', async () => {
  const dir = await ready();
  const v = vercel();
  const done = await preview(dir, v.options);
  assert.equal(done.url, 'https://sample-app-x1.vercel.app');
  assert.equal('target' in v.made()[0].body, false);
  assert.equal(v.calls.find((c) => c.route === '/v11/projects').body.ssoProtection.deploymentType, 'prod_deployment_urls_and_all_previews');
  assert.equal(loadProfile(dir).links.support, 'https://example.com/support');
  assert.match(JSON.stringify(askVersion(dir).facts), /sample-app-x1/);
  patch(dir, (p) => { p.site.tagline = 'New'; });
  await buildSite(dir, { today });
  await assert.rejects(preview(dir, v.options), /changed after it was checked/);
  assert.throws(() => askVersion(dir), /changed after it was checked/);
});

test('rehearsal: writes what would be sent, and changes neither the profile nor the ledger', async () => {
  const dir = await ready({ live: false, domain: 'sample.example' });
  approve(dir);
  const before = JSON.stringify(loadProfile(dir));
  const never = () => { throw new Error('the network was used'); };
  for (let i = 0; i < 2; i++) {
    const done = await goLive(dir, { today, fetchImpl: never, lendKey: never });
    assert.equal(done.rehearsal, true);
    const { requests } = JSON.parse(readFileSync(done.wouldSend, 'utf8'));
    assert.deepEqual([...new Set(requests.map((r) => new URL(r.url).pathname))], ['/v11/projects', '/v10/projects/prj_rehearsal/domains', '/v2/files', '/v13/deployments']);
    assert.match(requests.find((r) => r.url.endsWith('/v2/files')).body.sha1, /^[0-9a-f]{40}$/);
  }
  assert.equal(JSON.stringify(loadProfile(dir)), before);
  assert.equal(existsSync(path.join(dir, 'store', 'desk', 'ledger')), false);
  assert.notEqual(siteRound(dir).phase, 'live');
});

test('the second version needs its change in words, and an older round cannot pose as live', async () => {
  const dir = await ready();
  approve(dir);
  const v = vercel();
  const first = (await goLive(dir, v.options)).round;
  patch(dir, (p) => { p.site.tagline = 'A new line'; });
  await buildSite(dir, { today });
  passCheck(dir);
  assert.throws(() => askVersion(dir), /say what changed/);
  const ask = askVersion(dir, { what: 'A new first line' });
  markAsk(dir, ask.id, { state: 'ok' });
  await goLive(dir, v.options);
  assert.deepEqual(versions(dir).map((x) => x.what), ['The first version of the site', 'A new first line']);
  await assert.rejects(goLive(dir, { ...v.options, id: first }), /a newer version than round .* is live/);
  assert.equal(askState(dir, ask.id).state, 'ok');
});

test('an older approved round that never went live cannot replace a newer live one', async () => {
  const dir = await ready();
  const old = siteRound(dir).id;
  approve(dir);
  await buildSite(dir, { today, fresh: true });
  passCheck(dir);
  assert.notEqual(siteRound(dir).id, old);
  approve(dir);
  const v = vercel();
  await goLive(dir, v.options);
  await assert.rejects(goLive(dir, { ...v.options, id: old }), /a newer version than round/);
  assert.equal(v.made().length, 1);
});

test('going live needs the key name and the team', async () => {
  const dir = await ready();
  approve(dir);
  patch(dir, (p) => { delete p.site.team; });
  await assert.rejects(goLive(dir, vercel().options), /which Vercel team/);
  patch(dir, (p) => { delete p.keychain.vercel; });
  await assert.rejects(goLive(dir, vercel().options), /keychain\.vercel/);
});
