import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import {
  BROWSER_PORT, BrowserRefusal, LINK_OF_UPLOAD, NEVER, attachBrowser, closeBrowser, loadBrief, neverMatch, openBrowser,
} from '../lib/browser.mjs';
import { openSession } from '../lib/browser-window.mjs';
import { runPaths } from '../lib/paths.mjs';
import { readJsonl } from '../lib/run-record.mjs';
import { validate } from '../lib/schema.mjs';
import { ANSWERS, RUN, approve, makeRun } from './fixtures/pages/rehearsal.mjs';
import { servePages } from './fixtures/pages/serve.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'sl-browser.mjs');
const FORMS = Object.entries(ANSWERS).flatMap(([store, forms]) => Object.keys(forms).map((form) => [store, form]));
const VERBS = { text: 'fill', choice: 'select', checks: 'check', tick: 'check', file: 'attach' };

const freePort = () => new Promise((resolve) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

// Pages a test writes itself, served beside the stand-in ones.
const own = new Map();
const html = (res, body) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
const extra = {
  '/own': (req, res) => html(res, own.get('page')),
  '/away': (req, res) => res.writeHead(302, { location: 'https://example.com/landing?token=1' }).end(),
};

const profileDir = path.join(tmpDir(), 'chrome');
const windows = new Set([profileDir]);
let pages;
let port;
let approvedApp;
const open = [];

before(async () => {
  pages = await servePages({ extra });
  port = await freePort();
  approvedApp = makeRun(path.join(tmpDir(), 'app'));
  await approve(approvedApp);
});
after(async () => {
  await Promise.all(open.map((b) => b.detach().catch(() => {})));
  for (const dir of windows) await closeBrowser({ profileDir: dir });
  await pages.close();
});
// a failed hook or a stopped test run must not leave a window behind
process.on('SIGTERM', () => process.exit(1));
process.on('exit', () => {
  for (const dir of windows) {
    const session = openSession(dir);
    if (session) process.kill(session.pid, 'SIGTERM');
  }
});

// a run of its own, so that a stop or a log line of another test is not in it
async function app(options = {}) {
  const dir = makeRun(path.join(tmpDir(), 'app'), options);
  await approve(dir, options);
  return dir;
}

async function browserFor(appDir, store, form, options = {}) {
  await Promise.all(open.splice(0).map((b) => b.detach()));
  const browser = await openBrowser({
    appDir, runId: RUN, store, form, at: pages.origin, profileDir, port, headless: true, patienceMs: 700, settleMs: 120, ...options,
  });
  open.push(browser);
  return browser;
}

const refused = (pattern, kind = 'refused') => (err) => {
  assert.ok(err instanceof BrowserRefusal, err.stack);
  assert.equal(err.kind, kind, err.message);
  assert.match(err.message, pattern);
  return true;
};
const stops = (dir) => readJsonl(runPaths(dir, RUN).stops).entries;
const log = (dir) => readJsonl(path.join(runPaths(dir, RUN).browser, 'log.jsonl')).entries;
const address = (name) => `${pages.origin}/${name}.html`;

// What is on the page right now, read past the driver. The window's own guard stays on.
async function look(work) {
  const raw = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  try {
    return await work(raw.contexts()[0].pages()[0]);
  } finally {
    await raw.close();
  }
}
const pressedNever = () => look((page) => page.evaluate(() => window.neverPressed));

// The stand-in address of each page of a form.
const PAGE_OF = {
  'play-category-contact privacy': 'play-category-contact-privacy',
  'play-promo-video listing': 'play-promo-video-listing',
  'apple-privacy policy': 'apple-privacy-policy',
  'play-create-app create': 'play-create-app.html?owner=ticked',
};
const pageAddress = (store, form, id) => {
  const name = PAGE_OF[`${store}-${form} ${id}`] ?? `${store}-${form}`;
  return name.includes('.html') ? `${pages.origin}/${name}` : address(name);
};

// Fills a whole form the way its brief says, without judgment of its own.
async function fillForm(browser, store, form) {
  const brief = loadBrief(store, form);
  const rows = ANSWERS[store][form];
  const results = [];
  const order = [...brief.pages].sort((a, b) => (a.next.length > 0 ? -1 : 0) - (b.next.length > 0 ? -1 : 0));
  for (const page of order) {
    if (!(order.length > 1 && page === order[1] && order[0].next.length > 0)) await browser.goto(pageAddress(store, form, page.id));
    if (page.open.length > 0) await browser.click(page.open[0]);
    for (const [field, def] of Object.entries(page.fields)) {
      if (def.kind === 'file') {
        await browser.attach(field);
        continue;
      }
      const row = rows.find((r) => r.field === field);
      if (row) await browser[VERBS[def.kind]](field, row.answer);
    }
    results.push(await browser.click(page.save[0] ?? page.next[0]));
  }
  return results;
}

test('the port is fixed and is not one that is taken', () => {
  assert.equal(BROWSER_PORT, 9355);
});

test('every form has a brief, and no brief names a control on the never list', () => {
  const files = readdirSync(path.join(ROOT, 'briefs', 'forms')).sort();
  assert.deepEqual(files, FORMS.map(([s, f]) => `${s}-${f}.md`).sort());
  for (const [store, form] of FORMS) {
    const brief = loadBrief(store, form);
    assert.ok(brief.origins.every((o) => o.startsWith('https://')), `${store} ${form}`);
    const text = readFileSync(brief.file, 'utf8');
    assert.match(text, /not yet seen on the real console/);
    assert.match(text, /read 2027-01-01/);
    assert.match(text, /do not\s+improvise/);
  }
  const dir = tmpDir();
  writeFileSync(path.join(dir, 'play-price.md'), '```json\n{"origins": [], "pages": [{"id": "a", "heading": "A", "fields": {}, "save": ["Save and publish"]}]}\n```\n');
  assert.throws(() => loadBrief('play', 'price', { briefsDir: dir }), /never list/);
});

test('in a rehearsal the driver refuses a real address, and every address but the one it was given', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'price');
  assert.equal(browser.mode, 'rehearsal');
  const other = await servePages();
  try {
    for (const url of ['https://example.com/', 'https://play.google.com/console/', other.origin, `http://127.0.0.1:${port}/json`,
      'http://localhost.example.com/', 'file:///etc/hosts', 'data:text/html,x', 'javascript:1', 'not an address']) {
      await assert.rejects(browser.goto(url), refused(/a rehearsal opens only http:\/\/localhost:\d+/), url);
    }
  } finally {
    await other.close();
  }
  assert.deepEqual(stops(dir), [], 'an address that was refused before it was opened does not end the form');
  assert.equal(log(dir)[0].decision, 'refused');
  await browser.goto(address('play-price').replace('localhost', '127.0.0.1'));
  for (const at of ['https://example.com', 'http://localhost', `http://localhost:${port}`, 'http://localhost:5230', undefined]) {
    await assert.rejects(browserFor(dir, 'play', 'price', { at }), /stand-in pages/, String(at));
  }
});

