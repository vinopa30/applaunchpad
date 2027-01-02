import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startDesk } from '../desk/server.mjs';
import { approvedAsk, askState, editAsk, listAsks, markAsk, putAsk } from '../lib/desk.mjs';
import { NothingHappened, once, onceState, unfinished } from '../lib/once.mjs';
import { deskPaths } from '../lib/paths.mjs';
import { makePng, tmpDir } from './helpers.mjs';

const BIN = (n) => fileURLToPath(new URL(`../bin/${n}.mjs`, import.meta.url));

function sampleApp() {
  const dir = path.join(tmpDir(), 'app');
  execFileSync(process.execPath, [BIN('sl-sample'), 'new', dir, '--profile', 'phone']);
  return dir;
}
const bare = () => { const d = tmpDir(); mkdirSync(path.join(d, 'store'), { recursive: true }); return d; };
const ASK = { id: 'site.version-1', part: 'site', kind: 'version', title: 'Site version 1', facts: [{ label: 'Pages', value: 4 }] };

test('an ask is approved only by a mark that covers it as it is now', () => {
  const dir = bare();
  putAsk(dir, ASK);
  assert.throws(() => approvedAsk(dir, ASK.id), /has not approved/);
  markAsk(dir, ASK.id, { state: 'ok' });
  assert.equal(approvedAsk(dir, ASK.id).ask.title, ASK.title);
  putAsk(dir, ASK); // the same again keeps the mark
  assert.ok(approvedAsk(dir, ASK.id));
  putAsk(dir, { ...ASK, facts: [{ label: 'Pages', value: 5 }] });
  assert.equal(askState(dir, ASK.id).changed, true);
  assert.throws(() => approvedAsk(dir, ASK.id), /changed after/);
  assert.throws(() => approvedAsk(dir, 'other'), /nothing called/);
});

test('"change" and "no" are not a go-ahead, and the note is kept', () => {
  const dir = bare();
  putAsk(dir, ASK);
  for (const state of ['change', 'no']) {
    markAsk(dir, ASK.id, { state, note: 'shorter' });
    assert.throws(() => approvedAsk(dir, ASK.id), /shorter/);
  }
});

test('a changed picture withdraws the mark', async () => {
  const dir = bare();
  const file = path.join(dir, 'store', 'site', 'a.png');
  await makePng(file, { w: 8, h: 8 });
  putAsk(dir, { ...ASK, media: ['site/a.png'] });
  markAsk(dir, ASK.id, { state: 'ok' });
  assert.ok(approvedAsk(dir, ASK.id));
  await makePng(file, { w: 8, h: 8, bg: '#ff0000' });
  assert.throws(() => approvedAsk(dir, ASK.id), /changed after/);
});

test('choices must be picked, text is held to its limit, and an edit clears the mark', () => {
  const dir = bare();
  putAsk(dir, { ...ASK, choices: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], text: 'hello', textLimit: 8 });
  assert.throws(() => markAsk(dir, ASK.id, { state: 'ok' }), /pick one/);
  markAsk(dir, ASK.id, { state: 'ok', choice: 'b' });
  assert.deepEqual([approvedAsk(dir, ASK.id).choice, approvedAsk(dir, ASK.id).text], ['b', 'hello']);
  editAsk(dir, ASK.id, 'far too long a text');
  assert.throws(() => approvedAsk(dir, ASK.id), /changed after/);
  assert.throws(() => markAsk(dir, ASK.id, { state: 'ok', choice: 'a' }), /longer than 8/);
});

test('a badly made ask, or a file outside store/, is refused', () => {
  const dir = bare();
  writeFileSync(path.join(dir, 'secret.png'), 'x');
  symlinkSync(path.join(dir, 'secret.png'), path.join(dir, 'store', 'link.png'));
  for (const bad of [{ ...ASK, id: '../x' }, { ...ASK, part: 'nope' }, { ...ASK, media: ['../secret.png'] },
    { ...ASK, media: ['link.png'] }, { ...ASK, extra: 1 }, { ...ASK, money: { cents: 1.5, currency: 'USD' } }]) {
    assert.throws(() => putAsk(dir, bad), /cannot be asked/);
  }
  assert.deepEqual(listAsks(dir), []);
});

