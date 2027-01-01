// One whole Store run on each sample profile, through the command-line scripts and the review page's
// HTTP interface, as a session would drive it. The canned inputs below stand for what a session, the
// reviewer agents and the owner write; no file a script owns is edited here.
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { openSession } from '../lib/browser-window.mjs';
import { BROWSER_PORT } from '../lib/browser.mjs';
import { PINNED } from '../lib/push.mjs';
import { servePages } from './fixtures/pages/serve.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const now = new Date();
const TODAY = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2));

// Stand-ins first on PATH: a rehearsal must start none of these.
const standIns = tmpDir();
const called = path.join(standIns, 'called.txt');
for (const name of ['fastlane', 'security', 'bundle']) {
  writeFileSync(path.join(standIns, name), `#!/bin/sh\necho "${name} $*" >> '${called}'\nexit 1\n`);
  chmodSync(path.join(standIns, name), 0o755);
}
const ENV = {
  ...process.env,
  PATH: `${standIns}${path.delimiter}${process.env.PATH}`,
  STORELAUNCH_REGISTRY: path.join(standIns, 'projects.json'),
};

const script = (name) => path.join(ROOT, 'bin', `sl-${name}.mjs`);

// A stopped test run must not leave a browser window behind: only the keepers these folders recorded.
const windows = new Set();
process.on('SIGTERM', () => process.exit(1));
process.on('exit', () => {
  for (const dir of windows) {
    const open = openSession(dir);
    if (open) process.kill(open.pid, 'SIGTERM');
  }
});