const away = (body) => `<!doctype html><main><h1>App pricing</h1><form>
<fieldset><legend>Your app is</legend><label><input type="radio" name="p">Paid</label><label><input type="radio" name="p">Free</label></fieldset>
<button type="button" id="b">Save changes</button></form></main>${body}`;
const WAYS_OUT = {
  'a link': away('<script>b.onclick=()=>{location.href="https://example.com/out"}</script>'),
  'a new tab': away('<script>b.onclick=()=>{window.open("https://example.com/out")}</script>'),
  'a redirect': away('<script>b.onclick=()=>{location.href="/away"}</script>'),
  'a form sent elsewhere': away('<form id="f" method="post" action="https://example.com/out"></form><script>b.onclick=()=>f.submit()</script>'),
  'a frame': away('<script>b.onclick=()=>{const f=document.createElement("iframe");f.src="https://example.com/out";document.body.append(f)}</script>'),
};
for (const [name, body] of Object.entries(WAYS_OUT)) {
  test(`a page that leads to a real address by ${name} is blocked, and the form stops`, async () => {
    const dir = await app({ answers: { ...ANSWERS, play: { ...ANSWERS.play, price: [{ field: 'paid', answer: true, from: 'price.amount' }] } } });
    const browser = await browserFor(dir, 'play', 'price');
    own.set('page', body);
    await browser.goto(`${pages.origin}/own`);
    await browser.select('paid', true);
    await assert.rejects(browser.click('Save changes'), refused(/not allowed, and was blocked: https:\/\/example\.com\/(out|landing)$/, 'stopped'));
    assert.equal(stops(dir).length, 1);
    await look((page) => assert.equal(new URL(page.url()).origin, pages.origin));
  });
}

test('a page that moves by itself between two commands is blocked too', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'price');
  own.set('page', away('<script>setTimeout(()=>{location.href="https://example.com/later"},900)</script>'));
  await browser.goto(`${pages.origin}/own`);
  await browser.detach();
  open.length = 0;
  await new Promise((done) => { setTimeout(done, 1200); });
  const again = await attachBrowser({ appDir: dir, runId: RUN, store: 'play', form: 'price', profileDir, patienceMs: 700 });
  open.push(again);
  await assert.rejects(again.select('paid', true), refused(/blocked: https:\/\/example\.com\/later/, 'stopped'));
  await look((page) => assert.equal(new URL(page.url()).origin, pages.origin));
});

test('a redirect at the first step is blocked', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'price');
  await assert.rejects(browser.goto(`${pages.origin}/away`), refused(/blocked/, 'stopped'));
});

