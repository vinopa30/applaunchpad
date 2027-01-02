// Reads a property list, binary or XML, into plain values. Small on purpose: an Info.plist and a privacy
// manifest need no more. The binary layout: https://github.com/apple-oss-distributions/CF/blob/main/CFBinaryPList.c
const MAX_DEPTH = 64;

export function readPlist(data) {
  return data.subarray(0, 8).toString('latin1') === 'bplist00' ? binary(data) : xml(data.toString('utf8'));
}

function binary(data) {
  const end = data.length - 32;
  if (end < 8) throw new Error('the property list is cut off');
  const offsetSize = data[end + 6];
  const refSize = data[end + 7];
  const count = Number(data.readBigUInt64BE(end + 8));
  const top = Number(data.readBigUInt64BE(end + 16));
  const table = Number(data.readBigUInt64BE(end + 24));
  const int = (at, size) => {
    if (at < 0 || at + size > data.length || size < 1) throw new Error('the property list is damaged');
    return Number(BigInt(`0x${data.toString('hex', at, at + size)}`));
  };

  function object(ref, depth) {
    if (ref >= count || depth > MAX_DEPTH) throw new Error('the property list is damaged');
    let at = int(table + ref * offsetSize, offsetSize);
    const kind = int(at, 1) >> 4;
    const low = data[at] & 15;
    at += 1;
    if (kind === 0) return low === 8 ? false : low === 9 ? true : null;
    if (kind === 1) return low === 3 ? Number(data.readBigInt64BE(at)) : int(at, 2 ** low);
    if (kind === 2) return low === 2 ? data.readFloatBE(at) : data.readDoubleBE(at);
    if (kind === 3) return new Date((data.readDoubleBE(at) + 978307200) * 1000).toISOString();
    let length = low;
    if (low === 15) {
      const size = 2 ** (int(at, 1) & 15);
      length = int(at + 1, size);
      at += 1 + size;
    }
    const bytes = (n) => {
      if (at + n > end) throw new Error('the property list is damaged');
      return data.subarray(at, at + n);
    };
    if (kind === 4) return Buffer.from(bytes(length));
    if (kind === 5) return bytes(length).toString('latin1');
    if (kind === 6) return Buffer.from(bytes(length * 2)).swap16().toString('utf16le');
    const refs = (from, n) => {
      bytes((from + n) * refSize);
      return Array.from({ length: n }, (_, i) => int(at + (from + i) * refSize, refSize));
    };
    if (kind === 10) return refs(0, length).map((r) => object(r, depth + 1));
    if (kind === 13) {
      const values = refs(length, length);
      return Object.fromEntries(refs(0, length).map((r, i) => [object(r, depth + 1), object(values[i], depth + 1)]));
    }
    throw new Error('the property list holds something this cannot read');
  }
  return object(top, 0);
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const plain = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, name) => {
  if (name[0] !== '#') return ENTITIES[name] ?? all;
  return String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
});

function xml(text) {
  const parts = text.replace(/<!--[\s\S]*?-->/g, '').match(/<!\[CDATA\[[\s\S]*?\]\]>|<[^>]+>|[^<]+/g) ?? [];
  let at = 0;
  const bad = () => new Error('the property list is not readable');
  const skip = () => { while (at < parts.length && parts[at].trim() === '') at += 1; };

  function textUntil(name) {
    let out = '';
    for (; at < parts.length; at += 1) {
      if (parts[at] === `</${name}>`) { at += 1; return out; }
      if (parts[at].startsWith('<![CDATA[')) out += parts[at].slice(9, -3);
      else if (parts[at].startsWith('<')) throw bad();
      else out += plain(parts[at]);
    }
    throw bad();
  }

  function value(depth) {
    skip();
    const open = /^<([a-z]+)\s*(\/?)>$/.exec(parts[at] ?? '');
    if (!open || depth > MAX_DEPTH) throw bad();
    at += 1;
    const [, name, closed] = open;
    if (name === 'true' || name === 'false') {
      if (!closed) textUntil(name);
      return name === 'true';
    }
    if (name === 'array' || name === 'dict') {
      const list = [];
      if (!closed) {
        for (skip(); parts[at] !== `</${name}>`; skip()) {
          if (name === 'array') list.push(value(depth + 1));
          else {
            if (parts[at] !== '<key>') throw bad();
            at += 1;
            list.push([textUntil('key'), value(depth + 1)]);
          }
        }
        at += 1;
      }
      return name === 'array' ? list : Object.fromEntries(list);
    }
    const inside = closed ? '' : textUntil(name);
    if (name === 'string' || name === 'date') return inside;
    if (name === 'integer' || name === 'real') return Number(inside);
    if (name === 'data') return Buffer.from(inside, 'base64');
    throw bad();
  }

  while (at < parts.length && !/^<plist[\s>]/.test(parts[at])) at += 1;
  if (at === parts.length) throw bad();
  at += 1;
  return value(0);
}
