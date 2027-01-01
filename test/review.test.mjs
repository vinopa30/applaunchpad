import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemFingerprint, startReview } from '../review/server.mjs';
import { runPaths } from '../lib/paths.mjs';
import { toolPath } from '../lib/validate-video.mjs';
import { makePng, tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'sl-review.mjs');
const RUN = '2027-01-01-a';

// The fixture holds the text files; the media is made here so the repo stays small.
let made;
async function media() {
  const dir = path.join(tmpDir(), 'app');
  cpSync(path.join(ROOT, 'test', 'fixtures', 'run'), dir, { recursive: true });
  const run = runPaths(dir, RUN);
  const assets = JSON.parse(readFileSync(path.join(dir, 'store/listing/assets.json'), 'utf8'));
  for (const { file } of assets.pictures) await makePng(path.join(dir, 'store/listing', file), { w: 320, h: 240 });
  for (const name of ['current', 'a', 'b']) await makePng(path.join(run.iconDir, `${name}.png`), { w: 128, h: 128 });
  execFileSync(toolPath('ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=30:duration=1',
    '-pix_fmt', 'yuv420p', '-y', path.join(run.cutsDir, 'preview-tablet.mp4')]);
  return dir;
}

async function app() {
  made ??= media();
  const dir = path.join(tmpDir(), 'app');
  cpSync(await made, dir, { recursive: true });
  return dir;
}

async function serve(t, dir) {
  const review = await startReview(dir, RUN, { port: 0 });
  t.after(() => review.close());
  return review;
}