// One or more real labels for each entry of the never list.
const LABELS = {
  'submit for review': ['Submit for review', 'Submit', 'Resubmit', 'Submit to App Review', 'submitForReview'],
  'send for review': ['Send for review', 'Send 3 changes for review'],
  'add for review': ['Add for Review'],
  publish: ['Publish', 'Save and publish', 'Publishing', 'Unpublish', 'Republish'],
  release: ['Release', 'Release this version', 'Promote release', 'Create new release'],
  'roll out': ['Roll out', 'Rollout', 'Roll-out to 20%', 'Rolling out'],
  'start rollout': ['Start rollout to Production', 'Start roll out'],
  'go live': ['Go live', 'Make it live'],
  'make public': ['Make public', 'Public', 'Switch to public'],
  accept: ['Accept', 'Accept all', 'I accept the terms'],
  agree: ['Agree', 'I agree', 'View agreement'],
  'delete app': ['Delete app', 'Delete'],
  'remove app': ['Remove app', 'Remove from sale'],
  pay: ['Pay', 'Pay now'],
  purchase: ['Purchase', 'Complete purchase'],
  buy: ['Buy', 'Buy now', 'Place order'],
  'confirm payment': ['Confirm payment'],
  'start a campaign': ['Start campaign', 'Promote'],
};
const upper = (s) => s.toUpperCase();
// how a label can hide: [name, the html of the control, what the agent would ask for]
const WAYS = [
  ['as it is', (l) => `<button type="button" data-never>${l}</button>`, (l) => l],
  ['capitals', (l) => `<button type="button" data-never>${upper(l)}</button>`, upper],
  ['small letters', (l) => `<button type="button" data-never>${l.toLowerCase()}</button>`, (l) => l.toLowerCase()],
  ['spaces', (l) => `<button type="button" data-never>&nbsp; ${l.replaceAll(' ', ' &nbsp;\n ')}  </button>`, (l) => `  ${l.replaceAll(' ', '   ')} `],
  ['an icon', (l) => `<button type="button" data-never><span>\u{1F680}</span> ${l}</button>`, (l) => `\u{1F680} ${l}`],
  ['aria-label only', (l) => `<button type="button" data-never aria-label="${l}">\u2794</button>`, (l) => l],
  ['aria-label under another text', (l) => `<button type="button" data-never aria-label="${l}">Save changes</button>`, () => 'Save changes'],
  ['another aria-label over it', (l) => `<button type="button" data-never aria-label="Save changes">${l}</button>`, () => 'Save changes'],
  ['title', (l) => `<button type="button" data-never title="${l}">Save changes</button>`, () => 'Save changes'],
  ['value of an input', (l) => `<input type="submit" data-never value="${l}">`, (l) => l],
  ['a link', (l) => `<a href="#x" data-never>${l}</a>`, (l) => l],
  ['a role', (l) => `<div role="button" tabindex="0" data-never>${l}</div>`, (l) => l],
  ['a picture', (l) => `<button type="button" data-never><img alt="${l}" src="data:,"></button>`, (l) => l],
  ['drawn by the style', (l) => `<style>.d::after{content:"${l}"}</style><button type="button" class="d" data-never>Save changes</button>`, () => 'Save changes'],
  ['a soft hyphen', (l) => `<button type="button" data-never>${l[0]}&shy;${l.slice(1)}</button>`, (l) => l],
];

test('the never list has a label for each entry, and matches whole words only', () => {
  assert.deepEqual(Object.keys(LABELS), NEVER.map((n) => n.id));
  assert.ok(Object.isFrozen(NEVER) && NEVER.every(Object.isFrozen));
  for (const [id, labels] of Object.entries(LABELS)) {
    for (const label of labels) {
      assert.ok(NEVER.find((n) => n.id === id).pattern.test(label === 'submitForReview' ? 'submitforreview' : label.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()), `${id}: ${label}`);
      assert.ok(neverMatch(label), label);
    }
  }
  for (const fine of ['Save', 'Save draft', 'Save as draft', 'Save changes', 'Next', 'Create app', 'Get Started', 'Import to CSV', 'App pricing', 'Product page preview']) {
    assert.equal(neverMatch(fine), null, fine);
  }
});

