// Sends an approved run's listing to the stores as drafts, through fastlane. Never submits, never
// releases, never uploads a build, never changes a track.
//
// Two halves that do not mix. makePlan() reads the approval and lays out exactly what would be sent; it
// starts no fastlane and reads no key. execute() carries a plan out, and its first line asks the live gate.
//
// What fastlane 2.243.1 can do for each item, and where that was read, is in README.md, "Push".
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemFingerprint, reviewState } from '../review/server.mjs';
import { approved } from './decisions.mjs';
import { playIcon } from './icon.mjs';
import { redact, withKey } from './keys.mjs';
import { defaultLocale, fieldFile } from './listing.mjs';
import { assertLive, modeFor } from './live-gate.mjs';
import { appPaths, runPaths } from './paths.mjs';
import { loadProfile } from './profile.mjs';
import { blockedStores } from './readiness.mjs';
import { STORES, loadRun, writeJsonAtomic } from './run-record.mjs';

const TOOLKIT = fileURLToPath(new URL('..', import.meta.url));
const VALIDATE = path.join(TOOLKIT, 'bin', 'sl-validate.mjs');
// fastlane 2.243.1 needs Ruby 3.3 or newer; the Mac's own is 2.6
const RUBY_BIN = '/opt/homebrew/opt/ruby/bin';
const TIMEOUT_MS = 2 * 60 * 60 * 1000;

// Stands for the key file's path wherever a command is written down.
export const KEY_PLACEHOLDER = '<temporary key file>';

// The options that keep every call to a draft listing. fastlane/Fastfile holds the same values and says why.
export const PINNED = Object.freeze({
  apple: Object.freeze({
    submit_for_review: false,
    skip_binary_upload: true,
    skip_app_version_update: true,
    automatic_release: false,
    reject_if_possible: false,
    edit_live: false,
    force: true,
    overwrite_screenshots: true,
    overwrite_preview_videos: false,
    run_precheck_before_submit: false,
    precheck_include_in_app_purchases: false,
  }),
  play: Object.freeze({
    skip_upload_apk: true,
    skip_upload_aab: true,
    skip_upload_changelogs: true,
    changes_not_sent_for_review: true,
    rescue_changes_not_sent_for_review: false,
    track: 'internal',
  }),
});

// Everything else a call may carry. An option on neither list stops the push.
const GIVEN = {
  apple: ['api_key_path', 'app_identifier', 'metadata_path', 'screenshots_path', 'app_previews_path',
    'app_rating_config_path', 'price', 'price_base_territory', 'skip_metadata', 'skip_screenshots'],
  play: ['json_key', 'package_name', 'metadata_path', 'validate_only',
    'skip_upload_metadata', 'skip_upload_images', 'skip_upload_screenshots'],
};
const KEY_OPTION = { apple: 'api_key_path', play: 'json_key' };
const KEY_ENTRY = { apple: 'appleKey', play: 'playServiceAccount' };

// The token fastlane reads the device from in a preview's file name (sync_app_previews.rb).
const PREVIEW_TYPE = { 'preview-phone': 'IPHONE_67', 'preview-tablet': 'IPAD_PRO_3GEN_129' };

// Apple's age rating fields that fastlane passes on
// (https://github.com/fastlane/fastlane/blob/2.243.1/spaceship/lib/spaceship/connect_api/models/age_rating_declaration.rb).
const RATED = ['alcoholTobaccoOrDrugUseOrReferences', 'contests', 'gamblingSimulated', 'gunsOrOtherWeapons',
  'horrorOrFearThemes', 'matureOrSuggestiveThemes', 'medicalOrTreatmentInformation', 'profanityOrCrudeHumor',
  'sexualContentGraphicAndNudity', 'sexualContentOrNudity', 'violenceCartoonOrFantasy',
  'violenceRealisticProlongedGraphicOrSadistic', 'violenceRealistic'];
const RATINGS = ['NONE', 'INFREQUENT', 'INFREQUENT_OR_MILD', 'FREQUENT', 'FREQUENT_OR_INTENSE'];
const YES_NO = ['advertising', 'ageAssurance', 'datingAndRelationships', 'gambling', 'healthOrWellnessTopics',
  'lootBox', 'messagingAndChat', 'parentalControls', 'sharedLocation', 'socialMedia', 'socialMediaAgeRestricted',
  'unrestrictedWebAccess', 'userGeneratedContent'];