// node:http, so that the path and the Host header arrive exactly as written.
function ask(port, { method = 'GET', url, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const data = Buffer.concat(chunks);
        const json = /json/.test(res.headers['content-type'] ?? '') ? JSON.parse(data) : null;
        resolve({ status: res.statusCode, headers: res.headers, data, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const get = (r, url, headers) => ask(r.port, { url, headers });
const post = (r, url, value, headers = {}) => ask(r.port, {
  method: 'POST', url, body: JSON.stringify(value), headers: { 'content-type': 'application/json', ...headers },
});
const view = async (r) => (await get(r, '/api/run')).json;
const items = (v) => v.sections.flatMap((s) => s.groups.flatMap((g) => g.items));
const item = (v, id) => items(v).find((i) => i.id === id);
const saved = (dir) => JSON.parse(readFileSync(runPaths(dir, RUN).decisions, 'utf8'));
const change = (file, edit) => {
  const value = JSON.parse(readFileSync(file, 'utf8'));
  edit(value);
  writeFileSync(file, JSON.stringify(value));
};

async function markAll(r, except = []) {
  await post(r, '/api/icon-choice', { id: 'a' });
  for (const { id } of items(await view(r))) {
    if (except.includes(id)) continue;
    const done = await post(r, '/api/decision', { itemId: id, state: 'ok' });
    assert.equal(done.status, 200, `${id}: ${done.data}`);
  }
}

const IDS = [
  'icon',
  'shots/apple-shot-ipad-13/1', 'shots/apple-shot-ipad-13/2', 'shots/apple-shot-iphone-large/1',
  'shots/play-shot-tablet-10/1', 'shots/play-shot-phone/1', 'shots/play-feature-graphic/1',
  'video/preview-tablet',
  'copy/apple/name', 'copy/apple/subtitle', 'copy/apple/keywords', 'copy/apple/promotionalText',
  'copy/apple/description', 'copy/apple/whatsNew', 'copy/apple/reviewNotes',
  'copy/play/title', 'copy/play/shortDescription', 'copy/play/fullDescription',
  'form/apple/ageRating', 'form/play/dataSafety',
  'price',
];

test('whether the page says rehearsal comes from the profile\'s live gate, not from the run record', async (t) => {
  const dir = await app();
  const file = path.join(dir, 'store/profile.json');
  const profile = JSON.parse(readFileSync(file, 'utf8'));
  // a real app whose owner switched the push on: the page must not call that a rehearsal
  delete profile.sample;
  profile.live = { ...profile.live, push: true };
  writeFileSync(file, JSON.stringify(profile, null, 2));
  const r = await serve(t, dir);
  assert.equal((await view(r)).rehearsal, false);
  // and a sample stays a rehearsal whatever its live block says
  writeFileSync(file, JSON.stringify({ ...profile, sample: true }, null, 2));
  assert.equal((await view(r)).rehearsal, true);
});

test('the run is served with every item in order, main target first', async (t) => {
  const r = await serve(t, await app());
  const v = await view(r);
  assert.equal(v.app, 'Sample App');
  assert.equal(v.run, RUN);
  assert.equal(v.rehearsal, true);
  assert.equal(v.mainTarget, 'tablet');
  assert.deepEqual(v.sections.map((s) => s.id), ['readiness', 'icon', 'shots', 'video', 'copy', 'forms', 'price', 'hand']);
  assert.deepEqual(items(v).map((i) => i.id), IDS);
  assert.deepEqual(v.open, IDS);
  assert.deepEqual([v.marked, v.total, v.canApprove], [0, IDS.length, false]);
  assert.equal(item(v, 'shots/apple-shot-ipad-13/1').why, 'Shows the garden, the core of the game.');
  assert.deepEqual(v.sections.at(-1).lines.map((l) => l.id), ['privacy-link']);
});

test('store text is read from the listing folders, and its why from why.json only', async (t) => {
  const dir = await app();
  change(path.join(runPaths(dir, RUN).dir, 'why.json'), (v) => { v['copy/apple/keywords'] = 'Words buyers search with.'; });
  writeFileSync(path.join(dir, 'store/listing/apple/metadata/en-US/subtitle.txt'), 'Filed by hand\n');
  const v = await view(await serve(t, dir));
  assert.equal(item(v, 'copy/apple/subtitle').text, 'Filed by hand');
  assert.equal(item(v, 'copy/apple/subtitle').why, '');
  assert.equal(item(v, 'copy/apple/keywords').why, 'Words buyers search with.');
  assert.equal(item(v, 'copy/apple/whatsNew').text, '');
  assert.deepEqual(item(v, 'copy/apple/whatsNew').problems, []);
});

test('a blocker that names no store blocks every store', async (t) => {
  const dir = await app();
  change(runPaths(dir, RUN).readiness, (v) => v.lines.push({
    id: 'lookalike', store: null, level: 'BLOCKER', text: 'Store text uses a banned word.',
  }));
  const r = await serve(t, dir);
  const v = await view(r);
  for (const id of ['shots/apple-shot-ipad-13/1', 'copy/apple/name', 'form/play/dataSafety']) {
    assert.match(item(v, id).blockedBy ?? '', /banned word/, id);
  }
  // what belongs to no store is still the owner's to judge
  assert.equal(item(v, 'price').blockedBy, null);
  assert.equal((await post(r, '/api/decision', { itemId: 'copy/apple/name', state: 'ok' })).status, 409);
});

test('a posted choice lands in decisions.json, and null clears it', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  const done = await post(r, '/api/decision', { itemId: 'price', state: 'change', note: 'too high' });
  assert.equal(done.status, 200);
  assert.equal(saved(dir).run, RUN);
  assert.equal(saved(dir).approvedAt, null);
  assert.equal(saved(dir).items.price.state, 'change');
  assert.equal(saved(dir).items.price.note, 'too high');
  await post(r, '/api/decision', { itemId: 'price', state: null });
  assert.deepEqual(saved(dir).items, {});
});

test('a choice for an item the run does not show, or a bad state, is refused', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  assert.equal((await post(r, '/api/decision', { itemId: 'shots/nothing/9', state: 'ok' })).status, 404);
  assert.equal((await post(r, '/api/decision', { itemId: 'price', state: 'fine' })).status, 400);
  assert.equal(existsSync(runPaths(dir, RUN).decisions), false);
});

test('approval is refused while one item is unmarked or marked change, and lists which', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  await markAll(r, ['price', 'copy/play/title']);
  await post(r, '/api/decision', { itemId: 'price', state: 'change', note: 'check' });
  const refused = await post(r, '/api/approve', {});
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.json.open, ['copy/play/title', 'price']);
  assert.equal(saved(dir).approvedAt, null);
});

