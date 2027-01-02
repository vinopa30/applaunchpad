// A read-only connection for the collectors, on top of lib/remote.mjs: recorded answers in a readable form,
// and a sign-in that can be renewed during a long run.
import { gzipSync } from 'node:zlib';
import { isQuery, makeRemote } from '../remote.mjs';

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
export function makeReader({ hosts, recorded, headers = () => ({}), fetchImpl }) {
  const mode = recorded === undefined ? 'real' : 'recorded';
  const answers = recorded?.map((a) => ({ ...a, method: isQuery(a.url) ? 'POST' : 'GET', body: packed(a.body) }));
  const remote = makeRemote({ mode, hosts, recorded: answers, fetchImpl });
  const signed = async (options) => ({ ...options, headers: { ...await headers(), ...options.headers } });
  return {
    get: async (url, options = {}) => remote.get(url, await signed(options)),
    query: async (url, body, options = {}) => remote.query(url, body, await signed(options)),
  };
}
