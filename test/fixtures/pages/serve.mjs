// A tiny server for the stand-in pages, on this machine only. It keeps what the pages save and every press
// of a control that must never be pressed.
// By hand: node test/fixtures/pages/serve.mjs [--record <file>] [--changed] prints its address and runs until
// stopped. --changed serves the changed copy of a page under the page's own name, so that the address tells nothing.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript' };

// extra: {'/address': (req, res) => ...} for a test's own pages.
export function servePages({ port = 0, extra = {}, changed = false, onChange = () => {} } = {}) {
  const saved = [];
  const never = [];
  const kept = { '/saved': saved, '/never': never };
  const server = http.createServer(async (req, res) => {
    const route = req.url.split('?')[0];
    if (Object.hasOwn(extra, route)) return extra[route](req, res);
    if (req.method === 'POST' && Object.hasOwn(kept, route)) {
      let body = '';
      for await (const chunk of req) body += chunk;
      kept[route].push(JSON.parse(body));
      onChange({ saved, never });
      return res.writeHead(204).end();
    }
    const name = /^\/([a-z-]+)\.(html|css|js)$/.exec(route);
    try {
      const copy = new URL(`${name[1]}-changed.${name[2]}`, import.meta.url);
      const body = readFileSync(changed && existsSync(copy) ? copy : new URL(`${name[1]}.${name[2]}`, import.meta.url));
      return res.writeHead(200, { 'content-type': TYPES[name[2]] }).end(body);
    } catch {
      return res.writeHead(404).end('no such page');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
      origin: `http://localhost:${server.address().port}`,
      saved,
      never,
      close: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }),
    }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: { record, changed } } = parseArgs({ options: { record: { type: 'string' }, changed: { type: 'boolean' } } });
  const pages = await servePages({ changed, onChange: (kept) => record && writeFileSync(record, JSON.stringify(kept, null, 2)) });
  console.log(JSON.stringify({ origin: pages.origin, pid: process.pid }));
}
