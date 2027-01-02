// The readiness check (design 6.4): one function per check, each returning readiness lines
// {id, store, level, text, fix?}. It reads; the only thing it writes besides its report is a draft of a
// web page that does not answer.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runDetect } from './adapter.mjs';
import { appPaths, partDir, runPaths } from './paths.mjs';
import { loadProfile } from './profile.mjs';
import { STORES, loadRun, writeJsonAtomic } from './run-record.mjs';
import { assertValid } from './schema.mjs';
import { entry, questions, stale } from './specs.mjs';
import { storeState } from './stores.mjs';

const DEVICES = ['phone', 'tablet'];
const STORE_NAMES = { apple: 'Apple', play: 'Google Play' };
const CONSOLES = { apple: 'App Store Connect', play: 'Play Console' };
const NOT_CHECKED = 'not checked yet: the live store check is built when an app is picked';

const line = (id, store, level, text, fix) => ({ id, store, level, text, ...(fix ? { fix } : {}) });
const ok = (id, store, text) => line(id, store, 'OK', text);
const need = (id, store, text, fix) => line(id, store, 'NEEDS_OWNER', text, fix);
const block = (id, store, text, fix) => line(id, store, 'BLOCKER', text, fix);

// Free only when the owner has decided so; until then the app counts as one to be sold.
const isFree = ({ price }) => Boolean(price.decidedOn) && price.amount === 0
  && !price.products.some((p) => p.amount > 0);

// Everything the checks read, gathered once.
export function readinessContext(appDir, stores = [...STORES], { today = new Date().toLocaleDateString('en-CA') } = {}) {
  const profile = loadProfile(appDir);
  let detected = null;
  let detectError = null;
  try {
    detected = runDetect(appDir);
  } catch (err) {
    detectError = err.message;
  }
  return { appDir, profile, stores, today, detected, detectError, state: storeState(appDir, profile) };
}

export function checkBuilds({ profile, stores, detected, detectError }) {
  if (!detected) {
    return stores.map((s) => block(`build.${s}.detect`, s, `The build settings could not be read: ${detectError}`,
      'Fix the detect command in the profile, then run the check again.'));
  }
  const lines = [];
  for (const store of stores) {
    const name = STORE_NAMES[store];
    const format = store === 'play' ? 'Android app bundle' : 'iOS build';
    if (detected.bundle?.[store] === true) {
      lines.push(ok(`build.${store}.bundle`, store, `The project makes an ${format}.`));
    } else {
      lines.push(block(`build.${store}.bundle`, store, `There is no ${format} for ${name}.`,
        store === 'play' ? 'Switch the app bundle on in the build settings or build script.' : 'Set up the iOS build.'));
    }
    if (store === 'play' && detected.bundle?.play === true) {
      const limits = entry('play-bundle-size');
      lines.push(need('build.play.size', 'play',
        `The bundle's size is not measured here. Play allows ${limits.baseModuleMaxMB} MB for the base module (${limits.measure}).`,
        'Read the size in Play Console after the first upload.'));
    }
    const built = detected[store];
    if (!Array.isArray(built)) {
      lines.push(need(`devices.${store}.detected`, store, `What the ${name} build installs on was not detected.`));
      continue;
    }
    for (const device of DEVICES) {
      const id = `devices.${store}.${device}`;
      const wanted = profile.devices[store].includes(device);
      const installs = built.includes(device);
      if (wanted && installs) lines.push(ok(id, store, `${name}: ${device}s are supported and the build installs on them.`));
      else if (wanted) {
        lines.push(block(id, store, `${name}: the profile confirms ${device}s but the build does not install on them.`,
          'Change the build settings, or the confirmed devices.'));
      } else if (installs) {
        lines.push(need(id, store, `${name}: the build installs on ${device}s, which the profile does not confirm.`,
          `Confirm ${device}s, or leave them out in the build or in the store's device rules.`));
      } else lines.push(ok(id, store, `${name}: ${device}s are not supported, by choice.`));
    }
  }
  lines.push(detected.orientation === profile.orientation
    ? ok('build.orientation', null, `The build is ${profile.orientation}, as the profile says.`)
    : block('build.orientation', null,
      `The build is ${detected.orientation ?? 'of no detected orientation'} while the profile says ${profile.orientation}.`,
      'Change the build settings, or the profile.'));
  return lines;
}

