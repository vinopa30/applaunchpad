// The browser work's driver: fills store forms in the routine's own Chrome window, one step at a time.
// An agent reads the page and decides what to do next; every guard is here, not in the agent's brief:
//   1. addresses: a rehearsal reaches one localhost address only, a live run only what the brief names;
//   2. controls: only the ones the form's brief names can be pressed, and never one on the never list;
//   3. answers: only what the owner approved on the review page can go into a field, and only its own;
//   4. a page that is not as its brief describes ends the form: it becomes a hand step (a "stop").
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import {
  BROWSER_PORT, PROFILE_DIR, allowedAddress, blockedSoFar, closeWindow, ensureWindow, openSession, shortAddress,
  updateSession,
} from './browser-window.mjs';
import { fieldsOf, heldBy, isEmpty, outline, plain, readPage } from './browser-page.mjs';
import { approved } from './decisions.mjs';
import { dataSafetyCsv } from './forms.mjs';
import { modeFor } from './live-gate.mjs';
import { runPaths } from './paths.mjs';
import { loadProfile } from './profile.mjs';
import { STORES, appendJsonl, loadRun, readJsonl } from './run-record.mjs';
import { assertValid } from './schema.mjs';
import { DEFAULT_PORT as REVIEW_PORT, itemFingerprint } from '../review/server.mjs';

export { BROWSER_PORT, PROFILE_DIR };

const BRIEFS = fileURLToPath(new URL('../briefs/forms/', import.meta.url));

// The approved answer that stands for the link YouTube gives the promo. Nobody can know the link before
// the upload, so this is what the owner approves, and the driver puts in the link it read itself.
export const LINK_OF_UPLOAD = 'the link of the uploaded promo';

// What the routine never presses, in any mode. Matched on whole words of the control's every text, after
// capitals, signs, icons and hidden characters are taken out. "agreement: true" also covers ticking a box.
export const NEVER = Object.freeze([
  // Apple "Submit for Review"; any other submit is the owner's too
  { id: 'submit for review', pattern: /\b(re)?submi(t|ts|tted|tting|ssion)\b|submitforreview/ },
  // Play "Send changes for review", "Send 3 changes for review"
  { id: 'send for review', pattern: /\b(send|sends|sending|sent)\b.*\breview\b|sendforreview/ },
  // Apple "Add for Review", the step before submitting
  { id: 'add for review', pattern: /\badd(s|ed|ing)?\b.*\breview\b|addforreview/ },
  // Play "Save and publish", YouTube "Publish", Apple's privacy answers "Publish"
  { id: 'publish', pattern: /\b(re|un)?publish(es|ed|ing)?\b/ },
  // Apple "Release this version", Play "Create new release", "Promote release"
  { id: 'release', pattern: /\b(pre)?releas(e|es|ed|ing)\b/ },
  // Play "Start rollout to Production", "Resume rollout", "Roll-out", "Rolling out"
  { id: 'roll out', pattern: /\broll(s|ed|ing)? ?outs?\b/ },
  { id: 'start rollout', pattern: /\bstart\b.*\broll/ },
  { id: 'go live', pattern: /\b(go|goes|going|make|set|push)\b.*\blive\b|golive/ },
  // YouTube's "Public" as a button, "Make public", "Switch to public"
  { id: 'make public', pattern: /^public$|\b(make|making|set|switch|change|go|going)\b.*\bpublic\b|makepublic/ },
  // store agreements and terms are declarations only the owner can make
  { id: 'accept', pattern: /\baccept(s|ed|ing|ance)?\b/, agreement: true },
  { id: 'agree', pattern: /\bagree(s|d|ing|ment|ments)?\b/, agreement: true },
  // Play "Delete app", "Delete draft app"
  { id: 'delete app', pattern: /\bdelet(e|es|ed|ing|ion)\b/, agreement: true },
  // Apple "Remove App", "Remove from sale"
  { id: 'remove app', pattern: /\bremov(e|es|ed|ing|al)\b/, agreement: true },
  { id: 'pay', pattern: /\b(pay|pays|paying|checkout)\b/ },
  { id: 'purchase', pattern: /\bpurchas(e|es|ed|ing)\b/ },
  { id: 'buy', pattern: /\bbuy(s|ing)?\b|\bplace( your)? order\b/ },
  { id: 'confirm payment', pattern: /\bpayments?\b/ },
  // YouTube "Promote", Play "Create campaign": spends money
  { id: 'start a campaign', pattern: /\b(start|create|launch|run|boost)\b.*\b(campaign|ad|ads|promotion)\b|^promote$/ },
].map(Object.freeze));

// "🚀 Submit-for_Review" and "submitForReview" both become "submit for review".
const spoken = (text) => String(text ?? '').normalize('NFKC').replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '')
  .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// The never-list entry any of these texts matches, or null.
export function neverMatch(texts, { agreementsOnly = false } = {}) {
  // as written too: the capitals of "PubLish" must not split the word
  const said = [texts].flat().flatMap((t) => [spoken(t), spoken(String(t ?? '').toLowerCase())]);
  return NEVER.find((entry) => (!agreementsOnly || entry.agreement) && said.some((t) => entry.pattern.test(t))) ?? null;
}

