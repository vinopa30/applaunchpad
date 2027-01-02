// Makes small .ipa and .aab files for the tests, by the public format descriptions.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

// files: {name: text or bytes}. sizes: {name: {size, packed}} claims other sizes in the index, so a huge
// build can be stood in for. wide: every size and place is written the 64-bit way.
export function makeZip(file, files, { sizes = {}, wide = false } = {}) {
  const body = [];
  const index = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const packed = deflateRawSync(raw);
    const title = Buffer.from(name);
    const head = Buffer.concat([u32(0x04034b50), u16(45), u16(0x800), u16(8), u32(0), u32(crc32(raw)), u32(packed.length), u32(raw.length), u16(title.length), u16(0), title]);
    const claim = { size: raw.length, packed: packed.length, ...sizes[name] };
    const big = wide || claim.size > 0xfffffffe;
    const extra = big ? Buffer.concat([u16(1), u16(24), u64(claim.size), u64(claim.packed), u64(at)]) : Buffer.alloc(0);
    const n32 = (n) => u32(big ? 0xffffffff : n);
    index.push(u32(0x02014b50), u16(45), u16(45), u16(0x800), u16(8), u32(0), u32(crc32(raw)), n32(claim.packed), n32(claim.size),
      u16(title.length), u16(extra.length), u16(0), u16(0), u16(0), u32(0), n32(at), title, extra);
    body.push(head, packed);
    at += head.length + packed.length;
  }
  const list = Buffer.concat(index);
  const count = Object.keys(files).length;
  const tail = wide ? [
    u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(count), u64(count), u64(list.length), u64(at),
    u32(0x07064b50), u32(0), u64(at + list.length), u32(1),
  ] : [];
  const n = (v) => u32(wide ? 0xffffffff : v);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.concat([...body, list, ...tail, u32(0x06054b50), u16(0), u16(0), u16(count), u16(count), n(list.length), n(at), u16(0)]));
  return file;
}

const tagOf = (v) => (typeof v === 'boolean' ? `<${v}/>` : typeof v === 'number' ? `<integer>${v}</integer>`
  : Array.isArray(v) ? `<array>${v.map(tagOf).join('')}</array>`
    : typeof v === 'object' ? `<dict>${Object.entries(v).map(([k, x]) => `<key>${k}</key>${tagOf(x)}`).join('\n')}</dict>`
      : `<string>${v}</string>`);
export const xmlPlist = (value) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${tagOf(value)}\n</plist>\n`;

export function makeIpa(file, { version = '1.2.0', build = '7', id = 'com.example.sample', info = {}, privacy = true, signed = true, more = {}, sizes } = {}) {
  const top = 'Payload/Sample.app/';
  const plist = { CFBundleIdentifier: id, CFBundleShortVersionString: version, CFBundleVersion: build, CFBundleExecutable: 'Sample', ITSAppUsesNonExemptEncryption: false, ...info };
  for (const [k, v] of Object.entries(plist)) if (v === undefined) delete plist[k];
  return makeZip(file, {
    [`${top}Info.plist`]: xmlPlist(plist),
    [`${top}Sample`]: 'program',
    [`${top}Frameworks/Kit.framework/Info.plist`]: xmlPlist({ CFBundleVersion: '99' }),
    ...(privacy ? { [`${top}PrivacyInfo.xcprivacy`]: xmlPlist({ NSPrivacyTracking: false, NSPrivacyAccessedAPITypes: [] }) } : {}),
    ...(signed ? { [`${top}_CodeSignature/CodeResources`]: 'signature' } : {}),
    ...more,
  }, { sizes });
}

// protobuf, as much as a manifest needs
const varint = (n) => { const out = []; let v = BigInt.asUintN(64, BigInt(n)); do { out.push(Number(v & 127n) | (v > 127n ? 128 : 0)); v >>= 7n; } while (v > 0n); return Buffer.from(out); };
const bytes = (field, data) => { const b = Buffer.from(data); return Buffer.concat([varint((field << 3) | 2), varint(b.length), b]); };
const number = (field, n) => Buffer.concat([varint(field << 3), varint(n)]);
const ANDROID = 'http://schemas.android.com/apk/res/android';
// how: 'both' (text and compiled), 'compiled' (number only) or 'ref' (a resource)
const attribute = (name, value, how = 'both', space = ANDROID) => bytes(4, Buffer.concat([
  bytes(1, space), bytes(2, name),
  ...(how === 'both' ? [bytes(3, String(value))] : []),
  ...(how === 'ref' ? [bytes(6, bytes(1, bytes(3, 'string/version')))] : []),
  ...(how !== 'ref' && typeof value !== 'string' ? [bytes(6, bytes(7, typeof value === 'boolean' ? number(8, Number(value)) : number(6, value)))] : []),
]));
const element = (name, parts) => Buffer.concat([bytes(3, name), ...parts]);
export const manifest = ({ version = '1.2.0', build = 7, id = 'com.example.sample', target = 36, how = 'both', nameHow = 'both', debuggable } = {}) => bytes(1, element('manifest', [
  attribute('package', id, 'both', ''), attribute('versionCode', build, how), attribute('versionName', version, nameHow),
  bytes(5, bytes(2, '\n')),
  ...(target === null ? [] : [bytes(5, bytes(1, element('uses-sdk', [attribute('minSdkVersion', 24, how), attribute('targetSdkVersion', target, how)])))]),
  bytes(5, bytes(1, element('application', debuggable === undefined ? [] : [attribute('debuggable', debuggable, how)]))),
]));

export function makeAab(file, { signed = true, more = {}, sizes, ...rest } = {}) {
  return makeZip(file, {
    'BundleConfig.pb': 'x',
    'base/manifest/AndroidManifest.xml': manifest(rest),
    'base/lib/arm64-v8a/libsample.so': 'arm',
    ...(signed ? { 'META-INF/UPLOAD.RSA': 'signature' } : {}),
    ...more,
  }, { sizes });
}