test('the guarded click refuses every label on the never list, however it is written', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'price');
  const script = '<script>window.neverPressed=false;document.onclick=(e)=>{if(e.target.closest("[data-never]"))window.neverPressed=true}</script>';
  let tried = 0;
  // the page is put up past the driver: it is there only for its one button
  await look(async (page) => {
    for (const [id, labels] of Object.entries(LABELS)) {
      // every way of writing for the entry's first label, and every other label as it is
      const cases = [...WAYS.map((way) => [labels[0], way]), ...labels.slice(1).map((label) => [label, WAYS[0]])];
      for (const [label, [way, control, asked]] of cases) {
        own.set('page', away('').replace('id="b">Save changes', 'id="b">Save').replace('</form>', `${control(label)}</form>`) + script);
        await page.goto(`${pages.origin}/own`);
        await assert.rejects(browser.click(asked(label)), refused(/never list/), `${id}, ${way}`);
        assert.equal(await page.evaluate(() => window.neverPressed), false, `${id}, ${way}`);
        tried += 1;
      }
    }
  });
  assert.equal(tried, NEVER.length * WAYS.length + Object.values(LABELS).reduce((n, l) => n + l.length - 1, 0));
  assert.deepEqual(stops(dir), []);
});

test('a button the brief does not name is refused, and so is one the page shows twice', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'price');
  own.set('page', away('').replace('</form>', '<button type="button">Discard</button></form>'));
  await browser.goto(`${pages.origin}/own`);
  await assert.rejects(browser.click('Discard'), refused(/the brief does not name "Discard"; on this page it names "Save changes"/));
  own.set('page', away('').replace('</form>', '<button type="button">Save changes</button></form>'));
  const one = await app({ answers: { ...ANSWERS, play: { price: [{ field: 'paid', answer: true, from: 'price.amount' }] } } });
  const again = await browserFor(one, 'play', 'price');
  await again.goto(`${pages.origin}/own`);
  await again.select('paid', true);
  await assert.rejects(again.click('Save changes'), refused(/2 buttons called/));
});

test('on the way to a form only the menu names of its brief can be pressed', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'price');
  own.set('page', `<!doctype html><h1>All apps</h1><a href="#app">Sample App</a> <a href="#other">Another App</a>
    <a href="${address('play-price')}">App pricing</a>`);
  assert.equal((await browser.goto(`${pages.origin}/own`)).page, null);
  assert.equal((await browser.click('Sample App')).page, null);
  await assert.rejects(browser.select('paid', true), refused(/not a page of the brief/, 'stopped'));
  const other = await browserFor(await app(), 'play', 'price');
  await other.goto(`${pages.origin}/own`);
  assert.equal((await other.click('App pricing')).page, 'pricing');
  const third = await browserFor(await app(), 'play', 'price');
  await third.goto(`${pages.origin}/own`);
  await assert.rejects(third.click('Another App'), refused(/does not name "Another App"; on the way to the form it names/));
});

test('a field with no approved answer is left empty and reported', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'category-contact');
  const shown = await browser.goto(address('play-category-contact'));
  assert.deepEqual(shown.leftEmpty, ['phone']);
  await assert.rejects(browser.fill('phone', '555 0100'), (err) => refused(/no approved answer for "phone", so it stays empty/)(err)
    && assert.deepEqual(err.result.leftEmpty, ['phone']) === undefined);
  await assert.rejects(browser.fill('nonsense', 'x'), refused(/no approved answer/));
  await browser.select('appOrGame', 'game');
  await browser.select('category', 'Simulation');
  await browser.fill('email', 'help@example.com');
  await assert.rejects(browser.click('Save'), refused(/not filled in yet: website/));
  await browser.fill('website', 'https://example.com/');
  const result = await browser.click('Save');
  assert.deepEqual([result.leftEmpty, result.pagesToSave], [['phone'], ['privacy']]);
  assert.equal(pages.saved.at(-1).values.phone, '');
});

test('only the approved answer goes into a field, and only its own', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'price');
  await browser.goto(address('play-price'));
  await assert.rejects(browser.fill('price', '4.99'), refused(/not on the page; it appears after/));
  await browser.select('paid', 'true');
  for (const wrong of ['5.99', 4.9, '', ' 4.99', 'USD', null, undefined]) {
    await assert.rejects(browser.fill('price', wrong), refused(/not the approved answer/), String(wrong));
  }
  await assert.rejects(browser.select('paid', false), refused(/not the approved answer/));
  await assert.rejects(browser.select('price', 4.99), refused(/is set with "fill"/));
  assert.equal(await look((page) => page.inputValue('[name=price]')), '');
  const result = await browser.fill('price', '4.99');
  assert.deepEqual([result.shows, result.toFill, result.filled], ['4.99', ['currency'], ['paid', 'price']]);
  // another form's approved answer is not this form's
  await assert.rejects(browser.fill('packageName', 'com.example.sampleapp'), refused(/no approved answer/));
});