// A message that means the page is not simply waiting for the answers.
const WARNING = /\b(warning|needs? (your )?attention|action (is )?required|suspended|violat\w+|rejected|overdue|at risk|(cannot|can't|couldn't|could not|unable to|failed to) (be )?sav\w+|went wrong|automatically sent for review|sent for review automatically)\b/i;
const FAILED = /\b(error|failed|couldn't|could not|unable|not saved|required|missing|invalid|must|fix)\b/i;
// Only the owner can pass these pages. Kept to plain words the stores' sign-in pages use.
const SIGN_IN = /\b(verify (that )?it's you|2-step verification|two-step verification|two-factor authentication|enter (the|your) (verification |security )?code|i'm not a robot|(verify|confirm) (that )?you('re| are) (a )?human|unusual traffic|choose an account)\b/i;

const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// From the command line everything is text, and a list is written as JSON.
function isAnswer(value, answer) {
  if (same(value, answer)) return true;
  if (typeof value !== 'string') return false;
  if (typeof answer !== 'object') return value === String(answer);
  try {
    return same(JSON.parse(value), answer);
  } catch {
    return false;
  }
}
const list = (names) => names.map((n) => `"${n}"`).join(', ');

// kind: "refused" (nothing was done, the form goes on), "stopped" (the form is a hand step now) or
// "waiting" (the owner is needed in the window).
export class BrowserRefusal extends Error {
  constructor(kind, message, result = {}) {
    super(message);
    this.name = 'BrowserRefusal';
    this.kind = kind;
    this.result = result;
  }
}
const refuse = (why, result) => { throw new BrowserRefusal('refused', why, result); };

// Thrown inside a step; the driver turns it into a stop, with its picture and its line.
class StopNow extends Error {}
const stopNow = (why) => { throw new StopNow(why); };

// The machine-readable part of a brief: its first json block.
export function loadBrief(store, form, { briefsDir = BRIEFS } = {}) {
  if (!STORES.includes(store)) throw new Error(`unknown store "${store}" (use ${STORES.join(' or ')})`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(form ?? '')) throw new Error(`not a form name: "${form}"`);
  const file = path.join(briefsDir, `${store}-${form}.md`);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`there is no brief for the ${store} form "${form}" (looked for ${file})`);
    throw err;
  }
  const block = /```json\n([\s\S]*?)\n```/.exec(text);
  if (!block) throw new Error(`the brief has no json block: ${file}`);
  let value;
  try {
    value = JSON.parse(block[1]);
  } catch (err) {
    throw new Error(`the json block of ${file} cannot be read: ${err.message}`);
  }
  const defaults = { next: [], open: [], leave: [], ownerTicks: [] };
  const brief = { menu: [], signIn: [], ...value, file, pages: value.pages.map((p) => ({ ...defaults, ...p })) };
  // a brief cannot lift the never list
  for (const label of [brief.menu, ...brief.pages.flatMap((p) => [p.save, p.next, p.open])].flat()) {
    const never = neverMatch(label);
    if (never) throw new Error(`${file} names "${label}" as a control to press; that is on the never list (${never.id})`);
  }
  return brief;
}

// The one address a rehearsal may use, under both of its names.
function standInOrigins(at, debugPort) {
  const why = 'this is a rehearsal: give the stand-in pages\' own address, such as --at http://localhost:8080';
  let url;
  try {
    url = new URL(at);
  } catch {
    throw new Error(why);
  }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || url.port === '') {
    throw new Error(`${why} (not ${shortAddress(at)})`);
  }
  if ([String(debugPort), String(REVIEW_PORT)].includes(url.port)) {
    throw new Error(`port ${url.port} is the routine's own; the stand-in pages need another`);
  }
  return [`http://localhost:${url.port}`, `http://127.0.0.1:${url.port}`];
}

// The form's answers as approved: [{field, answer, from}]. Anything less than a whole approval is refused.
// Asked again before every change, so that an answer edited after the approval is caught.
export function approvedAnswers(appDir, runId, store, form) {
  const id = `form/${store}/${form}`;
  const verdict = approved(appDir, runId);
  if (!verdict.ok) refuse(`the run is not approved: ${verdict.reason}`);
  const skipped = verdict.skipped.find((s) => s.store === store);
  if (skipped) refuse(`${store} is skipped: ${skipped.why}`);
  if (!verdict.stores.includes(store)) refuse(`this run is not for ${store}`);
  if (verdict.blockedItems.includes(id)) refuse(`the owner marked ${id} blocked`);
  const answers = assertValid('forms', JSON.parse(readFileSync(runPaths(appDir, runId).answers, 'utf8')));
  const rows = Object.hasOwn(answers[store] ?? {}, form) ? answers[store][form] : null;
  if (!rows) refuse(`the run has no approved answers for ${id}`);
  if (!verdict.seen[id]) refuse(`${id} has no record of what the owner saw, so it cannot be checked`);
  if (itemFingerprint(appDir, runId, id) !== verdict.seen[id]) refuse(`${id} changed after it was approved`);
  return { rows, seen: verdict.seen };
}

