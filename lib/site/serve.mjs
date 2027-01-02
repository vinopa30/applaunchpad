// Serves a built site on this machine the way the host will: clean addresses, the same headers, and a counter
// that only answers.
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.webp': 'image/webp',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

// The file behind an address of the site, or null.
export function fileFor(publicDir, route) {
  const wanted = decodeURIComponent(route.split(/[?#]/)[0]);
  const name = wanted === '/' ? 'index.html' : wanted.slice(1);
  for (const tried of [name, `${name}.html`]) {
    const file = path.resolve(publicDir, tried);
    if (file.startsWith(publicDir + path.sep) && path.extname(file) && existsSync(file)) return file;
  }
  return null;
}

export function serveBuild(dir, { port = 0 } = {}) {
  const publicDir = path.join(path.resolve(dir), 'public');
  const { headers } = JSON.parse(readFileSync(path.join(dir, 'vercel.json'), 'utf8'));
  const common = Object.fromEntries(headers.flatMap((h) => h.headers.map(({ key, value }) => [key, value])));
  const counted = [];
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'POST' && req.url === '/api/count') {
        let body = '';
        for await (const chunk of req) body += chunk;
        counted.push(JSON.parse(body));
        return res.writeHead(204, common).end();
      }
      const file = fileFor(publicDir, req.url);
      const sent = file ?? path.join(publicDir, '404.html');
      const data = readFileSync(sent);
      const asked = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      const start = asked ? Number(asked[1]) : 0;
      const end = asked?.[2] ? Math.min(Number(asked[2]), data.length - 1) : data.length - 1;
      res.writeHead(file ? (asked ? 206 : 200) : 404, {
        ...common, 'content-type': TYPES[path.extname(sent)] ?? 'application/octet-stream', 'accept-ranges': 'bytes', 'content-length': end - start + 1,
        ...(asked ? { 'content-range': `bytes ${start}-${end}/${data.length}` } : {}),
      });
      return res.end(req.method === 'HEAD' ? undefined : data.subarray(start, end + 1));
    } catch {
      return res.writeHead(400).end();
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
      origin: `http://127.0.0.1:${server.address().port}`,
      counted,
      close: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }),
    }));
  });
}
