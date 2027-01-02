// Running the vendors' command-line tools.
import { spawn, spawnSync } from 'node:child_process';

export const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

// The line of a tool's output that says most.
const lastWords = (text) => {
  const lines = `${text ?? ''}`.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.findLast((l) => /error|fail|unable/i.test(l)) ?? lines.at(-1) ?? 'it said nothing';
};

// Resolves to what the command printed, as bytes. Rejects when it fails or takes longer than ms.
export function run(command, args, { ms = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: ms, killSignal: 'SIGKILL' });
    const out = [];
    let err = '';
    child.stdout.on('data', (part) => out.push(part));
    child.stderr.on('data', (part) => { err = (err + part).slice(-20000); });
    child.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? `there is no "${command}" on this machine` : e.message)));
    child.on('close', (code, signal) => {
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${command} ${args.slice(0, 3).join(' ')} failed (${signal ? `stopped after ${ms / 1000} s` : code}): ${lastWords(err || Buffer.concat(out).toString())}`));
    });
  });
}

// For cleaning up: it also has to work while the process is being ended, and one failure must not stop the next.
export function runNow(command, args) {
  const found = spawnSync(command, args, { encoding: 'utf8', timeout: 60000 });
  return found.status === 0 ? null : lastWords(found.stderr || found.error?.message);
}
