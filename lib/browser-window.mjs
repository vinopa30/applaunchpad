// The routine's own Chrome window, and the keeper that guards every address it opens.
//
// The commands come and go, one process each, but a page can move on its own between two of them. So a
// keeper process owns Chrome for as long as the window is open: it pauses every page request and lets it
// through only when the address is on the list. Chrome is tied to the keeper by a pipe and closes itself
// when the keeper ends, so there is never a window without its guard.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendJsonl, readJsonl, writeJsonAtomic } from './run-record.mjs';

// Fixed, so that each command finds the same window. 9222 is Chrome's usual one and 9333 is taken here.
export const BROWSER_PORT = 9355;
export const PROFILE_DIR = fileURLToPath(new URL('../chrome-profile/', import.meta.url));
// SL_CHROME is for a build machine that is not a Mac; the owner's sign-ins are only ever on the Mac.
const CHROME = process.env.SL_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CLI = fileURLToPath(new URL('../bin/sl-browser.mjs', import.meta.url));

const sessionFile = (profileDir) => path.join(profileDir, 'sl-session.json');
const blockedFile = (profileDir) => path.join(profileDir, 'sl-blocked.jsonl');
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

function readSession(profileDir) {
  try {
    return JSON.parse(readFileSync(sessionFile(profileDir), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot read ${sessionFile(profileDir)}: ${err.message}`);
  }
}

export function updateSession(profileDir, change) {
  const session = { ...readSession(profileDir), ...change };
  writeJsonAtomic(sessionFile(profileDir), session);
  return session;
}

// A process id can be used again by something else, so its command is looked at too.
function isKeeper(pid) {
  const { stdout } = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  return /sl-browser\.mjs keep\b/.test(stdout ?? '');
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// The open window's session, or null when there is none (a leftover file counts as none).
export function openSession(profileDir) {
  const session = readSession(profileDir);
  return session?.pid && isKeeper(session.pid) ? session : null;
}

// What the keeper turned away: [{at, url}].
export const blockedSoFar = (profileDir) => readJsonl(blockedFile(profileDir)).entries;

async function answers(port) {
  try {
    return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok;
  } catch {
    return false;
  }
}

// The window of this profile folder, started when there is none.
export async function ensureWindow({ profileDir, port, headless, mode }) {
  const existing = openSession(profileDir);
  if (existing) {
    if (existing.mode !== mode) throw new Error(`the open window is for ${existing.mode}; close it first (sl-browser close)`);
    return existing;
  }
  if (await answers(port)) throw new Error(`port ${port} is used by another browser; close that one first`);
  mkdirSync(profileDir, { recursive: true });
  for (const file of [sessionFile(profileDir), blockedFile(profileDir)]) rmSync(file, { force: true });
  const args = [CLI, 'keep', '--profile-dir', profileDir, '--port', String(port), '--mode', mode];
  const keeper = spawn(process.execPath, [...args, ...(headless ? ['--headless'] : [])], { detached: true, stdio: 'ignore' });
  let ended = false;
  keeper.on('exit', () => { ended = true; });
  keeper.unref();
  for (let i = 0; i < 150 && !ended; i++) {
    if (readSession(profileDir)?.pid === keeper.pid && await answers(port)) return readSession(profileDir);
    await sleep(100);
  }
  if (!ended) keeper.kill();
  throw new Error(`Chrome did not start with the profile folder ${profileDir} (is it open in another window?)`);
}

// Stops only the keeper this profile folder recorded; Chrome goes with it. False when nothing was open.
export async function closeWindow(profileDir) {
  const session = openSession(profileDir);
  if (!session) return false;
  process.kill(session.pid, 'SIGTERM');
  for (let i = 0; i < 100; i++) {
    if (!isRunning(session.pid) && !isRunning(session.chromePid)) return true;
    await sleep(100);
  }
  throw new Error(`the window did not close (keeper ${session.pid}, Chrome ${session.chromePid})`);
}

// Is this address on the list? Only whole http(s) origins are ever listed.
export function allowedAddress(url, origins) {
  try {
    const { origin, protocol } = new URL(url);
    return ['http:', 'https:'].includes(protocol) && origins.includes(origin);
  } catch {
    return false;
  }
}

// An address without its query, which can hold sign-in tokens.
export function shortAddress(url) {
  try {
    const { origin, protocol, pathname } = new URL(url);
    return origin === 'null' ? protocol : origin + pathname;
  } catch {
    return 'an address that cannot be read';
  }
}

// The keeper itself: runs until Chrome closes or it is told to stop.
export function keepWindow({ profileDir, port, headless, mode }) {
  const rehearsal = mode !== 'live';
  const chrome = spawn(CHROME, [
    `--user-data-dir=${profileDir}`, `--remote-debugging-port=${port}`, '--remote-debugging-pipe',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
    '--disable-component-update', '--window-size=1280,1000',
    ...(headless ? ['--headless=new'] : []),
    // In rehearsal Chrome itself cannot find any other machine, whatever the keeper does.
    ...(rehearsal ? [
      '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1',
    ] : []),
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const toChrome = chrome.stdio[3];
  toChrome.on('error', () => {}); // Chrome is closing; its exit is handled below

  let id = 0;
  const send = (method, params = {}, sessionId = undefined) => {
    id += 1;
    toChrome.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
  };
  // new tabs, windows and frames wait until they are guarded too
  const attachToNew = (sessionId) => send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);

  const allowed = (url) => {
    try {
      return allowedAddress(url, readSession(profileDir)?.origins ?? []);
    } catch {
      return false;
    }
  };

  const pages = new Map(); // session id -> {frame: the page's own frame id, null for a frame in another process}
  let firstPage = null;
  function onMessage({ method, params, sessionId }) {
    if (method === 'Target.attachedToTarget') {
      const { targetInfo, sessionId: child } = params;
      if (targetInfo.type === 'page' || targetInfo.type === 'iframe') {
        const isPage = targetInfo.type === 'page';
        if (isPage) firstPage ??= targetInfo.targetId;
        // a tab opened later that has shown nothing yet
        pages.set(child, { frame: isPage ? targetInfo.targetId : null, empty: isPage && targetInfo.targetId !== firstPage });
        // for real, pictures and scripts come from many hosts; only where the page itself goes is checked
        send('Fetch.enable', { patterns: [rehearsal ? { urlPattern: '*' } : { urlPattern: '*', resourceType: 'Document' }] }, child);
      }
      attachToNew(child);
      send('Runtime.runIfWaitingForDebugger', {}, child);
    } else if (method === 'Fetch.requestPaused') {
      const { requestId, request, frameId, resourceType } = params;
      const page = pages.get(sessionId);
      const checked = rehearsal || frameId === page.frame;
      if (!checked || allowed(request.url)) {
        if (resourceType === 'Document') page.empty = false;
        send('Fetch.continueRequest', { requestId }, sessionId);
        return;
      }
      if (resourceType === 'Document') {
        appendJsonl(blockedFile(profileDir), { at: new Date().toISOString(), url: shortAddress(request.url) });
      }
      // "Aborted" leaves the page that asked where it is, so a picture can still be taken of it
      send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }, sessionId);
      // a new tab whose first address was blocked stays half made, and no command could attach past it
      if (page.empty) send('Target.closeTarget', { targetId: page.frame });
    }
  }

  let rest = '';
  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', (chunk) => {
    const parts = (rest + chunk).split('\0');
    rest = parts.pop();
    for (const part of parts) onMessage(JSON.parse(part));
  });
  attachToNew();
  writeFileSync(blockedFile(profileDir), '');
  updateSession(profileDir, { pid: process.pid, chromePid: chrome.pid, port, mode, origins: [], blockedSeen: 0 });

  const end = () => {
    send('Browser.close');
    setTimeout(() => chrome.kill('SIGKILL'), 5000).unref();
  };
  process.on('SIGTERM', end);
  process.on('SIGINT', end);
  return new Promise((done) => {
    chrome.on('error', () => done());
    chrome.on('exit', () => {
      rmSync(sessionFile(profileDir), { force: true });
      done();
    });
  });
}
