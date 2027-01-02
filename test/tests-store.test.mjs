// Store page tests: what may be tested, the owner's OK, and the calls to Apple, against a stand-in that
// answers as its documentation says.
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { markAsk, readAsk } from '../lib/desk.mjs';
import { list } from '../lib/learnings.mjs';
import { add } from '../lib/library.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { RemoteError } from '../lib/remote.mjs';
import { addDays, putNumbers } from '../lib/stats.mjs';
import { load } from '../lib/tests/book.mjs';
import { dailyCheck } from '../lib/tests/check.mjs';
import { askStore, byHand, startStore, stopStore, storeResults } from '../lib/tests/store.mjs';
import { appFolder } from './fixtures/tests/app.mjs';
import { makePng, tmpDir } from './helpers.mjs';

const TODAY = '2027-01-04';
const root = tmpDir();
const pics = tmpDir();
const SHOTS = [await makePng(path.join(pics, 'a.png'), { w: 1320, h: 2868, bg: '#204060' }), await makePng(path.join(pics, 'b.png'), { w: 1320, h: 2868, bg: '#602040' })];

function app(options) {
  const dir = appFolder(options);
  const ids = SHOTS.map((file, i) => add(dir, { file, kind: 'still', scene: `s${i}`, size: '1320x2868', interface: 'off', run: '2027-01-01-a' }).id);
  return { dir, ids, profile: loadProfile(dir) };
}
const idea = (ids, more = {}) => ({
  store: 'apple', element: 'screenshots', title: 'Harvest first', why: 'the harvest is what players like', risk: 'fewer people may download it',
  lift: { to: 0.3 }, baseline: { value: 0.2 }, visitorsPerWeek: 3500, variants: [{ name: 'harvest', pictures: ids }], ...more,
});

// Apple's answers, and what it was sent.
function apple({ open = [], drafts = [], items = 1, failOn } = {}) {
  const a = { sent: [], state: 'PREPARE_FOR_SUBMISSION', n: 0, failOn, uploaded: new Set() };
  const body = (data) => ({ body: { data } });
  a.net = {
    apple: {
      get: async (address) => {
        const { pathname } = new URL(address);
        if (pathname === '/v1/apps') return body([{ id: 'app' }]);
        if (pathname.endsWith('/appStoreVersionExperimentsV2')) return body(open);
        if (pathname.endsWith('/reviewSubmissions')) return body(drafts);
        if (pathname.endsWith('/items')) return body(Array(items).fill({}));
        if (pathname.endsWith('/assetLibrary')) return body({ id: 'lib' });
        if (pathname === '/v1/appAssetLibraryRefData') {
          return body([{ attributes: {
            imageSpecs: [{ specId: 's1', dimensions: { minWidth: 1320, maxWidth: 1320, minHeight: 2868, maxHeight: 2868 } }],
            features: [{ featureId: 'PRODUCT_PAGE_OPTIMIZATIONS', placementPolicies: [{ placementType: 'APP_SCREENSHOT', groupLimits: [{ groupIds: ['BIG_PHONE', 'OLD_PHONE'], maxCount: 10 }] }] }],
            placementTypes: [{ placementTypeId: 'APP_SCREENSHOT', specMappings: [{ placementGroupId: 'BIG_PHONE', specs: ['s1'] }, { placementGroupId: 'OLD_PHONE', specs: ['s1'] }, { placementGroupId: 'ADS', specs: ['s1'] }] }],
            placementProfileGroups: [{ placementProfileGroupId: 'BIG_PHONE', displayClassId: 'IPHONE_DYNAMIC_ISLAND_LARGE_DISPLAY' }, { placementProfileGroupId: 'OLD_PHONE', displayClassId: 'IPHONE_FACE_ID_LARGE_DISPLAY' }],
          } }]);
        }
        const image = /appAssetLibraryImages\/(.+)/.exec(pathname)?.[1];
        if (image) return body({ attributes: a.uploaded.has(image) ? { state: 'COMPLETE' } : { state: 'AWAITING_UPLOAD', uploadOperations: [{ method: 'PUT', url: 'https://store-1.blobstore.apple.com/x', offset: 0, length: 20, requestHeaders: [{ name: 'Content-Type', value: 'image/png' }] }] } });
        return body({ attributes: { state: a.state, reviewRequired: true } });
      },
      send: async (method, address, given) => {
        const { pathname } = new URL(address);
        if (a.failOn && pathname.includes(a.failOn.on)) {
          const { error } = a.failOn;
          a.failOn = null;
          throw error;
        }
        a.sent.push({ method, pathname, body: given });
        if (pathname.includes('appAssetLibraryImages/')) a.uploaded.add(pathname.split('/').at(-1));
        if (given.data.attributes?.submitted) a.state = 'WAITING_FOR_REVIEW';
        if (given.data.attributes?.started === false) a.state = 'STOPPED';
        a.n += 1;
        return body({ id: `id-${a.n}` });
      },
    },
    upload: { send: async (method, url, bytes, { headers }) => a.sent.push({ method, pathname: 'upload', bytes: bytes.length, headers }) },
  };
  a.count = (part) => a.sent.filter((s) => s.pathname.endsWith(part)).length;
  return a;
}

