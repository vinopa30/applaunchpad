// stats/config.json: which sources are switched on, and under which Keychain entry each key is kept. The
// file holds names and ids, never a key.
import { readFileSync } from 'node:fs';
import path from 'node:path';

// source -> what must be there once it is on
const SHAPES = {
  appstore: { name: 'App Store Connect', needs: { key: 'text', vendor: 'text' }, may: { countries: 'list' } },
  play: { name: 'Google Play', needs: { key: 'text', bucket: 'text' }, may: { packages: 'list', cutPercent: 'number' } },
  appleads: { name: 'Apple Ads', needs: { key: 'text', accounts: 'list' }, may: { campaigns: 'map' } },
  meta: { name: 'Meta', needs: { key: 'text', accounts: 'list' }, may: { campaigns: 'map' } },
};
// exports read from a file; nothing to switch on, only which campaign belongs to which app
export const IMPORTS = Object.freeze({ 'google-ads': 'Google Ads', tiktok: 'TikTok', snapchat: 'Snapchat', reddit: 'Reddit' });
export const SOURCES = Object.freeze(Object.keys(SHAPES));
export const PLATFORMS = Object.freeze({ appleads: 'Apple Ads', meta: 'Meta', ...IMPORTS });

const FITS = {
  text: (v) => typeof v === 'string' && v.trim() !== '',
  number: (v) => typeof v === 'number' && v >= 0 && v < 100,
  list: (v) => Array.isArray(v) && v.length > 0 && v.every((x) => FITS.text(x)),
  map: (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => FITS.text(x)),
};
const SAID = { text: 'a text', number: 'a number from 0 to 99', list: 'a list of texts', map: '{"<campaign id or name>": "<app key>"}' };

export const configFile = (root) => path.join(root, 'config.json');

// {sources: {appstore: {on, ...}, ...}}. No file means nothing is switched on.
export function loadConfig(root) {
  const file = configFile(root);
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`cannot read ${file}: ${err.message}`);
    value = {};
  }
  const sources = value?.sources ?? {};
  const wrong = [];
  for (const [name, block] of Object.entries(sources)) {
    const shape = SHAPES[name] ?? (Object.hasOwn(IMPORTS, name) ? { needs: {}, may: { campaigns: 'map' } } : null);
    if (!shape) { wrong.push(`unknown source "${name}" (use ${[...SOURCES, ...Object.keys(IMPORTS)].join(', ')})`); continue; }
    // the key itself pasted in the place of its name must not stay in a file unnoticed
    if (/PRIVATE KEY|^\s*\{/.test(block?.key ?? '')) wrong.push(`${name}.key holds a key; put its Keychain entry NAME there`);
    if (block?.on !== true) continue;
    for (const [field, kind] of Object.entries(shape.needs)) if (!FITS[kind](block[field])) wrong.push(`${name}.${field} must be ${SAID[kind]}`);
    for (const [field, kind] of Object.entries(shape.may)) if (block[field] !== undefined && !FITS[kind](block[field])) wrong.push(`${name}.${field} must be ${SAID[kind]}`);
  }
  if (wrong.length > 0) throw new Error(`stats/config.json: ${wrong.join('; ')}`);
  return { sources };
}

export const isOn = (config, name) => config.sources[name]?.on === true;
export const sourceName = (name) => SHAPES[name]?.name ?? IMPORTS[name] ?? name;
