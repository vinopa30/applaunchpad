// Reads an app bundle's AndroidManifest.xml, which is a compiled XmlNode message, not text:
// https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/tools/aapt2/Resources.proto
const ANDROID = 'http://schemas.android.com/apk/res/android';
const MAX_DEPTH = 64;

// [[field number, value]]: a number for varints, bytes for everything with a length.
function fields(data) {
  const out = [];
  let at = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (at >= data.length || shift > 63n) throw new Error('the manifest is damaged');
      const byte = data[at];
      at += 1;
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
  };
  while (at < data.length) {
    const tag = Number(varint());
    const kind = tag & 7;
    if (kind === 0) out.push([tag >> 3, Number(BigInt.asIntN(32, varint()))]);
    else {
      const length = kind === 2 ? Number(varint()) : kind === 5 ? 4 : kind === 1 ? 8 : NaN;
      if (!(at + length <= data.length)) throw new Error('the manifest is damaged');
      out.push([tag >> 3, data.subarray(at, at + length)]);
      at += length;
    }
  }
  return out;
}
const last = (list, number) => list.findLast(([n]) => n === number)?.[1];
const all = (list, number) => list.filter(([n]) => n === number).map(([, v]) => v);
const text = (bytes) => (bytes === undefined ? '' : bytes.toString('utf8'));

// An attribute as written, or its compiled form when the text was left out. null: a reference to a resource.
function valueOf(attribute) {
  const written = text(last(attribute, 3));
  const item = last(attribute, 6);
  if (item !== undefined) {
    const parts = fields(item);
    if (last(parts, 1) !== undefined) return null; // ref
    const string = last(parts, 2) ?? last(parts, 3);
    if (string !== undefined) return text(last(fields(string), 1));
    const primitive = last(parts, 7);
    if (primitive !== undefined) {
      const [number, value] = fields(primitive)[0] ?? [];
      if (number === 8) return value !== 0;
      if (number === 6 || number === 7) return value;
    }
  }
  return written;
}

function element(data, depth) {
  const parts = fields(data);
  if (depth > MAX_DEPTH) throw new Error('the manifest is damaged');
  return {
    name: text(last(parts, 3)),
    attributes: all(parts, 4).map(fields).map((a) => ({ space: text(last(a, 1)), name: text(last(a, 2)), value: valueOf(a) })),
    children: all(parts, 5).map((child) => last(fields(child), 1)).filter((e) => e !== undefined).map((e) => element(e, depth + 1)),
  };
}

// {package, versionCode, versionName, targetSdk, debuggable}; what the manifest does not say is null.
export function readManifest(data) {
  const root = last(fields(data), 1);
  const manifest = root && element(root, 0);
  if (manifest?.name !== 'manifest') throw new Error('it does not hold an Android manifest');
  const get = (e, name, space = ANDROID) => e?.attributes.find((a) => a.name === name && a.space === space)?.value ?? null;
  const number = (v) => (v !== null && /^\d+$/.test(String(v)) ? Number(v) : null);
  const child = (name) => manifest.children.find((c) => c.name === name);
  return {
    package: get(manifest, 'package', ''),
    versionCode: number(get(manifest, 'versionCode')),
    versionName: get(manifest, 'versionName') === null ? null : String(get(manifest, 'versionName')),
    targetSdk: number(get(child('uses-sdk'), 'targetSdkVersion')),
    debuggable: String(get(child('application'), 'debuggable')) === 'true',
  };
}
