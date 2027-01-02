// The desk page: what the owner is asked outside a Store run, for one app, on this machine only. The same
// guards as the review page: its own Host, its own Origin, a JSON body.
import { createReadStream, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { askPrint, editAsk, fileInStore, listAsks, markAsk } from '../lib/desk.mjs';
import { WHATS, modeFor } from '../lib/live-gate.mjs';
import { unfinished } from '../lib/once.mjs';
import { loadProfile } from '../lib/profile.mjs';

export const DESK_PORT = 5240;
const HOST = '127.0.0.1';
const PAGE = {
  '/': ['./page/index.html', 'text/html; charset=utf-8'],
  '/page.js': ['./page/page.js', 'text/javascript; charset=utf-8'],
  '/page.css': ['../review/page/page.css', 'text/css; charset=utf-8'],
  '/desk.css': ['./page/desk.css', 'text/css; charset=utf-8'],
};
const MEDIA = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime' };

class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function deskView(appDir) {
  const profile = loadProfile(appDir);
  return {
    app: profile.name,
    live: WHATS.filter((w) => modeFor(profile, w) === 'live'),
    unfinished: unfinished(appDir).map(({ key, at }) => ({ key, at })),
    asks: listAsks(appDir).map((s) => ({
      ...s,
      seen: askPrint(appDir, s.ask.id),
      media: (s.ask.media ?? []).map((m) => ({ url: `/media/${m.split('/').map(encodeURIComponent).join('/')}`, video: !/\.(png|jpe?g)$/i.test(m) })),
    })),
  };
}

function send(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
  res.end(body);
}

function media(appDir, req, res, named) {
  let relative;
  try {
    relative = decodeURIComponent(named);
  } catch {
    throw new Refused(400, 'badly written address');
  }
  const file = fileInStore(appDir, relative);
  const type = MEDIA[path.extname(relative).toLowerCase()];
  if (!file || !type) throw new Refused(404, 'no such picture or video');
  const { size } = statSync(file);
  const asked = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = asked ? Number(asked[1]) : 0;
  const end = asked?.[2] ? Math.min(Number(asked[2]), size - 1) : size - 1;
  if (asked && start > end) throw new Refused(416, 'no such bytes');
  res.writeHead(asked ? 206 : 200, {
    'content-type': type, 'content-length': end - start + 1, 'accept-ranges': 'bytes', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
    ...(asked ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
  });
  if (req.method === 'HEAD') return res.end();
  pipeline(createReadStream(file, { start, end }), res, () => {});
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Refused(413, 'too much was sent');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* said below */ }
  throw new Refused(400, 'expected a JSON object');
}

const refuse = (act) => {
  try {
    return act();
  } catch (err) {
    throw new Refused(409, err.message);
  }
};

async function handle(appDir, port, req, res) {
  const { host, origin } = req.headers;
  if (host !== `${HOST}:${port}` && host !== `localhost:${port}`) throw new Refused(403, 'wrong host');
  const route = req.url.split('?')[0];
  if (req.method === 'POST') {
    if (origin !== undefined && origin !== `http://${host}`) throw new Refused(403, 'wrong origin');
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new Refused(415, 'send JSON');
    const value = await body(req);
    if (route === '/api/mark') {
      // the page must say what it showed, so that a mark never lands on something newer
      if (typeof value.seen !== 'string') throw new Refused(400, 'the page did not say what it showed');
      refuse(() => markAsk(appDir, value.id, { state: value.state, note: value.note, choice: value.choice, seen: value.seen }));
    } else if (route === '/api/text') refuse(() => editAsk(appDir, value.id, value.text));
    else throw new Refused(404, 'no such address');
    return send(res, 200, deskView(appDir));
  }
  if (!['GET', 'HEAD'].includes(req.method)) throw new Refused(405, 'not allowed');
  if (route === '/api/desk') return send(res, 200, deskView(appDir));
  if (route.startsWith('/media/')) return media(appDir, req, res, route.slice(7));
  if (!Object.hasOwn(PAGE, route)) throw new Refused(404, 'no such address');
  const [file, type] = PAGE[route];
  const data = readFileSync(new URL(file, import.meta.url));
  res.writeHead(200, {
    'content-type': type, 'content-length': data.length, 'cache-control': 'no-store',
    'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  });
  res.end(data);
}

export function startDesk(appDir, { port = DESK_PORT } = {}) {
  loadProfile(appDir);
  const server = http.createServer((req, res) => {
    handle(appDir, server.address().port, req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      send(res, err.status ?? 500, { error: err.message });
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', (err) => reject(err.code === 'EADDRINUSE' ? new Error(`port ${port} is already in use; give --port`) : err));
    server.listen(port, HOST, () => resolve({
      url: `http://${HOST}:${server.address().port}/`,
      port: server.address().port,
      close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); }),
    }));
  });
}
