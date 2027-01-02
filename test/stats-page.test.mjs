// What the page shows, the files behind it, the imports and the command.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { putNumbers, readNumbers, total, writeApps } from '../lib/stats.mjs';
import { checkView } from '../lib/stats/check.mjs';
import { makeDemo } from '../lib/stats/demo.mjs';
import { day, number, table, textOf, unzip } from '../lib/stats/files.mjs';
import { importAds } from '../lib/stats/import.mjs';
import { compare } from '../lib/stats/learn.mjs';
import { renderPage } from '../lib/stats/page.mjs';
import { makeReader, zip } from '../lib/stats/reader.mjs';
import { writeSchedule } from '../lib/stats/schedule.mjs';
import { serve } from '../lib/stats/serve.mjs';
import { saveState } from '../lib/stats/state.mjs';
import { buildView, marker, readPanel } from '../lib/stats/view.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const today = '2026-12-10';
const now = new Date('2026-12-10T18:00:00Z');
const asOf = now.toISOString();
const n = (metric, value, dims = {}, source = 'test') => ({ metric, value, dims, source, asOf });

test('the files: UTF-16, packed zips, quoted cells, and numbers that are not guessed at', () => {
  assert.equal(textOf(Buffer.from('\uFEFFa,b', 'utf16le')), 'a,b');
  assert.equal(textOf(Buffer.from('\uFEFFa,b')), 'a,b');
  assert.equal(unzip(zip({ 'a.csv': 'x' }))[0].bytes.toString(), 'x');
  const packed = zip({ 'a.csv': 'y'.repeat(50) });
  const small = deflateRawSync(Buffer.from('y'.repeat(50)));
  const real = Buffer.concat([packed.subarray(0, 35), small, packed.subarray(85)]);
  const at = 35 + small.length;
  real.writeUInt16LE(8, at + 10);
  real.writeUInt32LE(small.length, at + 20);
  real.writeUInt32LE(at, real.length - 6);
  assert.equal(unzip(real)[0].bytes.toString(), 'y'.repeat(50));
  assert.throws(() => unzip(Buffer.from('no')), /not a zip/);
  assert.deepEqual(table('A, b \n"1,5","say ""hi""\nthere"\n', { columns: { a: 'a', b: ['x', 'B'] } }), [{ a: '1,5', b: 'say "hi"\nthere' }]);
  assert.deepEqual(['1,234.50', '12,50', '', 'NA', '-3', '1.234,50'].map(number), [1234.5, null, null, null, -3, null]);
  assert.deepEqual([day('Nov 30, 2016'), day('11/30/2016'), day('11/30/2016', { us: true }), day('2026-02-30')], ['2016-11-30', null, '2016-11-30', null]);
});

test('a question with a body goes only to the addresses that only read, and as what it is', async () => {
  const sent = [];
  const api = makeReader({ hosts: ['api.ads.apple.com'], fetchImpl: async (url, o) => { sent.push([o.method, o.body]); return Response.json({}); } });
  await api.query('https://api.ads.apple.com/v1/reports/apps/campaigns/query', { a: 1 });
  assert.deepEqual(sent, [['POST', '{"a":1}']]);
  await assert.rejects(api.query('https://api.ads.apple.com/v1/campaigns', {}), /changes nothing/);
  await assert.rejects(api.query('https://api.ads.apple.com/v1/campaigns?x=/v1/reports/apps/campaigns/query', {}), /changes nothing/);
  assert.equal(sent.length, 1);
});

// one app on both stores; sales read for 8 and 9 December, Play never
function small() {
  const root = tmpDir();
  writeApps([{ key: 'a', name: 'A <script>alert(1)</script>', apple: { id: '1' }, play: { packageName: 'p' } }], { root });
  saveState(root, { steps: { 'appstore/sales': { source: 'appstore', label: 'Sales', covered: ['2026-12-08', '2026-12-09'], firstTry: asOf, lastTry: asOf, lastOk: asOf, error: null, notes: [] } } });
  return root;
}

test('read and nothing there is 0; never read is "no data yet"', () => {
  const root = small();
  const view = buildView(root, { today, now });
  const [apple, play] = view.apps[0].stores;
  assert.equal(apple.units.week.value, 0);
  assert.equal(apple.units.week.to, '2026-12-09');
  assert.equal(play.units.week, null);
  assert.equal(apple.views.week, null);
  assert.deepEqual(view.apps[0].totals.units.week, { value: 0, missing: ['play'] });
  const html = renderPage(view);
  assert.match(html, /no data yet/);
  assert.match(html, /without Google Play/);
  assert.equal(buildView(tmpDir(), { today, now }).apps.length, 0);
  assert.match(renderPage(buildView(tmpDir(), { today, now })), /No source is switched on/);
});

