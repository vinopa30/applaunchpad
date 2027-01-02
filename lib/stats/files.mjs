// What the report files are made of: gzip, zip, UTF-16 and UTF-8 text, tab and comma tables.
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { isDate } from '../schema.mjs';

// A report is a few MB; a bigger answer is a mistake or an attack on memory.
const MAX = 256 * 1024 * 1024;

const isGzip = (b) => b[0] === 0x1f && b[1] === 0x8b;

// An answer body as bytes, unpacked when it is gzip.
export function bytesOf(body) {
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
  return isGzip(bytes) ? gunzipSync(bytes, { maxOutputLength: MAX }) : bytes;
}

export function textOf(body) {
  const b = bytesOf(body);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b.subarray(2, b.length - (b.length % 2))).swap16().toString('utf16le');
  // UTF-16 without its mark: every second byte of a header line is 0
  if (b.length > 3 && b[1] === 0 && b[3] === 0) return b.toString('utf16le');
  return b.toString('utf8').replace(/^\uFEFF/, '');
}

// The files in a zip: [{name, bytes}]. Node has no zip reader; this reads the central directory.
export function unzip(body) {
  const b = Buffer.from(body);
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('not a zip file');
  const files = [];
  let at = b.readUInt32LE(end + 16);
  for (let i = b.readUInt16LE(end + 10); i > 0; i -= 1) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) throw new Error('the zip file is damaged');
    const method = b.readUInt16LE(at + 10);
    const packed = b.readUInt32LE(at + 20);
    const nameLength = b.readUInt16LE(at + 28);
    const name = b.toString('utf8', at + 46, at + 46 + nameLength);
    const local = b.readUInt32LE(at + 42);
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const data = b.subarray(start, start + packed);
    if (![0, 8].includes(method)) throw new Error(`the zip file packs ${name} in a way this cannot read`);
    if (!name.endsWith('/')) files.push({ name, bytes: method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX }) });
    at += 46 + nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return files;
}

// A table as lists of cells, quotes and line breaks inside quotes allowed.
export function cells(text, separator = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === separator) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

const plainName = (name) => name.trim().toLowerCase().replace(/\s+/g, ' ');

// Rows as objects. columns: {ours: 'Its header' or ['Header', 'Older header']}; the ones in `optional` may
// be absent (undefined). A missing column is an error: a changed report must be seen, not read as nothing.
// `start` is how many lines stand above the header; without a separator, a tab in the header decides.
export function table(text, { columns, optional = {}, separator, name = 'the report', start = 0 }) {
  const sep = separator ?? (text.split(/\r?\n/, start + 1).at(-1).includes('\t') ? '\t' : ',');
  const [head = [], ...rows] = cells(text, sep).slice(start);
  const names = head.map(plainName);
  const at = (wanted) => [wanted].flat().map((w) => names.indexOf(plainName(w))).find((i) => i >= 0) ?? -1;
  const places = Object.entries({ ...columns, ...optional }).map(([ours, wanted]) => [ours, at(wanted)]);
  const missing = places.filter(([ours, i]) => i < 0 && Object.hasOwn(columns, ours)).map(([ours]) => [columns[ours]].flat()[0]);
  if (missing.length > 0) throw new Error(`${name} has no column "${missing.join('", "')}"`);
  return rows.map((r) => Object.fromEntries(places.filter(([, i]) => i >= 0).map(([ours, i]) => [ours, (r[i] ?? '').trim()])));
}

// A number as the stores write it ("1,234.50"), or null. A comma that does not part thousands is not
// guessed at: "12,50" read as 1250 would be a wrong amount.
export function number(text) {
  const plain = String(text ?? '').trim();
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(plain)) return Number(plain.replaceAll(',', ''));
  return /^-?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(plain) ? Number(plain) : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const two = (n) => String(n).padStart(2, '0');

// "2026-05-01", "2026/05/01", "20260501", "May 1, 2026", and with us: true "05/01/2026" -> YYYY-MM-DD; else null.
export function day(text, { us = false } = {}) {
  const t = String(text ?? '').trim();
  let m = /^(\d{4})[-/]?(\d{2})[-/]?(\d{2})(?:[T ].*)?$/.exec(t);
  if (!m) {
    const word = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/.exec(t);
    if (word) m = [t, word[3], MONTHS.indexOf(word[1].toLowerCase()) + 1, word[2]];
  }
  if (!m && us) {
    const slashed = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
    if (slashed) m = [t, slashed[3], slashed[1], slashed[2]];
  }
  if (!m) return null;
  const date = `${m[1]}-${two(m[2])}-${two(m[3])}`;
  return isDate(date) ? date : null;
}
