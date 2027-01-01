// The Unity adapter's `shoot` (the contract is in lib/adapter.mjs). Runs in the app folder on this machine
// and has the PC do the work: sync, build, start the player's -storeshoot mode, copy the pictures back.
// Everything about the PC comes from the profile's adapter.pc block and from local.json; see README.md.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadProfile } from '../../lib/profile.mjs';

const LOCAL = new URL('local.json', import.meta.url);
const POLL_MS = 5000;
// a job waits for its turn behind the lock, so this is long
const LIMIT_MS = 3 * 60 * 60 * 1000;
const LOST_CONTACT = 20;
const SSH = ['-o', 'ConnectTimeout=10', '-o', 'BatchMode=yes'];

const say = (text) => console.error(`unity shoot: ${text}`);
// One word to a shell, whatever is in it.
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

// The profile's pc block, with {host}, {unity} and {folder} filled in from local.json.
function pcSettings(app) {
  const { pc } = loadProfile(app).adapter;
  if (!pc) throw new Error('the profile has no adapter.pc block');
  const local = existsSync(LOCAL) ? JSON.parse(readFileSync(LOCAL, 'utf8')) : {};
  const filled = {};
  for (const key of ['host', 'lock', 'sync', 'build', 'player', 'outDir']) {
    if (typeof pc[key] !== 'string' || pc[key] === '') throw new Error(`the profile's adapter.pc has no "${key}"`);
    filled[key] = pc[key].replace(/\{(host|unity|folder)\}/g, (_, name) => {
      if (!local[name]) throw new Error(`adapter.pc.${key} uses {${name}} and adapters/unity/local.json does not give it`);
      return local[name];
    });
  }
  return filled;
}

// Runs a bash script on the PC; the script goes in as input, so nothing needs quoting twice.
function onPc(host, script) {
  return spawnSync('ssh', [...SSH, host, 'bash -s'], { input: script, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function must(result, what) {
  if (result.status !== 0) {
    throw new Error(`${what} failed (${result.status ?? result.signal ?? result.error?.code}): ${`${result.stderr ?? ''}`.trim().split('\n').at(-1)}`);
  }
  return result.stdout;
}

// Build and shoot are one job under one lock, so no other job can swap the player in between.
const jobScript = (pc, job) => `
set -u
cd ${quoted(job)} || exit 1
win() { if command -v wslpath > /dev/null; then wslpath -w "$1"; else printf '%s' "$1"; fi; }
from=$SECONDS
bash -c ${quoted(pc.build)} > build.log 2>&1 < /dev/null
code=$?
echo "build exit $code after $((SECONDS - from)) s"
[ $code -eq 0 ] || exit 10
from=$SECONDS
# a small window: in batch mode Unity draws no cameras. The kit keeps the screen awake.
${quoted(pc.player)} -screen-fullscreen 0 -screen-width 320 -screen-height 180 -logFile "$(win ${quoted(`${job}/player.log`)})" \\
  -storeshoot "$(win ${quoted(`${job}/out`)})" "$(win ${quoted(`${job}/shotlist.json`)})" > player-output.log 2>&1 < /dev/null
code=$?
echo "player exit $code after $((SECONDS - from)) s"
[ $code -eq 0 ] || exit 11
`;

// Starts the job so that it does not hang on this connection, and returns its process id.
function start(pc, job, shotlist) {
  return must(onPc(pc.host, `
set -eu
mkdir -p ${quoted(`${job}/out`)}
cd ${quoted(job)}
printf '%s' ${quoted(readFileSync(shotlist, 'utf8'))} > shotlist.json
printf '%s' ${quoted(jobScript(pc, job))} > job.sh
nohup bash -c 'flock "$0" bash job.sh > job.log 2>&1; echo $? > exit.part; mv exit.part exit' ${quoted(pc.lock)} < /dev/null > /dev/null 2>&1 &
echo $!
`), 'starting the job on the PC').trim();
}

async function finished(pc, job, pid) {
  const until = Date.now() + LIMIT_MS;
  let lost = 0;
  while (Date.now() < until) {
    await pause(POLL_MS);
    // the exit file is looked at again after the process, which may have ended in between
    const look = onPc(pc.host, `cd ${quoted(job)} && { cat exit 2> /dev/null || { kill -0 ${pid} 2> /dev/null && echo running; } || cat exit 2> /dev/null || echo gone; }`);
    if (look.status !== 0) {
      lost += 1;
      if (lost >= LOST_CONTACT) throw new Error(`lost contact with the PC; job ${pid} may still be running in ${job}`);
      continue;
    }
    lost = 0;
    const state = look.stdout.trim();
    if (state === 'gone') throw new Error(`the job on the PC was stopped (see ${job})`);
    if (state !== 'running') return Number(state);
  }
  throw new Error(`the job on the PC is not finished after ${LIMIT_MS / 3600000} hours; it is process ${pid}, in ${job}`);
}

// A tar stream from the PC, straight into the folder.
function copyBack(host, from, names, to) {
  mkdirSync(to, { recursive: true });
  const pull = 'set -o pipefail; ssh -o ConnectTimeout=10 -o BatchMode=yes "$1" "$2" | tar -xf - -C "$3"';
  must(spawnSync('/bin/bash', ['-c', pull, 'pull', host, `tar -cf - -C ${quoted(from)} ${names}`, to], { encoding: 'utf8' }), 'copying back');
}

// What went wrong, in the job's own words.
function reason(pc, job, code) {
  const log = code === 10 ? 'build.log' : 'player.log';
  const pattern = code === 10 ? 'error CS|^BUILD|Error building|Unity is not at|No valid Unity|another Unity instance' : 'STORESHOOT (cannot|stuck)';
  const line = onPc(pc.host, `cd ${quoted(job)}; grep -aE ${quoted(pattern)} ${log} | head -1; [ -s job.log ] && tail -1 job.log`).stdout?.trim().split('\n');
  return `the ${code === 10 ? 'build' : 'player'} on the PC failed: ${line?.[0] || `see ${job}/${log}`}`;
}

async function main() {
  const { values } = parseArgs({ options: { shotlist: { type: 'string' }, out: { type: 'string' } } });
  if (!values.shotlist || !values.out) throw new Error('usage: shoot.mjs --shotlist <file> --out <folder>');
  const pc = pcSettings(process.cwd());
  const seconds = (from) => `${((Date.now() - from) / 1000).toFixed(0)} s`;

  let from = Date.now();
  must(spawnSync('/bin/sh', ['-c', pc.sync], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }), 'the sync command');
  say(`synced in ${seconds(from)}`);

  const job = `${pc.outDir}/${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
  from = Date.now();
  const pid = start(pc, job, values.shotlist);
  say(`job ${pid} started in ${job}`);
  const code = await finished(pc, job, pid);
  say(`job ended after ${seconds(from)}`);

  from = Date.now();
  // also when it failed: the logs say why, and what was made can still be looked at
  copyBack(pc.host, `${job}/out`, '.', values.out);
  copyBack(pc.host, job, `$(cd ${quoted(job)} && ls *.log)`, path.join(values.out, 'logs'));
  say(`copied back in ${seconds(from)}`);
  if (code !== 0) throw new Error(reason(pc, job, code));
  // the pictures are here now; the logs stay on the PC too
  must(onPc(pc.host, `rm -rf ${quoted(`${job}/out`)}`), 'clearing the pictures on the PC');
}

try {
  await main();
} catch (err) {
  console.error(`unity shoot error: ${err.message}`);
  process.exit(1);
}