test('approval is allowed when the rest are ok and one is blocked; a later mark clears it', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  await markAll(r, ['price']);
  await post(r, '/api/decision', { itemId: 'price', state: 'blocked' });
  assert.equal((await view(r)).canApprove, true);
  const done = await post(r, '/api/approve', {});
  assert.equal(done.status, 200);
  assert.match(saved(dir).approvedAt, /^\d{4}-\d\d-\d\dT/);
  await post(r, '/api/decision', { itemId: 'icon', state: 'ok' });
  assert.equal(saved(dir).approvedAt, null);
});

test('the items of a blocked store count as blocked, and are written so at approval', async (t) => {
  const dir = await app();
  change(runPaths(dir, RUN).readiness, (v) => v.lines.push({
    id: 'play-record', store: 'play', level: 'BLOCKER', text: 'There is no Play app record.',
  }));
  const r = await serve(t, dir);
  const v = await view(r);
  const play = IDS.filter((id) => id.includes('play'));
  assert.equal(item(v, 'copy/play/title').state, 'blocked');
  assert.match(item(v, 'copy/play/title').blockedBy, /no Play app record/);
  assert.deepEqual(v.open, IDS.filter((id) => !play.includes(id)));
  assert.equal(v.marked, play.length);
  assert.equal((await post(r, '/api/decision', { itemId: 'copy/play/title', state: 'ok' })).status, 409);
  await markAll(r, play);
  assert.equal((await post(r, '/api/approve', {})).status, 200);
  assert.equal(saved(dir).items['copy/play/title'].state, 'blocked');

  // the blocker goes away: nothing of that store was looked at, so it is open and unapproved again
  change(runPaths(dir, RUN).readiness, (value) => { value.lines = value.lines.filter((l) => l.level !== 'BLOCKER'); });
  const after = await view(r);
  assert.deepEqual(after.open, play);
  assert.equal(after.approvedAt, null);
});

test('a run with nothing to mark cannot be approved', async (t) => {
  const dir = await app();
  const run = runPaths(dir, RUN);
  for (const file of [path.join(dir, 'store/listing/assets.json'), path.join(run.iconDir, 'options.json'), run.cuts,
    run.answers, run.price, run.readiness, path.join(run.dir, 'why.json')]) {
    rmSync(file);
  }
  change(run.run, (value) => { value.answers.stores = []; });
  const r = await serve(t, dir);
  const v = await view(r);
  assert.deepEqual([v.total, v.canApprove], [0, false]);
  assert.equal((await post(r, '/api/approve', {})).status, 409);
});

test('a broken file is an error, not an empty section', async (t) => {
  const dir = await app();
  writeFileSync(runPaths(dir, RUN).price, '{');
  const r = await serve(t, dir);
  const done = await get(r, '/api/run');
  assert.equal(done.status, 500);
  assert.match(done.json.error, /price\.json/);
});

test('the icon needs a choice before it can be ok, and the choice is saved', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  assert.equal((await post(r, '/api/decision', { itemId: 'icon', state: 'ok' })).status, 409);
  assert.equal((await post(r, '/api/icon-choice', { id: 'z' })).status, 404);
  assert.equal((await post(r, '/api/icon-choice', { id: 'current' })).status, 200);
  assert.equal(saved(dir).iconChoice, 'current');
  assert.equal((await post(r, '/api/decision', { itemId: 'icon', state: 'ok' })).status, 200);
});

