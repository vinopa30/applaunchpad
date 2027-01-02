// The one way the later parts talk to a service on the network.
//
//   recorded: answers come from a file of recorded responses; nothing leaves this machine, and every
//             write is kept in `sent` so a rehearsal can show what would have gone out.
//   real:     HTTPS to the named hosts only, no redirects. A read is allowed; a write also needs the
//             live gate for its kind (`what`), asked again at the moment of sending.
import { readFileSync } from 'node:fs';
import { assertLive, modeFor } from './live-gate.mjs';

const READS = ['GET', 'HEAD'];
// Questions a service only takes as a POST, though they change nothing. Each is one fixed address, kept here
// so that no part can call something a read on its own word.
const QUERIES = [
  // https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.crashrate/query
  /^https:\/\/playdeveloperreporting\.googleapis\.com\/v1beta1\/apps\/[A-Za-z][\w.]*\/\w+MetricSet:query$/,
  // https://developer.apple.com/documentation/apple-ads-platform-api/reports
  /^https:\/\/api\.ads\.apple\.com\/v1\/reports\/apps\/campaigns\/query$/,
];
export const isQuery = (url) => QUERIES.some((q) => q.test(url));
const MAX_BYTES = 64 * 1024 * 1024;

export class RemoteError extends Error {
  constructor(message, { status = null, body = null, sent = true } = {}) {
    super(message);
    this.status = status;
    this.body = body;
    // false when the request certainly never left, so a once() act may be tried again
    this.sent = sent;
  }
}

// The address without its query: a query can carry a token.
const shown = (url) => `${url.origin}${url.pathname}`;

function parse(text, type) {
  if (/json/.test(type ?? '') || /^\s*[[{]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch { /* not JSON after all */ }
  }
  return text;
}

const sameQuery = (wanted, got) => [...wanted.searchParams].every(([k, v]) => got.searchParams.getAll(k).includes(v));

// recorded: [{method?, url, status?, body, times?}] or the path of such a file. The first entry whose
// method, origin, path and given query parameters fit answers; one with `times` is used that often.
export function makeRemote({ mode, hosts, recorded, profile, what, headers = {}, fetchImpl = fetch, timeoutMs = 60000 }) {
  if (!['recorded', 'real'].includes(mode)) throw new Error('mode must be recorded or real');
  if (!Array.isArray(hosts) || hosts.length === 0) throw new Error('name the hosts this may reach');
  const answers = mode === 'recorded'
    ? structuredClone(typeof recorded === 'string' ? JSON.parse(readFileSync(recorded, 'utf8')) : recorded ?? [])
    : null;
  const sent = [];

  async function request(method, address, { body, headers: more = {}, raw = false, query = false } = {}) {
    const url = new URL(address);
    if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username || (url.port && url.port !== '443')) {
      throw new RemoteError(`${shown(url)} is not one of the addresses this may reach`, { sent: false });
    }
    if (query && !isQuery(url.href)) throw new RemoteError(`${shown(url)} is not a question that changes nothing`, { sent: false });
    const isRead = READS.includes(method) || query;
    if (!isRead && !what) throw new RemoteError(`${method} ${shown(url)}: this connection may only read`, { sent: false });

    if (mode === 'recorded') {
      if (!isRead) sent.push({ method, url: url.href, body: body ?? null });
      const found = answers.find((a) => {
        const wanted = new URL(a.url);
        return (a.method ?? 'GET') === method && wanted.origin === url.origin && wanted.pathname === url.pathname
          && sameQuery(wanted, url) && (a.times === undefined || a.times > 0);
      });
      if (!found) throw new RemoteError(`no recorded answer for ${method} ${shown(url)}`, { status: null });
      if (found.times !== undefined) found.times -= 1;
      const status = found.status ?? 200;
      if (status >= 400) throw new RemoteError(`${method} ${shown(url)} answered ${status}`, { status, body: found.body ?? null });
      return { status, body: structuredClone(found.body ?? null), headers: found.headers ?? {} };
    }

    if (!isRead) assertLive(profile, what);
    const isJson = body !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array);
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { ...(isJson ? { 'content-type': 'application/json' } : {}), ...headers, ...more },
        body: isJson ? JSON.stringify(body) : body,
      });
    } catch (err) {
      // the cause may hold headers; only its short code is passed on
      throw new RemoteError(`${method} ${shown(url)} failed (${err.cause?.code ?? err.name})`);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_BYTES) throw new RemoteError(`${method} ${shown(url)} sent too much`, { status: res.status });
    const value = raw && res.ok ? bytes : parse(bytes.toString('utf8'), res.headers.get('content-type'));
    if (!res.ok) throw new RemoteError(`${method} ${shown(url)} answered ${res.status}`, { status: res.status, body: value });
    return { status: res.status, body: value, headers: Object.fromEntries(res.headers) };
  }

  return {
    mode,
    sent,
    get: (url, options) => request('GET', url, options),
    send: (method, url, body, options) => request(method, url, { ...options, query: false, body }),
    query: (url, body, options) => request('POST', url, { ...options, body, query: true }),
  };
}

// The mode for a part that writes: real only where the live gate says so.
export const writeMode = (profile, what) => (modeFor(profile, what) === 'live' ? 'real' : 'recorded');