export function checkRecords({ profile, stores, state }) {
  const lines = [];
  for (const store of stores) {
    const id = `record.${store}`;
    const { record, paid } = state[store];
    const where = CONSOLES[store];
    if (record === true) lines.push(ok(id, store, `The app record exists in ${where}.`));
    else if (record === false) {
      lines.push(block(id, store, `There is no app record in ${where}.`,
        `It is created by the browser step or by hand${store === 'play' && !isFree(profile) ? ', as a paid app' : ''}.`));
    } else lines.push(need(id, store, `The app record in ${where} is ${NOT_CHECKED}.`));

    // Play cannot turn a free app into a paid one
    if (store === 'play' && record === true && profile.price.decidedOn && profile.price.amount > 0) {
      if (paid === true) lines.push(ok('record.play.paid', store, 'The Play app was created as paid.'));
      else if (paid === false) {
        lines.push(block('record.play.paid', store, 'The Play app was created as free, but the profile says paid.',
          'A free Play app cannot become paid: this needs a new app record with a new package name.'));
      } else lines.push(need('record.play.paid', store, `Whether the Play app was created as paid is ${NOT_CHECKED}.`));
    }
  }
  return lines;
}

export function checkAccounts({ profile, stores, state }) {
  const lines = [];
  const { accounts } = profile;
  // a date or true means the owner has confirmed it
  const confirmed = (id, store, value, what, fix) => (value
    ? ok(id, store, `${what}: confirmed by the owner.`)
    : need(id, store, `${what}: not confirmed by the owner.`, fix));

  for (const store of stores) {
    const id = `account.${store}.key`;
    const { signIn } = state[store];
    const what = store === 'apple' ? 'The Apple API key' : 'The Play service account';
    if (signIn === true) lines.push(ok(id, store, `${what} signs in.`));
    else if (signIn === false) lines.push(need(id, store, `${what} does not sign in.`, 'Check the Keychain entry named in the profile.'));
    else lines.push(need(id, store, `${what} is ${NOT_CHECKED}.`));
  }
  const record = 'Do it in the store account if needed, then record it with sl-profile decide.';
  if (stores.includes('apple')) {
    lines.push(isFree(profile)
      ? ok('account.apple.paid-apps-agreement', 'apple', 'Paid Apps Agreement: not needed for a free app.')
      : confirmed('account.apple.paid-apps-agreement', 'apple', accounts.paidAppsAgreement, 'Apple Paid Apps Agreement', record));
  }
  lines.push(confirmed('account.banking', null, accounts.banking, 'Bank account for store payouts', record));
  lines.push(confirmed('account.tax', null, accounts.tax, 'Tax forms', record));
  lines.push(confirmed('account.eu-trader', null, accounts.euTrader, 'EU trader status', record));
  if (stores.includes('play')) {
    const created = accounts.playAccountCreated ? `created ${accounts.playAccountCreated}` : 'creation date not recorded';
    lines.push(accounts.playClosedTest
      ? ok('account.play.testers', 'play', `Play closed test rule: confirmed by the owner (account ${created}).`)
      : need('account.play.testers', 'play',
        `Whether Play's 12-tester closed test applies is not confirmed (account ${created}).`,
        'Check it in Play Console, then record it: sl-profile decide play-account-created and play-closed-test.'));
  }
  return lines;
}

