// The release check: what is really inside the built files, then the app on real devices. Each line is
// passed, failed or not-checked; what could not be looked at is never called passed.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { canonical, sha256 } from '../desk.mjs';
import { appPaths } from '../paths.mjs';
import { entry } from '../specs.mjs';
import { readManifest } from './aab-manifest.mjs';
import { hashFile } from './build.mjs';
import { STORE_NAMES, fact, releaseConfig, staleFacts, storeId } from './config.mjs';
import { runLogged } from './command.mjs';
import { dirOf, reach, relative } from './round.mjs';
import { readPlist } from './plist.mjs';
import { openZip } from './zip.mjs';

const MB = 1024 * 1024;
const GB = 1024 * MB;
const inMB = (n) => `${(n / MB).toFixed(n < 10 * MB ? 2 : 0)} MB`;
const sum = (list, key) => list.reduce((total, e) => total + e[key], 0);

// Collects lines for one store.
function sheet(store) {
  const lines = [];
  const add = (result) => (id, text) => lines.push({ id: store ? `${store}.${id}` : id, store, result, text });
  const [passed, failed, unknown] = ['passed', 'failed', 'not-checked'].map(add);
  const same = (id, what, got, want) => (got === want ? passed(id, `${what} in the file: ${got}`)
    : failed(id, `${what} in the file is ${got === null || got === undefined ? 'not readable' : `"${got}"`}, and it must be "${want}"`));
  return { lines, passed, failed, unknown, same };
}

export function checkIpa(file, { version, build, id, limits = fact('apple-build-size') }) {
  const { lines, passed, failed, unknown, same } = sheet('apple');
  const zip = openZip(file);
  try {
    const plists = zip.entries.filter((e) => /^Payload\/[^/]+\.app\/Info\.plist$/.test(e.name));
    if (plists.length !== 1) {
      failed('opens', `it holds ${plists.length} apps, and it must hold one`);
      return lines;
    }
    const top = plists[0].name.slice(0, -'Info.plist'.length);
    const has = (name) => zip.entries.some((e) => e.name === top + name);
    const info = readPlist(zip.read(plists[0].name));
    same('version', 'Version', info.CFBundleShortVersionString, version);
    same('build', 'Build number', info.CFBundleVersion, build);
    same('id', 'Bundle id', info.CFBundleIdentifier, id);

    const size = sum(zip.entries.filter((e) => e.name.startsWith(top)), 'size');
    const max = limits.maxUncompressedGB * GB;
    (size <= max ? passed : failed)('size', `Uncompressed size ${inMB(size)}; Apple allows ${limits.maxUncompressedGB} GB (read ${limits.checkedOn})`);
    const program = zip.entries.find((e) => e.name === top + info.CFBundleExecutable);
    if (!program) failed('program', 'The app\'s program is not in the file');
    else if (program.size <= limits.maxExecutableTextMB * MB) passed('program', `Program ${inMB(program.size)}, within Apple's ${limits.maxExecutableTextMB} MB`);
    else unknown('program', `The program is ${inMB(program.size)}. Apple's ${limits.maxExecutableTextMB} MB counts only its code, which is not measured here`);

    if (!has('PrivacyInfo.xcprivacy')) failed('privacy', 'There is no privacy manifest (PrivacyInfo.xcprivacy) in the app');
    else {
      let manifest = null;
      try {
        manifest = readPlist(zip.read(`${top}PrivacyInfo.xcprivacy`));
      } catch { /* said below */ }
      if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) failed('privacy', 'The privacy manifest cannot be read');
      else passed('privacy', `The privacy manifest is there. It says tracking: ${manifest.NSPrivacyTracking === true ? 'yes' : 'no'}. Whether it names every reason the code needs is not checked`);
    }

    const encryption = info.ITSAppUsesNonExemptEncryption;
    if (typeof encryption !== 'boolean') failed('export', 'The export question is not answered in the app (ITSAppUsesNonExemptEncryption in Info.plist). The answer is the owner\'s');
    else if (encryption && !info.ITSEncryptionExportComplianceCode) unknown('export', 'The app says it uses non-exempt encryption and carries no compliance code; App Store Connect will ask for the papers');
    else passed('export', `The app answers the export question: non-exempt encryption ${encryption ? 'yes' : 'no'}`);

    (has('_CodeSignature/CodeResources') ? passed : failed)('signed', has('_CodeSignature/CodeResources') ? 'The app is signed. Whether with the right certificate shows at the upload' : 'The app is not signed');
  } finally {
    zip.close();
  }
  return lines;
}

// What one device downloads at most: everything of the module, with the largest one of its processor folders.
function moduleSize(entries, name) {
  const byProcessor = new Map();
  let rest = 0;
  for (const e of entries) {
    const [folder, abi, file] = e.name.slice(name.length + 1).split('/');
    if (folder === 'lib' && file !== undefined) byProcessor.set(abi, (byProcessor.get(abi) ?? 0) + e.packed);
    else rest += e.packed;
  }
  return rest + Math.max(0, ...byProcessor.values());
}