test('edited copy is written to its listing file, counted, and has to be looked at again', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  const filed = (name) => readFileSync(path.join(dir, 'store/listing', name), 'utf8');
  await post(r, '/api/decision', { itemId: 'copy/apple/keywords', state: 'ok' });
  const done = await post(r, '/api/copy', { store: 'apple', field: 'keywords', text: 'jardín,seeds' });
  assert.equal(done.status, 200);
  assert.deepEqual([done.json.verdict.ok, done.json.verdict.count, done.json.verdict.max, done.json.verdict.unit],
    [true, 13, 100, 'bytes']);
  assert.equal(filed('apple/metadata/en-US/keywords.txt'), 'jardín,seeds\n');
  assert.equal(saved(dir).items['copy/apple/keywords'], undefined);
  await post(r, '/api/copy', { store: 'play', field: 'title', text: 'Sample App' });
  await post(r, '/api/copy', { store: 'play', field: 'shortDescription', text: 'Seeds and rain.' });
  assert.equal(filed('play/en-US/short_description.txt'), 'Seeds and rain.');
  assert.equal(existsSync(path.join(runPaths(dir, RUN).dir, 'copy.json')), false);
  assert.equal((await post(r, '/api/copy', { store: 'apple', field: 'nope', text: 'x' })).status, 404);
});

test('an edit that fails the check is saved, shown with its problems, and cannot be ok', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  await post(r, '/api/decision', { itemId: 'copy/apple/subtitle', state: 'ok' });
  // inside the limit, so only the checker can refuse it
  const done = await post(r, '/api/copy', { store: 'apple', field: 'subtitle', text: 'A game for kids' });
  assert.equal(done.status, 200);
  assert.equal(done.json.verdict.ok, false);
  assert.equal(readFileSync(path.join(dir, 'store/listing/apple/metadata/en-US/subtitle.txt'), 'utf8'), 'A game for kids\n');
  const shown = item(done.json.view, 'copy/apple/subtitle');
  assert.match(shown.problems.join(' '), /for kids/);
  assert.equal(shown.state, null);
  const refused = await post(r, '/api/decision', { itemId: 'copy/apple/subtitle', state: 'ok' });
  assert.equal(refused.status, 409);
  assert.match(refused.json.error, /for kids/);
});

test('the Play icon is part of the icon item: no picture of its own, and remaking it keeps the approval', async (t) => {
  const dir = await app();
  const file = 'play/en-US/images/icon.png';
  const icon = path.join(dir, 'store/listing', file);
  await makePng(icon, { w: 512, h: 512 });
  change(path.join(dir, 'store/listing/assets.json'), (v) => v.pictures.push({ file, slot: 'play-icon' }));
  const r = await serve(t, dir);
  assert.deepEqual(items(await view(r)).map((i) => i.id), IDS);
  assert.ok(!(await view(r)).sections.find((s) => s.id === 'shots').groups.some((g) => g.slot === 'play-icon'));
  await markAll(r);
  assert.equal((await post(r, '/api/approve', {})).status, 200);
  await makePng(icon, { w: 512, h: 512, bg: '#c02020' });
  const after = await view(r);
  assert.ok(after.approvedAt);
  assert.deepEqual(after.open, []);
});

test('a video request for a byte range returns exactly that range with 206', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  const url = item(await view(r), 'video/preview-tablet').files[0].url;
  const whole = readFileSync(path.join(runPaths(dir, RUN).cutsDir, 'preview-tablet.mp4'));
  const ranges = [['bytes=10-29', 10, 29], ['bytes=100-', 100, whole.length - 1], ['bytes=-16', whole.length - 16, whole.length - 1]];
  for (const [range, from, to] of ranges) {
    const part = await get(r, url, { range });
    assert.equal(part.status, 206, range);
    assert.equal(part.headers['content-range'], `bytes ${from}-${to}/${whole.length}`);
    assert.equal(part.headers['content-type'], 'video/mp4');
    assert.deepEqual(part.data, whole.subarray(from, to + 1));
  }
  const full = await get(r, url);
  assert.equal(full.status, 200);
  assert.deepEqual(full.data, whole);
  const past = await get(r, url, { range: `bytes=${whole.length}-` });
  assert.equal(past.status, 416);
  assert.equal(past.headers['content-range'], `bytes */${whole.length}`);
});