async function approved(options, more) {
  const made = app(options);
  const { id } = await askStore(made.dir, made.profile, idea(made.ids, more), { today: TODAY, root });
  markAsk(made.dir, `tests.start.${id}`, { state: 'ok' });
  return { ...made, id };
}

test('what a store cannot split is sent to the before-and-after route', async () => {
  const { dir, ids, profile } = app();
  const ask = (more) => askStore(dir, profile, idea(ids, more), { today: TODAY, root });
  for (const element of ['name', 'subtitle', 'keywords', 'description', 'feature-graphic']) await assert.rejects(ask({ element }), /before-after/);
  await assert.rejects(ask({ store: 'play', element: 'title' }), /before-after/);
  await assert.rejects(ask({ variants: ['a', 'b', 'c', 'd'].map((name) => ({ name, pictures: ids })) }), /1 to 3/);
  await assert.rejects(ask({ store: 'play', variants: ['a', 'b', 'c'].map((name) => ({ name, pictures: ids })) }), /1 to 2/);
  await assert.rejects(ask({ element: 'icon', variants: [{ name: 'red', pictures: ids }] }), /inside the version on sale/);
  await assert.rejects(ask({ variants: [{ name: 'x', pictures: ['../../etc/passwd'] }] }), /no picture/);
  await assert.rejects(ask({ store: 'play', element: 'short-description', variants: [{ name: 'x', text: 'y'.repeat(81) }] }), /limit is 80/);
  const small = await makePng(path.join(dir, 'store/library/small.png'), { w: 100, h: 200 });
  await assert.rejects(ask({ variants: [{ name: 'x', pictures: [path.relative(path.join(dir, 'store'), small)] }] }), /100x200/);
});

test('the question shows the pictures, and that the OK covers Apple\'s review', async () => {
  const { dir, ids, profile } = app();
  const { id } = await askStore(dir, profile, idea(ids), { today: TODAY, root });
  const ask = readAsk(dir, `tests.start.${id}`);
  assert.equal(ask.media.length, 2);
  const facts = Object.fromEntries(ask.facts.map((f) => [f.label, f.value]));
  assert.match(facts['Your OK also covers'], /Apple for review/);
  assert.match(facts['Cannot be undone'], /again/);
  await assert.rejects(startStore(dir, profile, id, { today: TODAY }), /not approved/);
});