export function checkAab(file, { version, build, id, limits = entry('play-bundle-size'), level = fact('play-target-level') }) {
  const { lines, passed, failed, unknown, same } = sheet('play');
  const zip = openZip(file);
  try {
    const manifest = readManifest(zip.read('base/manifest/AndroidManifest.xml'));
    same('version', 'Version', manifest.versionName, version);
    same('build', 'Build number', manifest.versionCode === null ? null : String(manifest.versionCode), build);
    same('id', 'Package name', manifest.package, id);
    if (manifest.targetSdk === null) failed('target', 'The Android level it targets cannot be read');
    else {
      (manifest.targetSdk >= level.minTargetSdk ? passed : failed)('target',
        `It targets Android level ${manifest.targetSdk}; Google Play wants ${level.minTargetSdk} or higher since ${level.since} (read ${level.checkedOn})`);
    }
    if (manifest.debuggable) failed('debug', 'It is a debug build');
    else passed('debug', 'It is not a debug build');

    const modules = zip.entries.map((e) => /^([^/]+)\/manifest\/AndroidManifest\.xml$/.exec(e.name)?.[1]).filter(Boolean);
    for (const name of modules) {
      const inside = zip.entries.filter((e) => e.name.startsWith(`${name}/`));
      const size = moduleSize(inside, name);
      const key = name === 'base' ? 'size' : `size.${name}`;
      // an asset pack holds only its manifest and its assets, and has a limit of its own
      const pack = name !== 'base' && inside.every((e) => /^[^/]+\/(manifest|assets)\//.test(e.name) || /\.pb$/.test(e.name));
      const max = pack ? limits.assetPackMaxGB * GB : (name === 'base' ? limits.baseModuleMaxMB : limits.featureModuleMaxMB) * MB;
      const text = `${name}: about ${inMB(size)} to download; Google Play allows ${pack ? `${limits.assetPackMaxGB} GB for an asset pack` : inMB(max)} (read ${limits.checkedOn})`;
      (size <= max ? passed : failed)(key, text);
      if (name === 'base' && size <= max && size > limits.mobileDataWarningMB * MB) unknown('size.warning', `Above ${limits.mobileDataWarningMB} MB Google Play warns people on mobile data`);
    }

    const signed = zip.entries.some((e) => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(e.name));
    (signed ? passed : failed)('signed', signed ? 'The bundle is signed. Whether with the right upload key shows at the upload' : 'The bundle is not signed');
  } finally {
    zip.close();
  }
  return lines;
}

const CHECKS = { apple: checkIpa, play: checkAab };
// "no such command", sysexits' "unavailable", and what adb says when nothing is plugged in
const NOT_THERE = [127, 69];
const NO_DEVICE = /no devices\/emulators found|device '[^']*' not found|device (offline|unauthorized)/i;

async function runCheck(appDir, round, { name, check }, n, { artifacts, minutes }) {
  const log = path.join(dirOf(appDir, round), `device-${n}.log`);
  const env = { SL_VERSION: round.data.version };
  for (const [store, { file }] of Object.entries(artifacts)) env[`SL_ARTIFACT_${store.toUpperCase()}`] = path.join(appPaths(appDir).root, file);
  const ran = await runLogged(check, { cwd: appPaths(appDir).root, log, timeoutMs: minutes * 60000, env });
  const line = (result, text) => ({ id: `device.${n}`, store: null, result, text: `${name}: ${text} (${relative(appDir, log)})` });
  if (ran.code === 0) return line('passed', 'its check ended well');
  if (NOT_THERE.includes(ran.code) || (ran.code !== null && ran.said.some((l) => NO_DEVICE.test(l)))) return line('not-checked', 'the device or its tool is not there, so the app was not tried on it');
  return line('failed', `its check ${ran.stopped ? `was stopped after ${minutes} minutes` : `ended with ${ran.code}`}${ran.said.length > 0 ? `: ${ran.said.at(-1)}` : ''}`);
}

// What a check covers. Another build or another check is another fingerprint.
export const printOf = (artifacts) => sha256(canonical(Object.fromEntries(Object.entries(artifacts).map(([s, a]) => [s, a.sha256]))));

export async function checkRound(appDir, profile, round, { minutes = 15, today = new Date().toLocaleDateString('en-CA') } = {}) {
  const config = releaseConfig(profile);
  const { stores, version, builds, artifacts = {} } = round.data;
  const missing = stores.filter((s) => !artifacts[s]);
  if (missing.length > 0) throw new Error(`nothing is built for ${missing.map((s) => STORE_NAMES[s]).join(' and ')} in this release; run sl-release build`);
  if (!(Number.isFinite(minutes) && minutes > 0)) throw new Error('the time limit is a number of minutes');
  const lines = [];
  for (const store of stores) {
    const { file, sha256: built } = artifacts[store];
    const full = path.join(appPaths(appDir).root, file);
    const fail = (text) => lines.push({ id: `${store}.file`, store, result: 'failed', text });
    if (!existsSync(full)) fail(`${file} is not there any more`);
    else if (await hashFile(full) !== built) fail(`${file} is not the file that was built; build again`);
    else {
      try {
        lines.push(...CHECKS[store](full, { version, build: builds[store], id: storeId(profile, store) }));
      } catch (err) {
        fail(`${file} cannot be read: ${err.message}`);
      }
    }
  }
  const old = staleFacts(today);
  if (old.length > 0) lines.push({ id: 'facts', store: null, result: 'not-checked', text: `These store rules were last read more than 60 days ago: ${old.join(', ')}. Read their source pages again` });

  const commands = [...config.devices, ...(config.selfCheck ? [{ name: 'The app\'s own check', check: config.selfCheck }] : [])];
  if (config.devices.length === 0) lines.push({ id: 'device', store: null, result: 'not-checked', text: 'The profile names no device, so the app was not tried on any' });
  // one at a time: two checks may want the same device
  for (const [i, command] of commands.entries()) lines.push(await runCheck(appDir, round, command, i + 1, { artifacts, minutes }));

  const count = (result) => lines.filter((l) => l.result === result).length;
  const check = { print: printOf(artifacts), at: new Date().toISOString(), ok: count('failed') === 0, lines };
  reach(appDir, round, 'check', { check });
  return { ok: check.ok, passed: count('passed'), failed: count('failed'), notChecked: count('not-checked'), lines };
}
