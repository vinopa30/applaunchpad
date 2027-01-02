// The receiving end: an interface, and one simple way to run it.
//
// createReceiver({plan, store}) gives handle({method, body}) -> {status}. `store` is the interface:
//   add(batchId, {received, events}) -> true when it was kept, false when this batch was there already.
// fileStore(folder) is the simple option: one small file per batch in a folder. Any Node host will do:
//   node receiver.mjs <folder> <counting-plan.json> [port]
// It sees the sender's network address, as every server does. It does not write it down, and the log of
// the host in front of it must not either, or the privacy answers in README.md are wrong.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fitsPlan } from './kit.js';

const MAX_BYTES = 64 * 1024;
const MAX_EVENTS = 50;
const ID = /^[0-9a-f]{32}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NAME = /^[A-Za-z0-9._-]{1,64}$/;
const has = (o, keys) => Object.keys(o).every((k) => keys.includes(k));

function fits(plan, e) {
  if (!e || typeof e !== 'object' || !has(e, ['name', 'day', 'session', 'install', 'props'])) return false;
  if (!DAY.test(e.day) || !ID.test(e.session) || (e.install !== undefined && !ID.test(e.install)) || typeof (e.props ?? {}) !== 'object') return false;
  const p = e.props ?? {};
  if (!['test_join', 'test_goal'].includes(e.name)) return fitsPlan(plan, e.name, p);
  return NAME.test(p.test ?? '') && NAME.test(p.group ?? '') && DAY.test(p.joined ?? '')
    && (e.name === 'test_join' ? has(p, ['test', 'group', 'joined'])
      : has(p, ['test', 'group', 'joined', 'first', 'cents']) && typeof p.first === 'boolean' && Number.isInteger(p.cents) && p.cents >= 0);
}

export function createReceiver({ plan, store, today = () => new Date().toISOString().slice(0, 10) }) {
  return async ({ method, body }) => {
    if (method === 'OPTIONS') return { status: 204 };
    if (method !== 'POST') return { status: 405 };
    let value;
    try {
      value = JSON.parse(body);
    } catch {
      return { status: 400 };
    }
    if (body.length > MAX_BYTES || !ID.test(value?.batch ?? '') || !Array.isArray(value.events) || value.events.length > MAX_EVENTS) return { status: 400 };
    // an event of an older plan is left out; the rest of its batch still counts
    const events = value.events.filter((e) => fits(plan, e));
    await store.add(value.batch, { received: today(), events });
    return { status: 204 };
  };
}

export function fileStore(folder) {
  mkdirSync(folder, { recursive: true });
  return {
    add(batch, value) {
      try {
        writeFileSync(path.join(folder, `${batch}.json`), JSON.stringify(value), { flag: 'wx' }); // fails if it is there
        return true;
      } catch (err) {
        if (err.code === 'EEXIST') return false;
        throw err;
      }
    },
  };
}

export function serve(handle, { port = 8080, host = '127.0.0.1' } = {}) {
  const server = createServer((req, res) => {
    const parts = [];
    let size = 0;
    req.on('data', (part) => {
      size += part.length;
      if (size <= MAX_BYTES) parts.push(part);
    });
    req.on('end', async () => {
      const answer = size > MAX_BYTES ? { status: 413 } : await handle({ method: req.method, body: Buffer.concat(parts).toString('utf8') }).catch(() => ({ status: 500 }));
      res.writeHead(answer.status, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' });
      res.end();
    });
  });
  return new Promise((resolve) => { server.listen(port, host, () => resolve(server)); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [folder, planFile, port] = process.argv.slice(2);
  if (!folder || !planFile) {
    console.error('usage: node receiver.mjs <folder> <counting-plan.json> [port]');
    process.exit(2);
  }
  await serve(createReceiver({ plan: JSON.parse(readFileSync(planFile, 'utf8')).events, store: fileStore(folder) }), { port: Number(port ?? 8080) });
}
