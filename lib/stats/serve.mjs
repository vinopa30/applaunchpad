// The dashboard at a local address. It is made afresh for each look, so it is never older than the numbers.
import http from 'node:http';

export const STATS_PORT = 5250;
const HOST = '127.0.0.1';

// render: () => html
export function serve(render, { port = STATS_PORT } = {}) {
  const server = http.createServer((req, res) => {
    const end = (status, type, body) => {
      res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const mine = [`${HOST}:${server.address().port}`, `localhost:${server.address().port}`];
    // another site's name pointed at this machine must not read the numbers
    if (!mine.includes(req.headers.host)) return end(403, 'text/plain', 'wrong host');
    if (!['GET', 'HEAD'].includes(req.method)) return end(405, 'text/plain', 'not allowed');
    if (req.url.split('?')[0] !== '/') return end(404, 'text/plain', 'no such page');
    try {
      return end(200, 'text/html', render());
    } catch (err) {
      return end(500, 'text/plain', `The page cannot be made: ${err.message}`);
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', (err) => reject(err.code === 'EADDRINUSE' ? new Error(`port ${port} is already in use; give --port`) : err));
    server.listen(port, HOST, () => resolve({
      url: `http://${HOST}:${server.address().port}/`,
      close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); }),
    }));
  });
}
