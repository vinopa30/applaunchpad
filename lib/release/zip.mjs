// Reads .ipa and .aab files (both are zips) without unpacking them: the list of entries, and one small
// entry at a time. https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const MAX_ENTRY = 64 * 1024 * 1024;
const MAX_LIST = 256 * 1024 * 1024;

function readAt(fd, at, length) {
  const out = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const n = readSync(fd, out, got, length - got, at + got);
    if (n === 0) throw new Error('it is cut off');
    got += n;
  }
  return out;
}

// Where the list of entries is, from the record at the end of the file.
function findList(fd, size) {
  const tail = readAt(fd, Math.max(0, size - 65557), Math.min(size, 65557));
  const at = tail.lastIndexOf(Buffer.from('504b0506', 'hex'));
  if (at === -1 || at + 22 > tail.length) throw new Error('it is not a zip file');
  const end = { count: tail.readUInt16LE(at + 10), size: tail.readUInt32LE(at + 12), offset: tail.readUInt32LE(at + 16) };
  const big = at >= 20 && tail.readUInt32LE(at - 20) === 0x07064b50;
  if (!big) return end;
  const wide = readAt(fd, Number(tail.readBigUInt64LE(at - 20 + 8)), 56);
  if (wide.readUInt32LE(0) !== 0x06064b50) throw new Error('its index is damaged');
  return { count: Number(wide.readBigUInt64LE(32)), size: Number(wide.readBigUInt64LE(40)), offset: Number(wide.readBigUInt64LE(48)) };
}

// Sizes too big for 32 bits stand in an extra field, in this order, only those that overflowed.
function widen(entry, extra) {
  for (let i = 0; i + 4 <= extra.length;) {
    const id = extra.readUInt16LE(i);
    const length = extra.readUInt16LE(i + 2);
    if (id === 1) {
      let p = i + 4;
      for (const key of ['size', 'packed', 'offset']) {
        if (entry[key] !== 0xffffffff) continue;
        entry[key] = Number(extra.readBigUInt64LE(p));
        p += 8;
      }
    }
    i += 4 + length;
  }
  return entry;
}

// {entries: [{name, size, packed}], read(name) -> Buffer, close()}
export function openZip(file) {
  const fd = openSync(file, 'r');
  try {
    const list = findList(fd, fstatSync(fd).size);
    if (list.size > MAX_LIST) throw new Error('its index is too big');
    const data = readAt(fd, list.offset, list.size);
    const entries = [];
    for (let p = 0, n = 0; n < list.count; n += 1) {
      if (p + 46 > data.length || data.readUInt32LE(p) !== 0x02014b50) throw new Error('its index is damaged');
      const [nameLength, extraLength, noteLength] = [28, 30, 32].map((o) => data.readUInt16LE(p + o));
      const nameEnd = p + 46 + nameLength;
      entries.push(widen({
        name: data.toString('utf8', p + 46, nameEnd),
        method: data.readUInt16LE(p + 10),
        packed: data.readUInt32LE(p + 20),
        size: data.readUInt32LE(p + 24),
        offset: data.readUInt32LE(p + 42),
      }, data.subarray(nameEnd, nameEnd + extraLength)));
      p = nameEnd + extraLength + noteLength;
    }
    return {
      entries,
      read(name) {
        const found = entries.filter((e) => e.name === name);
        if (found.length !== 1) throw new Error(found.length === 0 ? `it holds no ${name}` : `it holds ${name} twice`);
        const [e] = found;
        if (e.size > MAX_ENTRY || e.packed > MAX_ENTRY) throw new Error(`${name} in it is too big to read`);
        const head = readAt(fd, e.offset, 30);
        if (head.readUInt32LE(0) !== 0x04034b50) throw new Error(`${name} in it is damaged`);
        const raw = readAt(fd, e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), e.packed);
        if (e.method === 0) return raw;
        if (e.method !== 8) throw new Error(`${name} in it is packed in an unknown way`);
        return inflateRawSync(raw, { maxOutputLength: MAX_ENTRY });
      },
      close: () => closeSync(fd),
    };
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}