const isRatingAnswer = ({ field, answer }) => (RATED.includes(field) && RATINGS.includes(answer))
  || (YES_NO.includes(field) && typeof answer === 'boolean');

const sha = (data) => createHash('sha256').update(data).digest('hex');
const posix = (file) => file.split(path.sep).join('/');

// Throws unless the list carries every pinned option once at its pinned value, and nothing unknown.
export function checkArgs(store, args) {
  const options = args.filter((a) => /^(--)?[a-z_]+[:=]/.test(a)).map((a) => {
    const [, key, value] = /^(?:--)?([a-z_]+)[:=](.*)$/s.exec(a);
    return [key, value];
  });
  const words = args.length - options.length;
  const lead = args.slice(0, words).join(' ');
  if (!COMMANDS[store].includes(lead)) throw new Error(`push may not run "fastlane ${lead}"`);
  for (const [key] of options) {
    if (options.filter(([k]) => k === key).length > 1) throw new Error(`"${key}" is given twice`);
    if (!Object.hasOwn(PINNED[store], key) && !GIVEN[store].includes(key)) {
      throw new Error(`push may not give fastlane the option "${key}"`);
    }
  }
  const given = Object.fromEntries(options);
  for (const [key, value] of Object.entries(PINNED[store])) {
    if (given[key] !== String(value)) throw new Error(`push must give fastlane "${key}" as ${value}`);
  }
}
const COMMANDS = {
  apple: ['apple_listing', 'deliver download_metadata', 'deliver download_screenshots'],
  play: ['play_listing', 'supply init'],
};

// A lane takes key:value, a fastlane tool takes --key=value.
function lane(store, name, given) {
  const args = [name, ...Object.entries({ ...given, ...PINNED[store] }).map(([k, v]) => `${k}:${v}`)];
  checkArgs(store, args);
  return args;
}
function tool(store, words, given) {
  const args = [...words, ...Object.entries({ ...given, ...PINNED[store] }).map(([k, v]) => `--${k}=${v}`)];
  checkArgs(store, args);
  return args;
}

function readReadiness(file) {
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(err.code === 'ENOENT' ? 'the readiness check has not been run' : `cannot read ${file}: ${err.message}`);
  }
  if (!Array.isArray(value?.lines)) throw new Error(`${file} has no readiness lines`);
  return value.lines;
}

const allItems = (appDir, runId) => reviewState(appDir, runId).sections.flatMap((s) => s.groups.flatMap((g) => g.items));

// The file the review page showed, from the address it showed it at.
const shownFile = (appDir, { url }) => path.join(
  appPaths(appDir).store,
  ...url.slice('/media/'.length).split('?')[0].split('/').map(decodeURIComponent),
);

// Only the problems that concern this store; a line that names neither store concerns both.
function validatorProblems(appDir, runId, store) {
  const ran = spawnSync(process.execPath, [VALIDATE, '--dir', appDir, '--run', runId], { encoding: 'utf8' });
  let report;
  try {
    report = JSON.parse(ran.stdout);
  } catch {
    return [`the files could not be checked: ${ran.stderr.trim()}`];
  }
  const other = STORES.filter((s) => s !== store);
  return report.failures
    .filter(({ file }) => !other.some((s) => file.startsWith(`${s}/`) || file.startsWith(`${s}-`)))
    .map(({ file, problems }) => `${file}: ${problems.join('; ')}`);
}