test('visits to the page stand in for Apple\'s impressions only as an assumption', async () => {
  const { dir, ids, profile } = app();
  const stats = tmpDir();
  for (let i = 1; i <= 28; i += 1) putNumbers('sample-app', addDays(TODAY, -i), [['page.views', 500], ['page.buyers', 100]].map(([metric, value]) => ({ metric, value, dims: { store: 'apple' }, source: 'test', asOf: TODAY })), { root: stats });
  const bare = { baseline: undefined, visitorsPerWeek: undefined };
  const { plan } = await askStore(dir, profile, idea(ids, bare), { today: TODAY, root: stats });
  assert.equal(plan.baseline.value, 0.2);
  assert.equal(plan.assumed.length, 2);
  await assert.rejects(askStore(dir, profile, idea(ids, bare), { today: TODAY, root }), /ask the owner/);
});

test('a rehearsal without recordings writes every call, and sends none', async () => {
  const { dir, profile, id } = await approved();
  const went = await startStore(dir, profile, id, { today: TODAY });
  const { requests } = JSON.parse(readFileSync(went.wouldSend, 'utf8'));
  const urls = requests.map((r) => `${r.method} ${new URL(r.url).pathname}`);
  assert.equal(urls[0], 'POST /v2/appStoreVersionExperiments');
  assert.equal(requests[0].body.data.attributes.trafficProportion, 50);
  assert.equal(urls.filter((u) => u === 'POST /v1/appAssetLibraryPlacements').length, 2);
  assert.ok(urls.includes('POST /v1/reviewSubmissionItems'));
  assert.deepEqual(requests.at(-1).body.data.attributes, { started: true });
  assert.equal(load(dir, id).phase, 'running');
});

test('live: sent for review once, started only when Apple accepted it', async () => {
  const { dir, profile, id } = await approved({ live: true });
  const a = apple();
  const first = await startStore(dir, profile, id, { today: TODAY, net: a.net });
  assert.equal(first.state, 'WAITING_FOR_REVIEW');
  assert.equal(load(dir, id).phase, 'sending');
  const placed = a.sent.filter((s) => s.pathname.endsWith('Placements'));
  assert.deepEqual(placed.map((p) => p.body.data.attributes.placementGroup), ['BIG_PHONE', 'BIG_PHONE']);
  const sentUp = a.sent.filter((s) => s.pathname === 'upload');
  assert.equal(sentUp.length, 2);
  assert.ok(!('authorization' in sentUp[0].headers), 'the sign-in does not go to the upload address');
  const before = a.sent.length;
  await dailyCheck(dir, profile, { today: addDays(TODAY, 1), net: a.net });
  assert.equal(a.sent.length, before, 'nothing is sent twice while Apple looks');
  a.state = 'ACCEPTED';
  await dailyCheck(dir, profile, { today: addDays(TODAY, 2), net: a.net });
  assert.equal(a.sent.length, before + 1);
  assert.deepEqual(a.sent.at(-1).body.data.attributes, { started: true });
  const round = load(dir, id);
  assert.equal(round.phase, 'running');
  assert.equal(round.data.plan.start, addDays(TODAY, 2));
});

test('live: a refusal can be tried again, a lost answer cannot, and nothing is made twice', async () => {
  const one = await approved({ live: true });
  const a = apple({ failOn: { on: 'appAssetLibraryPlacements', error: new RemoteError('answered 409', { status: 409, body: { errors: [{ detail: 'not now' }] } }) } });
  await assert.rejects(startStore(one.dir, one.profile, one.id, { today: TODAY, net: a.net }), /not now/);
  await startStore(one.dir, one.profile, one.id, { today: TODAY, net: a.net });
  assert.equal(a.count('appStoreVersionExperiments'), 1);
  assert.equal(a.count('appAssetLibraryImages'), 2);
  assert.equal(a.count('reviewSubmissions'), 1);

  const two = await approved({ live: true });
  const b = apple({ failOn: { on: 'reviewSubmissionItems', error: new RemoteError('failed (ETIMEDOUT)') } });
  await assert.rejects(startStore(two.dir, two.profile, two.id, { today: TODAY, net: b.net }), /ETIMEDOUT/);
  await assert.rejects(startStore(two.dir, two.profile, two.id, { today: TODAY, net: b.net }), /check by hand/);
  assert.equal(b.count('reviewSubmissionItems'), 0);
});