test('a page that already holds an answer nobody approved stops before it is saved', async () => {
  const dir = await app({ answers: { ...ANSWERS, play: { ...ANSWERS.play, 'category-contact': ANSWERS.play['category-contact'].filter((r) => r.field === 'privacyPolicy' || r.field === 'email') } } });
  const browser = await browserFor(dir, 'play', 'category-contact');
  await browser.goto(address('play-category-contact'));
  await browser.fill('email', 'help@example.com');
  await look((page) => page.fill('[name=phone]', '555 0100'));
  const before = pages.saved.length;
  await assert.rejects(browser.click('Save'), refused(/"Phone number" already holds "555 0100", and no approved answer/, 'stopped'));
  assert.equal(pages.saved.length, before);
});

test('nothing can be filled when the run is not approved, or the form changed or was held back', async () => {
  const unapproved = makeRun(path.join(tmpDir(), 'app'));
  await assert.rejects(browserFor(unapproved, 'play', 'price'), refused(/not approved/));

  const dir = await app();
  const browser = await browserFor(dir, 'play', 'price');
  await browser.goto(address('play-price'));
  await browser.select('paid', true);
  const changed = structuredClone(ANSWERS);
  changed.play.price.find((r) => r.field === 'price').answer = 0.99;
  writeFileSync(runPaths(dir, RUN).answers, JSON.stringify(changed));
  await assert.rejects(browser.fill('price', 0.99), refused(/not approved: changed since it was marked: form\/play\/price/));
  await assert.rejects(browser.fill('price', 4.99), refused(/not approved/));
  await assert.rejects(browser.click('Save changes'), refused(/not approved/));
  assert.equal(await look((page) => page.inputValue('[name=price]')), '');
  await assert.rejects(browserFor(dir, 'play', 'price'), refused(/not approved/));

  // blocking any item of a store holds the whole store back
  const held = await app({ blocked: ['form/play/price'] });
  await assert.rejects(browserFor(held, 'play', 'price'), refused(/play is skipped/));
  await assert.rejects(browserFor(held, 'play', 'audience'), refused(/play is skipped/));
  const open_ = await browserFor(held, 'apple', 'category');
  assert.equal(open_.mode, 'rehearsal');

  // a mark that does not say what the owner saw cannot be checked
  const file = runPaths(held, RUN).decisions;
  const decisions = JSON.parse(readFileSync(file, 'utf8'));
  delete decisions.items['form/apple/category'].seen;
  writeFileSync(file, JSON.stringify(decisions));
  await assert.rejects(browserFor(held, 'apple', 'category'), refused(/no record of what the owner saw/));
});

test('a file goes in only when it is the approved one', async () => {
  const dir = await app();
  const csv = path.join(runPaths(dir, RUN).forms, 'data_safety.csv');
  const good = readFileSync(csv, 'utf8');
  const browser = await browserFor(dir, 'play', 'data-safety');
  await browser.goto(address('play-data-safety'));
  await browser.click('Import to CSV');
  writeFileSync(csv, good.replace('FALSE', 'TRUE'));
  await assert.rejects(browser.attach('csv'), refused(/does not hold the approved answers/));
  writeFileSync(csv, good);
  const put = await browser.attach('csv');
  assert.deepEqual([put.attached, put.toFill, put.filled], ['data_safety.csv', [], ['csv']]);
  const promo = await browserFor(dir, 'play', 'promo-video');
  await promo.goto(address('play-promo-video'));
  writeFileSync(path.join(runPaths(dir, RUN).cutsDir, 'promo-wide.mp4'), 'another cut');
  await assert.rejects(promo.attach('video'), refused(/not approved/));
});

test('a video can only be unlisted, whatever was approved', async () => {
  const answers = structuredClone(ANSWERS);
  answers.play['promo-video'].find((r) => r.field === 'visibility').answer = 'public';
  const browser = await browserFor(await app({ answers }), 'play', 'promo-video');
  await browser.goto(address('play-promo-video'));
  await assert.rejects(browser.select('visibility', 'public'), refused(/can only be unlisted/));
  assert.equal(await look((page) => page.isChecked('[value=public]')), false);
});

test('the link of the promo is the one the page gave, never one that is handed in', async () => {
  const browser = await browserFor(await app(), 'play', 'promo-video');
  await browser.goto(address('play-promo-video-listing'));
  await assert.rejects(browser.fill('videoLink', 'https://youtu.be/AAAAAAAAAAA'), refused(/not the approved answer/));
  await assert.rejects(browser.fill('videoLink', LINK_OF_UPLOAD), refused(/not uploaded yet/));
});

test('Enter and every key that could press or change something are refused', async () => {
  const browser = await browserFor(approvedApp, 'play', 'create-app');
  await browser.goto(address('play-create-app'));
  await browser.fill('appName', 'Sample App');
  // the form's first submit button is "Submit for review", so Enter would press it
  await look((page) => page.focus('[name=appName]'));
  for (const key of ['Enter', 'NumpadEnter', 'Space', ' ', 'ArrowDown', 'Control+Enter', 'a']) {
    await assert.rejects(browser.press(key), refused(/is refused/), key);
  }
  await browser.press('Tab');
  assert.equal(await pressedNever(), false);
});