test('a /media/ path that escapes store/ is refused', async (t) => {
  const dir = await app();
  await makePng(path.join(dir, 'outside.png'), { w: 4, h: 4 });
  mkdirSync(path.join(dir, 'store/listing'), { recursive: true });
  symlinkSync(path.join(dir, 'outside.png'), path.join(dir, 'store/listing/link.png'));
  const r = await serve(t, dir);
  for (const url of ['/media/../outside.png', '/media/..%2foutside.png', '/media/%2e%2e/outside.png',
    '/media/listing%2f..%2f..%2foutside.png', `/media/${encodeURIComponent(path.join(dir, 'outside.png'))}`,
    '/media/listing/link.png']) {
    assert.equal((await get(r, url)).status, 403, url);
  }
  // only pictures and videos leave the folder
  assert.equal((await get(r, '/media/profile.json')).status, 404);
  assert.equal((await get(r, '/media/%zz')).status, 400);
});

test('only the page itself can talk to the server', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  const choice = { itemId: 'price', state: 'ok' };
  assert.equal((await get(r, '/api/run', { host: `attacker.example:${r.port}` })).status, 403);
  assert.equal((await post(r, '/api/decision', choice, { origin: 'http://attacker.example' })).status, 403);
  assert.equal((await post(r, '/api/decision', choice, { 'content-type': 'text/plain' })).status, 415);
  assert.equal(existsSync(runPaths(dir, RUN).decisions), false);
  assert.equal(r.server.address().address, '127.0.0.1');
});

test('a second server on the same port fails with a plain message', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  await assert.rejects(startReview(dir, RUN, { port: r.port }), new RegExp(`port ${r.port} is already in use`));
  const second = spawn(process.execPath, [CLI, '--dir', dir, '--run', RUN, '--port', String(r.port)]);
  let errors = '';
  second.stderr.on('data', (c) => { errors += c; });
  const code = await new Promise((resolve) => second.on('close', resolve));
  assert.equal(code, 1);
  assert.match(errors, new RegExp(`^sl-review: port ${r.port} is already in use`));
});

test('the command prints where it listens, and bad usage exits 2', async () => {
  const dir = await app();
  const child = spawn(process.execPath, [CLI, '--dir', dir, '--port', '0']);
  try {
    const printed = await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (c) => {
        out += c;
        try { resolve(JSON.parse(out)); } catch { /* not all of it yet */ }
      });
      child.on('close', () => reject(new Error(`ended early: ${out}`)));
    });
    assert.equal(printed.run, RUN);
    assert.match(printed.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  } finally {
    child.kill();
  }
  const bad = spawn(process.execPath, [CLI, '--port', 'abc']);
  assert.equal(await new Promise((resolve) => bad.on('close', resolve)), 2);
});