test('once: done is not done again, an unknown result is never retried, nothing-happened may be', async () => {
  const dir = bare();
  let n = 0;
  const act = async () => { n += 1; return { n }; };
  assert.deepEqual(await once(dir, 'buy', act), { result: { n: 1 }, already: false });
  assert.deepEqual(await once(dir, 'buy', act), { result: { n: 1 }, already: true });
  assert.equal(n, 1);
  await assert.rejects(once(dir, 'post', async () => { throw new Error('lost'); }), /lost/);
  await assert.rejects(once(dir, 'post', act), /check by hand/);
  assert.deepEqual(unfinished(dir).map((u) => u.key), ['post']);
  await assert.rejects(once(dir, 'mail', async () => { throw new NothingHappened('refused'); }), /refused/);
  assert.equal(onceState(dir, 'mail'), null);
  assert.equal((await once(dir, 'mail', act)).already, false);
});

test('once: two at the same time run the act once', async () => {
  const dir = bare();
  let n = 0;
  const slow = async () => { n += 1; await new Promise((r) => setTimeout(r, 20)); return n; };
  const both = await Promise.allSettled([once(dir, 'k', slow), once(dir, 'k', slow)]);
  assert.equal(n, 1);
  assert.deepEqual(both.map((b) => b.status).sort(), ['fulfilled', 'rejected']);
});

test('the desk page marks with what it showed, and answers only itself', async () => {
  const dir = sampleApp();
  putAsk(dir, ASK);
  const desk = await startDesk(dir, { port: 0 });
  const post = (route, body, headers = {}) => fetch(`${desk.url}${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', ...headers }, body: JSON.stringify(body),
  });
  try {
    const view = await (await fetch(`${desk.url}api/desk`)).json();
    assert.deepEqual([view.live, view.asks.length], [[], 1]);
    const { seen } = view.asks[0];
    assert.equal((await post('api/mark', { id: ASK.id, state: 'ok', seen }, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await post('api/mark', { id: ASK.id, state: 'ok' })).status, 400);
    putAsk(dir, { ...ASK, title: 'Newer' });
    assert.equal((await post('api/mark', { id: ASK.id, state: 'ok', seen })).status, 409);
    const now = (await (await fetch(`${desk.url}api/desk`)).json()).asks[0].seen;
    assert.equal((await post('api/mark', { id: ASK.id, state: 'ok', seen: now })).status, 200);
    assert.equal(approvedAsk(dir, ASK.id).ask.title, 'Newer');
    for (const p of ['', 'page.js', 'page.css', 'desk.css']) assert.equal((await fetch(desk.url + p)).status, 200);
    for (const p of ['media/profile.json', 'media/..%2f..%2fx.png', 'nope']) assert.equal((await fetch(desk.url + p)).status, 404);
  } finally {
    await desk.close();
  }
});

test('the command lists asks and has no way to mark one', () => {
  const dir = sampleApp();
  putAsk(dir, ASK);
  const out = JSON.parse(execFileSync(process.execPath, [BIN('sl-desk'), 'list', '--dir', dir], { encoding: 'utf8' }));
  assert.deepEqual(out.asks.map((a) => [a.id, a.state]), [[ASK.id, null]]);
  const mark = spawnSync(process.execPath, [BIN('sl-desk'), 'mark', ASK.id, '--dir', dir], { encoding: 'utf8' });
  assert.equal(mark.status, 2);
  assert.match(mark.stderr, /unknown command/);
  assert.match(readFileSync(path.join(deskPaths(dir).asks, `${ASK.id}.json`), 'utf8'), /madeAt/);
});