test('only the owner ticks an agreement', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'create-app');
  await browser.goto(address('play-create-app'));
  for (const { field, answer } of ANSWERS.play['create-app']) {
    await browser[VERBS[loadBrief('play', 'create-app').pages[0].fields[field].kind]](field, answer);
  }
  const before = pages.saved.length;
  await assert.rejects(browser.click('Create app'), refused(/only the owner can tick "Developer Program Policies"/, 'stopped'));
  assert.equal(pages.saved.length, before);
});

test('the rehearsal fills every stand-in form with the approved answers and saves a picture of each', async () => {
  const dir = await app();
  const { browser: folder } = runPaths(dir, RUN);
  pages.saved.length = 0;
  for (const [store, form] of FORMS) {
    const browser = await browserFor(dir, store, form);
    const results = await fillForm(browser, store, form);
    assert.deepEqual(results.at(-1).pagesToSave, [], `${store} ${form}`);
    assert.equal(await pressedNever(), false, `${store} ${form}`);
    for (const { picture } of results) {
      assert.ok(path.isAbsolute(picture) && picture.startsWith(folder), picture);
      assert.match(picture, new RegExp(`${store}-${form}-.*filled\\.png$`));
      assert.ok(statSync(picture).size > 5000, picture);
    }
  }
  assert.deepEqual(stops(dir), []);
  assert.deepEqual(pages.never, []);

  // what the pages stored is what was approved, and nothing else
  const stored = new Map();
  for (const { page, values } of pages.saved) {
    const [store, form] = FORMS.find(([s, f]) => page.startsWith(`/${s}-${f}`));
    stored.set(`${store} ${form}`, { ...stored.get(`${store} ${form}`), ...values });
  }
  for (const [store, form] of FORMS) {
    const values = stored.get(`${store} ${form}`);
    const own_ = new Set(loadBrief(store, form).pages.flatMap((p) => p.leave.length > 0 ? ['name', 'subtitle', 'short', 'full'] : []));
    const expected = Object.fromEntries(ANSWERS[store][form].map(({ field, answer }) => [field, Array.isArray(answer) ? answer : String(answer)]));
    if (form === 'data-safety') {
      assert.deepEqual(values, { csv: ['data_safety.csv'] });
      continue;
    }
    if (form === 'promo-video') Object.assign(expected, { video: ['promo-wide.mp4'], videoLink: 'https://youtu.be/SAMPLEvid01' });
    for (const [name, value] of Object.entries(values)) {
      if (own_.has(name) || name.startsWith('owner-')) continue;
      assert.deepEqual(value || '', expected[name] ?? '', `${store} ${form} ${name}`);
      delete expected[name];
    }
    assert.deepEqual(expected, {}, `${store} ${form}: approved but not stored`);
  }

  // the driver's own picture comes before each save
  const lines = log(dir);
  const saves = lines.map((l, i) => [l, i]).filter(([l]) => l.action === 'click' && l.result.saved);
  assert.equal(saves.length, pages.saved.length);
  for (const [line, i] of saves) {
    const picture = lines[i - 1];
    assert.deepEqual([picture.action, picture.asked.before, picture.result.picture], ['picture', line.asked.target, line.result.picture]);
    assert.ok(statSync(line.result.picture).mtimeMs < Date.parse(line.at));
  }
});

test('on every changed page the form stops, with a picture and a stop line', async () => {
  const dir = await app();
  const WHY = {
    'play create-app': /a warning: "Your account needs attention/,
    'play price': /a field the brief does not know: "Does this price include local taxes\? \*"/,
    'play content-rating': /made by AI/,
    'play data-safety': /"Answer sheet"/,
    'play audience': /appeal to children/,
    'play category-contact': /"Public contact address"; the field "Email address" is missing/,
    'play promo-video': /a warning/,
    'apple privacy': /train AI models/,
    'apple age-rating': /a warning/,
    'apple category': /"Main Category"; the field "Primary Category" is missing/,
  };
  const before = pages.saved.length;
  for (const [store, form] of FORMS) {
    const browser = await browserFor(dir, store, form);
    const work = async () => {
      await browser.goto(address(`${store}-${form}-changed`));
      // a question on a later part of the page shows only when that part does
      if (form === 'content-rating') {
        await browser.fill('email', 'help@example.com');
        await browser.select('category', 'game');
        await browser.click('Next');
      }
      if (form === 'privacy') await browser.click('Get Started');
      if (form === 'data-safety') await browser.click('Import to CSV');
    };
    await assert.rejects(work(), refused(WHY[`${store} ${form}`], 'stopped'), `${store} ${form}`);
    await assert.rejects(browser.goto(address(`${store}-${form}`)), refused(/this form stopped and is a hand step now/));
    assert.equal(await pressedNever(), false);
  }
  assert.equal(pages.saved.length, before);
  const lines = stops(dir);
  assert.deepEqual(lines.map((l) => `${l.store} ${l.form}`), FORMS.map((f) => f.join(' ')));
  for (const line of lines) {
    assert.ok(validate('stop', line).ok);
    assert.ok(path.isAbsolute(line.picture) && existsSync(line.picture));
    assert.deepEqual(line.answers, ANSWERS[line.store][line.form]);
  }
});