test('periods end on the newest day a store has given, and currencies are never added', () => {
  const root = small();
  putNumbers('a', '2026-12-02', [n('sales.units', 5, { store: 'apple' })], { root });
  putNumbers('a', '2026-12-03', [n('sales.units', 2, { store: 'apple' }), n('sales.proceeds', 4, { store: 'apple', currency: 'USD' }), n('sales.proceeds', 7, { store: 'apple', currency: 'EUR' })], { root });
  const [app] = buildView(root, { today, now }).apps;
  assert.deepEqual([app.stores[0].units.week.value, app.stores[0].units.month.value], [2, 7]);
  assert.deepEqual(app.stores[0].proceeds.map((c) => [c.currency, c.all.value]), [['EUR', 7], ['USD', 4]]);
  assert.equal(app.stores[0].units.week.unread, 4);
  assert.match(renderPage(buildView(root, { today, now })), /4 days missing/);
  // a day nobody read is a gap in the trend, a day read without sales is 0
  assert.deepEqual(app.trend.slice(-4).map((d) => d.value), [null, null, 0, 0]);
});

test('a report about one app says nothing of another: its days are not zeros elsewhere', () => {
  const root = small();
  const step = (label) => ({ source: 'x', label, covered: ['2026-12-08', '2026-12-09'], firstTry: asOf, lastTry: asOf, lastOk: asOf, error: null, notes: [] });
  saveState(root, { steps: { 'appstore/pages': step('Page views'), 'play/installs': step('Installs'), 'play/pages': step('Page views') } });
  const [apple, play] = buildView(root, { today, now }).apps[0].stores;
  assert.deepEqual([apple.views.week, play.views.week, play.downloads.week], [null, null, null]);
});

test('the trend ends where every store has reported, so that the later store makes no dip', () => {
  const root = small();
  putNumbers('a', '2026-12-08', [n('sales.units', 3, { store: 'play' }), n('sales.units', 1, { store: 'apple' })], { root });
  putNumbers('a', '2026-12-09', [n('sales.units', 1, { store: 'apple' })], { root });
  const { trend } = buildView(root, { today, now }).apps[0];
  assert.deepEqual(trend.at(-1), { date: '2026-12-08', value: 4 });
});

test('cost per buyer: under, near, over, and no mark when it cannot be compared', () => {
  const even = { currency: 'USD', low: { net: 2.09 }, high: { net: 2.54 } };
  assert.deepEqual([2.09, 2.1, 2.54, 2.55].map((c) => marker(c, 'USD', even)), ['under', 'near', 'near', 'over']);
  assert.deepEqual([marker(1, 'EUR', even), marker(1, 'USD', null)], [null, null]);
});

test('ads: buyers by tag where the platform cannot count, and the ad that brought nobody is the worst', () => {
  const root = small();
  const ad = (platform, name, more = {}) => ({ platform, campaign: 'C', ad: name, ...more });
  putNumbers('a', '2026-12-08', [
    n('ads.spend', 10, ad('meta', 'one', { currency: 'USD' })), n('ads.clicks', 5, ad('meta', 'one')), n('ads.spend', 4, ad('meta', 'two', { currency: 'USD' })),
    n('tagged.buyers', 5, { store: 'apple', campaign: 'One' }), n('tagged.buyers', 9, { store: 'apple', campaign: 'newsletter' }),
    n('ads.spend', 3, ad('reddit', 'x', { currency: 'USD' })), n('ads.buyers', 0, ad('reddit', 'x')), n('sales.units', 10, { store: 'apple' }),
  ], { root });
  const { ads, blended } = buildView(root, { today, now }).apps[0];
  const meta = ads.platforms.find((p) => p.platform === 'meta');
  assert.deepEqual([meta.month[0].buyers.value, meta.month[0].cost], [5, 2.8]);
  assert.equal(meta.each.find((a) => a.name === 'two').buyers, null);
  assert.deepEqual([ads.best.name, ads.worst.name, ads.worst.cost], ['one', 'x', null]);
  assert.equal(ads.total.month[0].value, 17);
  // Google Play was never read, so "all sales" is not known
  assert.equal(blended, null);
});

