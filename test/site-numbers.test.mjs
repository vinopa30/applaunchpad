import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { list } from '../lib/learnings.mjs';
import { addDays, putNumbers, readNumbers, total } from '../lib/stats.mjs';
import { buildSite } from '../lib/site/build.mjs';
import { collect, propose, startSnapshot, today } from '../lib/site/numbers.mjs';
import { serveBuild } from '../lib/site/serve.mjs';
import { patch, siteApp } from './fixtures/site/app.mjs';
import { tmpDir } from './helpers.mjs';

const KEY = 'sample-app';
const bare = () => siteApp('phone', { video: false, stills: 0 });
const lendKey = async (name, fn) => {
  const file = path.join(tmpDir(), 'key');
  writeFileSync(file, 'read-only-token');
  return fn(file);
};

test('the counter counts per day, only on the live site, only from its own pages, and never fails a reader', async () => {
  const file = path.join(tmpDir(), 'count.mjs');
  writeFileSync(file, readFileSync(new URL('../lib/site/assets/count.mjs', import.meta.url), 'utf8').replace('__SITE__', KEY));
  const { POST } = await import(pathToFileURL(file));
  const real = globalThis.fetch;
  const sent = [];
  const post = (body, headers = { 'sec-fetch-site': 'same-origin' }) => POST(new Request('https://x.example/api/count', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  const env = { KV_REST_API_URL: 'https://db.upstash.io', KV_REST_API_TOKEN: 't', VERCEL_ENV: 'production' };
  try {
    globalThis.fetch = async (url, o) => { sent.push(JSON.parse(o.body)); return new Response('[]'); };
    assert.equal((await post({ what: 'visit', stores: [] })).status, 204);
    assert.equal(sent.length, 0, 'no store connected');
    Object.assign(process.env, env);
    await post({ what: 'visit', stores: ['play', 'evil:key'] });
    await post({ what: 'store', stores: ['play'] });
    const day = today();
    assert.deepEqual(sent, [[['INCR', `${KEY}:visits:${day}`], ['INCRBY', `${KEY}:clicks-play:${day}`, 0]], [['INCR', `${KEY}:clicks-play:${day}`]]]);
    await post({ what: 'visit', stores: [] }, { 'sec-fetch-site': 'cross-site' });
    await post('not json');
    await post('x'.repeat(500));
    await post({ what: 'store', stores: ['apple', 'play'] });
    process.env.VERCEL_ENV = 'preview';
    await post({ what: 'visit', stores: [] });
    assert.equal(sent.length, 2);
    process.env.VERCEL_ENV = 'production';
    globalThis.fetch = async () => { throw new Error('down'); };
    assert.equal((await post({ what: 'visit', stores: [] })).status, 204);
  } finally {
    globalThis.fetch = real;
    for (const k of Object.keys(env)) delete process.env[k];
  }
});

test('in a browser: one visit however many pages are read, one press for a press, and no cookie', async () => {
  const dir = await siteApp('phone', { video: false, stills: 1 });
  patch(dir, (p) => { p.links.play = `https://play.google.com/store/apps/details?id=${p.ids.packageName}`; });
  const site = await serveBuild((await buildSite(dir, { today: '2027-01-01' })).dir);
  const browser = await chromium.launch({ executablePath: process.env.SL_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  try {
    const context = await browser.newContext();
    await context.route((url) => url.origin !== site.origin, (r) => r.abort());
    const page = await context.newPage();
    const settle = async (n) => { for (let i = 0; i < 50 && site.counted.length < n; i++) await page.waitForTimeout(40); await page.waitForTimeout(150); };
    await page.goto(site.origin);
    await settle(1);
    await page.click('.foot a[href="/privacy"]');
    await page.waitForURL('**/privacy');
    await page.goBack();
    await page.reload();
    await settle(1);
    assert.deepEqual(site.counted, [{ what: 'visit', stores: ['play'] }]);
    await page.click('a[data-store="play"]', { noWaitAfter: true });
    await settle(2);
    assert.deepEqual(site.counted[1], { what: 'store', stores: ['play'] });
    assert.deepEqual(await context.cookies(), []);
  } finally {
    await browser.close();
    await site.close();
  }
});

test('stats: a missing day stays missing, a real 0 is 0, and today is marked as not final', async () => {
  const dir = await bare();
  const root = tmpDir();
  assert.match((await collect(dir, { root })).text, /not 0, none/);
  patch(dir, (p) => { p.sample = false; p.site.counts = { host: 'db-1.upstash.io', keychain: 'counter' }; });
  const to = today();
  const store = { [`${KEY}:visits:${to}`]: '12', [`${KEY}:clicks-play:${to}`]: '0', [`${KEY}:visits:${addDays(to, -2)}`]: '30' };
  const asked = [];
  const fetchImpl = async (url, o) => {
    asked.push([o.method, url.hostname, o.headers.authorization]);
    return new Response(JSON.stringify({ result: url.pathname.split('/').slice(2).map((k) => store[decodeURIComponent(k)] ?? null) }), { headers: { 'content-type': 'application/json' } });
  };
  const got = await collect(dir, { root, lendKey, fetchImpl });
  assert.deepEqual([got.visits, got.storeClicks, got.days], [42, { apple: null, play: 0 }, 2]);
  assert.deepEqual(asked, [['GET', 'db-1.upstash.io', 'Bearer read-only-token']]);
  assert.equal(readNumbers(KEY, { root }).find((n) => n.date === to).estimated, true);
  assert.equal(total(KEY, 'site.storeClicks', { root, dims: { store: 'apple' } }), null);
  await collect(dir, { root, lendKey, fetchImpl });
  assert.equal(total(KEY, 'site.visits', { root }).value, 42, 'reading again does not add up');
  patch(dir, (p) => { p.site.counts.host = 'evil.example'; });
  await assert.rejects(collect(dir, { root, lendKey, fetchImpl }), /must be the database's own address/);
});

test('recorded numbers are shown and never stored among the real ones', async () => {
  const dir = await bare();
  patch(dir, (p) => { p.site.counts = { host: 'db-1.upstash.io' }; p.name = 'Recorded Only'; p.site.project = 'rec'; });
  const day = today();
  writeFileSync(path.join(dir, 'store', 'fixture-site.json'), JSON.stringify([{ url: `https://db-1.upstash.io/mget/${['visits', 'clicks-apple', 'clicks-play'].map((n) => encodeURIComponent(`rec:${n}:${day}`)).join('/')}`, body: { result: ['5', '1', null] } }]));
  const got = await collect(dir, { since: day });
  assert.deepEqual([got.visits, got.storeClicks.apple, got.rehearsal], [5, 1, true]);
  assert.deepEqual(readNumbers('recorded-only'), []);
});

function numbers(root, from, days, visits, clicks) {
  for (let i = 0; i < days; i++) {
    const common = { source: 'site counter', asOf: '2027-03-01T00:00:00Z' };
    putNumbers(KEY, addDays(from, i), [{ metric: 'site.visits', value: visits, ...common }, { metric: 'site.storeClicks', value: clicks, dims: { store: 'play' }, ...common }], { root });
  }
}
function liveOn(dir, ...dates) {
  mkdirSync(path.join(dir, 'store', 'site'), { recursive: true });
  writeFileSync(path.join(dir, 'store', 'site', 'versions.jsonl'), dates.map((d, i) => JSON.stringify({ round: `${d}-a`, hash: String(i), liveOn: d, what: `change ${i + 1}` })).join('\n') + '\n');
}

test('learnings: a start needs numbers, and a change is compared over equal whole days', async () => {
  const dir = await bare();
  const root = tmpDir();
  assert.throws(() => startSnapshot(dir, { root, to: '2027-01-29' }), /no visits were collected/);
  numbers(root, '2027-01-01', 28, 50, 5);
  assert.equal(startSnapshot(dir, { root, to: '2027-01-29' }).numbers.clicksPer100Visits, 10);
  assert.match(propose(dir, { root, to: '2027-02-20' }).text, /no change to measure/);
  liveOn(dir, '2027-01-01', '2027-01-29');
  assert.match(propose(dir, { root, to: '2027-02-02' }).text, /Too early/);
  assert.match(propose(dir, { root, to: '2027-02-20' }).text, /Too little/);
  numbers(root, '2027-01-29', 25, 50, 10);
  const { entry } = propose(dir, { root, to: '2027-02-20', add: true });
  assert.deepEqual([entry.sureness, entry.numbers.before.clicksPer100Visits, entry.numbers.after.clicksPer100Visits], ['before-after', 10, 20]);
  assert.equal(entry.numbers.before.days, entry.numbers.after.days);
  assert.match(entry.concluded, /better.*not proven/);
  assert.equal(list(dir, 'site').length, 1);
  assert.throws(() => propose(dir, { root, to: '2027-02-20', add: true }), /already a learning/);
});

test('learnings: a small difference is not called a result', async () => {
  const dir = await bare();
  const root = tmpDir();
  numbers(root, '2027-01-01', 28, 20, 2);
  numbers(root, '2027-01-29', 25, 21, 2);
  liveOn(dir, '2027-01-01', '2027-01-29');
  assert.match(propose(dir, { root, to: '2027-02-20' }).entry.concluded, /No clear difference/);
});

test('the command line: results as JSON, refusals with 1, wrong calls with 2', async () => {
  const dir = await siteApp('phone', { video: false, stills: 1 });
  const sl = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/sl-site.mjs', import.meta.url)), ...args, '--dir', dir], { encoding: 'utf8' });
  assert.equal(sl('show').status, 1);
  const built = JSON.parse(sl('build').stdout);
  assert.match(built.notes.join(), /not reviewed by a lawyer/);
  assert.equal(JSON.parse(sl('show').stdout).next, 'sl-site check');
  const live = sl('live');
  assert.equal(live.status, 1);
  assert.match(live.stderr, /^sl-site: nothing called/);
  for (const wrong of [['learnings', 'nothing'], ['stats', '--since', 'soon'], ['domain-buy'], ['fly']]) assert.equal(sl(...wrong).status, 2, wrong.join(' '));
  assert.equal(JSON.parse(sl('domains').stdout).options[0].available, null);
});