test('live: another test, or the owner\'s own unsent submission, stops it', async () => {
  const one = await approved({ live: true });
  const a = apple({ open: [{ attributes: { name: 'Older test' } }] });
  await assert.rejects(startStore(one.dir, one.profile, one.id, { today: TODAY, net: a.net }), /Older test/);
  assert.equal(a.sent.length, 0);
  const two = await approved({ live: true });
  const b = apple({ drafts: [{ id: 'x' }] });
  await assert.rejects(startStore(two.dir, two.profile, two.id, { today: TODAY, net: b.net }), /other things/);
  assert.ok(!b.sent.some((s) => s.body?.data.attributes?.submitted));
  const three = await approved({ live: true });
  const c = apple({ items: 2 });
  await assert.rejects(startStore(three.dir, three.profile, three.id, { today: TODAY, net: c.net }), /more than this test/);
  assert.ok(!c.sent.some((s) => s.body?.data.attributes?.submitted));
});

test('results are typed over, and a harmful test is stopped at Apple', async () => {
  const { dir, profile, id } = await approved({ live: true });
  const a = apple();
  await startStore(dir, profile, id, { today: TODAY, net: a.net });
  a.state = 'ACCEPTED';
  await startStore(dir, profile, id, { today: TODAY, net: a.net });
  const hand = (day, original, harvest) => storeResults(dir, profile, id, { through: addDays(TODAY, day), groups: { original: { visitors: original[0], conversions: original[1] }, harvest: { visitors: harvest[0], conversions: harvest[1] } } }, { today: addDays(TODAY, day), net: a.net });
  await assert.rejects(storeResults(dir, profile, id, { through: '2027-03-01', groups: {} }, { today: TODAY }), /has not been yet/);
  await assert.rejects(hand(1, [100, 20], [undefined, 3]), /missing/);
  assert.equal((await hand(2, [200, 40], [200, 42])).level, 'ok');
  const bad = await hand(4, [400, 100], [400, 40]);
  assert.match(bad.say, /harm/);
  assert.deepEqual(a.sent.at(-1).body.data.attributes, { started: false });
  assert.equal(load(dir, id).phase, 'done');
  assert.equal(list(dir, 'store')[0].sureness, 'split-test');
});