// A page text built only from the profile, for the owner to read and publish.
function draftPage(name, profile) {
  const app = profile.name;
  const head = `DRAFT - for the owner to read and correct before it is published.\n\n`;
  const contact = '[contact address]';
  if (name === 'privacy') {
    const what = profile.collects.length === 0
      ? `${app} does not collect any data from you.`
      : `${app} collects the following:\n\n${profile.collects.map((c) => `- ${c}`).join('\n')}`;
    return `${head}# ${app}: privacy policy\n\n${what}\n\nQuestions about this policy: ${contact}\n`;
  }
  if (name === 'support') return `${head}# ${app}: support\n\nHelp with ${app}: write to ${contact}\n`;
  return `${head}# ${app}\n\n[what the app is]\n\nContact: ${contact}\n`;
}

export function checkLinks({ appDir, profile, state }) {
  return ['privacy', 'support', 'marketing'].map((name) => {
    const id = `links.${name}`;
    const url = profile.links[name];
    const found = url ? state.links[url] : null;
    if (found === 'ok') return ok(id, null, `The ${name} link answers: ${url}`);
    if (found === 'unknown') return need(id, null, `The ${name} link (${url}) is ${NOT_CHECKED}.`);
    const { legal, root } = appPaths(appDir);
    const file = path.join(legal, `${name}.draft.md`);
    // never over a draft that is there: the owner may have edited it
    if (!existsSync(file)) {
      mkdirSync(legal, { recursive: true });
      writeFileSync(file, draftPage(name, profile));
    }
    return need(id, null, url ? `The ${name} link does not answer: ${url}` : `There is no ${name} link.`,
      `A page was drafted at ${path.relative(root, file)}. Read it, publish it, and put its address in the profile.`);
  });
}

export function checkLicences({ profile }) {
  const lines = profile.licences.flatMap((licence, i) => {
    const id = `licence.${i + 1}`;
    const out = [licence.note.trim()
      ? ok(`${id}.note`, null, `"${licence.what}" has a licence note.`)
      : need(`${id}.note`, null, `"${licence.what}" has no licence note.`,
        'Write down the licence that allows it to be sold in this app.')];
    if (!licence.allowsSelling && !isFree(profile)) {
      out.push(block(`${id}.selling`, null, `The licence of "${licence.what}" does not allow selling.`,
        'Replace it, or get a licence that does.'));
    }
    return out;
  });
  // only an engine has an engine licence; the sample stand-in has none
  if (profile.adapter.name !== 'sample') {
    lines.push(profile.upkeep?.engineLicence
      ? ok('licence.engine', null, 'The engine licence was confirmed by the owner.')
      : need('licence.engine', null, 'Whether the engine licence fits the expected revenue is not confirmed.',
        'Check the engine\'s terms, then record it: sl-profile decide engine-licence.'));
  }
  return lines;
}

// Text files under a folder, or none when there is no folder.
function textFiles(dir) {
  if (!existsSync(dir)) return [];
  // the note to Apple's reviewer is private and may need to name another product, so it is not scanned
  return readdirSync(dir, { recursive: true })
    .filter((f) => f.endsWith('.txt') && !f.split(path.sep).includes('review_information'))
    .sort().map((f) => path.join(dir, f));
}

// The banned words found in one file, as whole words, in any case.
function bannedIn(file, words) {
  const text = readFileSync(file, 'utf8');
  return words.filter((word) => {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return word !== '' && new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(text);
  });
}

const quoted = (words) => words.map((w) => `"${w}"`).join(', ');