// Lays one store's approved items out in a folder of their own, and says which fastlane call sends them.
// fastlane gets that folder, not store/listing: it uploads whatever it finds, shown to the owner or not.
async function planStore({ appDir, runId, profile, go, store, items }) {
  const dir = path.join(runPaths(appDir, runId).pushDir, 'send', store);
  const { listing } = appPaths(appDir);
  const locale = defaultLocale(appDir);
  const files = [];
  const text = {};
  const options = {};
  const handSteps = [];
  const sent = new Set();
  const byHand = (item, why) => handSteps.push({ store, item, why });
  rmSync(dir, { recursive: true, force: true });
  for (const name of ['metadata', ...(store === 'apple' ? ['screenshots'] : [])]) {
    mkdirSync(path.join(dir, name), { recursive: true });
  }

  // the item as it is now must be the item the owner marked
  function claim(id) {
    const seen = go.seen[id];
    if (!seen) throw new Error(`nothing was sent: ${id} was approved without a record of what was seen; mark it again`);
    if (itemFingerprint(appDir, runId, id) !== seen) throw new Error(`nothing was sent: ${id} changed after it was approved`);
    sent.add(id);
    return seen;
  }
  function stage(item, from, to, seen) {
    const target = path.join(dir, to);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(from, target, constants.COPYFILE_FICLONE);
    const sha256 = sha(readFileSync(target));
    if (seen !== undefined && sha256 !== seen) throw new Error(`nothing was sent: ${item} changed after it was approved`);
    files.push({ item, file: to, size: statSync(target).size, sha256 });
  }
  function write(item, to, value) {
    const target = path.join(dir, to);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, value);
    files.push({ item, file: to, size: Buffer.byteLength(value), sha256: sha(value) });
  }

  const mine = items.filter((i) => i.state === 'ok' && i.store === store);
  const ok = (id) => items.find((i) => i.id === id && i.state === 'ok');

  for (const item of mine.filter((i) => i.kind === 'copy')) {
    const seen = claim(item.id);
    if (sha(item.text) !== seen) throw new Error(`nothing was sent: ${item.id} changed after it was approved`);
    text[item.field] = item.text;
    // an empty file would be skipped by one store and blank the field on the other
    if (item.text === '') continue;
    const root = store === 'apple' ? path.join(listing, 'apple', 'metadata') : path.join(listing, 'play');
    const to = posix(path.relative(root, fieldFile(appDir, store, item.field)));
    write(item.id, `metadata/${to}`, store === 'apple' ? `${item.text}\n` : item.text);
  }

  const home = store === 'apple' ? 'apple/screenshots/' : 'play/';
  for (const item of mine.filter((i) => i.kind === 'picture')) {
    const from = shownFile(appDir, item.files[0]);
    const shown = posix(path.relative(listing, from));
    if (!shown.startsWith(home)) throw new Error(`nothing was sent: ${item.id} is filed outside ${home} (${shown})`);
    const folder = store === 'apple' ? 'screenshots' : 'metadata';
    stage(item.id, from, `${folder}/${shown.slice(home.length)}`, claim(item.id));
  }

  let previews = 0;
  for (const item of mine.filter((i) => i.kind === 'video')) {
    const type = PREVIEW_TYPE[item.preset];
    if (store !== 'apple') byHand(item.id, 'fastlane uploads no video to Google Play: upload it to YouTube as unlisted and paste its link');
    else if (!type) byHand(item.id, `fastlane knows no preview size for "${item.preset}"`);
    else if (!item.valid) byHand(item.id, 'it did not pass its check, so it was not sent');
    else {
      previews += 1;
      const ext = path.extname(shownFile(appDir, item.files[0]));
      stage(item.id, shownFile(appDir, item.files[0]), `previews/${locale}/${String(previews).padStart(2, '0')}_${type}${ext}`, claim(item.id));
    }
  }
  if (previews > 0) {
    byHand('previews', 'fastlane cannot save a copy of previews already in the listing, so it only adds these; take any earlier one out by hand');
  }

  if (store === 'play') {
    const icon = ok('icon');
    const file = path.join(listing, 'play', locale, 'images', 'icon.png');
    if (!icon) byHand('icon', 'no approved icon, so Google Play\'s icon was not sent');
    else {
      claim('icon');
      const picked = icon.choices.find((c) => c.id === icon.choice);
      const derived = await playIcon(readFileSync(shownFile(appDir, picked)));
      if (!existsSync(file) || !readFileSync(file).equals(derived)) {
        throw new Error('nothing was sent: the Google Play icon in the listing is not made from the approved icon; run sl-icon apply');
      }
      stage('icon', file, `metadata/${locale}/images/icon.png`, sha(derived));
    }
  } else if (ok('icon')) {
    byHand('icon', 'Apple takes the icon from the build');
  }

  const rating = store === 'apple' && ok('form/apple/age-rating');
  if (rating) {
    const known = rating.rows.filter(isRatingAnswer);
    const other = rating.rows.filter((r) => !isRatingAnswer(r)).map((r) => r.field);
    if (known.length > 0) {
      claim(rating.id);
      write(rating.id, 'age-rating.json', `${JSON.stringify(Object.fromEntries(known.map((r) => [r.field, r.answer])), null, 2)}\n`);
      options.app_rating_config_path = path.join(dir, 'age-rating.json');
    }
    if (other.length > 0) byHand(rating.id, `fastlane does not take these answers: ${other.join(', ')}`);
  }

  const price = ok('price');
  if (price && store === 'play') byHand('price', 'fastlane cannot set the price on Google Play');
  if (price && store === 'apple') {
    const now = profile.price;
    if (now.amount !== price.amount || now.currency !== price.currency || now.decidedOn !== price.decidedOn) {
      throw new Error('nothing was sent: price changed in the profile after the summary was approved; run sl-price again');
    }
    if (!price.decidedOn || price.amount === null) byHand('price', 'no price decision is on record');
    // one currency can be many storefronts' (EUR), so only the one that names its storefront is sent
    else if (price.currency !== 'USD') byHand('price', `fastlane needs a storefront, and ${price.currency} does not name one`);
    else {
      claim('price');
      options.price = price.amount.toFixed(2);
      options.price_base_territory = 'USA';
      text.price = `${options.price} USD`;
    }
  }

  for (const item of mine.filter((i) => i.kind === 'form' && i.id !== 'form/apple/age-rating')) {
    byHand(item.id, 'fastlane cannot fill in this form with a store key');
  }

  const has = (pattern) => files.some((f) => pattern.test(f.file));
  const id = store === 'apple' ? profile.ids.bundleId : profile.ids.packageName;
  const given = store === 'apple' ? {
    [KEY_OPTION.apple]: KEY_PLACEHOLDER,
    app_identifier: id,
    metadata_path: path.join(dir, 'metadata'),
    screenshots_path: path.join(dir, 'screenshots'),
    skip_metadata: !has(/^metadata\/|^age-rating/),
    skip_screenshots: !has(/^screenshots\//),
    ...(previews > 0 ? { app_previews_path: path.join(dir, 'previews') } : {}),
    ...options,
  } : {
    [KEY_OPTION.play]: KEY_PLACEHOLDER,
    package_name: id,
    metadata_path: path.join(dir, 'metadata'),
    skip_upload_metadata: !has(/\.txt$/),
    skip_upload_images: !has(/images\/[^/]+$/),
    skip_upload_screenshots: !has(/Screenshots\//),
  };
  return {
    store,
    dir,
    args: lane(store, `${store}_listing`, store === 'play' ? { ...given, validate_only: false } : given),
    // Apple's verify_only looks at a build, not at a listing (runner.rb), so there is no call for it
    checkArgs: store === 'play' ? lane(store, 'play_listing', { ...given, validate_only: true }) : null,
    files,
    text,
    problems: validatorProblems(appDir, runId, store),
    handSteps,
  };
}

// What would be sent, or an error saying why nothing may be. Starts no fastlane and reads no key.
async function makePlan(appDir, runId, profile) {
  const go = approved(appDir, runId);
  if (!go.ok) throw new Error(`nothing was sent: ${go.reason}`);
  const inRun = STORES.filter((s) => loadRun(appDir, runId).answers.stores.includes(s));
  const lines = readReadiness(runPaths(appDir, runId).readiness);
  const skipped = [...go.skipped];
  // asked again here: an approval that somehow lists a blocked store is not enough
  for (const store of blockedStores(lines, inRun)) {
    if (skipped.some((s) => s.store === store)) continue;
    const why = lines.filter((l) => l.level === 'BLOCKER' && (l.store === store || l.store === null)).map((l) => l.text);
    skipped.push({ store, why: why.join(' ') });
  }
  const items = allItems(appDir, runId).filter((i) => !go.blockedItems.includes(i.id));
  const stores = [];
  for (const store of go.stores.filter((s) => !skipped.some((x) => x.store === s))) {
    stores.push(await planStore({ appDir, runId, profile, go, store, items }));
  }
  return { appDir, runId, approvedAt: go.approvedAt, skipped, blockedItems: go.blockedItems, stores };
}

// Settings files and .env files would add options of their own to fastlane's.
export function strayConfig(root = TOOLKIT) {
  return [root, path.join(root, 'fastlane')].flatMap((dir) => readdirSync(dir)
    .filter((name) => /^(Appfile|Deliverfile|Supplyfile)/i.test(name) || /\.env/.test(name))
    .map((name) => path.join(dir, name)));
}

// A short list, not the whole environment: every fastlane option can also be set by a variable
// (DELIVER_SUBMIT_FOR_REVIEW, SUPPLY_TRACK_PROMOTE_TO).
function childEnv(temp) {
  const kept = Object.fromEntries(['HOME', 'USER', 'LOGNAME'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  return {
    ...kept,
    PATH: [RUBY_BIN, process.env.PATH].filter(Boolean).join(path.delimiter),
    TMPDIR: temp, // fastlane logs every request it makes; that log goes away with the key
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    BUNDLE_GEMFILE: path.join(TOOLKIT, 'fastlane', 'Gemfile'),
    FASTLANE_DISABLE_COLORS: '1',
    FASTLANE_OPT_OUT_USAGE: '1',
    FASTLANE_SKIP_DOCS: '1',
    FASTLANE_SKIP_UPDATE_CHECK: '1',
  };
}

// Carries the plan out. The only code that starts fastlane or asks for a key, and only for a live profile.
async function execute(plan, { fastlaneBin, securityBin, checkOnly, timeoutMs = TIMEOUT_MS }) {
  const profile = loadProfile(plan.appDir);
  assertLive(profile, 'push');
  const stray = strayConfig();
  if (stray.length > 0) throw new Error(`nothing was sent: fastlane would also read ${stray.join(', ')}; move it away`);
  const { pushDir } = runPaths(plan.appDir, plan.runId);
  const [bin, ...lead] = fastlaneBin ? [fastlaneBin] : [path.join(RUBY_BIN, 'bundle'), 'exec', 'fastlane'];

  // One call, with the key on disk for its length only. Resolves to the redacted output.
  const fastlane = (store, what, args) => withKey(profile.keychain[KEY_ENTRY[store]], async (keyFile, signal) => {
    checkArgs(store, args);
    const temp = path.join(path.dirname(keyFile), 'tmp');
    mkdirSync(temp, { mode: 0o700 });
    const child = spawn(bin, [...lead, ...args.map((a) => a.replace(KEY_PLACEHOLDER, keyFile))], {
      cwd: TOOLKIT, env: childEnv(temp), stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL',
    });
    // not spawn's own timeout: that one is left running when the program is not there
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    const ended = await new Promise((resolve) => {
      child.once('error', (err) => resolve(`could not run (${err.code ?? err.name})`));
      child.once('close', (code, killed) => resolve(code === 0 ? null : killed ? `was stopped (${killed})` : `ended with ${code}`));
    });
    clearTimeout(timer);
    const output = redact(Buffer.concat(chunks).toString('utf8'), readFileSync(keyFile, 'utf8')).replaceAll(keyFile, KEY_PLACEHOLDER);
    appendFileSync(path.join(pushDir, `${store}.log`), `$ fastlane ${args.join(' ')}\n${output}\n`);
    if (ended) {
      const said = output.split('\n').findLast((l) => l.includes('[!]'))?.trim();
      const review = /changesNotSentForReview must not be set/.test(output)
        ? 'Google Play would send these changes for review at once, so they were not sent: fill the listing in by hand or in the browser. ' : '';
      throw new Error(`${review}fastlane ${ended} while ${what}${said ? `: ${said}` : ''} (see push/${store}.log)`);
    }
    return output;
  }, { securityBin });

  // fastlane reports some failed downloads and still ends with 0, so its words are read too
  async function save({ store }) {
    const base = path.join(pushDir, 'before', store);
    // never over an earlier copy: the first one is what the listing held before this run
    let to = base;
    for (let n = 2; existsSync(to); n++) to = `${base}-${n}`;
    const what = 'saving what is in the listing now';
    const need = (output, done) => {
      if (!output.includes(done) || /Error downloading|Couldn't download/.test(output)) {
        throw new Error(`the copy of what is in the listing now is not complete, so nothing was replaced (see push/${store}.log)`);
      }
    };
    if (store === 'play') {
      // supply does nothing when the folder is already there
      mkdirSync(path.dirname(to), { recursive: true });
      need(await fastlane(store, what, tool(store, ['supply', 'init'], {
        json_key: KEY_PLACEHOLDER, package_name: profile.ids.packageName, metadata_path: to,
      })), 'Successfully stored metadata');
      return;
    }
    const given = {
      api_key_path: KEY_PLACEHOLDER, app_identifier: profile.ids.bundleId,
      metadata_path: path.join(to, 'metadata'), screenshots_path: path.join(to, 'screenshots'),
    };
    mkdirSync(to, { recursive: true });
    need(await fastlane(store, what, tool(store, ['deliver', 'download_metadata'], given)), 'Writing to');
    need(await fastlane(store, what, tool(store, ['deliver', 'download_screenshots'], given)), 'Successfully downloaded all existing screenshots');
  }

  // the downloads and the check take minutes, and the owner may have changed something meanwhile
  function stillApproved({ dir, files }) {
    const go = approved(plan.appDir, plan.runId);
    if (!go.ok || go.approvedAt !== plan.approvedAt) throw new Error(`the approval changed during the push: ${go.reason ?? 'it was given again'}`);
    for (const { item, file, sha256 } of files) {
      if (sha(readFileSync(path.join(dir, file))) !== sha256) throw new Error(`${item} changed during the push`);
    }
    const found = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).length;
    if (found !== files.length) throw new Error('the folder to send holds a file that is not part of the plan');
  }

  const stores = [];
  const handSteps = [];
  for (const one of plan.stores) {
    const { store, args } = one;
    rmSync(path.join(pushDir, `${store}.log`), { force: true });
    try {
      if (one.problems.length > 0) throw new Error(`the files did not pass sl-validate: ${one.problems.join(' | ')}`);
      await save(one); // for Apple this is also the sign-in check
      if (one.checkArgs) await fastlane(store, 'checking', one.checkArgs);
      if (checkOnly) {
        stores.push({ store, state: 'checked', why: 'check only: nothing was sent', args: one.checkArgs });
        continue;
      }
      stillApproved(one);
      const output = await fastlane(store, 'sending', args);
      stores.push({ store, state: 'sent', why: null, args });
      // what fastlane passes over it only mentions
      for (const line of output.split('\n').filter((l) => /skipping/i.test(l) && !/already uploaded|remote sha256|No changes to/.test(l))) {
        handSteps.push({ store, item: 'fastlane', why: `it left something out: ${line.trim()}` });
      }
    } catch (err) {
      stores.push({ store, state: 'failed', why: err.message, args });
    }
  }
  return { stores, handSteps };
}

// Resolves to what push/result.json holds: {mode, checkOnly, stores: [{store, state, why, args}],
// blockedItems, handSteps: [{store, item, why}]}, where state is sent, checked, rehearsed, skipped or failed.
// Throws when nothing may be sent at all.
export async function pushRun(appDir, runId, { fastlaneBin, securityBin, checkOnly = false, timeoutMs } = {}) {
  const app = path.resolve(appDir);
  const { pushDir } = runPaths(app, runId);
  const profile = loadProfile(app);
  loadRun(app, runId);
  const result = path.join(pushDir, 'result.json');
  const wouldSend = path.join(pushDir, 'would-send.json');
  // an earlier push's record must not be read as this one's
  for (const file of [result, wouldSend]) rmSync(file, { force: true });

  const plan = await makePlan(app, runId, profile);
  const mode = modeFor(profile, 'push');
  let done;
  if (mode === 'live') {
    done = await execute(plan, { fastlaneBin, securityBin, checkOnly, timeoutMs });
  } else {
    writeJsonAtomic(wouldSend, {
      run: runId,
      stores: plan.stores.map(({ store, args, checkArgs: check, dir, files, text, problems }) => ({
        store, args, checkArgs: check, folder: dir, files, text, problems,
      })),
      skipped: plan.skipped,
      blockedItems: plan.blockedItems,
    });
    done = {
      stores: plan.stores.map(({ store, args, problems }) => ({
        store,
        state: 'rehearsed',
        why: `a rehearsal: nothing was sent${problems.length > 0 ? `, and for real it would stop: ${problems.join(' | ')}` : ''}`,
        args,
      })),
      handSteps: [],
    };
  }
  const value = {
    mode,
    checkOnly,
    stores: [...done.stores, ...plan.skipped.map(({ store, why }) => ({ store, state: 'skipped', why, args: null }))],
    blockedItems: plan.blockedItems,
    handSteps: [...plan.stores.flatMap((s) => s.handSteps), ...done.handSteps],
  };
  writeJsonAtomic(result, value);
  return value;
}