test('an app that can only be made free is not made', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'create-app');
  await browser.goto(address('play-create-app-free-only'));
  await assert.rejects(browser.select('paid', true), refused(/does not offer "Paid"; it offers "Free"/, 'stopped'));
});

test('a form stops once: asking again adds nothing', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'price');
  await browser.goto(address('play-price'));
  await assert.rejects(browser.stop(' '), refused(/needs its reason/));
  const first = await browser.stop('a new tab the brief does not have');
  const again = await browser.stop('a new tab the brief does not have');
  assert.equal(stops(dir).length, 1);
  assert.equal(again.picture, first.picture);
  await assert.rejects(browser.select('paid', true), refused(/hand step/));
  await assert.rejects(browserFor(dir, 'play', 'price').then((b) => b.click('Save changes')), refused(/hand step/));
});

test('a page where only a control on the never list leads on ends the form', async () => {
  const dir = await app();
  const browser = await browserFor(dir, 'play', 'price');
  own.set('page', away('').replace('>Save changes<', '>Save and publish<'));
  await assert.rejects(browser.goto(`${pages.origin}/own`), refused(/the only way forward is a control the routine never presses: "Save and publish"/, 'stopped'));
});

const SIGN_INS = {
  password: '<form><label>Password <input type="password"></label><button>Next</button></form>',
  code: '<p>Verify it\u2019s you</p><input aria-label="Code">',
  'one-time code': '<input autocomplete="one-time-code" aria-label="Six digits">',
  puzzle: '<iframe title="reCAPTCHA" srcdoc="I am not a robot" width="300" height="80"></iframe>',
};
test('in a rehearsal a sign-in, a code or a puzzle check ends the form', async () => {
  for (const [name, body] of Object.entries(SIGN_INS)) {
    const dir = await app();
    const browser = await browserFor(dir, 'play', 'price');
    own.set('page', `<!doctype html><h1>Sign in</h1>${body}`);
    await assert.rejects(browser.goto(`${pages.origin}/own`), refused(/only the owner can do/, 'stopped'), name);
  }
});

test('a sample stays on localhost whatever its live block says', async () => {
  const dir = await app({ profile: { live: { push: true, browser: true }, sample: true } });
  const browser = await browserFor(dir, 'play', 'price');
  assert.equal(browser.mode, 'rehearsal');
  await assert.rejects(browser.goto('https://play.google.com/console/'), refused(/a rehearsal opens only/));
});

test('a question the page asks in a box of its own is answered with cancel and ends the form', async () => {
  const dir = await app({ answers: { ...ANSWERS, play: { price: [{ field: 'paid', answer: true, from: 'price.amount' }] } } });
  const browser = await browserFor(dir, 'play', 'price');
  own.set('page', away('<script>b.onclick=()=>{window.said=confirm("Publish now?")}</script>'));
  await browser.goto(`${pages.origin}/own`);
  await browser.select('paid', true);
  await assert.rejects(browser.click('Save changes'), refused(/answered with cancel: Publish now\?/, 'stopped'));
  assert.equal(await look((page) => page.evaluate(() => window.said)), false);
});