export function checkLookalike({ appDir, profile }) {
  const { root, listing } = appPaths(appDir);
  const words = profile.bannedWords;
  const notes = path.resolve(root, profile.designNotes ?? 'design-notes.md');
  const lines = [];
  if (!existsSync(notes)) {
    lines.push(need('notes.banned-word', null, 'No design notes were found, so they were not checked for other products\' names.',
      'Add design-notes.md, or name the file as designNotes in the profile.'));
  } else {
    const found = bannedIn(notes, words);
    lines.push(found.length === 0
      ? ok('notes.banned-word', null, 'The design notes use no banned word.')
      : need('notes.banned-word', null, `The design notes use the banned word ${quoted(found)}.`,
        'Check that nothing leans on that product\'s look, and keep its name out of all store text.'));
  }
  const hits = textFiles(listing)
    .map((file) => ({ file: path.relative(root, file), found: bannedIn(file, words) }))
    .filter((h) => h.found.length > 0);
  lines.push(hits.length === 0
    ? ok('lookalike', null, 'No store text uses a banned word.')
    : block('lookalike', null,
      `Store text uses a banned word: ${hits.map((h) => `${quoted(h.found)} in ${h.file}`).join('; ')}.`,
      'Rewrite that text.'));
  return lines;
}

export function checkAudience({ profile }) {
  const { appleKids, playTargetAges, decidedOn } = profile.audience;
  if (!decidedOn || appleKids === null || playTargetAges === null) {
    return [need('audience.decided', null, 'The audience is not decided. Until it is, no text may say the app is for kids.',
      'Decide two things: Apple\'s Kids Category (optional, permanent once approved, strict rules) and '
      + 'Play\'s target ages (ages under 13 bring in the Families policy).')];
  }
  const wording = appleKids ? '"For kids" wording is allowed.' : '"For kids" wording is not allowed.';
  return [ok('audience.decided', null,
    `Audience decided on ${decidedOn}: Apple Kids Category ${appleKids ? 'yes' : 'no'}, Play ages ${playTargetAges.join(', ')}. ${wording}`)];
}

export function checkPrice({ profile }) {
  const { amount, currency, decidedOn } = profile.price;
  if (decidedOn && amount !== null) {
    return [ok('price.decided', null, `Price decided on ${decidedOn}: ${amount === 0 ? 'free' : `${amount} ${currency}`}.`)];
  }
  return [need('price.decided', null, 'The price is not decided.', 'Decide it at the pricing pause.')];
}

// Only the first locale is composed, shown, validated and pushed.
export function checkLocales({ profile }) {
  const [first, ...others] = profile.locales;
  if (others.length === 0) return [];
  return [need('locales.first-only', null,
    `Only the first locale, ${first}, is handled in this version. ${others.join(', ')} must be done by hand.`,
    'Add the text and pictures for the other locales in the store consoles.')];
}

// A cut with no sound fails its check, which is better known now than at the video stage.
export function checkAudio({ profile }) {
  if (profile.audio.music.length > 0) return [];
  return [need('audio.no-music', null,
    'The profile lists no music, so every video would be silent and fail its check.',
    'Name a licensed track in the profile: sl-profile decide music.')];
}

// Which open questions matter for this app. One not listed here matters to any app on its store.
const TOUCHES = {
  'play-tablet-only-listing': ({ devices }) => devices.play.join() === 'tablet',
  'apple-ipad-only-bought-on-iphone': ({ devices }) => devices.apple.join() === 'tablet',
  // removing a device only comes up when the build installs on one that is not wanted
  'apple-device-support-removal': ({ devices }, detected) => (detected?.apple ?? []).some((d) => !devices.apple.includes(d)),
  'apple-foldable-iphone-sizes': ({ devices }) => devices.apple.includes('phone'),
};

export function checkSpecs({ profile, stores, detected, today }) {
  const onStore = (e) => (e.store === 'ours' || stores.includes(e.store));
  const old = stale(today).filter((id) => {
    const e = entry(id);
    const used = e.store === 'ours' ? DEVICES : profile.devices[e.store];
    return onStore(e) && used.length > 0 && (!e.device || used.includes(e.device));
  });
  const lines = [old.length === 0
    ? ok('specs.stale', null, 'The store facts this app uses were checked recently.')
    : need('specs.stale', null, `These store facts were last checked more than 60 days ago: ${old.join(', ')}.`,
      'Read their source pages again and update specs.json.')];
  for (const q of questions()) {
    if (!stores.includes(q.store) || profile.devices[q.store].length === 0) continue;
    if (TOUCHES[q.id] && !TOUCHES[q.id](profile, detected)) continue;
    lines.push(need(`specs.question.${q.id}`, q.store, q.question, `Settle it from ${q.source}`));
  }
  return lines;
}