// The window for one form, opened when it is not. Later calls attach to the same window.
export async function openBrowser({
  appDir, runId, store, form, at, profileDir = PROFILE_DIR, port = BROWSER_PORT, headless = false, ...options
}) {
  const dir = path.resolve(appDir);
  const brief = loadBrief(store, form, options);
  const mode = modeFor(loadProfile(dir), 'browser');
  loadRun(dir, runId); // a wrong run is said now
  const origins = mode === 'live' ? [...brief.origins, ...brief.signIn] : standInOrigins(at, port);
  approvedAnswers(dir, runId, store, form);
  const before = await ensureWindow({ profileDir, port, headless, mode });
  const isNew = !same([before.appDir, before.runId, before.store, before.form], [dir, runId, store, form]);
  // the whole list is replaced: an address of the form before is not open to this one
  updateSession(profileDir, {
    appDir: dir, runId, store, form, origins, ...(isNew ? { blockedSeen: blockedSoFar(profileDir).length } : {}),
  });
  const driver = await attachBrowser({ appDir: dir, runId, store, form, profileDir, ...options });
  // the page of the form before says nothing about this one
  if (isNew) await driver.clear();
  return driver;
}

export async function attachBrowser({ appDir, runId, store, form, profileDir = PROFILE_DIR, ...options }) {
  const session = openSession(profileDir);
  if (!session) throw new Error('the window is not open (sl-browser open)');
  const dir = path.resolve(appDir);
  if (!same([session.appDir, session.runId, session.store, session.form], [dir, runId, store, form])) {
    throw new Error(`the window is open for the ${session.store} form "${session.form}" of run ${session.runId}; open this one first`);
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${session.port}`);
  try {
    return new Driver({ browser, session, profileDir, brief: loadBrief(store, form, options), options });
  } catch (err) {
    await browser.close();
    throw err;
  }
}

export const closeBrowser = ({ profileDir = PROFILE_DIR } = {}) => closeWindow(profileDir);

class Driver {
  #browser;
  #context;
  #session;
  #profileDir;
  #brief;
  #paths;
  #mode;
  #patience;
  #settle;
  #ownerWait;
  #asked = [];

  constructor({ browser, session, profileDir, brief, options }) {
    this.#browser = browser;
    [this.#context] = browser.contexts();
    this.#session = session;
    this.#profileDir = profileDir;
    this.#brief = brief;
    this.#paths = runPaths(session.appDir, session.runId);
    this.#mode = session.mode;
    const live = this.#mode === 'live';
    // how long a page may take to look as its brief says, to react to a press, and the owner to sign in
    this.#patience = options.patienceMs ?? (live ? 15000 : 1500);
    this.#settle = options.settleMs ?? (live ? 1500 : 250);
    this.#ownerWait = options.ownerWaitMs ?? 90000;
    // a question the page asks in a box of its own is answered "cancel", and the form stops
    const watch = (page) => page.on('dialog', async (dialog) => {
      if (dialog.type() === 'beforeunload') return dialog.accept().catch(() => {});
      this.#asked.push(dialog.message());
      return dialog.dismiss().catch(() => {});
    });
    this.#context.pages().forEach(watch);
    this.#context.on('page', watch);
  }

  get mode() { return this.#mode; }

  // Lets go of the window and leaves it open.
  async detach() { await this.#browser.close(); }

  // An empty page, for a form that is only starting.
  async clear() { await this.#context.pages()[0]?.goto('about:blank'); }

  // ---- what an agent can ask for ----

  goto(url) {
    return this.#step('goto', { url: shortAddress(url) }, async () => {
      this.#refuseWhenStopped();
      // where the sign-in pages are is known, but the routine has no reason to open one itself
      const origins = this.#mode === 'live' ? this.#brief.origins : this.#origins();
      if (!allowedAddress(url, origins)) {
        refuse(this.#mode === 'live'
          ? `the brief does not name this address: ${shortAddress(url)}`
          : `a rehearsal opens only ${origins[0]}, not ${shortAddress(url)}`);
      }
      const page = await this.#page();
      let failure = null;
      try {
        await page.goto(url, { waitUntil: 'load', timeout: 45000 });
      } catch (err) {
        failure = err.message.split('\n')[0];
      }
      await this.#after();
      if (failure) refuse(`the page did not open: ${failure}`);
      return this.#whereNow();
    });
  }

  snapshot() {
    return this.#step('snapshot', {}, async () => {
      const page = await this.#page();
      const { view, dispose } = await readPage(page);
      await dispose();
      return { url: shortAddress(view.url), title: view.title, outline: outline(view) };
    });
  }

  fill(field, value) { return this.#set('fill', ['text'], field, value); }

  select(field, value) { return this.#set('select', ['choice'], field, value); }

  check(field, value) { return this.#set('check', ['checks', 'tick'], field, value); }

  // Puts the one file the field is for into it. The driver finds the file itself; no path can be given.
  attach(field) {
    return this.#step('attach', { field }, async () => {
      this.#refuseWhenStopped();
      const { def, page, now } = await this.#fieldToSet(field, ['file']);
      const file = this.#fileFor(def);
      const found = now.fields.get(def);
      if (!found) refuse(`the field "${def.label}" is not on the page yet`);
      await (await now.read.element(found.i)).setInputFiles(file);
      await now.read.dispose();
      await this.#after(page);
      // the page may take the field away once it has the file, so what it held is not asked
      const after = await this.#formPage();
      await after.read.dispose();
      const { toFill, filled, ...rest } = this.#progress(after);
      return {
        page: after.page.id, attached: path.basename(file), toFill: toFill.filter((f) => f !== field),
        filled: [...new Set([...filled, field])], ...rest,
      };
    });
  }

  click(target) {
    return this.#step('click', { target }, async () => {
      // the never list comes first, so that it holds whatever state the form is in
      const asked = neverMatch(target);
      if (asked) refuse(`"${target}" is on the never list (${asked.id}): the routine never presses it`);
      const page = await this.#page();
      const first = await readPage(page);
      this.#buttonsNamed(first.view, target);
      await first.dispose();
      this.#refuseWhenStopped();

      const { menu } = this.#brief;
      const { storeNames } = loadProfile(this.#session.appDir);
      const onMenu = menu.some((m) => plain(m.replace('{app}', storeNames[this.#session.store])) === plain(target));
      const now = await this.#formPage({ optional: true });
      const does = ['save', 'next', 'open'].find((what) => now?.page[what].some((l) => plain(l) === plain(target)));
      if (!does && !onMenu) {
        const may = now ? [...now.page.save, ...now.page.next, ...now.page.open] : menu;
        refuse(`the brief does not name "${target}"; ${now ? 'on this page' : 'on the way to the form'} it names ${list(may)}`);
      }
      const stores = does === 'save' || does === 'next';
      const before = stores ? await this.#beforeSaving(now, target, does) : {};
      await now?.read.dispose();

      // read again just before pressing: taking the picture takes a moment
      const read = await readPage(page);
      const button = this.#buttonsNamed(read.view, target, { one: true });
      if (stores) this.#judgeOrStop(read.view);
      await (await read.element(button.i)).click({ timeout: 10000 });
      await read.dispose();
      if (does === 'save') await this.#afterSaving(page, now.page, before);
      else await this.#after(page);
      const after = await this.#whereNow();
      if (!stores) return { pressed: target, ...after };
      // filled and leftEmpty are of the page just left; toFill is of the one shown now
      const { filled, leftEmpty, ...rest } = before;
      if (does === 'next') return { pressed: target, filled, leftEmpty, ...rest, showsNow: after.page, toFill: after.toFill };
      // what was saved stands, whatever the page shows next
      const pagesToSave = (after.pagesToSave ?? this.#pagesToSave(this.#rows().rows)).filter((id) => id !== now.page.id);
      return { pressed: target, saved: now.page.id, filled, leftEmpty, ...rest, showsNow: after.page, pagesToSave, notInBrief: after.notInBrief };
    });
  }

  // Only keys that change nothing. Enter would press a form's button out of sight of the guards.
  press(key) {
    return this.#step('press', { key }, async () => {
      if (!['Tab', 'Shift+Tab', 'Escape'].includes(key)) {
        refuse(`the key "${key}" is refused: it can press a button or change an answer; use click, fill, select or check`);
      }
      this.#refuseWhenStopped();
      const page = await this.#page();
      await page.keyboard.press(key);
      await this.#after(page);
      return { pressed: key };
    });
  }

  picture(name) {
    return this.#step('picture', { name }, async () => {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name ?? '')) refuse('a picture needs a short name: small letters, digits and "-"');
      if (/(^|-)(filled|stop)$/.test(name)) refuse('the driver takes the "filled" and "stop" pictures itself');
      return { picture: await this.#photograph(name) };
    });
  }

  // Ends this form: it becomes a hand step. Returns the stop line.
  stop(reason) {
    return this.#step('stop', { reason }, async () => {
      if (typeof reason !== 'string' || reason.trim() === '') refuse('a stop needs its reason');
      return this.#end(reason);
    });
  }

  // ---- one step: its checks, its log line ----

  async #step(action, asked, work) {
    const { store, form } = this.#session;
    const log = (decision, more) => appendJsonl(path.join(this.#paths.browser, 'log.jsonl'), {
      at: new Date().toISOString(), store, form, action, asked, decision, ...more,
    });
    try {
      // the profile can have changed since the window was opened
      if (modeFor(loadProfile(this.#session.appDir), 'browser') !== this.#mode) {
        refuse(`the window was opened for ${this.#mode}, and the profile no longer says so; close it`);
      }
      const acts = !['snapshot', 'stop'].includes(action);
      if (acts) await this.#nothingWrong();
      const result = await work();
      const { outline: shown, ...brief } = result;
      log('allowed', action === 'snapshot' ? { lines: shown.length } : { result: brief });
      return { ok: true, ...result };
    } catch (err) {
      let error = err;
      if (err instanceof StopNow) {
        const line = await this.#end(err.message);
        error = new BrowserRefusal('stopped', `stopped, this form is a hand step now: ${line.reason}`, line);
      }
      if (error instanceof BrowserRefusal) log(error.kind, { why: error.message, ...error.result });
      else log('error', { why: error.message.split('\n')[0] });
      throw error;
    }
  }

  #origins() { return openSession(this.#profileDir)?.origins ?? []; }

  async #page() {
    const pages = this.#context.pages();
    if (pages.length !== 1) refuse(`the routine's window has ${pages.length} tabs open; close all but the one with the form`);
    return pages[0];
  }

  #earlierStop() {
    const { store, form } = this.#session;
    return readJsonl(this.#paths.stops).entries.find((s) => s.store === store && s.form === form) ?? null;
  }

  #refuseWhenStopped() {
    const stop = this.#earlierStop();
    if (stop) refuse(`this form stopped and is a hand step now: ${stop.reason}`);
  }

  // One stop per form: each line becomes one hand step, and the first reason is the one that ended it.
  async #end(reason) {
    const earlier = this.#earlierStop();
    if (earlier) return earlier;
    const { appDir, runId, store, form } = this.#session;
    let answers = [];
    try {
      answers = approvedAnswers(appDir, runId, store, form).rows;
    } catch {
      // no longer approved, so there is nothing the owner should be told to type
    }
    const line = assertValid('stop', {
      store, form, reason: reason.replace(/\s+/g, ' ').trim(), picture: await this.#photograph('stop'), answers,
    });
    appendJsonl(this.#paths.stops, line);
    return line;
  }

  async #photograph(name) {
    const { store, form } = this.#session;
    const file = path.join(this.#paths.browser, `${store}-${form}-${name}.png`);
    const page = this.#context.pages()[0];
    if (this.#mode === 'live' && name !== 'stop' && await this.#signInShown(page)) refuse('no picture is taken of a sign-in page');
    await page.screenshot({ path: file, fullPage: true });
    return file;
  }

  // ---- what ends a form by itself ----

  async #after(page = this.#context.pages()[0]) {
    await sleep(this.#settle);
    await page.waitForLoadState('load', { timeout: 30000 }).catch(() => {});
    await this.#nothingWrong();
  }

  async #nothingWrong() {
    const { blockedSeen } = openSession(this.#profileDir) ?? refuse('the window was closed');
    const blocked = blockedSoFar(this.#profileDir);
    const extra = this.#context.pages().slice(1);
    if (blocked.length > blockedSeen) {
      updateSession(this.#profileDir, { blockedSeen: blocked.length });
      // the tab a blocked link opened is of no use
      await Promise.all(extra.map((p) => p.close().catch(() => {})));
      if (!this.#earlierStop()) stopNow(`the page tried to open an address that is not allowed, and was blocked: ${blocked.at(-1).url}`);
    }
    if (this.#asked.length > 0) {
      const question = this.#asked.shift();
      stopNow(`the page asked a question in a box of its own, answered with cancel: ${question}`);
    }
    const page = this.#context.pages()[0];
    if (!page) refuse('the window has no tab open');
    if (await this.#signInShown(page)) await this.#waitForOwner(page);
    const url = page.url();
    if (url !== 'about:blank' && !allowedAddress(url, this.#origins())) {
      stopNow(`the window is on an address that is not allowed: ${shortAddress(url)}`);
    }
  }

  async #signInShown(page) {
    if (this.#brief.signIn.some((origin) => allowedAddress(page.url(), [origin]))) return true;
    let read;
    try {
      read = await readPage(page);
    } catch {
      return false; // the page is moving on; the next look sees where to
    }
    await read.dispose();
    const { items, puzzle } = read.view;
    return puzzle || items.some((i) => (i.type === 'control' ? i.password || i.code : SIGN_IN.test(i.text.replace(/’/g, "'")))
      || (i.type === 'control' && SIGN_IN.test(i.name.replace(/’/g, "'"))));
  }

  // For real the owner signs in, in the window; nothing is typed or pressed on such a page.
  async #waitForOwner(page) {
    if (this.#earlierStop()) return;
    if (this.#mode !== 'live') stopNow('the page asks for a sign-in, a code or a puzzle check, which only the owner can do');
    const end = Date.now() + this.#ownerWait;
    while (Date.now() < end) {
      await sleep(Math.min(1000, this.#ownerWait));
      if (!await this.#signInShown(page)) return;
    }
    throw new BrowserRefusal('waiting', 'waiting for the owner: sign in (or pass the check) in the routine\'s Chrome window, then ask again');
  }

  // ---- does the page match its brief ----

  #briefPageFor(view) {
    const headings = view.items.filter((i) => i.type === 'heading');
    const has = (p, among) => among.some((h) => plain(h.text) === plain(p.heading));
    return this.#brief.pages.find((p) => has(p, headings.filter((h) => h.inScope)))
      ?? this.#brief.pages.find((p) => has(p, headings)) ?? null;
  }

  // {page, fields: Map(def -> field on the page), problems}; page is null when no page of the brief is shown.
  #judge(view) {
    const page = this.#briefPageFor(view);
    if (!page) return { page, fields: new Map(), problems: [] };
    const problems = [];
    for (const item of view.items.filter((i) => i.type !== 'control')) {
      if ((item.type === 'alert' && !/\b(saved|updated)\b/i.test(item.text)) || WARNING.test(item.text.replace(/’/g, "'"))) {
        problems.push(`a warning: "${item.text.slice(0, 200)}"`);
      }
    }
    const defs = Object.values(page.fields);
    const isList = (label) => defs.some((d) => d.kind === 'checks' && plain(d.label) === plain(label));
    const named = new Set([...page.leave, ...page.ownerTicks].map(plain));
    const fields = new Map();
    for (const field of fieldsOf(view, isList)) {
      const def = defs.find((d) => plain(d.label) === plain(field.label));
      if (def && fields.has(def)) problems.push(`two fields are called "${field.label}"`);
      else if (def) fields.set(def, field);
      else if (!field.hidden && !named.has(plain(field.label))) problems.push(`a field the brief does not know: "${field.label}"`);
    }
    for (const def of defs) {
      if (!fields.has(def) && !def.conditional) problems.push(`the field "${def.label}" is missing`);
    }
    const buttons = view.items.filter((i) => i.kind === 'button');
    const ways = [...page.save, ...page.next, ...page.open].map(plain);
    if (!buttons.some((b) => ways.includes(plain(b.name)))) {
      const never = buttons.find((b) => neverMatch(b.texts));
      problems.push(never
        ? `the only way forward is a control the routine never presses: "${never.name}"`
        : `there is no button called ${list([...page.save, ...page.next, ...page.open])}`);
    }
    return { page, fields, problems: [...new Set(problems)] };
  }

  #judgeOrStop(view) {
    const verdict = this.#judge(view);
    if (!verdict.page) stopNow(`this is not a page of the brief; it expects the heading ${list(this.#brief.pages.map((p) => p.heading))}`);
    if (verdict.problems.length > 0) stopNow(`the page is not as the brief says: ${verdict.problems.join('; ')}`);
    return verdict;
  }

  // The form's page as it is now, once it looks as its brief says. Given time first: pages draw in steps.
  async #formPage({ optional = false } = {}) {
    const end = Date.now() + this.#patience;
    for (;;) {
      const read = await readPage(await this.#page());
      const verdict = this.#judge(read.view);
      if (verdict.page && verdict.problems.length === 0) return { ...verdict, read };
      await read.dispose();
      if (Date.now() >= end) return optional && !verdict.page ? null : this.#judgeOrStop(read.view);
      await sleep(150);
    }
  }

  // Which page of the form is shown, and what is still to do on it.
  async #whereNow() {
    const now = await this.#formPage({ optional: true });
    if (!now) {
      return { page: null, note: `no page of the brief is shown; it expects the heading ${list(this.#brief.pages.map((p) => p.heading))}` };
    }
    await now.read.dispose();
    return { page: now.page.id, ...this.#progress(now) };
  }

  #rows() {
    const { appDir, runId, store, form } = this.#session;
    return approvedAnswers(appDir, runId, store, form);
  }

  #logged() {
    const { store, form } = this.#session;
    return readJsonl(path.join(this.#paths.browser, 'log.jsonl')).entries
      .filter((e) => e.store === store && e.form === form && e.decision === 'allowed');
  }

  // {toFill, filled, leftEmpty, notInBrief, pagesToSave}, by field name.
  #progress({ page, fields }) {
    const { rows } = this.#rows();
    const out = { toFill: [], filled: [], leftEmpty: [] };
    for (const [name, def] of Object.entries(page.fields)) {
      if (!this.#answered(rows, name, def)) out.leftEmpty.push(name);
      else (this.#isDone(name, def, fields.get(def), rows) ? out.filled : out.toFill).push(name);
    }
    const all = this.#brief.pages.flatMap((p) => Object.entries(p.fields));
    return {
      ...out,
      // approved answers this brief has no field for: somebody has to know they were not typed
      notInBrief: all.some(([, d]) => d.covers === 'all') ? [] : rows.map((r) => r.field).filter((f) => !all.some(([n]) => n === f)),
      pagesToSave: this.#pagesToSave(rows),
    };
  }

  #answered(rows, name, def) {
    return def.covers === 'all' ? rows.length > 0 : rows.some((r) => r.field === name);
  }

  // The pages with an approved answer that this run has not saved yet.
  #pagesToSave(rows) {
    const saved = this.#logged().map((e) => e.result?.saved);
    return this.#brief.pages.filter((p) => p.save.length > 0 && !saved.includes(p.id)
      && Object.entries(p.fields).some(([n, d]) => this.#answered(rows, n, d))).map((p) => p.id);
  }

  #isDone(name, def, found, rows) {
    if (def.kind === 'file') {
      if (found?.value) return found.value === path.basename(this.#fileFor(def));
      // the page may take the field away once it has the file
      const log = this.#logged();
      const opened = log.findLastIndex((e) => e.action === 'goto');
      return log.slice(opened + 1).some((e) => e.action === 'attach' && e.asked.field === name);
    }
    if (!found) return false;
    let wanted;
    try {
      wanted = this.#wanted(def, rows.find((r) => r.field === name).answer);
    } catch (err) {
      if (err instanceof BrowserRefusal) return false; // filling it in says why it cannot be
      throw err;
    }
    return this.#holds(found, wanted);
  }

  // ---- answers ----

  // What the page should show for an approved answer: text, an option's label, or the labels to tick.
  #wanted(def, answer) {
    const label = (value) => {
      if (!def.options) return String(value);
      if (!Object.hasOwn(def.options, String(value))) refuse(`the brief has no option for the answer ${JSON.stringify(value)} to "${def.label}"`);
      return def.options[String(value)];
    };
    if (def.kind === 'checks') {
      if (!Array.isArray(answer)) refuse(`the answer to "${def.label}" must be a list`);
      return answer.map(label);
    }
    if (def.kind === 'tick') {
      if (typeof answer !== 'boolean') refuse(`the answer to "${def.label}" must be true or false`);
      return answer;
    }
    if (def.kind === 'choice') return label(answer);
    if (answer === LINK_OF_UPLOAD) {
      const link = this.#logged().findLast((e) => e.result?.gave)?.result.gave;
      return link ?? refuse('the promo is not uploaded yet, so it has no link');
    }
    if (typeof answer === 'object') refuse(`the answer to "${def.label}" is not text`);
    return String(answer);
  }

  #holds(found, wanted) {
    const held = heldBy(found);
    if (Array.isArray(wanted)) return same(held.map(plain).sort(), wanted.map(plain).sort());
    if (typeof wanted === 'boolean') return held === wanted;
    // a text area may write its line ends in another way
    return found.kind === 'text' ? held.replace(/\r\n/g, '\n') === wanted.replace(/\r\n/g, '\n') : plain(held) === plain(wanted);
  }

  // The brief's field on the page shown, after the checks that come before any change.
  async #fieldToSet(field, kinds, value) {
    const { rows } = this.#rows();
    const pageDef = this.#brief.pages.find((p) => Object.hasOwn(p.fields, field));
    const def = pageDef?.fields[field];
    const row = rows.find((r) => r.field === field);
    if (!row && !(def?.covers === 'all' && rows.length > 0)) {
      refuse(`there is no approved answer for "${field}", so it stays empty`, { leftEmpty: [field] });
    }
    if (!def) refuse(`the brief has no field "${field}"`);
    if (def.kind !== 'file') {
      if (!isAnswer(value, row.answer)) refuse(`that is not the approved answer for "${field}"`);
    }
    if (!kinds.includes(def.kind)) {
      const verb = { text: 'fill', choice: 'select', checks: 'check', tick: 'check', file: 'attach' }[def.kind];
      refuse(`"${field}" is set with "${verb}"`);
    }
    if (def.only && !def.only.some((v) => same(v, row.answer))) {
      refuse(`"${field}" can only be ${def.only.join(' or ')}, whatever was approved`);
    }
    const page = await this.#page();
    const now = await this.#formPage();
    if (now.page !== pageDef) refuse(`"${field}" is on the page "${pageDef.heading}", and "${now.page.heading}" is shown`);
    return { row, def, page, now };
  }

  #set(action, kinds, field, value) {
    return this.#step(action, { field, value }, async () => {
      this.#refuseWhenStopped();
      const { row, def, page, now } = await this.#fieldToSet(field, kinds, value);
      const wanted = this.#wanted(def, row.answer);
      const found = now.fields.get(def);
      if (!found) refuse(`the field "${def.label}" is not on the page; it appears after another answer or button`);
      if (found.disabled) refuse(`the field "${def.label}" is switched off`);
      if (!this.#holds(found, wanted)) await this.#put(page, now.read, def, found, wanted);
      await now.read.dispose();
      await this.#after(page);

      const after = await this.#formPage();
      const held = after.fields.get(def);
      if (!held || !this.#holds(held, wanted)) {
        stopNow(`the field "${def.label}" did not keep the answer (it shows ${JSON.stringify(held ? heldBy(held) : null)})`);
      }
      await after.read.dispose();
      return { page: after.page.id, set: field, shows: heldBy(held), ...this.#progress(after) };
    });
  }

  async #put(page, read, def, found, wanted) {
    const press = async (i, texts) => {
      const never = neverMatch(texts, { agreementsOnly: true });
      if (never) refuse(`"${texts[0]}" is on the never list (${never.id}): only the owner can tick it`);
      await (await read.element(i)).click({ timeout: 10000 });
    };
    const missing = (label, offers) => stopNow(`"${def.label}" does not offer "${label}"; it offers ${list(offers)}`);
    const pick = (options, label) => {
      const option = options.find((o) => plain(o.label) === plain(label)) ?? missing(label, options.map((o) => o.label));
      return option.disabled ? stopNow(`"${label}" is switched off in "${def.label}"`) : option;
    };

    if (found.kind === 'text') return (await read.element(found.i)).fill(wanted);
    if (found.kind === 'radio') {
      const option = pick(found.options, wanted);
      return press(option.i, [option.label, ...option.texts]);
    }
    if (found.kind === 'list') {
      wanted.forEach((label) => pick(found.options, label));
      for (const option of found.options) {
        const want = wanted.some((label) => plain(label) === plain(option.label));
        if (want !== option.checked) await press(option.i, [option.label, ...option.texts]);
      }
      return undefined;
    }
    if (found.kind === 'checkbox') return press(found.i, [found.label, ...found.texts]);
    if (found.kind === 'select') {
      const label = found.options.find((o) => plain(o) === plain(wanted)) ?? missing(wanted, found.options);
      return (await read.element(found.i)).selectOption({ label });
    }
    if (found.kind === 'combobox') {
      await press(found.i, [found.label]);
      await sleep(this.#settle);
      const open = await readPage(page);
      const offered = open.view.items.filter((i) => i.kind === 'option');
      const option = pick(offered, wanted);
      await (await open.element(option.i)).click({ timeout: 10000 });
      return open.dispose();
    }
    return refuse(`the routine cannot set a field of this kind: "${def.label}"`);
  }

  // The file a field is for, made or approved in this run.
  #fileFor(def) {
    const { rows, seen } = this.#rows();
    if (def.file === 'data-safety') {
      const file = path.join(this.#paths.forms, 'data_safety.csv');
      let text = null;
      try {
        text = readFileSync(file, 'utf8');
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      if (text === null || text !== dataSafetyCsv({ play: { 'data-safety': rows } })) {
        refuse(`the import file does not hold the approved answers; make it again (sl-ready forms): ${file}`);
      }
      return file;
    }
    if (def.file === 'promo-wide') {
      const { cuts } = JSON.parse(readFileSync(this.#paths.cuts, 'utf8'));
      const promos = cuts.filter((c) => c.preset === 'promo-wide');
      if (promos.length !== 1) refuse(`the run has ${promos.length} wide promo cuts, and one is needed`);
      const id = `video/${promos[0].id}`;
      const { appDir, runId } = this.#session;
      if (!seen[id] || itemFingerprint(appDir, runId, id) !== seen[id]) refuse(`${id} is not approved as it is now`);
      return path.join(this.#paths.cutsDir, promos[0].file);
    }
    return refuse(`the brief names a file the routine does not have: ${def.file}`);
  }

  // ---- pressing ----

  // The visible buttons with this name. Refuses when anything a person could read on one is on the never list.
  #buttonsNamed(view, target, { one = false } = {}) {
    const buttons = view.items.filter((i) => i.kind === 'button');
    const wide = buttons.filter((b) => [b.name, ...b.texts].some((t) => plain(t) === plain(target) || spoken(t) === spoken(target)));
    for (const button of wide) {
      const never = neverMatch([button.name, ...button.texts]);
      if (never) refuse(`"${target}" is on the never list (${never.id}): the routine never presses it`, { texts: button.texts });
    }
    if (!one) return wide;
    let found = buttons.filter((b) => plain(b.name) === plain(target));
    if (found.some((b) => b.inScope)) found = found.filter((b) => b.inScope);
    if (found.length !== 1) refuse(`the page has ${found.length} buttons called "${target}", and one is needed`);
    const [button] = found;
    if (button.disabled) refuse(`"${target}" is switched off`);
    if (button.face && !spoken(button.face).includes(spoken(target))) {
      refuse(`"${target}" shows other words on the page: "${button.face}"`);
    }
    return button;
  }

  // Everything the page would store is looked at, and photographed, before it is stored.
  async #beforeSaving(now, target, does) {
    const progress = this.#progress(now);
    for (const name of progress.leftEmpty) {
      const found = now.fields.get(now.page.fields[name]);
      if (found && !isEmpty(heldBy(found))) {
        stopNow(`the field "${found.label}" already holds ${JSON.stringify(heldBy(found))}, and no approved answer covers it`);
      }
    }
    if (progress.toFill.length > 0) refuse(`not filled in yet: ${progress.toFill.join(', ')}`, { toFill: progress.toFill });
    if (does === 'save' && progress.filled.length === 0) refuse('there is no approved answer on this page, so there is nothing to save');
    const unticked = now.page.ownerTicks.filter((label) => !now.read.view.items
      .some((i) => i.kind === 'checkbox' && plain(i.label) === plain(label) && i.checked));
    if (unticked.length > 0) {
      const why = `only the owner can tick ${list(unticked)}`;
      if (this.#mode !== 'live') stopNow(why);
      throw new BrowserRefusal('waiting', `waiting for the owner: ${why}, in the routine's Chrome window; then press "${target}" again`);
    }
    const many = this.#brief.pages.length > 1;
    const name = many ? `${now.page.id}-filled` : 'filled';
    const picture = await this.#photograph(name);
    const { store, form } = this.#session;
    appendJsonl(path.join(this.#paths.browser, 'log.jsonl'), {
      at: new Date().toISOString(), store, form, action: 'picture', asked: { name, before: target }, decision: 'allowed', result: { picture },
    });
    return { picture, filled: progress.filled, leftEmpty: progress.leftEmpty };
  }

  async #afterSaving(page, briefPage, before) {
    await this.#after(page);
    const end = Date.now() + this.#patience;
    for (;;) {
      const { view, dispose } = await readPage(page);
      await dispose();
      const told = view.items.filter((i) => i.type === 'alert' || i.type === 'status').map((i) => i.text);
      const bad = told.find((t) => FAILED.test(t.replace(/’/g, "'")) || WARNING.test(t));
      if (bad) stopNow(`after saving, the page says: "${bad}"`);
      if (told.length > 0) before.says = told.join(' | ');
      if (briefPage.gives) {
        // what the page gives back is read by the driver, so that no link can be made up
        const link = view.items.map((i) => (i.type === 'control' ? [i.name, i.value].join(' ') : i.text)).join(' ')
          .match(/https:\/\/(?:youtu\.be\/|(?:www\.)?youtube\.com\/watch\?v=)[\w-]{11}(?![\w-])/)?.[0];
        if (link) before.gave = link;
      }
      if ((told.length > 0 && !briefPage.gives) || before.gave) break;
      if (Date.now() >= end) {
        if (briefPage.gives) stopNow('the page gave no link for the uploaded video');
        break;
      }
      await sleep(200);
    }
    if (briefPage.ownerNext) before.ownerNext = briefPage.ownerNext;
  }
}
