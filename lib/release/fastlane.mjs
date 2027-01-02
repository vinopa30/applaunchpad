// Runs the lanes that bring a build to testers. The same care as lib/push.mjs: a lent key, a short
// environment, pinned options checked here and again in fastlane/release/fastlane/Fastfile, which says why
// each one is pinned.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redact, withKey } from '../keys.mjs';
import { KEY_PLACEHOLDER, strayConfig } from '../push.mjs';
import { TEST_TRACKS } from './config.mjs';

const TOOLKIT = fileURLToPath(new URL('../..', import.meta.url));
export const LANES_DIR = path.join(TOOLKIT, 'fastlane', 'release');
const RUBY_BIN = '/opt/homebrew/opt/ruby/bin';
const TIMEOUT_MS = 3 * 60 * 60 * 1000;
export { KEY_PLACEHOLDER };

const APPLE = {
  submit_beta_review: false,
  distribute_external: false,
  notify_external_testers: false,
  skip_submission: false,
  skip_waiting_for_build_processing: false,
  wait_processing_timeout_duration: '5400',
  expire_previous_builds: false,
  reject_build_waiting_for_review: false,
  distribute_only: false,
};
const GIVEN_APPLE = ['api_key_path', 'app_identifier', 'ipa', 'app_version', 'build_number', 'groups', 'changelog'];
export const LANES = Object.freeze({
  apple_testers: { pinned: APPLE, given: GIVEN_APPLE, needs: ['ipa'] },
  apple_external_testers: {
    pinned: { ...APPLE, submit_beta_review: true, distribute_external: true, notify_external_testers: true },
    given: GIVEN_APPLE,
    needs: ['ipa', 'groups', 'changelog'],
  },
  play_testers: {
    pinned: {
      skip_upload_apk: true,
      skip_upload_aab: false,
      skip_upload_metadata: true,
      skip_upload_images: true,
      skip_upload_screenshots: true,
      skip_upload_changelogs: true,
      release_status: 'completed',
      changes_not_sent_for_review: false,
      rescue_changes_not_sent_for_review: false,
    },
    given: ['json_key', 'package_name', 'aab', 'track', 'validate_only'],
    needs: ['aab', 'track'],
  },
});

// Throws unless the call is one of the lanes with every pinned value, nothing unknown and a testing track.
export function checkLane(args) {
  const [name, ...rest] = args;
  const lane = Object.hasOwn(LANES, name ?? '') ? LANES[name] : null;
  if (!lane) throw new Error(`the release part may not run "fastlane ${name}"`);
  const given = {};
  for (const arg of rest) {
    const found = /^([a-z_]+):(.*)$/s.exec(arg);
    if (!found) throw new Error(`"${arg}" is not an option of a lane`);
    const [, key, value] = found;
    if (Object.hasOwn(given, key)) throw new Error(`"${key}" is given twice`);
    if (!Object.hasOwn(lane.pinned, key) && !lane.given.includes(key)) throw new Error(`the release part may not give fastlane the option "${key}"`);
    given[key] = value;
  }
  for (const [key, value] of Object.entries(lane.pinned)) {
    if (given[key] !== String(value)) throw new Error(`the release part must give fastlane "${key}" as ${value}`);
  }
  for (const key of lane.needs) if (!given[key]) throw new Error(`"${key}" is missing`);
  if (name === 'play_testers' && !TEST_TRACKS.includes(given.track)) throw new Error(`"${given.track}" is not a testing track`);
  return args;
}

export const laneArgs = (name, given) => checkLane([name, ...Object.entries({ ...given, ...LANES[name].pinned }).map(([k, v]) => `${k}:${v}`)]);

// A short list, not the whole environment: every fastlane option can also be set by a variable.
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

// Settings files that would add options of their own, beside either Fastfile.
export const strayFiles = () => [...strayConfig(TOOLKIT), ...strayConfig(LANES_DIR)];

// One call, with the key on disk for its length only. Resolves to {output, ended}: ended is null when it went
// well, else how it ended; started is false when fastlane certainly never ran.
export function runLane(entryName, args, { log, what, fastlaneBin, securityBin, timeoutMs = TIMEOUT_MS, onSpawn = () => {} }) {
  checkLane(args);
  const [bin, ...lead] = fastlaneBin ? [fastlaneBin] : [path.join(RUBY_BIN, 'bundle'), 'exec', 'fastlane'];
  return withKey(entryName, async (keyFile, signal) => {
    const temp = path.join(path.dirname(keyFile), 'tmp');
    mkdirSync(temp, { mode: 0o700 });
    onSpawn();
    const child = spawn(bin, [...lead, ...args.map((a) => a.replace(KEY_PLACEHOLDER, keyFile))], {
      cwd: LANES_DIR, env: childEnv(temp), stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL',
    });
    // not spawn's own timeout: that one is left running when the program is not there
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    let started = true;
    const ended = await new Promise((resolve) => {
      child.once('error', (err) => {
        if (child.pid === undefined) started = false;
        resolve(`could not run (${err.code ?? err.name})`);
      });
      child.once('close', (code, killed) => resolve(code === 0 ? null : killed ? `was stopped (${killed})` : `ended with ${code}`));
    });
    clearTimeout(timer);
    const output = redact(Buffer.concat(chunks).toString('utf8'), readFileSync(keyFile, 'utf8')).replaceAll(keyFile, KEY_PLACEHOLDER);
    appendFileSync(log, `$ fastlane ${args.join(' ')}\n${output}\n`);
    const said = output.split('\n').findLast((l) => l.includes('[!]'))?.trim();
    return { output, started, ended: ended && `fastlane ${ended} while ${what}${said ? `: ${said}` : ''}` };
  }, { securityBin });
}