test('the check finds a shown sum that is not the sum of its parts, and a day told twice', () => {
  const root = small();
  putNumbers('a', '2026-12-08', [n('sales.units', 3, { store: 'apple' })], { root });
  const view = buildView(root, { today, now });
  assert.equal(checkView(view, root).ok, true);
  view.apps[0].stores[0].units.week.value = 4;
  assert.match(checkView(view, root).wrong.join('\n'), /units, week: shown 4, the parts make 3/);
  putNumbers('a', '2026-12-08', [n('sales.units', 3, { store: 'apple' }, 'other')], { root });
  assert.match(checkView(buildView(root, { today, now }), root).wrong.join(), /comes from both "test" and "other"/);
});

test('the demo: every sum holds, nothing is loaded or run, and the copy for elsewhere names no path', () => {
  const root = path.join(tmpDir(), 'demo');
  makeDemo(root, { today, now });
  const view = buildView(root, { today, now });
  const result = checkView(view, root);
  assert.deepEqual(result.wrong, []);
  assert.ok(result.checked > 80);
  view.sources[0].error = `cannot read ${root}/x.json`;
  view.apps[0].learnings = [{ section: 'store', started: null, now: null, latest: [{ date: today, seen: `see /${'home'}/someone/game/shot.png`, numbers: {}, source: 's', concluded: 'c', sureness: 'pattern', changed: '' }] }];
  const html = renderPage(view);
  const copy = renderPage(view, { publishable: true });
  for (const page of [html, copy]) {
    assert.doesNotMatch(page, /<script|javascript:|\son\w+=|src=|@import|url\(/i);
    assert.match(page, /Made-up numbers/);
  }
  assert.match(html, /Learnings|under break-even/);
  assert.doesNotMatch(copy, /\/home\/|\/tmp\/|cannot read/);
  assert.ok(!copy.includes(root));
  assert.throws(() => makeDemo(root, { today, now }), /not empty/);
});

test('all text is escaped', () => {
  const root = small();
  mkdirSync(path.join(root, 'a'), { recursive: true });
  writeFileSync(path.join(root, 'a', 'reviews.json'), JSON.stringify([{ store: 'apple', id: '1', at: asOf, stars: 9, title: '"><img src=x onerror=alert(1)>', text: '</style><b>', from: 'US' }]));
  putNumbers('a', '2026-12-08', [n('ads.spend', 1, { platform: 'reddit', campaign: '<i>x</i>', currency: 'USD' }), n('post.views', 3, { channel: '<u>', post: '<s>' })], { root });
  const html = renderPage(buildView(root, { today, now }));
  assert.doesNotMatch(html, /<img|<script|<\/style><b>|<i>|<u>|<s>/);
});

test('panels of other parts: no file is no panel, a broken one is said', () => {
  const dir = tmpDir();
  assert.equal(readPanel(path.join(dir, 'none.json')), null);
  const file = path.join(dir, 'p.json');
  writeFileSync(file, '{');
  assert.match(readPanel(file).problem, /cannot be read/);
  writeFileSync(file, JSON.stringify([{ title: 'a', level: 'ok' }, { title: 'b', value: 3, level: 'late' }, { nothing: 1 }, { title: 'c', level: 'x' }, { title: 'd', value: 'not known', level: 'soon', known: false }]));
  const panel = readPanel(file);
  assert.deepEqual(panel.rows.map((r) => [r.title, r.value, r.level]), [['b', '3', 'late'], ['c', '', null], ['d', 'not known', null], ['a', '', 'ok']]);
  assert.match(panel.problem, /1 entries/);
});

function exported(text) {
  const file = path.join(tmpDir(), 'export.csv');
  writeFileSync(file, text);
  return file;
}

test('import: title lines and totals are left out, campaigns find their app, and a second import adds nothing', () => {
  const root = small();
  writeApps([{ key: 'boats', name: 'Paper Boats' }, { key: 'b', name: 'Other' }], { root });
  const file = exported('\uFEFFCampaign report\n"December 1, 2026 - December 2, 2026"\nDay,Campaign,Currency code,Cost,Impr.,Clicks,Conversions\n2026-12-01,Paper Boats US,USD,"1,234.50",100,7,2.5\n2026-12-02,Brand,USD,2.00,10,1,0\nTotal: Campaigns, --, --,1236.50,110,8,2.5\n');
  for (let i = 0; i < 2; i += 1) assert.deepEqual(importAds(root, 'google-ads', file, { now }).unmatched, ['Brand']);
  assert.equal(total('boats', 'ads.spend', { root, dims: { platform: 'google-ads', currency: 'USD' } }).value, 1234.5);
  assert.equal(total('boats', 'ads.buyers', { root }).value, 2.5);
  assert.equal(readNumbers('unmatched-ads', { root, metric: 'ads.spend' }).length, 1);
  // another campaign's file of the same day leaves the first alone; naming the app moves the loose one
  importAds(root, 'google-ads', exported('Day,Campaign,Currency code,Cost\n2026-12-02,Brand,USD,2.00\n'), { app: 'b', now });
  assert.equal(readNumbers('unmatched-ads', { root }).length, 0);
  assert.equal(total('boats', 'ads.spend', { root, dims: { currency: 'USD' } }).value, 1234.5);
});

test('import: what is unclear is refused before anything is written', () => {
  const root = small();
  const tries = [
    ['Date,Campaign name,Cost\n2026-12-01,X,1.00\n', /names no currency/],
    ['Date,Campaign name,Cost,Currency\n01/02/2026,X,1.00,USD\n', /not a clear date/],
    ['Date,Campaign name,Cost,Currency\n2026-12-01,X,1.00,USD\n2026-12-01,X,"12,50",USD\n', /not a clear amount/],
    ['Campaign name,Cost,Currency\nX,1.00,USD\n', /no header line with a day/],
  ];
  for (const [text, why] of tries) assert.throws(() => importAds(root, 'tiktok', exported(text), { now }), why);
  assert.throws(() => importAds(root, 'tiktok', exported('x'), { app: 'zz', now }), /no app "zz"/);
  assert.ok(!existsSync(path.join(root, 'unmatched-ads')));
});

test('before and after a change: too few buyers is said to be only a pattern', () => {
  const root = small();
  for (const [date, buyers] of [['2026-11-20', 40], ['2026-11-25', 99], ['2026-11-30', 8]]) putNumbers('a', date, [n('page.views', 400, { store: 'apple' }), n('page.buyers', buyers, { store: 'apple' })], { root });
  const result = compare(root, { key: 'a', name: 'A' }, { changed: '2026-11-25', today });
  assert.deepEqual([result.proposed.numbers.before.apple.share, result.proposed.numbers.after.apple.share, result.proposed.sureness], ['10.0%', '2.0%', 'pattern']);
  assert.throws(() => compare(root, { key: 'a', name: 'A' }, { changed: '2026-06-01', today }), /no page views/);
});

test('the schedule is written, never loaded, and its paths survive odd names', () => {
  const root = path.join(tmpDir(), "it's <here> & there");
  const made = writeSchedule({ root, script: '/x/sl-stats.mjs', node: '/x/node', at: '7:05' });
  const text = readFileSync(made.written, 'utf8');
  assert.match(text, /<integer>7<\/integer><key>Minute<\/key><integer>5<\/integer>/);
  assert.match(text, /it's &lt;here&gt; &amp; there/);
  assert.equal(made.loaded, false);
  assert.match(made.install, /launchctl bootstrap/);
  assert.throws(() => writeSchedule({ root, script: 'x', at: '25:00' }), /not a time/);
});

test('the local address answers only to its own name, and only to looking', async () => {
  const site = await serve(() => '<p>hi</p>', { port: 0 });
  const ask = (method, host) => new Promise((resolve, reject) => {
    http.request(site.url, { method, headers: host ? { host } : {} }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
  });
  assert.deepEqual([await ask('GET'), await ask('GET', 'evil.example'), await ask('POST')], [200, 403, 405]);
  await site.close();
});

test('the command: a whole rehearsal in a folder of its own, and plain refusals', () => {
  const root = tmpDir();
  const sl = (...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'sl-stats.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, STORELAUNCH_REGISTRY: path.join(root, 'projects.json') } });
    return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
  };
  const answers = path.join(ROOT, 'test', 'fixtures', 'stats', 'answers.json');
  writeFileSync(path.join(root, 'config.json'), readFileSync(path.join(ROOT, 'test', 'fixtures', 'stats', 'config.json')));
  const run = sl('collect', '--root', root, '--recorded', answers, '--today', today, '--page');
  assert.equal(run.code, 0, run.err);
  assert.equal(run.out.apps, 3);
  assert.match(readFileSync(run.out.page.file, 'utf8'), /Paid One/);
  assert.equal(sl('check', '--root', root).code, 0);
  assert.equal(sl('apps', '--known', '--root', root).out.apps.length, 3);
  assert.equal(sl('collect', '--recorded', answers).code, 2);
  assert.equal(sl('schedule').code, 2);
  const empty = tmpDir();
  assert.match(sl('collect', '--root', empty).err, /no source is switched on/);
  assert.deepEqual(readdirSync(empty), []);
});