const freePort = () => new Promise((resolve) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

// Not spawnSync: the stand-in pages are served by this process, which has to stay free to answer.
const browserCli = (args) => new Promise((resolve) => {
  execFile(process.execPath, [script('browser'), ...args], { env: ENV, timeout: 60000 }, (err, stdout, stderr) => {
    resolve({ status: err ? err.code : 0, stdout, stderr });
  });
});

// The store forms, one command at a time as an agent works: one saved, one stopped by a changed page.
async function browserStage(s, runDir) {
  const profileDir = path.join(s.home, 'chrome');
  windows.add(profileDir);
  const port = await freePort();
  assert.notEqual(port, BROWSER_PORT);
  const pages = await servePages();
  const changed = await servePages({ changed: true });
  const answers = readJson(path.join(runDir, 'forms', 'answers.json'));
  const inBrowser = path.join(runDir, 'browser');

  const sl = async (store, form, command, ...args) => {
    const done = await browserCli([command, ...args, '--dir', s.dir, '--store', store, '--form', form,
      '--port', String(port), '--profile-dir', profileDir]);
    const said = `sl-browser ${command} ${store} ${form} ${args.join(' ')}\n${done.stdout}\n${done.stderr}`;
    return { ...done, said, result: done.stdout.trim() === '' ? null : JSON.parse(done.stdout) };
  };
  const ok = async (...call) => {
    const done = await sl(...call);
    assert.equal(done.status, 0, done.said);
    return done.result;
  };
  const no = async (kind, why, ...call) => {
    const done = await sl(...call);
    assert.equal(done.status, 1, done.said);
    assert.match(done.result?.[kind] ?? '', why, done.said);
    return done.result;
  };
  const openAt = (server) => ['open', '--at', server.origin, '--headless'];
  const out = {};

  try {
    // Play was skipped: its answers were drafted and approved, and still nothing opens
    assert.ok(answers.play.price.length > 0);
    await no('refused', /play is skipped: /, 'play', 'price', ...openAt(pages));
    assert.equal(openSession(profileDir), null, 'no window was opened, so nothing was typed');

    // nothing of the category form is drafted, and an answer made up after the approval would not be approved
    assert.equal(answers.apple.category, undefined);
    await no('refused', /no approved answers for form\/apple\/category/, 'apple', 'category', ...openAt(pages));

    const privacy = (...call) => ok('apple', 'privacy', ...call);
    const approved = Object.fromEntries(answers.apple.privacy.map((r) => [r.field, r.answer]));
    assert.deepEqual(Object.keys(approved).sort(), ['dataCollected', 'privacyPolicyUrl']);
    await privacy(...openAt(pages));
    await privacy('goto', '--url', `${pages.origin}/apple-privacy.html`);
    assert.match(JSON.stringify((await privacy('snapshot')).outline), /App Privacy/);
    await privacy('click', '--on', 'Get Started');
    await privacy('select', '--field', 'dataCollected', '--value', String(approved.dataCollected));
    await no('refused', /never list/, 'apple', 'privacy', 'click', '--on', 'Submit for review');
    const first = await privacy('click', '--on', 'Save');
    assert.equal(first.saved, 'questions');
    assert.deepEqual(first.pagesToSave, ['policy']);
    assert.match(first.ownerNext, /press Publish/);
    out.ownerNext = first.ownerNext;
    await privacy('goto', '--url', `${pages.origin}/apple-privacy-policy.html`);
    await privacy('fill', '--field', 'privacyPolicyUrl', '--value', approved.privacyPolicyUrl);
    const second = await privacy('click', '--on', 'Save');
    assert.equal(second.saved, 'policy');
    assert.deepEqual(second.pagesToSave, []);
    // what the console stored is what the owner approved, and the field with no answer stayed empty
    assert.deepEqual(pages.saved.map((x) => [x.page, x.values]), [
      ['/apple-privacy.html', { dataCollected: String(approved.dataCollected) }],
      ['/apple-privacy-policy.html', { privacyPolicyUrl: approved.privacyPolicyUrl, privacyChoicesUrl: '' }],
    ]);
    for (const name of ['questions', 'policy']) {
      assert.ok(existsSync(path.join(inBrowser, `apple-privacy-${name}-filled.png`)), `${name}: no picture of the filled page`);
    }

    // the age rating page has changed: the form ends there
    await ok('apple', 'age-rating', ...openAt(changed));
    const stop = await no('stopped', /a warning: /, 'apple', 'age-rating', 'goto', '--url', `${changed.origin}/apple-age-rating.html`);
    assert.deepEqual(stop.answers, answers.apple['age-rating']);
    await no('refused', /hand step now/, 'apple', 'age-rating', 'select', '--field', 'madeForKids', '--value', 'false');
    const stops = readFileSync(path.join(inBrowser, 'stops.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(stops.map((x) => [x.store, x.form]), [['apple', 'age-rating']]);
    assert.ok(existsSync(stops[0].picture));
    out.stop = stops[0];
    assert.deepEqual(changed.saved, [], 'nothing of the stopped form was saved');
    assert.deepEqual([...pages.never, ...changed.never], []);
  } finally {
    const closed = await browserCli(['close', '--profile-dir', profileDir]);
    await pages.close();
    await changed.close();
    assert.equal(closed.status, 0, closed.stderr);
  }
  assert.equal(openSession(profileDir), null);
  return out;
}

// One session: its app folder, its scratch folder for the canned inputs, and the scripts.
function session(kind) {
  const home = tmpDir();
  const dir = path.join(home, 'app');
  const inputs = path.join(home, 'inputs');
  mkdirSync(inputs);
  const run = (name, args, { exit = 0, text = false } = {}) => {
    const done = spawnSync(process.execPath, [script(name), ...args], { encoding: 'utf8', env: ENV, maxBuffer: 64 * 1024 * 1024 });
    const said = `sl-${name} ${args.join(' ')}\n${done.stdout.slice(-4000)}\n${done.stderr.slice(-4000)}`;
    assert.equal(done.status, exit, said);
    if (text) return done.stdout;
    return done.stdout.trim() === '' ? { stderr: done.stderr } : JSON.parse(done.stdout);
  };
  const sl = (name, ...args) => run(name, [...args, '--dir', dir]);
  const given = (file, value) => {
    const full = path.join(inputs, file);
    if (typeof value === 'string') writeFileSync(full, value);
    else writeJson(full, value);
    return full;
  };
  return { kind, home, dir, run, sl, given };
}

function phase(s, id, name) {
  s.sl('run', 'phase', id, name);
  assert.equal(s.sl('run', 'show').phase, name);
}

// The review page as its own script: GET the run, POST a choice.
async function reviewPage(t, s) {
  const child = spawn(process.execPath, [script('review'), '--dir', s.dir, '--port', '0'], { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  const url = await new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    child.stderr.on('data', (c) => { err += c; });
    child.stdout.on('data', (c) => {
      out += c;
      try {
        resolve(JSON.parse(out).url);
      } catch { /* not all of it yet */ }
    });
    child.once('exit', (code) => reject(new Error(`sl-review ended with ${code}: ${err}`)));
  });
  const ask = async (route, body) => {
    // a connection of its own each time: spawnSync holds this process for longer than the server keeps an idle
    // one open, and a reused socket that has been closed fails the request
    const res = await fetch(new URL(route, url), body === undefined ? { headers: { connection: 'close' } } : {
      method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: /json/.test(res.headers.get('content-type')) ? await res.json() : await res.arrayBuffer() };
  };
  const view = async () => (await ask('/api/run')).body;
  const items = async () => (await view()).sections.flatMap((x) => x.groups.flatMap((g) => g.items));
  const mark = async (itemId, state, note) => {
    const res = await ask('/api/decision', { itemId, state, ...(note ? { note } : {}) });
    assert.equal(res.status, 200, `${itemId}: ${res.body.error}`);
  };
  const approveRest = async (except = []) => {
    for (const item of await items()) {
      if (item.state === null && !except.includes(item.id)) await mark(item.id, 'ok');
    }
  };
  return { ask, view, items, mark, approveRest, stop: () => child.kill() };
}

const shot = (id, scene, order, caption) => ({ id, scene, use: 'screenshot', interface: 'on', order, caption });
const SHOTS = [
  shot('bed', 'first-bed', 1, 'Grow your own garden'),
  shot('menu', 'planting-menu', 2, 'Choose what to plant'),
  shot('water', 'watering', 3, 'Water it and watch'),
  shot('harvest', 'harvest', 4, 'Bring in the harvest'),
];

function draftList(main) {
  const presets = [`preview-${main}`, 'promo-wide'];
  const clip = (id, scene, order) => ({ id, scene, use: 'video', interface: 'on', order, seconds: 15, settings: { presets } });
  const icon = (id, scene, order, settings) => ({ id, scene, use: 'icon', interface: 'off', order, ...(settings ? { settings } : {}) });
  return {
    mainTarget: main,
    scenes: [
      ...SHOTS, clip('clip-water', 'watering', 5), clip('clip-harvest', 'harvest', 6),
      icon('sprout', 'icon-sprout', 7), icon('can', 'icon-watering-can', 8), icon('sprout-side', 'icon-sprout', 9, { view: 'side' }),
    ],
  };
}

const FINDINGS = [
  [1, 'Similar games show the whole garden in their first picture.', 'seen'],
  [4, 'Store suggestions offer "garden" and "plants" together.', 'seen'],
  [5, 'Captions of three or four words are common.', 'estimate'],
  [7, 'Reviews ask for no timers.', 'seen'],
  [8, 'Similar games ask between 1.99 and 4.99 dollars.', 'published'],
].map(([area, text, sureness]) => ({ area, date: TODAY, source: 'canned for the rehearsal', sureness, text }));

const listing = (profile) => ({
  apple: {
    name: profile.storeNames.apple,
    subtitle: 'A calm garden to grow',
    keywords: 'plants,seeds,pond,greenhouse,calm,harvest',
    promotionalText: 'Plant a bed, water it and watch it grow.',
    description: 'Plant a bed, water it and watch it grow. Harvest and sell at the market stall. No timers.',
    whatsNew: 'First release.',
    reviewNotes: 'No sign-in is needed.',
  },
  play: {
    title: profile.storeNames.play,
    shortDescription: 'Plant, water and harvest a calm garden with no timers.',
    fullDescription: 'Plant a bed, water it and watch it grow. Harvest and sell at the market stall. No timers.',
  },
});

const editFor = (profile, sizes) => ({
  cuts: [[`preview-${profile.devices.mainTarget}`, 'preview'], ['promo-wide', 'promo']].map(([preset, id]) => ({
    id,
    preset,
    size: sizes[preset],
    clips: ['clip-water', 'clip-harvest'].map((entry) => ({ source: `frames/${entry}@${sizes[preset]}`, in: 0, out: 7.5 })),
    captions: [{ text: 'Watch it grow', from: 1, to: 4, place: 'top' }],
    music: { file: profile.audio.music[0], gainDb: -6, fadeOut: 1 },
  })),
});

const dimensions = async (file) => {
  const { width, height } = await sharp(file).metadata();
  return `${width}x${height}`;
};

async function storeRun(t, { kind, stopAndResume = false, redoAlone = false }) {
  const s = session(kind);
  const main = kind;
  const store = path.join(s.dir, 'store');
  const listingDir = path.join(store, 'listing');
  let id;
  let runDir;
  let profile;
  let page;
  const stage = async (name, fn) => {
    const started = Date.now();
    let failure = null;
    await t.test(name, async () => {
      try {
        await fn();
      } catch (err) {
        failure = err;
        throw err;
      }
    });
    t.diagnostic(`${kind}: ${name}: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    // later stages stand on this one
    if (failure) throw new Error(`${kind}: stopped at "${name}"`);
  };

  await stage('a new sample app and a new run', () => {
    s.run('sample', ['new', s.dir, '--profile', kind]);
    id = s.sl('run', 'new', '--app', 'Sample App', '--stores', 'apple,play').id;
    runDir = path.join(store, 'runs', id);
    profile = s.sl('profile', 'show');
    // what the researcher and icon reviewer briefs are handed
    assert.ok(profile.description?.length > 0, 'the sample profile has a one-line description');
    assert.ok(profile.genre?.length > 0);
    assert.equal(s.sl('run', 'latest').phase, 'ready');
  });

  await stage('readiness names the planted faults', () => {
    const result = s.sl('ready');
    assert.deepEqual(result.blockedStores, ['play']);
    const lines = readJson(path.join(runDir, 'readiness.json')).lines;
    const level = (lineId) => lines.find((l) => l.id === lineId)?.level;
    assert.equal(level('build.play.bundle'), 'BLOCKER');
    assert.equal(level('record.play'), 'BLOCKER');
    assert.equal(level('links.privacy'), 'NEEDS_OWNER');
    assert.equal(level('licence.3.note'), 'NEEDS_OWNER');
    assert.equal(level('notes.banned-word'), 'NEEDS_OWNER');
    assert.ok(existsSync(result.report));
    assert.ok(existsSync(path.join(store, 'legal', 'privacy.draft.md')));
  });

  let finding;
  await stage('research', () => {
    phase(s, id, 'research');
    const added = s.sl('research', 'add', '--from', s.given('findings.json', FINDINGS));
    assert.equal(added.added, FINDINGS.length);
    finding = added.ids[0];
    const main1 = main === 'tablet' ? 'shots/apple-shot-ipad-13/1' : 'shots/apple-shot-iphone-large/1';
    s.sl('research', 'why', finding, '--item', main1, '--reason', 'Leads with the garden', '--run', id);
  });

  await stage('shot list', () => {
    phase(s, id, 'plan');
    s.sl('library', 'check');
    s.sl('shotlist', 'expand', '--draft', s.given('draft.json', draftList(main)));
    assert.equal(s.sl('shotlist', 'check').ok, true);
    const list = readJson(path.join(runDir, 'shotlist.json'));
    const slots = list.scenes.find((e) => e.id === 'bed').sizes.map((x) => x.slot);
    const isTablet = (slot) => /ipad|tablet/.test(slot);
    assert.equal(isTablet(slots[0]), main === 'tablet', `the ${main} slots come first: ${slots.join(', ')}`);
    const firstOther = slots.findIndex((x) => isTablet(x) !== (main === 'tablet'));
    assert.ok(firstOther === -1 || slots.slice(firstOther).every((x) => isTablet(x) !== (main === 'tablet')), slots.join(', '));
  });

  let shootStamp;
  await stage('shoot', () => {
    phase(s, id, 'shoot');
    const shoot = s.sl('shoot');
    assert.deepEqual(shoot.failed, []);
    assert.ok(shoot.made.length > 0);
    shootStamp = statSync(path.join(runDir, 'shoot', 'shoot.json')).mtimeMs;
  });

  if (stopAndResume) {
    await stage('stopped after the shoot, then resumed', () => {
      // a new session knows only the folder
      const found = s.sl('run', 'latest');
      assert.equal(found.id, id);
      assert.equal(found.phase, 'shoot');
    });
  }

  await stage('screenshots and feature graphic', async () => {
    phase(s, id, 'shots');
    const made = s.sl('shots');
    assert.deepEqual(made.problems, []);
    const bySlot = Map.groupBy(made.written, (w) => w.slot);
    const wanted = { 'apple-shot-ipad-13': '2064x2752', 'play-feature-graphic': '1024x500' };
    if (main === 'phone') wanted['apple-shot-iphone-large'] = '1320x2868';
    for (const [slot, size] of Object.entries(wanted)) {
      const first = bySlot.get(slot)?.[0];
      assert.ok(first, `nothing was made for ${slot}`);
      const [w, h] = (await dimensions(path.join(listingDir, first.file))).split('x').map(Number);
      // a landscape app's screenshots are the portrait slot turned
      const turned = main === 'tablet' && slot !== 'play-feature-graphic';
      assert.equal(`${w}x${h}`, turned ? size.split('x').reverse().join('x') : size, slot);
    }
    s.sl('library', 'add', '--file', path.join(runDir, 'shoot', 'stills', 'sprout@1024x1024.png'), '--kind', 'render',
      '--scene', 'icon-sprout', '--size', '1024x1024', '--interface', 'off', '--run', id);
  });

  await stage('icon options', async () => {
    phase(s, id, 'icon');
    assert.equal(s.sl('icon', 'check').ok, true);
    const made = s.sl('icon', 'options');
    assert.equal(made.options.length, 3);
    assert.ok(existsSync(made.sheet));
    assert.equal(await dimensions(path.join(listingDir, 'play', 'en-US', 'images', 'icon.png')), '512x512');
  });

  await stage('preview, promo and contact sheets', () => {
    phase(s, id, 'video');
    const list = readJson(path.join(runDir, 'shotlist.json'));
    const sizes = Object.fromEntries(list.scenes.find((e) => e.id === 'clip-water').sizes.map((x) => [x.slot, x.size]));
    // the session writes the edit into the run folder: sl-cut reads it from there
    writeJson(path.join(runDir, 'edit.json'), editFor(profile, sizes));
    const cut = s.sl('cut');
    assert.deepEqual(cut.cuts.map((c) => [c.id, c.ok, c.problems]), [['preview', true, []], ['promo', true, []]]);
    for (const c of cut.cuts) assert.equal(c.measured.audioCodec, 'aac', `${c.id} has sound`);
    assert.ok(existsSync(path.join(listingDir, 'apple', 'previews', 'en-US', '01_preview.mp4')));
    assert.equal(s.sl('contact').sheets.length, 2);
    assert.equal(s.sl('library', 'find', '--kind', 'cut').length, 1, 'the promo is kept for later sections');
  });

  await stage('store text', () => {
    phase(s, id, 'copy');
    const wrote = s.sl('copy', 'write', '--from', s.given('listing.json', listing(profile)));
    assert.equal(wrote.filed, true);
    assert.equal(s.sl('copy', 'check').ok, true);
  });

  await stage('pricing pause', () => {
    phase(s, id, 'price');
    assert.equal(s.sl('price').needsDecision, true);
    s.sl('price', 'decide', '--amount', '2.99', '--currency', 'USD', '--on', TODAY);
    // what the review page shows is the decided price, with no further step
    const shown = readJson(path.join(runDir, 'price.json'));
    assert.equal(shown.amount, 2.99);
    assert.equal(shown.needsDecision, false);
  });

  await stage('the audience, account and upkeep confirmations are recorded', () => {
    const cleared = [
      'audience.decided', 'account.apple.paid-apps-agreement', 'account.banking', 'account.tax', 'account.eu-trader',
      'account.play.testers', 'upkeep.renewals', 'upkeep.reduced-fee',
    ];
    const open = () => {
      s.sl('ready');
      return readJson(path.join(runDir, 'readiness.json')).lines.filter((l) => l.level === 'NEEDS_OWNER').map((l) => l.id);
    };
    const before = open();
    for (const lineId of cleared) assert.ok(before.includes(lineId), `${lineId} is open before`);
    const said = (...args) => s.sl('profile', 'decide', ...args, '--on', TODAY);
    said('audience', '--apple-kids', 'no', '--play-ages', '13-15,16-17,18+');
    for (const what of ['paid-apps-agreement', 'banking', 'tax', 'eu-trader', 'play-closed-test', 'renewals', 'reduced-fee']) said(what);
    const after = open();
    for (const lineId of cleared) assert.ok(!after.includes(lineId), `${lineId} is cleared`);
  });

  await stage('forms, readiness again, validation', () => {
    assert.equal(s.sl('ready', 'forms', '--draft').ok, true);
    // the price is decided and there is store text now, so readiness is read again
    assert.deepEqual(s.sl('ready').blockedStores, ['play']);
    const checked = s.sl('validate');
    assert.deepEqual(checked.failures, []);
    assert.equal(checked.ok, true);
  });

  await stage('reviewer round', () => {
    const { batches } = s.sl('review-batches');
    assert.ok(batches.some((b) => b.kind === 'shots') && batches.some((b) => b.kind === 'video'));
    for (const batch of batches) assert.ok(existsSync(batch.brief) && batch.items.every((i) => existsSync(i.file)));
    batches.forEach((batch, i) => {
      const reply = i === 0 ? `${batch.items[0].itemId} | note | The first caption could be shorter.` : 'no findings';
      const recorded = s.sl('review-batches', 'record', '--from', s.given(`${batch.id}.txt`, reply));
      assert.deepEqual(recorded.refused, []);
      assert.deepEqual(recorded.sendBack, {});
    });
  });

  const changedItem = main === 'tablet' ? 'shots/apple-shot-ipad-13/1' : 'shots/apple-shot-iphone-large/1';

  await stage('review page: one change, the rest ok', async () => {
    phase(s, id, 'review');
    page = await reviewPage(t, s);
    for (const route of ['/', '/page.js', '/page.css']) assert.equal((await page.ask(route)).status, 200);
    const shown = await page.items();
    const ids = shown.map((i) => i.id);
    for (const wanted of ['icon', changedItem, 'video/preview', 'video/promo', 'copy/apple/name', 'form/apple/privacy', 'price']) {
      assert.ok(ids.includes(wanted), `${wanted} is on the page`);
    }
    assert.equal(ids.indexOf(changedItem) < ids.findIndex((x) => x.startsWith('shots/') && x !== changedItem), true, 'the main target leads');
    assert.match(shown.find((i) => i.id === changedItem).why, /research .*Reviewer:/);
    for (const item of shown.filter((i) => i.files?.length)) assert.equal((await page.ask(item.files[0].url)).status, 200, item.id);

    const picked = await page.ask('/api/icon-choice', { id: 'can' });
    assert.equal(picked.status, 200);
    await page.mark(changedItem, 'change', 'Shorter captions, please.');
    await page.approveRest([changedItem]);
    assert.equal((await page.ask('/api/approve', {})).status, 409, 'a change holds the approval back');
    assert.equal(s.sl('decide', 'approved').ok, false);
    assert.equal(s.run('push', ['--dir', s.dir], { exit: 1 }).stderr.includes('nothing was sent'), true);
  });

  await stage('the change is redone and becomes a style rule', async () => {
    assert.deepEqual(s.sl('decide', 'changes').map((c) => [c.stage, c.items.map((i) => i.itemId)]), [['shots', [changedItem]]]);
    const redone = s.sl('decide', 'redo', 'shots');
    assert.ok(redone.cleared.includes(changedItem));
    assert.equal(s.sl('run', 'show').phase, 'shots');
    const [rule] = s.sl('decide', 'rules', 'shots').rules;
    assert.equal(rule.candidate, true);
    s.sl('decide', 'word-rule', rule.id, 'Keep screenshot captions to three words.');
    assert.equal(s.sl('profile', 'show').styleRules[0].state, 'rule');

    const changed = (await page.items()).find((i) => i.id === changedItem);
    const before = Buffer.from((await page.ask(changed.files[0].url)).body);
    const draft = draftList(main);
    draft.scenes = draft.scenes.map((e) => (e.id === 'bed' ? { ...e, caption: 'Grow a garden' } : e));
    s.sl('shotlist', 'expand', '--draft', s.given('draft-2.json', draft));
    assert.deepEqual(s.sl('shots').problems, []);
    const remade = (await page.items()).find((i) => i.id === changedItem);
    assert.ok(!before.equals(Buffer.from((await page.ask(remade.files[0].url)).body)), 'the picture was remade');
    assert.equal(s.sl('validate').ok, true);

    phase(s, id, 'review');
    await page.mark(changedItem, 'ok');
    await page.approveRest();
    const done = await page.ask('/api/approve', {});
    assert.equal(done.status, 200, done.body.error);
    assert.equal(s.sl('decide', 'approved').ok, true);
  });

  if (redoAlone) {
    await stage('the screenshots redone alone: the approval no longer holds', async () => {
      assert.deepEqual(s.sl('shots', '--template', 'caption-bottom').problems, []);
      const held = s.sl('decide', 'approved');
      assert.equal(held.ok, false);
      assert.ok(held.reason.includes(changedItem), held.reason);
      assert.ok(!held.reason.includes('play-feature-graphic'), 'what did not change keeps its mark');
      assert.equal(s.run('push', ['--dir', s.dir], { exit: 1 }).stderr.includes('nothing was sent'), true);
      assert.equal((await page.view()).approvedAt, null);

      // the way a session redoes it: point back, run the stage, mark what it remade, approve
      s.sl('decide', 'redo', 'shots');
      assert.deepEqual(s.sl('shots', '--template', 'caption-bottom').problems, []);
      assert.equal(s.sl('validate').ok, true);
      phase(s, id, 'review');
      await page.approveRest();
      assert.equal((await page.ask('/api/approve', {})).status, 200);
      assert.equal(s.sl('decide', 'approved').ok, true);
    });
  }

  await stage('the picked icon is applied and the push rehearsed', () => {
    const applied = s.sl('icon', 'apply');
    assert.equal(applied.applied, true);
    assert.equal(applied.choice, 'can');
    assert.equal(s.sl('validate').ok, true);
    phase(s, id, 'push');
    const result = s.sl('push');
    assert.equal(result.mode, 'rehearsal');
    const state = Object.fromEntries(result.stores.map((x) => [x.store, x.state]));
    assert.deepEqual(state, { apple: 'rehearsed', play: 'skipped' });
    assert.match(result.stores.find((x) => x.store === 'play').why, /app bundle/);
    const would = readJson(path.join(runDir, 'push', 'would-send.json'));
    assert.deepEqual(would.stores.map((x) => x.store), ['apple']);
    const [apple] = would.stores;
    assert.deepEqual(apple.problems, []);
    for (const [key, value] of Object.entries(PINNED.apple)) assert.ok(apple.args.includes(`${key}:${value}`), key);
    assert.ok(apple.args.includes('price:2.99'));
    assert.ok(apple.files.some((f) => /^screenshots\//.test(f.file)));
    assert.ok(apple.files.some((f) => /^previews\//.test(f.file)));
    assert.ok(apple.files.some((f) => /description\.txt$/.test(f.file)));
    assert.deepEqual(readJson(path.join(runDir, 'push', 'result.json')), result);
    assert.ok(!existsSync(called), `started in a rehearsal: ${existsSync(called) ? readFileSync(called, 'utf8') : ''}`);
  });

  let browsed;
  await stage('browser rehearsal from the approved run', async () => {
    browsed = await browserStage(s, runDir);
  });

  await stage('summary, and the run is done', () => {
    phase(s, id, 'summary');
    const text = s.run('summary', ['--dir', s.dir], { text: true });
    assert.equal(readFileSync(path.join(runDir, 'summary.md'), 'utf8'), text);
    assert.doesNotMatch(text, /\[object Object\]/);
    assert.match(text, /Apple takes the icon from the build/);
    assert.match(text, /Would be pushed: the App Store\./);
    assert.match(text, /Google Play was skipped/);
    assert.doesNotMatch(text, /price is not decided/i);
    assert.ok(text.includes('Fill the age-rating form in App Store Connect by hand.'), text);
    assert.ok(text.includes(browsed.stop.reason) && text.includes('madeForKids: no'), text);
    assert.ok(text.includes(`- App Store, privacy: ${browsed.ownerNext}`), text);
    s.sl('run', 'phase', id, 'done');
    assert.equal(s.sl('run', 'latest'), null);
    assert.equal(s.sl('run', 'show', id).phase, 'done');
    // nothing remade the shoot after it was made
    assert.equal(statSync(path.join(runDir, 'shoot', 'shoot.json')).mtimeMs, shootStamp);
    assert.ok(!existsSync(called));
  });

  page?.stop();
  rmSync(s.home, { recursive: true, force: true });
}

test('a whole rehearsal run of the phone-first sample, stopped once and resumed', async (t) => {
  await storeRun(t, { kind: 'phone', stopAndResume: true });
});

test('a whole rehearsal run of the tablet-first sample, with one stage redone alone', async (t) => {
  await storeRun(t, { kind: 'tablet', redoAlone: true });
});

// Open: these need a decision before they can be written.
test.todo('run.json records what each stage produced and the blockers (no script writes either)');
test.todo('a listing in more than one language (only the first locale is composed, shown, validated and pushed)');
test.todo('a promo for an app with no music (a silent cut of our own presets fails its check)');