test('in a browser: loads cleanly, main target first, no sideways scroll, a change is saved', async (t) => {
  const { chromium } = await import('playwright-core');
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (err) {
    t.skip(`Google Chrome could not be launched: ${err.message.split('\n')[0]}`);
    return;
  }
  t.after(() => browser.close());
  const dir = await app();
  const r = await serve(t, dir);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const bad = [];
  page.on('pageerror', (err) => bad.push(err.message));
  page.on('console', (m) => { if (m.type() === 'error') bad.push(m.text()); });
  page.on('response', (res) => { if (res.status() >= 400) bad.push(`${res.status()} ${res.url()}`); });
  page.on('requestfailed', (req) => {
    // Chrome drops a video request of its own accord once it has what it needs
    if (req.resourceType() === 'media' && req.failure().errorText === 'net::ERR_ABORTED') return;
    bad.push(`${req.failure().errorText} ${req.url()}`);
  });
  await page.goto(r.url, { waitUntil: 'networkidle' });

  assert.equal(await page.locator('[data-slot]').first().getAttribute('data-slot'), 'apple-shot-ipad-13');
  assert.equal(await page.locator('#approve').isDisabled(), true);
  assert.equal(await page.locator('#approve').innerText(), 'Approve (rehearsal)');
  assert.match(await page.locator('#count').innerText(), /^0 of 21 marked$/);
  assert.equal(await page.locator('#rehearsal').isVisible(), true);
  const wide = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert.ok(wide[0] <= wide[1], `scrolls sideways: ${wide}`);

  const card = page.locator('[data-item="shots/apple-shot-ipad-13/2"]');
  await card.getByRole('button', { name: 'Change' }).click();
  await card.locator('textarea.note').fill('the caption is too small');
  await card.locator('textarea.note').blur();
  await page.waitForFunction(() => document.querySelector('#count').textContent === '1 of 21 marked'
    && !document.querySelector('[aria-busy="true"]'));
  const entry = saved(dir).items['shots/apple-shot-ipad-13/2'];
  assert.deepEqual([entry.state, entry.note], ['change', 'the caption is too small']);

  // the checker's problems follow the text, and characters are counted as it counts them
  const subtitle = page.locator('[data-item="copy/apple/subtitle"]');
  const box = subtitle.locator('.text');
  await box.fill('A game for kids');
  await box.blur();
  await subtitle.locator('.problem').filter({ hasText: 'for kids' }).waitFor();
  await box.fill('\u{1F468}\u200D\u{1F469}\u200D\u{1F467}');
  await box.blur();
  await subtitle.locator('.problem').waitFor({ state: 'detached' });
  assert.equal(await subtitle.locator('.count').innerText(), '1 / 30 characters');

  // a save that fails says so and puts the control back
  await page.route('**/api/decision', (route) => route.fulfill({
    status: 500, contentType: 'application/json', body: '{"error":"disk full"}',
  }));
  assert.deepEqual(bad, []);
  const other = page.locator('[data-item="price"]');
  await other.getByRole('button', { name: 'OK' }).click();
  await other.locator('.error').filter({ hasText: 'disk full' }).waitFor();
  assert.equal(await other.getByRole('button', { name: 'OK' }).getAttribute('aria-pressed'), 'false');
  assert.deepEqual(bad.filter((b) => !/500/.test(b)), []);
});

const sha = (data) => createHash('sha256').update(data).digest('hex');
const append = (file) => writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('more')]));

async function approvedRun(t) {
  const dir = await app();
  const r = await serve(t, dir);
  await markAll(r);
  assert.equal((await post(r, '/api/approve', {})).status, 200);
  return { dir, r };
}

test('a mark records a fingerprint of what the item held', async (t) => {
  const dir = await app();
  const r = await serve(t, dir);
  await markAll(r);
  const entries = saved(dir).items;
  assert.deepEqual(Object.keys(entries).sort(), [...IDS].sort());
  for (const id of IDS) {
    assert.match(entries[id].seen ?? '', /^[0-9a-f]{64}$/, id);
    assert.equal(itemFingerprint(dir, RUN, id), entries[id].seen, id);
  }
  // a file item is the hash of the file and a text item the hash of the text, so others can check them
  assert.equal(entries['video/preview-tablet']?.seen ?? null,
    sha(readFileSync(path.join(runPaths(dir, RUN).cutsDir, 'preview-tablet.mp4'))));
  assert.equal(entries['copy/apple/name'].seen, sha(item(await view(r), 'copy/apple/name').text));
  assert.throws(() => itemFingerprint(dir, RUN, 'shots/nothing/9'), /no item/);
});

