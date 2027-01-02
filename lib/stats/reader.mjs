// A read-only connection for the collectors, on top of lib/remote.mjs.
//
// Some services take a report's settings in the body of a POST that changes nothing (Apple Ads reports, the
// Play reporting API). lib/remote.mjs has no name for that, so it lives here: `query` works only for the
// addresses a collector lists in QUERIES, each of which only reads. Everything else stays GET.
import { gzipSync } from 'node:zlib';
import { makeRemote } from '../remote.mjs';

export const QUERIES = Object.freeze([
  /^https:\/\/playdeveloperreporting\.googleapis\.com\/v1beta1\/apps\/[\w.]+\/\w+MetricSet:query$/,
  /^https:\/\/api\.ads\.apple\.com\/v1\/reports\/apps\/campaigns\/query$/,
]);

// Recorded answers are kept as readable files; these forms stand for the packed bytes of the real ones.
function packed(body) {
  if (body?.$gzip !== undefined) return new Uint8Array(gzipSync(body.$gzip));
  if (body?.$utf16 !== undefined) return new Uint8Array(Buffer.from(`\uFEFF${body.$utf16}`, 'utf16le'));
  if (body?.$zip !== undefined) return new Uint8Array(zip(body.$zip));
  return body;
}

// The smallest valid zip: stored, not packed.
export function zip(files) {
  const parts = [];
  const central = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const title = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(title.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(title.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(local, title, data);
    central.push(entry, title);
    at += 30 + title.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, directory, end]);
}

// headers: a function, asked before each request, so that a long run can renew a short sign-in.
export function makeReader({ hosts, recorded, headers = () => ({}), fetchImpl = fetch }) {
  const mode = recorded === undefined ? 'real' : 'recorded';
  const answers = recorded?.map((a) => ({ ...a, method: 'GET', body: packed(a.body) }));
  const open = (impl) => makeRemote({ mode, hosts, recorded: answers, fetchImpl: impl });
  const plain = open(fetchImpl);
  return {
    get: async (url, options = {}) => plain.get(url, { ...options, headers: { ...await headers(), ...options.headers } }),
    async query(url, body, options = {}) {
      if (!QUERIES.some((q) => q.test(url))) throw new Error(`${new URL(url).pathname} is not on the list of questions that only read`);
      const posted = open((address, init) => fetchImpl(address, { ...init, method: 'POST', body: JSON.stringify(body) }));
      return posted.get(url, { ...options, headers: { 'content-type': 'application/json', ...await headers(), ...options.headers } });
    },
  };
}