// Design 6.37: confirmed once by the owner, recorded under upkeep in the profile.
export function checkUpkeep({ profile }) {
  const one = (id, value, done, open, fix) => (value ? ok(id, null, done) : need(id, null, open, fix));
  return [
    one('upkeep.renewals', profile.upkeep?.renewals,
      'Renewals (memberships, certificates, keys, domains) were confirmed by the owner.',
      'Renewals are not confirmed: memberships, certificates, keys, domains and agreements that can lapse.',
      'Check their dates once, then record it: sl-profile decide renewals.'),
    one('upkeep.reduced-fee', profile.upkeep?.reducedFee,
      'The stores\' reduced-fee programmes were confirmed by the owner.',
      'Enrolment in the stores\' reduced-fee programmes is not confirmed.',
      'Enrolling is the owner\'s declaration. Then record it: sl-profile decide reduced-fee.'),
  ];
}

const CHECKS = [
  checkBuilds, checkRecords, checkAccounts, checkLinks, checkLicences,
  checkLookalike, checkAudience, checkPrice, checkSpecs, checkUpkeep,
  checkLocales, checkAudio, checkRejections,
];

// What a store refused an earlier release for, with what to check about it (written by the release part).
export function checkRejections({ appDir, stores }) {
  const file = path.join(partDir(appDir, 'release'), 'known-rejections.json');
  if (!existsSync(file)) return [];
  return JSON.parse(readFileSync(file, 'utf8')).filter((l) => stores.includes(l.store));
}

// The stores a push must skip. A blocker that names no store blocks them all.
export function blockedStores(lines, stores = STORES) {
  return stores.filter((s) => lines.some((l) => l.level === 'BLOCKER' && (l.store === s || l.store === null)));
}

const LEVELS = [['BLOCKER', 'Blockers'], ['NEEDS_OWNER', 'Needs the owner'], ['OK', 'OK']];

function report(runId, today, stores, lines) {
  const count = (level) => lines.filter((l) => l.level === level).length;
  const blocked = blockedStores(lines, stores).map((s) => STORE_NAMES[s]);
  const out = [
    `# Readiness: run ${runId}`,
    '',
    `Checked ${today}. ${count('BLOCKER')} blockers, ${count('NEEDS_OWNER')} for the owner, ${count('OK')} ok.`,
    blocked.length ? `Nothing is pushed to: ${blocked.join(', ')}.` : 'No store is blocked.',
  ];
  for (const [level, heading] of LEVELS) {
    out.push('', `## ${heading}`);
    if (count(level) === 0) out.push('', 'Nothing.');
    for (const store of [...stores, null]) {
      const here = lines.filter((l) => l.level === level && l.store === store);
      if (here.length === 0) continue;
      out.push('', `### ${store ? STORE_NAMES[store] : 'Both stores'}`, '');
      for (const l of here) {
        out.push(`- ${l.text} [${l.id}]`);
        if (l.fix) out.push(`  - Fix: ${l.fix}`);
      }
    }
  }
  return `${out.join('\n')}\n`;
}

export function runReadiness(appDir, runId, options = {}) {
  const { stores } = loadRun(appDir, runId).answers;
  const context = readinessContext(appDir, stores, options);
  const lines = CHECKS.flatMap((check) => check(context));
  for (const l of lines) assertValid('readiness', l);
  const paths = runPaths(appDir, runId);
  writeJsonAtomic(paths.readiness, { run: runId, checkedAt: new Date().toISOString(), lines });
  writeFileSync(paths.readinessReport, report(runId, context.today, stores, lines));
  return { lines, blockedStores: blockedStores(lines, stores) };
}