test('an item whose content changed is unmarked again, and the approval ends', async (t) => {
  const { dir, r } = await approvedRun(t);
  const run = runPaths(dir, RUN);
  const listing = (name) => path.join(dir, 'store/listing', name);
  const edits = [
    ['shots/apple-shot-ipad-13/2', () => append(listing('apple/screenshots/en-US/02_apple-shot-ipad-13.png'))],
    ['video/preview-tablet', () => append(path.join(run.cutsDir, 'preview-tablet.mp4'))],
    ['copy/apple/subtitle', () => writeFileSync(listing('apple/metadata/en-US/subtitle.txt'), 'Another subtitle\n')],
    ['form/apple/ageRating', () => change(run.answers, (v) => { v.apple.ageRating[0].answer = 'mild'; })],
    ['price', () => change(run.price, (v) => { v.amount = 3.99; })],
    ['icon', () => append(path.join(run.iconDir, 'b.png'))],
  ];
  for (const [id, edit] of edits) {
    edit();
    const v = await view(r);
    assert.deepEqual([item(v, id).state, item(v, id).changed], [null, 'ok'], id);
    assert.deepEqual([v.open, v.canApprove, v.approvedAt], [[id], false, null], id);
    assert.equal((await post(r, '/api/approve', {})).status, 409, id);
    const again = await post(r, '/api/decision', { itemId: id, state: 'ok' });
    assert.equal(item(again.json.view, id).changed, null, id);
    assert.equal(again.json.view.canApprove, true, id);
    assert.equal((await post(r, '/api/approve', {})).status, 200, id);
  }
});

test('what is not shown or sent does not reopen an item', async (t) => {
  const { dir, r } = await approvedRun(t);
  const run = runPaths(dir, RUN);
  change(run.price, (v) => { v.summary.push('Another line of context.'); });
  // the same answers written with their fields in another order
  change(run.answers, (v) => {
    v.apple.ageRating = v.apple.ageRating.map(({ field, answer, from }) => ({ from, answer, field }));
  });
  assert.deepEqual((await view(r)).open, []);
  assert.notEqual((await view(r)).approvedAt, null);
});

test('a mark with no fingerprint counts as it did before', async (t) => {
  const { dir, r } = await approvedRun(t);
  change(runPaths(dir, RUN).decisions, (v) => { for (const entry of Object.values(v.items)) delete entry.seen; });
  writeFileSync(path.join(dir, 'store/listing/apple/metadata/en-US/subtitle.txt'), 'Another subtitle\n');
  const v = await view(r);
  assert.deepEqual([item(v, 'copy/apple/subtitle').state, v.open], ['ok', []]);
  assert.notEqual(v.approvedAt, null);
});

test('in a browser: a changed item says so', async (t) => {
  const { chromium } = await import('playwright-core');
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (err) {
    t.skip(`Google Chrome could not be launched: ${err.message.split('\n')[0]}`);
    return;
  }
  t.after(() => browser.close());
  const dir = await app();
  const r = await serve(t, dir);
  await post(r, '/api/decision', { itemId: 'copy/apple/subtitle', state: 'ok' });
  writeFileSync(path.join(dir, 'store/listing/apple/metadata/en-US/subtitle.txt'), 'Another subtitle\n');
  const page = await browser.newPage();
  await page.goto(r.url, { waitUntil: 'networkidle' });
  const card = page.locator('[data-item="copy/apple/subtitle"]');
  assert.equal(await card.locator('.changed').innerText(), 'Changed since you marked it (was: OK)');
  assert.equal(await page.locator('[data-item="price"] .changed').isVisible(), false);
  await card.getByRole('button', { name: 'OK' }).click();
  await card.locator('.changed').waitFor({ state: 'hidden' });
  assert.equal(await card.getByRole('button', { name: 'OK' }).getAttribute('aria-pressed'), 'true');
});