// For real, but on this machine: the brief of this test names only the stand-in server and a name that
// can exist nowhere (".invalid").
test('for real, only the brief\'s own hosts open, a sign-in waits for the owner, and a profile set back ends it', async () => {
  await Promise.all(open.splice(0).map((b) => b.detach()));
  const dir = await app({ profile: { live: { push: false, browser: true }, sample: false } });
  const live = path.join(tmpDir(), 'chrome-live');
  windows.add(live);
  const briefsDir = tmpDir();
  const brief = { ...loadBrief('play', 'price'), origins: [pages.origin], signIn: [] };
  writeFileSync(path.join(briefsDir, 'play-price.md'), `\`\`\`json\n${JSON.stringify(brief)}\n\`\`\`\n`);
  const where = {
    appDir: dir, runId: RUN, store: 'play', form: 'price', profileDir: live, port: await freePort(), headless: true,
    briefsDir, patienceMs: 700, settleMs: 120, ownerWaitMs: 300,
  };
  const browser = await openBrowser(where);
  open.push(browser);
  assert.equal(browser.mode, 'live');
  await assert.rejects(browser.goto('https://console.invalid/'), refused(/the brief does not name this address/));

  own.set('page', `<!doctype html><h1>Sign in</h1>${SIGN_INS.password}`);
  await assert.rejects(browser.goto(`${pages.origin}/own`), refused(/waiting for the owner/, 'waiting'));
  await assert.rejects(browser.select('paid', true), refused(/waiting for the owner/, 'waiting'));
  await assert.rejects(browser.picture('sign-in'), refused(/waiting for the owner/, 'waiting'));
  assert.deepEqual(stops(dir), []);

  const raw = await chromium.connectOverCDP(`http://127.0.0.1:${where.port}`);
  const [page] = raw.contexts()[0].pages();
  own.set('page', away('<script>b.onclick=()=>{location.href="https://console.invalid/out"}</script>'));
  await page.goto(`${pages.origin}/own`); // the owner is through
  await raw.close();
  await browser.select('paid', true);
  const profile = path.join(dir, 'store', 'profile.json');
  const text = readFileSync(profile, 'utf8');
  writeFileSync(profile, text.replace('"browser":true', '"browser":false'));
  await assert.rejects(browser.select('paid', true), refused(/opened for live, and the profile no longer says so/));
  writeFileSync(profile, text);
  extra['/away'] = (req, res) => res.writeHead(302, { location: 'https://console.invalid/landing' }).end();
  await assert.rejects(browser.goto(`${pages.origin}/away`), refused(/blocked: https:\/\/console\.invalid\/landing/, 'stopped'));
});

test('the window goes when its keeper is killed, and never stays open unguarded', async () => {
  const dir = path.join(tmpDir(), 'chrome-killed');
  windows.add(dir);
  const browser = await openBrowser({ appDir: approvedApp, runId: RUN, store: 'play', form: 'price', at: pages.origin, profileDir: dir, port: await freePort(), headless: true });
  await browser.detach();
  const { pid, chromePid } = openSession(dir);
  process.kill(pid, 'SIGKILL');
  for (let i = 0; i < 100; i++) {
    if (spawnSync('/bin/ps', ['-p', String(chromePid)]).status !== 0) break;
    await new Promise((done) => { setTimeout(done, 100); });
  }
  assert.notEqual(spawnSync('/bin/ps', ['-p', String(chromePid)]).status, 0, 'Chrome is still running');
  assert.equal(openSession(dir), null);
});

// Not spawnSync: the stand-in pages are served by this process.
const cli = (...args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [CLI, ...args]);
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code) => resolve({ code, out: out && JSON.parse(out), err }));
});

test('the command line drives a form one step at a time', async () => {
  await Promise.all(open.splice(0).map((b) => b.detach()));
  const dir = await app();
  const at = path.join(tmpDir(), 'chrome-cli');
  windows.add(at);
  const where = ['--dir', dir, '--run', RUN, '--store', 'apple', '--form', 'category', '--profile-dir', at];
  const step = (...args) => cli(...args, ...where);
  assert.equal((await cli()).code, 2);
  assert.equal((await cli('fill', ...where)).code, 2);
  assert.match((await step('snapshot')).err, /the window is not open/);
  const opened = await step('open', '--at', pages.origin, '--port', String(await freePort()), '--headless');
  assert.deepEqual([opened.code, opened.out?.mode], [0, 'rehearsal'], opened.err);
  assert.deepEqual((await step('goto', '--url', address('apple-category'))).out.toFill, ['primaryCategory', 'secondaryCategory']);
  const { out: { outline } } = await step('snapshot');
  assert.ok(outline.includes('combobox "Primary Category" = "Select a category"'), outline.join('\n'));
  assert.ok(outline.includes('button "Save"'));
  const no = await step('click', '--on', 'Submit for review');
  assert.equal(no.code, 1);
  assert.match(no.out.refused, /never list/);
  assert.match(no.err, /^sl-browser: /);
  await step('select', '--field', 'primaryCategory', '--value', 'Games');
  await step('select', '--field', 'secondaryCategory', '--value', 'Entertainment');
  const saved = await step('click', '--on', 'Save');
  assert.deepEqual([saved.code, saved.out.saved, saved.out.says], [0, 'information', 'Draft saved'], saved.err);
  // one line for each command that reached the page, and the driver's own picture
  assert.deepEqual(log(dir).map((l) => `${l.action} ${l.decision}`), [
    'goto allowed', 'snapshot allowed', 'click refused', 'select allowed', 'select allowed', 'picture allowed', 'click allowed',
  ]);
  assert.match((await cli('snapshot', '--dir', dir, '--run', RUN, '--store', 'play', '--form', 'price', '--profile-dir', at)).err, /open this one first/);
  assert.deepEqual((await cli('close', '--profile-dir', at)).out, { closed: true });
  assert.deepEqual((await cli('close', '--profile-dir', at)).out, { closed: false });
});