test('a winner is not applied by a script', async () => {
  const { dir, profile, id } = await approved();
  await startStore(dir, profile, id, { today: TODAY });
  const day = addDays(TODAY, 10);
  const won = await storeResults(dir, profile, id, { through: day, groups: { original: { visitors: 2000, conversions: 400 }, harvest: { visitors: 2010, conversions: 620 } }, storeSays: '98% confidence' }, { today: day });
  assert.match(won.say, /owner's own press/);
  assert.equal(load(dir, id).phase, 'running');
  byHand(dir, profile, id, 'applied', { on: day, today: day });
  assert.equal(load(dir, id).data.ended.why, '"harvest" was made the store page');
});

test('Play: the form is prepared, and the owner\'s hands start and stop it', async () => {
  const { dir, ids, profile } = app();
  await assert.rejects(askStore(dir, profile, idea(ids, { store: 'play' }), { today: TODAY, root }), /fits no screenshot size/);
  const text = { store: 'play', element: 'short-description', variants: [{ name: 'calm', text: 'Plant, water and harvest at your own pace.' }] };
  const { id } = await askStore(dir, profile, idea(ids, text), { today: TODAY, root });
  assert.throws(() => byHand(dir, profile, id, 'started', { on: TODAY, today: TODAY }), /asked/);
  markAsk(dir, `tests.start.${id}`, { state: 'ok' });
  const went = await startStore(dir, profile, id, { today: TODAY });
  const form = JSON.parse(readFileSync(went.form, 'utf8'));
  assert.equal(form.audiencePercent, 50);
  assert.equal(form.variants[0].text, text.variants[0].text);
  assert.equal(form.rehearsal, true);
  byHand(dir, profile, id, 'started', { on: TODAY, today: TODAY });
  await assert.rejects(stopStore(dir, profile, id, { why: 'x', today: TODAY }), /Play Console/);
  const [asks] = (await dailyCheck(dir, profile, { today: addDays(TODAY, 8) })).tests;
  assert.match(asks.say, /type over the numbers/);
  byHand(dir, profile, id, 'stopped', { on: TODAY, today: TODAY });
  assert.equal(load(dir, id).phase, 'done');
});

test('a rehearsal can answer from recordings, and stops where Apple would make it wait', async () => {
  const { dir, profile, id } = await approved({}, { element: 'icon', variants: [{ name: 'red', iconName: 'IconRed' }] });
  copyFileSync(fileURLToPath(new URL('./fixtures/tests/apple-icon.json', import.meta.url)), path.join(dir, 'store/fixture-tests.json'));
  const went = await startStore(dir, profile, id, { today: TODAY });
  assert.equal(went.state, 'IN_REVIEW');
  const { requests } = JSON.parse(readFileSync(went.wouldSend, 'utf8'));
  assert.equal(requests.find((r) => r.url.endsWith('Treatments')).body.data.attributes.appIconName, 'IconRed');
  assert.ok(!requests.some((r) => r.body.data.attributes?.started));
  assert.equal(load(dir, id).phase, 'sending');
});

test('live: a read that fails leaves the step free', async () => {
  const { dir, profile, id } = await approved({ live: true });
  const a = apple();
  const { get } = a.net.apple;
  let failed = false;
  a.net.apple.get = async (url) => {
    if (!failed && url.includes('ExperimentsV2')) {
      failed = true;
      throw new RemoteError('failed (ETIMEDOUT)');
    }
    return get(url);
  };
  await assert.rejects(startStore(dir, profile, id, { today: TODAY, net: a.net }), /ETIMEDOUT/);
  assert.equal((await startStore(dir, profile, id, { today: TODAY, net: a.net })).state, 'WAITING_FOR_REVIEW');
});

test('a day that has not been yet is not taken, and the same title on the other store is another test', async () => {
  const { dir, ids, profile } = app();
  const text = { element: 'short-description', title: 'Same name', variants: [{ name: 'calm', text: 'Plant, water and relax' }] };
  const play = await askStore(dir, profile, { ...idea(ids), ...text, store: 'play' }, { today: TODAY, root });
  const first = await askStore(dir, profile, idea(ids, { title: 'Same name' }), { today: TODAY, root });
  assert.equal(load(dir, play.id).phase, 'asked');
  markAsk(dir, `tests.start.${play.id}`, { state: 'ok' });
  await startStore(dir, profile, play.id, { today: TODAY });
  assert.throws(() => byHand(dir, profile, play.id, 'started', { on: addDays(TODAY, 1), today: TODAY }), /has not been yet/);
  const second = await askStore(dir, profile, idea(ids, { title: 'Same name', risk: 'another risk' }), { today: TODAY, root });
  assert.equal(load(dir, first.id).data.ended.why, 'planned again');
  assert.equal(readAsk(dir, `tests.start.${first.id}`), null);
  assert.equal(load(dir, second.id).phase, 'asked');
});

test('live: a test that Apple ended by itself is taken as ended, without another request', async () => {
  const { dir, profile, id } = await approved({ live: true });
  const a = apple();
  await startStore(dir, profile, id, { today: TODAY, net: a.net });
  a.state = 'ACCEPTED';
  await startStore(dir, profile, id, { today: TODAY, net: a.net });
  a.state = 'COMPLETED';
  const before = a.sent.length;
  assert.equal((await stopStore(dir, profile, id, { why: 'over', today: TODAY, net: a.net })).atApple, 'COMPLETED');
  assert.equal(a.sent.length, before);
  assert.equal(load(dir, id).phase, 'done');
});
